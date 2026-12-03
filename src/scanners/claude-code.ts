import fs from 'node:fs';
import readline from 'node:readline';
import path from 'node:path';
import type { ActivityBlock, AgentScanner, RawActivity, ScanResult } from './types.js';

interface ClaudeHistoryRow {
  display?: unknown;
  timestamp?: unknown;
  project?: unknown;
  sessionId?: unknown;
}

const SECRET_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9_-]{16,}/g,
  /ghp_[A-Za-z0-9]{20,}/g,
  /Bearer\s+[A-Za-z0-9._-]{16,}/gi,
  /(api[_-]?key|secret|token|password)\s*[:=]\s*['"]?[^\s'"]{8,}['"]?/gi,
];

function sanitizePrompt(raw: string): string {
  let text = raw.trim();
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, '[REDACTED]');
  }
  // Keep prompts concise so LLM context stays clean and cheap
  if (text.length > 500) {
    text = `${text.slice(0, 500)}...`;
  }
  return text;
}

function formatLocalDate(ts: number): string {
  const d = new Date(ts);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function formatLocalTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function normalizeProjectName(projectPath: string): string {
  if (!projectPath) return 'unknown';
  const base = path.basename(projectPath);
  return base || projectPath;
}

export function groupActivitiesIntoBlocks(
  activities: RawActivity[],
  gapMinutes: number,
): ActivityBlock[] {
  if (activities.length === 0) return [];

  const sorted = [...activities].sort((a, b) => a.timestamp - b.timestamp);
  const gapMs = gapMinutes * 60 * 1000;
  const blocks: ActivityBlock[] = [];

  for (const act of sorted) {
    const date = formatLocalDate(act.timestamp);
    const prev = blocks[blocks.length - 1];

    const canMerge =
      prev &&
      prev.project === act.project &&
      prev.date === date &&
      act.timestamp - prev.endTs <= gapMs;

    if (canMerge) {
      prev.endTs = act.timestamp;
      prev.endTime = formatLocalTime(act.timestamp);
      prev.prompts.push(act.userPrompt);
    } else {
      blocks.push({
        source: act.source,
        project: act.project,
        date,
        startTime: formatLocalTime(act.timestamp),
        endTime: formatLocalTime(act.timestamp),
        startTs: act.timestamp,
        endTs: act.timestamp,
        prompts: [act.userPrompt],
      });
    }
  }

  return blocks;
}

export class ClaudeCodeScanner implements AgentScanner {
  readonly name = 'claude-code';

  constructor(
    private readonly historyPath: string,
    private readonly blockGapMinutes = 30,
  ) {}

  async scan(sinceTimestamp: number): Promise<ScanResult> {
    if (!fs.existsSync(this.historyPath)) {
      return { activities: [], blocks: [], latestTimestamp: null };
    }

    const activities: RawActivity[] = [];
    let latestTimestamp: number | null = null;

    const stream = fs.createReadStream(this.historyPath, { encoding: 'utf-8' });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      let parsed: ClaudeHistoryRow;
      try {
        parsed = JSON.parse(trimmed) as ClaudeHistoryRow;
      } catch {
        continue;
      }

      const ts = typeof parsed.timestamp === 'number' ? parsed.timestamp : 0;
      if (ts <= sinceTimestamp) continue;

      const display = typeof parsed.display === 'string' ? parsed.display.trim() : '';
      if (!display) continue;

      // Skip slash-only commands with no meaningful work context
      if (/^\/(clear|exit|quit|help|status|compact)$/i.test(display)) continue;

      const project = normalizeProjectName(
        typeof parsed.project === 'string' ? parsed.project : '',
      );
      const sessionId =
        typeof parsed.sessionId === 'string' ? parsed.sessionId : 'unknown';

      activities.push({
        source: this.name,
        sessionId,
        project,
        timestamp: ts,
        userPrompt: sanitizePrompt(display),
      });

      if (latestTimestamp === null || ts > latestTimestamp) {
        latestTimestamp = ts;
      }
    }

    const blocks = groupActivitiesIntoBlocks(activities, this.blockGapMinutes);
    return { activities, blocks, latestTimestamp };
  }
}
