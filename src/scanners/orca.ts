import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  extractTouchedProjectsFromToolInput,
  groupActivitiesIntoBlocks,
  isNoisePrompt,
  normalizeProjectName,
  sanitizePrompt,
} from './claude-code.js';
import type { AgentScanner, RawActivity, ScanResult } from './types.js';

interface SessionMeta {
  project: string;
  provider: string;
  skip?: boolean;
}

function parseProjectFromSessionRecord(recordJson: string): SessionMeta {
  try {
    const parsed = JSON.parse(recordJson) as {
      provider?: string;
      location?: { workspaceId?: string };
    };
    const workspaceId = parsed.location?.workspaceId ?? '';
    if (workspaceId.startsWith('folder:')) {
      return { project: workspaceId, provider: parsed.provider ?? 'orca', skip: true };
    }
    const workspacePath = workspaceId.includes('::')
      ? workspaceId.split('::').pop() ?? ''
      : workspaceId;

    return {
      project: normalizeProjectName(workspacePath),
      provider: parsed.provider ?? 'orca',
    };
  } catch {
    return { project: 'orca', provider: 'orca' };
  }
}

function parseOrcaUserPayload(payloadJson: string): {
  timestamp: number | null;
  text: string;
} {
  try {
    const parsed = JSON.parse(payloadJson) as {
      observedAt?: unknown;
      body?: {
        kind?: unknown;
        role?: unknown;
        blocks?: Array<{ type?: unknown; text?: unknown }>;
        text?: unknown;
      };
    };

    const ts =
      typeof parsed.observedAt === 'number' && Number.isFinite(parsed.observedAt)
        ? Math.round(parsed.observedAt)
        : null;

    let text = '';
    if (Array.isArray(parsed.body?.blocks)) {
      text = parsed.body.blocks
        .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
        .map((b) => (b.text as string).trim())
        .join('\n')
        .trim();
    } else if (typeof parsed.body?.text === 'string') {
      text = parsed.body.text.trim();
    }

    return { timestamp: ts, text };
  } catch {
    return { timestamp: null, text: '' };
  }
}

function parseFlexibleTimestamp(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) {
    // Heuristic: if seconds (10 digits), convert to ms
    return val < 1e12 ? Math.round(val * 1000) : Math.round(val);
  }
  if (typeof val === 'string' && val.trim()) {
    const iso = val.includes('T') ? val : val.replace(' ', 'T');
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export class OrcaScanner implements AgentScanner {
  readonly name = 'orca';

  constructor(
    private readonly orcaConfigDir: string,
    private readonly blockGapMinutes = 30,
  ) {}

  private scanSessionDomain(sinceTimestamp: number): RawActivity[] {
    const dbPath = path.join(this.orcaConfigDir, 'agent-session-domain.db');
    if (!fs.existsSync(dbPath)) return [];

    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });

      const sessionMap = new Map<string, SessionMeta>();
      const sessionRows = db
        .prepare('SELECT session_id, record_json FROM agent_session_records')
        .all() as Array<{ session_id: string; record_json: string }>;

      for (const row of sessionRows) {
        sessionMap.set(row.session_id, parseProjectFromSessionRecord(row.record_json));
      }

      const journalRows = db
        .prepare(
          `SELECT session_id, kind, message_role, payload_json
           FROM journal_items
           WHERE payload_json IS NOT NULL
             AND ((kind = 'message' AND message_role = 'user') OR kind = 'tool-call')
           ORDER BY session_id ASC, sequence ASC, ordinal ASC`,
        )
        .all() as Array<{
        session_id: string;
        kind: string;
        message_role: string | null;
        payload_json: string;
      }>;

      const activities: RawActivity[] = [];
      let lastActBySession: { sessionId: string; act: RawActivity } | null = null;

      for (const row of journalRows) {
        if (row.kind === 'tool-call') {
          if (!lastActBySession || lastActBySession.sessionId !== row.session_id) continue;
          try {
            const p = JSON.parse(row.payload_json) as {
              body?: { name?: unknown; input?: unknown };
            };
            const touched = extractTouchedProjectsFromToolInput(
              p.body?.name,
              p.body?.input,
            );
            if (touched.length > 0) {
              const set = new Set(
                lastActBySession.act.touchedProjects ?? [lastActBySession.act.project],
              );
              for (const proj of touched) set.add(proj);
              lastActBySession.act.touchedProjects = [...set];
            }
          } catch {
            // Ignore malformed tool-call payload
          }
          continue;
        }

        const meta = sessionMap.get(row.session_id);
        if (meta?.skip) continue;

        const { timestamp, text } = parseOrcaUserPayload(row.payload_json);
        if (!timestamp || timestamp <= sinceTimestamp) continue;
        if (isNoisePrompt(text)) continue;

        const project = meta?.project ?? 'orca';
        const act: RawActivity = {
          source: meta ? `orca/${meta.provider}` : 'orca',
          sessionId: row.session_id,
          project,
          touchedProjects: [project],
          timestamp,
          userPrompt: sanitizePrompt(text),
        };
        activities.push(act);
        lastActBySession = { sessionId: row.session_id, act };
      }

      return activities;
    } catch (err) {
      console.warn('[orca-scanner] 读取 agent-session-domain.db 失败:', err);
      return [];
    } finally {
      db?.close();
    }
  }

  private scanOrchestrationRuns(sinceTimestamp: number): RawActivity[] {
    const dbPath = path.join(this.orcaConfigDir, 'orchestration.db');
    if (!fs.existsSync(dbPath)) return [];

    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const rows = db
        .prepare(
          `SELECT id, objective, created_at
           FROM runs
           WHERE objective IS NOT NULL AND objective != ''`,
        )
        .all() as Array<{
        id: string;
        objective: unknown;
        created_at: unknown;
      }>;

      const activities: RawActivity[] = [];
      for (const r of rows) {
        const objective = typeof r.objective === 'string' ? r.objective.trim() : '';
        if (isNoisePrompt(objective)) continue;
        const ts = parseFlexibleTimestamp(r.created_at);
        if (!ts || ts <= sinceTimestamp) continue;

        activities.push({
          source: 'orca/orchestration',
          sessionId: r.id,
          project: 'orca-orchestration',
          timestamp: ts,
          userPrompt: sanitizePrompt(objective),
        });
      }
      return activities;
    } catch (err) {
      console.warn('[orca-scanner] 读取 orchestration.db 失败:', err);
      return [];
    } finally {
      db?.close();
    }
  }

  async scan(sinceTimestamp: number): Promise<ScanResult> {
    if (!this.orcaConfigDir || !fs.existsSync(this.orcaConfigDir)) {
      return { activities: [], blocks: [], latestTimestamp: null };
    }

    const sessionActs = this.scanSessionDomain(sinceTimestamp);
    const runActs = this.scanOrchestrationRuns(sinceTimestamp);
    const activities = [...sessionActs, ...runActs];

    let latestTimestamp: number | null = null;
    for (const act of activities) {
      if (latestTimestamp === null || act.timestamp > latestTimestamp) {
        latestTimestamp = act.timestamp;
      }
    }

    const blocks = groupActivitiesIntoBlocks(activities, this.blockGapMinutes);
    return { activities, blocks, latestTimestamp };
  }
}
