import { html } from 'htm/preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  getCategoryStyle,
  getProjectDotColor,
  renderMarkdownToHtml,
} from '../utils/format.js';
import { formatMinutesShort } from './DonutChart.js';
import {
  IconCheck,
  IconCopy,
  IconDownload,
  IconEdit,
  IconRefresh,
  IconSend,
  IconSparkles,
} from '../utils/icons.js';

export function PeriodicReportsView({
  type,
  reports,
  availablePeriods,
  busy,
  onGenerate,
  onPush,
  onSavePatch,
  onCopy,
  onInspectItem,
  onToast,
}) {
  const isWeek = type === 'week';
  const typeLabel = isWeek ? '周报' : '月报';

  const [search, setSearch] = useState('');
  const [activeKey, setActiveKey] = useState('');
  const [evidenceMap, setEvidenceMap] = useState({});
  const [editing, setEditing] = useState(false);
  const [editMarkdown, setEditMarkdown] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const userPickedRef = useRef(false);

  const reportList = [...(reports || [])].sort(
    (a, b) =>
      b.startDate.localeCompare(a.startDate) || b.periodKey.localeCompare(a.periodKey),
  );
  const reportMap = new Map(reportList.map((r) => [r.periodKey, r]));
  const periodMetaMap = new Map((availablePeriods || []).map((p) => [p.periodKey, p]));

  useEffect(() => {
    userPickedRef.current = false;
    setActiveKey('');
    setEditing(false);
  }, [type]);

  useEffect(() => {
    if (userPickedRef.current && activeKey) return;
    if (reportList.length > 0) {
      setActiveKey(reportList[0].periodKey);
    } else if (availablePeriods && availablePeriods.length > 0) {
      setActiveKey(availablePeriods[0].periodKey);
    } else {
      setActiveKey('');
    }
  }, [type, reports, availablePeriods]);

  const activeReport = activeKey ? reportMap.get(activeKey) || null : null;

  useEffect(() => {
    setEditing(false);
    setEditMarkdown(activeReport?.reportMarkdown || '');
    if (!activeReport) {
      setEvidenceMap({});
      return;
    }

    let cancelled = false;
    fetch(
      `/api/periodic-reports/${encodeURIComponent(type)}/${encodeURIComponent(activeReport.periodKey)}`,
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.evidenceItems) {
          setEvidenceMap(data.evidenceItems);
        }
      })
      .catch(() => {
        if (!cancelled) setEvidenceMap({});
      });

    return () => {
      cancelled = true;
    };
  }, [type, activeReport?.periodKey, activeReport?.updatedAt]);

  const kw = search.trim().toLowerCase();
  const filteredReports = kw
    ? reportList.filter((r) => {
        const hlText = (r.highlights || [])
          .map((h) => `${h.title} ${h.project} ${h.techValue} ${h.bizValue}`)
          .join(' ');
        return `${r.periodKey} ${r.startDate} ${r.endDate} ${r.reportMarkdown} ${hlText}`
          .toLowerCase()
          .includes(kw);
      })
    : reportList;

  const missingPeriods = (availablePeriods || []).filter(
    (p) =>
      !reportMap.has(p.periodKey) &&
      (!kw || `${p.periodKey} ${p.startDate} ${p.endDate}`.toLowerCase().includes(kw)),
  );

  const selectPeriod = (key) => {
    userPickedRef.current = true;
    setActiveKey(key);
  };

  const handleStartEdit = () => {
    if (!activeReport) return;
    setEditMarkdown(activeReport.reportMarkdown || '');
    setEditing(true);
  };

  const handleSaveEdit = async () => {
    if (!activeReport || savingEdit) return;
    setSavingEdit(true);
    try {
      const ok = await onSavePatch(type, activeReport.periodKey, {
        reportMarkdown: editMarkdown,
      });
      if (ok) {
        setEditing(false);
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleInspectEvidence = async (itemId) => {
    const cached = evidenceMap[String(itemId)];
    if (cached) {
      onInspectItem?.(cached);
      return;
    }
    try {
      const res = await fetch(
        `/api/periodic-reports/${encodeURIComponent(type)}/${encodeURIComponent(activeReport.periodKey)}`,
      );
      const data = await res.json().catch(() => ({}));
      const found = data?.evidenceItems?.[String(itemId)];
      if (found) {
        setEvidenceMap(data.evidenceItems);
        onInspectItem?.(found);
      } else {
        onToast?.(`关联节点 #${itemId} 已不存在`, true);
      }
    } catch {
      onToast?.('加载工作节点详情失败', true);
    }
  };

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
    const stats = activeReport.stats;
    const projectSlices = stats?.projectSlices || [];
    const highlights = activeReport.highlights || [];
    const exportHref = `/api/periodic-reports/${encodeURIComponent(type)}/${encodeURIComponent(activeReport.periodKey)}/export.md`;

    detailPane = html`
      <div class="reports-detail-head">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <span class="view-title">${activeReport.periodKey}</span>
          <span class="pill mono">${activeReport.startDate} ~ ${activeReport.endDate}</span>
          <span class="pill">${activeReport.itemCount} 条工作</span>
          ${stats &&
          html`
            <span class="pill">
              净活跃 ${formatMinutesShort(stats.activeMinutes)} · ${stats.activeDays} 天
            </span>
          `}
          <span class="pill">${activeReport.usedLlm ? 'LLM' : '规则'}</span>
          <span class="pill ${activeReport.pushed ? 'status-reported' : 'status-draft'}">
            ${activeReport.pushed ? '已推送' : '未推送'}
          </span>
          ${timeStr && html`<span class="view-meta">更新于 ${timeStr}</span>`}
        </div>
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <button
            class="btn"
            onClick=${editing ? () => setEditing(false) : handleStartEdit}
          >
            <${IconEdit} />
            ${editing ? '取消编辑' : '编辑正文'}
          </button>
          <button
            class="btn"
            onClick=${() => onCopy(activeReport.reportMarkdown, `${typeLabel} Markdown`)}
          >
            <${IconCopy} />
            复制
          </button>
          <a class="btn" href=${exportHref} download>
            <${IconDownload} />
            导出 .md
          </a>
          <button
            class="btn"
            disabled=${busy}
            onClick=${() => onGenerate(type, activeReport.periodKey, false)}
          >
            <${IconRefresh} />
            重新生成
          </button>
          <button
            class="btn ${activeReport.pushed ? '' : 'primary'}"
            disabled=${busy || editing}
            title=${editing ? '请先保存或取消正文编辑后再推送' : ''}
            onClick=${() => onPush(type, activeReport.periodKey)}
          >
            <${IconSend} />
            ${activeReport.pushed ? '再次推送' : '推送飞书'}
          </button>
        </div>
      </div>

      <div class="reports-detail-body periodic-detail-body">
        ${projectSlices.length > 0 &&
        html`
          <div class="period-alloc-card">
            <div class="period-alloc-head">
              <span class="period-section-label">项目工时投入分布</span>
              <span class="view-meta">
                累计 ${formatMinutesShort(stats.allocatedMinutes)}
              </span>
            </div>
            <div class="period-alloc-bar">
              ${projectSlices.slice(0, 8).map(
                (s) => html`
                  <div
                    key=${s.key}
                    class="period-alloc-seg"
                    style="width:${Math.max(2, Math.round(s.ratio * 1000) / 10)}%; background:${getProjectDotColor(s.key)};"
                    title="${s.key}：${formatMinutesShort(s.minutes)}（${Math.round(s.ratio * 100)}%）"
                  ></div>
                `,
              )}
            </div>
            <div class="period-alloc-legend">
              ${projectSlices.slice(0, 6).map(
                (s) => html`
                  <span key=${s.key} class="period-alloc-chip">
                    <span
                      class="gantt-lane-dot"
                      style="background:${getProjectDotColor(s.key)};"
                    ></span>
                    <span>${s.key}</span>
                    <span class="view-meta">
                      ${formatMinutesShort(s.minutes)} (${Math.round(s.ratio * 100)}%)
                    </span>
                  </span>
                `,
              )}
            </div>
          </div>
        `}

        <div class="periodic-section">
          <div class="periodic-section-head">
            <div style="display:flex; align-items:center; gap:6px;">
              <${IconSparkles} />
              <span class="periodic-section-title">
                ${isWeek ? '一周工作亮点' : '月度工作亮点'} (${highlights.length})
              </span>
            </div>
            <span class="view-meta">点击下方证据胶囊可溯源具体工作节点</span>
          </div>

          ${highlights.length === 0
            ? html`<div class="empty-inline">当前周期暂无提炼的工作亮点，可点击右上角「重新生成」。</div>`
            : html`
                <div class="highlights-grid">
                  ${highlights.map((hl) => {
                    const catStyle = getCategoryStyle(hl.category);
                    const dotColor = getProjectDotColor(hl.project);
                    return html`
                      <article key=${hl.id} class="highlight-card">
                        <div class="highlight-card-head">
                          <div class="highlight-title">${hl.title}</div>
                          <span
                            class="pill ${hl.impactLevel === 'high' ? 'impact-high' : 'impact-medium'}"
                          >
                            ${hl.impactLevel === 'high' ? '核心亮点' : '重点产出'}
                          </span>
                        </div>

                        <div class="highlight-meta">
                          <span class="highlight-project">
                            <span
                              class="gantt-lane-dot"
                              style="background:${dotColor};"
                            ></span>
                            ${hl.project}
                          </span>
                          <span
                            class="pill"
                            style="color:${catStyle.tagColor}; border-color:${catStyle.border}; background:${catStyle.bg};"
                          >
                            ${hl.category}
                          </span>
                          ${hl.durationMinutes > 0 &&
                          html`<span class="view-meta">${formatMinutesShort(hl.durationMinutes)}</span>`}
                        </div>

                        <div class="highlight-values">
                          <div class="highlight-value-row">
                            <span class="highlight-value-label">技术价值</span>
                            <span>${hl.techValue}</span>
                          </div>
                          <div class="highlight-value-row">
                            <span class="highlight-value-label">业务影响</span>
                            <span>${hl.bizValue}</span>
                          </div>
                        </div>

                        ${hl.evidenceItemIds &&
                        hl.evidenceItemIds.length > 0 &&
                        html`
                          <div class="evidence-chips">
                            ${hl.evidenceItemIds.map((id) => {
                              const ev = evidenceMap[String(id)];
                              const chipText = ev
                                ? `${ev.date.slice(5)} · ${ev.title}`
                                : `节点 #${id}`;
                              return html`
                                <button
                                  key=${id}
                                  type="button"
                                  class="evidence-chip"
                                  title=${ev ? `${ev.date} ${ev.startTime}-${ev.endTime} ${ev.title}` : `查看节点 #${id}`}
                                  onClick=${() => handleInspectEvidence(id)}
                                >
                                  ${chipText}
                                </button>
                              `;
                            })}
                          </div>
                        `}
                      </article>
                    `;
                  })}
                </div>
              `}
        </div>

        <div class="periodic-section">
          <div class="periodic-section-head">
            <span class="periodic-section-title">${typeLabel}正文</span>
            ${editing &&
            html`
              <div style="display:flex; gap:8px;">
                <button class="btn sm" onClick=${() => setEditing(false)}>取消</button>
                <button
                  class="btn primary sm"
                  disabled=${savingEdit}
                  onClick=${handleSaveEdit}
                >
                  <${IconCheck} />
                  ${savingEdit ? '保存中...' : '保存修改'}
                </button>
              </div>
            `}
          </div>

          ${editing
            ? html`
                <textarea
                  class="report-editor-textarea"
                  value=${editMarkdown}
                  onInput=${(e) => setEditMarkdown(e.target.value)}
                ></textarea>
              `
            : html`
                <div
                  class="md-body"
                  dangerouslySetInnerHTML=${{
                    __html: renderMarkdownToHtml(activeReport.reportMarkdown),
                  }}
                />
              `}
        </div>
      </div>
    `;
  } else if (activeKey) {
    const meta = periodMetaMap.get(activeKey);
    detailPane = html`
      <div class="reports-detail-body" style="display:flex; align-items:center; justify-content:center;">
        <div class="empty-state" style="max-width:460px; border:none;">
          <p>
            ${activeKey}
            ${meta ? `（${meta.startDate} ~ ${meta.endDate} · ${meta.itemCount} 条有效记录）` : ''}
            尚未生成${typeLabel}
          </p>
          <div style="display:flex; gap:8px; flex-wrap:wrap; justify-content:center;">
            <button
              class="btn"
              disabled=${busy}
              onClick=${() => onGenerate(type, activeKey, false)}
            >
              生成${typeLabel}与亮点
            </button>
            <button
              class="btn primary"
              disabled=${busy}
              onClick=${() => onGenerate(type, activeKey, true)}
            >
              <${IconSend} />
              生成并推送飞书
            </button>
          </div>
        </div>
      </div>
    `;
  } else {
    detailPane = html`
      <div class="reports-detail-body" style="display:flex; align-items:center; justify-content:center;">
        <div class="empty-state" style="max-width:460px; border:none;">
          <p>暂无可用的工作时间线记录，请先在右上角点击「扫描」与「分析」。</p>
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
            placeholder="筛选${isWeek ? '周次' : '月份'}、项目或亮点关键词..."
            value=${search}
            onInput=${(e) => setSearch(e.target.value)}
          />
        </div>
        <div class="reports-sidebar-scroll">
          <div class="sidebar-section-label">已生成${typeLabel} (${filteredReports.length})</div>
          ${filteredReports.length === 0
            ? html`<div style="padding:6px 10px; font-size:12px; color:var(--text-dim);">暂无已保存${typeLabel}</div>`
            : filteredReports.map(
                (r) => html`
                  <button
                    key=${r.periodKey}
                    class="report-nav-item ${activeKey === r.periodKey ? 'active' : ''}"
                    onClick=${() => selectPeriod(r.periodKey)}
                  >
                    <div style="min-width:0;">
                      <div class="report-nav-date">${r.periodKey}</div>
                      <div class="report-nav-sub">
                        ${r.startDate.slice(5)} ~ ${r.endDate.slice(5)} · ${(r.highlights || []).length} 亮点
                      </div>
                    </div>
                    <span class="pill ${r.pushed ? 'status-reported' : ''}">
                      ${r.pushed ? '已推送' : '已保存'}
                    </span>
                  </button>
                `,
              )}

          ${missingPeriods.length > 0 &&
          html`
            <div class="sidebar-section-label" style="margin-top:8px;">
              待生成 (${missingPeriods.length})
            </div>
            ${missingPeriods.map(
              (p) => html`
                <button
                  key=${p.periodKey}
                  class="report-nav-item ${activeKey === p.periodKey ? 'active' : ''}"
                  onClick=${() => selectPeriod(p.periodKey)}
                >
                  <div style="min-width:0;">
                    <div class="report-nav-date">${p.periodKey}</div>
                    <div class="report-nav-sub">
                      ${p.startDate.slice(5)} ~ ${p.endDate.slice(5)} · ${p.itemCount} 条
                    </div>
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
