import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { z } from 'zod';
import { config } from './config.js';
import {
  ConfigValidationError,
  getHealthStatus,
  getPublicConfigResponse,
  getRuntimeConfig,
  updateConfigFromPayload,
} from './config-store.js';
import { WorklogDatabase } from './db/sqlite.js';
import { isProjectAllowedForReport } from './services/report-whitelist.js';
import { shouldRedirectToMobile } from './services/user-agent.js';
import {
  formatLocalDate,
  getJobStatus,
  getPendingBlocksFromDb,
  getStartOfLocalDay,
  getTodayLocalDate,
  parseLocalDateBounds,
  RangeValidationError,
  runDailyReport,
  runScanOnly,
  triggerAsyncAnalyze,
} from './services/pipeline.js';
import {
  createWorklogBitable,
  ensureWorklogBitableFields,
  grantWorklogBitablePermission,
  reportToFeishuBitable,
  type BitableMemberType,
} from './integrations/feishu-bitable.js';
import {
  sendFeishuBotReminder,
  sendFeishuDailyReport,
  sendFeishuPeriodicReport,
  sendFeishuReviewReminder,
} from './integrations/feishu-bot.js';
import { generateStepDraft, suggestWeeklyTopics } from './llm/review-assistant.js';
import { reloadCronScheduler, startCronScheduler, stopCronScheduler } from './cron/scheduler.js';
import {
  computeTimeAllocation,
  getWeekDateBounds,
  parseLocalDate,
  type AllocationGroupBy,
  type AllocationMode,
} from './services/analytics.js';
import {
  PRESET_REVIEW_TOPICS,
  WEEKLY_STEP_DEFS,
  evaluateStepBaseline,
  getCurrentWeekContext,
  getWeekBoundsFromWeekKey,
  isValidWeekKey,
  renderWeeklyReviewMarkdown,
} from './services/weekly-review.js';
import {
  computePeriodAllocation,
  hydratePeriodicReportStats,
  PeriodValidationError,
  renderPeriodicReportExportMarkdown,
  resolvePeriodBounds,
  runPeriodicReport,
} from './services/periodic-reports.js';
import {
  getSkillEvidence,
  getTechProfileOverview,
  refreshTechProfile,
} from './services/tech-profile.js';
import {
  ActivityLogValidationError,
  isValidActivityLogCategory,
  isValidActivityLogStatus,
  resolveActivityLogWeekPagination,
  safeRecordActivityLog,
} from './services/activity-logs.js';

const db = new WorklogDatabase(config.dbPath);
const app = new Hono();

const UpdatePatchSchema = z.object({
  date: z.string().optional(),
  startTime: z.string().optional(),
  endTime: z.string().optional(),
  project: z.string().optional(),
  title: z.string().optional(),
  summary: z.string().optional(),
  category: z.string().optional(),
  selected: z.boolean().optional(),
  status: z.enum(['draft', 'reported', 'ignored']).optional(),
});

app.get('/api/health', (c) => {
  return c.json(getHealthStatus(db));
});

app.get('/api/dates', (c) => {
  const dates = db.listAvailableDates();
  const excludeProjects = db.getExcludeProjects();
  const timelineDates = db.listTimelineDates(excludeProjects);
  const latestTimelineDate =
    timelineDates.length > 0
      ? timelineDates[timelineDates.length - 1]
      : dates.length > 0
        ? dates[dates.length - 1]
        : null;
  return c.json({ dates, timelineDates, latestTimelineDate });
});

app.get('/api/config', (c) => {
  return c.json(getPublicConfigResponse(db));
});

app.put('/api/config', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body) {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  try {
    const { cronChanged, response } = updateConfigFromPayload(db, body);
    if (cronChanged) {
      reloadCronScheduler(db);
    }
    return c.json(response);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (err instanceof ConfigValidationError) {
      return c.json({ error: msg }, 400);
    }
    return c.json({ error: msg }, 500);
  }
});

app.get('/api/timeline', (c) => {
  const startDate = c.req.query('startDate') || undefined;
  const endDate = c.req.query('endDate') || undefined;
  if (startDate && endDate) {
    const items = db.listTimelineItemsByDateRange(startDate, endDate);
    return c.json({ items });
  }
  const date = c.req.query('date') || undefined;
  const versionRaw = c.req.query('version');
  const parsedVersion =
    versionRaw !== undefined && /^\d+$/.test(versionRaw) && Number(versionRaw) >= 1
      ? Number(versionRaw)
      : undefined;
  const versions = date ? db.listTimelineVersions(date) : [];
  const items = db.listTimelineItems(date, parsedVersion);
  const latestVersion = versions.length > 0 ? versions[0].version : 1;
  return c.json({
    items,
    rawCount: date ? db.countRawActivitiesByDate(date) : undefined,
    versions: date ? versions : undefined,
    activeVersion: date ? (parsedVersion ?? latestVersion) : undefined,
    latestVersion: date ? latestVersion : undefined,
  });
});

app.get('/api/token-usage', (c) => {
  const daysRaw = Number(c.req.query('days') || 30);
  const limitRaw = Number(c.req.query('limit') || 30);
  const days = Number.isFinite(daysRaw) ? daysRaw : 30;
  const limit = Number.isFinite(limitRaw) ? limitRaw : 30;
  return c.json(db.getTokenUsageStats(days, limit));
});

