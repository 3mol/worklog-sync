import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WorklogDatabase } from '../src/db/sqlite.js';
import {
  computePeriodStats,
  getMonthDateBounds,
  getMonthKey,
  isValidMonthKey,
} from '../src/services/analytics.js';
import {
  computePeriodAllocation,
  hydratePeriodicReportStats,
  PeriodValidationError,
  renderPeriodicReportExportMarkdown,
  resolvePeriodBounds,
  runPeriodicReport,
} from '../src/services/periodic-reports.js';

function createTempDb(): { db: WorklogDatabase; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-periodic-test-'));
  const dbPath = path.join(dir, 'test.db');
  const db = new WorklogDatabase(dbPath);
  // Force deterministic offline fallback mode regardless of local .env
  db.setRawSettingsOverrides({ openaiApiKey: '', feishuWebhookUrl: '' });
  return {
    db,
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('monthly date bounds and key helpers handle leap years and validation', () => {
  assert.equal(isValidMonthKey('2026-12'), true);
  assert.equal(isValidMonthKey('2026-13'), false);
  assert.equal(isValidMonthKey('2026-1'), false);
  assert.equal(getMonthKey('2026-12-17'), '2026-12');

  const leapFeb = getMonthDateBounds('2024-02');
  assert.equal(leapFeb.startDate, '2024-02-01');
  assert.equal(leapFeb.endDate, '2024-02-29');
  assert.equal(leapFeb.dates.length, 29);

  const nonLeapFeb = getMonthDateBounds('2026-02');
  assert.equal(nonLeapFeb.endDate, '2026-02-28');
  assert.equal(nonLeapFeb.dates.length, 28);

  assert.throws(() => getMonthDateBounds('2026-00'));
});

test('computePeriodStats filters ignored/excluded items and deduplicates active minutes', () => {
  const { db, cleanup } = createTempDb();
  try {
    const inserted = db.insertTimelineItems([
      {
        date: '2026-12-14',
        startTime: '09:00',
        endTime: '11:00',
        project: 'alpha',
        touchedProjects: ['alpha'],
        title: '核心架构重构',
        summary: '完成核心模块拆分与接口收敛',
        category: '重构优化',
        source: 'claude-code',
        selected: true,
        rawCount: 5,
      },
      {
        date: '2026-12-14',
        startTime: '10:00',
        endTime: '11:30',
        project: 'beta',
        touchedProjects: ['beta'],
        title: '修复线上超时问题',
        summary: '定位连接池泄露并修复',
        category: 'Bug修复',
        source: 'git',
        selected: true,
        rawCount: 3,
      },
      {
        date: '2026-12-15',
        startTime: '14:00',
        endTime: '15:00',
        project: 'noise',
        touchedProjects: ['noise'],
        title: '排除项目记录',
        summary: '应被 excludeProjects 过滤',
        category: '其他',
        source: 'claude-code',
        selected: false,
        rawCount: 1,
      },
    ]);

    // Mark nothing ignored yet; exclude 'noise'
    assert.equal(inserted.length, 3);
    const items = db.listTimelineItemsByDateRange('2026-12-14', '2026-12-20');
    const stats = computePeriodStats(items, {
      startDate: '2026-12-14',
      endDate: '2026-12-20',
      excludeProjects: ['noise'],
    });

    assert.equal(stats.itemCount, 2);
    assert.equal(stats.activeDays, 1);
    assert.equal(stats.allocatedMinutes, 120 + 90);
    assert.equal(stats.activeMinutes, 150); // 09:00-11:30 merged
    assert.equal(stats.projectSlices[0].key, 'alpha');
  } finally {
    cleanup();
  }
});

test('periodic_reports CRUD, weekly/monthly fallback generation, patch, and export', async () => {
  const { db, cleanup } = createTempDb();
  try {
    db.setExcludeProjects(['noise']);
    const items = db.insertTimelineItems([
      {
        date: '2026-12-07',
        startTime: '09:30',
        endTime: '12:00',
        project: 'worklog-sync',
        touchedProjects: ['worklog-sync'],
        title: '设计周报与亮点数据模型',
        summary: '完成 SQLite periodic_reports 表设计与周期统计聚合',
        category: '功能开发',
        source: 'claude-code',
        selected: true,
        rawCount: 8,
      },
      {
        date: '2026-12-15',
        startTime: '14:00',
        endTime: '16:30',
        project: 'worklog-sync',
        touchedProjects: ['worklog-sync'],
        title: '优化并发扫描去重逻辑',
        summary: '修复多源扫描窗口重复聚合问题',
        category: 'Bug修复',
        source: 'git',
        selected: true,
        rawCount: 4,
      },
      {
        date: '2026-12-16',
        startTime: '10:00',
        endTime: '11:00',
        project: 'other-app',
        touchedProjects: ['other-app'],
        title: '调研月报跨周汇总提示词',
        summary: '验证结构化 JSON 输出稳定性',
        category: '方案调研',
        source: 'claude-code',
        selected: true,
        rawCount: 3,
      },
      {
        date: '2026-12-16',
        startTime: '18:00',
        endTime: '18:30',
        project: 'noise',
        touchedProjects: ['noise'],
        title: '噪音项目',
        summary: '应被过滤',
        category: '其他',
        source: 'claude-code',
        selected: false,
        rawCount: 1,
      },
    ]);

    const availableWeeks = db.listAvailablePeriods('week', ['noise']);
    assert.equal(availableWeeks.length, 2);
    assert.equal(availableWeeks[0].periodKey, '2026-W51');
    assert.equal(availableWeeks[1].periodKey, '2026-W50');

    const availableMonths = db.listAvailablePeriods('month', ['noise']);
    assert.equal(availableMonths.length, 1);
    assert.equal(availableMonths[0].periodKey, '2026-12');
    assert.equal(availableMonths[0].itemCount, 3);

    // Generate weekly report for W51
    const weekRes = await runPeriodicReport(db, {
      periodType: 'week',
      periodKey: '2026-W51',
      notify: false,
    });
    assert.equal(weekRes.hasWorklog, true);
    assert.ok(weekRes.report);
    assert.equal(weekRes.report.periodKey, '2026-W51');
    assert.equal(weekRes.report.itemCount, 2);
    assert.equal(weekRes.report.stats?.dailyBreakdown?.length, 7);
    assert.equal(weekRes.report.stats?.weeklyBreakdown, undefined);
    const savedWeek = db.getPeriodicReport('week', '2026-W51');
    assert.equal(savedWeek?.stats?.dailyBreakdown?.length, 7);
    assert.ok(weekRes.report.highlights.length >= 2);
    const validIds = new Set(items.map((i) => i.id));
    for (const hl of weekRes.report.highlights) {
      assert.ok(hl.evidenceItemIds.length > 0);
      for (const id of hl.evidenceItemIds) {
        assert.equal(validIds.has(id), true);
      }
    }

    // Generate monthly report for 2026-12
    const monthRes = await runPeriodicReport(db, {
      periodType: 'month',
      periodKey: '2026-12',
      notify: false,
    });
    assert.equal(monthRes.hasWorklog, true);
    assert.ok(monthRes.report);
    assert.equal(monthRes.report.periodKey, '2026-12');
    assert.equal(monthRes.report.itemCount, 3);
    assert.ok((monthRes.report.stats?.weeklyBreakdown?.length ?? 0) >= 4);
    assert.equal(monthRes.report.stats?.dailyBreakdown, undefined);
    assert.ok(monthRes.report.reportMarkdown.includes('本月核心产出'));

    // computePeriodAllocation & hydratePeriodicReportStats for legacy stats without breakdown
    const liveWeekAlloc = computePeriodAllocation(db, 'week', '2026-W51');
    assert.equal(liveWeekAlloc.stats.dailyBreakdown?.length, 7);
    assert.equal(liveWeekAlloc.stats.activeDays, 2);

    const legacyMonthReport = {
      ...monthRes.report,
      stats: monthRes.report.stats
        ? { ...monthRes.report.stats, weeklyBreakdown: undefined }
        : null,
    };
    const hydratedMonth = hydratePeriodicReportStats(db, legacyMonthReport);
    assert.ok((hydratedMonth.stats?.weeklyBreakdown?.length ?? 0) >= 4);

    // Patch report markdown and pushed state
    const patched = db.patchPeriodicReport('month', '2026-12', {
      reportMarkdown: '## 本月核心产出\n- 手动微调后保存',
      pushed: true,
    });
    assert.ok(patched);
    assert.equal(patched.reportMarkdown, '## 本月核心产出\n- 手动微调后保存');
    assert.equal(patched.pushed, true);

    // Regenerating without notify resets pushed to false
    const regenerated = await runPeriodicReport(db, {
      periodType: 'month',
      periodKey: '2026-12',
      notify: false,
    });
    assert.ok(regenerated.report);
    assert.equal(regenerated.report.pushed, false);

    // Render export markdown
    const exportedWeek = renderPeriodicReportExportMarkdown(weekRes.report);
    assert.ok(exportedWeek.includes('- 每日投入：'));
    const exported = renderPeriodicReportExportMarkdown({
      ...patched,
      stats: monthRes.report.stats,
    });
    assert.ok(exported.includes('# 月报 · 2026-12'));
    assert.ok(exported.includes('- 各周投入：'));
    assert.ok(exported.includes('## 本月工作亮点'));
    assert.ok(exported.includes('手动微调后保存'));

    // Validation error on invalid periodKey
    assert.throws(() => resolvePeriodBounds('month', '2026-99'), PeriodValidationError);
    assert.throws(() => resolvePeriodBounds('week', 'bad-week'), PeriodValidationError);

    // Token usage recording for weekly_report and monthly_report
    db.recordTokenUsage({
      operation: 'weekly_report',
      model: 'gpt-4o-mini',
      targetDate: '2026-W51',
      promptTokens: 1200,
      completionTokens: 450,
      totalTokens: 1650,
      durationMs: 1800,
      success: true,
    });
    db.recordTokenUsage({
      operation: 'monthly_report',
      model: 'gpt-4o-mini',
      targetDate: '2026-12',
      promptTokens: 2500,
      completionTokens: 700,
      totalTokens: 3200,
      durationMs: 2600,
      success: true,
    });
    const tokenStats = db.getTokenUsageStats(30, 10);
    assert.equal(tokenStats.summary.callCount, 2);
    assert.equal(tokenStats.summary.totalTokens, 4850);
    assert.equal(
      tokenStats.byOperation.some((op) => op.operation === 'weekly_report' && op.totalTokens === 1650),
      true,
    );
    assert.equal(
      tokenStats.byOperation.some((op) => op.operation === 'monthly_report' && op.totalTokens === 3200),
      true,
    );
  } finally {
    cleanup();
  }
});
