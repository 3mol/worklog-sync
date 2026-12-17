import { html } from 'htm/preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  CATEGORY_LEGEND,
  getCategoryStyle,
  getProjectDotColor,
  getWeekday,
  timeToMinutes,
} from '../utils/format.js';
import { IconCheck, IconPalette, IconSearch } from '../utils/icons.js';
import { isProjectAllowedForReport } from '../utils/report-whitelist.js';
import { SyncSplitButton } from './SyncSplitButton.js';

function DayGanttCard({
  date,
  items,
  twoLine,
  selectedId,
  onSelectId,
  excludeSet,
  excludeProjects,
  reportWhitelist,
  onContextMenuProject,
  singleDayMode,
}) {
  const scrollRef = useRef(null);
  const dragState = useRef({ down: false, startX: 0, scrollLeft: 0 });
  const [dragging, setDragging] = useState(false);

  const sortedItems = [...items].sort(
    (a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime),
  );
  const minRaw = Math.min(...sortedItems.map((i) => timeToMinutes(i.startTime)));
  const maxRaw = Math.max(
    ...sortedItems.map((i) =>
      Math.max(timeToMinutes(i.endTime), timeToMinutes(i.startTime) + 15),
    ),
  );
  const minHour = Math.max(0, Math.min(9, Math.floor(minRaw / 60)));
  const maxHour = Math.min(24, Math.max(19, Math.ceil(maxRaw / 60)));
  const startMin = minHour * 60;
  const totalMin = Math.max(60, (maxHour - minHour) * 60);

  const lanes = new Map();
  for (const it of sortedItems) {
    if (!lanes.has(it.project)) lanes.set(it.project, []);
    lanes.get(it.project).push(it);
  }

  const ticks = [];
  for (let h = minHour; h <= maxHour; h += 1) {
    const pct = ((h * 60 - startMin) / totalMin) * 100;
    ticks.push({ label: `${String(h).padStart(2, '0')}:00`, pct });
  }

  const pxPerHour = 170;
  const trackWidthPx = Math.max(1200, (maxHour - minHour) * pxPerHour);
  const gridWidthPx = 184 + trackWidthPx;
  const rowStep = twoLine ? 68 : 46;
  const minTrackHeight = twoLine ? 72 : 50;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const onMouseDown = (e) => {
      if (e.target.closest('.gantt-bar')) return;
      dragState.current = {
        down: true,
        startX: e.pageX - el.offsetLeft,
        scrollLeft: el.scrollLeft,
      };
      setDragging(true);
    };
    const onMouseUpOrLeave = () => {
      if (dragState.current.down) {
        dragState.current.down = false;
        setDragging(false);
      }
    };
    const onMouseMove = (e) => {
      if (!dragState.current.down) return;
      e.preventDefault();
      const x = e.pageX - el.offsetLeft;
      el.scrollLeft = dragState.current.scrollLeft - (x - dragState.current.startX);
    };

    el.addEventListener('mousedown', onMouseDown);
    el.addEventListener('mouseleave', onMouseUpOrLeave);
    el.addEventListener('mouseup', onMouseUpOrLeave);
    el.addEventListener('mousemove', onMouseMove);
    return () => {
      el.removeEventListener('mousedown', onMouseDown);
      el.removeEventListener('mouseleave', onMouseUpOrLeave);
      el.removeEventListener('mouseup', onMouseUpOrLeave);
      el.removeEventListener('mousemove', onMouseMove);
    };
  }, []);

  return html`
    <section class=${singleDayMode ? 'day-group' : 'day-group-multi'}>
      ${!singleDayMode &&
      html`
        <div class="multi-day-head">
          <span class="view-title">${date} · ${getWeekday(date)}</span>
          <span class="view-meta">${lanes.size} 项目 · ${items.length} 条</span>
        </div>
      `}
      <div class="gantt-card ${twoLine ? 'two-line' : ''}">
        <div class="gantt-scroll ${dragging ? 'dragging' : ''}" ref=${scrollRef}>
          <div class="gantt-grid" style="width:${gridWidthPx}px;">
            <div class="gantt-axis">
              <div class="gantt-axis-label">项目</div>
              <div class="gantt-ticks">
                ${ticks.map(
                  (t) =>
                    html`<span class="gantt-tick" style="left:${t.pct}%;">${t.label}</span>`,
                )}
              </div>
            </div>
            ${Array.from(lanes.entries()).map(([proj, laneItems]) => {
              const isExcluded = excludeSet.has(proj);
              const isReportable = isProjectAllowedForReport(
                proj,
                reportWhitelist,
                excludeProjects,
              );
              const hasPending =
                isReportable && laneItems.some((it) => it.status === 'draft');
              const rowEnds = [];
              const placed = laneItems.map((it) => {
                const s = timeToMinutes(it.startTime);
                const e = Math.max(timeToMinutes(it.endTime), s + 15);
                const leftPx = Math.max(0, ((s - startMin) / totalMin) * trackWidthPx);
                const widthPx = Math.max(
                  136,
                  Math.min(trackWidthPx - leftPx, ((e - s) / totalMin) * trackWidthPx),
                );
                let rowIdx = rowEnds.findIndex((endPx) => leftPx >= endPx + 6);
                if (rowIdx === -1) {
                  rowIdx = rowEnds.length;
                  rowEnds.push(leftPx + widthPx);
                } else {
                  rowEnds[rowIdx] = leftPx + widthPx;
                }
                return { it, leftPx, widthPx, rowIdx };
              });
              const trackHeight = Math.max(minTrackHeight, rowEnds.length * rowStep + 6);

              return html`
                <div class="gantt-lane" key=${proj}>
                  <div
                    class="gantt-lane-name ${isExcluded ? 'excluded' : ''}"
                    title=${proj}
                    onContextMenu=${(e) => {
                      e.preventDefault();
                      onContextMenuProject(proj, e.clientX, e.clientY);
                    }}
                  >
                    <span
                      class="gantt-lane-dot"
                      style="background:${isExcluded ? 'var(--text-dim)' : getProjectDotColor(proj)};"
                    ></span>
                    <span style="overflow:hidden; text-overflow:ellipsis;">${proj}</span>
                    ${isExcluded && html`<span class="lane-tag-muted">不上报</span>`}
                    ${hasPending &&
                    html`<span class="pending-bang" title="存在待上报节点">!</span>`}
                  </div>
                  <div class="gantt-track" style="height:${trackHeight}px;">
                    ${ticks.map(
                      (t) =>
                        html`<div class="gantt-gridline" style="left:${t.pct}%;"></div>`,
                    )}
                    ${placed.map(({ it, leftPx, widthPx, rowIdx }) => {
                      const extra = (it.touchedProjects || []).filter(
                        (p) => p && p !== it.project,
                      );
                      const typeMeta = getCategoryStyle(it.category);
                      const catStyle = isExcluded ? CATEGORY_LEGEND[7] : typeMeta;
                      const tip = `${it.startTime}-${it.endTime} | [${typeMeta.tag}] ${it.title}${
                        isExcluded ? ' | 不上报' : ''
                      }${extra.length ? ' | 涉及: ' + extra.join(', ') : ''}`;
                      const topPx = 5 + rowIdx * rowStep;
                      return html`
                        <div
                          key=${it.id}
                          class="gantt-bar ${it.status} ${isExcluded ? 'excluded' : ''} ${selectedId === it.id ? 'active-bar' : ''}"
                          style="left:${leftPx}px; width:${widthPx}px; top:${topPx}px; background:${catStyle.bg}; border-color:${catStyle.border}; border-left-color:${catStyle.accent};"
                          title=${tip}
                          onClick=${() => onSelectId(selectedId === it.id ? null : it.id)}
                        >
                          <div class="gantt-bar-head">
                            ${it.status === 'reported' &&
                            html`<span class="gantt-bar-check"><${IconCheck} /></span>`}
                            <span class="gantt-bar-text">${it.title}</span>
                          </div>
                          <div class="gantt-bar-foot">
                            <span
                              class="gantt-bar-tag"
                              style="color:${isExcluded ? catStyle.tagColor : typeMeta.tagColor};"
                            >
                              ${typeMeta.tag}
                            </span>
                          </div>
                        </div>
                      `;
                    })}
                  </div>
                </div>
              `;
            })}
          </div>
        </div>
      </div>
    </section>
  `;
}

