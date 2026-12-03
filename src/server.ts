import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { z } from 'zod';
import { config } from './config.js';
import { WorklogDatabase } from './db/sqlite.js';
import {
  getJobStatus,
  getPendingBlocksFromDb,
  runDailyReport,
  runScanOnly,
  triggerAsyncAnalyze,
} from './services/pipeline.js';
import { reportToFeishuBitable } from './integrations/feishu-bitable.js';
import { sendFeishuBotReminder } from './integrations/feishu-bot.js';
import { startCronScheduler } from './cron/scheduler.js';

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
  return c.json({
    ok: true,
    llmConfigured: Boolean(config.openaiApiKey),
    botConfigured: Boolean(config.feishuWebhookUrl),
    bitableConfigured: Boolean(
      config.feishuAppId &&
        config.feishuAppSecret &&
        config.feishuBitableAppToken &&
        config.feishuBitableTableId,
    ),
  });
});

app.get('/api/timeline', (c) => {
  const date = c.req.query('date') || undefined;
  const items = db.listTimelineItems(date);
  return c.json({ items });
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
      lookbackHours?: number;
    };
    const scanRes = await runScanOnly(db, {
      lookbackHours: body.lookbackHours,
    });

    return c.json({
      rawCount: scanRes.rawCount,
      newRawInserted: scanRes.newRawInserted,
      totalBlockCount: scanRes.totalBlockCount,
      skippedBlockCount: scanRes.skippedBlockCount,
      pendingCount: scanRes.pendingBlocks.length,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ error: msg }, 500);
  }
});

app.post('/api/analyze', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      range?: 'today' | '7d';
      date?: string;
      notifyBot?: boolean;
    };

    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    const pendingBlocks =
      body.range === '7d'
        ? getPendingBlocksFromDb(db, { lookbackHours: 168 })
        : getPendingBlocksFromDb(db, { date: body.date || todayStr });

    if (pendingBlocks.length === 0) {
      return c.json({
        started: false,
        blocksCount: 0,
        message: '没有待分析的新时间块（已全部整理或暂无原始会话，请先扫描）',
      });
    }
    const job = triggerAsyncAnalyze(db, pendingBlocks, {
      notifyBot: body.notifyBot ?? false,
    });
    return c.json({
      ...job,
      message: job.started
        ? `已启动异步 LLM 分析（共 ${job.blocksCount} 个时间块）`
        : '已有 LLM 分析任务正在运行中',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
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
    const items =
      ids.length > 0
        ? db.getItemsByIds(ids).filter((i) => i.status !== 'reported')
        : db.listTimelineItems().filter((i) => i.selected && i.status === 'draft');

    if (items.length === 0) {
      return c.json({ error: '没有可上报的待确认记录' }, 400);
    }

    const res = await reportToFeishuBitable(items, {
      appId: config.feishuAppId,
      appSecret: config.feishuAppSecret,
      appToken: config.feishuBitableAppToken,
      tableId: config.feishuBitableTableId,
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
    const items = db
      .listTimelineItems(body.date || undefined)
      .filter((i) => i.status === 'draft');

    const res = await sendFeishuBotReminder(items, {
      webhookUrl: config.feishuWebhookUrl,
      webhookSecret: config.feishuWebhookSecret,
      webUiUrl: config.webUiUrl,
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

app.get('/', (c) => {
  const htmlPath = path.resolve(process.cwd(), 'public', 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf-8');
  return c.html(html);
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
