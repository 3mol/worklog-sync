import { html } from 'htm/preact';
import { useEffect, useRef, useState } from 'preact/hooks';

const LIMIT_SECONDS = 20 * 60; // 20 min
const BASELINE_SECONDS = 5 * 60; // 5 min

function formatClock(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function ReviewTimer({
  initialSeconds = 0,
  stepKey,
  onSyncSeconds,
}) {
  const [elapsed, setElapsed] = useState(initialSeconds);
  const [running, setRunning] = useState(false);
  const elapsedRef = useRef(elapsed);
  const lastSyncedRef = useRef(initialSeconds);

  useEffect(() => {
    setRunning(false);
    setElapsed(initialSeconds || 0);
    elapsedRef.current = initialSeconds || 0;
    lastSyncedRef.current = initialSeconds || 0;
  }, [stepKey, initialSeconds]);

  useEffect(() => {
    elapsedRef.current = elapsed;
  }, [elapsed]);

  useEffect(() => {
    if (!running) return undefined;
    const id = setInterval(() => {
      setElapsed((prev) => {
        const next = prev + 1;
        if (next - lastSyncedRef.current >= 15) {
          lastSyncedRef.current = next;
          onSyncSeconds?.(next);
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [running, onSyncSeconds]);

  function toggleRun() {
    if (running) {
      setRunning(false);
      if (elapsedRef.current !== lastSyncedRef.current) {
        lastSyncedRef.current = elapsedRef.current;
        onSyncSeconds?.(elapsedRef.current);
      }
    } else {
      setRunning(true);
    }
  }

  function resetTimer() {
    setRunning(false);
    setElapsed(0);
    elapsedRef.current = 0;
    lastSyncedRef.current = 0;
    onSyncSeconds?.(0);
  }

  const remaining = Math.max(0, LIMIT_SECONDS - elapsed);
  const progressPct = Math.min(100, Math.round((elapsed / LIMIT_SECONDS) * 100));
  const reachedBaseline = elapsed >= BASELINE_SECONDS;
  const reachedLimit = elapsed >= LIMIT_SECONDS;

  return html`
    <div class="review-timer ${reachedLimit ? 'over' : reachedBaseline ? 'baseline' : ''}">
      <div class="review-timer-top">
        <div class="review-timer-readout">
          <span class="review-timer-clock">
            ${reachedLimit ? '20:00 到点' : formatClock(remaining)}
          </span>
          <span class="review-timer-meta">
            已专注 ${formatClock(elapsed)}
            ${reachedLimit
              ? ' · 建议保存收尾，留给明天'
              : reachedBaseline
                ? ' · 已达 5 分钟启动底线'
                : ' · 5 分钟保底 / 20 分钟到点即停'}
          </span>
        </div>
        <div class="review-timer-actions">
          <button
            type="button"
            class="btn btn-xs ${running ? '' : 'primary'}"
            onClick=${toggleRun}
          >
            ${running ? '暂停' : elapsed > 0 ? '继续' : '开始 20 分钟'}
          </button>
          ${elapsed > 0 &&
          html`
            <button type="button" class="btn btn-xs" onClick=${resetTimer}>
              重置
            </button>
          `}
        </div>
      </div>

      <div class="review-timer-bar" aria-label="20 分钟专注进度条">
        <div class="review-timer-fill" style="width:${progressPct}%;"></div>
        <span class="review-timer-marker" style="left:25%;" title="5 分钟启动底线"></span>
      </div>
    </div>
  `;
}
