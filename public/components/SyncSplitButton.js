import { html } from 'htm/preact';
import { IconAnalyze, IconChevronDown } from '../utils/icons.js';

export function SyncSplitButton({
  label = '同步今日',
  busy = false,
  onQuickSync,
  onOpenModal,
}) {
  return html`
    <div class="split-btn">
      <button
        type="button"
        class="btn primary split-btn-main"
        disabled=${busy}
        onClick=${onQuickSync}
      >
        <${IconAnalyze} />
        ${busy ? '同步中...' : label}
      </button>
      <button
        type="button"
        class="btn primary split-btn-caret"
        disabled=${busy}
        title="自定义同步范围与模式"
        aria-label="自定义同步范围与模式"
        onClick=${onOpenModal}
      >
        <${IconChevronDown} />
      </button>
    </div>
  `;
}
