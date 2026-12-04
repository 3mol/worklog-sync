import { config } from '../config.js';
import { WorklogDatabase, type TimelineItem } from '../db/sqlite.js';
import {
  ClaudeCodeScanner,
  groupActivitiesIntoBlocks,
} from '../scanners/claude-code.js';
import { OrcaScanner } from '../scanners/orca.js';
import { GitScanner } from '../scanners/git.js';
import { PiScanner } from '../scanners/pi.js';
import type { ActivityBlock, AgentScanner, RawActivity } from '../scanners/types.js';
import {
  generateDailyReport,
  summarizeBlocks,
  type DailyReport,
} from '../llm/summarizer.js';
import {
  sendFeishuBotReminder,
  sendFeishuDailyReport,
} from '../integrations/feishu-bot.js';

export interface PipelineOptions {
  lookbackHours?: number;
  notifyBot?: boolean;
}

export interface ScanOnlyResult {
  rawCount: number;
  newRawInserted: number;
  totalBlockCount: number;
  skippedBlockCount: number;
  pendingBlocks: ActivityBlock[];
}

export interface PipelineResult {
  rawCount: number;
  blockCount: number;
  skippedBlockCount: number;
  insertedItems: TimelineItem[];
  usedLlm: boolean;
  botNotified: boolean;
  botMessage: string;
}

export interface JobStatus {
  scanRunning: boolean;
  analyzeRunning: boolean;
  analyzeBlocksCount: number;
  analyzeTotalDays: number;
  analyzeDoneDays: number;
  analyzeCurrentDate: string | null;
  lastJobId: number;
  lastMessage: string;
  lastError: string | null;
  lastInsertedCount: number;
  lastCompletedAt: number | null;
}

const jobStatus: JobStatus = {
  scanRunning: false,
  analyzeRunning: false,
  analyzeBlocksCount: 0,
  analyzeTotalDays: 0,
  analyzeDoneDays: 0,
  analyzeCurrentDate: null,
  lastJobId: 0,
  lastMessage: '',
  lastError: null,
  lastInsertedCount: 0,
  lastCompletedAt: null,
};

export function getJobStatus(): JobStatus {
  return { ...jobStatus };
}

function getCursorKey(scannerName: string): string {
  return `${scannerName}_last_ts`;
}

export async function runScanOnly(
  db: WorklogDatabase,
  options: PipelineOptions = {},
): Promise<ScanOnlyResult> {
  jobStatus.scanRunning = true;
  try {
    const scanners: AgentScanner[] = [
      new ClaudeCodeScanner(
        config.claudeHistoryPath,
        config.claudeProjectsDir,
        config.blockGapMinutes,
      ),
      new OrcaScanner(config.orcaConfigDir, config.blockGapMinutes),
      new PiScanner(config.piSessionsDir, config.blockGapMinutes),
      new GitScanner(config.gitScanDirs, config.gitAuthors, config.blockGapMinutes),
    ];

    let totalRawCount = 0;
    const allActivities: RawActivity[] = [];
    const pendingCursors: Array<{ key: string; ts: number }> = [];

    for (const scanner of scanners) {
      const cursorKey = getCursorKey(scanner.name);
      let sinceTs = db.getCursor(cursorKey);

      if (typeof options.lookbackHours === 'number' && options.lookbackHours > 0) {
        sinceTs = Date.now() - options.lookbackHours * 3600 * 1000;
      } else if (sinceTs === 0) {
        // First run defaults to last 24 hours so we don't dump months of old history at once
        sinceTs = Date.now() - 24 * 3600 * 1000;
      }

      const scanResult = await scanner.scan(sinceTs);
      totalRawCount += scanResult.activities.length;
      allActivities.push(...scanResult.activities);

      if (
        scanResult.latestTimestamp !== null &&
        (!options.lookbackHours || db.getCursor(cursorKey) === 0)
      ) {
        pendingCursors.push({ key: cursorKey, ts: scanResult.latestTimestamp });
      }
    }

    // Deduplicate identical prompts collected by multiple scanners
    const seen = new Map<string, RawActivity>();
    const dedupedActivities: RawActivity[] = [];
    for (const act of allActivities) {
      const bucket = Math.floor(act.timestamp / 15000);
      const key = `${act.project}:${bucket}:${act.userPrompt.slice(0, 64)}`;
      const existing = seen.get(key);
      if (existing) {
        const merged = new Set([
          ...(existing.touchedProjects ?? [existing.project]),
          ...(act.touchedProjects ?? [act.project]),
        ]);
        existing.touchedProjects = [...merged];
        continue;
      }
      seen.set(key, act);
      dedupedActivities.push(act);
    }

    const newRawInserted = db.insertRawActivities(dedupedActivities);
    for (const cursor of pendingCursors) {
      db.setCursor(cursor.key, cursor.ts);
    }

    const allBlocks = groupActivitiesIntoBlocks(
      dedupedActivities,
      config.blockGapMinutes,
    );

    const pendingBlocks = allBlocks.filter(
      (b) => !db.hasTimelineCoverage(b.date, b.project, b.startTime, b.endTime),
    );
    const skippedBlockCount = allBlocks.length - pendingBlocks.length;

    return {
      rawCount: totalRawCount,
      newRawInserted,
      totalBlockCount: allBlocks.length,
      skippedBlockCount,
      pendingBlocks,
    };
  } finally {
    jobStatus.scanRunning = false;
  }
}

