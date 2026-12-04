import { html } from 'htm/preact';
import { getWeekday } from '../utils/format.js';
import { ItemEditorCard } from './ItemEditorCard.js';

export function TimelineView({ items, onPatch, onToggleSelect, onDelete }) {
  if (!items || items.length === 0) {
    return html`
      <div class="empty">
        暂无时间轴节点，请点击「🔍 扫描 ▾」采集记录后，再点击「🧠 分析 ▾」生成时间轴。
      </div>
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
                <span class="day-meta">共 ${dayItems.length} 个工作节点</span>
              </div>
            </div>
            <div class="tl-list">
              ${dayItems.map(
                (item) => html`
                  <div
                    key=${item.id}
                    class="tl-row ${item.status} ${item.selected ? 'selected' : ''}"
                  >
                    <div class="tl-time">
                      <strong>${item.startTime}</strong>
                      <span>至 ${item.endTime}</span>
                    </div>
                    <div class="tl-rail"><div class="tl-dot"></div></div>
                    <${ItemEditorCard}
                      item=${item}
                      onPatch=${onPatch}
                      onToggleSelect=${onToggleSelect}
                      onDelete=${onDelete}
                    />
                  </div>
                `,
              )}
            </div>
          </section>
        `,
      )}
    </div>
  `;
}
