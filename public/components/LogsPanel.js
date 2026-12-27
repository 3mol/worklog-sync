import { html } from 'htm/preact';
import { useCallback, useEffect, useState } from 'preact/hooks';
import { IconRotate } from '../utils/icons.js';

const CATEGORY_OPTIONS = [
  { id: '', label: '全部' },
  { id: 'scan', label: '扫描采集' },
  { id: 'analyze', label: 'AI 分析' },
  { id: 'daily_report', label: '每日日报' },
  { id: 'weekly_report', label: '每周周报' },
  { id: 'monthly_report', label: '每月月报' },
  { id: 'bitable_report', label: '飞书上报' },
  { id: 'bot_notify', label: '飞书提醒' },
];

const CATEGORY_LABELS = Object.fromEntries(
  CATEGORY_OPTIONS.filter((o) => o.id).map((o) => [o.id, o.label]),
);

const STATUS_OPTIONS = [
  { id: '', label: '全部状态' },
  { id: 'success', label: '成功' },
  { id: 'skipped', label: '跳过' },
  { id: 'failed', label: '失败' },
];

const STATUS_LABELS = {
  success: '成功',
  skipped: '跳过',
  failed: '失败',
};

const TRIGGER_LABELS = {
  manual: '手动',
  cron: '定时',
  retry: '重试',
};

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatLogTs(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function formatDuration(ms) {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1000) return `${n}ms`;
  return `${(n / 1000).toFixed(1)}s`;
}

function formatWeekRangeShort(startDate, endDate) {
  if (!startDate || !endDate) return '';
  return `${startDate.slice(5)} ~ ${endDate.slice(5)}`;
}

function extractMetricChips(details) {
  if (!details || typeof details !== 'object') return [];
  const chips = [];

  if (typeof details.rawCount === 'number') {
    chips.push({ text: `采集 ${details.rawCount} 条` });
  }
  if (typeof details.scanRawCount === 'number' && details.scanRawCount > 0) {
    chips.push({ text: `扫描 ${details.scanRawCount} 条` });
  }
  if (typeof details.newRawInserted === 'number') {
    chips.push({ text: `新增入库 ${details.newRawInserted} 条` });
  }
  if (typeof details.scanNewRawInserted === 'number' && details.scanNewRawInserted > 0) {
    chips.push({ text: `新增入库 ${details.scanNewRawInserted} 条` });
  }
  if (typeof details.pendingCount === 'number') {
    chips.push({ text: `待分析 ${details.pendingCount} 块` });
  }
  if (typeof details.blocksCount === 'number') {
    chips.push({ text: `分析 ${details.blocksCount} 块` });
  }
  if (typeof details.analyzedBlocksCount === 'number' && details.analyzedBlocksCount > 0) {
    chips.push({ text: `补齐 ${details.analyzedBlocksCount} 块` });
  }
  if (typeof details.insertedCount === 'number') {
    chips.push({ text: `新增节点 ${details.insertedCount} 条` });
  }
  if (typeof details.analyzedInsertedCount === 'number' && details.analyzedInsertedCount > 0) {
    chips.push({ text: `补齐节点 ${details.analyzedInsertedCount} 条` });
  }
  if (typeof details.itemCount === 'number') {
    chips.push({ text: `涵盖 ${details.itemCount} 项` });
  }
  if (typeof details.highlightsCount === 'number') {
    chips.push({ text: `亮点 ${details.highlightsCount} 条` });
  }
  if (typeof details.reportedCount === 'number') {
    chips.push({ text: `上报 ${details.reportedCount} 条` });
  }
  if (typeof details.deduplicatedCount === 'number' && details.deduplicatedCount > 0) {
    chips.push({ text: `去重 ${details.deduplicatedCount} 条` });
  }
  if (typeof details.skippedCount === 'number' && details.skippedCount > 0) {
    chips.push({ text: `过滤 ${details.skippedCount} 条` });
  }
  if (typeof details.windowLabel === 'string' && details.windowLabel) {
    chips.push({ text: `窗口 ${details.windowLabel}` });
  }
  if (details.sent === true || details.botNotified === true) {
    chips.push({ text: '飞书已推送', tone: 'ok' });
  }
  if (details.tokenUsage && typeof details.tokenUsage.totalTokens === 'number' && details.tokenUsage.totalTokens > 0) {
    chips.push({ text: `LLM ${details.tokenUsage.totalTokens.toLocaleString('zh-CN')} tokens` });
  }
  if (details.createNewVersion === true) {
    chips.push({ text: '新版本重分析' });
  }
  if (Array.isArray(details.failedDays) && details.failedDays.length > 0) {
    chips.push({ text: `失败日期 ${details.failedDays.join(', ')}`, tone: 'err' });
  }
  if (typeof details.error === 'string' && details.error) {
    const shortErr = details.error.length > 60 ? `${details.error.slice(0, 60)}…` : details.error;
    chips.push({ text: `错误: ${shortErr}`, tone: 'err' });
  }
  return chips;
}