export async function runAnalyzeBlocks(
  db: WorklogDatabase,
  pendingBlocks: ActivityBlock[],
  options: { notifyBot?: boolean; onDayProgress?: (done: number, total: number, date: string) => void } = {},
): Promise<{
  insertedItems: TimelineItem[];
  usedLlm: boolean;
  botNotified: boolean;
  botMessage: string;
}> {
  if (pendingBlocks.length === 0) {
    return {
      insertedItems: [],
      usedLlm: false,
      botNotified: false,
      botMessage: '没有待整理的记录',
    };
  }

  // Group blocks by date so each LLM call processes one day at a time
  const byDate = new Map<string, ActivityBlock[]>();
  for (const block of pendingBlocks) {
    const list = byDate.get(block.date) ?? [];
    list.push(block);
    byDate.set(block.date, list);
  }
  const sortedDays = [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b));

  const insertedItems: TimelineItem[] = [];
  let anyUsedLlm = false;

  const excludeSet = new Set(db.getExcludeProjects());

  for (let i = 0; i < sortedDays.length; i++) {
    const [date, dayBlocks] = sortedDays[i];
    options.onDayProgress?.(i, sortedDays.length, date);

    const { items: summarized, usedLlm } = await summarizeBlocks(dayBlocks, {
      apiKey: config.openaiApiKey,
      baseUrl: config.openaiBaseUrl,
      model: config.openaiModel,
    });
    if (usedLlm) anyUsedLlm = true;

    const adjusted = summarized.map((item) =>
      excludeSet.has(item.project) ? { ...item, selected: false } : item,
    );
    const inserted = db.insertTimelineItems(adjusted);
    insertedItems.push(...inserted);
    options.onDayProgress?.(i + 1, sortedDays.length, date);
  }

  let botNotified = false;
  let botMessage = '未启用群机器人推送';

  if (options.notifyBot) {
    const res = await sendFeishuBotReminder(insertedItems, {
      webhookUrl: config.feishuWebhookUrl,
      webhookSecret: config.feishuWebhookSecret,
      webUiUrl: config.webUiUrl,
    });
    botNotified = res.sent;
    botMessage = res.message;
  }

  return {
    insertedItems,
    usedLlm: anyUsedLlm,
    botNotified,
    botMessage,
  };
}

export function triggerAsyncAnalyze(
  db: WorklogDatabase,
  pendingBlocks: ActivityBlock[],
  options: { notifyBot?: boolean } = {},
): { started: boolean; jobId: number; blocksCount: number } {
  if (pendingBlocks.length === 0 || jobStatus.analyzeRunning) {
    return {
      started: false,
      jobId: jobStatus.lastJobId,
      blocksCount: pendingBlocks.length,
    };
  }

  const distinctDays = new Set(pendingBlocks.map((b) => b.date)).size;
  const jobId = jobStatus.lastJobId + 1;
  jobStatus.lastJobId = jobId;
  jobStatus.analyzeRunning = true;
  jobStatus.analyzeBlocksCount = pendingBlocks.length;
  jobStatus.analyzeTotalDays = distinctDays;
  jobStatus.analyzeDoneDays = 0;
  jobStatus.analyzeCurrentDate = null;
  jobStatus.lastError = null;
  jobStatus.lastMessage = `正在按天异步分析（共 ${distinctDays} 天 / ${pendingBlocks.length} 个时间块）...`;

  void (async () => {
    try {
      const res = await runAnalyzeBlocks(db, pendingBlocks, {
        ...options,
        onDayProgress: (done, total, date) => {
          jobStatus.analyzeDoneDays = done;
          jobStatus.analyzeTotalDays = total;
          jobStatus.analyzeCurrentDate = date;
          jobStatus.lastMessage = `正在分析 ${date}（已完成 ${done}/${total} 天）`;
        },
      });
      jobStatus.lastInsertedCount = res.insertedItems.length;
      jobStatus.lastCompletedAt = Date.now();
      jobStatus.lastMessage = `LLM 按天整理完成（${distinctDays} 天）：新增 ${res.insertedItems.length} 个时间轴节点`;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      jobStatus.lastError = msg;
      jobStatus.lastMessage = `LLM 整理失败: ${msg}`;
    } finally {
      jobStatus.analyzeRunning = false;
      jobStatus.analyzeBlocksCount = 0;
      jobStatus.analyzeTotalDays = 0;
      jobStatus.analyzeDoneDays = 0;
      jobStatus.analyzeCurrentDate = null;
    }
  })();

  return { started: true, jobId, blocksCount: pendingBlocks.length };
}

