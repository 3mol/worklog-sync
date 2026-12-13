import { html } from 'htm/preact';
import { useState } from 'preact/hooks';
import { getCategoryStyle, getProjectDotColor } from '../utils/format.js';

const SOURCE_COLORS = {
  'claude-code': '#3b82f6',
  git: '#10b981',
  orca: '#06b6d4',
  pi: '#a78bfa',
};

export function getSliceColor(slice, groupBy) {
  if (groupBy === 'category') {
    return getCategoryStyle(slice.key).accent;
  }
  if (groupBy === 'source') {
    return SOURCE_COLORS[slice.key] || getProjectDotColor(slice.key);
  }
  return getProjectDotColor(slice.key);
}

export function formatMinutesShort(mins) {
  const m = Math.max(0, Math.round(Number(mins) || 0));
  if (m === 0) return '0m';
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h === 0) return `${rem}m`;
  if (rem === 0) return `${h}h`;
  return `${h}h ${rem}m`;
}

export function DonutChart({
  slices,
  groupBy,
  activeMinutes,
  allocatedMinutes,
  hoveredKey,
  onHoverKey,
  size = 188,
}) {
  const [internalHover, setInternalHover] = useState(null);
  const activeKey = hoveredKey !== undefined ? hoveredKey : internalHover;
  const setHover = onHoverKey || setInternalHover;

  const list = Array.isArray(slices) ? slices.filter((s) => s.minutes > 0) : [];
  const total = list.reduce((acc, s) => acc + s.minutes, 0);

  const cx = size / 2;
  const cy = size / 2;
  const strokeWidth = 22;
  const radius = (size - strokeWidth) / 2 - 4;
  const circumference = 2 * Math.PI * radius;

  let offset = 0;
  const segments = list.map((slice) => {
    const frac = total > 0 ? slice.minutes / total : 0;
    const segLen = Math.max(0, frac * circumference);
    const gap = list.length > 1 ? Math.min(2, segLen * 0.2) : 0;
    const dashArray = `${Math.max(0.5, segLen - gap)} ${circumference}`;
    const dashOffset = -offset;
    offset += segLen;
    return {
      slice,
      color: getSliceColor(slice, groupBy),
      dashArray,
      dashOffset,
    };
  });

  const hoveredSlice = activeKey ? list.find((s) => s.key === activeKey) : null;
  const centerPrimary = hoveredSlice
    ? `${Math.round(hoveredSlice.ratio * 100)}%`
    : formatMinutesShort(activeMinutes);
  const centerSecondary = hoveredSlice
    ? hoveredSlice.label
    : '净活跃工时';
  const centerSub = hoveredSlice
    ? `${formatMinutesShort(hoveredSlice.minutes)} · ${hoveredSlice.itemCount} 条`
    : allocatedMinutes > activeMinutes
      ? `累计 ${formatMinutesShort(allocatedMinutes)}`
      : '';

  return html`
    <div class="donut-wrap" style="width:${size}px; height:${size}px;">
      <svg
        width=${size}
        height=${size}
        viewBox="0 0 ${size} ${size}"
        class="donut-svg"
        role="img"
        aria-label="时间分配环形图"
      >
        <circle
          cx=${cx}
          cy=${cy}
          r=${radius}
          fill="none"
          stroke="var(--surface-2)"
          stroke-width=${strokeWidth}
        />
        ${segments.map(({ slice, color, dashArray, dashOffset }) => {
          const isActive = activeKey === slice.key;
          const isDimmed = activeKey && !isActive;
          return html`
            <circle
              key=${slice.key}
              cx=${cx}
              cy=${cy}
              r=${radius}
              fill="none"
              stroke=${color}
              stroke-width=${isActive ? strokeWidth + 3 : strokeWidth}
              stroke-dasharray=${dashArray}
              stroke-dashoffset=${dashOffset}
              transform="rotate(-90 ${cx} ${cy})"
              class="donut-seg ${isDimmed ? 'dimmed' : ''}"
              onMouseEnter=${() => setHover(slice.key)}
              onMouseLeave=${() => setHover(null)}
            >
              <title>${slice.label}：${formatMinutesShort(slice.minutes)}（${Math.round(slice.ratio * 100)}%，${slice.itemCount} 条）</title>
            </circle>
          `;
        })}
      </svg>

      <div class="donut-center">
        <div class="donut-center-value">${total > 0 ? centerPrimary : '0m'}</div>
        <div class="donut-center-label" title=${centerSecondary}>
          ${total > 0 ? centerSecondary : '暂无记录'}
        </div>
        ${total > 0 && centerSub && html`<div class="donut-center-sub">${centerSub}</div>`}
      </div>
    </div>
  `;
}
