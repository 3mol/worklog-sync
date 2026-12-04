import 'dotenv/config';
import os from 'node:os';
import path from 'node:path';

function expandHome(inputPath: string): string {
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export const config = {
  port: Number(process.env.PORT ?? 3456),
  webUiUrl: process.env.WEB_UI_URL ?? 'http://localhost:3456',
  dbPath: path.resolve(process.cwd(), 'data', 'worklog.db'),

  claudeHistoryPath: expandHome(
    process.env.CLAUDE_HISTORY_PATH ?? '~/.claude/history.jsonl',
  ),
  claudeProjectsDir: expandHome(
    process.env.CLAUDE_PROJECTS_DIR ?? '~/.claude/projects',
  ),
  orcaConfigDir: expandHome(
    process.env.ORCA_CONFIG_DIR ?? '~/.config/orca',
  ),
  piSessionsDir: expandHome(
    process.env.PI_SESSIONS_DIR ?? '~/.pi/agent/sessions',
  ),
  gitScanDirs: (process.env.GIT_SCAN_DIRS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(expandHome),
  gitAuthors: (process.env.GIT_AUTHORS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  blockGapMinutes: Number(process.env.BLOCK_GAP_MINUTES ?? 30),

  openaiApiKey: process.env.OPENAI_API_KEY ?? '',
  openaiBaseUrl: process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
  openaiModel: process.env.OPENAI_MODEL ?? 'gpt-4o-mini',

  feishuWebhookUrl: process.env.FEISHU_WEBHOOK_URL ?? '',
  feishuWebhookSecret: process.env.FEISHU_WEBHOOK_SECRET ?? '',

  feishuAppId: process.env.FEISHU_APP_ID ?? '',
  feishuAppSecret: process.env.FEISHU_APP_SECRET ?? '',
  feishuBitableAppToken: process.env.FEISHU_BITABLE_APP_TOKEN ?? '',
  feishuBitableTableId: process.env.FEISHU_BITABLE_TABLE_ID ?? '',

  cronSchedule: process.env.CRON_SCHEDULE ?? '*/30 * * * *',
  cronScanAnalyze: process.env.CRON_SCAN_ANALYZE === 'true',
  cronScanNotify: process.env.CRON_SCAN_NOTIFY === 'true',
  dailyReportCron: process.env.DAILY_REPORT_CRON ?? '30 18 * * *',
};
