import { getRuntimeConfig } from '../config-store.js';
import { isProjectAllowedForReport } from './report-whitelist.js';
import { WorklogDatabase, type RawActivityRecord, type TimelineItem } from '../db/sqlite.js';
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
  sendFeishuFailureNotice,
} from '../integrations/feishu-bot.js';
import {
  DEFAULT_RETRY_DELAY_MS,
  DelayedRetryManager,
  formatRetryTimeLabel,
  type ScheduledRetryInfo,
} from './retry-scheduler.js';
import {
  normalizeAnalyzeConcurrency,
  runWithConcurrency,
  shouldSkipFallbackVersionWrite,
} from './concurrency.js';
import {
  getOffsetLocalDate,
  isRawRecordInTimeWindow,
  isRecordCoveredByTimeline,
  parseDailyReportCutoffHHMM,
  resolveDailyReportRawWindow,
  resolveScheduledReportWindow,
  selectRolling24hReportItems,
  selectScheduledReportItems,
} from './daily-report-window.js';
import {
  safeRecordActivityLog,
  type ActivityLogTrigger,
} from './activity-logs.js';

export {
  getOffsetLocalDate,
  isRawRecordInTimeWindow,
  isRecordCoveredByTimeline,
  parseDailyReportCutoffHHMM,
  resolveDailyReportRawWindow,
  selectRolling24hReportItems,
};

export class RangeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RangeValidationError';
  }
}

function parseSingleLocalDate(dateStr: string): { y: number; m: number; d: number } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new RangeValidationError(`日期格式无效: "${dateStr}"，需要 YYYY-MM-DD`);
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  if (
    dt.getFullYear() !== y ||
    dt.getMonth() !== m - 1 ||
    dt.getDate() !== d
  ) {
    throw new RangeValidationError(`无效日期: "${dateStr}"`);
  }
  return { y, m, d };
}

export function parseLocalDateBounds(
  startDate: string,
  endDate: string,
): { startTs: number; endTs: number } {
  const s = parseSingleLocalDate(startDate);
  const e = parseSingleLocalDate(endDate);
  const startTs = new Date(s.y, s.m - 1, s.d, 0, 0, 0, 0).getTime();
  const endTs = new Date(e.y, e.m - 1, e.d, 23, 59, 59, 999).getTime();
  if (startTs > endTs) {
    throw new RangeValidationError(`开始日期 (${startDate}) 不能晚于结束日期 (${endDate})`);
  }
  return { startTs, endTs };
}

export interface PipelineOptions {
  lookbackHours?: number;
  lookbackDays?: number;
  startDate?: string;
  endDate?: string;
  force?: boolean;
  notifyBot?: boolean;
}

export interface ScanOnlyResult {
  rawCount: number;
  newRawInserted: number;
  deletedRawCount: number;
  totalBlockCount: number;
  skippedBlockCount: number;
  pendingBlocks: ActivityBlock[];
  datesFound: string[];
  bySource: Record<string, number>;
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
  analyzeActiveDates: string[];
  analyzeConcurrency: number;
  lastJobId: number;
  lastMessage: string;
  lastError: string | null;
  lastInsertedCount: number;
  lastCompletedAt: number | null;
  pendingRetries: ScheduledRetryInfo[];
}

const jobStatus: JobStatus = {
  scanRunning: false,
  analyzeRunning: false,
  analyzeBlocksCount: 0,
  analyzeTotalDays: 0,
  analyzeDoneDays: 0,
  analyzeCurrentDate: null,
  analyzeActiveDates: [],
  analyzeConcurrency: 2,
  lastJobId: 0,
  lastMessage: '',
  lastError: null,
  lastInsertedCount: 0,
  lastCompletedAt: null,
  pendingRetries: [],
};

const dailyReportRetryManager = new DelayedRetryManager(1);

export function cancelPendingRetries(): void {
  dailyReportRetryManager.cancelAll();
}

let activeAnalyzePromise: Promise<unknown> | null = null;

export function getJobStatus(): JobStatus {
  return {
    ...jobStatus,
    analyzeActiveDates: [...jobStatus.analyzeActiveDates],
    pendingRetries: dailyReportRetryManager.getPending(),
  };
}

function getCursorKey(scannerName: string): string {
  return `${scannerName}_last_ts`;
}

export function getStartOfLocalDay(offsetDays = 0): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - offsetDays, 0, 0, 0, 0).getTime();
}

export function formatLocalDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function getTodayLocalDate(): string {
  return formatLocalDate(Date.now());
}

