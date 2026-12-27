import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ActivityLogValidationError,
  isValidActivityLogCategory,
  isValidActivityLogStatus,
  resolveActivityLogWeekPagination,
  resolveLogDateAndWeek,
  shiftIsoWeekKey,
} from '../src/services/activity-logs.js';

describe('activity-logs pure helpers', () => {
  it('validates activity log categories and statuses', () => {
    assert.equal(isValidActivityLogCategory('scan'), true);
    assert.equal(isValidActivityLogCategory('analyze'), true);
    assert.equal(isValidActivityLogCategory('daily_report'), true);
    assert.equal(isValidActivityLogCategory('weekly_report'), true);
    assert.equal(isValidActivityLogCategory('monthly_report'), true);
    assert.equal(isValidActivityLogCategory('bitable_report'), true);
    assert.equal(isValidActivityLogCategory('bot_notify'), true);
    assert.equal(isValidActivityLogCategory('unknown'), false);

    assert.equal(isValidActivityLogStatus('success'), true);
    assert.equal(isValidActivityLogStatus('skipped'), true);
    assert.equal(isValidActivityLogStatus('failed'), true);
    assert.equal(isValidActivityLogStatus('pending'), false);
  });

  it('resolves local date and ISO weekKey from timestamps', () => {
    const ts = new Date(2026, 11, 27, 10, 30, 0).getTime(); // Sunday 2026-12-27
    const res = resolveLogDateAndWeek(ts);
    assert.equal(res.localDate, '2026-12-27');
    assert.equal(res.weekKey, '2026-W52');
  });

  it('shifts ISO week keys across year boundaries', () => {
    assert.equal(shiftIsoWeekKey('2026-W01', -1), '2025-W52');
    assert.equal(shiftIsoWeekKey('2025-W52', 1), '2026-W01');
    assert.equal(shiftIsoWeekKey('2026-W52', -1), '2026-W51');
  });

  it('resolves weekly pagination metadata and rejects invalid week keys', () => {
    const now = new Date(2026, 11, 27, 10, 0, 0); // 2026-W52
    const current = resolveActivityLogWeekPagination(undefined, now);
    assert.equal(current.weekKey, '2026-W52');
    assert.equal(current.weekStart, '2026-12-21');
    assert.equal(current.weekEnd, '2026-12-27');
    assert.equal(current.prevWeekKey, '2026-W51');
    assert.equal(current.nextWeekKey, '2026-W53');
    assert.equal(current.isCurrentWeek, true);

    const earlier = resolveActivityLogWeekPagination('2026-W50', now);
    assert.equal(earlier.weekKey, '2026-W50');
    assert.equal(earlier.prevWeekKey, '2026-W49');
    assert.equal(earlier.nextWeekKey, '2026-W51');
    assert.equal(earlier.isCurrentWeek, false);

    assert.throws(
      () => resolveActivityLogWeekPagination('2026-50', now),
      (err) => err instanceof ActivityLogValidationError,
    );
  });
});
