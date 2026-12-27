import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  getOffsetLocalDate,
  isRawRecordInTimeWindow,
  isRecordCoveredByTimeline,
  parseDailyReportCronList,
  parseDailyReportCronTimes,
  parseDailyReportCutoffHHMM,
  resolveCronTriggerHHMM,
  resolveDailyReportRawWindow,
  resolveScheduledReportWindow,
  selectRolling24hReportItems,
  selectScheduledReportItems,
} from '../src/services/daily-report-window.js';
import type { TimelineItem } from '../src/db/sqlite.js';

function makeItem(overrides: Partial<TimelineItem>): TimelineItem {
  return {
    id: 1,
    date: '2026-12-12',
    startTime: '10:00',
    endTime: '11:00',
    project: 'worklog-sync',
    touchedProjects: ['worklog-sync'],
    title: 'test task',
    summary: 'test summary',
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

describe('daily-report-window', () => {
  it('parses cutoff HH:mm from cron expressions with fallback', () => {
    assert.equal(parseDailyReportCutoffHHMM('30 18 * * *'), '18:30');
    assert.equal(parseDailyReportCutoffHHMM('0 19 * * 1-5'), '19:00');
    assert.equal(parseDailyReportCutoffHHMM('5 9 * * *'), '09:05');
    assert.equal(parseDailyReportCutoffHHMM('off'), '18:00');
    assert.equal(parseDailyReportCutoffHHMM(''), '18:00');
    assert.equal(parseDailyReportCutoffHHMM('*/15 18 * * *'), '18:00');
    assert.equal(parseDailyReportCutoffHHMM('invalid', '17:30'), '17:30');
  });

  it('offsets local dates across month and year boundaries', () => {
    assert.equal(getOffsetLocalDate('2026-12-13', -1), '2026-12-12');
    assert.equal(getOffsetLocalDate('2026-03-01', -1), '2026-02-28');
    assert.equal(getOffsetLocalDate('2024-03-01', -1), '2024-02-29');
    assert.equal(getOffsetLocalDate('2026-01-01', -1), '2025-12-31');
    assert.equal(getOffsetLocalDate('2026-12-31', 1), '2027-01-01');
  });

  it('detects per-record timeline coverage across 18:30 cutoff sessions', () => {
    const existing = [
      { date: '2026-12-12', project: 'worklog-sync', startTime: '18:10', endTime: '18:30' },
    ];
    assert.equal(
      isRecordCoveredByTimeline(
        { date: '2026-12-12', project: 'worklog-sync', time: '18:15:22' },
        existing,
      ),
      true,
    );
    assert.equal(
      isRecordCoveredByTimeline(
        { date: '2026-12-12', project: 'worklog-sync', time: '18:30:59' },
        existing,
      ),
      true,
    );
    assert.equal(
      isRecordCoveredByTimeline(
        { date: '2026-12-12', project: 'worklog-sync', time: '18:31:00' },
        existing,
      ),
      false,
    );
    assert.equal(
      isRecordCoveredByTimeline(
        { date: '2026-12-12', project: 'other-repo', time: '18:15:00' },
        existing,
      ),
      false,
    );
  });

  it('selects rolling 24h items excluding ignored and pre-cutoff yesterday items', () => {
    const yesterday = [
      makeItem({ id: 1, date: '2026-12-12', startTime: '14:00', endTime: '18:30', title: 'before' }),
      makeItem({ id: 2, date: '2026-12-12', startTime: '20:10', endTime: '21:00', title: 'eve-2' }),
      makeItem({ id: 3, date: '2026-12-12', startTime: '18:35', endTime: '19:15', title: 'eve-1' }),
      makeItem({
        id: 4,
        date: '2026-12-12',
        startTime: '21:30',
        endTime: '22:00',
        status: 'ignored',
        title: 'eve-ignored',
      }),
    ];
    const today = [
      makeItem({ id: 5, date: '2026-12-13', startTime: '10:00', endTime: '12:00', title: 'today-1' }),
      makeItem({
        id: 6,
        date: '2026-12-13',
        startTime: '13:00',
        endTime: '13:30',
        status: 'ignored',
        title: 'today-ignored',
      }),
    ];

    const res = selectRolling24hReportItems(yesterday, today, '18:30');
    assert.equal(res.yesterdayEveningCount, 2);
    assert.deepEqual(
      res.items.map((i) => i.title),
      ['eve-1', 'eve-2', 'today-1'],
    );
  });

  it('parses multiple semicolon/newline-separated cron expressions and sorts trigger times', () => {
    assert.deepEqual(parseDailyReportCronList('30 18 * * *; 0 9 * * *'), [
      '30 18 * * *',
      '0 9 * * *',
    ]);
    assert.deepEqual(parseDailyReportCronTimes('30 18 * * *; 0 9 * * *'), ['09:00', '18:30']);
    assert.deepEqual(parseDailyReportCronTimes('0 9,18 * * *'), ['09:00', '18:00']);
    assert.deepEqual(parseDailyReportCronList('off'), []);
  });

  it('computes non-overlapping incremental windows for multi-slot dailyReportCron', () => {
    const multiCron = '0 9 * * *; 30 18 * * *';

    // 09:00 slot covers yesterday > 18:30 through today morning
    const morningWin = resolveScheduledReportWindow(multiCron, '09:00');
    assert.equal(morningWin.spansYesterday, true);
    assert.equal(morningWin.prevHHMM, '18:30');
    assert.equal(morningWin.windowLabel, '昨夜 18:30 ~ 今日 09:00');

    // 18:30 slot covers today > 09:00 through 18:30
    const eveningWin = resolveScheduledReportWindow(multiCron, '18:30');
    assert.equal(eveningWin.spansYesterday, false);
    assert.equal(eveningWin.prevHHMM, '09:00');
    assert.equal(eveningWin.windowLabel, '今日 09:00 ~ 18:30');

    const yesterday = [
      makeItem({ id: 1, date: '2026-12-15', startTime: '15:00', endTime: '18:30', title: 'y-day' }),
      makeItem({ id: 2, date: '2026-12-15', startTime: '20:00', endTime: '21:30', title: 'y-night' }),
    ];
    const today = [
      makeItem({ id: 3, date: '2026-12-16', startTime: '08:10', endTime: '08:50', title: 't-early' }),
      makeItem({ id: 4, date: '2026-12-16', startTime: '10:00', endTime: '11:30', title: 't-work' }),
    ];

    const morningRes = selectScheduledReportItems(yesterday, today.slice(0, 1), morningWin);
    assert.deepEqual(
      morningRes.items.map((i) => i.title),
      ['y-night', 't-early'],
    );

    const eveningRes = selectScheduledReportItems(yesterday, today, eveningWin);
    assert.deepEqual(
      eveningRes.items.map((i) => i.title),
      ['t-work'],
    );

    // When overnight has no new work, morning slot returns empty (no Feishu push)
    const emptyMorning = selectScheduledReportItems([yesterday[0]], [], morningWin);
    assert.equal(emptyMorning.items.length, 0);

    // Full today array (including post-09:00 item) must still exclude 10:00 from 09:00 slot
    const fullMorningRes = selectScheduledReportItems(yesterday, today, morningWin);
    assert.deepEqual(
      fullMorningRes.items.map((i) => i.title),
      ['y-night', 't-early'],
    );
  });

  it('resolves cron trigger HH:mm without minute-drift miscalculation', () => {
    const at = (h: number, m: number) => new Date(2026, 11, 27, h, m, 5);

    // Single slot eliminates minute drift
    assert.equal(resolveCronTriggerHHMM('0 9 * * *', at(9, 0)), '09:00');
    assert.equal(resolveCronTriggerHHMM('0 9 * * *', at(9, 1)), '09:00');
    assert.equal(resolveCronTriggerHHMM('0 9 * * *', at(9, 15)), '09:00');

    // Multi-hour cron maps to nearest slot
    assert.equal(resolveCronTriggerHHMM('0 9,18 * * *', at(9, 2)), '09:00');
    assert.equal(resolveCronTriggerHHMM('0 9,18 * * *', at(18, 3)), '18:00');

    // Midnight wrap
    assert.equal(resolveCronTriggerHHMM('0 9,23 * * *', at(0, 1)), '23:00');

    // Dynamic cron falls back to actual HH:mm
    assert.equal(resolveCronTriggerHHMM('*/30 * * * *', at(9, 31)), '09:31');
  });

  it('resolves and filters raw activity time windows accurately', () => {
    const multiCron = '0 9 * * *; 30 18 * * *';
    const morningWin = resolveScheduledReportWindow(multiCron, '09:00');
    const morningRawWin = resolveDailyReportRawWindow(
      '2026-12-27',
      '2026-12-26',
      '18:30',
      morningWin,
    );
    assert.equal(
      isRawRecordInTimeWindow({ date: '2026-12-26', time: '16:00:00' }, morningRawWin),
      false,
    );
    assert.equal(
      isRawRecordInTimeWindow({ date: '2026-12-26', time: '18:30:59' }, morningRawWin),
      false,
    );
    assert.equal(
      isRawRecordInTimeWindow({ date: '2026-12-26', time: '18:31:00' }, morningRawWin),
      true,
    );
    assert.equal(
      isRawRecordInTimeWindow({ date: '2026-12-26', time: '22:00:00' }, morningRawWin),
      true,
    );
    assert.equal(
      isRawRecordInTimeWindow({ date: '2026-12-27', time: '08:30:00' }, morningRawWin),
      true,
    );
    assert.equal(
      isRawRecordInTimeWindow({ date: '2026-12-27', time: '09:00:59' }, morningRawWin),
      true,
    );
    assert.equal(
      isRawRecordInTimeWindow({ date: '2026-12-27', time: '09:01:00' }, morningRawWin),
      false,
    );
    assert.equal(
      isRawRecordInTimeWindow({ date: '2026-12-27', time: '10:00:00' }, morningRawWin),
      false,
    );

    const eveningWin = resolveScheduledReportWindow(multiCron, '18:30');
    const eveningRawWin = resolveDailyReportRawWindow(
      '2026-12-27',
      '2026-12-26',
      '18:30',
      eveningWin,
    );
    assert.equal(
      isRawRecordInTimeWindow({ date: '2026-12-26', time: '22:00:00' }, eveningRawWin),
      false,
    );
    assert.equal(
      isRawRecordInTimeWindow({ date: '2026-12-27', time: '09:00:59' }, eveningRawWin),
      false,
    );
    assert.equal(
      isRawRecordInTimeWindow({ date: '2026-12-27', time: '09:01:00' }, eveningRawWin),
      true,
    );
    assert.equal(
      isRawRecordInTimeWindow({ date: '2026-12-27', time: '18:30:59' }, eveningRawWin),
      true,
    );
    assert.equal(
      isRawRecordInTimeWindow({ date: '2026-12-27', time: '18:31:00' }, eveningRawWin),
      false,
    );

    const manualRawWin = resolveDailyReportRawWindow(
      '2026-12-27',
      '2026-12-26',
      '18:30',
      null,
    );
    assert.equal(
      isRawRecordInTimeWindow({ date: '2026-12-26', time: '18:30:59' }, manualRawWin),
      false,
    );
    assert.equal(
      isRawRecordInTimeWindow({ date: '2026-12-26', time: '18:31:00' }, manualRawWin),
      true,
    );
    assert.equal(
      isRawRecordInTimeWindow({ date: '2026-12-27', time: '23:59:59' }, manualRawWin),
      true,
    );
  });

  it('matches cross-project touchedProjects in timeline coverage check', () => {
    const existing = [
      {
        date: '2026-12-26',
        project: 'proj-b',
        touchedProjects: ['proj-b', 'proj-a'],
        startTime: '15:50',
        endTime: '16:20',
      },
    ];
    assert.equal(
      isRecordCoveredByTimeline(
        { date: '2026-12-26', project: 'proj-a', time: '16:00:00' },
        existing,
      ),
      true,
    );
    assert.equal(
      isRecordCoveredByTimeline(
        { date: '2026-12-26', project: 'proj-c', time: '16:00:00' },
        existing,
      ),
      false,
    );
    assert.equal(
      isRecordCoveredByTimeline(
        { date: '2026-12-26', project: 'proj-a', time: '16:25:00' },
        existing,
      ),
      false,
    );
  });
});