export async function runScanOnly(
  db: WorklogDatabase,
  options: PipelineOptions = {},
): Promise<ScanOnlyResult> {
  let explicitBounds: {
    rangeStart: string;
    rangeEnd: string;
    startTs: number;
    endTs: number;
  } | null = null;

  if (options.startDate || options.endDate) {
    const rangeStart = options.startDate || options.endDate!;
    const rangeEnd = options.endDate || options.startDate!;
    const { startTs, endTs } = parseLocalDateBounds(rangeStart, rangeEnd);
    explicitBounds = { rangeStart, rangeEnd, startTs, endTs };
  }

  jobStatus.scanRunning = true;
  try {
    const cfg = getRuntimeConfig(db);
    const scanners: AgentScanner[] = [
      new ClaudeCodeScanner(
        cfg.claudeHistoryPath,
        cfg.claudeProjectsDir,
        cfg.blockGapMinutes,
      ),
      new OrcaScanner(cfg.orcaConfigDir, cfg.blockGapMinutes),
      new PiScanner(cfg.piSessionsDir, cfg.blockGapMinutes),
      new GitScanner(cfg.gitScanDirs, cfg.gitAuthors, cfg.blockGapMinutes),
    ];

    let totalRawCount = 0;
    const allActivities: RawActivity[] = [];
    const pendingCursors: Array<{ key: string; ts: number }> = [];

    for (const scanner of scanners) {
      const cursorKey = getCursorKey(scanner.name);
      const existingCursor = db.getCursor(cursorKey);
      let sinceTs = existingCursor;

      if (explicitBounds) {
        sinceTs = Math.max(0, explicitBounds.startTs - 1);
      } else if (typeof options.lookbackDays === 'number' && options.lookbackDays > 0) {
        sinceTs = getStartOfLocalDay(options.lookbackDays);
      } else if (typeof options.lookbackHours === 'number' && options.lookbackHours > 0) {
        sinceTs = Date.now() - options.lookbackHours * 3600 * 1000;
      } else if (sinceTs === 0) {
        sinceTs = getStartOfLocalDay(1);
      }

      const scanResult = await scanner.scan(sinceTs);
      const activities = explicitBounds
        ? scanResult.activities.filter(
            (act) =>
              act.timestamp >= explicitBounds.startTs &&
              act.timestamp <= explicitBounds.endTs,
          )
        : scanResult.activities;

      totalRawCount += activities.length;
      allActivities.push(...activities);

      let effectiveLatestTs: number | null = null;
      for (const act of activities) {
        if (effectiveLatestTs === null || act.timestamp > effectiveLatestTs) {
          effectiveLatestTs = act.timestamp;
        }
      }

      if (effectiveLatestTs !== null && effectiveLatestTs > existingCursor) {
        pendingCursors.push({ key: cursorKey, ts: effectiveLatestTs });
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

    let deletedRawCount = 0;
    if (options.force) {
      if (explicitBounds) {
        deletedRawCount = db.deleteRawActivitiesByDateRange(
          explicitBounds.rangeStart,
          explicitBounds.rangeEnd,
        );
      } else if (typeof options.lookbackDays === 'number' && options.lookbackDays > 0) {
        deletedRawCount = db.deleteRawActivitiesByDateRange(
          formatLocalDate(getStartOfLocalDay(options.lookbackDays)),
          getTodayLocalDate(),
        );
      } else if (typeof options.lookbackHours === 'number' && options.lookbackHours > 0) {
        deletedRawCount = db.deleteRawActivitiesByDateRange(
          formatLocalDate(Date.now() - options.lookbackHours * 3600 * 1000),
          getTodayLocalDate(),
        );
      }
    }

    const newRawInserted = db.insertRawActivities(dedupedActivities);
    for (const cursor of pendingCursors) {
      db.setCursor(cursor.key, cursor.ts);
    }

    const datesSet = new Set<string>();
    const bySource: Record<string, number> = {};
    for (const act of dedupedActivities) {
      datesSet.add(formatLocalDate(act.timestamp));
      const srcKey = act.source.split('/')[0] || act.source;
      bySource[srcKey] = (bySource[srcKey] ?? 0) + 1;
    }
    const datesFound = [...datesSet].sort();

    const allBlocks = groupActivitiesIntoBlocks(
      dedupedActivities,
      cfg.blockGapMinutes,
    );

    const pendingBlocks = allBlocks.filter(
      (b) => !db.hasTimelineCoverage(b.date, b.project, b.startTime, b.endTime),
    );
    const skippedBlockCount = allBlocks.length - pendingBlocks.length;

    return {
      rawCount: totalRawCount,
      newRawInserted,
      deletedRawCount,
      totalBlockCount: allBlocks.length,
      skippedBlockCount,
      pendingBlocks,
      datesFound,
      bySource,
    };
  } finally {
    jobStatus.scanRunning = false;
  }
}

export async function runAnalyzeBlocks(
  db: WorklogDatabase,
  pendingBlocks: ActivityBlock[],
  options: {
    notifyBot?: boolean;
    concurrency?: number;
    createNewVersion?: boolean;
    onDayProgress?: (done: number, total: number, date: string, activeDates: string[]) => void;
  } = {},
): Promise<{
  insertedItems: TimelineItem[];
  usedLlm: boolean;
  botNotified: boolean;
  botMessage: string;
  failedDays: string[];
  lastError: string | null;
  tokenUsage: { promptTokens: number; completionTokens: number; totalTokens: number };
}> {
  if (pendingBlocks.length === 0) {
    return {
      insertedItems: [],
      usedLlm: false,
      botNotified: false,
      botMessage: '没有待整理的记录',
      failedDays: [],
      lastError: null,
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    };
  }

  const cfg = getRuntimeConfig(db);
  const concurrency = normalizeAnalyzeConcurrency(
    options.concurrency ?? cfg.analyzeConcurrency,
    2,
  );

  // Group blocks by date so each LLM call processes one day at a time
  const byDate = new Map<string, ActivityBlock[]>();
  for (const block of pendingBlocks) {
    const list = byDate.get(block.date) ?? [];
    list.push(block);
    byDate.set(block.date, list);
  }
  const sortedDays = [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b));

  let anyUsedLlm = false;
  let doneDays = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  const activeDates = new Set<string>();
  const failedDays: string[] = [];
  let lastError: string | null = null;
  const excludeProjects = db.getExcludeProjects();
  const reportWhitelist = db.getReportWhitelist();
  const llmConfigured = Boolean(cfg.openaiApiKey);

  const perDayInserted = await runWithConcurrency(
    sortedDays,
    concurrency,
    async ([date, dayBlocks]) => {
      activeDates.add(date);
      options.onDayProgress?.(doneDays, sortedDays.length, date, [...activeDates].sort());
      try {
        const { items: summarized, usedLlm, usage, error } = await summarizeBlocks(dayBlocks, {
          apiKey: cfg.openaiApiKey,
          baseUrl: cfg.openaiBaseUrl,
          model: cfg.openaiModel,
        });
        if (usedLlm) anyUsedLlm = true;
        if (usage) {
          promptTokens += usage.promptTokens;
          completionTokens += usage.completionTokens;
          totalTokens += usage.totalTokens;
          db.recordTokenUsage({
            operation: 'timeline_analyze',
            model: usage.model,
            targetDate: date,
            promptTokens: usage.promptTokens,
            completionTokens: usage.completionTokens,
            totalTokens: usage.totalTokens,
            durationMs: usage.durationMs,
            success: usedLlm,
          });
        }

        // Whenever LLM is configured and failed (e.g. token quota exceeded / timeout),
        // never write unreadable fallback items into timeline_items.
        if (
          (llmConfigured && !usedLlm) ||
          shouldSkipFallbackVersionWrite({
            createNewVersion: options.createNewVersion,
            llmConfigured,
            usedLlm,
          })
        ) {
          failedDays.push(date);
          lastError = error || 'LLM 调用失败';
          console.warn(
            `[pipeline] ${date} AI 分析失败（${lastError}），已中止写入降级结果`,
          );
          return [] as TimelineItem[];
        }

        const adjusted = summarized.map((item) =>
          !isProjectAllowedForReport(item.project, reportWhitelist, excludeProjects)
            ? { ...item, selected: false }
            : item,
        );
        if (adjusted.length === 0) {
          return [] as TimelineItem[];
        }
        const targetVersion = options.createNewVersion
          ? db.getLatestTimelineVersion(date) + 1
          : undefined;
        return db.insertTimelineItems(adjusted, { version: targetVersion });
      } finally {
        activeDates.delete(date);
        doneDays += 1;
        options.onDayProgress?.(doneDays, sortedDays.length, date, [...activeDates].sort());
      }
    },
  );

  const insertedItems = perDayInserted.flat();

  let botNotified = false;
  let botMessage = '未启用群机器人推送';

  if (options.notifyBot) {
    const res = await sendFeishuBotReminder(insertedItems, {
      webhookUrl: cfg.feishuWebhookUrl,
      webhookSecret: cfg.feishuWebhookSecret,
      webUiUrl: cfg.webUiUrl,
    });
    botNotified = res.sent;
    botMessage = res.message;
  }

  return {
    insertedItems,
    usedLlm: anyUsedLlm,
    botNotified,
    botMessage,
    failedDays: failedDays.sort(),
    lastError,
    tokenUsage: { promptTokens, completionTokens, totalTokens },
  };
}

export function triggerAsyncAnalyze(
  db: WorklogDatabase,
  pendingBlocks: ActivityBlock[],
  options: {
    notifyBot?: boolean;
    concurrency?: number;
    createNewVersion?: boolean;
    triggerSource?: ActivityLogTrigger;
    rangeLabel?: string;
  } = {},
): { started: boolean; jobId: number; blocksCount: number; concurrency: number } {
  const cfg = getRuntimeConfig(db);
  const concurrency = normalizeAnalyzeConcurrency(
    options.concurrency ?? cfg.analyzeConcurrency,
    2,
  );
  if (pendingBlocks.length === 0 || jobStatus.analyzeRunning) {
    return {
      started: false,
      jobId: jobStatus.lastJobId,
      blocksCount: pendingBlocks.length,
      concurrency,
    };
  }

  const distinctDates = [...new Set(pendingBlocks.map((b) => b.date))].sort();
  const distinctDays = distinctDates.length;
  const effectiveConcurrency = Math.min(concurrency, Math.max(1, distinctDays));
  const targetDateLabel =
    options.rangeLabel ||
    (distinctDays === 1
      ? distinctDates[0]
      : `${distinctDates[0]} ~ ${distinctDates[distinctDays - 1]}`);
  const triggerSource: ActivityLogTrigger = options.triggerSource ?? 'manual';
  const startedAt = Date.now();
  const jobId = jobStatus.lastJobId + 1;
  jobStatus.lastJobId = jobId;
  jobStatus.analyzeRunning = true;
  jobStatus.analyzeBlocksCount = pendingBlocks.length;
  jobStatus.analyzeTotalDays = distinctDays;
  jobStatus.analyzeDoneDays = 0;
  jobStatus.analyzeCurrentDate = null;
  jobStatus.analyzeActiveDates = [];
  jobStatus.analyzeConcurrency = effectiveConcurrency;
  jobStatus.lastError = null;
  jobStatus.lastMessage = `正在按天分析（共 ${distinctDays} 天 / ${pendingBlocks.length} 个时间块，${effectiveConcurrency} 并发）`;

  let taskPromise: Promise<void> | null = null;
  taskPromise = (async () => {
    try {
      const res = await runAnalyzeBlocks(db, pendingBlocks, {
        ...options,
        concurrency: effectiveConcurrency,
        onDayProgress: (done, total, date, activeDates) => {
          jobStatus.analyzeDoneDays = done;
          jobStatus.analyzeTotalDays = total;
          jobStatus.analyzeActiveDates = activeDates;
          jobStatus.analyzeCurrentDate = activeDates[0] ?? date;
          const activeText = activeDates.length > 0 ? activeDates.join(', ') : date;
          jobStatus.lastMessage = `正在分析 ${activeText}（已完成 ${done}/${total} 天，${effectiveConcurrency} 并发）`;
        },
      });
      jobStatus.lastInsertedCount = res.insertedItems.length;
      jobStatus.lastCompletedAt = Date.now();
      const tokenTip =
        res.tokenUsage.totalTokens > 0
          ? `，消耗 ${res.tokenUsage.totalTokens.toLocaleString()} tokens`
          : '';
      const isFailed = res.failedDays.length > 0 && res.insertedItems.length === 0;
      if (isFailed) {
        const reasonTip = res.lastError ? `：${res.lastError}` : '';
        const errMsg = `分析未完成（${res.failedDays.join(', ')}）${reasonTip}，未写入不可读兜底结果${tokenTip}`;
        jobStatus.lastError = errMsg;
        jobStatus.lastMessage = errMsg;
      } else {
        const modeTip = options.createNewVersion ? '（已生成新版本）' : '';
        const failTip =
          res.failedDays.length > 0
            ? `；以下日期 LLM 失败已保留原版本：${res.failedDays.join(', ')}`
            : '';
        jobStatus.lastMessage = `分析完成（${distinctDays} 天）${modeTip}：新增 ${res.insertedItems.length} 个节点${tokenTip}${failTip}`;
      }
      safeRecordActivityLog(db, {
        category: 'analyze',
        action: options.createNewVersion ? 'reanalyze_blocks' : 'analyze_blocks',
        triggerSource,
        status: isFailed ? 'failed' : 'success',
        targetDate: targetDateLabel,
        summary: jobStatus.lastMessage,
        durationMs: Date.now() - startedAt,
        details: {
          days: distinctDates,
          blocksCount: pendingBlocks.length,
          insertedCount: res.insertedItems.length,
          failedDays: res.failedDays,
          usedLlm: res.usedLlm,
          createNewVersion: Boolean(options.createNewVersion),
          concurrency: effectiveConcurrency,
          tokenUsage: res.tokenUsage,
          botNotified: res.botNotified,
          ...(res.lastError ? { error: res.lastError } : {}),
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      jobStatus.lastError = msg;
      jobStatus.lastMessage = `分析失败: ${msg}`;
      safeRecordActivityLog(db, {
        category: 'analyze',
        action: options.createNewVersion ? 'reanalyze_blocks' : 'analyze_blocks',
        triggerSource,
        status: 'failed',
        targetDate: targetDateLabel,
        summary: `分析失败: ${msg}`,
        durationMs: Date.now() - startedAt,
        details: {
          days: distinctDates,
          blocksCount: pendingBlocks.length,
          createNewVersion: Boolean(options.createNewVersion),
          concurrency: effectiveConcurrency,
          error: msg,
        },
      });
    } finally {
      jobStatus.analyzeRunning = false;
      jobStatus.analyzeBlocksCount = 0;
      jobStatus.analyzeTotalDays = 0;
      jobStatus.analyzeDoneDays = 0;
      jobStatus.analyzeCurrentDate = null;
      jobStatus.analyzeActiveDates = [];
      if (activeAnalyzePromise === taskPromise) {
        activeAnalyzePromise = null;
      }
    }
  })();
  activeAnalyzePromise = taskPromise;
  void taskPromise;

  return { started: true, jobId, blocksCount: pendingBlocks.length, concurrency: effectiveConcurrency };
}

export function getPendingBlocksFromDb(
  db: WorklogDatabase,
  options: {
    date?: string;
    lookbackHours?: number;
    lookbackDays?: number;
    startDate?: string;
    endDate?: string;
    startAfterHHMM?: string;
    endAtOrBeforeHHMM?: string;
    ignoreDraftCoverage?: boolean;
  } = {},
): ActivityBlock[] {
  const cfg = getRuntimeConfig(db);

  let records: RawActivityRecord[];
  let effectiveStartDate: string | undefined;
  let effectiveEndDate: string | undefined;
  if (options.startDate || options.endDate) {
    const start = options.startDate || options.endDate!;
    const end = options.endDate || options.startDate!;
    parseLocalDateBounds(start, end);
    effectiveStartDate = start;
    effectiveEndDate = end;
    records = db.listRawActivitiesByDateRange(start, end);
  } else if (options.date) {
    effectiveStartDate = options.date;
    effectiveEndDate = options.date;
    records = db.listRawActivities(options.date);
  } else if (typeof options.lookbackDays === 'number' && options.lookbackDays > 0) {
    records = db.listRawActivitiesSince(getStartOfLocalDay(options.lookbackDays));
  } else if (typeof options.lookbackHours === 'number' && options.lookbackHours > 0) {
    records = db.listRawActivitiesSince(Date.now() - options.lookbackHours * 3600 * 1000);
  } else {
    records = db.listRawActivitiesSince(0);
  }

  if (
    (options.startAfterHHMM || options.endAtOrBeforeHHMM) &&
    effectiveStartDate &&
    effectiveEndDate
  ) {
    records = records.filter((r) =>
      isRawRecordInTimeWindow(r, {
        startDate: effectiveStartDate,
        endDate: effectiveEndDate,
        startAfterHHMM: options.startAfterHHMM,
        endAtOrBeforeHHMM: options.endAtOrBeforeHHMM,
      }),
    );
  }

  // Filter out individual raw records already covered by existing timeline items
  // (prevents duplicate nodes when a work session crosses the 18:30 daily report cutoff)
  const ignoreDraft = Boolean(options.ignoreDraftCoverage);
  const timelineByDate = new Map<string, TimelineItem[]>();
  const uncoveredRecords = records.filter((r) => {
    let existing = timelineByDate.get(r.date);
    if (!existing) {
      const rawList = db.listTimelineItems(r.date);
      existing = ignoreDraft ? rawList.filter((it) => it.status !== 'draft') : rawList;
      timelineByDate.set(r.date, existing);
    }
    return !isRecordCoveredByTimeline(r, existing);
  });

  const activities: RawActivity[] = uncoveredRecords.map((r) => ({
    source: r.source,
    sessionId: r.sessionId,
    project: r.project,
    touchedProjects: r.touchedProjects,
    timestamp: r.timestamp,
    userPrompt: r.userPrompt,
  }));
  const allBlocks = groupActivitiesIntoBlocks(activities, cfg.blockGapMinutes);
  return allBlocks.filter(
    (b) =>
      !db.hasTimelineCoverage(b.date, b.project, b.startTime, b.endTime, {
        excludeDraft: ignoreDraft,
      }),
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

export interface DailyReportResult {
  date: string;
  hasWorklog: boolean;
  sent: boolean;
  message: string;
  report: DailyReport | null;
  failed?: boolean;
  retryAt?: number | null;
}

export async function runDailyReport(
  db: WorklogDatabase,
  options: {
    date?: string;
    notify?: boolean;
    isDelayedRetry?: boolean;
    retryDelayMs?: number;
    scheduledTriggerHHMM?: string;
    triggerSource?: ActivityLogTrigger;
  } = {},
): Promise<DailyReportResult> {
  const startedAt = Date.now();
  const triggerSource: ActivityLogTrigger =
    options.triggerSource ?? (options.isDelayedRetry ? 'retry' : 'manual');
  const todayStr = getTodayLocalDate();
  const targetDate = options.date || todayStr;
  const cfg = getRuntimeConfig(db);
  const llmConfigured = Boolean(cfg.openaiApiKey);
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;

  const isToday = targetDate === todayStr;
  const yesterdayStr = getOffsetLocalDate(targetDate, -1);
  const cutoffHHMM = parseDailyReportCutoffHHMM(cfg.dailyReportCron);
  const scheduledWin =
    isToday && options.scheduledTriggerHHMM
      ? resolveScheduledReportWindow(
          cfg.dailyReportCron,
          options.scheduledTriggerHHMM,
          cutoffHHMM,
        )
      : null;

  const retryKey = options.scheduledTriggerHHMM
    ? `${targetDate}@${options.scheduledTriggerHHMM}`
    : targetDate;

  let scanRes: ScanOnlyResult | null = null;
  let analyzedBlocksCount = 0;
  let analyzedInsertedCount = 0;
  let windowLabel: string | undefined;

  const handleLlmFailure = async (
    stage: 'analyze' | 'daily_report',
    reason: string,
  ): Promise<DailyReportResult> => {
    const sched = dailyReportRetryManager.schedule(retryKey, retryDelayMs, async () => {
      console.log(`[retry] 5 小时延迟重试触发：重新执行 ${retryKey} 分析与日报生成...`);
      const retryRes = await runDailyReport(db, {
        date: targetDate,
        notify: options.notify,
        isDelayedRetry: true,
        retryDelayMs,
        scheduledTriggerHHMM: options.scheduledTriggerHHMM,
        triggerSource: 'retry',
      });
      console.log(`[retry] ${targetDate} 延迟重试结果: ${retryRes.message}`);
    });

    const retryAtLabel = sched.scheduled && sched.retryAt
      ? formatRetryTimeLabel(sched.retryAt)
      : null;

    let sent = false;
    if (options.notify !== false) {
      try {
        const notice = await sendFeishuFailureNotice(
          {
            date: targetDate,
            stage,
            reason,
            retryAtLabel,
            isDelayedRetry: options.isDelayedRetry,
          },
          {
            webhookUrl: cfg.feishuWebhookUrl,
            webhookSecret: cfg.feishuWebhookSecret,
            webUiUrl: cfg.webUiUrl,
          },
        );
        sent = notice.sent;
      } catch (notifyErr) {
        console.warn('[pipeline] 推送分析失败告警卡片异常:', notifyErr);
      }
    }

    const retryTip = retryAtLabel
      ? `，已安排在 ${retryAtLabel}（5 小时后）自动重试`
      : '';
    const message = `${targetDate} 无法完成 AI 分析（${reason}），未生成/推送不可读兜底摘要${retryTip}`;
    safeRecordActivityLog(db, {
      category: 'daily_report',
      action: 'daily_report_run',
      triggerSource,
      status: 'failed',
      targetDate,
      summary: message,
      durationMs: Date.now() - startedAt,
      details: {
        stage,
        reason,
        retryAt: sched.retryAt,
        retryAtLabel,
        alertSent: sent,
        ...(options.scheduledTriggerHHMM ? { scheduledTriggerHHMM: options.scheduledTriggerHHMM } : {}),
        ...(windowLabel ? { windowLabel } : {}),
        scanNewRawInserted: scanRes?.newRawInserted ?? 0,
        pendingBlocksCount: analyzedBlocksCount,
      },
    });
    return {
      date: targetDate,
      hasWorklog: false,
      sent,
      failed: true,
      retryAt: sched.retryAt,
      message,
      report: null,
    };
  };

  // 1. Only run incremental scan when generating today's report (or delayed retry)
  if (isToday || options.isDelayedRetry) {
    scanRes = await runScanOnly(db);
  }

  // 2. Backfill uncovered blocks: if another analysis job is already running, wait for it
  // first to avoid duplicate LLM calls and overlapping writes.
  if (activeAnalyzePromise) {
    await activeAnalyzePromise.catch(() => undefined);
  }

  const pendingBlocks = isToday
    ? getPendingBlocksFromDb(
        db,
        resolveDailyReportRawWindow(targetDate, yesterdayStr, cutoffHHMM, scheduledWin),
      )
    : getPendingBlocksFromDb(db, { date: targetDate });
  analyzedBlocksCount = pendingBlocks.length;
  if (pendingBlocks.length > 0) {
    const distinctDays = new Set(pendingBlocks.map((b) => b.date)).size;
    jobStatus.analyzeRunning = true;
    jobStatus.analyzeBlocksCount = pendingBlocks.length;
    jobStatus.analyzeTotalDays = distinctDays;
    jobStatus.analyzeDoneDays = 0;
    const dailyAnalyzeTask = runAnalyzeBlocks(db, pendingBlocks, {
      notifyBot: false,
      onDayProgress: (done, total, date, activeDates) => {
        jobStatus.analyzeDoneDays = done;
        jobStatus.analyzeTotalDays = total;
        jobStatus.analyzeActiveDates = activeDates;
        jobStatus.analyzeCurrentDate = activeDates[0] ?? date;
      },
    });
    activeAnalyzePromise = dailyAnalyzeTask;
    let analyzeRes;
    try {
      analyzeRes = await dailyAnalyzeTask;
    } finally {
      jobStatus.analyzeRunning = false;
      jobStatus.analyzeBlocksCount = 0;
      jobStatus.analyzeTotalDays = 0;
      jobStatus.analyzeDoneDays = 0;
      jobStatus.analyzeCurrentDate = null;
      jobStatus.analyzeActiveDates = [];
      if (activeAnalyzePromise === dailyAnalyzeTask) {
        activeAnalyzePromise = null;
      }
    }

    analyzedInsertedCount = analyzeRes.insertedItems.length;
    if (llmConfigured && analyzeRes.failedDays.length > 0) {
      return handleLlmFailure(
        'analyze',
        analyzeRes.lastError || `以下日期分析失败: ${analyzeRes.failedDays.join(', ')}`,
      );
    }
  }

  let reportItems: TimelineItem[];

  if (isToday && scheduledWin) {
    const selected = selectScheduledReportItems(
      db.listTimelineItems(yesterdayStr),
      db.listTimelineItems(targetDate),
      scheduledWin,
    );
    reportItems = selected.items;
    if (scheduledWin.isMultiSlot || selected.yesterdayEveningCount > 0) {
      windowLabel = scheduledWin.windowLabel;
    }
  } else if (isToday) {
    const rolling = selectRolling24hReportItems(
      db.listTimelineItems(yesterdayStr),
      db.listTimelineItems(targetDate),
      cutoffHHMM,
    );
    reportItems = rolling.items;
    if (rolling.yesterdayEveningCount > 0) {
      windowLabel = `含昨晚 ${cutoffHHMM} 后`;
    }
  } else {
    reportItems = db
      .listTimelineItems(targetDate)
      .filter((item) => item.status !== 'ignored')
      .sort((a, b) => a.startTime.localeCompare(b.startTime));
  }

  const excludeSet = new Set(db.getExcludeProjects());
  if (excludeSet.size > 0) {
    reportItems = reportItems.filter((item) => !excludeSet.has(item.project));
  }

  if (reportItems.length === 0) {
    const message = `${targetDate} 无工作日志，跳过日报生成与汇报`;
    safeRecordActivityLog(db, {
      category: 'daily_report',
      action: 'daily_report_run',
      triggerSource,
      status: 'skipped',
      targetDate,
      summary: message,
      durationMs: Date.now() - startedAt,
      details: {
        ...(options.scheduledTriggerHHMM ? { scheduledTriggerHHMM: options.scheduledTriggerHHMM } : {}),
        ...(windowLabel ? { windowLabel } : {}),
        scanRawCount: scanRes?.rawCount ?? 0,
        scanNewRawInserted: scanRes?.newRawInserted ?? 0,
        pendingBlocksCount: analyzedBlocksCount,
        analyzedInsertedCount,
      },
    });
    return {
      date: targetDate,
      hasWorklog: false,
      sent: false,
      message,
      report: null,
    };
  }

  const report = await generateDailyReport(
    targetDate,
    reportItems,
    {
      apiKey: cfg.openaiApiKey,
      baseUrl: cfg.openaiBaseUrl,
      model: cfg.openaiModel,
    },
    { windowLabel },
  );

  if (report.usage) {
    db.recordTokenUsage({
      operation: 'daily_report',
      model: report.usage.model,
      targetDate,
      promptTokens: report.usage.promptTokens,
      completionTokens: report.usage.completionTokens,
      totalTokens: report.usage.totalTokens,
      durationMs: report.usage.durationMs,
      success: report.usedLlm,
    });
  }

  if (llmConfigured && !report.usedLlm) {
    return handleLlmFailure('daily_report', report.error || '日报 LLM 汇总失败');
  }

  // Analysis and daily report succeeded: cancel any pending delayed retry for targetDate
  dailyReportRetryManager.clearSuccess(retryKey);

  if (options.notify === false) {
    db.saveDailyReport({
      date: report.date,
      markdown: report.markdown,
      itemCount: report.itemCount,
      usedLlm: report.usedLlm,
      pushed: false,
    });
    const message = `已生成 ${targetDate} 日报（未推送）`;
    safeRecordActivityLog(db, {
      category: 'daily_report',
      action: 'daily_report_run',
      triggerSource,
      status: 'success',
      targetDate,
      summary: message,
      durationMs: Date.now() - startedAt,
      details: {
        itemCount: report.itemCount,
        usedLlm: report.usedLlm,
        notifyRequested: false,
        sent: false,
        ...(windowLabel ? { windowLabel } : {}),
        ...(options.scheduledTriggerHHMM ? { scheduledTriggerHHMM: options.scheduledTriggerHHMM } : {}),
        ...(report.usage ? { tokenUsage: report.usage } : {}),
        scanRawCount: scanRes?.rawCount ?? 0,
        scanNewRawInserted: scanRes?.newRawInserted ?? 0,
        analyzedBlocksCount,
        analyzedInsertedCount,
      },
    });
    return {
      date: targetDate,
      hasWorklog: true,
      sent: false,
      message,
      report,
    };
  }

  const pushRes = await sendFeishuDailyReport(report, {
    webhookUrl: cfg.feishuWebhookUrl,
    webhookSecret: cfg.feishuWebhookSecret,
    webUiUrl: cfg.webUiUrl,
  });

  db.saveDailyReport({
    date: report.date,
    markdown: report.markdown,
    itemCount: report.itemCount,
    usedLlm: report.usedLlm,
    pushed: pushRes.sent,
  });

  safeRecordActivityLog(db, {
    category: 'daily_report',
    action: 'daily_report_run',
    triggerSource,
    status: 'success',
    targetDate,
    summary: `已生成 ${targetDate} 日报（${report.itemCount} 项，${pushRes.sent ? '飞书已推送' : `未推送：${pushRes.message}`}）`,
    durationMs: Date.now() - startedAt,
    details: {
      itemCount: report.itemCount,
      usedLlm: report.usedLlm,
      notifyRequested: true,
      sent: pushRes.sent,
      pushMessage: pushRes.message,
      ...(windowLabel ? { windowLabel } : {}),
      ...(options.scheduledTriggerHHMM ? { scheduledTriggerHHMM: options.scheduledTriggerHHMM } : {}),
      ...(report.usage ? { tokenUsage: report.usage } : {}),
      scanRawCount: scanRes?.rawCount ?? 0,
      scanNewRawInserted: scanRes?.newRawInserted ?? 0,
      analyzedBlocksCount,
      analyzedInsertedCount,
    },
  });

  return {
    date: targetDate,
    hasWorklog: true,
    sent: pushRes.sent,
    message: pushRes.message,
    report,
  };
}
