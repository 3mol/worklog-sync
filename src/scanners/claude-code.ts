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

interface ClaudeProjectRow {
  type?: unknown;
  isMeta?: unknown;
  isSidechain?: unknown;
  timestamp?: unknown;
  cwd?: unknown;
  sessionId?: unknown;
  message?: {
    role?: unknown;
    content?: unknown;
  };
}

const SECRET_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9_-]{16,}/g,
  /ghp_[A-Za-z0-9]{20,}/g,
  /Bearer\s+[A-Za-z0-9._-]{16,}/gi,
  /(api[_-]?key|secret|token|password)\s*[:=]\s*['"]?[^\s'"]{8,}['"]?/gi,
];

export function parseFlexibleTimestamp(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    // Heuristic: if seconds (10 digits), convert to ms
    return val < 1e12 ? Math.round(val * 1000) : Math.round(val);
  }
  if (typeof val === 'string' && val.trim()) {
    const trimmed = val.trim();
    const iso = trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T');
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

export function sanitizePrompt(raw: string): string {
  let text = raw.trim();
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, '[REDACTED]');
  }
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

const gitRepoNameCache = new Map<string, string>();

function resolveGitRepoNameFromDisk(dirPath: string): string | null {
  if (gitRepoNameCache.has(dirPath)) {
    return gitRepoNameCache.get(dirPath) ?? null;
  }

  try {
    if (!fs.existsSync(dirPath)) return null;
    let cur = dirPath;
    for (let i = 0; i < 6; i++) {
      const dotGit = path.join(cur, '.git');
      if (fs.existsSync(dotGit)) {
        const stat = fs.statSync(dotGit);
        if (stat.isDirectory()) {
          const name = path.basename(cur);
          gitRepoNameCache.set(dirPath, name);
          return name;
        }
        if (stat.isFile()) {
          // Worktree .git file points to: gitdir: /path/to/repo/.git/worktrees/<wt>
          const content = fs.readFileSync(dotGit, 'utf-8');
          const m = content.match(/gitdir:\s*(.+)/i);
          if (m) {
            const gitDir = path
              .resolve(cur, m[1].trim())
              .replace(/\\/g, '/')
              .replace(/\/+$/, '');
            const wtMatch = gitDir.match(/^(.*)\/\.git\/worktrees\/[^/]+$/i);
            if (wtMatch) {
              const name = path.posix.basename(wtMatch[1]);
              gitRepoNameCache.set(dirPath, name);
              return name;
            }
          }
        }
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  } catch {
    // Ignore filesystem errors
  }
  return null;
}

export function normalizeProjectName(projectPath: string): string {
  if (!projectPath) return 'unknown';
  const normalized = projectPath.replace(/\\/g, '/').replace(/\/+$/, '');

  // 1. Prefer resolving true git repository root on disk (handles git worktrees)
  const diskRepo = resolveGitRepoNameFromDisk(normalized);
  if (diskRepo) return diskRepo;

  // 2. Fallback path rules for remote/deleted worktrees
  const orcaMatch = normalized.match(/\/orca\/workspaces\/([^/]+)(?:\/|$)/i);
  if (orcaMatch) return orcaMatch[1];

  const wtMatch = normalized.match(/\/worktrees\/([^/]+)(?:\/|$)/i);
  if (wtMatch) return wtMatch[1];

  // 3. Encoded Claude project dir names (POSIX: -home-user-repo, Windows: C--Users-user-repo)
  if ((normalized.startsWith('-') || /^[A-Za-z]--/.test(normalized)) && !normalized.includes('/')) {
    const cleaned = normalized.replace(/^[A-Za-z]--/, '-');
    const parts = cleaned.split('-').filter(Boolean);
    return parts.slice(-2).join('-') || normalized;
  }

  const base = path.posix.basename(normalized);
  return base || normalized;
}

export function isNoisePrompt(text: string): boolean {
  if (!text) return true;
  if (/^\/(clear|exit|quit|help|status|compact)$/i.test(text)) return true;
  // Ignore XML-like system/command/task wrappers injected by Claude Code or Orca
  if (
    text.startsWith('<command-name>') ||
    text.startsWith('<local-command-') ||
    text.startsWith('<task-notification>')
  ) {
    return true;
  }
  if (text.startsWith("Name this chat from the user's first request")) return true;
  return false;
}

const TRACKED_FILE_TOOL_NAMES = new Set([
  // Write / Edit tools
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  // Read / Research tools
  'Read',
  'Grep',
  'Glob',
  'LS',
  'read_file',
  'view_file',
  'view_file_outline',
  'view_code_item',
  'grep_search',
  'find_by_name',
  'list_dir',
  // pi / omp lowercase tools
  'read',
  'write',
  'edit',
  'grep',
  'find',
  'ls',
]);

export function extractTouchedProjectsFromToolInput(
  toolName: unknown,
  input: unknown,
): string[] {
  if (typeof toolName !== 'string' || !TRACKED_FILE_TOOL_NAMES.has(toolName)) return [];
  if (!input || typeof input !== 'object') return [];

  const obj = input as Record<string, unknown>;
  const candidates = [
    obj.file_path,
    obj.path,
    obj.directory,
    obj.TargetFile,
    obj.notebook_path,
    obj.SearchPath,
    obj.SearchDirectory,
    obj.AbsolutePath,
  ];
  const projects: string[] = [];

  for (const c of candidates) {
    if (typeof c === 'string' && (path.isAbsolute(c) || /^[A-Za-z]:[\\/]/.test(c))) {
      const normalized = c.replace(/\\/g, '/');
      if (normalized.includes('/.claude/') || normalized.includes('/.gemini/')) continue;
      const proj = normalizeProjectName(path.posix.dirname(normalized));
      if (proj && proj !== 'unknown' && !projects.includes(proj)) {
        projects.push(proj);
      }
    }
  }
  return projects;
}

function extractTextFromMessageContent(content: unknown): string {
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
      for (const p of act.touchedProjects ?? []) {
        if (!prev.touchedProjects.includes(p)) {
          prev.touchedProjects.push(p);
        }
      }
    } else {
      const touched = new Set<string>([act.project, ...(act.touchedProjects ?? [])]);
      blocks.push({
        source: act.source,
        project: act.project,
        touchedProjects: [...touched],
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
    private readonly projectsDir: string,
    private readonly blockGapMinutes = 30,
  ) {}

  private async scanHistoryFile(sinceTimestamp: number): Promise<RawActivity[]> {
    if (!fs.existsSync(this.historyPath)) return [];

    const results: RawActivity[] = [];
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

      const ts = parseFlexibleTimestamp(parsed.timestamp) ?? 0;
      if (ts <= sinceTimestamp) continue;

      const display = typeof parsed.display === 'string' ? parsed.display.trim() : '';
      if (isNoisePrompt(display)) continue;

      results.push({
        source: this.name,
        sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : 'unknown',
        project: normalizeProjectName(typeof parsed.project === 'string' ? parsed.project : ''),
        timestamp: ts,
        userPrompt: sanitizePrompt(display),
      });
    }

    return results;
  }

  private async scanProjectSessions(sinceTimestamp: number): Promise<RawActivity[]> {
    if (!this.projectsDir || !fs.existsSync(this.projectsDir)) return [];

    const results: RawActivity[] = [];
    let projectDirs: fs.Dirent[];
    try {
      projectDirs = fs.readdirSync(this.projectsDir, { withFileTypes: true });
    } catch {
      return [];
    }

    for (const dir of projectDirs) {
      if (!dir.isDirectory()) continue;
      const dirPath = path.join(this.projectsDir, dir.name);
      let files: fs.Dirent[];
      try {
        files = fs.readdirSync(dirPath, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.jsonl')) continue;
        const filePath = path.join(dirPath, file.name);

        // Quick mtime skip: if file wasn't modified after sinceTimestamp (with 60s safety margin), skip reading it
        try {
          const stat = fs.statSync(filePath);
          if (stat.mtimeMs < sinceTimestamp - 60_000) continue;
        } catch {
          continue;
        }

        const stream = fs.createReadStream(filePath, { encoding: 'utf-8' });
        const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
        let lastUserActivity: RawActivity | null = null;

        for await (const line of rl) {
          const trimmed = line.trim();
          if (!trimmed) continue;

          let parsed: ClaudeProjectRow;
          try {
            parsed = JSON.parse(trimmed) as ClaudeProjectRow;
          } catch {
            continue;
          }

          if (parsed.type === 'assistant' && lastUserActivity && Array.isArray(parsed.message?.content)) {
            for (const block of parsed.message.content) {
              if (
                block &&
                typeof block === 'object' &&
                (block as { type?: unknown }).type === 'tool_use'
              ) {
                const touched = extractTouchedProjectsFromToolInput(
                  (block as { name?: unknown }).name,
                  (block as { input?: unknown }).input,
                );
                if (touched.length > 0) {
                  const set = new Set(lastUserActivity.touchedProjects ?? [lastUserActivity.project]);
                  for (const p of touched) set.add(p);
                  lastUserActivity.touchedProjects = [...set];
                }
              }
            }
            continue;
          }

          if (parsed.type !== 'user' || parsed.isMeta || parsed.isSidechain) continue;

          const ts = parseFlexibleTimestamp(parsed.timestamp) ?? 0;
          if (!Number.isFinite(ts) || ts <= sinceTimestamp) continue;

          const text = extractTextFromMessageContent(parsed.message?.content);
          if (isNoisePrompt(text)) continue;

          const project = normalizeProjectName(
            typeof parsed.cwd === 'string' && parsed.cwd ? parsed.cwd : dir.name,
          );

          const act: RawActivity = {
            source: this.name,
            sessionId:
              typeof parsed.sessionId === 'string'
                ? parsed.sessionId
                : path.basename(file.name, '.jsonl'),
            project,
            touchedProjects: [project],
            timestamp: ts,
            userPrompt: sanitizePrompt(text),
          };
          results.push(act);
          lastUserActivity = act;
        }
      }
    }

    return results;
  }

  async scan(sinceTimestamp: number): Promise<ScanResult> {
    const [historyActs, projectActs] = await Promise.all([
      this.scanHistoryFile(sinceTimestamp),
      this.scanProjectSessions(sinceTimestamp),
    ]);

    // Deduplicate entries that appear in both projects/*/*.jsonl and history.jsonl,
    // preferring project session entries (which carry touchedProjects) and merging touchedProjects on collision.
    const seen = new Map<string, RawActivity>();
    const merged: RawActivity[] = [];

    for (const act of [...projectActs, ...historyActs]) {
      const bucket = Math.floor(act.timestamp / 5000);
      const key = `${act.sessionId}:${bucket}:${act.userPrompt.slice(0, 64)}`;
      const existing = seen.get(key);
      if (existing) {
        const touchedSet = new Set([
          ...(existing.touchedProjects ?? [existing.project]),
          ...(act.touchedProjects ?? [act.project]),
        ]);
        existing.touchedProjects = [...touchedSet];
        continue;
      }
      seen.set(key, act);
      merged.push(act);
    }

    let latestTimestamp: number | null = null;
    for (const act of merged) {
      if (latestTimestamp === null || act.timestamp > latestTimestamp) {
        latestTimestamp = act.timestamp;
      }
    }

    const blocks = groupActivitiesIntoBlocks(merged, this.blockGapMinutes);
    return { activities: merged, blocks, latestTimestamp };
  }
}
