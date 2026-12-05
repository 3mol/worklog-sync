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
import { reportToFeishuBitable } from './integrations/feishu-bitable.js';
import { sendFeishuBotReminder } from './integrations/feishu-bot.js';
import { reloadCronScheduler, startCronScheduler } from './cron/scheduler.js';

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
  return c.json({ dates: db.listAvailableDates() });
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
  const date = c.req.query('date') || undefined;
  const items = db.listTimelineItems(date);
  return c.json({
    items,
    rawCount: date ? db.countRawActivitiesByDate(date) : undefined,
  });
});

app.get('/api/raw', (c) => {
  const date = c.req.query('date') || undefined;
  const items = db.listRawActivities(date);
  return c.json({ items });
});

app.get('/api/status', (c) => {
  return c.json(getJobStatus());
});

app.post('/api/scan', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      startDate?: string;
      endDate?: string;
      force?: boolean;
      lookbackHours?: number;
      lookbackDays?: number;
    };
    const scanRes = await runScanOnly(db, {
      startDate: body.startDate,
      endDate: body.endDate,
      force: Boolean(body.force),
      lookbackHours: body.lookbackHours,
      lookbackDays: body.lookbackDays,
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
    };

    if (getJobStatus().analyzeRunning) {
      return c.json({
        started: false,
        blocksCount: 0,
        deletedDraftCount: 0,
        message: '已有分析任务正在运行',
      });
    }

    let pendingBlocks;
    let deletedDraftCount = 0;

    if (body.startDate || body.endDate) {
      const start = body.startDate || body.endDate!;
      const end = body.endDate || body.startDate!;
      parseLocalDateBounds(start, end);
      if (body.force) {
        deletedDraftCount = db.deleteDraftItemsByDateRange(start, end);
      }
      pendingBlocks = getPendingBlocksFromDb(db, { startDate: start, endDate: end });
    } else {
      const todayStr = getTodayLocalDate();
      const targetDate = body.date || todayStr;

      if (body.force) {
        if (body.range === '7d') {
          deletedDraftCount = db.deleteDraftItemsByDateRange(
            formatLocalDate(getStartOfLocalDay(7)),
            todayStr,
          );
        } else if (body.range === '30d') {
          deletedDraftCount = db.deleteDraftItemsByDateRange(
            formatLocalDate(getStartOfLocalDay(30)),
            todayStr,
          );
        } else if (!body.range || body.range === 'today') {
          deletedDraftCount = db.deleteDraftItemsByDate(targetDate);
        }
      }

      if (body.range === '7d') {
        pendingBlocks = getPendingBlocksFromDb(db, { lookbackDays: 7 });
      } else if (body.range === '30d') {
        pendingBlocks = getPendingBlocksFromDb(db, { lookbackDays: 30 });
      } else if (body.range === 'all') {
        pendingBlocks = getPendingBlocksFromDb(db, {});
      } else {
        pendingBlocks = getPendingBlocksFromDb(db, { date: targetDate });
      }
    }

    if (pendingBlocks.length === 0) {
      return c.json({
        started: false,
        blocksCount: 0,
        deletedDraftCount,
        message: '没有待分析的时间块（已全部整理或暂无原始记录）',
      });
    }
    const job = triggerAsyncAnalyze(db, pendingBlocks, {
      notifyBot: body.notifyBot ?? false,
    });
    return c.json({
      ...job,
      deletedDraftCount,
      message: job.started
        ? `已启动${body.force ? '重新' : ''}分析（${job.blocksCount} 个时间块）`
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

app.post('/api/report', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as { ids?: number[] };
    const ids = Array.isArray(body.ids) ? body.ids.filter((n) => Number.isInteger(n)) : [];
    const excludeSet = new Set(db.getExcludeProjects());
    const items = (
      ids.length > 0
        ? db.getItemsByIds(ids).filter((i) => i.status !== 'reported')
        : db.listSelectedDraftItems()
    ).filter((i) => !excludeSet.has(i.project));

    if (items.length === 0) {
      return c.json({ error: '没有可上报的待确认记录（已排除过滤项目）' }, 400);
    }

    const cfg = getRuntimeConfig(db);
    const res = await reportToFeishuBitable(items, {
      appId: cfg.feishuAppId,
      appSecret: cfg.feishuAppSecret,
      appToken: cfg.feishuBitableAppToken,
      tableId: cfg.feishuBitableTableId,
    });

    db.markItemsReported(res.records);
    return c.json({ reportedCount: res.reportedCount, records: res.records });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ error: msg }, 500);
  }
});

app.post('/api/notify', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as { date?: string };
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

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function serveLocalFile(filePath: string) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return null;
  }
  const ext = path.extname(filePath);
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  return new Response(fs.readFileSync(filePath), {
    headers: { 'Content-Type': contentType },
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
  const htmlPath = path.resolve(process.cwd(), 'public', 'index.html');
  return serveLocalFile(htmlPath) ?? c.notFound();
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

serve(
  {
    fetch: app.fetch,
    port: config.port,
  },
  (info) => {
    console.log(`[server] Worklog Sync Web UI 已启动: http://localhost:${info.port}`);
  },
);
