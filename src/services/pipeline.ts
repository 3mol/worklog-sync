import { config } from '../config.js';
import { WorklogDatabase, type TimelineItem } from '../db/sqlite.js';
import {
  ClaudeCodeScanner,
  groupActivitiesIntoBlocks,
} from '../scanners/claude-code.js';
import { OrcaScanner } from '../scanners/orca.js';
import { GitScanner } from '../scanners/git.js';
import type { AgentScanner, RawActivity } from '../scanners/types.js';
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

export interface PipelineResult {
  rawCount: number;
  blockCount: number;
  skippedBlockCount: number;
  insertedItems: TimelineItem[];
  usedLlm: boolean;
  botNotified: boolean;
  botMessage: string;
}

function getCursorKey(scannerName: string): string {
  return `${scannerName}_last_ts`;
}

export async function runScanAndSummarize(
  db: WorklogDatabase,
  options: PipelineOptions = {},
): Promise<PipelineResult> {
  const scanners: AgentScanner[] = [
    new ClaudeCodeScanner(
      config.claudeHistoryPath,
      config.claudeProjectsDir,
      config.blockGapMinutes,
    ),
    new OrcaScanner(config.orcaConfigDir, config.blockGapMinutes),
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

  // Deduplicate identical prompts collected by both claude-code and orca/claude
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

  const allBlocks = groupActivitiesIntoBlocks(
    dedupedActivities,
    config.blockGapMinutes,
  );

  if (allBlocks.length === 0) {
    return {
      rawCount: 0,
      blockCount: 0,
      skippedBlockCount: 0,
      insertedItems: [],
      usedLlm: false,
      botNotified: false,
      botMessage: '没有发现新的对话记录',
    };
  }

  db.insertRawActivities(dedupedActivities);

  // Skip blocks already covered in timeline_items to avoid wasting LLM tokens
  const pendingBlocks = allBlocks.filter(
    (b) => !db.hasTimelineCoverage(b.date, b.project, b.startTime, b.endTime),
  );
  const skippedBlockCount = allBlocks.length - pendingBlocks.length;

  if (pendingBlocks.length === 0) {
    for (const cursor of pendingCursors) {
      db.setCursor(cursor.key, cursor.ts);
    }
    return {
      rawCount: totalRawCount,
      blockCount: allBlocks.length,
      skippedBlockCount,
      insertedItems: [],
      usedLlm: false,
      botNotified: false,
      botMessage: `所有 ${skippedBlockCount} 个时间块均已整理，已跳过 LLM 调用`,
    };
  }

  const { items: summarized, usedLlm } = await summarizeBlocks(pendingBlocks, {
    apiKey: config.openaiApiKey,
    baseUrl: config.openaiBaseUrl,
    model: config.openaiModel,
  });

  const insertedItems = db.insertTimelineItems(summarized);

  for (const cursor of pendingCursors) {
    db.setCursor(cursor.key, cursor.ts);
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
    rawCount: totalRawCount,
    blockCount: pendingBlocks.length,
    skippedBlockCount,
    insertedItems,
    usedLlm,
    botNotified,
    botMessage,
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
  // 1. 先做一次增量扫描，确保当天最新对话已入库
  await runScanAndSummarize(db, { notifyBot: false });

  const targetDate = options.date || getTodayLocalDate();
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

  return {
    date: targetDate,
    hasWorklog: true,
    sent: pushRes.sent,
    message: pushRes.message,
    report,
  };
}
