import { html } from 'htm/preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { getWeekday } from '../utils/format.js';
import { IconCalendar } from '../utils/icons.js';

const CAL_WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

export function formatLocalDateStr(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function getTodayStr() {
  return formatLocalDateStr(new Date());
}

export function parseDateStr(str) {
  const [y, m, d] = String(str || '').split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return new Date();
  }
  return new Date(y, m - 1, d);
}

export function getWeekDatesFor(dateStr) {
  const d = parseDateStr(dateStr || getTodayStr());
  const day = d.getDay();
  const isoWeekday = day === 0 ? 7 : day; // 1=Mon .. 7=Sun
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - (isoWeekday - 1));
  const out = [];
  for (let i = 0; i < 7; i += 1) {
    const cur = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    out.push(formatLocalDateStr(cur));
  }
  return out;
}

function shiftDays(dateStr, delta) {
  const d = parseDateStr(dateStr || getTodayStr());
  d.setDate(d.getDate() + delta);
  return formatLocalDateStr(d);
}

function buildMonthGrid(year, monthIdx) {
  const firstDay = new Date(year, monthIdx, 1);
  const firstIso = firstDay.getDay() === 0 ? 7 : firstDay.getDay(); // 1..7
  const start = new Date(year, monthIdx, 1 - (firstIso - 1));
  const cells = [];
  for (let i = 0; i < 42; i += 1) {
    const cur = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    cells.push({
      date: formatLocalDateStr(cur),
      dayNum: cur.getDate(),
      inMonth: cur.getMonth() === monthIdx,
    });
  }
  return cells;
}

