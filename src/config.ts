import 'dotenv/config';
import os from 'node:os';
import path from 'node:path';

export function expandHome(inputPath: string): string {
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export interface RawAppSettings {
  webUiUrl: string;
  claudeHistoryPath: string;
  claudeProjectsDir: string;
  orcaConfigDir: string;
  piSessionsDir: string;
  gitScanDirs: string[];
  gitAuthors: string[];
  blockGapMinutes: number;
  openaiApiKey: string;
  openaiBaseUrl: string;
  openaiModel: string;
  analyzeConcurrency: number;
  feishuWebhookUrl: string;
  feishuWebhookSecret: string;
  feishuAppId: string;
  feishuAppSecret: string;
  feishuBitableAppToken: string;
  feishuBitableTableId: string;
  cronSchedule: string;
  cronScanAnalyze: boolean;
  cronScanNotify: boolean;
  dailyReportCron: string;
  reviewReminderEnabled: boolean;
  reviewReminderCron: string;
  weeklyReportCron: string;
  monthlyReportCron: string;
}

export type RuntimeAppConfig = RawAppSettings;

export const envDefaultSettings: RawAppSettings = {
  webUiUrl: process.env.WEB_UI_URL ?? 'http://localhost:3456',
  claudeHistoryPath: process.env.CLAUDE_HISTORY_PATH ?? '~/.claude/history.jsonl',
  claudeProjectsDir: process.env.CLAUDE_PROJECTS_DIR ?? '~/.claude/projects',
  orcaConfigDir: process.env.ORCA_CONFIG_DIR ?? '~/.config/orca',
  piSessionsDir: process.env.PI_SESSIONS_DIR ?? '~/.pi/agent/sessions',
  gitScanDirs: (process.env.GIT_SCAN_DIRS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  gitAuthors: (process.env.GIT_AUTHORS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  blockGapMinutes: Number(process.env.BLOCK_GAP_MINUTES ?? 30),

  openaiApiKey: process.env.OPENAI_API_KEY ?? '',
  openaiBaseUrl: process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
  openaiModel: process.env.OPENAI_MODEL ?? 'gpt-4o-mini',
  analyzeConcurrency: Number(process.env.ANALYZE_CONCURRENCY ?? 2),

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
  reviewReminderEnabled: process.env.REVIEW_REMINDER_ENABLED === 'true',
  reviewReminderCron: process.env.REVIEW_REMINDER_CRON ?? '20 9 * * 1-5',
  weeklyReportCron: process.env.WEEKLY_REPORT_CRON ?? 'off',
  monthlyReportCron: process.env.MONTHLY_REPORT_CRON ?? 'off',
};

export const config = {
  host: process.env.HOST?.trim() || '127.0.0.1',
  port: Number(process.env.PORT ?? 3456),
  dbPath: process.env.DB_PATH
    ? expandHome(process.env.DB_PATH)
    : path.resolve(process.cwd(), 'data', 'worklog.db'),

  ...envDefaultSettings,
  claudeHistoryPath: expandHome(envDefaultSettings.claudeHistoryPath),
  claudeProjectsDir: expandHome(envDefaultSettings.claudeProjectsDir),
  orcaConfigDir: expandHome(envDefaultSettings.orcaConfigDir),
  piSessionsDir: expandHome(envDefaultSettings.piSessionsDir),
  gitScanDirs: envDefaultSettings.gitScanDirs.map(expandHome),
};
