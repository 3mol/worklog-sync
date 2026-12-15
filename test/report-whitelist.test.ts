import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_REPORT_WHITELIST,
  classifyWhitelistRule,
  compileWhitelistRule,
  findMatchingWhitelistRule,
  isProjectAllowedForReport,
  matchWhitelistRules,
  validateWhitelistRules,
} from '../src/services/report-whitelist.js';

describe('report-whitelist', () => {
  it('defaults to empty whitelist (no restriction until user configures rules)', () => {
    assert.deepEqual(DEFAULT_REPORT_WHITELIST, []);
    assert.equal(isProjectAllowedForReport('any-project', DEFAULT_REPORT_WHITELIST), true);
    assert.equal(
      isProjectAllowedForReport('secret-project', DEFAULT_REPORT_WHITELIST, ['secret-project']),
      false,
    );
  });

  it('supports exact project name matching including dots and hyphens', () => {
    assert.equal(classifyWhitelistRule('my.app'), 'exact');
    assert.equal(classifyWhitelistRule('worklog-sync'), 'exact');

    assert.equal(matchWhitelistRules('my.app', ['my.app']), true);
    assert.equal(matchWhitelistRules('myXapp', ['my.app']), false);
    assert.equal(matchWhitelistRules('my.app-v2', ['my.app']), false);
  });

  it('supports wildcard (* and ?) matching anchored to full project name', () => {
    assert.equal(classifyWhitelistRule('acme*'), 'wildcard');
    assert.equal(classifyWhitelistRule('svc-?'), 'wildcard');

    const rules = ['acme*', 'svc-?'];
    assert.equal(matchWhitelistRules('acme', rules), true);
    assert.equal(matchWhitelistRules('acme-backend', rules), true);
    assert.equal(matchWhitelistRules('my-acme', rules), false);
    assert.equal(matchWhitelistRules('svc-1', rules), true);
    assert.equal(matchWhitelistRules('svc-12', rules), false);
  });

  it('supports /pattern/flags and raw regex matching deterministically', () => {
    assert.equal(classifyWhitelistRule('/^team-[a-z]+$/i'), 'regex');
    assert.equal(classifyWhitelistRule('^(alpha|beta)-\\d+$'), 'regex');
    assert.equal(classifyWhitelistRule('^core.*'), 'regex');

    const rules = ['/^team-[a-z]+$/i', '^(alpha|beta)-\\d+$', '/^proj-/g'];
    assert.equal(matchWhitelistRules('TEAM-API', rules), true);
    assert.equal(matchWhitelistRules('alpha-42', rules), true);
    assert.equal(matchWhitelistRules('gamma-42', rules), false);

    // Ensure stateful /g flag does not cause alternating false negatives
    const compiled = compileWhitelistRule('/^proj-/g');
    assert.equal(compiled.test('proj-one'), true);
    assert.equal(compiled.test('proj-one'), true);
    assert.equal(compiled.test('proj-two'), true);
  });

  it('enforces excludeProjects precedence over whitelist', () => {
    const whitelist = ['team-*', 'shared-lib'];
    const excluded = ['team-sandbox'];

    assert.equal(isProjectAllowedForReport('team-api', whitelist, excluded), true);
    assert.equal(isProjectAllowedForReport('shared-lib', whitelist, excluded), true);
    assert.equal(isProjectAllowedForReport('team-sandbox', whitelist, excluded), false);
    assert.equal(isProjectAllowedForReport('personal-notes', whitelist, excluded), false);
  });

  it('validates and normalizes whitelist rules and rejects invalid regexes', () => {
    const ok = validateWhitelistRules(['  team-* ', 'team-*', '', '/^work-.+/i']);
    assert.equal(ok.valid, true);
    if (ok.valid) {
      assert.deepEqual(ok.rules, ['team-*', '/^work-.+/i']);
    }

    const badSlash = validateWhitelistRules(['/[unclosed/']);
    assert.equal(badSlash.valid, false);

    const badRaw = validateWhitelistRules(['^(unclosed']);
    assert.equal(badRaw.valid, false);
  });

  it('returns the first matching whitelist rule or null', () => {
    const rules = ['team-*', '/^work-.+/i', 'exact-proj'];
    assert.equal(findMatchingWhitelistRule('team-api', rules), 'team-*');
    assert.equal(findMatchingWhitelistRule('WORK-CLI', rules), '/^work-.+/i');
    assert.equal(findMatchingWhitelistRule('exact-proj', rules), 'exact-proj');
    assert.equal(findMatchingWhitelistRule('personal-app', rules), null);
    assert.equal(findMatchingWhitelistRule('any-proj', []), null);
  });
});
