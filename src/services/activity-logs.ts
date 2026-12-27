import type { WorklogDatabase } from '../db/sqlite.js';
import { formatLocalDate, getIsoWeekKey, parseLocalDate } from './analytics.js';
import { getWeekBoundsFromWeekKey, isValidWeekKey } from './weekly-review.js';

export const ACTIVITY_LOG_CATEGORIES = [
  'scan',
  'analyze',
  'daily_report',
  'weekly_report',
  'monthly_report',
  'bitable_report',
  'bot_notify',
] as const;

export type ActivityLogCategory = (typeof ACTIVITY_LOG_CATEGORIES)[number];

export const ACTIVITY_LOG_TRIGGERS = ['manual', 'cron', 'retry'] as const;
export type ActivityLogTrigger = (typeof ACTIVITY_LOG_TRIGGERS)[number];

export const ACTIVITY_LOG_STATUSES = ['success', 'skipped', 'failed'] as const;
export type ActivityLogStatus = (typeof ACTIVITY_LOG_STATUSES)[number];

const CATEGORY_SET = new Set<string>(ACTIVITY_LOG_CATEGORIES);
const STATUS_SET = new Set<string>(ACTIVITY_LOG_STATUSES);

export interface NewActivityLogInput {
  category: ActivityLogCategory;
  action: string;
  triggerSource?: ActivityLogTrigger;
  status: ActivityLogStatus;
  targetDate?: string | null;
  summary: string;
  details?: Record<string, unknown>;
  durationMs?: number;
  createdAt?: number;
}

export interface ActivityLogRecord {
  id: number;
  category: ActivityLogCategory;
  action: string;
  triggerSource: ActivityLogTrigger;
  status: ActivityLogStatus;
  targetDate: string | null;
  summary: string;
  details: Record<string, unknown>;
  durationMs: number;
  createdAt: number;
  localDate: string;
  weekKey: string;
}

export interface ActivityLogWeekSummary {
  total: number;
  success: number;
  skipped: number;
  failed: number;
  byCategory: Record<ActivityLogCategory, number>;
}

export interface AvailableLogWeek {
  weekKey: string;
  weekStart: string;
  weekEnd: string;
  total: number;
  failed: number;
}

export interface ActivityLogWeekPagination {
  weekKey: string;
  weekStart: string;
  weekEnd: string;
  prevWeekKey: string;
  nextWeekKey: string;
  currentWeekKey: string;
  isCurrentWeek: boolean;
}

export interface WeeklyActivityLogsResponse extends ActivityLogWeekPagination {
  summary: ActivityLogWeekSummary;
  items: ActivityLogRecord[];
  totalMatched: number;
  availableWeeks: AvailableLogWeek[];
}

export class ActivityLogValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ActivityLogValidationError';
  }
}

export function createEmptyCategoryCounts(): Record<ActivityLogCategory, number> {
  return {
    scan: 0,
    analyze: 0,
    daily_report: 0,
    weekly_report: 0,
    monthly_report: 0,
    bitable_report: 0,
    bot_notify: 0,
  };
}

export function isValidActivityLogCategory(val: string): val is ActivityLogCategory {
  return CATEGORY_SET.has(val);
}

export function isValidActivityLogStatus(val: string): val is ActivityLogStatus {
  return STATUS_SET.has(val);
}

export function resolveLogDateAndWeek(createdAt: number): {
  localDate: string;
  weekKey: string;
} {
  const dt = new Date(createdAt);
  return {
    localDate: formatLocalDate(dt),
    weekKey: getIsoWeekKey(dt),
  };
}

export function shiftIsoWeekKey(weekKey: string, offsetWeeks: number): string {
  const bounds = getWeekBoundsFromWeekKey(weekKey);
  const start = parseLocalDate(bounds.weekStart);
  const shifted = new Date(
    start.getFullYear(),
    start.getMonth(),
    start.getDate() + offsetWeeks * 7,
  );
  return getIsoWeekKey(shifted);
}

export function resolveActivityLogWeekPagination(
  weekKey?: string,
  now = new Date(),
): ActivityLogWeekPagination {
  const currentWeekKey = getIsoWeekKey(now);
  const trimmed = weekKey?.trim();
  const targetWeekKey = trimmed || currentWeekKey;

  if (!isValidWeekKey(targetWeekKey)) {
    throw new ActivityLogValidationError(
      `无效的 week 参数: "${targetWeekKey}"，应为 YYYY-Www`,
    );
  }

  let bounds;
  try {
    bounds = getWeekBoundsFromWeekKey(targetWeekKey);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ActivityLogValidationError(msg);
  }

  return {
    weekKey: bounds.weekKey,
    weekStart: bounds.weekStart,
    weekEnd: bounds.weekEnd,
    prevWeekKey: shiftIsoWeekKey(bounds.weekKey, -1),
    nextWeekKey: shiftIsoWeekKey(bounds.weekKey, 1),
    currentWeekKey,
    isCurrentWeek: bounds.weekKey === currentWeekKey,
  };
}

export function safeRecordActivityLog(
  db: Pick<WorklogDatabase, 'recordActivityLog'>,
  input: NewActivityLogInput,
): void {
  try {
    db.recordActivityLog(input);
  } catch (err) {
    console.warn('[activity-logs] 写入运行日志失败:', err);
  }
}
