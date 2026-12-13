import type { RawActivityRecord, TimelineItem } from '../db/sqlite.js';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function parseDailyReportCutoffHHMM(cronExpr: string, fallback = '18:00'): string {
  const trimmed = String(cronExpr || '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'off') return fallback;
  const parts = trimmed.split(/\s+/);
  if (parts.length < 2) return fallback;
  const minute = Number(parts[0]);
  const hour = Number(parts[1]);
  if (
    !Number.isInteger(minute) ||
    !Number.isInteger(hour) ||
    minute < 0 ||
    minute > 59 ||
    hour < 0 ||
    hour > 23
  ) {
    return fallback;
  }
  return `${pad2(hour)}:${pad2(minute)}`;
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

export function isRecordCoveredByTimeline(
  record: Pick<RawActivityRecord, 'date' | 'project' | 'time'>,
  timelineItems: Array<Pick<TimelineItem, 'date' | 'project' | 'startTime' | 'endTime'>>,
): boolean {
  const hhmm = String(record.time || '').slice(0, 5);
  if (!hhmm) return false;
  return timelineItems.some(
    (item) =>
      item.date === record.date &&
      item.project === record.project &&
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
