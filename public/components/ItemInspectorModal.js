import { html } from 'htm/preact';
import { ItemEditorCard } from './ItemEditorCard.js';
import { IconClose } from '../utils/icons.js';

export function ItemInspectorModal({
  item,
  isExcluded,
  onClose,
  onPatch,
  onToggleSelect,
  onDelete,
}) {
  if (!item) return null;

  const isReported = item.status === 'reported';
  let statusPill;
  if (isReported) {
    statusPill = html`<span class="pill status-reported">已上报</span>`;
  } else if (isExcluded) {
    statusPill = html`<span class="pill status-excluded">已排除</span>`;
  } else {
    statusPill = html`<span class="pill status-draft">待上报</span>`;
  }

  return html`
    <div
      class="modal-backdrop"
      onClick=${(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div class="modal-card">
        <div class="modal-head">
          <div class="modal-head-title">
            <h2>编辑节点</h2>
            <span class="pill mono">${item.date} ${item.startTime}-${item.endTime}</span>
            ${statusPill}
          </div>
          <button
            class="btn ghost sm"
            aria-label="关闭"
            title="Esc"
            onClick=${onClose}
          >
            <${IconClose} />
          </button>
        </div>
        <div class="modal-body">
          <${ItemEditorCard}
            item=${item}
            isExcluded=${isExcluded}
            onPatch=${onPatch}
            onToggleSelect=${onToggleSelect}
            onDelete=${onDelete}
            onClose=${onClose}
          />
        </div>
      </div>
    </div>
  `;
}
