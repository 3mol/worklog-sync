import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { WorklogDatabase } from '../src/db/sqlite.js';
import { getIsoWeekKey } from '../src/services/analytics.js';
import { runPeriodicReport } from '../src/services/periodic-reports.js';
import { getTodayLocalDate, runDailyReport } from '../src/services/pipeline.js';

function createTempDb(): {
  db: WorklogDatabase;
  cleanup: () => void;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-activity-logs-test-'));
  const dbPath = path.join(dir, 'test.db');
  const db = new WorklogDatabase(dbPath);
  const nonexistent = path.join(dir, 'does-not-exist');
  db.setRawSettingsOverrides({
    claudeHistoryPath: path.join(nonexistent, 'history.jsonl'),
    claudeProjectsDir: path.join(nonexistent, 'projects'),
    orcaConfigDir: path.join(nonexistent, 'orca'),
    piSessionsDir: path.join(nonexistent, 'pi'),
    gitScanDirs: [],
    openaiApiKey: '',
    feishuWebhookUrl: '',
  });
  return {
    db,
    cleanup: () => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('activity-logs SQLite persistence and pipeline integration', () => {
  it('stores logs, isolates by week, filters by category/status, and preserves full week summary', () => {
    const { db, cleanup } = createTempDb();
    try {
      const w51Ts1 = new Date(2026, 11, 15, 10, 0, 0).getTime(); // 2026-W51
      const w52Ts1 = new Date(2026, 11, 22, 9, 0, 0).getTime(); // 2026-W52
      const w52Ts2 = new Date(2026, 11, 23, 18, 30, 0).getTime(); // 2026-W52
      const w52Ts3 = new Date(2026, 11, 24, 19, 0, 0).getTime(); // 2026-W52

      db.recordActivityLog({
        category: 'scan',
        action: 'cron_scan',
        triggerSource: 'cron',
        status: 'skipped',
        summary: 'w51 scan skipped',
        details: { rawCount: 0 },
        createdAt: w51Ts1,
      });

      db.recordActivityLog({
        category: 'scan',
        action: 'cron_scan',
        triggerSource: 'cron',
        status: 'success',
        summary: 'w52 scan success',
        details: { rawCount: 12, newRawInserted: 5 },
        durationMs: 120,
        createdAt: w52Ts1,
      });
      db.recordActivityLog({
        category: 'daily_report',
        action: 'daily_report_run',
        triggerSource: 'cron',
        status: 'skipped',
        targetDate: '2026-12-23',
        summary: 'w52 daily report skipped',
        details: { itemCount: 0 },
        createdAt: w52Ts2,
      });
      db.recordActivityLog({
        category: 'bitable_report',
        action: 'bitable_report',
        triggerSource: 'manual',
        status: 'failed',
        targetDate: '2026-12-24',
        summary: 'w52 bitable failed',
        details: { error: 'network timeout', reportedCount: 0 },
        durationMs: 2500,
        createdAt: w52Ts3,
      });

      const allW52 = db.listActivityLogsByWeek('2026-W52');
      assert.equal(allW52.totalMatched, 3);
      assert.equal(allW52.summary.total, 3);
      assert.equal(allW52.summary.success, 1);
      assert.equal(allW52.summary.skipped, 1);
      assert.equal(allW52.summary.failed, 1);
      assert.equal(allW52.summary.byCategory.scan, 1);
      assert.equal(allW52.summary.byCategory.daily_report, 1);
      assert.equal(allW52.summary.byCategory.bitable_report, 1);
      // Newest-first order
      assert.deepEqual(
        allW52.items.map((i) => i.summary),
        ['w52 bitable failed', 'w52 daily report skipped', 'w52 scan success'],
      );
      assert.deepEqual(allW52.items[2].details, { rawCount: 12, newRawInserted: 5 });

      const filtered = db.listActivityLogsByWeek('2026-W52', {
        category: 'bitable_report',
        status: 'failed',
      });
      assert.equal(filtered.totalMatched, 1);
      assert.equal(filtered.items[0].details.error, 'network timeout');
      // Summary remains unfiltered for the week
      assert.equal(filtered.summary.total, 3);

      const weeks = db.listAvailableActivityLogWeeks();
      assert.deepEqual(
        weeks.map((w) => ({ weekKey: w.weekKey, total: w.total, failed: w.failed })),
        [
          { weekKey: '2026-W52', total: 3, failed: 1 },
          { weekKey: '2026-W51', total: 1, failed: 0 },
        ],
      );
    } finally {
      cleanup();
    }
  });

  it('persists activity logs when running daily and weekly reports', async () => {
    const { db, cleanup } = createTempDb();
    try {
      const today = getTodayLocalDate();
      const weekKey = getIsoWeekKey(new Date());

      db.insertTimelineItems([
        {
          date: today,
          startTime: '10:00',
          endTime: '11:30',
          project: 'worklog-sync',
          touchedProjects: ['worklog-sync'],
          title: '实现运行日志模块',
          summary: '补充 SQLite 表与设置页视图',
          category: '功能开发',
          source: 'claude-code',
          selected: true,
          rawCount: 3,
        },
      ]);

      const dailyRes = await runDailyReport(db, {
        date: today,
        notify: false,
        triggerSource: 'cron',
      });
      assert.equal(dailyRes.hasWorklog, true);

      const weeklyRes = await runPeriodicReport(db, {
        periodType: 'week',
        periodKey: weekKey,
        notify: false,
        triggerSource: 'manual',
      });
      assert.equal(weeklyRes.hasWorklog, true);

      const logs = db.listActivityLogsByWeek(weekKey);
      const dailyLog = logs.items.find((i) => i.category === 'daily_report');
      const weeklyLog = logs.items.find((i) => i.category === 'weekly_report');

      assert.ok(dailyLog, 'expected daily_report log');
      assert.equal(dailyLog.triggerSource, 'cron');
      assert.equal(dailyLog.status, 'success');
      assert.equal(dailyLog.targetDate, today);
      assert.equal(dailyLog.details.itemCount, 1);

      assert.ok(weeklyLog, 'expected weekly_report log');
      assert.equal(weeklyLog.triggerSource, 'manual');
      assert.equal(weeklyLog.status, 'success');
      assert.equal(weeklyLog.targetDate, weekKey);
      assert.equal(weeklyLog.details.itemCount, 1);
    } finally {
      cleanup();
    }
  });
});
