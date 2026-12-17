import cron from 'node-cron';
import {
  envDefaultSettings,
  expandHome,
  type RawAppSettings,
  type RuntimeAppConfig,
} from './config.js';
import type { WorklogDatabase } from './db/sqlite.js';
import { normalizeAnalyzeConcurrency } from './services/concurrency.js';
import { validateWhitelistRules } from './services/report-whitelist.js';
import { parseDailyReportCronList } from './services/daily-report-window.js';
import { resolveAgentPathSettings } from './services/agent-paths.js';

export const SECRET_SETTING_KEYS = [
  'openaiApiKey',
  'feishuWebhookUrl',
  'feishuWebhookSecret',
  'feishuAppSecret',
] as const;

export type SecretSettingKey = (typeof SECRET_SETTING_KEYS)[number];

const SECRET_KEY_SET = new Set<string>(SECRET_SETTING_KEYS);

const STRING_SETTING_KEYS = [
  'webUiUrl',
  'claudeHistoryPath',
  'claudeProjectsDir',
  'orcaConfigDir',
  'piSessionsDir',
  'openaiBaseUrl',
  'openaiModel',
  'feishuAppId',
  'feishuBitableAppToken',
  'feishuBitableTableId',
  'cronSchedule',
  'dailyReportCron',
  'reviewReminderCron',
  'weeklyReportCron',
  'monthlyReportCron',
] as const;

const BOOLEAN_SETTING_KEYS = ['cronScanAnalyze', 'cronScanNotify', 'reviewReminderEnabled'] as const;
const ARRAY_SETTING_KEYS = ['gitScanDirs', 'gitAuthors'] as const;

export class ConfigValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigValidationError';
  }
}

export function getEffectiveRawSettings(db: WorklogDatabase): RawAppSettings {
  const overrides = db.getRawSettingsOverrides();
  const merged: RawAppSettings = {
    ...envDefaultSettings,
    gitScanDirs: [...envDefaultSettings.gitScanDirs],
    gitAuthors: [...envDefaultSettings.gitAuthors],
  };

  for (const key of Object.keys(overrides) as Array<keyof RawAppSettings>) {
    const val = overrides[key];
    if (val !== undefined) {
      (merged as unknown as Record<string, unknown>)[key] = Array.isArray(val)
        ? [...val]
        : val;
    }
  }

  return merged;
}

export function getRuntimeConfig(db: WorklogDatabase): RuntimeAppConfig {
  const raw = getEffectiveRawSettings(db);
  const gap = Number(raw.blockGapMinutes);
  const { resolved: agentPaths } = resolveAgentPathSettings(raw);
  return {
    ...raw,
    ...agentPaths,
    gitScanDirs: raw.gitScanDirs.map(expandHome),
    blockGapMinutes: Number.isFinite(gap) ? Math.max(1, Math.round(gap)) : 30,
    analyzeConcurrency: normalizeAnalyzeConcurrency(raw.analyzeConcurrency, 2),
  };
}

export function getHealthStatus(db: WorklogDatabase) {
  const cfg = getRuntimeConfig(db);
  return {
    ok: true,
    llmConfigured: Boolean(cfg.openaiApiKey),
    botConfigured: Boolean(cfg.feishuWebhookUrl),
    bitableConfigured: Boolean(
      cfg.feishuAppId &&
        cfg.feishuAppSecret &&
        cfg.feishuBitableAppToken &&
        cfg.feishuBitableTableId,
    ),
  };
}

export function maskSecret(val: string): string {
  if (!val) return '';
  if (val.length <= 8) return '••••';
  return `${val.slice(0, 4)}••••${val.slice(-4)}`;
}

