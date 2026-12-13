/**
 * Runs async worker tasks over `items` with bounded concurrency, preserving
 * output ordering matching the input array.
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(items.length, Math.floor(concurrency) || 1));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= items.length) return;
      results[current] = await worker(items[current], current);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

export function normalizeAnalyzeConcurrency(value: unknown, fallback = 2): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(10, Math.max(1, Math.round(parsed)));
}

/**
 * Protects high-quality existing timeline versions during force re-analysis:
 * if LLM is configured and the re-analysis call failed/fell back to local rules,
 * do NOT overwrite the latest version with a degraded fallback version.
 */
export function shouldSkipFallbackVersionWrite(params: {
  createNewVersion?: boolean;
  llmConfigured: boolean;
  usedLlm: boolean;
}): boolean {
  return Boolean(params.createNewVersion && params.llmConfigured && !params.usedLlm);
}