export function UnifiedDateBar({
  dates,
  selectedDate,
  dateMode,
  onSelectDate,
  onDateModeChange,
}) {
  const [calOpen, setCalOpen] = useState(false);
  const popRef = useRef(null);

  const availableDates = useMemo(() => [...(dates || [])].sort(), [dates]);
  const availableSet = useMemo(() => new Set(availableDates), [availableDates]);
  const latestDataDate =
    availableDates.length > 0 ? availableDates[availableDates.length - 1] : getTodayStr();
  const anchorDate = selectedDate || latestDataDate;

  const anchorObj = parseDateStr(anchorDate);
  const [calMonth, setCalMonth] = useState(() => ({
    year: anchorObj.getFullYear(),
    month: anchorObj.getMonth(),
  }));

  useEffect(() => {
    const d = parseDateStr(anchorDate);
    setCalMonth({ year: d.getFullYear(), month: d.getMonth() });
  }, [anchorDate]);

  useEffect(() => {
    if (!calOpen) return undefined;
    const onOutsideClick = (e) => {
      if (popRef.current && !popRef.current.contains(e.target)) {
        setCalOpen(false);
      }
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setCalOpen(false);
    };
    document.addEventListener('mousedown', onOutsideClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutsideClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [calOpen]);

  const weekDates = useMemo(() => getWeekDatesFor(anchorDate), [anchorDate]);
  const weekSet = useMemo(() => new Set(weekDates), [weekDates]);
  const weekStart = weekDates[0];
  const weekEnd = weekDates[6];

  // Show only dates in the current week that have data (hides empty Sat/Sun or empty days)
  const visibleWeekDates = useMemo(() => {
    const withData = weekDates.filter((d) => availableSet.has(d));
    if (withData.length > 0) return withData;
    // Fallback if user manually jumped to a week without data yet: show Mon-Fri
    return weekDates.slice(0, 5);
  }, [weekDates, availableSet]);

  function jumpWeek(deltaWeeks) {
    // Prefer jumping to the nearest week in that direction that has data
    const boundary = deltaWeeks < 0 ? weekStart : weekEnd;
    const targetCandidate =
      deltaWeeks < 0
        ? [...availableDates].reverse().find((d) => d < boundary)
        : availableDates.find((d) => d > boundary);

    const nextDate = targetCandidate || shiftDays(anchorDate, deltaWeeks * 7);
    onSelectDate(nextDate);
    if (dateMode === 'all') {
      onDateModeChange('day');
    }
  }

  function handlePickDay(d) {
    onSelectDate(d);
    if (dateMode !== 'day') {
      onDateModeChange('day');
    }
    setCalOpen(false);
  }

  function handleSwitchMode(nextMode) {
    onDateModeChange(nextMode);
    if (nextMode !== 'all' && !selectedDate) {
      onSelectDate(latestDataDate);
    }
  }

  const monthCells = useMemo(
    () => buildMonthGrid(calMonth.year, calMonth.month),
    [calMonth.year, calMonth.month],
  );

  const hasPrevDataWeek = availableDates.some((d) => d < weekStart);
  const hasNextDataWeek = availableDates.some((d) => d > weekEnd);

  return html`
    <div class="unified-date-bar" aria-label="统一时间选择器">
      <div class="unified-date-left">
        <div class="seg-control" role="group" aria-label="时间粒度">
          <button
            class="seg-btn ${dateMode === 'day' ? 'active' : ''}"
            onClick=${() => handleSwitchMode('day')}
          >
            按日
          </button>
          <button
            class="seg-btn ${dateMode === 'week' ? 'active' : ''}"
            onClick=${() => handleSwitchMode('week')}
          >
            按周
          </button>
          <button
            class="seg-btn ${dateMode === 'all' ? 'active' : ''}"
            onClick=${() => handleSwitchMode('all')}
          >
            全部
          </button>
        </div>

        <div class="week-nav-group">
          <button
            class="btn icon-btn-sm"
            title=${hasPrevDataWeek ? '上一有数据周' : '上一周'}
            onClick=${() => jumpWeek(-1)}
          >
            ‹
          </button>

          <div class="week-pills" role="list">
            ${visibleWeekDates.map((d) => {
              const isSelected =
                dateMode === 'day'
                  ? d === anchorDate
                  : dateMode === 'week'
                    ? weekSet.has(d)
                    : false;
              const hasData = availableSet.has(d);
              return html`
                <button
                  key=${d}
                  class="date-pill ${isSelected ? 'active' : ''} ${dateMode === 'week' && isSelected ? 'week-active' : ''} ${hasData ? '' : 'empty-day'}"
                  onClick=${() => handlePickDay(d)}
                  title="${d} ${getWeekday(d)}"
                >
                  ${d.slice(5)} ${getWeekday(d)}
                </button>
              `;
            })}
          </div>

          <button
            class="btn icon-btn-sm"
            title=${hasNextDataWeek ? '下一有数据周' : '下一周'}
            onClick=${() => jumpWeek(1)}
          >
            ›
          </button>
        </div>
      </div>

      <div class="unified-date-right" ref=${popRef}>
        ${anchorDate !== latestDataDate &&
        html`
          <button
            class="btn btn-xs"
            onClick=${() => {
              onSelectDate(latestDataDate);
              if (dateMode === 'all') onDateModeChange('day');
            }}
          >
            最新 (${latestDataDate.slice(5)})
          </button>
        `}

        <button
          class="btn btn-xs ${calOpen ? 'active-toggle' : ''}"
          onClick=${() => setCalOpen((v) => !v)}
          title="打开自定义日历选择"
        >
          <${IconCalendar} />
          ${dateMode === 'week'
            ? `${weekStart.slice(5)} ~ ${weekEnd.slice(5)}`
            : dateMode === 'all'
              ? '日历'
              : anchorDate}
        </button>

        ${calOpen &&
        html`
          <div class="calendar-popover" role="dialog" aria-label="自定义日历选择">
            <div class="cal-head">
              <button
                class="btn icon-btn-sm"
                onClick=${() =>
                  setCalMonth((prev) => {
                    const d = new Date(prev.year, prev.month - 1, 1);
                    return { year: d.getFullYear(), month: d.getMonth() };
                  })}
              >
                ‹
              </button>
              <span class="cal-month-title">
                ${calMonth.year} 年 ${calMonth.month + 1} 月
              </span>
              <button
                class="btn icon-btn-sm"
                onClick=${() =>
                  setCalMonth((prev) => {
                    const d = new Date(prev.year, prev.month + 1, 1);
                    return { year: d.getFullYear(), month: d.getMonth() };
                  })}
              >
                ›
              </button>
            </div>

            <div class="cal-weekdays">
              ${CAL_WEEKDAYS.map((w) => html`<span key=${w}>${w}</span>`)}
            </div>

            <div class="cal-grid">
              ${monthCells.map((cell) => {
                const hasData = availableSet.has(cell.date);
                const isSelected = cell.date === anchorDate && dateMode !== 'all';
                const inActiveWeek = dateMode === 'week' && weekSet.has(cell.date);
                return html`
                  <button
                    key=${cell.date}
                    class="cal-day ${cell.inMonth ? '' : 'out-month'} ${hasData ? 'has-data' : ''} ${inActiveWeek ? 'in-week' : ''} ${isSelected ? 'selected' : ''}"
                    onClick=${() => handlePickDay(cell.date)}
                    title="${cell.date}${hasData ? '（有记录）' : '（无记录）'}"
                  >
                    <span>${cell.dayNum}</span>
                    ${hasData && html`<span class="cal-dot"></span>`}
                  </button>
                `;
              })}
            </div>

            <div class="cal-foot">
              <button
                class="btn btn-xs"
                onClick=${() => {
                  onSelectDate(latestDataDate);
                  onDateModeChange('day');
                  setCalOpen(false);
                }}
              >
                最新有数据日
              </button>
              <button
                class="btn btn-xs"
                onClick=${() => {
                  onDateModeChange('all');
                  setCalOpen(false);
                }}
              >
                全部日期
              </button>
            </div>
          </div>
        `}
      </div>
    </div>
  `;
}