export function GanttView({
  items,
  rawCount,
  selectedDate,
  dateMode,
  weekRangeLabel,
  twoLine,
  onToggleTwoLine,
  showLegend,
  onToggleLegend,
  keyword,
  onKeywordChange,
  selectedId,
  onSelectId,
  excludeProjects,
  reportWhitelist = [],
  onContextMenuProject,
  onAnalyzeDate,
  syncBusy = false,
  quickSyncLabel = '同步今日',
  onQuickSync,
  onOpenSyncModal,
  onSync7d,
  versions = [],
  activeVersion = null,
  latestVersion = null,
  onSelectVersion,
}) {
  const excludeSet = new Set(excludeProjects || []);
  const groups = new Map();
  for (const item of items || []) {
    if (!groups.has(item.date)) groups.set(item.date, []);
    groups.get(item.date).push(item);
  }
  const entries = Array.from(groups.entries());
  const singleDayMode = entries.length === 1;
  const projectCount = new Set((items || []).map((i) => i.project)).size;

  const heading =
    dateMode === 'all'
      ? '全部日期'
      : dateMode === 'week'
        ? `本周 ${weekRangeLabel || ''}`
        : selectedDate
          ? `${selectedDate} · ${getWeekday(selectedDate)}`
          : '全部日期';

  let body;
  if (!items || items.length === 0) {
    if (keyword && keyword.trim()) {
      body = html`
        <div class="empty-state">
          <p>没有匹配「${keyword.trim()}」的工作记录</p>
          <button class="btn" onClick=${() => onKeywordChange('')}>清除筛选</button>
        </div>
      `;
    } else if (selectedDate && rawCount > 0) {
      body = html`
        <div class="empty-state">
          <p>${selectedDate} 已有 ${rawCount} 条原始记录，尚未汇总成时间块</p>
          <button class="btn primary" onClick=${() => onAnalyzeDate(selectedDate)}>
            分析当天记录
          </button>
        </div>
      `;
    } else {
      body = html`
        <div class="empty-state">
          <p>当前日期暂无工作记录</p>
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
      <div class=${singleDayMode ? 'main-page' : 'scroll-pane'}>
        ${entries.map(
          ([date, dayItems]) => html`
            <${DayGanttCard}
              key=${date}
              date=${date}
              items=${dayItems}
              twoLine=${twoLine}
              selectedId=${selectedId}
              onSelectId=${onSelectId}
              excludeSet=${excludeSet}
              excludeProjects=${excludeProjects}
              reportWhitelist=${reportWhitelist}
              onContextMenuProject=${onContextMenuProject}
              singleDayMode=${singleDayMode}
            />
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
          <span class="view-meta">${projectCount} 项目 · ${items.length} 条</span>
          ${dateMode === 'day' &&
          versions.length > 1 &&
          html`
            <select
              class="version-select"
              title="切换时间线分析版本（默认展示最新版本）"
              value=${String(activeVersion ?? latestVersion ?? versions[0].version)}
              onChange=${(e) => {
                const v = Number(e.target.value);
                if (Number.isInteger(v) && v >= 1) {
                  onSelectVersion?.(v === latestVersion ? null : v);
                }
              }}
            >
              ${versions.map(
                (ver) => html`
                  <option key=${ver.version} value=${String(ver.version)}>
                    v${ver.version}${ver.version === latestVersion ? '（最新）' : ''} · ${ver.itemCount}条
                  </option>
                `,
              )}
            </select>
          `}
          <div class="search-box">
            <span class="search-box-icon"><${IconSearch} /></span>
            <input
              type="text"
              placeholder="搜索项目或内容..."
              value=${keyword}
              onInput=${(e) => onKeywordChange(e.target.value)}
            />
          </div>
        </div>
        <div class="view-bar-right">
          <div class="seg-control" role="group" aria-label="行高切换">
            <button
              class="seg-btn ${!twoLine ? 'active' : ''}"
              onClick=${() => twoLine && onToggleTwoLine()}
            >
              紧凑
            </button>
            <button
              class="seg-btn ${twoLine ? 'active' : ''}"
              onClick=${() => !twoLine && onToggleTwoLine()}
            >
              双行
            </button>
          </div>
          <button
            class="btn ${showLegend ? 'active-toggle' : ''}"
            onClick=${onToggleLegend}
          >
            <${IconPalette} />
            图例
          </button>
        </div>
      </div>

      ${showLegend &&
      html`
        <div class="legend-bar">
          ${CATEGORY_LEGEND.map(
            (c) => html`
              <span class="legend-item" key=${c.label}>
                <span
                  class="legend-swatch"
                  style="background:${c.bg}; border-color:${c.border}; border-left-color:${c.accent};"
                ></span>
                <span class="legend-code" style="color:${c.tagColor};">${c.tag}</span>
                <span>${c.label}</span>
              </span>
            `,
          )}
          <span class="legend-sep"></span>
          <span class="legend-item">
            <span class="pending-bang" style="margin-left:0;">!</span>
            <span>待上报</span>
          </span>
          <span class="legend-item">
            <span class="gantt-bar-check"><${IconCheck} /></span>
            <span>已上报</span>
          </span>
        </div>
      `}

      ${body}
    </div>
  `;
}
