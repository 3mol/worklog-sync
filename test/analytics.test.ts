import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildDailyPieSummaries,
  buildWeeklyPieSummaries,
  computePeriodStats,
  computeTimeAllocation,
  getWeekDateBounds,
  mergeIntervalMinutes,
  parseLocalDate,
} from '../src/services/analytics.js';
import type { TimelineItem } from '../src/db/sqlite.js';

function makeItem(overrides: Partial<TimelineItem>): TimelineItem {
  return {
    id: 1,
    date: '2026-12-09',
    startTime: '09:00',
    endTime: '10:00',
    project: 'worklog-sync',
    touchedProjects: ['worklog-sync'],
    title: 'feature',
    summary: 'summary',
    category: '功能开发',
    source: 'claude-code',
    status: 'draft',
    selected: true,
    feishuRecordId: null,
    rawCount: 1,
    version: 1,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

describe('time allocation analytics', () => {
  it('validates dates and computes ISO week bounds (Mon-Sun)', () => {
    const d = parseLocalDate('2026-12-09');
    assert.equal(d.getFullYear(), 2026);
    assert.throws(() => parseLocalDate('2026-02-30'));
    assert.throws(() => parseLocalDate('not-a-date'));

    const bounds = getWeekDateBounds('2026-12-09'); // Wednesday
    assert.equal(bounds.startDate, '2026-12-07');
    assert.equal(bounds.endDate, '2026-12-13');
    assert.equal(bounds.dates.length, 7);
    assert.equal(bounds.weekKey, '2026-W50');
  });

  it('merges overlapping intervals accurately for net active duration', () => {
    assert.equal(mergeIntervalMinutes([]), 0);
    assert.equal(
      mergeIntervalMinutes([
        [540, 600], // 09:00-10:00 (60m)
        [570, 630], // 09:30-10:30 (overlaps 30m -> merged 09:00-10:30 = 90m)
        [720, 750], // 12:00-12:30 (30m)
      ]),
      120,
    );
  });

  it('computes daily allocation distinguishing net activeMinutes vs gross allocatedMinutes', () => {
    const items = [
      makeItem({ id: 1, startTime: '09:00', endTime: '10:00', category: '功能开发', project: 'app-a' }),
      makeItem({ id: 2, startTime: '09:30', endTime: '10:30', category: 'Bug修复', project: 'app-b' }),
      makeItem({ id: 3, startTime: '11:00', endTime: '11:30', category: '其他', project: 'excluded-proj' }),
      makeItem({ id: 4, startTime: '14:00', endTime: '15:00', status: 'ignored', project: 'app-a' }),
    ];

    const result = computeTimeAllocation(items, {
      mode: 'day',
      date: '2026-12-09',
      groupBy: 'category',
      includeExcluded: false,
      excludeProjects: ['excluded-proj'],
    });

    assert.equal(result.itemCount, 2);
    assert.equal(result.allocatedMinutes, 120); // 60 + 60 gross
    assert.equal(result.activeMinutes, 90); // 09:00-10:30 net merged
    assert.equal(result.slices.length, 2);
    assert.equal(result.slices[0].minutes, 60);
    assert.equal(result.slices[1].minutes, 60);
  });

  it('aggregates daily pie charts into weekly stats without overlap inflation', () => {
    const items = [
      makeItem({ id: 1, date: '2026-12-07', startTime: '09:00', endTime: '11:00', project: 'alpha', category: '功能开发' }), // 120m
      makeItem({ id: 2, date: '2026-12-07', startTime: '10:00', endTime: '11:30', project: 'beta', category: 'Bug修复' }), // 90m; merged day active = 150m
      makeItem({ id: 3, date: '2026-12-09', startTime: '14:00', endTime: '16:00', project: 'alpha', category: '重构优化' }), // 120m
    ];

    const dailyPies = buildDailyPieSummaries(items, {
      startDate: '2026-12-07',
      endDate: '2026-12-13',
    });
    assert.equal(dailyPies.length, 7);
    assert.equal(dailyPies[0].activeMinutes, 150);
    assert.equal(dailyPies[0].allocatedMinutes, 210);
    assert.equal(dailyPies[0].topProject, 'alpha');
    assert.equal(dailyPies[1].itemCount, 0);
    assert.equal(dailyPies[2].activeMinutes, 120);

    const weekStats = computePeriodStats(items, {
      startDate: '2026-12-07',
      endDate: '2026-12-13',
      granularity: 'week',
    });
    assert.equal(weekStats.dailyBreakdown?.length, 7);
    assert.equal(weekStats.weeklyBreakdown, undefined);
    assert.equal(weekStats.activeDays, 2);
    assert.equal(weekStats.activeMinutes, 270);
    assert.equal(weekStats.allocatedMinutes, 330);
    assert.equal(weekStats.projectSlices[0].key, 'alpha');
    assert.equal(weekStats.projectSlices[0].minutes, 240);
    assert.equal(weekStats.projectSlices[1].key, 'beta');
    assert.equal(weekStats.projectSlices[1].minutes, 90);
  });

  it('aggregates weekly pie charts into monthly stats in chronological order', () => {
    const items = [
      makeItem({ id: 1, date: '2026-12-01', startTime: '09:00', endTime: '11:00', project: 'alpha' }), // W49: 120m
      makeItem({ id: 2, date: '2026-12-08', startTime: '09:00', endTime: '10:30', project: 'beta' }), // W50: 90m
      makeItem({ id: 3, date: '2026-12-08', startTime: '09:30', endTime: '11:00', project: 'alpha' }), // W50 overlap: gross 90m, net 120m
      makeItem({ id: 4, date: '2026-12-29', startTime: '13:00', endTime: '14:00', project: 'gamma' }), // W53: 60m
    ];

    const dailyPies = buildDailyPieSummaries(items, {
      startDate: '2026-12-01',
      endDate: '2026-12-31',
    });
    const weeklyPies = buildWeeklyPieSummaries(dailyPies);
    assert.equal(weeklyPies.length, 5);
    assert.equal(weeklyPies[0].weekKey, '2026-W49');
    assert.equal(weeklyPies[0].startDate, '2026-12-01');
    assert.equal(weeklyPies[0].endDate, '2026-12-06');
    assert.equal(weeklyPies[1].weekKey, '2026-W50');
    assert.equal(weeklyPies[1].activeMinutes, 120);
    assert.equal(weeklyPies[1].allocatedMinutes, 180);

    const monthStats = computePeriodStats(items, {
      startDate: '2026-12-01',
      endDate: '2026-12-31',
      granularity: 'month',
    });
    assert.equal(monthStats.weeklyBreakdown?.length, 5);
    assert.equal(monthStats.dailyBreakdown, undefined);
    assert.equal(monthStats.activeDays, 3);
    assert.equal(monthStats.activeMinutes, 120 + 120 + 60);
    assert.equal(monthStats.allocatedMinutes, 120 + 180 + 60);
    assert.equal(monthStats.projectSlices[0].key, 'alpha');
    assert.equal(monthStats.projectSlices[0].minutes, 210);
  });
});