app.get('/api/logs', (c) => {
  try {
    const weekParam = c.req.query('week') || undefined;
    const categoryParam = c.req.query('category')?.trim() || undefined;
    const statusParam = c.req.query('status')?.trim() || undefined;

    const weekInfo = resolveActivityLogWeekPagination(weekParam);
    if (categoryParam && !isValidActivityLogCategory(categoryParam)) {
      return c.json({ error: `无效的 category 参数: "${categoryParam}"` }, 400);
    }
    if (statusParam && !isValidActivityLogStatus(statusParam)) {
      return c.json({ error: `无效的 status 参数: "${statusParam}"` }, 400);
    }

    const { items, summary, totalMatched } = db.listActivityLogsByWeek(weekInfo.weekKey, {
      category: categoryParam && isValidActivityLogCategory(categoryParam) ? categoryParam : undefined,
      status: statusParam && isValidActivityLogStatus(statusParam) ? statusParam : undefined,
    });
    const availableWeeks = db.listAvailableActivityLogWeeks(52);

    return c.json({
      ...weekInfo,
      summary,
      items,
      totalMatched,
      availableWeeks,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (err instanceof ActivityLogValidationError) {
      return c.json({ error: msg }, 400);
    }
    return c.json({ error: msg }, 500);
  }
});

app.get('/api/raw', (c) => {
  const startDate = c.req.query('startDate') || undefined;
  const endDate = c.req.query('endDate') || undefined;
  if (startDate && endDate) {
    const items = db.listRawActivitiesByDateRange(startDate, endDate).reverse();
    return c.json({ items });
  }
  const date = c.req.query('date') || undefined;
  const items = db.listRawActivities(date);
  return c.json({ items });
});

app.get('/api/status', (c) => {
  return c.json(getJobStatus());
});

app.post('/api/scan', async (c) => {
  const startedAt = Date.now();
  let rangeLabel: string | undefined;
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      startDate?: string;
      endDate?: string;
      force?: boolean;
      lookbackHours?: number;
      lookbackDays?: number;
    };
    rangeLabel =
      body.startDate || body.endDate
        ? `${body.startDate || body.endDate} ~ ${body.endDate || body.startDate}`
        : undefined;
    const scanRes = await runScanOnly(db, {
      startDate: body.startDate,
      endDate: body.endDate,
      force: Boolean(body.force),
      lookbackHours: body.lookbackHours,
      lookbackDays: body.lookbackDays,
    });

    safeRecordActivityLog(db, {
      category: 'scan',
      action: body.force ? 'scan_force' : 'scan_only',
      triggerSource: 'manual',
      status:
        scanRes.newRawInserted > 0 || scanRes.rawCount > 0 ? 'success' : 'skipped',
      targetDate: rangeLabel ?? (scanRes.datesFound.length === 1 ? scanRes.datesFound[0] : null),
      summary: `手动扫描完成：提取 ${scanRes.rawCount} 条，新增入库 ${scanRes.newRawInserted} 条，待分析 ${scanRes.pendingBlocks.length} 块`,
      durationMs: Date.now() - startedAt,
      details: {
        rawCount: scanRes.rawCount,
        newRawInserted: scanRes.newRawInserted,
        deletedRawCount: scanRes.deletedRawCount,
        totalBlockCount: scanRes.totalBlockCount,
        skippedBlockCount: scanRes.skippedBlockCount,
        pendingCount: scanRes.pendingBlocks.length,
        datesFound: scanRes.datesFound,
        bySource: scanRes.bySource,
        force: Boolean(body.force),
      },
    });

    return c.json({
      rawCount: scanRes.rawCount,
      newRawInserted: scanRes.newRawInserted,
      deletedRawCount: scanRes.deletedRawCount,
      totalBlockCount: scanRes.totalBlockCount,
      skippedBlockCount: scanRes.skippedBlockCount,
      pendingCount: scanRes.pendingBlocks.length,
      datesFound: scanRes.datesFound,
      bySource: scanRes.bySource,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    safeRecordActivityLog(db, {
      category: 'scan',
      action: 'scan_only',
      triggerSource: 'manual',
      status: 'failed',
      targetDate: rangeLabel ?? null,
      summary: `手动扫描失败: ${msg}`,
      durationMs: Date.now() - startedAt,
      details: { error: msg },
    });
    if (err instanceof RangeValidationError) {
      return c.json({ error: msg }, 400);
    }
    return c.json({ error: msg }, 500);
  }
});

app.post('/api/analyze', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      startDate?: string;
      endDate?: string;
      range?: 'today' | '7d' | '30d' | 'all';
      date?: string;
      force?: boolean;
      notifyBot?: boolean;
      concurrency?: number;
    };

    if (getJobStatus().analyzeRunning) {
      return c.json({
        started: false,
        blocksCount: 0,
        deletedDraftCount: 0,
        message: '已有分析任务正在运行',
      });
    }

    const isForce = Boolean(body.force);
    let pendingBlocks;

    let analyzeRangeLabel: string | undefined;
    // Non-destructive re-analysis: never delete existing draft items up front.
    // Instead, include draft-covered blocks and write a new version per day upon completion.
    if (body.startDate || body.endDate) {
      const start = body.startDate || body.endDate!;
      const end = body.endDate || body.startDate!;
      parseLocalDateBounds(start, end);
      analyzeRangeLabel = start === end ? start : `${start} ~ ${end}`;
      pendingBlocks = getPendingBlocksFromDb(db, {
        startDate: start,
        endDate: end,
        ignoreDraftCoverage: isForce,
      });
    } else {
      const todayStr = getTodayLocalDate();
      const targetDate = body.date || todayStr;

      if (body.range === '7d') {
        analyzeRangeLabel = '近 7 天';
        pendingBlocks = getPendingBlocksFromDb(db, {
          lookbackDays: 7,
          ignoreDraftCoverage: isForce,
        });
      } else if (body.range === '30d') {
        analyzeRangeLabel = '近 30 天';
        pendingBlocks = getPendingBlocksFromDb(db, {
          lookbackDays: 30,
          ignoreDraftCoverage: isForce,
        });
      } else if (body.range === 'all') {
        analyzeRangeLabel = '全部';
        pendingBlocks = getPendingBlocksFromDb(db, {
          ignoreDraftCoverage: isForce,
        });
      } else {
        analyzeRangeLabel = targetDate;
        pendingBlocks = getPendingBlocksFromDb(db, {
          date: targetDate,
          ignoreDraftCoverage: isForce,
        });
      }
    }

    if (pendingBlocks.length === 0) {
      return c.json({
        started: false,
        blocksCount: 0,
        deletedDraftCount: 0,
        message: '没有待分析的时间块（已全部整理或暂无原始记录）',
      });
    }
    const job = triggerAsyncAnalyze(db, pendingBlocks, {
      notifyBot: body.notifyBot ?? false,
      createNewVersion: isForce,
      concurrency: body.concurrency,
      triggerSource: 'manual',
      rangeLabel: analyzeRangeLabel,
    });
    return c.json({
      ...job,
      deletedDraftCount: 0,
      message: job.started
        ? `已启动${isForce ? '重新' : ''}分析（${job.blocksCount} 个时间块，${job.concurrency} 并发${isForce ? '，完成后自动切换新版本' : ''}）`
        : '已有分析任务正在运行',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (err instanceof RangeValidationError) {
      return c.json({ error: msg }, 400);
    }
    return c.json({ error: msg }, 500);
  }
});

app.patch('/api/timeline/:id', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id)) {
    return c.json({ error: 'Invalid id' }, 400);
  }

  const rawBody = await c.req.json().catch(() => null);
  const parsed = UpdatePatchSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }

  const updated = db.updateTimelineItem(id, parsed.data);
  if (!updated) {
    return c.json({ error: 'Not found' }, 404);
  }
  return c.json({ item: updated });
});

app.delete('/api/timeline/:id', (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id)) {
    return c.json({ error: 'Invalid id' }, 400);
  }
  const ok = db.deleteTimelineItem(id);
  return c.json({ deleted: ok });
});

let bitableReportInFlight = false;

