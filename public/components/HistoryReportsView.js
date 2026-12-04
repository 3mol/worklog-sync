import { html } from 'htm/preact';
import { getWeekday, renderMarkdownToHtml } from '../utils/format.js';

export function HistoryReportsView({ reports, onCopy, onRegenerate }) {
  if (!reports || reports.length === 0) {
    return html`
      <div class="empty">
        暂无历史日报记录，点击「🧠 分析 ▾ → 生成今日日报」即可生成并保存。
      </div>
    `;
  }

  return html`
    <div class="scroll-pane">
      <div class="report-list">
        ${reports.map((r) => {
          const timeStr = r.updatedAt
            ? new Date(r.updatedAt).toLocaleTimeString('zh-CN', { hour12: false })
            : '';
          return html`
            <div class="report-card" key=${r.date}>
              <div class="report-card-head">
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                  <span class="day-date">📅 ${r.date} · ${getWeekday(r.date)}</span>
                  <span class="pill">${r.itemCount} 个节点</span>
                  <span class="pill cat">${r.usedLlm ? 'LLM 汇总' : '规则汇总'}</span>
                  <span class="pill ${r.pushed ? 'status-reported' : 'status-draft'}">
                    ${r.pushed ? '✅ 已推送飞书' : '未推送'}
                  </span>
                  ${timeStr &&
                  html`<span style="font-size:12px; color:var(--dim);">更新于 ${timeStr}</span>`}
                </div>
                <div style="display:flex; gap:8px;">
                  <button class="btn" onClick=${() => onCopy(r.markdown)}>复制 Markdown</button>
                  <button class="btn primary" onClick=${() => onRegenerate(r.date)}>
                    重新生成并推送
                  </button>
                </div>
              </div>
              <div
                class="md-body"
                dangerouslySetInnerHTML=${{ __html: renderMarkdownToHtml(r.markdown) }}
              />
            </div>
          `;
        })}
      </div>
    </div>
  `;
}
