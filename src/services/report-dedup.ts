export interface ReportDedupFields {
  date: string;
  timeRange: string;
  project: string;
  title: string;
}

export interface ReportableItemLike {
  id: number;
  date: string;
  startTime: string;
  endTime: string;
  project: string;
  title: string;
}

export function extractBitableFieldText(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val).trim();
  if (Array.isArray(val)) {
    return val
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) {
          const t = (part as { text?: unknown }).text;
          return typeof t === 'string' ? t : '';
        }
        return '';
      })
      .join('')
      .trim();
  }
  if (typeof val === 'object' && 'text' in val) {
    const t = (val as { text?: unknown }).text;
    return typeof t === 'string' ? t.trim() : '';
  }
  return '';
}

export function buildBitableDedupKey(fields: ReportDedupFields): string {
  return [
    fields.date.trim(),
    fields.timeRange.trim(),
    fields.project.trim(),
    fields.title.trim(),
  ].join('\0');
}

export function buildTimelineItemDedupKey(
  item: Pick<ReportableItemLike, 'date' | 'startTime' | 'endTime' | 'project' | 'title'>,
): string {
  return buildBitableDedupKey({
    date: item.date,
    timeRange: `${item.startTime}-${item.endTime}`,
    project: item.project,
    title: item.title,
  });
}

export function partitionDuplicateReportItems<T extends ReportableItemLike>(
  items: readonly T[],
  existingRecordByKey: ReadonlyMap<string, string | null>,
): {
  toCreate: T[];
  alreadyInBitable: Array<{ id: number; feishuRecordId: string | null }>;
} {
  const toCreate: T[] = [];
  const alreadyInBitable: Array<{ id: number; feishuRecordId: string | null }> = [];
  const seenInBatch = new Set<string>();

  for (const item of items) {
    const key = buildTimelineItemDedupKey(item);
    if (existingRecordByKey.has(key)) {
      alreadyInBitable.push({
        id: item.id,
        feishuRecordId: existingRecordByKey.get(key) ?? null,
      });
      continue;
    }
    if (seenInBatch.has(key)) {
      alreadyInBitable.push({
        id: item.id,
        feishuRecordId: null,
      });
      continue;
    }
    seenInBatch.add(key);
    toCreate.push(item);
  }

  return { toCreate, alreadyInBitable };
}