app.post('/api/report', async (c) => {
  if (bitableReportInFlight) {
    return c.json({ error: '正在上报中，请稍候片刻再试', alreadyReporting: true }, 409);
  }
  bitableReportInFlight = true;
  const startedAt = Date.now();
  try {
    const body = (await c.req.json().catch(() => ({}))) as { ids?: number[] };
    const ids = Array.isArray(body.ids) ? body.ids.filter((n) => Number.isInteger(n)) : [];
    const excludeProjects = db.getExcludeProjects();
    const reportWhitelist = db.getReportWhitelist();

    let alreadyReportedCount = 0;
    let candidates;
    if (ids.length > 0) {
      const byIds = db.getItemsByIds(ids);
      alreadyReportedCount = byIds.filter((i) => i.status === 'reported').length;
      candidates = byIds.filter((i) => i.status !== 'reported');
    } else {
      candidates = db.listSelectedDraftItems();
    }

    const items = candidates.filter((i) =>
      isProjectAllowedForReport(i.project, reportWhitelist, excludeProjects),
    );
    const skippedCount = candidates.length - items.length;

    if (items.length === 0) {
      if (alreadyReportedCount > 0 && skippedCount === 0) {
        const message = `所选 ${alreadyReportedCount} 条记录已上报过，无需重复上报`;
        safeRecordActivityLog(db, {
          category: 'bitable_report',
          action: 'bitable_report',
          triggerSource: 'manual',
          status: 'skipped',
          summary: message,
          durationMs: Date.now() - startedAt,
          details: {
            requestedCount: ids.length,
            alreadyReportedCount,
            skippedCount,
          },
        });
        return c.json({
          reportedCount: 0,
          deduplicatedCount: 0,
          alreadyReportedCount,
          skippedCount: 0,
          records: [],
          message,
        });
      }
      const msg =
        reportWhitelist.length > 0
          ? '没有可上报的待确认记录（已按上报白名单与排除列表过滤）'
          : '没有可上报的待确认记录（已排除过滤项目）';
      safeRecordActivityLog(db, {
        category: 'bitable_report',
        action: 'bitable_report',
        triggerSource: 'manual',
        status: 'skipped',
        summary: msg,
        durationMs: Date.now() - startedAt,
        details: {
          requestedCount: ids.length,
          alreadyReportedCount,
          skippedCount,
        },
      });
      return c.json({ error: msg }, 400);
    }

    const cfg = getRuntimeConfig(db);
    const res = await reportToFeishuBitable(items, {
      appId: cfg.feishuAppId,
      appSecret: cfg.feishuAppSecret,
      appToken: cfg.feishuBitableAppToken,
      tableId: cfg.feishuBitableTableId,
    });

    db.markItemsReported(res.records);
    const projects = [...new Set(items.map((i) => i.project))];
    const dates = [...new Set(items.map((i) => i.date))].sort();
    const targetDate =
      dates.length === 1 ? dates[0] : dates.length > 1 ? `${dates[0]} ~ ${dates[dates.length - 1]}` : null;
    safeRecordActivityLog(db, {
      category: 'bitable_report',
      action: 'bitable_report',
      triggerSource: 'manual',
      status: 'success',
      targetDate,
      summary: `上报飞书多维表格成功：新增 ${res.reportedCount} 条${res.deduplicatedCount > 0 ? `，去重 ${res.deduplicatedCount} 条` : ''}`,
      durationMs: Date.now() - startedAt,
      details: {
        reportedCount: res.reportedCount,
        deduplicatedCount: res.deduplicatedCount,
        alreadyReportedCount,
        skippedCount,
        projects,
        dates,
      },
    });
    return c.json({
      reportedCount: res.reportedCount,
      deduplicatedCount: res.deduplicatedCount,
      alreadyReportedCount,
      skippedCount,
      records: res.records,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    safeRecordActivityLog(db, {
      category: 'bitable_report',
      action: 'bitable_report',
      triggerSource: 'manual',
      status: 'failed',
      summary: `上报飞书多维表格失败: ${msg}`,
      durationMs: Date.now() - startedAt,
      details: { error: msg },
    });
    return c.json({ error: msg }, 500);
  } finally {
    bitableReportInFlight = false;
  }
});

app.post('/api/notify', async (c) => {
  const startedAt = Date.now();
  let targetDate: string | null = null;
  try {
    const body = (await c.req.json().catch(() => ({}))) as { date?: string };
    targetDate = body.date || null;
    const excludeSet = new Set(db.getExcludeProjects());
    const items = db
      .listTimelineItems(body.date || undefined)
      .filter((i) => i.status === 'draft' && !excludeSet.has(i.project));

    const cfg = getRuntimeConfig(db);
    const res = await sendFeishuBotReminder(items, {
      webhookUrl: cfg.feishuWebhookUrl,
      webhookSecret: cfg.feishuWebhookSecret,
      webUiUrl: cfg.webUiUrl,
    });
    safeRecordActivityLog(db, {
      category: 'bot_notify',
      action: 'bot_reminder',
      triggerSource: 'manual',
      status: res.sent ? 'success' : 'skipped',
      targetDate,
      summary: res.sent
        ? `已推送飞书待确认提醒（${items.length} 条）`
        : `未推送飞书提醒：${res.message}`,
      durationMs: Date.now() - startedAt,
      details: {
        itemCount: items.length,
        sent: res.sent,
        pushMessage: res.message,
      },
    });
    return c.json(res);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    safeRecordActivityLog(db, {
      category: 'bot_notify',
      action: 'bot_reminder',
      triggerSource: 'manual',
      status: 'failed',
      targetDate,
      summary: `推送飞书提醒失败: ${msg}`,
      durationMs: Date.now() - startedAt,
      details: { error: msg },
    });
    return c.json({ error: msg }, 500);
  }
});

const ALLOWED_MEMBER_TYPES = new Set<string>([
  'email',
  'openid',
  'unionid',
  'userid',
  'openchat',
  'mobile',
]);

function normalizeMemberType(raw: unknown): BitableMemberType | undefined {
  if (typeof raw === 'string' && ALLOWED_MEMBER_TYPES.has(raw)) {
    return raw as BitableMemberType;
  }
  return undefined;
}

app.post('/api/feishu/bitable/create', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      appId?: string;
      appSecret?: string;
      appName?: string;
      tableName?: string;
      folderToken?: string;
      memberId?: string;
      memberType?: unknown;
      enableTenantEdit?: boolean;
      transferOwner?: boolean;
    };

    const cfg = getRuntimeConfig(db);
    const appId = (typeof body.appId === 'string' ? body.appId.trim() : '') || cfg.feishuAppId;
    const appSecret =
      (typeof body.appSecret === 'string' ? body.appSecret.trim() : '') || cfg.feishuAppSecret;

    if (!appId || !appSecret) {
      return c.json({ error: '请先填写飞书多维表格 App ID 和 App Secret' }, 400);
    }

    const result = await createWorklogBitable({
      appId,
      appSecret,
      appName: typeof body.appName === 'string' ? body.appName : undefined,
      tableName: typeof body.tableName === 'string' ? body.tableName : undefined,
      folderToken: typeof body.folderToken === 'string' ? body.folderToken : undefined,
      memberId: typeof body.memberId === 'string' ? body.memberId : undefined,
      memberType: normalizeMemberType(body.memberType),
      enableTenantEdit: Boolean(body.enableTenantEdit),
      transferOwner: Boolean(body.transferOwner),
    });

    const settingsToPersist: Record<string, string> = {
      feishuBitableAppToken: result.appToken,
      feishuBitableTableId: result.tableId,
    };
    if (typeof body.appId === 'string' && body.appId.trim()) {
      settingsToPersist.feishuAppId = body.appId.trim();
    }
    if (typeof body.appSecret === 'string' && body.appSecret.trim()) {
      settingsToPersist.feishuAppSecret = body.appSecret.trim();
    }

    const updated = updateConfigFromPayload(db, { settings: settingsToPersist });
    return c.json({ ...result, config: updated.response });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ error: msg }, 500);
  }
});

