import { html } from 'htm/preact';
import { useEffect, useState } from 'preact/hooks';
import { DonutChart, formatMinutesShort, getSliceColor } from './DonutChart.js';
import { IconPieChart } from '../utils/icons.js';

const WEEKDAY_SHORT = ['一', '二', '三', '四', '五', '六', '日'];

export function TimeAllocationPanel({
  dateMode,
  selectedDate,
  excludeProjects,
  refreshToken,
  onSelectDay,
  onFilterKeyword,
}) {
  const [groupBy, setGroupBy] = useState('project'); // 'project' | 'category' | 'source'
  const [includeExcluded, setIncludeExcluded] = useState(false);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [hoveredKey, setHoveredKey] = useState(null);

  const effectiveMode = dateMode === 'week' ? 'week' : 'day';

  useEffect(() => {
    // Wait until UnifiedDateBar resolves the default date with data — never fetch bogus today
    if (!selectedDate) return undefined;

    let cancelled = false;
    async function load() {
      setLoading(true);
      try {
        const params = new URLSearchParams({
          mode: effectiveMode,
          date: selectedDate,
          groupBy,
          includeExcluded: includeExcluded ? 'true' : 'false',
        });
        const res = await fetch(`/api/analytics/time-allocation?${params.toString()}`);
        if (!res.ok) return;
        const json = await res.json();
        if (!cancelled) {
          setData(json);
        }
      } catch {
        // Ignore transient network errors
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [effectiveMode, selectedDate, groupBy, includeExcluded, excludeProjects?.join(','), refreshToken]);

  const slices = data?.slices || [];
  // In week mode, hide weekend days (Sat/Sun) that have no recorded data
  const dailyBreakdown = (data?.dailyBreakdown || []).filter(
    (day) => day.weekday <= 5 || day.activeMinutes > 0 || day.itemCount > 0,
  );
  const maxDayMins = Math.max(
    60,
    ...dailyBreakdown.map((d) => Math.max(d.activeMinutes || 0, d.allocatedMinutes || 0)),
  );

  const rangeLabel = data
    ? effectiveMode === 'week'
      ? `${data.weekKey}（${data.startDate.slice(5)} ~ ${data.endDate.slice(5)}）`
      : data.date
    : selectedDate || '加载中...';

  return html`
    <section class="alloc-panel" aria-label="时间分配大饼图">
      <div class="alloc-head">
        <div class="alloc-head-left">
          <span class="alloc-title">
            <${IconPieChart} />
            时间分配
          </span>
          <span class="alloc-range-badge">
            ${effectiveMode === 'week' ? '本周' : '本日'} · ${rangeLabel}
          </span>
        </div>

        <div class="alloc-head-right">
          <div class="seg-control" role="group" aria-label="分组维度">
            <button
              class="seg-btn ${groupBy === 'project' ? 'active' : ''}"
              onClick=${() => setGroupBy('project')}
            >
              项目
            </button>
            <button
              class="seg-btn ${groupBy === 'category' ? 'active' : ''}"
              onClick=${() => setGroupBy('category')}
            >
              分类
            </button>
            <button
              class="seg-btn ${groupBy === 'source' ? 'active' : ''}"
              onClick=${() => setGroupBy('source')}
            >
              来源
            </button>
          </div>
          <label class="alloc-check">
            <input
              type="checkbox"
              checked=${includeExcluded}
              onChange=${(e) => setIncludeExcluded(e.target.checked)}
            />
            <span>含排除项</span>
          </label>
        </div>
      </div>

      <div class="alloc-body ${loading && !data ? 'loading' : ''}">
        <div class="alloc-chart-col">
          <${DonutChart}
            slices=${slices}
            groupBy=${groupBy}
            activeMinutes=${data?.activeMinutes ?? 0}
            allocatedMinutes=${data?.allocatedMinutes ?? 0}
            hoveredKey=${hoveredKey}
            onHoverKey=${setHoveredKey}
            size=${188}
          />
        </div>

        <div class="alloc-list-col">
          ${!selectedDate || (loading && !data)
            ? html`<div class="alloc-empty">正在加载时间分配数据...</div>`
            : slices.length === 0
              ? html`<div class="alloc-empty">该${effectiveMode === 'week' ? '周' : '日'}暂无可统计的工作时间块</div>`
              : html`
                  <div class="alloc-slice-list">
                    ${slices.slice(0, 8).map((s) => {
                      const color = getSliceColor(s, groupBy);
                      const pct = Math.round(s.ratio * 100);
                      const isHover = hoveredKey === s.key;
                      return html`
                        <button
                          key=${s.key}
                          class="alloc-slice-row ${isHover ? 'active' : ''}"
                          onMouseEnter=${() => setHoveredKey(s.key)}
                          onMouseLeave=${() => setHoveredKey(null)}
                          onClick=${() => {
                            if (groupBy === 'project' && onFilterKeyword) {
                              onFilterKeyword(s.key);
                            }
                          }}
                          title=${groupBy === 'project' ? `点击按「${s.label}」筛选甘特图` : s.label}
                        >
                          <span class="alloc-dot" style="background:${color};"></span>
                          <span class="alloc-slice-name">${s.label}</span>
                          <span class="alloc-bar-track">
                            <span
                              class="alloc-bar-fill"
                              style="width:${Math.max(4, pct)}%; background:${color};"
                            ></span>
                          </span>
                          <span class="alloc-slice-time">${formatMinutesShort(s.minutes)}</span>
                          <span class="alloc-slice-pct">${pct}%</span>
                        </button>
                      `;
                    })}
                  </div>
                `}
        </div>

        ${effectiveMode === 'week' &&
        dailyBreakdown.length > 0 &&
        html`
          <div class="alloc-week-col" aria-label="本周每日工时分布">
            <div class="alloc-week-title">每日活跃工时（点击切换日期）</div>
            <div
              class="alloc-week-bars"
              style="grid-template-columns: repeat(${dailyBreakdown.length}, 1fr);"
            >
              ${dailyBreakdown.map((day) => {
                const hPct = day.activeMinutes > 0
                  ? Math.max(10, Math.round((day.activeMinutes / maxDayMins) * 100))
                  : 4;
                const isSelected = day.date === selectedDate;
                return html`
                  <button
                    key=${day.date}
                    class="alloc-day-bar-btn ${isSelected ? 'selected' : ''}"
                    title="${day.date} 周${WEEKDAY_SHORT[day.weekday - 1]}：${formatMinutesShort(day.activeMinutes)}（${day.itemCount} 条）"
                    onClick=${() => onSelectDay?.(day.date)}
                  >
                    <span class="alloc-day-val">
                      ${day.activeMinutes > 0 ? formatMinutesShort(day.activeMinutes) : ''}
                    </span>
                    <span class="alloc-day-track">
                      <span
                        class="alloc-day-fill ${day.activeMinutes > 0 ? '' : 'empty'}"
                        style="height:${hPct}%;"
                      ></span>
                    </span>
                    <span class="alloc-day-label">周${WEEKDAY_SHORT[day.weekday - 1]}</span>
                  </button>
                `;
              })}
            </div>
          </div>
        `}
      </div>
    </section>
  `;
}
