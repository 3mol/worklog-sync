import { html } from 'htm/preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { getWeekday, renderMarkdownToHtml } from '../utils/format.js';
import { IconCopy, IconRefresh, IconSend } from '../utils/icons.js';

function getTodayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function HistoryReportsView({
  reports,
  availableDates,
  preferredDate,
  busy,
  onCopy,
  onGenerate,
  onPush,
}) {
  const [search, setSearch] = useState('');
  const [activeDate, setActiveDate] = useState('');
  const userPickedRef = useRef(false);

  const reportList = [...(reports || [])].sort((a, b) => b.date.localeCompare(a.date));
  const reportMap = new Map(reportList.map((r) => [r.date, r]));
  const newestAvailable =
    availableDates && availableDates.length > 0
      ? availableDates[availableDates.length - 1]
      : getTodayStr();

  useEffect(() => {
    if (userPickedRef.current) return;
    if (reportList.length > 0) {
      const target =
        preferredDate && reportMap.has(preferredDate)
          ? preferredDate
          : reportList[0].date;
      setActiveDate(target);
    } else if (!activeDate) {
      setActiveDate(preferredDate || newestAvailable);
    }
  }, [reports, availableDates, preferredDate]);

  const kw = search.trim().toLowerCase();
  const filteredReports = kw
    ? reportList.filter((r) =>
        `${r.date} ${getWeekday(r.date)} ${r.markdown}`.toLowerCase().includes(kw),
      )
    : reportList;

  const missingDatesDesc = [...(availableDates || [])]
    .filter((d) => !reportMap.has(d))
    .sort((a, b) => b.localeCompare(a))
    .filter((d) => (!kw ? true : `${d} ${getWeekday(d)}`.toLowerCase().includes(kw)));

  const selectDate = (d) => {
    userPickedRef.current = true;
    setActiveDate(d);
  };

  const activeReport = activeDate ? reportMap.get(activeDate) || null : null;

  let detailPane;
  if (activeReport) {
    const timeStr = activeReport.updatedAt
      ? new Date(activeReport.updatedAt).toLocaleString('zh-CN', {
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        })
      : '';
    detailPane = html`
      <div class="reports-detail-head">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <span class="view-title">${activeReport.date} · ${getWeekday(activeReport.date)}</span>
          <span class="pill">${activeReport.itemCount} 条工作</span>
          <span class="pill">${activeReport.usedLlm ? 'LLM' : '规则'}</span>
          <span class="pill ${activeReport.pushed ? 'status-reported' : 'status-draft'}">
            ${activeReport.pushed ? '已推送' : '未推送'}
          </span>
          ${timeStr && html`<span class="view-meta">更新于 ${timeStr}</span>`}
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
          <button class="btn" onClick=${() => onCopy(activeReport.markdown)}>
            <${IconCopy} />
            复制 Markdown
          </button>
          <button
            class="btn"
            disabled=${busy}
            onClick=${() => onGenerate(activeReport.date, false)}
          >
            <${IconRefresh} />
            重新生成
          </button>
          <button
            class="btn ${activeReport.pushed ? '' : 'primary'}"
            disabled=${busy}
            onClick=${() => onPush(activeReport.date)}
          >
            <${IconSend} />
            ${activeReport.pushed ? '再次推送' : '推送飞书'}
          </button>
        </div>
      </div>
      <div class="reports-detail-body">
        <div
          class="md-body"
          dangerouslySetInnerHTML=${{ __html: renderMarkdownToHtml(activeReport.markdown) }}
        />
      </div>
    `;
  } else {
    const targetDate = activeDate || getTodayStr();
    detailPane = html`
      <div class="reports-detail-body" style="display:flex; align-items:center; justify-content:center;">
        <div class="empty-state" style="max-width:440px; border:none;">
          <p>${targetDate}（${getWeekday(targetDate)}）尚未生成日报</p>
          <div style="display:flex; gap:8px;">
            <button
              class="btn"
              disabled=${busy}
              onClick=${() => onGenerate(targetDate, false)}
            >
              仅生成日报
            </button>
            <button
              class="btn primary"
              disabled=${busy}
              onClick=${() => onGenerate(targetDate, true)}
            >
              生成并推送飞书
            </button>
          </div>
        </div>
      </div>
    `;
  }

  return html`
    <div class="reports-layout">
      <aside class="reports-sidebar">
        <div class="reports-sidebar-top">
          <input
            type="text"
            placeholder="筛选日期或日报关键词..."
            value=${search}
            onInput=${(e) => setSearch(e.target.value)}
          />
        </div>
        <div class="reports-sidebar-scroll">
          <div class="sidebar-section-label">已生成日报 (${filteredReports.length})</div>
          ${filteredReports.length === 0
            ? html`<div style="padding:6px 10px; font-size:12px; color:var(--text-dim);">暂无已保存日报</div>`
            : filteredReports.map(
                (r) => html`
                  <button
                    key=${r.date}
                    class="report-nav-item ${activeDate === r.date ? 'active' : ''}"
                    onClick=${() => selectDate(r.date)}
                  >
                    <div>
                      <div class="report-nav-date">${r.date}</div>
                      <div class="report-nav-sub">${getWeekday(r.date)} · ${r.itemCount} 条</div>
                    </div>
                    <span class="pill ${r.pushed ? 'status-reported' : ''}">
                      ${r.pushed ? '已推送' : '已保存'}
                    </span>
                  </button>
                `,
              )}

          ${missingDatesDesc.length > 0 &&
          html`
            <div class="sidebar-section-label" style="margin-top:8px;">
              待生成 (${missingDatesDesc.length})
            </div>
            ${missingDatesDesc.map(
              (d) => html`
                <button
                  key=${d}
                  class="report-nav-item ${activeDate === d ? 'active' : ''}"
                  onClick=${() => selectDate(d)}
                >
                  <div>
                    <div class="report-nav-date">${d}</div>
                    <div class="report-nav-sub">${getWeekday(d)}</div>
                  </div>
                  <span class="pill">未生成</span>
                </button>
              `,
            )}
          `}
        </div>
      </aside>
      <section class="reports-detail">${detailPane}</section>
    </div>
  `;
}
