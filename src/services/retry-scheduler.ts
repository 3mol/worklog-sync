export const DEFAULT_RETRY_DELAY_MS = 5 * 60 * 60 * 1000; // 5 hours

export interface ScheduledRetryInfo {
  key: string;
  retryAt: number;
  attempt: number;
}

interface PendingEntry {
  timer: ReturnType<typeof setTimeout>;
  retryAt: number;
  attempt: number;
}

export function formatRetryTimeLabel(retryAtMs: number, nowMs = Date.now()): string {
  const retry = new Date(retryAtMs);
  const now = new Date(nowMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  const hhmm = `${pad(retry.getHours())}:${pad(retry.getMinutes())}`;
  const sameDay =
    retry.getFullYear() === now.getFullYear() &&
    retry.getMonth() === now.getMonth() &&
    retry.getDate() === now.getDate();
  if (sameDay) {
    return hhmm;
  }
  return `${retry.getFullYear()}-${pad(retry.getMonth() + 1)}-${pad(retry.getDate())} ${hhmm}`;
}

export class DelayedRetryManager {
  private readonly pending = new Map<string, PendingEntry>();
  private readonly attempts = new Map<string, number>();
  private readonly maxRetriesPerKey: number;

  constructor(maxRetriesPerKey = 1) {
    this.maxRetriesPerKey = Math.max(1, Math.floor(maxRetriesPerKey));
  }

  schedule(
    key: string,
    delayMs: number,
    task: () => Promise<void> | void,
    nowMs = Date.now(),
  ): { scheduled: boolean; retryAt: number | null; attempt: number } {
    const used = this.attempts.get(key) ?? 0;
    if (used >= this.maxRetriesPerKey) {
      return { scheduled: false, retryAt: null, attempt: used };
    }

    const existing = this.pending.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      this.pending.delete(key);
    }

    const safeDelay = Math.max(0, Math.round(delayMs));
    const nextAttempt = used + 1;
    const retryAt = nowMs + safeDelay;
    this.attempts.set(key, nextAttempt);

    const timer = setTimeout(() => {
      this.pending.delete(key);
      Promise.resolve()
        .then(() => task())
        .catch((err) => {
          console.error(`[retry] 延迟重试任务 (${key}) 执行异常:`, err);
        });
    }, safeDelay);
    timer.unref?.();

    this.pending.set(key, { timer, retryAt, attempt: nextAttempt });
    return { scheduled: true, retryAt, attempt: nextAttempt };
  }

  clearSuccess(key: string): void {
    const existing = this.pending.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      this.pending.delete(key);
    }
    this.attempts.delete(key);
  }

  cancel(key: string): boolean {
    const existing = this.pending.get(key);
    if (!existing) return false;
    clearTimeout(existing.timer);
    this.pending.delete(key);
    return true;
  }

  cancelAll(): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
    }
    this.pending.clear();
  }

  getPending(): ScheduledRetryInfo[] {
    return [...this.pending.entries()]
      .map(([key, entry]) => ({
        key,
        retryAt: entry.retryAt,
        attempt: entry.attempt,
      }))
      .sort((a, b) => a.retryAt - b.retryAt);
  }
}