app.post('/api/feishu/bitable/init-fields', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      appId?: string;
      appSecret?: string;
      appToken?: string;
      tableId?: string;
    };

    const cfg = getRuntimeConfig(db);
    const appId = (typeof body.appId === 'string' ? body.appId.trim() : '') || cfg.feishuAppId;
    const appSecret =
      (typeof body.appSecret === 'string' ? body.appSecret.trim() : '') || cfg.feishuAppSecret;
    const appToken =
      (typeof body.appToken === 'string' ? body.appToken.trim() : '') || cfg.feishuBitableAppToken;
    const tableId =
      (typeof body.tableId === 'string' ? body.tableId.trim() : '') || cfg.feishuBitableTableId;

    if (!appId || !appSecret || !appToken || !tableId) {
      return c.json(
        { error: '请先完整填写 App ID、App Secret、App Token 和 Table ID' },
        400,
      );
    }

    const res = await ensureWorklogBitableFields({
      appId,
      appSecret,
      appToken,
      tableId,
    });
    return c.json(res);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ error: msg }, 500);
  }
});

app.post('/api/feishu/bitable/grant-permission', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      appId?: string;
      appSecret?: string;
      appToken?: string;
      memberId?: string;
      memberType?: unknown;
      perm?: 'view' | 'edit' | 'full_access';
      enableTenantEdit?: boolean;
      transferOwner?: boolean;
    };

    const cfg = getRuntimeConfig(db);
    const appId = (typeof body.appId === 'string' ? body.appId.trim() : '') || cfg.feishuAppId;
    const appSecret =
      (typeof body.appSecret === 'string' ? body.appSecret.trim() : '') || cfg.feishuAppSecret;
    const appToken =
      (typeof body.appToken === 'string' ? body.appToken.trim() : '') || cfg.feishuBitableAppToken;

    if (!appId || !appSecret || !appToken) {
      return c.json(
        { error: '请先填写 App ID、App Secret 和 Bitable App Token' },
        400,
      );
    }

    const memberId = typeof body.memberId === 'string' ? body.memberId.trim() : '';
    const enableTenantEdit = Boolean(body.enableTenantEdit);
    if (!memberId && !enableTenantEdit) {
      return c.json(
        { error: '请至少填写授权对象或勾选「开启组织内链接可编辑」' },
        400,
      );
    }

    const perm =
      body.perm === 'view' || body.perm === 'edit' || body.perm === 'full_access'
        ? body.perm
        : 'full_access';

    const res = await grantWorklogBitablePermission({
      appId,
      appSecret,
      appToken,
      memberId,
      memberType: normalizeMemberType(body.memberType),
      perm,
      enableTenantEdit,
      transferOwner: Boolean(body.transferOwner),
    });
    return c.json(res);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ error: msg }, 500);
  }
});

app.get('/api/daily-report', (c) => {
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const date = c.req.query('date') || todayStr;
  const report = db.getDailyReport(date);
  return c.json({ report });
});

app.get('/api/daily-reports', (c) => {
  const date = c.req.query('date') || undefined;
  const reports = db.listDailyReports(date);
  return c.json({ reports });
});

app.post('/api/daily-report', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      date?: string;
      notify?: boolean;
    };
    const res = await runDailyReport(db, {
      date: body.date || undefined,
      notify: body.notify ?? true,
    });
    return c.json(res);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ error: msg }, 500);
  }
});

