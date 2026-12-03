import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { z } from 'zod';
import { config } from './config.js';
import { WorklogDatabase } from './db/sqlite.js';
import { runDailyReport, runScanAndSummarize } from './services/pipeline.js';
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

app.post('/api/scan', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      lookbackHours?: number;
      notifyBot?: boolean;
    };
    const result = await runScanAndSummarize(db, {
      lookbackHours: body.lookbackHours,
      notifyBot: body.notifyBot ?? false,
    });
    return c.json(result);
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
