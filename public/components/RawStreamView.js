import { html } from 'htm/preact';
import { useState } from 'preact/hooks';
import { getWeekday } from '../utils/format.js';
import { IconSearch } from '../utils/icons.js';
import { SyncSplitButton } from './SyncSplitButton.js';

const SOURCE_FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'claude-code', label: 'Claude Code' },
  { key: 'orca', label: 'Orca' },
  { key: 'pi', label: 'Pi' },
  { key: 'git', label: 'Git' },
];

export function RawStreamView({
  items,
  selectedDate,
  keyword,
  onKeywordChange,
  syncBusy = false,
  quickSyncLabel = '同步今日',
  onQuickSync,
  onOpenSyncModal,
  onSync7d,
}) {
  const [sourceFilter, setSourceFilter] = useState('all');

  const visibleItems = (items || []).filter((item) => {
    if (sourceFilter === 'all') return true;
    return item.source === sourceFilter || item.source.startsWith(`${sourceFilter}/`);
  });

  const heading = selectedDate
    ? `${selectedDate} · ${getWeekday(selectedDate)}`
    : '全部日期';

  const groups = new Map();
  for (const item of visibleItems) {
    if (!groups.has(item.date)) groups.set(item.date, []);
    groups.get(item.date).push(item);
  }

  let body;
  if (visibleItems.length === 0) {
    if ((keyword && keyword.trim()) || sourceFilter !== 'all') {
      body = html`
        <div class="empty-state">
          <p>没有符合当前筛选条件的原始记录</p>
          <button
            class="btn"
            onClick=${() => {
              onKeywordChange('');
              setSourceFilter('all');
            }}
          >
            清除筛选
          </button>
        </div>
      `;
    } else {
      body = html`
        <div class="empty-state">
          <p>当前日期暂无原始记录</p>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; justify-content:center;">
            <${SyncSplitButton}
              label=${quickSyncLabel}
              busy=${syncBusy}
              onQuickSync=${onQuickSync}
              onOpenModal=${onOpenSyncModal}
            />
            <button class="btn" disabled=${syncBusy} onClick=${onSync7d}>同步近 7 天</button>
          </div>
        </div>
      `;
    }
  } else {
    body = html`
      <div class="scroll-pane">
        ${Array.from(groups.entries()).map(
          ([date, dayItems]) => html`
            <section class="day-group-multi" key=${date}>
              ${!selectedDate &&
              html`
                <div class="multi-day-head">
                  <span class="view-title">${date} · ${getWeekday(date)}</span>
                  <span class="view-meta">${dayItems.length} 条</span>
                </div>
              `}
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
                        <span class="pill">${item.source}</span>
                        ${extra.length > 0 &&
                        html`<span class="pill cross">涉及: ${extra.join(', ')}</span>`}
                        <span>#${String(item.sessionId || '').slice(0, 8)}</span>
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

  return html`
    <div class="main-page">
      <div class="view-bar">
        <div class="view-bar-left">
          <span class="view-title">${heading}</span>
          <span class="view-meta">${visibleItems.length} 条记录</span>
          <div class="search-box">
            <span class="search-box-icon"><${IconSearch} /></span>
            <input
              type="text"
              placeholder="搜索项目或会话内容..."
              value=${keyword}
              onInput=${(e) => onKeywordChange(e.target.value)}
            />
          </div>
        </div>
        <div class="view-bar-right">
          <div class="seg-control" role="group" aria-label="来源过滤">
            ${SOURCE_FILTERS.map(
              (sf) => html`
                <button
                  key=${sf.key}
                  class="seg-btn ${sourceFilter === sf.key ? 'active' : ''}"
                  onClick=${() => setSourceFilter(sf.key)}
                >
                  ${sf.label}
                </button>
              `,
            )}
          </div>
        </div>
      </div>

      ${body}
    </div>
  `;
}