app.post('/api/daily-report/push', async (c) => {
  const startedAt = Date.now();
  let date = getTodayLocalDate();
  try {
    const body = (await c.req.json().catch(() => ({}))) as { date?: string };
    date = (typeof body.date === 'string' ? body.date.trim() : '') || getTodayLocalDate();
    const existing = db.getDailyReport(date);
    if (!existing || !existing.markdown) {
      return c.json({ error: `${date} 尚未生成日报，请先生成后再推送` }, 404);
    }

    const cfg = getRuntimeConfig(db);
    const pushRes = await sendFeishuDailyReport(
      {
        date: existing.date,
        markdown: existing.markdown,
        itemCount: existing.itemCount,
        usedLlm: existing.usedLlm,
      },
      {
        webhookUrl: cfg.feishuWebhookUrl,
        webhookSecret: cfg.feishuWebhookSecret,
        webUiUrl: cfg.webUiUrl,
      },
    );

    if (pushRes.sent) {
      db.saveDailyReport({
        date: existing.date,
        markdown: existing.markdown,
        itemCount: existing.itemCount,
        usedLlm: existing.usedLlm,
        pushed: true,
      });
    }

    safeRecordActivityLog(db, {
      category: 'daily_report',
      action: 'daily_report_push',
      triggerSource: 'manual',
      status: pushRes.sent ? 'success' : 'failed',
      targetDate: existing.date,
      summary: pushRes.sent
        ? `已手动推送 ${existing.date} 日报至飞书（${existing.itemCount} 项）`
        : `推送 ${existing.date} 日报失败：${pushRes.message}`,
      durationMs: Date.now() - startedAt,
      details: {
        itemCount: existing.itemCount,
        usedLlm: existing.usedLlm,
        sent: pushRes.sent,
        pushMessage: pushRes.message,
      },
    });

    return c.json({
      date: existing.date,
      sent: pushRes.sent,
      message: pushRes.message,
      report: db.getDailyReport(existing.date),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    safeRecordActivityLog(db, {
      category: 'daily_report',
      action: 'daily_report_push',
      triggerSource: 'manual',
      status: 'failed',
      targetDate: date,
      summary: `推送 ${date} 日报异常: ${msg}`,
      durationMs: Date.now() - startedAt,
      details: { error: msg },
    });
    return c.json({ error: msg }, 500);
  }
});

app.get('/api/daily-report/:date/export.md', (c) => {
  const date = c.req.param('date');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return c.json({ error: '无效日期格式，应为 YYYY-MM-DD' }, 400);
  }
  const report = db.getDailyReport(date);
  if (!report || !report.markdown) {
    return c.json({ error: `${date} 尚未生成日报` }, 404);
  }
  const md = `# 工作日报 · ${date}\n\n${report.markdown.trim()}\n`;
  return new Response(md, {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="worklog-daily-${date}.md"`,
    },
  });
});


const CreateWeeklyReviewSchema = z.object({
  weekKey: z.string().optional(),
  topicTitle: z.string().trim().min(1, '请填写本周复盘主题').max(200),
  topicSource: z
    .enum(['worklog_ai', 'preset_tech', 'preset_biz', 'preset_retro', 'custom'])
    .optional(),
  relatedProjects: z.array(z.string().trim().min(1)).max(20).optional(),
  relatedItemIds: z.array(z.number().int()).max(100).optional(),
  finalOutputType: z.enum(['note_300', 'pitch_1min']).optional(),
});

const PatchWeeklyReviewSchema = z.object({
  topicTitle: z.string().trim().min(1).max(200).optional(),
  topicSource: z
    .enum(['worklog_ai', 'preset_tech', 'preset_biz', 'preset_retro', 'custom'])
    .optional(),
  relatedProjects: z.array(z.string().trim().min(1)).max(20).optional(),
  relatedItemIds: z.array(z.number().int()).max(100).optional(),
  finalOutputType: z.enum(['note_300', 'pitch_1min']).optional(),
  finalOutputMarkdown: z.string().max(10000).optional(),
  nextWeekTopicSeed: z.string().max(500).optional(),
  status: z.enum(['active', 'archived']).optional(),
});

const PutWeeklyReviewStepSchema = z.object({
  content: z.string().max(10000).optional(),
  durationSeconds: z.number().min(0).max(86400).optional(),
  status: z.enum(['pending', 'in_progress', 'min_done', 'completed']).optional(),
});

const ArchiveWeeklyReviewSchema = z.object({
  finalOutputMarkdown: z.string().max(10000).optional(),
  nextWeekTopicSeed: z.string().max(500).optional(),
  fridayNote: z.string().max(10000).optional(),
});

app.get('/api/analytics/time-allocation', (c) => {
  try {
    const modeParam = c.req.query('mode') || 'day';
    const mode: AllocationMode = modeParam === 'week' ? 'week' : 'day';
    const dateParam = c.req.query('date') || getTodayLocalDate();
    parseLocalDate(dateParam);

    const groupByParam = c.req.query('groupBy') || 'project';
    const groupBy: AllocationGroupBy =
      groupByParam === 'category' || groupByParam === 'source' ? groupByParam : 'project';
    const includeExcluded = c.req.query('includeExcluded') === 'true';

    const weekBounds = getWeekDateBounds(dateParam);
    const startDate = mode === 'week' ? weekBounds.startDate : dateParam;
    const endDate = mode === 'week' ? weekBounds.endDate : dateParam;

    const items = db.listTimelineItemsByDateRange(startDate, endDate);
    const excludeProjects = db.getExcludeProjects();
    const result = computeTimeAllocation(items, {
      mode,
      date: dateParam,
      groupBy,
      includeExcluded,
      excludeProjects,
    });
    return c.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ error: msg }, 400);
  }
});

app.get('/api/reviews/current', (c) => {
  const ctx = getCurrentWeekContext();
  const review = db.getWeeklyReview(ctx.weekKey);
  const inheritedSeed = db.getPreviousWeekSeed(ctx.weekStart);
  const weekItems = db.listTimelineItemsByDateRange(ctx.weekStart, ctx.weekEnd);
  return c.json({
    ...ctx,
    review,
    inheritedSeed,
    stepDefs: WEEKLY_STEP_DEFS,
    presetTopics: PRESET_REVIEW_TOPICS,
    weekTimelineCount: weekItems.length,
  });
});

app.get('/api/reviews', (c) => {
  const statusParam = c.req.query('status');
  const status =
    statusParam === 'active' || statusParam === 'archived' ? statusParam : undefined;
  const q = c.req.query('q') || undefined;
  const reviews = db.listWeeklyReviews({ status, q });
  return c.json({ reviews, stepDefs: WEEKLY_STEP_DEFS });
});

app.get('/api/reviews/:weekKey/export.md', (c) => {
  const weekKey = c.req.param('weekKey');
  if (!isValidWeekKey(weekKey)) {
    return c.json({ error: '无效的 weekKey 格式，应为 YYYY-Www' }, 400);
  }
  const review = db.getWeeklyReview(weekKey);
  if (!review) {
    return c.json({ error: '未找到对应周复盘记录' }, 404);
  }
  const md = renderWeeklyReviewMarkdown(review);
  return new Response(md, {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="weekly-review-${weekKey}.md"`,
    },
  });
});

app.get('/api/reviews/:weekKey', (c) => {
  const weekKey = c.req.param('weekKey');
  if (!isValidWeekKey(weekKey)) {
    return c.json({ error: '无效的 weekKey 格式，应为 YYYY-Www' }, 400);
  }
  const review = db.getWeeklyReview(weekKey);
  if (!review) {
    return c.json({ error: '未找到对应周复盘记录' }, 404);
  }
  return c.json({ review, stepDefs: WEEKLY_STEP_DEFS });
});

app.post('/api/reviews', async (c) => {
  const rawBody = await c.req.json().catch(() => null);
  const parsed = CreateWeeklyReviewSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }

  try {
    const ctx = getCurrentWeekContext();
    const weekKey = parsed.data.weekKey || ctx.weekKey;
    if (!isValidWeekKey(weekKey)) {
      return c.json({ error: '无效的 weekKey 格式，应为 YYYY-Www' }, 400);
    }
    const bounds = getWeekBoundsFromWeekKey(weekKey);
    const review = db.createWeeklyReview({
      weekKey: bounds.weekKey,
      weekStart: bounds.weekStart,
      weekEnd: bounds.weekEnd,
      topicTitle: parsed.data.topicTitle,
      topicSource: parsed.data.topicSource,
      relatedProjects: parsed.data.relatedProjects,
      relatedItemIds: parsed.data.relatedItemIds,
      finalOutputType: parsed.data.finalOutputType,
    });
    return c.json({ review });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ error: msg }, 400);
  }
});

