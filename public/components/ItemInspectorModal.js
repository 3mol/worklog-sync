import { html } from 'htm/preact';
import { ItemEditorCard } from './ItemEditorCard.js';

export function ItemInspectorModal({ item, isExcluded, onClose, onPatch, onToggleSelect, onDelete }) {
  if (!item) return null;

  return html`
    <div
      class="modal-backdrop"
      onClick=${(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div class="modal-card" style="max-width:680px;">
        <div class="modal-head">
          <h2>
            ✏️ 编辑时间轴节点 · ${item.date} ${item.startTime}-${item.endTime}
            ${isExcluded ? '（🚫 已排除上报）' : ''}
          </h2>
          <button class="btn" onClick=${onClose}>关闭 (Esc)</button>
        </div>
        <div class="modal-body">
          <${ItemEditorCard}
            item=${item}
            onPatch=${onPatch}
            onToggleSelect=${onToggleSelect}
            onDelete=${onDelete}
          />
        </div>
      </div>
    </div>
  `;
}
