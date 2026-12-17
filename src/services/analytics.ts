import type { TimelineItem } from '../db/sqlite.js';

export type AllocationMode = 'day' | 'week';
export type AllocationGroupBy = 'project' | 'category' | 'source';

export interface AllocationSlice {
  key: string;
  label: string;
  minutes: number;
  ratio: number;
  itemCount: number;
}

export interface DailyAllocationPoint {
  date: string;
  weekday: number; // 1 (Mon) .. 7 (Sun)
  allocatedMinutes: number;
  activeMinutes: number;
  itemCount: number;
  topKey: string | null;
}

export interface TimeAllocationResult {
  mode: AllocationMode;
  date: string;
  startDate: string;
  endDate: string;
  weekKey: string;
  groupBy: AllocationGroupBy;
  includeExcluded: boolean;
  itemCount: number;
  allocatedMinutes: number;
  activeMinutes: number;
  slices: AllocationSlice[];
  dailyBreakdown: DailyAllocationPoint[];
}

export function formatLocalDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function parseLocalDate(dateStr: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) {
    throw new Error(`无效日期格式: "${dateStr}"，应为 YYYY-MM-DD`);
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(year, month - 1, day);
  if (
    d.getFullYear() !== year ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day
  ) {
    throw new Error(`非法日期: "${dateStr}"`);
  }
  return d;
}

export function getIsoWeekday(d: Date): number {
  const day = d.getDay();
  return day === 0 ? 7 : day; // 1=Mon .. 7=Sun
}

