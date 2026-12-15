import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  getOffsetLocalDate,
  isRecordCoveredByTimeline,
  parseDailyReportCronList,
  parseDailyReportCronTimes,
  parseDailyReportCutoffHHMM,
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
  });
});
