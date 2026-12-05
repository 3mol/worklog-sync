import { html, render } from 'htm/preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { GanttView } from './components/GanttView.js';
import { RawStreamView } from './components/RawStreamView.js';
import { HistoryReportsView } from './components/HistoryReportsView.js';
import { SettingsView } from './components/SettingsView.js';
import { ItemInspectorModal } from './components/ItemInspectorModal.js';
import { getWeekday } from './utils/format.js';
import {
  IconAnalyze,
  IconBan,
  IconCheck,
  IconChevronDown,
  IconGantt,
  IconLogo,
  IconReport,
  IconScan,
  IconSend,
  IconSettings,
  IconStream,
  IconUpload,
} from './utils/icons.js';

function App() {
  const [activeTab, setActiveTab] = useState('gantt');
  const [ganttTwoLine, setGanttTwoLine] = useState(false);
  const [showLegend, setShowLegend] = useState(false);
  const [selectedGanttId, setSelectedGanttId] = useState(null);

  const [dates, setDates] = useState([]);
  const [selectedDate, setSelectedDate] = useState('');
  const [selectedDateRawCount, setSelectedDateRawCount] = useState(0);
  const [keyword, setKeyword] = useState('');

  const [health, setHealth] = useState(null);
  const [configData, setConfigData] = useState(null);
  const [excludeProjects, setExcludeProjects] = useState([]);
  const [hideExcludedProjects, setHideExcludedProjects] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [ctxMenu, setCtxMenu] = useState(null);

  const [timelineItems, setTimelineItems] = useState([]);
  const [rawItems, setRawItems] = useState([]);
  const [reportItems, setReportItems] = useState([]);

  const [openMenu, setOpenMenu] = useState(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [reportBusy, setReportBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [toast, setToast] = useState(null);

  const dateStripRef = useRef(null);
  const pollTimerRef = useRef(null);
  const wasAnalyzeRunningRef = useRef(false);
  const toastTimerRef = useRef(null);

  function showToast(msg, isError = false) {
    setToast({ msg, isError });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3500);
  }

  async function loadConfig() {
    try {
      const res = await fetch('/api/config');
      if (!res.ok) return;
      const data = await res.json();
      setConfigData(data);
      setExcludeProjects(data.excludeProjects || []);
      setHideExcludedProjects(Boolean(data.hideExcludedProjects));
      if (data.health) setHealth(data.health);
    } catch {
      // Ignore
    }
  }

  async function saveConfig(patch, successMsg = '配置已保存并立即生效') {
    setSavingConfig(true);
    try {
      const res = await fetch('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || '保存配置失败', true);
        return false;
      }
      setConfigData(data);
      const savedEx = data.excludeProjects || [];
      setExcludeProjects(savedEx);
      setHideExcludedProjects(Boolean(data.hideExcludedProjects));
      if (data.health) setHealth(data.health);

      const exSet = new Set(savedEx);
      setTimelineItems((prev) =>
        prev.map((it) =>
          exSet.has(it.project) && it.status === 'draft'
            ? { ...it, selected: false }
            : it,
        ),
      );
      showToast(successMsg);
      return true;
    } catch {
      showToast('保存配置失败', true);
      return false;
    } finally {
      setSavingConfig(false);
    }
  }

  async function loadDates(preferLatest = false) {
    try {
      const res = await fetch('/api/dates');
      const data = await res.json();
      const list = data.dates || [];
      setDates(list);
      let resolved = selectedDate;
      if (list.length > 0 && (preferLatest || !resolved)) {
        resolved = list[list.length - 1];
        setSelectedDate(resolved);
      }
      return resolved;
    } catch {
      return selectedDate;
    }
  }

  async function refreshData(targetTab = activeTab, targetDate = selectedDate) {
    const q = targetDate ? `?date=${encodeURIComponent(targetDate)}` : '';
    if (targetTab === 'gantt') {
      const res = await fetch(`/api/timeline${q}`);
      const data = await res.json();
      setTimelineItems(data.items || []);
      setSelectedDateRawCount(Number(data.rawCount ?? 0));
    } else if (targetTab === 'raw') {
      const res = await fetch(`/api/raw${q}`);
      const data = await res.json();
      setRawItems(data.items || []);
    } else if (targetTab === 'reports') {
      const res = await fetch('/api/daily-reports');
      const data = await res.json();
      setReportItems(data.reports || []);
    } else if (targetTab === 'settings') {
      await loadConfig();
    }
  }

  async function pollJobStatus() {
    try {
      const res = await fetch('/api/status');
      const st = await res.json();
      if (st.scanRunning) {
        setProgress({
          text: '正在扫描本地会话与 Git 提交记录',
          sub: '完成后自动刷新记录',
        });
      } else if (st.analyzeRunning) {
        wasAnalyzeRunningRef.current = true;
        const dayInfo =
          st.analyzeTotalDays > 0
            ? `${st.analyzeCurrentDate || ''}（${st.analyzeDoneDays}/${st.analyzeTotalDays} 天）`
            : `${st.analyzeBlocksCount} 个时间块`;
        setProgress({
          text: `正在按天分析工作时间块 · ${dayInfo}`,
          sub: '每天分析完成后会自动保存',
        });
      } else {
        if (wasAnalyzeRunningRef.current) {
          wasAnalyzeRunningRef.current = false;
          setProgress(null);
          if (st.lastError) {
            showToast(st.lastMessage || '分析失败', true);
          } else {
            showToast(st.lastMessage || '分析完成');
          }
          const resolved = await loadDates(false);
          await loadConfig();
          await refreshData(activeTab, resolved);
        } else {
          setProgress(null);
        }
        if (pollTimerRef.current) {
          clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
      }
    } catch {
      // Ignore transient poll errors
    }
  }

  function ensurePolling() {
    if (pollTimerRef.current) return;
    pollTimerRef.current = setInterval(pollJobStatus, 1500);
    pollJobStatus();
  }

  useEffect(() => {
    loadConfig();
    loadDates(true);
    pollJobStatus();

    const closeAll = () => {
      setOpenMenu(null);
      setCtxMenu(null);
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setSelectedGanttId(null);
        setOpenMenu(null);
        setCtxMenu(null);
      }
    };

    document.addEventListener('click', closeAll);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('click', closeAll);
      document.removeEventListener('keydown', onKeyDown);
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, []);

  useEffect(() => {
    refreshData(activeTab, selectedDate);
  }, [activeTab, selectedDate]);

  useEffect(() => {
    const strip = dateStripRef.current;
    if (!strip) return;
    const onWheel = (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        strip.scrollLeft += e.deltaY;
      }
    };
    strip.addEventListener('wheel', onWheel, { passive: false });
    return () => strip.removeEventListener('wheel', onWheel);
  }, [activeTab]);

  useEffect(() => {
    const strip = dateStripRef.current;
    if (!strip || dates.length === 0) return;
    const activeBtn = strip.querySelector('.date-pill.active');
    if (activeBtn) {
      activeBtn.scrollIntoView({ behavior: 'auto', inline: 'nearest', block: 'nearest' });
    }
  }, [dates, selectedDate, activeTab]);

  async function scanLogs(mode) {
    setScanBusy(true);
    setProgress({
      text: '正在扫描 Claude Code / Orca / Pi / Git 记录',
      sub: '完成后立即更新列表',
    });
    let payload = {};
    if (mode === '7d') {
      payload = { lookbackDays: 7 };
    } else if (mode === '30d') {
      payload = { lookbackDays: 30 };
    } else if (mode === 'today') {
      const now = new Date();
      const startOfDay = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
      ).getTime();
      const hours = Math.max(1, Math.ceil((Date.now() - startOfDay) / 3600000));
      payload = { lookbackHours: hours };
    }

    try {
      const res = await fetch('/api/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || '扫描失败', true);
        return;
      }
      const rangeHint =
        Array.isArray(data.datesFound) && data.datesFound.length > 0
          ? `（${data.datesFound[0]} 至 ${data.datesFound[data.datesFound.length - 1]}）`
          : '';
      showToast(
        `扫描完成：提取 ${data.rawCount} 条，新增 ${data.newRawInserted} 条，待分析 ${data.pendingCount} 块${rangeHint}`,
      );
      const nextDate = await loadDates(true);
      await loadConfig();
      await refreshData(activeTab, nextDate);
    } finally {
      setProgress(null);
      setScanBusy(false);
    }
  }

  async function triggerAnalyze(range, force = false, explicitDate) {
    const targetDate = explicitDate !== undefined ? explicitDate : selectedDate;
    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ range, date: targetDate, force }),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || '启动分析失败', true);
      return;
    }
    showToast(data.message || '已启动分析');
    if (data.started) {
      wasAnalyzeRunningRef.current = true;
      ensurePolling();
    }
  }

  async function patchItem(id, patch) {
    const res = await fetch(`/api/timeline/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      showToast('保存失败', true);
    } else {
      setTimelineItems((prev) =>
        prev.map((it) => (it.id === id ? { ...it, ...patch } : it)),
      );
      showToast('已保存修改');
    }
  }

  async function toggleSelect(id, selected) {
    await patchItem(id, { selected });
  }

  async function deleteItem(id) {
    const res = await fetch(`/api/timeline/${id}`, { method: 'DELETE' });
    if (res.ok) {
      setTimelineItems((prev) => prev.filter((it) => it.id !== id));
      if (selectedGanttId === id) setSelectedGanttId(null);
      showToast('已删除节点');
    }
  }

  async function reportSelected() {
    const exSet = new Set(excludeProjects);
    const ids = timelineItems
      .filter((i) => i.selected && i.status === 'draft' && !exSet.has(i.project))
      .map((i) => i.id);

    if (ids.length === 0) {
      showToast('当前没有已勾选的待上报节点', true);
      return;
    }

    const res = await fetch('/api/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || '上报失败', true);
      return;
    }
    showToast(`已上报 ${data.reportedCount} 条到飞书多维表格`);
    refreshData('gantt', selectedDate);
  }

  async function notifyBot() {
    const res = await fetch('/api/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: selectedDate }),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || '推送失败', true);
      return;
    }
    showToast(data.message || '已发送飞书提醒');
  }

  async function generateDailyReportForDate(targetDate, notify = true) {
    setReportBusy(true);
    setProgress({
      text: `正在生成 ${targetDate || '当天'} 工作日报`,
      sub: notify ? '生成后将推送到飞书' : '仅本地保存',
    });
    try {
      const res = await fetch('/api/daily-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: targetDate, notify }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || '日报生成失败', true);
        return;
      }
      showToast(data.message || '日报处理完成', !data.hasWorklog);
      await loadDates(false);
      await refreshData('reports', selectedDate);
    } finally {
      setProgress(null);
      setReportBusy(false);
    }
  }

  async function copyMarkdown(md) {
    await navigator.clipboard.writeText(md || '');
    showToast('已复制日报 Markdown');
  }

  const kw = keyword.trim().toLowerCase();
  const excludeSet = new Set(excludeProjects);
  const visibleTimeline = hideExcludedProjects
    ? timelineItems.filter((i) => !excludeSet.has(i.project))
    : timelineItems;
  const filteredTimeline = kw
    ? visibleTimeline.filter((i) =>
        `${i.project} ${i.title} ${i.summary} ${i.category}`.toLowerCase().includes(kw),
      )
    : visibleTimeline;
  const filteredRaw = kw
    ? rawItems.filter((i) =>
        `${i.project} ${i.source} ${i.userPrompt}`.toLowerCase().includes(kw),
      )
    : rawItems;

  const selectedCount = timelineItems.filter(
    (i) => i.selected && i.status === 'draft' && !excludeSet.has(i.project),
  ).length;
  const inspectedItem = timelineItems.find((i) => i.id === selectedGanttId) || null;
  const targetDayLabel = selectedDate ? selectedDate.slice(5) : '今天';

  return html`
    <div class="app-shell">
      <header class="top-header">
        <div class="header-left">
          <div class="brand">
            <span class="brand-mark"><${IconLogo} /></span>
            <span>Worklog Sync</span>
          </div>

          <nav class="top-nav" role="tablist">
            <button
              class="nav-tab ${activeTab === 'gantt' ? 'active' : ''}"
              onClick=${() => setActiveTab('gantt')}
            >
              <${IconGantt} />
              甘特图
            </button>
            <button
              class="nav-tab ${activeTab === 'raw' ? 'active' : ''}"
              onClick=${() => setActiveTab('raw')}
            >
              <${IconStream} />
              原始记录
            </button>
            <button
              class="nav-tab ${activeTab === 'reports' ? 'active' : ''}"
              onClick=${() => setActiveTab('reports')}
            >
              <${IconReport} />
              历史日报
            </button>
            <button
              class="nav-tab ${activeTab === 'settings' ? 'active' : ''}"
              onClick=${() => setActiveTab('settings')}
            >
              <${IconSettings} />
              设置
            </button>
          </nav>
        </div>

        <div class="header-right">
          ${health &&
          html`
            <div class="status-pills">
              <button
                class="status-pill ${health.llmConfigured ? 'ok' : ''}"
                title="点击前往模型配置"
                onClick=${() => setActiveTab('settings')}
              >
                <span class="status-dot"></span>
                LLM
              </button>
              <button
                class="status-pill ${health.botConfigured ? 'ok' : ''}"
                title="点击前往飞书机器人配置"
                onClick=${() => setActiveTab('settings')}
              >
                <span class="status-dot"></span>
                机器人
              </button>
              <button
                class="status-pill ${health.bitableConfigured ? 'ok' : ''}"
                title="点击前往多维表格配置"
                onClick=${() => setActiveTab('settings')}
              >
                <span class="status-dot"></span>
                多维表
              </button>
            </div>
          `}

          <div class="dropdown">
            <button
              class="btn"
              disabled=${scanBusy}
              onClick=${(e) => {
                e.stopPropagation();
                setOpenMenu(openMenu === 'scan' ? null : 'scan');
              }}
            >
              <${IconScan} />
              扫描
              <${IconChevronDown} />
            </button>
            ${openMenu === 'scan' &&
            html`
              <div class="dropdown-menu">
                <button
                  class="dropdown-item"
                  onClick=${() => {
                    setOpenMenu(null);
                    scanLogs('today');
                  }}
                >
                  扫描今天
                </button>
                <button
                  class="dropdown-item"
                  onClick=${() => {
                    setOpenMenu(null);
                    scanLogs('7d');
                  }}
                >
                  扫描近 7 天
                </button>
                <button
                  class="dropdown-item"
                  onClick=${() => {
                    setOpenMenu(null);
                    scanLogs('30d');
                  }}
                >
                  扫描近 30 天
                </button>
              </div>
            `}
          </div>

          <div class="dropdown">
            <button
              class="btn primary"
              onClick=${(e) => {
                e.stopPropagation();
                setOpenMenu(openMenu === 'analyze' ? null : 'analyze');
              }}
            >
              <${IconAnalyze} />
              分析
              <${IconChevronDown} />
            </button>
            ${openMenu === 'analyze' &&
            html`
              <div class="dropdown-menu">
                <button
                  class="dropdown-item"
                  onClick=${() => {
                    setOpenMenu(null);
                    triggerAnalyze('today', false);
                  }}
                >
                  增量分析 ${targetDayLabel}
                </button>
                <button
                  class="dropdown-item"
                  onClick=${() => {
                    setOpenMenu(null);
                    triggerAnalyze('today', true);
                  }}
                >
                  重跑 ${targetDayLabel} 草稿
                </button>
                <div class="dropdown-divider"></div>
                <button
                  class="dropdown-item"
                  onClick=${() => {
                    setOpenMenu(null);
                    triggerAnalyze('7d', false);
                  }}
                >
                  增量分析近 7 天
                </button>
                <button
                  class="dropdown-item"
                  onClick=${() => {
                    setOpenMenu(null);
                    triggerAnalyze('30d', false);
                  }}
                >
                  增量分析近 30 天
                </button>
              </div>
            `}
          </div>
        </div>
      </header>

      ${progress &&
      html`
        <div class="progress-strip">
          <div class="progress-head">
            <span>${progress.text}</span>
            <span class="progress-sub">${progress.sub}</span>
          </div>
          <div class="progress-track"><div class="progress-fill"></div></div>
        </div>
      `}

      <main class="main-page">
        ${activeTab === 'gantt' &&
        html`<${GanttView}
          items=${filteredTimeline}
          rawCount=${selectedDateRawCount}
          selectedDate=${selectedDate}
          twoLine=${ganttTwoLine}
          onToggleTwoLine=${() => setGanttTwoLine((v) => !v)}
          showLegend=${showLegend}
          onToggleLegend=${() => setShowLegend((v) => !v)}
          keyword=${keyword}
          onKeywordChange=${setKeyword}
          selectedId=${selectedGanttId}
          onSelectId=${setSelectedGanttId}
          excludeProjects=${excludeProjects}
          onContextMenuProject=${(project, x, y) => setCtxMenu({ project, x, y })}
          onAnalyzeDate=${(d) => triggerAnalyze('today', false, d)}
          onScan7d=${() => scanLogs('7d')}
        />`}

        ${activeTab === 'raw' &&
        html`<${RawStreamView}
          items=${filteredRaw}
          selectedDate=${selectedDate}
          keyword=${keyword}
          onKeywordChange=${setKeyword}
          onScan7d=${() => scanLogs('7d')}
        />`}

        ${activeTab === 'reports' &&
        html`<${HistoryReportsView}
          reports=${reportItems}
          availableDates=${dates}
          preferredDate=${selectedDate}
          busy=${reportBusy}
          onCopy=${copyMarkdown}
          onGenerate=${generateDailyReportForDate}
        />`}

        ${activeTab === 'settings' &&
        html`<${SettingsView}
          configData=${configData}
          saving=${savingConfig}
          onSave=${saveConfig}
        />`}
      </main>

      ${(activeTab === 'gantt' || activeTab === 'raw') &&
      html`
        <footer class="bottom-dock">
          <div class="date-strip" ref=${dateStripRef}>
            <button
              class="date-pill ${selectedDate === '' ? 'active' : ''}"
              onClick=${() => setSelectedDate('')}
            >
              全部日期
            </button>
            ${dates.map(
              (d) => html`
                <button
                  key=${d}
                  class="date-pill ${selectedDate === d ? 'active' : ''}"
                  onClick=${() => setSelectedDate(d)}
                >
                  ${d.slice(5)} ${getWeekday(d)}
                </button>
              `,
            )}
          </div>

          ${activeTab === 'gantt' &&
          html`
            <div class="bottom-actions">
              <span class="view-meta">
                已选 <strong style="color:var(--text);">${selectedCount}</strong> 项
              </span>
              <button class="btn" onClick=${notifyBot}>
                <${IconSend} />
                飞书提醒
              </button>
              <button
                class="btn success"
                disabled=${selectedCount === 0}
                onClick=${reportSelected}
              >
                <${IconUpload} />
                上报多维表
              </button>
            </div>
          `}
        </footer>
      `}

      <${ItemInspectorModal}
        item=${inspectedItem}
        isExcluded=${inspectedItem ? excludeSet.has(inspectedItem.project) : false}
        onClose=${() => setSelectedGanttId(null)}
        onPatch=${patchItem}
        onToggleSelect=${toggleSelect}
        onDelete=${deleteItem}
      />

      ${ctxMenu &&
      html`
        <div
          class="ctx-menu"
          style="left:${ctxMenu.x}px; top:${ctxMenu.y}px;"
          onClick=${(e) => e.stopPropagation()}
        >
          ${excludeSet.has(ctxMenu.project)
            ? html`
                <button
                  class="dropdown-item"
                  onClick=${() => {
                    saveConfig(
                      {
                        excludeProjects: excludeProjects.filter(
                          (p) => p !== ctxMenu.project,
                        ),
                      },
                      `已恢复「${ctxMenu.project}」上报`,
                    );
                    setCtxMenu(null);
                  }}
                >
                  <${IconCheck} />
                  恢复上报「${ctxMenu.project}」
                </button>
              `
            : html`
                <button
                  class="dropdown-item"
                  onClick=${() => {
                    saveConfig(
                      { excludeProjects: [...excludeProjects, ctxMenu.project] },
                      `已排除「${ctxMenu.project}」上报`,
                    );
                    setCtxMenu(null);
                  }}
                >
                  <${IconBan} />
                  排除上报「${ctxMenu.project}」
                </button>
              `}
        </div>
      `}

      ${toast &&
      html`<div class="toast ${toast.isError ? 'err' : ''}">${toast.msg}</div>`}
    </div>
  `;
}

render(html`<${App} />`, document.getElementById('app'));
