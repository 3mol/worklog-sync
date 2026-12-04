import { html } from 'htm/preact';
import { getWeekday } from '../utils/format.js';

export function RawStreamView({ items }) {
  if (!items || items.length === 0) {
    return html`
      <div class="empty">暂无原始会话记录，请先点击「🔍 扫描 ▾」采集本地记录。</div>
    `;
  }

  const groups = new Map();
  for (const item of items) {
    if (!groups.has(item.date)) groups.set(item.date, []);
    groups.get(item.date).push(item);
  }

  return html`
    <div class="scroll-pane">
      ${Array.from(groups.entries()).map(
        ([date, dayItems]) => html`
          <section class="day-group-multi" key=${date}>
            <div class="day-header-row">
              <div class="day-header">
                <span class="day-date">${date} · ${getWeekday(date)}</span>
                <span class="day-meta">共 ${dayItems.length} 条原始会话</span>
              </div>
            </div>
            <div class="raw-list">
              ${dayItems.map((item) => {
                const extra = (item.touchedProjects || []).filter(
                  (p) => p && p !== item.project,
                );
                return html`
                  <div class="raw-item" key=${item.id}>
                    <div class="raw-meta">
                      <span class="raw-time">${item.time}</span>
                      <span class="pill">${item.project}</span>
                      <span class="pill cat">${item.source}</span>
                      ${extra.length > 0 &&
                      html`<span class="pill cross">🔀 跨项目: ${extra.join(', ')}</span>`}
                      <span>session: ${String(item.sessionId || '').slice(0, 8)}</span>
                    </div>
                    <p class="raw-prompt">${item.userPrompt}</p>
                  </div>
                `;
              })}
            </div>
          </section>
        `,
      )}
    </div>
  `;
}
