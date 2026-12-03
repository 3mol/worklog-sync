import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  groupActivitiesIntoBlocks,
  isNoisePrompt,
  normalizeProjectName,
  sanitizePrompt,
} from './claude-code.js';
import type { AgentScanner, RawActivity, ScanResult } from './types.js';

interface SessionMeta {
  project: string;
  provider: string;
}

function parseProjectFromSessionRecord(recordJson: string): SessionMeta {
  try {
    const parsed = JSON.parse(recordJson) as {
      provider?: string;
      location?: { workspaceId?: string };
    };
    const workspaceId = parsed.location?.workspaceId ?? '';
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
          `SELECT session_id, prompt, turn_completed_at
           FROM journal_items
           WHERE prompt IS NOT NULL AND prompt != '' AND turn_completed_at > ?
           ORDER BY turn_completed_at ASC`,
        )
        .all(sinceTimestamp) as Array<{
        session_id: string;
        prompt: string;
        turn_completed_at: number;
      }>;

      const activities: RawActivity[] = [];
      for (const row of journalRows) {
        const prompt = typeof row.prompt === 'string' ? row.prompt.trim() : '';
        if (isNoisePrompt(prompt)) continue;

        const meta = sessionMap.get(row.session_id);
        const ts = Math.round(row.turn_completed_at);

        activities.push({
          source: meta ? `orca/${meta.provider}` : 'orca',
          sessionId: row.session_id,
          project: meta?.project ?? 'orca',
          timestamp: ts,
          userPrompt: sanitizePrompt(prompt),
        });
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
           WHERE objective IS NOT NULL AND objective != '' AND created_at > ?
           ORDER BY created_at ASC`,
        )
        .all(sinceTimestamp) as Array<{
        id: string;
        objective: string;
        created_at: number;
      }>;

      return rows
        .filter((r) => !isNoisePrompt(r.objective.trim()))
        .map((r) => ({
          source: 'orca/orchestration',
          sessionId: r.id,
          project: 'orca-orchestration',
          timestamp: Math.round(r.created_at),
          userPrompt: sanitizePrompt(r.objective),
        }));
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