export function getPublicConfigResponse(db: WorklogDatabase) {
  const raw = getEffectiveRawSettings(db);
  const { statuses: detectedAgents } = resolveAgentPathSettings(raw);

  const publicSettings: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (!SECRET_KEY_SET.has(key)) {
      publicSettings[key] = val;
    }
  }

  const secrets: Record<SecretSettingKey, { configured: boolean; masked: string }> = {
    openaiApiKey: {
      configured: Boolean(raw.openaiApiKey),
      masked: maskSecret(raw.openaiApiKey),
    },
    feishuWebhookUrl: {
      configured: Boolean(raw.feishuWebhookUrl),
      masked: maskSecret(raw.feishuWebhookUrl),
    },
    feishuWebhookSecret: {
      configured: Boolean(raw.feishuWebhookSecret),
      masked: maskSecret(raw.feishuWebhookSecret),
    },
    feishuAppSecret: {
      configured: Boolean(raw.feishuAppSecret),
      masked: maskSecret(raw.feishuAppSecret),
    },
  };

  return {
    excludeProjects: db.getExcludeProjects(),
    hideExcludedProjects: db.getHideExcludedProjects(),
    reportWhitelist: db.getReportWhitelist(),
    knownProjects: db.listKnownProjects(),
    settings: publicSettings,
    secrets,
    detectedAgents,
    health: getHealthStatus(db),
  };
}

function validateCronExpr(expr: string, label: string): string {
  const trimmed = expr.trim();
  if (!trimmed || trimmed.toLowerCase() === 'off') {
    return trimmed;
  }
  if (!cron.validate(trimmed)) {
    throw new ConfigValidationError(`${label} Cron 表达式无效: "${trimmed}"`);
  }
  return trimmed;
}

function validateMultiCronExpr(expr: string, label: string): string {
  const trimmed = expr.trim();
  if (!trimmed || trimmed.toLowerCase() === 'off') {
    return trimmed;
  }
  const list = parseDailyReportCronList(trimmed);
  if (list.length === 0) {
    return 'off';
  }
  for (const item of list) {
    if (!cron.validate(item)) {
      throw new ConfigValidationError(`${label} Cron 表达式无效: "${item}"`);
    }
  }
  return list.join('; ');
}