app.patch('/api/reviews/:weekKey', async (c) => {
  const weekKey = c.req.param('weekKey');
  if (!isValidWeekKey(weekKey)) {
    return c.json({ error: '无效的 weekKey 格式，应为 YYYY-Www' }, 400);
  }
  const rawBody = await c.req.json().catch(() => null);
  const parsed = PatchWeeklyReviewSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }
  const review = db.updateWeeklyReview(weekKey, parsed.data);
  if (!review) {
    return c.json({ error: '未找到对应周复盘记录' }, 404);
  }
  return c.json({ review });
});

app.put('/api/reviews/:weekKey/steps/:weekday', async (c) => {
  const weekKey = c.req.param('weekKey');
  const weekday = Number(c.req.param('weekday'));
  if (!isValidWeekKey(weekKey)) {
    return c.json({ error: '无效的 weekKey 格式，应为 YYYY-Www' }, 400);
  }
  if (!Number.isInteger(weekday) || weekday < 1 || weekday > 5) {
    return c.json({ error: 'weekday 必须为 1 到 5 之间的整数' }, 400);
  }

  const rawBody = await c.req.json().catch(() => null);
  const parsed = PutWeeklyReviewStepSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }

  const review = db.upsertWeeklyReviewStep(weekKey, weekday, parsed.data);
  if (!review) {
    return c.json({ error: '未找到对应周复盘记录' }, 404);
  }
  const step = review.steps.find((s) => s.weekday === weekday);
  const baseline = evaluateStepBaseline(step?.content ?? '', step?.durationSeconds ?? 0);
  return c.json({ review, step, baseline });
});

app.post('/api/reviews/:weekKey/archive', async (c) => {
  const weekKey = c.req.param('weekKey');
  if (!isValidWeekKey(weekKey)) {
    return c.json({ error: '无效的 weekKey 格式，应为 YYYY-Www' }, 400);
  }
  const rawBody = await c.req.json().catch(() => ({}));
  const parsed = ArchiveWeeklyReviewSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }

  const review = db.archiveWeeklyReview(weekKey, parsed.data);
  if (!review) {
    return c.json({ error: '未找到对应周复盘记录' }, 404);
  }
  return c.json({ review });
});

app.post('/api/reviews/suggest-topics', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as { weekKey?: string };
    const ctx = getCurrentWeekContext();
    const targetWeekKey = body.weekKey && isValidWeekKey(body.weekKey) ? body.weekKey : ctx.weekKey;
    const bounds = getWeekBoundsFromWeekKey(targetWeekKey);

    // Look back 7 days from end of target week (or today if earlier) for richer material
    const lookbackStart = formatLocalDate(getStartOfLocalDay(7));
    const startDate = lookbackStart < bounds.weekStart ? lookbackStart : bounds.weekStart;
    const excludeSet = new Set(db.getExcludeProjects());
    const items = db
      .listTimelineItemsByDateRange(startDate, bounds.weekEnd)
      .filter((i) => i.status !== 'ignored' && !excludeSet.has(i.project));

    const cfg = getRuntimeConfig(db);
    const res = await suggestWeeklyTopics(items, {
      apiKey: cfg.openaiApiKey,
      baseUrl: cfg.openaiBaseUrl,
      model: cfg.openaiModel,
    });
    if (res.usage) {
      db.recordTokenUsage({
        operation: 'review_suggest',
        model: res.usage.model,
        targetDate: getTodayLocalDate(),
        promptTokens: res.usage.promptTokens,
        completionTokens: res.usage.completionTokens,
        totalTokens: res.usage.totalTokens,
        durationMs: res.usage.durationMs,
        success: res.usedLlm,
      });
    }
    return c.json({ ...res, itemCount: items.length });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ error: msg }, 500);
  }
});

app.post('/api/reviews/:weekKey/steps/:weekday/assist', async (c) => {
  try {
    const weekKey = c.req.param('weekKey');
    const weekday = Number(c.req.param('weekday'));
    if (!isValidWeekKey(weekKey)) {
      return c.json({ error: '无效的 weekKey 格式，应为 YYYY-Www' }, 400);
    }
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 5) {
      return c.json({ error: 'weekday 必须为 1 到 5 之间的整数' }, 400);
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      finalOutputType?: 'note_300' | 'pitch_1min';
    };
    let review = db.getWeeklyReview(weekKey);
    if (!review) {
      return c.json({ error: '未找到对应周复盘记录' }, 404);
    }
    if (body.finalOutputType && body.finalOutputType !== review.finalOutputType) {
      review = db.updateWeeklyReview(weekKey, { finalOutputType: body.finalOutputType }) ?? review;
    }

    const excludeSet = new Set(db.getExcludeProjects());
    const items = db
      .listTimelineItemsByDateRange(review.weekStart, review.weekEnd)
      .filter((i) => i.status !== 'ignored' && !excludeSet.has(i.project));

    const cfg = getRuntimeConfig(db);
    const { draft, usedLlm, usage } = await generateStepDraft(review, weekday, items, {
      apiKey: cfg.openaiApiKey,
      baseUrl: cfg.openaiBaseUrl,
      model: cfg.openaiModel,
    });
    if (usage) {
      db.recordTokenUsage({
        operation: 'review_draft',
        model: usage.model,
        targetDate: getTodayLocalDate(),
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        totalTokens: usage.totalTokens,
        durationMs: usage.durationMs,
        success: usedLlm,
      });
    }

    const updated = db.upsertWeeklyReviewStep(weekKey, weekday, { aiDraft: draft });
    return c.json({ draft, usedLlm, review: updated });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ error: msg }, 500);
  }
});

app.post('/api/reviews/remind', async (c) => {
  const startedAt = Date.now();
  try {
    const body = (await c.req.json().catch(() => ({}))) as { forceWeekend?: boolean };
    const ctx = getCurrentWeekContext();
    if (ctx.isWeekend && !body.forceWeekend) {
      return c.json({
        sent: false,
        message: '今天是周末放空日，已自动跳过复盘提醒（如需测试可传 forceWeekend: true）',
      });
    }
    const effectiveWeekday = ctx.todayWeekday >= 1 && ctx.todayWeekday <= 5 ? ctx.todayWeekday : 1;
    const stepDef = WEEKLY_STEP_DEFS.find((d) => d.weekday === effectiveWeekday) ?? WEEKLY_STEP_DEFS[0];
    const review = db.getWeeklyReview(ctx.weekKey);
    const cfg = getRuntimeConfig(db);

    const res = await sendFeishuReviewReminder(
      {
        weekKey: ctx.weekKey,
        dayLabel: stepDef.dayLabel,
        stepTitle: stepDef.title,
        actionHint: stepDef.actionHint,
        topicTitle: review?.topicTitle,
        inheritedSeed: review ? undefined : db.getPreviousWeekSeed(ctx.weekStart),
      },
      {
        webhookUrl: cfg.feishuWebhookUrl,
        webhookSecret: cfg.feishuWebhookSecret,
        webUiUrl: cfg.webUiUrl,
      },
    );
    safeRecordActivityLog(db, {
      category: 'bot_notify',
      action: 'review_reminder',
      triggerSource: 'manual',
      status: res.sent ? 'success' : 'skipped',
      targetDate: ctx.weekKey,
      summary: res.sent
        ? `已手动推送${stepDef.dayLabel}复盘提醒（${stepDef.title}）`
        : `未推送复盘提醒：${res.message}`,
      durationMs: Date.now() - startedAt,
      details: {
        weekKey: ctx.weekKey,
        dayLabel: stepDef.dayLabel,
        stepTitle: stepDef.title,
        sent: res.sent,
        pushMessage: res.message,
      },
    });
    return c.json(res);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    safeRecordActivityLog(db, {
      category: 'bot_notify',
      action: 'review_reminder',
      triggerSource: 'manual',
      status: 'failed',
      summary: `手动推送复盘提醒失败: ${msg}`,
      durationMs: Date.now() - startedAt,
      details: { error: msg },
    });
    return c.json({ error: msg }, 500);
  }
});

