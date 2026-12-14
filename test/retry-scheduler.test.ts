import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_RETRY_DELAY_MS,
  DelayedRetryManager,
  formatRetryTimeLabel,
} from '../src/services/retry-scheduler.js';

describe('DelayedRetryManager', () => {
  it('uses 5 hours as default retry delay', () => {
    assert.equal(DEFAULT_RETRY_DELAY_MS, 5 * 60 * 60 * 1000);
  });

  it('formats same-day retry time as HH:mm and next-day as YYYY-MM-DD HH:mm', () => {
    const base = new Date(2026, 11, 14, 18, 30, 0).getTime();
    assert.equal(formatRetryTimeLabel(base + 5 * 60 * 60 * 1000, base), '23:30');
    assert.equal(
      formatRetryTimeLabel(base + 7 * 60 * 60 * 1000, base),
      '2026-12-15 01:30',
    );
  });

  it('executes scheduled retry once and prevents infinite retry loops', async () => {
    const mgr = new DelayedRetryManager(1);
    let ranCount = 0;

    const first = mgr.schedule('2026-12-14', 25, () => {
      ranCount += 1;
    });
    assert.equal(first.scheduled, true);
    assert.equal(first.attempt, 1);
    assert.equal(mgr.getPending().length, 1);

    // Second schedule for same date before success must be rejected (maxRetries=1)
    const second = mgr.schedule('2026-12-14', 25, () => {
      ranCount += 1;
    });
    assert.equal(second.scheduled, false);
    assert.equal(second.retryAt, null);

    await new Promise((r) => setTimeout(r, 60));
    assert.equal(ranCount, 1);
    assert.equal(mgr.getPending().length, 0);

    // After clearSuccess, the date can be scheduled again if needed
    mgr.clearSuccess('2026-12-14');
    const afterSuccess = mgr.schedule('2026-12-14', 25, () => {
      ranCount += 1;
    });
    assert.equal(afterSuccess.scheduled, true);
    mgr.cancelAll();
    assert.equal(mgr.getPending().length, 0);
  });

  it('cancels pending retry when clearSuccess is called before timer fires', async () => {
    const mgr = new DelayedRetryManager(1);
    let ran = false;
    mgr.schedule('2026-12-14', 40, () => {
      ran = true;
    });
    assert.equal(mgr.getPending().length, 1);
    mgr.clearSuccess('2026-12-14');
    assert.equal(mgr.getPending().length, 0);

    await new Promise((r) => setTimeout(r, 70));
    assert.equal(ran, false);
  });
});
