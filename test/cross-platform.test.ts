import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { expandHome } from '../src/config.js';
import {
  extractTouchedProjectsFromToolInput,
  normalizeProjectName,
} from '../src/scanners/claude-code.js';
import { normalizeGitCommonDirKey } from '../src/scanners/git.js';

describe('cross-platform path & scanner helpers', () => {
  it('expands ~, ~/ and ~\\ prefixes using os.homedir()', () => {
    const home = os.homedir();
    assert.equal(expandHome('~'), home);
    assert.equal(expandHome('~/projects/worklog'), path.join(home, 'projects/worklog'));
    assert.equal(expandHome('~\\projects\\worklog'), path.join(home, 'projects\\worklog'));
    assert.equal(expandHome('/var/log/test'), '/var/log/test');
    assert.equal(expandHome('C:\\Users\\alice\\repos'), 'C:\\Users\\alice\\repos');
  });

  it('normalizes git common dir keys consistently across Windows slashes and case', () => {
    const mainKey = normalizeGitCommonDirKey('C:\\Users\\Alice\\Repos\\app\\.git', true);
    const worktreeKey = normalizeGitCommonDirKey(
      'c:/users/alice/repos/app/.git/worktrees/feat-win/',
      true,
    );
    assert.equal(mainKey, 'c:/users/alice/repos/app/.git');
    assert.equal(worktreeKey, mainKey);

    // POSIX remains case-sensitive
    const posixLower = normalizeGitCommonDirKey('/home/alice/Repos/app/.git', false);
    const posixUpper = normalizeGitCommonDirKey('/home/alice/repos/app/.git', false);
    assert.notEqual(posixLower, posixUpper);
  });

  it('normalizes Windows backslash paths, worktrees, and encoded Claude project dirs', () => {
    assert.equal(normalizeProjectName('C:\\Users\\alice\\Projects\\worklog-sync\\'), 'worklog-sync');
    assert.equal(
      normalizeProjectName('D:\\orca\\workspaces\\my-service\\sub'),
      'my-service',
    );
    assert.equal(
      normalizeProjectName('C:\\repos\\app\\.git\\worktrees\\feat-x'),
      'feat-x',
    );
    assert.equal(
      normalizeProjectName('C--Users-alice-projects-worklog-sync'),
      'worklog-sync',
    );
    assert.equal(
      normalizeProjectName('-home-user-IdeaProjects-worklog-sync'),
      'worklog-sync',
    );
  });

  it('extracts touched projects from Windows tool file paths and ignores .claude config', () => {
    assert.deepEqual(
      extractTouchedProjectsFromToolInput('Edit', {
        file_path: 'C:\\Users\\alice\\Projects\\my-app\\src\\index.ts',
      }),
      ['src'],
    );
    assert.deepEqual(
      extractTouchedProjectsFromToolInput('Write', {
        file_path: 'C:\\Users\\alice\\Projects\\my-app\\index.ts',
      }),
      ['my-app'],
    );
    assert.deepEqual(
      extractTouchedProjectsFromToolInput('Read', {
        file_path: 'C:\\Users\\alice\\.claude\\settings.json',
      }),
      [],
    );
  });
});
