import type { RawActivityRecord, TimelineItem } from '../db/sqlite.js';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function parseDailyReportCronList(raw: string): string[] {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'off') return [];
  const parts = trimmed
    .split(/[;；\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.toLowerCase() !== 'off');
  return [...new Set(parts)];
}

function extractHHMMsFromCron(cronExpr: string): string[] {
  const trimmed = String(cronExpr || '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'off') return [];
  const parts = trimmed.split(/\s+/);
  if (parts.length < 2) return [];
  const minutes = parts[0]
    .split(',')
    .map((v) => Number(v))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 59);
  const hours = parts[1]
    .split(',')
    .map((v) => Number(v))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 23);
  if (minutes.length === 0 || hours.length === 0) return [];
  const out: string[] = [];
  for (const h of hours) {
    for (const m of minutes) {
      out.push(`${pad2(h)}:${pad2(m)}`);
    }
  }
  return out;
}

export function parseDailyReportCronTimes(raw: string): string[] {
  const exprs = parseDailyReportCronList(raw);
  const all = exprs.flatMap(extractHHMMsFromCron);
  return [...new Set(all)].sort((a, b) => a.localeCompare(b));
}

export function parseDailyReportCutoffHHMM(cronExpr: string, fallback = '18:00'): string {
  const times = parseDailyReportCronTimes(cronExpr);
  if (times.length === 0) return fallback;
  return times[times.length - 1];
}

export interface ScheduledReportWindow {
  prevHHMM: string;
  currentHHMM: string;
  spansYesterday: boolean;
  isMultiSlot: boolean;
  windowLabel: string;
}

export interface RawRecordTimeWindow {
  startDate: string;
  startAfterHHMM?: string;
  endDate: string;
  endAtOrBeforeHHMM?: string;
}

function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function resolveCronTriggerHHMM(cronExpr: string, now = new Date()): string {
  const actualHHMM = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  const slots = [...new Set(extractHHMMsFromCron(cronExpr))].sort((a, b) => a.localeCompare(b));
  if (slots.length === 0) return actualHHMM;
  if (slots.length === 1) return slots[0];
  if (slots.includes(actualHHMM)) return actualHHMM;

  const actualMin = hhmmToMinutes(actualHHMM);
  let bestSlot = slots[0];
  let bestDist = Infinity;
  let bestIsBefore = false;

  for (const slot of slots) {
    const slotMin = hhmmToMinutes(slot);
    const forwardElapsed = (actualMin - slotMin + 1440) % 1440;
    const dist = Math.min(forwardElapsed, 1440 - forwardElapsed);
    const isBefore = forwardElapsed <= 720;
    if (dist < bestDist || (dist === bestDist && isBefore && !bestIsBefore)) {
      bestSlot = slot;
      bestDist = dist;
      bestIsBefore = isBefore;
    }
  }

  return bestSlot;
}

export function resolveScheduledReportWindow(
  allCronExprs: string,
  currentTriggerHHMM: string,
  fallbackPrev = '18:00',
): ScheduledReportWindow {
  const times = parseDailyReportCronTimes(allCronExprs);
  const isMultiSlot = times.length > 1;
  const earlierSlots = times.filter((t) => t < currentTriggerHHMM);

  if (earlierSlots.length > 0) {
    const prevHHMM = earlierSlots[earlierSlots.length - 1];
    return {
      prevHHMM,
      currentHHMM: currentTriggerHHMM,
      spansYesterday: false,
      isMultiSlot,
      windowLabel: `今日 ${prevHHMM} ~ ${currentTriggerHHMM}`,
    };
  }

  const prevHHMM = times.length > 0 ? times[times.length - 1] : fallbackPrev;
  return {
    prevHHMM,
    currentHHMM: currentTriggerHHMM,
    spansYesterday: true,
    isMultiSlot,
    windowLabel: isMultiSlot
      ? `昨夜 ${prevHHMM} ~ 今日 ${currentTriggerHHMM}`
      : `含昨晚 ${prevHHMM} 后`,
  };
}

export function getOffsetLocalDate(dateStr: string, offsetDays: number): string {
  const [yStr, mStr, dStr] = dateStr.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) {
    throw new Error(`Invalid date format (expected YYYY-MM-DD): ${dateStr}`);
  }
  const dt = new Date(y, m - 1, d + offsetDays);
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

