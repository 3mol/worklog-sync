import { html } from 'htm/preact';
import { useEffect, useState } from 'preact/hooks';
import { DonutChart, formatMinutesShort, getSliceColor } from './DonutChart.js';
import { IconPieChart } from '../utils/icons.js';

const WEEKDAY_SHORT = ['一', '二', '三', '四', '五', '六', '日'];

function pickSlicesByGroup(scope, groupBy) {
  if (!scope) return [];
  if (groupBy === 'category') return scope.categorySlices || [];
  if (groupBy === 'source') return scope.sourceSlices || [];
  return scope.projectSlices || [];
}

function getShortWeekNum(weekKey) {
  const m = /-W(\d{2})$/.exec(String(weekKey || ''));
  return m ? `W${m[1]}` : String(weekKey || '');
}

export function PeriodicAllocationCard({ type, periodKey, stats, loading = false }) {
  const [groupBy, setGroupBy] = useState('project'); // 'project' | 'category' | 'source'
  const [hoveredKey, setHoveredKey] = useState(null);
  const [selectedSubKey, setSelectedSubKey] = useState(null);

  const isWeek = type === 'week';

  useEffect(() => {
    setSelectedSubKey(null);
    setHoveredKey(null);
  }, [type, periodKey]);

  const rawDaily = Array.isArray(stats?.dailyBreakdown) ? stats.dailyBreakdown : [];
  const rawWeekly = Array.isArray(stats?.weeklyBreakdown) ? stats.weeklyBreakdown : [];

  const breakdownList = isWeek
    ? rawDaily.filter((d) => d.weekday <= 5 || d.activeMinutes > 0 || d.itemCount > 0)
    : rawWeekly;

  const selectedEntry = selectedSubKey
    ? breakdownList.find((entry) => (isWeek ? entry.date : entry.weekKey) === selectedSubKey) || null
    : null;

  const activeScope = selectedEntry || stats;
  const activeSlices = pickSlicesByGroup(activeScope, groupBy);
  const activeMinutes = activeScope?.activeMinutes ?? 0;
  const allocatedMinutes = activeScope?.allocatedMinutes ?? 0;

  const activeBreakdownCount = isWeek
    ? rawDaily.filter((d) => d.itemCount > 0).length
    : rawWeekly.filter((w) => w.itemCount > 0).length;

  const maxBarMinutes = Math.max(
    60,
    ...breakdownList.map((e) => Math.max(e.activeMinutes || 0, e.allocatedMinutes || 0)),
  );

  const sourceBadgeText = isWeek
    ? activeBreakdownCount > 0
      ? `由 ${activeBreakdownCount} 个活跃日大饼图汇总`
      : '本周时间分配汇总'
    : activeBreakdownCount > 0
      ? `由 ${activeBreakdownCount} 个活跃周大饼图汇总`
      : '本月时间分配汇总';

  const drillLabel = selectedEntry
    ? isWeek
      ? `查看单日：${selectedEntry.date.slice(5)} 周${WEEKDAY_SHORT[(selectedEntry.weekday || 1) - 1]}`
      : `查看单周：${selectedEntry.weekKey} (${selectedEntry.startDate.slice(5)}~${selectedEntry.endDate.slice(5)})`
    : '';

  return html`
    <section class="period-alloc-panel" aria-label="${isWeek ? '本周' : '本月'}时间分配大饼图">
      <div class="alloc-head">
        <div class="alloc-head-left">
          <span class="alloc-title">
            <${IconPieChart} />
            ${isWeek ? '本周时间分配大饼图' : '本月时间分配大饼图'}
          </span>
          <span class="alloc-range-badge">${sourceBadgeText}</span>
          ${selectedEntry &&
          html`
            <span class="period-drill-badge">
              <span>${drillLabel}</span>
              <button
                type="button"
                class="btn btn-xs"
                onClick=${() => setSelectedSubKey(null)}
              >
                ${isWeek ? '返回整周汇总' : '返回整月汇总'}
              </button>
            </span>
          `}
        </div>

        <div class="alloc-head-right">
          <div class="seg-control" role="group" aria-label="大饼图分组维度">
            <button
              type="button"
              class="seg-btn ${groupBy === 'project' ? 'active' : ''}"
              onClick=${() => setGroupBy('project')}
            >
              项目
            </button>
            <button
              type="button"
              class="seg-btn ${groupBy === 'category' ? 'active' : ''}"
              onClick=${() => setGroupBy('category')}
            >
              分类
            </button>
            <button
              type="button"
              class="seg-btn ${groupBy === 'source' ? 'active' : ''}"
              onClick=${() => setGroupBy('source')}
            >
              来源
            </button>
          </div>
        </div>
      </div>

      ${!stats && loading
        ? html`<div class="alloc-empty">正在聚合${isWeek ? '每日' : '每周'}大饼图数据...</div>`
        : !stats || (stats.itemCount === 0 && activeSlices.length === 0)
          ? html`<div class="alloc-empty">该${isWeek ? '周' : '月'}暂无可统计的工作时间块</div>`
          : html`
              <div class="period-alloc-body ${loading ? 'loading' : ''}">
                <div class="alloc-chart-col">
                  <${DonutChart}
                    slices=${activeSlices}
                    groupBy=${groupBy}
                    activeMinutes=${activeMinutes}
                    allocatedMinutes=${allocatedMinutes}
                    hoveredKey=${hoveredKey}
                    onHoverKey=${setHoveredKey}
                    size=${168}
                  />
                </div>

                <div class="alloc-list-col">
                  ${activeSlices.length === 0
                    ? html`<div class="alloc-empty">当前筛选子周期暂无有效工时分布</div>`
                    : html`
                        <div class="alloc-slice-list">
                          ${activeSlices.slice(0, 8).map((s) => {
                            const color = getSliceColor(s, groupBy);
                            const pct = Math.round(s.ratio * 100);
                            const isHover = hoveredKey === s.key;
                            return html`
                              <button
                                key=${s.key}
                                type="button"
                                class="alloc-slice-row ${isHover ? 'active' : ''}"
                                onMouseEnter=${() => setHoveredKey(s.key)}
                                onMouseLeave=${() => setHoveredKey(null)}
                                title="${s.label}：${formatMinutesShort(s.minutes)}（${pct}%，${s.itemCount} 条）"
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

                ${breakdownList.length > 0 &&
                html`
                  <div
                    class="period-alloc-breakdown-col"
                    aria-label="${isWeek ? '每日大饼图构成' : '每周大饼图构成'}"
                  >
                    <div class="alloc-week-title">
                      ${isWeek ? '每日大饼图（点击切换单日）' : '每周大饼图（点击切换单周）'}
                    </div>
                    <div
                      class="period-alloc-bars"
                      style="grid-template-columns: repeat(${breakdownList.length}, minmax(0, 1fr));"
                    >
                      ${breakdownList.map((entry) => {
                        const key = isWeek ? entry.date : entry.weekKey;
                        const entrySlices = pickSlicesByGroup(entry, groupBy).filter((s) => s.minutes > 0);
                        const hPct =
                          entry.activeMinutes > 0
                            ? Math.max(12, Math.round((entry.activeMinutes / maxBarMinutes) * 100))
                            : 5;
                        const isSelected = selectedSubKey === key;
                        const primaryLabel = isWeek
                          ? `周${WEEKDAY_SHORT[(entry.weekday || 1) - 1]}`
                          : getShortWeekNum(entry.weekKey);
                        const subLabel = isWeek
                          ? entry.date.slice(5)
                          : entry.startDate.slice(5).replace('-', '/');
                        const tooltip = isWeek
                          ? `${entry.date} 周${WEEKDAY_SHORT[(entry.weekday || 1) - 1]}：${formatMinutesShort(entry.activeMinutes)}（${entry.itemCount} 条）`
                          : `${entry.weekKey} (${entry.startDate.slice(5)}~${entry.endDate.slice(5)})：${formatMinutesShort(entry.activeMinutes)}（${entry.activeDays} 天 · ${entry.itemCount} 条）`;

                        return html`
                          <button
                            key=${key}
                            type="button"
                            class="alloc-day-bar-btn ${isSelected ? 'selected' : ''}"
                            disabled=${entry.itemCount === 0}
                            title=${tooltip}
                            onClick=${() =>
                              setSelectedSubKey((prev) => (prev === key ? null : key))}
                          >
                            <span class="alloc-day-val">
                              ${entry.activeMinutes > 0 ? formatMinutesShort(entry.activeMinutes) : ''}
                            </span>
                            <span class="alloc-day-track">
                              ${entry.activeMinutes > 0 && entrySlices.length > 0
                                ? html`
                                    <span
                                      class="alloc-day-fill stacked"
                                      style="height:${hPct}%;"
                                    >
                                      ${entrySlices.slice(0, 6).map(
                                        (s) => html`
                                          <span
                                            key=${s.key}
                                            class="alloc-stack-seg"
                                            style="flex:${Math.max(1, s.minutes)}; background:${getSliceColor(s, groupBy)};"
                                          ></span>
                                        `,
                                      )}
                                    </span>
                                  `
                                : html`
                                    <span
                                      class="alloc-day-fill ${entry.activeMinutes > 0 ? '' : 'empty'}"
                                      style="height:${hPct}%;"
                                    ></span>
                                  `}
                            </span>
                            <span class="alloc-day-label">${primaryLabel}</span>
                            <span class="alloc-day-sub">${subLabel}</span>
                          </button>
                        `;
                      })}
                    </div>
                  </div>
                `}
              </div>
            `}
    </section>
  `;
}
