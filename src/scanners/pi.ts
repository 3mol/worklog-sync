import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {
  extractTouchedProjectsFromToolInput,
  groupActivitiesIntoBlocks,
  isNoisePrompt,
  normalizeProjectName,
  sanitizePrompt,
} from './claude-code.js';
import type { AgentScanner, RawActivity, ScanResult } from './types.js';

interface PiSessionRow {
  type?: unknown;
  id?: unknown;
  cwd?: unknown;
  timestamp?: unknown;
  message?: {
    role?: unknown;
    content?: unknown;
  };
}

function extractPiUserText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';

  const parts: string[] = [];
  for (const block of content) {
    if (
      block &&
      typeof block === 'object' &&
      (block as { type?: unknown }).type === 'text' &&
      typeof (block as { text?: unknown }).text === 'string'
    ) {
      parts.push((block as { text: string }).text.trim());
    }
  }
  return parts.join('\n').trim();
}

export class PiScanner implements AgentScanner {
  readonly name = 'pi';

  constructor(
    private readonly sessionsDir: string,
    private readonly blockGapMinutes = 30,
  ) {}

  async scan(sinceTimestamp: number): Promise<ScanResult> {
    if (!this.sessionsDir || !fs.existsSync(this.sessionsDir)) {
      return { activities: [], blocks: [], latestTimestamp: null };
    }

    let dirs: fs.Dirent[];
    try {
      dirs = fs.readdirSync(this.sessionsDir, { withFileTypes: true });
    } catch {
      return { activities: [], blocks: [], latestTimestamp: null };
    }

    const activities: RawActivity[] = [];

    for (const dir of dirs) {
      if (!dir.isDirectory() || dir.name.startsWith('.')) continue;
      const dirPath = path.join(this.sessionsDir, dir.name);
      let files: fs.Dirent[];
      try {
        files = fs.readdirSync(dirPath, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.jsonl')) continue;
        const filePath = path.join(dirPath, file.name);

        try {
          const stat = fs.statSync(filePath);
          if (stat.mtimeMs <= sinceTimestamp) continue;
        } catch {
          continue;
        }

        let sessionId = path.basename(file.name, '.jsonl');
        let project = normalizeProjectName(dir.name.replace(/^--|--$/g, '').replace(/-/g, '/'));
        let lastUserActivity: RawActivity | null = null;

        const stream = fs.createReadStream(filePath, { encoding: 'utf-8' });
        const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

        for await (const line of rl) {
          const trimmed = line.trim();
          if (!trimmed) continue;

          let parsed: PiSessionRow;
          try {
            parsed = JSON.parse(trimmed) as PiSessionRow;
          } catch {
            continue;
          }

          if (parsed.type === 'session') {
            if (typeof parsed.id === 'string' && parsed.id) {
              sessionId = parsed.id;
            }
            if (typeof parsed.cwd === 'string' && parsed.cwd) {
              project = normalizeProjectName(parsed.cwd);
            }
            continue;
          }

          if (parsed.type !== 'message' || !parsed.message) continue;

          if (
            parsed.message.role === 'assistant' &&
            lastUserActivity &&
            Array.isArray(parsed.message.content)
          ) {
            for (const block of parsed.message.content) {
              if (!block || typeof block !== 'object') continue;
              const b = block as {
                type?: unknown;
                name?: unknown;
                arguments?: unknown;
                input?: unknown;
              };
              if (b.type === 'toolCall' || b.type === 'tool_use') {
                const touched = extractTouchedProjectsFromToolInput(
                  b.name,
                  b.arguments ?? b.input,
                );
                if (touched.length > 0) {
                  const set = new Set(
                    lastUserActivity.touchedProjects ?? [lastUserActivity.project],
                  );
                  for (const p of touched) set.add(p);
                  lastUserActivity.touchedProjects = [...set];
                }
              }
            }
            continue;
          }

          if (parsed.message.role !== 'user') continue;

          const ts =
            typeof parsed.timestamp === 'string'
              ? Date.parse(parsed.timestamp)
              : typeof parsed.timestamp === 'number'
                ? parsed.timestamp
                : 0;
          if (!Number.isFinite(ts) || ts <= sinceTimestamp) continue;

          const text = extractPiUserText(parsed.message.content);
          if (isNoisePrompt(text)) continue;

          const act: RawActivity = {
            source: this.name,
            sessionId,
            project,
            touchedProjects: [project],
            timestamp: ts,
            userPrompt: sanitizePrompt(text),
          };
          activities.push(act);
          lastUserActivity = act;
        }
      }
    }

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
