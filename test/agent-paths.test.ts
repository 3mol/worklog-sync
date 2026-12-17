import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  detectAgentPaths,
  resolveAgentPathSettings,
} from '../src/services/agent-paths.js';

describe('agent-paths auto detection', () => {
  it('detects Linux paths using CLAUDE_CONFIG_DIR, XDG_CONFIG_HOME, and PI_CODING_AGENT_DIR', () => {
    const existing = new Set([
      '/custom/claude/history.jsonl',
      '/home/alice/.claude/projects',
      '/xdg/orca',
      '/xdg/orca/agent-session-domain.db',
      '/custom/pi/sessions',
    ]);

    const res = detectAgentPaths({
      platform: 'linux',
      homedir: '/home/alice',
      env: {
        CLAUDE_CONFIG_DIR: '~/custom-claude', // only checks literal or expanded
        XDG_CONFIG_HOME: '/xdg',
        PI_CODING_AGENT_DIR: '/custom/pi',
      },
      existsSync: (p) => {
        if (p === '/home/alice/custom-claude/history.jsonl') return true;
        return existing.has(p);
      },
    });

    assert.equal(res.claudeHistoryPath.detected, true);
    assert.equal(res.claudeHistoryPath.path, '/home/alice/custom-claude/history.jsonl');
    assert.equal(res.claudeProjectsDir.detected, true);
    assert.equal(res.claudeProjectsDir.path, '/home/alice/.claude/projects');
    assert.equal(res.orcaConfigDir.detected, true);
    assert.equal(res.orcaConfigDir.path, '/xdg/orca');
    assert.equal(res.piSessionsDir.detected, true);
    assert.equal(res.piSessionsDir.path, '/custom/pi/sessions');
  });

  it('detects Windows paths across USERPROFILE, APPDATA, and LOCALAPPDATA', () => {
    const existing = new Set([
      'C:\\Users\\alice\\AppData\\Roaming\\Claude\\history.jsonl',
      'C:\\Users\\alice\\.claude\\projects',
      'C:\\Users\\alice\\AppData\\Local\\orca',
      'C:\\Users\\alice\\AppData\\Local\\orca\\orchestration.db',
      'C:\\Users\\alice\\AppData\\Roaming\\pi\\agent\\sessions',
    ]);

    const res = detectAgentPaths({
      platform: 'win32',
      homedir: 'C:\\Users\\alice',
      env: {
        APPDATA: 'C:\\Users\\alice\\AppData\\Roaming',
        LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local',
      },
      existsSync: (p) => existing.has(p),
    });

    assert.equal(res.claudeHistoryPath.detected, true);
    assert.equal(
      res.claudeHistoryPath.path,
      'C:\\Users\\alice\\AppData\\Roaming\\Claude\\history.jsonl',
    );
    assert.equal(res.claudeProjectsDir.detected, true);
    assert.equal(res.claudeProjectsDir.path, 'C:\\Users\\alice\\.claude\\projects');
    assert.equal(res.orcaConfigDir.detected, true);
    assert.equal(res.orcaConfigDir.path, 'C:\\Users\\alice\\AppData\\Local\\orca');
    assert.equal(res.piSessionsDir.detected, true);
    assert.equal(
      res.piSessionsDir.path,
      'C:\\Users\\alice\\AppData\\Roaming\\pi\\agent\\sessions',
    );
  });

  it('prefers Orca directory with actual SQLite DB over empty higher-priority directory on macOS', () => {
    const existing = new Set([
      '/Users/alice/Library/Application Support/orca',
      '/Users/alice/.config/orca',
      '/Users/alice/.config/orca/agent-session-domain.db',
    ]);

    const res = detectAgentPaths({
      platform: 'darwin',
      homedir: '/Users/alice',
      env: {},
      existsSync: (p) => existing.has(p),
    });

    assert.equal(res.orcaConfigDir.detected, true);
    assert.equal(res.orcaConfigDir.path, '/Users/alice/.config/orca');
  });

  it('falls back to primary candidate with detected=false when nothing exists', () => {
    const res = detectAgentPaths({
      platform: 'win32',
      homedir: 'C:\\Users\\bob',
      env: {},
      existsSync: () => false,
    });

    assert.equal(res.claudeHistoryPath.detected, false);
    assert.equal(res.claudeHistoryPath.path, 'C:\\Users\\bob\\.claude\\history.jsonl');
    assert.equal(res.orcaConfigDir.detected, false);
    assert.equal(
      res.orcaConfigDir.path,
      'C:\\Users\\bob\\AppData\\Roaming\\orca',
    );
  });

  it('resolves empty settings via auto-detect while preserving custom overrides', () => {
    const existing = new Set([
      '/home/alice/.claude/history.jsonl',
      '/home/alice/my-orca',
    ]);

    const { resolved, statuses } = resolveAgentPathSettings(
      {
        claudeHistoryPath: '',
        claudeProjectsDir: '',
        orcaConfigDir: '~/my-orca',
        piSessionsDir: '/missing/pi',
      },
      {
        platform: 'linux',
        homedir: '/home/alice',
        env: {},
        existsSync: (p) => existing.has(p),
      },
    );

    assert.equal(resolved.claudeHistoryPath, '/home/alice/.claude/history.jsonl');
    assert.equal(statuses.claudeHistoryPath.mode, 'auto');
    assert.equal(statuses.claudeHistoryPath.detected, true);

    assert.equal(resolved.claudeProjectsDir, '/home/alice/.claude/projects');
    assert.equal(statuses.claudeProjectsDir.mode, 'auto');
    assert.equal(statuses.claudeProjectsDir.detected, false);

    assert.equal(resolved.orcaConfigDir, '/home/alice/my-orca');
    assert.equal(statuses.orcaConfigDir.mode, 'custom');
    assert.equal(statuses.orcaConfigDir.exists, true);

    assert.equal(resolved.piSessionsDir, '/missing/pi');
    assert.equal(statuses.piSessionsDir.mode, 'custom');
    assert.equal(statuses.piSessionsDir.exists, false);
  });
});
