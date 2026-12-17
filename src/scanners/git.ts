import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  groupActivitiesIntoBlocks,
  normalizeProjectName,
  sanitizePrompt,
} from './claude-code.js';
import type { AgentScanner, RawActivity, ScanResult } from './types.js';

const execFileAsync = promisify(execFile);

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'target',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  'vendor',
  '__pycache__',
  '.venv',
]);

export function normalizeGitCommonDirKey(
  rawPath: string,
  isWindows = process.platform === 'win32',
): string {
  const normalized = rawPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const wtMatch = normalized.match(/^(.*\/\.git)\/worktrees\/[^/]+$/i);
  const commonDir = wtMatch ? wtMatch[1] : normalized;
  return isWindows ? commonDir.toLowerCase() : commonDir;
}

function findGitRepos(roots: string[], maxDepth = 3): string[] {
  const repos: string[] = [];
  const seenCommonDirs = new Set<string>();

  function walk(dir: string, depth: number) {
    if (!fs.existsSync(dir)) {
      if (depth === 0) {
        console.warn(`[git-scanner] 目录不存在: ${dir}`);
      }
      return;
    }

    const dotGit = path.join(dir, '.git');
    if (fs.existsSync(dotGit)) {
      let key = normalizeGitCommonDirKey(path.resolve(dir));
      try {
        const stat = fs.statSync(dotGit);
        if (stat.isFile()) {
          const content = fs.readFileSync(dotGit, 'utf-8');
          const m = content.match(/gitdir:\s*(.+)/i);
          if (m) {
            key = normalizeGitCommonDirKey(path.resolve(dir, m[1].trim()));
          }
        } else {
          key = normalizeGitCommonDirKey(path.resolve(dotGit));
        }
      } catch {
        // Fallback to dir path
      }

      if (!seenCommonDirs.has(key)) {
        seenCommonDirs.add(key);
        repos.push(dir);
      }
      // If the configured root itself accidentally has a .git (depth === 0), keep scanning subdirs
      if (depth > 0) return;
    }

    if (depth >= maxDepth) return;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
      const fullPath = path.join(dir, entry.name);
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) {
        try {
          isDir = fs.statSync(fullPath).isDirectory();
        } catch {
          isDir = false;
        }
      }
      if (!isDir) continue;
      walk(fullPath, depth + 1);
    }
  }

  for (const root of roots) {
    walk(root, 0);
  }
  return repos;
}

function normalizeAuthorToken(s: string): string {
  return s.toLowerCase().replace(/[\s_-]+/g, '');
}

export class GitScanner implements AgentScanner {
  readonly name = 'git';

  constructor(
    private readonly scanDirs: string[],
    private readonly authors: string[],
    private readonly blockGapMinutes = 30,
  ) {}

  private matchesAuthor(authorName: string, authorEmail: string): boolean {
    if (this.authors.length === 0) return true;
    const nameLower = authorName.toLowerCase();
    const emailLower = authorEmail.toLowerCase();
    const normName = normalizeAuthorToken(authorName);
    return this.authors.some((target) => {
      const t = target.toLowerCase();
      const normT = normalizeAuthorToken(target);
      return (
        nameLower === t ||
        emailLower === t ||
        nameLower.includes(t) ||
        emailLower.includes(t) ||
        (normT.length >= 3 && (normName === normT || normName.includes(normT)))
      );
    });
  }

  async scan(sinceTimestamp: number): Promise<ScanResult> {
    if (this.scanDirs.length === 0) {
      console.log('[git-scanner] GIT_SCAN_DIRS 未配置，跳过 Git 扫描');
      return { activities: [], blocks: [], latestTimestamp: null };
    }

    const repos = findGitRepos(this.scanDirs);
    console.log(
      `[git-scanner] 扫描目录: [${this.scanDirs.join(', ')}] | 作者过滤: [${this.authors.length ? this.authors.join(', ') : '全部'}] | 发现仓库(${repos.length}): ${repos.length ? repos.join(', ') : '无'}`,
    );
    if (repos.length === 0) {
      return { activities: [], blocks: [], latestTimestamp: null };
    }

    // Add 24h buffer to --since so git committer-date pruning never drops commits with older committer dates
    const sinceIso = new Date(Math.max(0, sinceTimestamp - 24 * 3600 * 1000)).toISOString();
    const activities: RawActivity[] = [];
    const seenHashes = new Set<string>();

    for (const repoDir of repos) {
      const project = normalizeProjectName(repoDir);
      try {
        const { stdout } = await execFileAsync(
          'git',
          [
            '-C',
            repoDir,
            'log',
            '--all',
            `--since=${sinceIso}`,
            '--format=%H%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%b%x1e',
          ],
          { maxBuffer: 10 * 1024 * 1024 },
        );

        const records = stdout.split('\x1e');
        for (const rec of records) {
          const trimmed = rec.trim();
          if (!trimmed) continue;
          const [hash, authorName = '', authorEmail = '', epochStr = '', subject = '', body = ''] =
            trimmed.split('\x1f');

          if (!hash || seenHashes.has(hash)) continue;
          if (!this.matchesAuthor(authorName.trim(), authorEmail.trim())) continue;

          const ts = Number(epochStr) * 1000;
          if (!Number.isFinite(ts) || ts <= sinceTimestamp) continue;

          seenHashes.add(hash);
          const cleanBody = body.trim();
          const msg = cleanBody
            ? `[git commit] ${subject.trim()}\n${cleanBody}`
            : `[git commit] ${subject.trim()}`;

          activities.push({
            source: this.name,
            sessionId: hash,
            project,
            touchedProjects: [project],
            timestamp: ts,
            userPrompt: sanitizePrompt(msg),
          });
        }
      } catch (err) {
        const stderr =
          err && typeof err === 'object' && 'stderr' in err
            ? String((err as { stderr?: unknown }).stderr ?? '')
            : err instanceof Error
              ? err.message
              : String(err);
        if (!stderr.includes('does not have any commits yet')) {
          console.warn(`[git-scanner] 读取仓库 ${repoDir} 失败:`, stderr.trim());
        }
      }
    }

    let latestTimestamp: number | null = null;
    for (const act of activities) {
      if (latestTimestamp === null || act.timestamp > latestTimestamp) {
        latestTimestamp = act.timestamp;
      }
    }

    console.log(`[git-scanner] 匹配提交数: ${activities.length} 条`);
    const blocks = groupActivitiesIntoBlocks(activities, this.blockGapMinutes);
    return { activities, blocks, latestTimestamp };
  }
}
