import { html } from 'htm/preact';
import { renderMarkdownToHtml } from '../utils/format.js';

export function ReportModal({ report, onClose, onCopy }) {
  if (!report) return null;

  return html`
    <div
      class="modal-backdrop"
      onClick=${(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div class="modal-card">
        <div class="modal-head">
          <h2>📅 工作日报 · ${report.date}（共 ${report.itemCount} 个节点）</h2>
          <button class="btn" onClick=${onClose}>关闭</button>
        </div>
        <div
          class="modal-body md-body"
          dangerouslySetInnerHTML=${{ __html: renderMarkdownToHtml(report.markdown) }}
        />
        <div class="modal-foot">
          <button class="btn" onClick=${() => onCopy(report.markdown)}>复制 Markdown</button>
          <button class="btn primary" onClick=${onClose}>完成</button>
        </div>
      </div>
    </div>
  `;
}
