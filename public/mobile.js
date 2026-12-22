import { html, render } from 'htm/preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ItemInspectorModal } from './components/ItemInspectorModal.js';
import {
  getCategoryStyle,
  getProjectDotColor,
  getWeekday,
} from './utils/format.js';
import { isProjectAllowedForReport } from './utils/report-whitelist.js';
import {
  IconCheck,
  IconLogo,
  IconMoon,
  IconRefresh,
  IconSun,
  IconUpload,
} from './utils/icons.js';

function getLocalDateOffsetStr(offsetDays = 0) {
  const now = new Date();
  const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function groupItemsByDate(items) {
  const map = new Map();
  for (const item of items) {
    const key = item.date || '';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  const dates = Array.from(map.keys()).sort((a, b) => b.localeCompare(a));
  return dates.map((date) => {
    const list = map.get(date).slice().sort((a, b) => {
      const startCmp = String(b.startTime || '').localeCompare(String(a.startTime || ''));
      if (startCmp !== 0) return startCmp;
      const endCmp = String(b.endTime || '').localeCompare(String(a.endTime || ''));
      if (endCmp !== 0) return endCmp;
      return (b.id || 0) - (a.id || 0);
    });
    return { date, items: list };
  });
}

function MobileApp() {
  const [theme, setTheme] = useState(() =>
    document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  );
  const [filterTab, setFilterTab] = useState('todo'); // 'todo' | 'reported' | 'filtered'
  const [rangeMode, setRangeMode] = useState('recent2d'); // 'recent2d' | 'all'
  const [items, setItems] = useState([]);
  const [excludeProjects, setExcludeProjects] = useState([]);
  const [reportWhitelist, setReportWhitelist] = useState([]);
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [inspectedId, setInspectedId] = useState(null);
  const [toast, setToast] = useState(null);

  const toastTimerRef = useRef(null);
  const fetchSeqRef = useRef(0);

  function showToast(msg, isError = false) {
    setToast({ msg, isError });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3500);
  }

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('worklog-theme', next);
    } catch {
      // Ignore storage errors
    }
  }

  async function loadAll({ silent = false, range = rangeMode } = {}) {
    const seq = ++fetchSeqRef.current;
    if (!silent) {
      setRefreshing(true);
    }
    const timelineUrl =
      range === 'recent2d'
        ? `/api/timeline?startDate=${encodeURIComponent(getLocalDateOffsetStr(-1))}&endDate=${encodeURIComponent(getLocalDateOffsetStr(0))}`
        : '/api/timeline';
    try {
      const [cfgRes, tlRes] = await Promise.all([
        fetch('/api/config'),
        fetch(timelineUrl),
      ]);
      if (seq !== fetchSeqRef.current) return;
      if (cfgRes.ok) {
        const cfg = await cfgRes.json();
        setExcludeProjects(Array.isArray(cfg.excludeProjects) ? cfg.excludeProjects : []);
        setReportWhitelist(Array.isArray(cfg.reportWhitelist) ? cfg.reportWhitelist : []);
        if (cfg.health) setHealth(cfg.health);
      }
      if (tlRes.ok) {
        const data = await tlRes.json();
        setItems(Array.isArray(data.items) ? data.items : []);
      }
    } catch {
      if (seq === fetchSeqRef.current && !silent) {
        showToast('刷新失败，请稍后重试', true);
      }
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }

  useEffect(() => {
    loadAll({ silent: true, range: rangeMode });

    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        loadAll({ silent: true, range: rangeMode });
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setInspectedId(null);
      }
    };

    document.addEventListener('visibilitychange', onVisible);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [rangeMode]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const excludeSet = useMemo(() => new Set(excludeProjects), [excludeProjects]);

  const { todoItems, reportedItems, filteredOutDraftItems } = useMemo(() => {
    const todo = [];
    const reported = [];
    const filtered = [];
    for (const item of items) {
      if (excludeSet.has(item.project)) continue;
      if (item.status === 'reported') {
        reported.push(item);
      } else if (item.status === 'draft') {
        if (isProjectAllowedForReport(item.project, reportWhitelist, excludeProjects)) {
          todo.push(item);
        } else {
          filtered.push(item);
        }
      }
    }
    return { todoItems: todo, reportedItems: reported, filteredOutDraftItems: filtered };
  }, [items, excludeSet, excludeProjects, reportWhitelist]);

  // If the optional 'filtered' tab becomes empty, fall back to 'todo'
  useEffect(() => {
    if (filterTab === 'filtered' && filteredOutDraftItems.length === 0) {
      setFilterTab('todo');
    }
  }, [filterTab, filteredOutDraftItems.length]);

  const selectedTodoItems = useMemo(
    () => todoItems.filter((i) => Boolean(i.selected)),
    [todoItems],
  );
  const allTodoSelected =
    todoItems.length > 0 && selectedTodoItems.length === todoItems.length;

  const displayedItems =
    filterTab === 'reported'
      ? reportedItems
      : filterTab === 'filtered'
        ? filteredOutDraftItems
        : todoItems;

  const groupedDays = useMemo(() => groupItemsByDate(displayedItems), [displayedItems]);

  const inspectedItem = useMemo(
    () => items.find((i) => i.id === inspectedId) || null,
    [items, inspectedId],
  );

  async function patchItem(id, patch) {
    const res = await fetch(`/api/timeline/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      showToast('保存失败', true);
      return false;
    }
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
    showToast('已保存修改');
    return true;
  }

  async function toggleSelect(id, nextSelected) {
    const prevItem = items.find((i) => i.id === id);
    if (!prevItem) return;

    // Optimistic update
    setItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, selected: nextSelected } : it)),
    );
    try {
      const res = await fetch(`/api/timeline/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selected: nextSelected }),
      });
      if (!res.ok) throw new Error('PATCH failed');
    } catch {
      // Rollback on failure
      setItems((prev) =>
        prev.map((it) =>
          it.id === id ? { ...it, selected: prevItem.selected } : it,
        ),
      );
      showToast('更新勾选状态失败', true);
    }
  }

  async function setBatchSelected(targetItems, nextSelected) {
    const toChange = targetItems.filter((it) => Boolean(it.selected) !== nextSelected);
    if (toChange.length === 0 || bulkBusy) return;

    setBulkBusy(true);
    const idSet = new Set(toChange.map((it) => it.id));
    setItems((prev) =>
      prev.map((it) => (idSet.has(it.id) ? { ...it, selected: nextSelected } : it)),
    );

    const results = await Promise.allSettled(
      toChange.map((it) =>
        fetch(`/api/timeline/${it.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ selected: nextSelected }),
        }).then((r) => {
          if (!r.ok) throw new Error('PATCH failed');
        }),
      ),
    );

    const failedIds = new Set();
    results.forEach((r, idx) => {
      if (r.status === 'rejected') failedIds.add(toChange[idx].id);
    });
    if (failedIds.size > 0) {
      setItems((prev) =>
        prev.map((it) =>
          failedIds.has(it.id) ? { ...it, selected: !nextSelected } : it,
        ),
      );
      showToast(`${failedIds.size} 条记录更新失败，请重试`, true);
    }
    setBulkBusy(false);
  }

  async function deleteItem(id) {
    try {
      const res = await fetch(`/api/timeline/${id}`, { method: 'DELETE' });
      if (!res.ok) {
        showToast('删除失败', true);
        return;
      }
      setItems((prev) => prev.filter((it) => it.id !== id));
      if (inspectedId === id) setInspectedId(null);
      showToast('已删除节点');
    } catch {
      showToast('删除失败', true);
    }
  }

  async function reportSelected() {
    if (reporting) return;
    const ids = selectedTodoItems.map((i) => i.id);
    if (ids.length === 0) {
      showToast(
        reportWhitelist.length > 0
          ? '当前没有符合上报白名单的已勾选节点'
          : '当前没有已勾选的待上报节点',
        true,
      );
      return;
    }

    setReporting(true);
    try {
      const res = await fetch('/api/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || '上报失败', true);
        await loadAll({ silent: true });
        return;
      }

      const dupTotal = (data.alreadyReportedCount || 0) + (data.deduplicatedCount || 0);
      if (data.reportedCount === 0 && dupTotal > 0) {
        showToast(`这 ${dupTotal} 条记录已上报过，已为你刷新最新状态`);
      } else {
        const hints = [];
        if (dupTotal > 0) hints.push(`跳过已上报 ${dupTotal} 条`);
        if (data.skippedCount > 0) hints.push(`按过滤规则跳过 ${data.skippedCount} 条`);
        const suffix = hints.length > 0 ? `（${hints.join('，')}）` : '';
        showToast(`已上报 ${data.reportedCount} 条到飞书多维表格${suffix}`);
      }
      await loadAll({ silent: true });
    } catch {
      showToast('上报请求失败', true);
    } finally {
      setReporting(false);
    }
  }

  const bitableMissing = health && !health.bitableConfigured;

  return html`
    <div class="mobile-shell">
      <header class="mobile-header">
        <div class="mobile-brand">
          <span class="brand-mark"><${IconLogo} /></span>
          <span class="mobile-title">待上报飞书</span>
        </div>
        <div class="mobile-header-actions">
          <button
            class="btn icon-btn"
            aria-label="刷新列表"
            title="刷新列表"
            disabled=${refreshing}
            onClick=${() => loadAll()}
          >
            <${IconRefresh} />
          </button>
          <button
            class="btn icon-btn"
            aria-label=${theme === 'dark' ? '切换到白天模式' : '切换到黑暗模式'}
            title=${theme === 'dark' ? '切换到白天模式' : '切换到黑暗模式'}
            onClick=${toggleTheme}
          >
            ${theme === 'dark' ? html`<${IconSun} />` : html`<${IconMoon} />`}
          </button>
          <a class="btn sm" href="/?view=desktop">桌面版</a>
        </div>
      </header>

      <main class="mobile-main">
        ${bitableMissing &&
        html`
          <div class="mobile-banner warn">
            尚未配置飞书多维表格，请前往桌面端「设置」完成配置后再上报。
          </div>
        `}

        <div class="mobile-filter-bar">
          <div class="mobile-filter-top">
            <div class="mobile-tabs" role="tablist">
              <button
                class="mobile-tab ${filterTab === 'todo' ? 'active' : ''}"
                role="tab"
                aria-selected=${filterTab === 'todo'}
                onClick=${() => setFilterTab('todo')}
              >
                待上报 <span class="mobile-tab-count">${todoItems.length}</span>
              </button>
              <button
                class="mobile-tab ${filterTab === 'reported' ? 'active' : ''}"
                role="tab"
                aria-selected=${filterTab === 'reported'}
                onClick=${() => setFilterTab('reported')}
              >
                已上报 <span class="mobile-tab-count">${reportedItems.length}</span>
              </button>
              ${filteredOutDraftItems.length > 0 &&
              html`
                <button
                  class="mobile-tab ${filterTab === 'filtered' ? 'active' : ''}"
                  role="tab"
                  aria-selected=${filterTab === 'filtered'}
                  onClick=${() => setFilterTab('filtered')}
                >
                  白名单外 <span class="mobile-tab-count">${filteredOutDraftItems.length}</span>
                </button>
              `}
            </div>

            <div class="seg-control mobile-range-switch" role="group" aria-label="时间范围">
              <button
                class="seg-btn ${rangeMode === 'recent2d' ? 'active' : ''}"
                aria-pressed=${rangeMode === 'recent2d'}
                onClick=${() => {
                  if (rangeMode !== 'recent2d') {
                    setRefreshing(true);
                    setRangeMode('recent2d');
                  }
                }}
              >
                近两天
              </button>
              <button
                class="seg-btn ${rangeMode === 'all' ? 'active' : ''}"
                aria-pressed=${rangeMode === 'all'}
                onClick=${() => {
                  if (rangeMode !== 'all') {
                    setRefreshing(true);
                    setRangeMode('all');
                  }
                }}
              >
                全部
              </button>
            </div>
          </div>

          ${filterTab === 'todo' &&
          todoItems.length > 0 &&
          html`
            <div class="mobile-select-summary">
              <span class="view-meta">
                已选 <strong style="color:var(--text);">${selectedTodoItems.length}</strong> / ${todoItems.length} 项
              </span>
              <button
                class="inline-link-btn"
                disabled=${bulkBusy}
                onClick=${() => setBatchSelected(todoItems, !allTodoSelected)}
              >
                ${allTodoSelected ? '全不选' : '全选'}
              </button>
            </div>
          `}
        </div>

        ${loading
          ? html`<div class="mobile-empty">正在加载记录...</div>`
          : groupedDays.length === 0
            ? html`
                <div class="mobile-empty">
                  <div class="mobile-empty-title">
                    ${filterTab === 'todo'
                      ? rangeMode === 'recent2d'
                        ? '近两天暂无待上报飞书的记录'
                        : '暂无待上报飞书的记录'
                      : filterTab === 'reported'
                        ? rangeMode === 'recent2d'
                          ? '近两天暂无已上报记录'
                          : '暂无已上报记录'
                        : rangeMode === 'recent2d'
                          ? '近两天暂无白名单外的草稿记录'
                          : '暂无白名单外的草稿记录'}
                  </div>
                  <div class="mobile-empty-sub">
                    ${rangeMode === 'recent2d'
                      ? '当前仅展示今天与昨天的工作记录，可切换到「全部」查看更早记录。'
                      : filterTab === 'todo'
                        ? '所有符合条件的记录都已处理完成，或可刷新同步最新状态。'
                        : '切换上方标签页查看其他状态记录。'}
                  </div>
                  <div class="mobile-empty-actions">
                    ${rangeMode === 'recent2d' &&
                    html`
                      <button
                        class="btn sm primary"
                        disabled=${refreshing}
                        onClick=${() => {
                          setRefreshing(true);
                          setRangeMode('all');
                        }}
                      >
                        查看全部
                      </button>
                    `}
                    <button class="btn sm" onClick=${() => loadAll()} disabled=${refreshing}>
                      <${IconRefresh} />
                      刷新
                    </button>
                  </div>
                </div>
              `
            : html`
                <div class="mobile-list">
                  ${groupedDays.map(({ date, items: dayItems }) => {
                    const weekday = getWeekday(date);
                    const allDaySelected =
                      filterTab === 'todo' &&
                      dayItems.length > 0 &&
                      dayItems.every((i) => Boolean(i.selected));
                    return html`
                      <section class="mobile-date-group" key=${date}>
                        <div class="mobile-date-head">
                          <div class="mobile-date-title">
                            <span class="mono">${date}</span>
                            ${weekday && html`<span class="mobile-weekday">${weekday}</span>`}
                            <span class="mobile-date-count">${dayItems.length} 条</span>
                          </div>
                          ${filterTab === 'todo' &&
                          html`
                            <button
                              class="inline-link-btn"
                              disabled=${bulkBusy}
                              onClick=${() => setBatchSelected(dayItems, !allDaySelected)}
                            >
                              ${allDaySelected ? '取消当天' : '当天全选'}
                            </button>
                          `}
                        </div>

                        <div class="mobile-day-cards">
                          ${dayItems.map((item) => {
                            const cat = getCategoryStyle(item.category);
                            const dotColor = getProjectDotColor(item.project);
                            const isReported = item.status === 'reported';
                            const isFiltered = filterTab === 'filtered';
                            const canToggle = !isReported && !isFiltered;
                            const isChecked = canToggle ? Boolean(item.selected) : isReported;

                            return html`
                              <article
                                class="mobile-item-card ${isChecked && canToggle ? 'selected' : ''} ${isReported ? 'reported' : ''}"
                                key=${item.id}
                              >
                                <label
                                  class="mobile-check-hit ${canToggle ? '' : 'disabled'}"
                                  onClick=${(e) => e.stopPropagation()}
                                  aria-label=${canToggle ? `选择上报 ${item.title}` : isReported ? '已上报' : '白名单外'}
                                >
                                  <input
                                    type="checkbox"
                                    class="tl-check"
                                    checked=${isChecked}
                                    disabled=${!canToggle}
                                    onChange=${(e) => {
                                      if (canToggle) {
                                        toggleSelect(item.id, e.target.checked);
                                      }
                                    }}
                                  />
                                </label>

                                <div
                                  class="mobile-item-body"
                                  role="button"
                                  tabIndex="0"
                                  onClick=${() => setInspectedId(item.id)}
                                  onKeyDown=${(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault();
                                      setInspectedId(item.id);
                                    }
                                  }}
                                >
                                  <div class="mobile-item-meta">
                                    <span class="mobile-time mono">${item.startTime} - ${item.endTime}</span>
                                    <span class="mobile-project-pill">
                                      <span class="mobile-project-dot" style="background:${dotColor};"></span>
                                      ${item.project}
                                    </span>
                                    ${item.category &&
                                    html`
                                      <span
                                        class="mobile-cat-badge"
                                        style="color:${cat.tagColor}; background:${cat.bg}; border-color:${cat.border};"
                                      >
                                        ${item.category}
                                      </span>
                                    `}
                                    ${isReported &&
                                    html`<span class="pill status-reported"><${IconCheck} /> 已上报</span>`}
                                  </div>
                                  <div class="mobile-item-title">${item.title}</div>
                                  ${item.summary &&
                                  html`<div class="mobile-item-summary">${item.summary}</div>`}
                                </div>
                              </article>
                            `;
                          })}
                        </div>
                      </section>
                    `;
                  })}
                </div>
              `}
      </main>

      <footer class="mobile-bottom-bar">
        <div class="mobile-bottom-meta">
          <span>待上报</span>
          <strong>${selectedTodoItems.length}</strong>
          <span>项</span>
        </div>
        <button
          class="btn success mobile-submit-btn"
          disabled=${selectedTodoItems.length === 0 || reporting || Boolean(bitableMissing)}
          onClick=${reportSelected}
        >
          <${IconUpload} />
          ${reporting
            ? '上报中...'
            : `确认上报飞书 (${selectedTodoItems.length})`}
        </button>
      </footer>

      <${ItemInspectorModal}
        item=${inspectedItem}
        isExcluded=${inspectedItem ? excludeSet.has(inspectedItem.project) : false}
        onClose=${() => setInspectedId(null)}
        onPatch=${patchItem}
        onToggleSelect=${toggleSelect}
        onDelete=${deleteItem}
      />

      ${toast &&
      html`<div class="toast mobile-toast ${toast.isError ? 'err' : ''}">${toast.msg}</div>`}
    </div>
  `;
}

render(html`<${MobileApp} />`, document.getElementById('app'));