export function LogsPanel() {
  const [weekKey, setWeekKey] = useState('');
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [expandedIds, setExpandedIds] = useState(() => new Set());

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (weekKey) params.set('week', weekKey);
      if (category) params.set('category', category);
      if (status) params.set('status', status);
      const query = params.toString();
      const res = await fetch(query ? `/api/logs?${query}` : '/api/logs');
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error || '加载运行日志失败');
        return;
      }
      setData(json);
    } catch {
      setError('加载运行日志失败，请稍后重试');
    } finally {
      setLoading(false);
    }
  }, [weekKey, category, status]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  const toggleExpand = (id) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const summary = data?.summary || {
    total: 0,
    success: 0,
    skipped: 0,
    failed: 0,
    byCategory: {},
  };
  const items = data?.items || [];
  const availableWeeks = data?.availableWeeks || [];

  const weekOptionMap = new Map();
  if (data?.weekKey) {
    weekOptionMap.set(data.weekKey, {
      weekKey: data.weekKey,
      weekStart: data.weekStart,
      weekEnd: data.weekEnd,
      total: summary.total,
      failed: summary.failed,
    });
  }
  for (const w of availableWeeks) {
    weekOptionMap.set(w.weekKey, w);
  }
  const weekOptions = [...weekOptionMap.values()].sort((a, b) =>
    b.weekKey.localeCompare(a.weekKey),
  );

  return html`
    <div class="settings-section">
      <div class="logs-header-row">
        <div>
          <h2 class="settings-section-title">运行日志</h2>
          <p class="settings-section-desc">
            持久化记录扫描采集、AI 分析、日报/周报/月报、飞书多维表格上报与机器人提醒等关键操作，按周分页查看。
          </p>
        </div>
        <button
          type="button"
          class="btn sm"
          disabled=${loading}
          onClick=${loadLogs}
        >
          <${IconRotate} />
          ${loading ? '刷新中...' : '刷新'}
        </button>
      </div>

      ${data &&
      html`
        <div class="logs-pager">
          <div class="logs-pager-controls">
            <button
              type="button"
              class="btn sm"
              disabled=${loading}
              onClick=${() => setWeekKey(data.prevWeekKey)}
            >
              上一周
            </button>
            <select
              class="logs-week-select"
              value=${data.weekKey}
              disabled=${loading}
              onChange=${(e) => setWeekKey(e.target.value)}
            >
              ${weekOptions.map(
                (w) => html`
                  <option key=${w.weekKey} value=${w.weekKey}>
                    ${w.weekKey}（${formatWeekRangeShort(w.weekStart, w.weekEnd)}）· ${w.total} 条${w.failed > 0 ? ` · ${w.failed} 失败` : ''}
                  </option>
                `,
              )}
            </select>
            <button
              type="button"
              class="btn sm"
              disabled=${loading || data.isCurrentWeek}
              onClick=${() => setWeekKey(data.nextWeekKey)}
            >
              下一周
            </button>
            ${!data.isCurrentWeek &&
            html`
              <button
                type="button"
                class="btn sm"
                disabled=${loading}
                onClick=${() => setWeekKey('')}
              >
                回到本周
              </button>
            `}
          </div>
          <span class="logs-pager-meta">
            ${data.weekStart} ~ ${data.weekEnd}
            ${data.isCurrentWeek ? '（本周）' : ''}
          </span>
        </div>
      `}

      <div class="token-kpi-grid">
        <div class="token-kpi-card">
          <div class="token-kpi-label">本周操作总数</div>
          <div class="token-kpi-value">${summary.total}</div>
        </div>
        <div class="token-kpi-card">
          <div class="token-kpi-label">成功</div>
          <div class="token-kpi-value log-kpi-success">${summary.success}</div>
        </div>
        <div class="token-kpi-card">
          <div class="token-kpi-label">跳过</div>
          <div class="token-kpi-value log-kpi-skipped">${summary.skipped}</div>
        </div>
        <div class="token-kpi-card">
          <div class="token-kpi-label">失败</div>
          <div class="token-kpi-value log-kpi-failed">${summary.failed}</div>
        </div>
      </div>

      <div class="logs-filters">
        <div class="logs-filter-row">
          ${CATEGORY_OPTIONS.map((opt) => {
            const count = opt.id ? Number(summary.byCategory?.[opt.id] || 0) : summary.total;
            const active = category === opt.id;
            return html`
              <button
                key=${opt.id || 'all'}
                type="button"
                class="logs-filter-pill ${active ? 'active' : ''}"
                onClick=${() => setCategory(opt.id)}
              >
                <span>${opt.label}</span>
                <span class="logs-filter-count">${count}</span>
              </button>
            `;
          })}
        </div>
        <div class="logs-filter-row">
          ${STATUS_OPTIONS.map(
            (opt) => html`
              <button
                key=${opt.id || 'all-status'}
                type="button"
                class="logs-filter-pill sm ${status === opt.id ? 'active' : ''}"
                onClick=${() => setStatus(opt.id)}
              >
                ${opt.label}
              </button>
            `,
          )}
        </div>
      </div>

      ${error && html`<div class="result-banner warn">${error}</div>`}

      ${!data && loading
        ? html`<div class="form-hint">正在加载本周运行日志...</div>`
        : items.length === 0
          ? html`
              <div class="logs-empty">
                当前筛选条件下（${data?.weekKey || '本周'}）暂无运行日志。
              </div>
            `
          : html`
              <div class="logs-list">
                ${items.map((item) => {
                  const isExpanded = expandedIds.has(item.id);
                  const chips = extractMetricChips(item.details);
                  const dur = formatDuration(item.durationMs);
                  const hasDetails =
                    item.details &&
                    typeof item.details === 'object' &&
                    Object.keys(item.details).length > 0;
                  return html`
                    <div key=${item.id} class="log-card log-card-${item.status}">
                      <div class="log-card-head">
                        <div class="log-card-badges">
                          <span class="log-time">${formatLogTs(item.createdAt)}</span>
                          <span class="log-badge log-status-${item.status}">
                            ${STATUS_LABELS[item.status] || item.status}
                          </span>
                          <span class="log-badge log-category">
                            ${CATEGORY_LABELS[item.category] || item.category}
                          </span>
                          <span class="log-badge log-trigger">
                            ${TRIGGER_LABELS[item.triggerSource] || item.triggerSource}
                          </span>
                          ${item.targetDate &&
                          html`<span class="log-badge log-target">${item.targetDate}</span>`}
                        </div>
                        <div class="log-card-right">
                          ${dur && html`<span class="log-duration">${dur}</span>`}
                          ${hasDetails &&
                          html`
                            <button
                              type="button"
                              class="btn btn-xs"
                              onClick=${() => toggleExpand(item.id)}
                            >
                              ${isExpanded ? '收起详情' : '数据详情'}
                            </button>
                          `}
                        </div>
                      </div>
                      <div class="log-summary">${item.summary}</div>
                      ${chips.length > 0 &&
                      html`
                        <div class="log-metrics">
                          ${chips.map(
                            (chip, idx) => html`
                              <span
                                key=${idx}
                                class="log-metric-chip ${chip.tone ? `tone-${chip.tone}` : ''}"
                              >
                                ${chip.text}
                              </span>
                            `,
                          )}
                        </div>
                      `}
                      ${isExpanded &&
                      hasDetails &&
                      html`
                        <pre class="log-detail-json">${JSON.stringify(item.details, null, 2)}</pre>
                      `}
                    </div>
                  `;
                })}
              </div>
              ${data &&
              data.totalMatched > items.length &&
              html`
                <div class="form-hint">
                  本周共匹配 ${data.totalMatched} 条记录，当前展示最新 ${items.length} 条。
                </div>
              `}
            `}
    </div>
  `;
}