export function resolveDailyReportRawWindow(
  targetDate: string,
  yesterdayStr: string,
  cutoffHHMM: string,
  scheduledWindow: ScheduledReportWindow | null,
): RawRecordTimeWindow {
  if (scheduledWindow) {
    if (scheduledWindow.spansYesterday) {
      return {
        startDate: yesterdayStr,
        startAfterHHMM: scheduledWindow.prevHHMM,
        endDate: targetDate,
        endAtOrBeforeHHMM: scheduledWindow.isMultiSlot
          ? scheduledWindow.currentHHMM
          : undefined,
      };
    }
    return {
      startDate: targetDate,
      startAfterHHMM: scheduledWindow.prevHHMM,
      endDate: targetDate,
      endAtOrBeforeHHMM: scheduledWindow.isMultiSlot
        ? scheduledWindow.currentHHMM
        : undefined,
    };
  }
  return {
    startDate: yesterdayStr,
    startAfterHHMM: cutoffHHMM,
    endDate: targetDate,
  };
}

export function isRawRecordInTimeWindow(
  record: Pick<RawActivityRecord, 'date' | 'time'>,
  window: RawRecordTimeWindow,
): boolean {
  if (record.date < window.startDate || record.date > window.endDate) {
    return false;
  }
  const hhmm = String(record.time || '').slice(0, 5);
  if (window.startAfterHHMM && record.date === window.startDate) {
    if (!hhmm || hhmm <= window.startAfterHHMM) return false;
  }
  if (window.endAtOrBeforeHHMM && record.date === window.endDate) {
    if (!hhmm || hhmm > window.endAtOrBeforeHHMM) return false;
  }
  return true;
}

export function isRecordCoveredByTimeline(
  record: Pick<RawActivityRecord, 'date' | 'project' | 'time'>,
  timelineItems: Array<
    Pick<TimelineItem, 'date' | 'project' | 'startTime' | 'endTime'> & {
      touchedProjects?: string[];
    }
  >,
): boolean {
  const hhmm = String(record.time || '').slice(0, 5);
  if (!hhmm) return false;
  return timelineItems.some(
    (item) =>
      item.date === record.date &&
      (item.project === record.project ||
        (Array.isArray(item.touchedProjects) &&
          item.touchedProjects.includes(record.project))) &&
      item.startTime <= hhmm &&
      item.endTime >= hhmm,
  );
}

export function selectRolling24hReportItems(
  yesterdayItems: TimelineItem[],
  todayItems: TimelineItem[],
  cutoffHHMM: string,
): {
  items: TimelineItem[];
  yesterdayEveningCount: number;
} {
  const yesterdayEvening = yesterdayItems
    .filter((item) => item.status !== 'ignored' && item.endTime > cutoffHHMM)
    .sort((a, b) => a.startTime.localeCompare(b.startTime));
  const todayValid = todayItems
    .filter((item) => item.status !== 'ignored')
    .sort((a, b) => a.startTime.localeCompare(b.startTime));
  return {
    items: [...yesterdayEvening, ...todayValid],
    yesterdayEveningCount: yesterdayEvening.length,
  };
}

export function selectScheduledReportItems(
  yesterdayItems: TimelineItem[],
  todayItems: TimelineItem[],
  window: ScheduledReportWindow,
): {
  items: TimelineItem[];
  yesterdayEveningCount: number;
} {
  if (window.spansYesterday) {
    const filteredTodayItems = window.isMultiSlot
      ? todayItems.filter((item) => item.startTime <= window.currentHHMM)
      : todayItems;
    return selectRolling24hReportItems(yesterdayItems, filteredTodayItems, window.prevHHMM);
  }
  const todayWindow = todayItems
    .filter(
      (item) =>
        item.status !== 'ignored' &&
        item.endTime > window.prevHHMM &&
        (!window.isMultiSlot || item.startTime <= window.currentHHMM),
    )
    .sort((a, b) => a.startTime.localeCompare(b.startTime));
  return {
    items: todayWindow,
    yesterdayEveningCount: 0,
  };
}