export function updateConfigFromPayload(db: WorklogDatabase, body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ConfigValidationError('Invalid JSON body');
  }

  const payload = body as {
    excludeProjects?: unknown;
    hideExcludedProjects?: unknown;
    reportWhitelist?: unknown;
    settings?: unknown;
    clearedSecrets?: unknown;
  };

  if (payload.excludeProjects !== undefined) {
    if (!Array.isArray(payload.excludeProjects)) {
      throw new ConfigValidationError('excludeProjects must be an array of strings');
    }
    db.setExcludeProjects(
      payload.excludeProjects.filter((x): x is string => typeof x === 'string'),
    );
  }

  if (payload.hideExcludedProjects !== undefined) {
    if (typeof payload.hideExcludedProjects !== 'boolean') {
      throw new ConfigValidationError('hideExcludedProjects must be a boolean');
    }
    db.setHideExcludedProjects(payload.hideExcludedProjects);
  }

  if (payload.reportWhitelist !== undefined) {
    if (!Array.isArray(payload.reportWhitelist)) {
      throw new ConfigValidationError('reportWhitelist must be an array of strings');
    }
    const validation = validateWhitelistRules(
      payload.reportWhitelist.filter((x): x is string => typeof x === 'string'),
    );
    if (!validation.valid) {
      throw new ConfigValidationError(validation.error);
    }
    db.setReportWhitelist(validation.rules);
  }

  const beforeRaw = getEffectiveRawSettings(db);
  const nextOverrides: Partial<RawAppSettings> = { ...db.getRawSettingsOverrides() };
  let settingsChanged = false;

  const clearedSet = new Set<SecretSettingKey>();
  if (payload.clearedSecrets !== undefined) {
    if (!Array.isArray(payload.clearedSecrets)) {
      throw new ConfigValidationError('clearedSecrets must be an array');
    }
    for (const k of payload.clearedSecrets) {
      if (typeof k === 'string' && SECRET_KEY_SET.has(k)) {
        clearedSet.add(k as SecretSettingKey);
      }
    }
  }

  for (const key of clearedSet) {
    nextOverrides[key] = '';
    settingsChanged = true;
  }

  if (payload.settings !== undefined) {
    if (!payload.settings || typeof payload.settings !== 'object' || Array.isArray(payload.settings)) {
      throw new ConfigValidationError('settings must be an object');
    }
    const incoming = payload.settings as Record<string, unknown>;

    for (const key of STRING_SETTING_KEYS) {
      if (incoming[key] === undefined) continue;
      if (typeof incoming[key] !== 'string') {
        throw new ConfigValidationError(`${key} must be a string`);
      }
      let val = (incoming[key] as string).trim();
      if (key === 'cronSchedule') {
        val = validateCronExpr(val, '定时增量扫描');
      } else if (key === 'dailyReportCron') {
        val = validateMultiCronExpr(val, '每日日报');
      } else if (key === 'reviewReminderCron') {
        val = validateCronExpr(val, '每周复盘寄生时间提醒');
      } else if (key === 'weeklyReportCron') {
        val = validateCronExpr(val, '每周周报');
      } else if (key === 'monthlyReportCron') {
        val = validateCronExpr(val, '每月月报');
      }
      nextOverrides[key] = val;
      settingsChanged = true;
    }

    for (const key of BOOLEAN_SETTING_KEYS) {
      if (incoming[key] === undefined) continue;
      if (typeof incoming[key] !== 'boolean') {
        throw new ConfigValidationError(`${key} must be a boolean`);
      }
      nextOverrides[key] = incoming[key] as boolean;
      settingsChanged = true;
    }

    for (const key of ARRAY_SETTING_KEYS) {
      if (incoming[key] === undefined) continue;
      if (!Array.isArray(incoming[key])) {
        throw new ConfigValidationError(`${key} must be an array of strings`);
      }
      const cleaned = [
        ...new Set(
          (incoming[key] as unknown[])
            .filter((x): x is string => typeof x === 'string')
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      ];
      nextOverrides[key] = cleaned;
      settingsChanged = true;
    }

    if (incoming.blockGapMinutes !== undefined) {
      const gap = Number(incoming.blockGapMinutes);
      if (!Number.isFinite(gap) || !Number.isInteger(gap) || gap < 1 || gap > 480) {
        throw new ConfigValidationError('会话聚合间隔（blockGapMinutes）必须是 1 到 480 之间的整数');
      }
      nextOverrides.blockGapMinutes = gap;
      settingsChanged = true;
    }

    if (incoming.analyzeConcurrency !== undefined) {
      const conc = Number(incoming.analyzeConcurrency);
      if (!Number.isFinite(conc) || !Number.isInteger(conc) || conc < 1 || conc > 10) {
        throw new ConfigValidationError('多天并发分析数（analyzeConcurrency）必须是 1 到 10 之间的整数');
      }
      nextOverrides.analyzeConcurrency = conc;
      settingsChanged = true;
    }

    for (const key of SECRET_SETTING_KEYS) {
      if (incoming[key] === undefined) continue;
      if (typeof incoming[key] !== 'string') {
        throw new ConfigValidationError(`${key} must be a string`);
      }
      const val = (incoming[key] as string).trim();
      if (val.length > 0 && !clearedSet.has(key)) {
        nextOverrides[key] = val;
        settingsChanged = true;
      }
    }
  }

  if (settingsChanged) {
    db.setRawSettingsOverrides(nextOverrides);
  }

  const afterRaw = getEffectiveRawSettings(db);
  const cronChanged =
    beforeRaw.cronSchedule !== afterRaw.cronSchedule ||
    beforeRaw.dailyReportCron !== afterRaw.dailyReportCron ||
    beforeRaw.weeklyReportCron !== afterRaw.weeklyReportCron ||
    beforeRaw.monthlyReportCron !== afterRaw.monthlyReportCron ||
    beforeRaw.cronScanAnalyze !== afterRaw.cronScanAnalyze ||
    beforeRaw.cronScanNotify !== afterRaw.cronScanNotify ||
    beforeRaw.reviewReminderEnabled !== afterRaw.reviewReminderEnabled ||
    beforeRaw.reviewReminderCron !== afterRaw.reviewReminderCron;

  return {
    cronChanged,
    response: getPublicConfigResponse(db),
  };
}