const GeneratePeriodicReportSchema = z.object({
  type: z.enum(['week', 'month']),
  periodKey: z.string().trim().optional(),
  notify: z.boolean().optional(),
});

const WorkHighlightPatchSchema = z.object({
  id: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  project: z.string().trim().min(1).max(120),
  category: z.string().trim().min(1).max(60),
  impactLevel: z.enum(['high', 'medium']),
  techValue: z.string().trim().min(1).max(1000),
  bizValue: z.string().trim().min(1).max(1000),
  durationMinutes: z.number().min(0).max(100000),
  evidenceItemIds: z.array(z.number().int()).max(50),
});

const PatchPeriodicReportSchema = z.object({
  reportMarkdown: z.string().max(30000).optional(),
  highlights: z.array(WorkHighlightPatchSchema).max(20).optional(),
});

function parsePeriodTypeParam(raw: string | undefined): 'week' | 'month' | null {
  if (raw === 'week' || raw === 'month') return raw;
  return null;
}

function resolveEvidenceItemsMap(
  highlights: Array<{ evidenceItemIds: number[] }>,
): Record<string, ReturnType<WorklogDatabase['getItemsByIds']>[number]> {
  const allIds = [
    ...new Set(highlights.flatMap((h) => h.evidenceItemIds).filter((id) => Number.isInteger(id))),
  ];
  const items = allIds.length > 0 ? db.getItemsByIds(allIds) : [];
  const map: Record<string, (typeof items)[number]> = {};
  for (const it of items) {
    map[String(it.id)] = it;
  }
  return map;
}

app.get('/api/periodic-reports', (c) => {
  const typeParam = c.req.query('type') || 'week';
  const periodType = parsePeriodTypeParam(typeParam);
  if (!periodType) {
    return c.json({ error: 'type 必须为 week 或 month' }, 400);
  }
  const reports = db.listPeriodicReports(periodType);
  const availablePeriods = db.listAvailablePeriods(periodType, db.getExcludeProjects());
  return c.json({ type: periodType, reports, availablePeriods });
});

app.post('/api/periodic-reports/generate', async (c) => {
  const rawBody = await c.req.json().catch(() => null);
  const parsed = GeneratePeriodicReportSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }

  try {
    const result = await runPeriodicReport(db, {
      periodType: parsed.data.type,
      periodKey: parsed.data.periodKey,
      notify: parsed.data.notify ?? false,
    });
    const evidenceItems = result.report
      ? resolveEvidenceItemsMap(result.report.highlights)
      : {};
    return c.json({ ...result, evidenceItems });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (err instanceof PeriodValidationError) {
      return c.json({ error: msg }, 400);
    }
    return c.json({ error: msg }, 500);
  }
});