export function getIsoWeekKey(d: Date): string {
  const target = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((target.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${target.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function getWeekDateBounds(dateStr: string): {
  startDate: string;
  endDate: string;
  weekKey: string;
  dates: string[];
} {
  const d = parseLocalDate(dateStr);
  const weekday = getIsoWeekday(d); // 1..7
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - (weekday - 1));
  const dates: string[] = [];
  for (let i = 0; i < 7; i += 1) {
    const cur = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    dates.push(formatLocalDate(cur));
  }
  return {
    startDate: dates[0],
    endDate: dates[6],
    weekKey: getIsoWeekKey(monday),
    dates,
  };
}

export function isValidMonthKey(key: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(key.trim());
}

export function getMonthKey(dateStr: string): string {
  const d = parseLocalDate(dateStr);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function getMonthDateBounds(monthKey: string): {
  monthKey: string;
  startDate: string;
  endDate: string;
  dates: string[];
} {
  const trimmed = monthKey.trim();
  if (!isValidMonthKey(trimmed)) {
    throw new Error(`无效月标识: "${monthKey}"，应为 YYYY-MM`);
  }
  const [yearStr, monthStr] = trimmed.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const daysInMonth = new Date(year, month, 0).getDate();
  const dates: string[] = [];
  for (let day = 1; day <= daysInMonth; day += 1) {
    dates.push(`${yearStr}-${monthStr}-${String(day).padStart(2, '0')}`);
  }
  return {
    monthKey: trimmed,
    startDate: dates[0],
    endDate: dates[dates.length - 1],
    dates,
  };
}

export function parseTimeToMinutes(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || '').trim());
  if (!m) return 0;
  const h = Math.min(24, Math.max(0, Number(m[1])));
  const min = Math.min(59, Math.max(0, Number(m[2])));
  return h * 60 + min;
}

export function computeItemInterval(item: Pick<TimelineItem, 'startTime' | 'endTime'>): {
  startMin: number;
  endMin: number;
  durationMinutes: number;
} {
  const startMin = parseTimeToMinutes(item.startTime);
  const rawEnd = parseTimeToMinutes(item.endTime);
  let endMin: number;
  if (rawEnd < startMin) {
    // Cross-midnight fallback: clamp to end of local day
    endMin = Math.min(1440, Math.max(startMin + 15, 1440));
  } else {
    endMin = Math.min(1440, Math.max(rawEnd, startMin + 15));
  }
  const durationMinutes = Math.max(15, endMin - startMin);
  return { startMin, endMin, durationMinutes };
}

export function mergeIntervalMinutes(intervals: Array<[number, number]>): number {
  if (intervals.length === 0) return 0;
  const sorted = [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let total = 0;
  let [curStart, curEnd] = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    const [s, e] = sorted[i];
    if (s <= curEnd) {
      curEnd = Math.max(curEnd, e);
    } else {
      total += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  total += curEnd - curStart;
  return total;
}

function getGroupKey(item: TimelineItem, groupBy: AllocationGroupBy): string {
  if (groupBy === 'category') {
    return item.category?.trim() || '其他';
  }
  if (groupBy === 'source') {
    return item.source?.trim() || 'unknown';
  }
  return item.project?.trim() || '未分类项目';
}

function buildSlices(
  items: TimelineItem[],
  groupBy: AllocationGroupBy,
  allocatedMinutes: number,
): AllocationSlice[] {
  const sliceMap = new Map<string, { minutes: number; itemCount: number }>();
  for (const item of items) {
    const { durationMinutes } = computeItemInterval(item);
    const key = getGroupKey(item, groupBy);
    const existing = sliceMap.get(key) ?? { minutes: 0, itemCount: 0 };
    existing.minutes += durationMinutes;
    existing.itemCount += 1;
    sliceMap.set(key, existing);
  }
  return [...sliceMap.entries()]
    .map(([key, stat]) => ({
      key,
      label: key,
      minutes: stat.minutes,
      ratio: allocatedMinutes > 0 ? Number((stat.minutes / allocatedMinutes).toFixed(4)) : 0,
      itemCount: stat.itemCount,
    }))
    .sort((a, b) => b.minutes - a.minutes || b.itemCount - a.itemCount || a.key.localeCompare(b.key));
}

export interface PeriodStatsSummary {
  startDate: string;
  endDate: string;
  itemCount: number;
  activeDays: number;
  allocatedMinutes: number;
  activeMinutes: number;
  projectSlices: AllocationSlice[];
  categorySlices: AllocationSlice[];
  sourceSlices: AllocationSlice[];
}

export function computePeriodStats(
  items: TimelineItem[],
  options: {
    startDate: string;
    endDate: string;
    excludeProjects?: string[];
    includeExcluded?: boolean;
  },
): PeriodStatsSummary {
  const { startDate, endDate, excludeProjects = [], includeExcluded = false } = options;
  const excludeSet = new Set(excludeProjects);
  const filtered = items.filter((item) => {
    if (item.status === 'ignored') return false;
    if (item.date < startDate || item.date > endDate) return false;
    if (!includeExcluded && excludeSet.has(item.project)) return false;
    return true;
  });

  const dayIntervals = new Map<string, Array<[number, number]>>();
  let allocatedMinutes = 0;

  for (const item of filtered) {
    const { startMin, endMin, durationMinutes } = computeItemInterval(item);
    allocatedMinutes += durationMinutes;
    const intervals = dayIntervals.get(item.date) ?? [];
    intervals.push([startMin, endMin]);
    dayIntervals.set(item.date, intervals);
  }

  let activeMinutes = 0;
  for (const intervals of dayIntervals.values()) {
    activeMinutes += mergeIntervalMinutes(intervals);
  }

  return {
    startDate,
    endDate,
    itemCount: filtered.length,
    activeDays: dayIntervals.size,
    allocatedMinutes,
    activeMinutes,
    projectSlices: buildSlices(filtered, 'project', allocatedMinutes),
    categorySlices: buildSlices(filtered, 'category', allocatedMinutes),
    sourceSlices: buildSlices(filtered, 'source', allocatedMinutes),
  };
}

export function computeTimeAllocation(
  items: TimelineItem[],
  options: {
    mode: AllocationMode;
    date: string;
    groupBy: AllocationGroupBy;
    includeExcluded: boolean;
    excludeProjects: string[];
  },
): TimeAllocationResult {
  const { mode, date, groupBy, includeExcluded, excludeProjects } = options;
  const weekBounds = getWeekDateBounds(date);
  const startDate = mode === 'week' ? weekBounds.startDate : date;
  const endDate = mode === 'week' ? weekBounds.endDate : date;
  const targetDates = mode === 'week' ? weekBounds.dates : [date];

  const excludeSet = new Set(excludeProjects);
  const filtered = items.filter((item) => {
    if (item.status === 'ignored') return false;
    if (item.date < startDate || item.date > endDate) return false;
    if (!includeExcluded && excludeSet.has(item.project)) return false;
    return true;
  });

  const sliceMap = new Map<string, { minutes: number; itemCount: number }>();
  const dayIntervals = new Map<string, Array<[number, number]>>();
  const dayAllocated = new Map<string, number>();
  const dayItemCount = new Map<string, number>();
  const dayGroupMinutes = new Map<string, Map<string, number>>();

  let allocatedMinutes = 0;

  for (const item of filtered) {
    const { startMin, endMin, durationMinutes } = computeItemInterval(item);
    const key = getGroupKey(item, groupBy);

    allocatedMinutes += durationMinutes;

    const existingSlice = sliceMap.get(key) ?? { minutes: 0, itemCount: 0 };
    existingSlice.minutes += durationMinutes;
    existingSlice.itemCount += 1;
    sliceMap.set(key, existingSlice);

    const intervals = dayIntervals.get(item.date) ?? [];
    intervals.push([startMin, endMin]);
    dayIntervals.set(item.date, intervals);

    dayAllocated.set(item.date, (dayAllocated.get(item.date) ?? 0) + durationMinutes);
    dayItemCount.set(item.date, (dayItemCount.get(item.date) ?? 0) + 1);

    let gm = dayGroupMinutes.get(item.date);
    if (!gm) {
      gm = new Map();
      dayGroupMinutes.set(item.date, gm);
    }
    gm.set(key, (gm.get(key) ?? 0) + durationMinutes);
  }

  let activeMinutes = 0;
  const dailyBreakdown: DailyAllocationPoint[] = targetDates.map((dStr) => {
    const dObj = parseLocalDate(dStr);
    const active = mergeIntervalMinutes(dayIntervals.get(dStr) ?? []);
    activeMinutes += active;

    let topKey: string | null = null;
    let topMin = 0;
    const gm = dayGroupMinutes.get(dStr);
    if (gm) {
      for (const [k, mins] of gm.entries()) {
        if (mins > topMin) {
          topMin = mins;
          topKey = k;
        }
      }
    }

    return {
      date: dStr,
      weekday: getIsoWeekday(dObj),
      allocatedMinutes: dayAllocated.get(dStr) ?? 0,
      activeMinutes: active,
      itemCount: dayItemCount.get(dStr) ?? 0,
      topKey,
    };
  });

  const slices: AllocationSlice[] = [...sliceMap.entries()]
    .map(([key, stat]) => ({
      key,
      label: key,
      minutes: stat.minutes,
      ratio: allocatedMinutes > 0 ? Number((stat.minutes / allocatedMinutes).toFixed(4)) : 0,
      itemCount: stat.itemCount,
    }))
    .sort((a, b) => b.minutes - a.minutes || b.itemCount - a.itemCount || a.key.localeCompare(b.key));

  return {
    mode,
    date,
    startDate,
    endDate,
    weekKey: weekBounds.weekKey,
    groupBy,
    includeExcluded,
    itemCount: filtered.length,
    allocatedMinutes,
    activeMinutes,
    slices,
    dailyBreakdown,
  };
}
