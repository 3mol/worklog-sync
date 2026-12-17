import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type AgentPathSettingKey =
  | 'claudeHistoryPath'
  | 'claudeProjectsDir'
  | 'orcaConfigDir'
  | 'piSessionsDir';

export interface DetectAgentPathsOptions {
  platform?: NodeJS.Platform;
  homedir?: string;
  env?: NodeJS.ProcessEnv;
  existsSync?: (target: string) => boolean;
}

export interface DetectedPathResult {
  path: string;
  detected: boolean;
  candidates: string[];
}

export type DetectedAgentPaths = Record<AgentPathSettingKey, DetectedPathResult>;

export interface AgentPathStatus {
  mode: 'auto' | 'custom';
  configuredPath: string;
  effectivePath: string;
  detectedPath: string;
  detected: boolean;
  exists: boolean;
}

type PathLike = Pick<typeof path.posix, 'join' | 'resolve'>;

export function expandHomePath(
  inputPath: string,
  homedir = os.homedir(),
  pathLib: PathLike = path,
): string {
  if (inputPath === '~') return homedir;
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return pathLib.join(homedir, inputPath.slice(2));
  }
  return inputPath;
}

function dedupePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of paths) {
    if (!p) continue;
    if (!seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  return out;
}

function pickFirstExisting(
  candidates: string[],
  existsSync: (target: string) => boolean,
): DetectedPathResult {
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) {
        return { path: candidate, detected: true, candidates };
      }
    } catch {
      // Ignore filesystem permission errors when probing candidates
    }
  }
  return {
    path: candidates[0] ?? '',
    detected: false,
    candidates,
  };
}

function detectOrcaConfigDir(
  candidates: string[],
  pathLib: PathLike,
  existsSync: (target: string) => boolean,
): DetectedPathResult {
  // Pass 1: Prefer directory containing actual Orca SQLite databases
  for (const dir of candidates) {
    try {
      if (
        existsSync(pathLib.join(dir, 'agent-session-domain.db')) ||
        existsSync(pathLib.join(dir, 'orchestration.db'))
      ) {
        return { path: dir, detected: true, candidates };
      }
    } catch {
      // Ignore probe errors
    }
  }
  // Pass 2: Fall back to first existing directory
  return pickFirstExisting(candidates, existsSync);
}

