import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  normalizeAnalyzeConcurrency,
  runWithConcurrency,
  shouldSkipFallbackVersionWrite,
} from '../src/services/concurrency.js';

describe('concurrency helpers', () => {
  it('normalizes analyzeConcurrency within [1, 10] with default 2', () => {
    assert.equal(normalizeAnalyzeConcurrency(undefined), 2);
    assert.equal(normalizeAnalyzeConcurrency('invalid'), 2);
    assert.equal(normalizeAnalyzeConcurrency(0), 1);
    assert.equal(normalizeAnalyzeConcurrency(-3), 1);
    assert.equal(normalizeAnalyzeConcurrency(2), 2);
    assert.equal(normalizeAnalyzeConcurrency(4.4), 4);
    assert.equal(normalizeAnalyzeConcurrency(25), 10);
  });

  it('bounds active concurrency and preserves input order', async () => {
    let active = 0;
    let peak = 0;
    const delays = [40, 10, 30, 5, 20];

    const out = await runWithConcurrency(delays, 2, async (ms, idx) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, ms));
      active -= 1;
      return `task-${idx}-${ms}`;
    });

    assert.equal(peak, 2);
    assert.deepEqual(out, [
      'task-0-40',
      'task-1-10',
      'task-2-30',
      'task-3-5',
      'task-4-20',
    ]);
    assert.deepEqual(
      await runWithConcurrency([], 2, async () => 1),
      [],
    );
  });

  it('protects existing versions when force re-analysis falls back under configured LLM', () => {
    assert.equal(
      shouldSkipFallbackVersionWrite({
        createNewVersion: true,
        llmConfigured: true,
        usedLlm: false,
      }),
      true,
    );
    assert.equal(
      shouldSkipFallbackVersionWrite({
        createNewVersion: true,
        llmConfigured: true,
        usedLlm: true,
      }),
      false,
    );
    assert.equal(
      shouldSkipFallbackVersionWrite({
        createNewVersion: true,
        llmConfigured: false,
        usedLlm: false,
      }),
      false,
    );
    assert.equal(
      shouldSkipFallbackVersionWrite({
        createNewVersion: false,
        llmConfigured: true,
        usedLlm: false,
      }),
      false,
    );
  });
});
