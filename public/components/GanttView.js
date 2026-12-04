import { html } from 'htm/preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  CATEGORY_LEGEND,
  getCategoryColor,
  getProjectDotColor,
  getWeekday,
  timeToMinutes,
} from '../utils/format.js';

function DayGanttCard({
  date,
  items,
  twoLine,
  onToggleTwoLine,
  selectedId,
  onSelectId,
  excludeSet,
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
  const gridWidthPx = 190 + trackWidthPx;
  const rowStep = twoLine ? 62 : 34;
  const minTrackHeight = twoLine ? 64 : 38;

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
      <div class="day-header-row">
        <div class="day-header">
          <span class="day-date">${date} · ${getWeekday(date)}</span>
          <span class="day-meta">
            ${lanes.size} 个项目 · ${items.length} 个节点（可拖动时间轴，右键项目名可过滤上报）
          </span>
        </div>
        <button class="btn" onClick=${onToggleTwoLine}>
          ${twoLine ? '↕️ 行高：2行（切回1行）' : '↕️ 行高：1行（切换2行）'}
        </button>
      </div>
      <div class="gantt-card ${twoLine ? 'two-line' : ''}">
        <div class="gantt-scroll ${dragging ? 'dragging' : ''}" ref=${scrollRef}>
          <div class="gantt-grid" style="width:${gridWidthPx}px;">
            <div class="gantt-axis">
              <div class="gantt-axis-label">项目泳道 (右键过滤)</div>
              <div class="gantt-ticks">
                ${ticks.map(
                  (t) =>
                    html`<span class="gantt-tick" style="left:${t.pct}%;">${t.label}</span>`,
                )}
              </div>
            </div>
            ${Array.from(lanes.entries()).map(([proj, laneItems]) => {
              const isExcluded = excludeSet.has(proj);
              const hasPending = !isExcluded && laneItems.some((it) => it.status === 'draft');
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
                    title="${proj}${isExcluded ? '（已排除上报，右键可恢复）' : '（右键可排除上报）'}"
                    onContextMenu=${(e) => {
                      e.preventDefault();
                      onContextMenuProject(proj, e.clientX, e.clientY);
                    }}
                  >
                    <span
                      class="gantt-lane-dot"
                      style="background:${isExcluded ? '#64748b' : getProjectDotColor(proj)};"
                    ></span>
                    <span style="overflow:hidden; text-overflow:ellipsis;">
                      ${isExcluded ? '🚫 ' : ''}${proj}
                    </span>
                    ${hasPending &&
                    html`<span class="pending-bang" title="该项目存在未上报节点">!</span>`}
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
                      const tip = `${it.startTime}-${it.endTime} | ${it.title}${
                        isExcluded ? ' | [不上报]' : ''
                      }${extra.length ? ' | 跨项目: ' + extra.join(', ') : ''}`;
                      const topPx = 5 + rowIdx * rowStep;
                      return html`
                        <div
                          key=${it.id}
                          class="gantt-bar ${it.status} ${isExcluded ? 'excluded' : ''} ${selectedId === it.id ? 'active-bar' : ''}"
                          style="left:${leftPx}px; width:${widthPx}px; top:${topPx}px; background:${getCategoryColor(
                            it.category,
                          )};"
                          title=${tip}
                          onClick=${() => onSelectId(selectedId === it.id ? null : it.id)}
                        >
                          <span class="gantt-bar-text">
                            ${it.status === 'reported' ? '✅ ' : ''}${it.title}
                          </span>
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
  twoLine,
  onToggleTwoLine,
  showLegend,
  selectedId,
  onSelectId,
  excludeProjects,
  onContextMenuProject,
}) {
  const excludeSet = new Set(excludeProjects || []);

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
  const entries = Array.from(groups.entries());
  const singleDayMode = entries.length === 1;

  return html`
    <div class=${singleDayMode ? 'main-page' : 'scroll-pane'}>
      ${showLegend &&
      html`
        <div class="legend-bar">
          ${CATEGORY_LEGEND.map(
            (c) => html`
              <span class="legend-item" key=${c.label}>
                <span class="legend-swatch" style="background:${c.color};"></span>
                <span>${c.label}</span>
              </span>
            `,
          )}
          <span class="legend-item">
            <span class="pending-bang" style="margin-right:0;">!</span>
            <span>待上报</span>
          </span>
          <span class="legend-item">
            <span>✅ 已上报</span>
          </span>
        </div>
      `}
      ${entries.map(
        ([date, dayItems]) => html`
          <${DayGanttCard}
            key=${date}
            date=${date}
            items=${dayItems}
            twoLine=${twoLine}
            onToggleTwoLine=${onToggleTwoLine}
            selectedId=${selectedId}
            onSelectId=${onSelectId}
            excludeSet=${excludeSet}
            onContextMenuProject=${onContextMenuProject}
            singleDayMode=${singleDayMode}
          />
        `,
      )}
    </div>
  `;
}
