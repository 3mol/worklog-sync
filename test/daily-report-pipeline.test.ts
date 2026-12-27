import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { WorklogDatabase } from '../src/db/sqlite.js';
import {
  getOffsetLocalDate,
  getPendingBlocksFromDb,
  getTodayLocalDate,
  runDailyReport,
} from '../src/services/pipeline.js';

function createTempDb(): {
  db: WorklogDatabase;
  dir: string;
  cleanup: () => void;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-daily-pipeline-test-'));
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
    dailyReportCron: '0 9 * * *; 30 18 * * *',
  });
  return {
    db,
    dir,
    cleanup: () => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function localTs(dateStr: string, hh: number, mm: number, ss = 0): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d, hh, mm, ss, 0).getTime();
}

describe('daily-report pipeline window scoping', () => {
  it('only analyzes raw activities inside the scheduled slot window for 09:00 and 18:30', async () => {
    const { db, cleanup } = createTempDb();
    try {
      const today = getTodayLocalDate();
      const yesterday = getOffsetLocalDate(today, -1);

      db.insertRawActivities([
        {
          source: 'claude-code',
          sessionId: 's-y-afternoon',
          project: 'proj-a',
          timestamp: localTs(yesterday, 16, 0),
          userPrompt: 'yesterday afternoon work',
        },
        {
          source: 'claude-code',
          sessionId: 's-y-night',
          project: 'proj-a',
          timestamp: localTs(yesterday, 20, 30),
          userPrompt: 'yesterday evening work',
        },
        {
          source: 'claude-code',
          sessionId: 's-t-early',
          project: 'proj-a',
          timestamp: localTs(today, 8, 30),
          userPrompt: 'today early morning work',
        },
        {
          source: 'claude-code',
          sessionId: 's-t-mid',
          project: 'proj-a',
          timestamp: localTs(today, 10, 30),
          userPrompt: 'today mid morning work',
        },
      ]);

      const morningRes = await runDailyReport(db, {
        date: today,
        notify: false,
        scheduledTriggerHHMM: '09:00',
      });

      assert.equal(morningRes.hasWorklog, true);
      assert.equal(morningRes.report?.windowLabel, '昨夜 18:30 ~ 今日 09:00');
      assert.equal(morningRes.report?.itemCount, 2);

      const yesterdayItemsAfterMorning = db.listTimelineItems(yesterday);
      assert.deepEqual(
        yesterdayItemsAfterMorning.map((i) => i.startTime),
        ['20:30'],
      );

      const todayItemsAfterMorning = db.listTimelineItems(today);
      assert.deepEqual(
        todayItemsAfterMorning.map((i) => i.startTime),
        ['08:30'],
      );

      const eveningRes = await runDailyReport(db, {
        date: today,
        notify: false,
        scheduledTriggerHHMM: '18:30',
      });

      assert.equal(eveningRes.hasWorklog, true);
      assert.equal(eveningRes.report?.windowLabel, '今日 09:00 ~ 18:30');
      assert.equal(eveningRes.report?.itemCount, 1);

      // Yesterday afternoon 16:00 must still never be analyzed into timeline_items
      const yesterdayItemsAfterEvening = db.listTimelineItems(yesterday);
      assert.deepEqual(
        yesterdayItemsAfterEvening.map((i) => i.startTime),
        ['20:30'],
      );

      const todayItemsAfterEvening = db.listTimelineItems(today);
      assert.deepEqual(
        todayItemsAfterEvening.map((i) => i.startTime).sort(),
        ['08:30', '10:30'],
      );
    } finally {
      cleanup();
    }
  });

  it('treats cross-project touchedProjects as covered in hasTimelineCoverage and getPendingBlocksFromDb', () => {
    const { db, cleanup } = createTempDb();
    try {
      const targetDate = '2026-12-26';
      db.insertTimelineItems([
        {
          date: targetDate,
          startTime: '15:50',
          endTime: '16:20',
          project: 'proj-b',
          touchedProjects: ['proj-b', 'proj-a'],
          title: 'cross project work',
          summary: 'touched both proj-b and proj-a',
          category: '功能开发',
          source: 'claude-code',
          selected: true,
          rawCount: 2,
        },
      ]);

      db.insertRawActivities([
        {
          source: 'claude-code',
          sessionId: 's-cross',
          project: 'proj-a',
          timestamp: localTs(targetDate, 16, 0),
          userPrompt: 'prompt originating in proj-a but split to proj-b',
        },
      ]);

      assert.equal(db.hasTimelineCoverage(targetDate, 'proj-a', '16:00', '16:00'), true);
      assert.equal(db.hasTimelineCoverage(targetDate, 'proj-c', '16:00', '16:00'), false);

      const pending = getPendingBlocksFromDb(db, { date: targetDate });
      assert.equal(pending.length, 0);
    } finally {
      cleanup();
    }
  });
});