export function detectAgentPaths(
  options: DetectAgentPathsOptions = {},
): DetectedAgentPaths {
  const platform = options.platform ?? process.platform;
  const homedir = options.homedir ?? os.homedir();
  const env = options.env ?? process.env;
  const existsSync = options.existsSync ?? fs.existsSync;
  const pathLib = platform === 'win32' ? path.win32 : path.posix;

  const xdgConfigHome = env.XDG_CONFIG_HOME?.trim()
    ? expandHomePath(env.XDG_CONFIG_HOME.trim(), homedir, pathLib)
    : pathLib.join(homedir, '.config');

  const appDataDir =
    platform === 'win32'
      ? env.APPDATA?.trim() || pathLib.join(homedir, 'AppData', 'Roaming')
      : '';
  const localAppDataDir =
    platform === 'win32'
      ? env.LOCALAPPDATA?.trim() || pathLib.join(homedir, 'AppData', 'Local')
      : '';

  // 1. Claude Code base directories
  const claudeBaseCandidatesRaw: string[] = [];
  if (env.CLAUDE_CONFIG_DIR?.trim()) {
    claudeBaseCandidatesRaw.push(
      expandHomePath(env.CLAUDE_CONFIG_DIR.trim(), homedir, pathLib),
    );
  }
  claudeBaseCandidatesRaw.push(pathLib.join(homedir, '.claude'));
  claudeBaseCandidatesRaw.push(pathLib.join(xdgConfigHome, 'claude'));
  if (platform === 'win32' && appDataDir) {
    claudeBaseCandidatesRaw.push(pathLib.join(appDataDir, 'Claude'));
  }
  const claudeBaseCandidates = dedupePaths(claudeBaseCandidatesRaw);

  const claudeHistoryCandidates = dedupePaths(
    claudeBaseCandidates.map((base) => pathLib.join(base, 'history.jsonl')),
  );
  const claudeProjectsCandidates = dedupePaths(
    claudeBaseCandidates.map((base) => pathLib.join(base, 'projects')),
  );

  // 2. Orca config directories
  const orcaCandidatesRaw: string[] = [];
  if (platform === 'win32') {
    orcaCandidatesRaw.push(
      pathLib.join(appDataDir, 'orca'),
      pathLib.join(localAppDataDir, 'orca'),
      pathLib.join(homedir, '.config', 'orca'),
    );
  } else if (platform === 'darwin') {
    orcaCandidatesRaw.push(
      pathLib.join(homedir, 'Library', 'Application Support', 'orca'),
      pathLib.join(xdgConfigHome, 'orca'),
      pathLib.join(homedir, '.config', 'orca'),
    );
  } else {
    orcaCandidatesRaw.push(
      pathLib.join(xdgConfigHome, 'orca'),
      pathLib.join(homedir, '.config', 'orca'),
    );
  }
  const orcaCandidates = dedupePaths(orcaCandidatesRaw);

  // 3. Pi sessions directories
  const piCandidatesRaw: string[] = [];
  if (env.PI_CODING_AGENT_DIR?.trim()) {
    piCandidatesRaw.push(
      pathLib.join(
        expandHomePath(env.PI_CODING_AGENT_DIR.trim(), homedir, pathLib),
        'sessions',
      ),
    );
  }
  piCandidatesRaw.push(pathLib.join(homedir, '.pi', 'agent', 'sessions'));
  if (platform === 'win32' && appDataDir) {
    piCandidatesRaw.push(pathLib.join(appDataDir, 'pi', 'agent', 'sessions'));
  }
  piCandidatesRaw.push(pathLib.join(xdgConfigHome, 'pi', 'agent', 'sessions'));
  const piCandidates = dedupePaths(piCandidatesRaw);

  return {
    claudeHistoryPath: pickFirstExisting(claudeHistoryCandidates, existsSync),
    claudeProjectsDir: pickFirstExisting(claudeProjectsCandidates, existsSync),
    orcaConfigDir: detectOrcaConfigDir(orcaCandidates, pathLib, existsSync),
    piSessionsDir: pickFirstExisting(piCandidates, existsSync),
  };
}

export function resolveAgentPathSettings(
  raw: Record<AgentPathSettingKey, string>,
  options: DetectAgentPathsOptions = {},
): {
  resolved: Record<AgentPathSettingKey, string>;
  statuses: Record<AgentPathSettingKey, AgentPathStatus>;
} {
  const platform = options.platform ?? process.platform;
  const homedir = options.homedir ?? os.homedir();
  const existsSync = options.existsSync ?? fs.existsSync;
  const pathLib = platform === 'win32' ? path.win32 : path.posix;

  const detected = detectAgentPaths(options);
  const keys: AgentPathSettingKey[] = [
    'claudeHistoryPath',
    'claudeProjectsDir',
    'orcaConfigDir',
    'piSessionsDir',
  ];

  const resolved = {} as Record<AgentPathSettingKey, string>;
  const statuses = {} as Record<AgentPathSettingKey, AgentPathStatus>;

  for (const key of keys) {
    const configured = (raw[key] ?? '').trim();
    const auto = detected[key];
    if (configured) {
      const effectivePath = expandHomePath(configured, homedir, pathLib);
      let exists = false;
      try {
        exists = existsSync(effectivePath);
      } catch {
        exists = false;
      }
      resolved[key] = effectivePath;
      statuses[key] = {
        mode: 'custom',
        configuredPath: configured,
        effectivePath,
        detectedPath: auto.path,
        detected: auto.detected,
        exists,
      };
    } else {
      resolved[key] = auto.path;
      statuses[key] = {
        mode: 'auto',
        configuredPath: '',
        effectivePath: auto.path,
        detectedPath: auto.path,
        detected: auto.detected,
        exists: auto.detected,
      };
    }
  }

  return { resolved, statuses };
}