app.get('/api/periodic-reports/:type/:periodKey/export.md', (c) => {
  const periodType = parsePeriodTypeParam(c.req.param('type'));
  if (!periodType) {
    return c.json({ error: 'type 必须为 week 或 month' }, 400);
  }
  const periodKey = c.req.param('periodKey');
  try {
    resolvePeriodBounds(periodType, periodKey);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ error: msg }, 400);
  }
  const report = db.getPeriodicReport(periodType, periodKey);
  if (!report) {
    return c.json({ error: '未找到对应周期报告' }, 404);
  }
  const md = renderPeriodicReportExportMarkdown(report);
  return new Response(md, {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="worklog-${periodType}-${periodKey}.md"`,
    },
  });
});

app.get('/api/periodic-reports/:type/:periodKey/allocation', (c) => {
  const periodType = parsePeriodTypeParam(c.req.param('type'));
  if (!periodType) {
    return c.json({ error: 'type 必须为 week 或 month' }, 400);
  }
  const periodKey = c.req.param('periodKey');
  try {
    return c.json(computePeriodAllocation(db, periodType, periodKey));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (err instanceof PeriodValidationError) {
      return c.json({ error: msg }, 400);
    }
    return c.json({ error: msg }, 500);
  }
});

app.get('/api/periodic-reports/:type/:periodKey', (c) => {
  const periodType = parsePeriodTypeParam(c.req.param('type'));
  if (!periodType) {
    return c.json({ error: 'type 必须为 week 或 month' }, 400);
  }
  const periodKey = c.req.param('periodKey');
  try {
    resolvePeriodBounds(periodType, periodKey);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ error: msg }, 400);
  }
  const report = db.getPeriodicReport(periodType, periodKey);
  if (!report) {
    return c.json({ error: '未找到对应周期报告' }, 404);
  }
  const hydrated = hydratePeriodicReportStats(db, report);
  return c.json({
    report: hydrated,
    evidenceItems: resolveEvidenceItemsMap(hydrated.highlights),
  });
});

app.patch('/api/periodic-reports/:type/:periodKey', async (c) => {
  const periodType = parsePeriodTypeParam(c.req.param('type'));
  if (!periodType) {
    return c.json({ error: 'type 必须为 week 或 month' }, 400);
  }
  const periodKey = c.req.param('periodKey');
  try {
    resolvePeriodBounds(periodType, periodKey);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ error: msg }, 400);
  }

  const rawBody = await c.req.json().catch(() => null);
  const parsed = PatchPeriodicReportSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }

  const report = db.patchPeriodicReport(periodType, periodKey, parsed.data);
  if (!report) {
    return c.json({ error: '未找到对应周期报告' }, 404);
  }
  return c.json({
    report,
    evidenceItems: resolveEvidenceItemsMap(report.highlights),
  });
});

app.post('/api/periodic-reports/:type/:periodKey/push', async (c) => {
  const startedAt = Date.now();
  const periodType = parsePeriodTypeParam(c.req.param('type'));
  if (!periodType) {
    return c.json({ error: 'type 必须为 week 或 month' }, 400);
  }
  const periodKey = c.req.param('periodKey');
  try {
    resolvePeriodBounds(periodType, periodKey);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ error: msg }, 400);
  }

  const existing = db.getPeriodicReport(periodType, periodKey);
  if (!existing || !existing.reportMarkdown) {
    return c.json({ error: '尚未生成对应周期报告，请先生成后再推送' }, 404);
  }

  const category = periodType === 'week' ? 'weekly_report' : 'monthly_report';
  const action = periodType === 'week' ? 'weekly_report_push' : 'monthly_report_push';
  const label = periodType === 'week' ? '周报' : '月报';

  try {
    const cfg = getRuntimeConfig(db);
    const pushRes = await sendFeishuPeriodicReport(existing, {
      webhookUrl: cfg.feishuWebhookUrl,
      webhookSecret: cfg.feishuWebhookSecret,
      webUiUrl: cfg.webUiUrl,
    });

    const updated = pushRes.sent
      ? db.patchPeriodicReport(periodType, periodKey, { pushed: true }) ?? existing
      : existing;

    safeRecordActivityLog(db, {
      category,
      action,
      triggerSource: 'manual',
      status: pushRes.sent ? 'success' : 'failed',
      targetDate: periodKey,
      summary: pushRes.sent
        ? `已手动推送 ${periodKey} ${label}至飞书（${existing.itemCount} 项）`
        : `推送 ${periodKey} ${label}失败：${pushRes.message}`,
      durationMs: Date.now() - startedAt,
      details: {
        itemCount: existing.itemCount,
        highlightsCount: existing.highlights.length,
        sent: pushRes.sent,
        pushMessage: pushRes.message,
      },
    });

    return c.json({
      periodType,
      periodKey,
      sent: pushRes.sent,
      message: pushRes.message,
      report: updated,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    safeRecordActivityLog(db, {
      category,
      action,
      triggerSource: 'manual',
      status: 'failed',
      targetDate: periodKey,
      summary: `推送 ${periodKey} ${label}异常: ${msg}`,
      durationMs: Date.now() - startedAt,
      details: { error: msg },
    });
    return c.json({ error: msg }, 500);
  }
});

const RefreshTechProfileSchema = z.object({
  rangeDays: z.number().int().min(7).max(3650).optional(),
});

app.get('/api/tech-profile', (c) => {
  return c.json(getTechProfileOverview(db));
});

app.post('/api/tech-profile/refresh', async (c) => {
  const rawBody = await c.req.json().catch(() => ({}));
  const parsed = RefreshTechProfileSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }

  try {
    const overview = await refreshTechProfile(db, {
      rangeDays: parsed.data.rangeDays,
    });
    return c.json(overview);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ error: msg }, 500);
  }
});

app.get('/api/tech-profile/skills/:slug/evidence', (c) => {
  const slug = c.req.param('slug').trim();
  if (!slug || !/^[a-z0-9_-]{1,80}$/i.test(slug)) {
    return c.json({ error: '无效的技能标识' }, 400);
  }
  const detail = getSkillEvidence(db, slug);
  if (!detail) {
    return c.json({ error: '未找到对应技能节点' }, 404);
  }
  return c.json(detail);
});

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

function serveLocalFile(filePath: string) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return null;
  }
  const ext = path.extname(filePath);
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  return new Response(fs.readFileSync(filePath), {
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
    },
  });
}

app.get('/vendor/:file', (c) => {
  const file = c.req.param('file');
  const vendorMap: Record<string, string> = {
    'preact.mjs': path.resolve(process.cwd(), 'node_modules/preact/dist/preact.mjs'),
    'preact-hooks.mjs': path.resolve(
      process.cwd(),
      'node_modules/preact/hooks/dist/hooks.mjs',
    ),
    'htm.mjs': path.resolve(process.cwd(), 'node_modules/htm/dist/htm.mjs'),
    'htm-preact.mjs': path.resolve(process.cwd(), 'node_modules/htm/preact/index.mjs'),
  };
  const target = vendorMap[file];
  if (!target) return c.notFound();
  const resp = serveLocalFile(target);
  return resp ?? c.notFound();
});

app.get('/', (c) => {
  const userAgent = c.req.header('user-agent');
  const viewParam = c.req.query('view');
  if (shouldRedirectToMobile(userAgent, viewParam)) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: '/mobile',
        Vary: 'User-Agent',
        'Cache-Control': 'no-cache',
      },
    });
  }
  const htmlPath = path.resolve(process.cwd(), 'public', 'index.html');
  const resp = serveLocalFile(htmlPath);
  if (!resp) return c.notFound();
  resp.headers.set('Vary', 'User-Agent');
  return resp;
});

app.get('/mobile', (c) => {
  const htmlPath = path.resolve(process.cwd(), 'public', 'mobile.html');
  return serveLocalFile(htmlPath) ?? c.notFound();
});

app.get('/mobile/', (c) => {
  const htmlPath = path.resolve(process.cwd(), 'public', 'mobile.html');
  return serveLocalFile(htmlPath) ?? c.notFound();
});

app.get('/favicon.ico', (c) => {
  const svgPath = path.resolve(process.cwd(), 'public', 'favicon.svg');
  return serveLocalFile(svgPath) ?? c.notFound();
});

app.get('/*', (c) => {
  const reqPath = c.req.path.replace(/^\/+/, '');
  if (!reqPath || reqPath.includes('..')) return c.notFound();
  const publicDir = path.resolve(process.cwd(), 'public');
  const target = path.resolve(publicDir, reqPath);
  if (!target.startsWith(publicDir + path.sep)) return c.notFound();
  return serveLocalFile(target) ?? c.notFound();
});

startCronScheduler(db);

const server = serve(
  {
    fetch: app.fetch,
    hostname: config.host,
    port: config.port,
  },
  (info) => {
    const displayHost = config.host === '0.0.0.0' ? 'localhost' : config.host;
    console.log(
      `[server] Worklog Sync Web UI 已启动: http://${displayHost}:${info.port} (监听 ${config.host})`,
    );
  },
);

let shuttingDown = false;
function gracefulShutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] 收到 ${signal}，正在停止定时任务并关闭服务...`);
  stopCronScheduler();

  const forceTimer = setTimeout(() => {
    console.warn('[server] 优雅退出超时，强制关闭数据库连接并退出');
    db.close();
    process.exit(0);
  }, 5000);
  forceTimer.unref();

  server.close(() => {
    clearTimeout(forceTimer);
    db.close();
    console.log('[server] 服务已安全退出');
    process.exit(0);
  });
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