export function getPendingBlocksFromDb(
  db: WorklogDatabase,
  options: { date?: string; lookbackHours?: number } = {},
): ActivityBlock[] {
  const raw = db.listRawActivities(options.date);
  const cutoff =
    typeof options.lookbackHours === 'number' && options.lookbackHours > 0
      ? Date.now() - options.lookbackHours * 3600 * 1000
      : 0;

  const filtered = cutoff > 0 ? raw.filter((r) => r.timestamp >= cutoff) : raw;
  const activities: RawActivity[] = filtered.map((r) => ({
    source: r.source,
    sessionId: r.sessionId,
    project: r.project,
    touchedProjects: r.touchedProjects,
    timestamp: r.timestamp,
    userPrompt: r.userPrompt,
  }));
  const allBlocks = groupActivitiesIntoBlocks(activities, config.blockGapMinutes);
  return allBlocks.filter(
    (b) => !db.hasTimelineCoverage(b.date, b.project, b.startTime, b.endTime),
  );
}

export async function runScanAndSummarize(
  db: WorklogDatabase,
  options: PipelineOptions = {},
): Promise<PipelineResult> {
  const scanRes = await runScanOnly(db, options);

  if (scanRes.pendingBlocks.length === 0) {
    return {
      rawCount: scanRes.rawCount,
      blockCount: scanRes.totalBlockCount,
      skippedBlockCount: scanRes.skippedBlockCount,
      insertedItems: [],
      usedLlm: false,
      botNotified: false,
      botMessage:
        scanRes.skippedBlockCount > 0
          ? `所有 ${scanRes.skippedBlockCount} 个时间块均已整理，已跳过 LLM 调用`
          : '没有发现新的对话记录',
    };
  }

  const analyzeRes = await runAnalyzeBlocks(db, scanRes.pendingBlocks, {
    notifyBot: options.notifyBot,
  });

  return {
    rawCount: scanRes.rawCount,
    blockCount: scanRes.pendingBlocks.length,
    skippedBlockCount: scanRes.skippedBlockCount,
    insertedItems: analyzeRes.insertedItems,
    usedLlm: analyzeRes.usedLlm,
    botNotified: analyzeRes.botNotified,
    botMessage: analyzeRes.botMessage,
  };
}

function getTodayLocalDate(): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export interface DailyReportResult {
  date: string;
  hasWorklog: boolean;
  sent: boolean;
  message: string;
  report: DailyReport | null;
}

export async function runDailyReport(
  db: WorklogDatabase,
  options: { date?: string; notify?: boolean } = {},
): Promise<DailyReportResult> {
  const targetDate = options.date || getTodayLocalDate();

  // 1. 先做一次增量扫描（采集最新 A 面记录）
  await runScanOnly(db);

  // 2. 查出目标日期所有尚未生成 B 面节点的时间块，补齐 B 面数据
  const pendingBlocks = getPendingBlocksFromDb(db, { date: targetDate });
  if (pendingBlocks.length > 0) {
    await runAnalyzeBlocks(db, pendingBlocks, { notifyBot: false });
  }

  const todayItems = db
    .listTimelineItems(targetDate)
    .filter((item) => item.status !== 'ignored')
    .sort((a, b) => a.startTime.localeCompare(b.startTime));

  if (todayItems.length === 0) {
    return {
      date: targetDate,
      hasWorklog: false,
      sent: false,
      message: `${targetDate} 无工作日志，跳过日报生成与汇报`,
      report: null,
    };
  }

  const report = await generateDailyReport(targetDate, todayItems, {
    apiKey: config.openaiApiKey,
    baseUrl: config.openaiBaseUrl,
    model: config.openaiModel,
  });

  if (options.notify === false) {
    db.saveDailyReport({
      date: report.date,
      markdown: report.markdown,
      itemCount: report.itemCount,
      usedLlm: report.usedLlm,
      pushed: false,
    });
    return {
      date: targetDate,
      hasWorklog: true,
      sent: false,
      message: `已生成 ${targetDate} 日报（未推送）`,
      report,
    };
  }

  const pushRes = await sendFeishuDailyReport(report, {
    webhookUrl: config.feishuWebhookUrl,
    webhookSecret: config.feishuWebhookSecret,
    webUiUrl: config.webUiUrl,
  });

  db.saveDailyReport({
    date: report.date,
    markdown: report.markdown,
    itemCount: report.itemCount,
    usedLlm: report.usedLlm,
    pushed: pushRes.sent,
  });

  return {
    date: targetDate,
    hasWorklog: true,
    sent: pushRes.sent,
    message: pushRes.message,
    report,
  };
}
