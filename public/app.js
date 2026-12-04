import { html, render } from 'htm/preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { GanttView } from './components/GanttView.js';
import { TimelineView } from './components/TimelineView.js';
import { RawStreamView } from './components/RawStreamView.js';
import { HistoryReportsView } from './components/HistoryReportsView.js';
import { ReportModal } from './components/ReportModal.js';
import { ItemInspectorModal } from './components/ItemInspectorModal.js';
import { ExcludeConfigModal } from './components/ExcludeConfigModal.js';
import { getWeekday } from './utils/format.js';

function App() {
  const [activeSide, setActiveSide] = useState('B');
  const [bMode, setBMode] = useState('gantt');
  const [ganttTwoLine, setGanttTwoLine] = useState(false);
  const [showLegend, setShowLegend] = useState(false);
  const [selectedGanttId, setSelectedGanttId] = useState(null);

  const [dates, setDates] = useState([]);
  const [selectedDate, setSelectedDate] = useState('');
  const [keyword, setKeyword] = useState('');

  const [health, setHealth] = useState(null);
  const [excludeProjects, setExcludeProjects] = useState([]);
  const [hideExcludedProjects, setHideExcludedProjects] = useState(false);
  const [showExcludeModal, setShowExcludeModal] = useState(false);
  const [ctxMenu, setCtxMenu] = useState(null);

  const [timelineItems, setTimelineItems] = useState([]);
  const [rawItems, setRawItems] = useState([]);
  const [reportItems, setReportItems] = useState([]);
  const [modalReport, setModalReport] = useState(null);

  const [openMenu, setOpenMenu] = useState(null);
  const [scanBusy, setScanBusy] = useState(false);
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

  async function loadHealth() {
    try {
      const res = await fetch('/api/health');
      setHealth(await res.json());
    } catch {
      // Ignore
    }
  }

  async function loadConfig() {
    try {
      const res = await fetch('/api/config');
      const data = await res.json();
      setExcludeProjects(data.excludeProjects || []);
      setHideExcludedProjects(Boolean(data.hideExcludedProjects));
    } catch {
      // Ignore
    }
  }

  async function saveConfig(patch) {
    const res = await fetch('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      showToast('保存过滤配置失败', true);
      return;
    }
    const data = await res.json();
    const saved = data.excludeProjects || [];
    setExcludeProjects(saved);
    setHideExcludedProjects(Boolean(data.hideExcludedProjects));
    const exSet = new Set(saved);
    setTimelineItems((prev) =>
      prev.map((it) =>
        exSet.has(it.project) && it.status === 'draft' ? { ...it, selected: false } : it,
      ),
    );
    showToast('已更新上报过滤配置');
  }

  async function loadDates(preferLatest = false) {
    try {
      const res = await fetch('/api/dates');
      const data = await res.json();
      const list = data.dates || [];
      setDates(list);
      if (preferLatest && list.length > 0) {
        setSelectedDate(list[list.length - 1]);
      } else if (list.length > 0 && !selectedDate) {
        setSelectedDate(list[list.length - 1]);
      }
    } catch {
      // Ignore
    }
  }

  async function refreshData(targetSide = activeSide, targetDate = selectedDate) {
    const q = targetDate ? `?date=${encodeURIComponent(targetDate)}` : '';
    if (targetSide === 'B') {
      const res = await fetch(`/api/timeline${q}`);
      const data = await res.json();
      setTimelineItems(data.items || []);
    } else if (targetSide === 'A') {
      const res = await fetch(`/api/raw${q}`);
      const data = await res.json();
      setRawItems(data.items || []);
    } else {
      const res = await fetch(`/api/daily-reports${q}`);
      const data = await res.json();
      setReportItems(data.reports || []);
    }
  }

  async function pollJobStatus() {
    try {
      const res = await fetch('/api/status');
      const st = await res.json();
      if (st.scanRunning) {
        setProgress({
          text: '🔍 正在扫描本地 Claude Code / Orca / pi / Git 记录...',
          sub: '扫描完成后 A 面将立即更新',
        });
      } else if (st.analyzeRunning) {
        wasAnalyzeRunningRef.current = true;
        const dayInfo =
          st.analyzeTotalDays > 0
            ? `（${st.analyzeCurrentDate || ''} · 已完成 ${st.analyzeDoneDays}/${st.analyzeTotalDays} 天）`
            : `（共 ${st.analyzeBlocksCount} 个时间块）`;
        setProgress({
          text: `🧠 LLM 正在按天异步整理${dayInfo}`,
          sub: '每完成一天会自动落库，结束后通知并刷新 B 面',
        });
      } else {
        if (wasAnalyzeRunningRef.current) {
          wasAnalyzeRunningRef.current = false;
          setProgress(null);
          if (st.lastError) {
            showToast(st.lastMessage || 'LLM 整理失败', true);
          } else {
            showToast(`✅ ${st.lastMessage || 'LLM 异步整理完成'}`);
          }
          await loadDates(false);
          await refreshData();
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
    loadHealth();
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
        setModalReport(null);
        setShowExcludeModal(false);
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
    refreshData(activeSide, selectedDate);
  }, [activeSide, selectedDate]);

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
  }, []);

  useEffect(() => {
    const strip = dateStripRef.current;
    if (strip && dates.length > 0 && selectedDate === dates[dates.length - 1]) {
      strip.scrollLeft = strip.scrollWidth;
    }
  }, [dates]);

  async function scanLogs(mode) {
    setScanBusy(true);
    setProgress({
      text: '🔍 正在扫描 Claude Code / Orca / pi / Git...',
      sub: '0 Token 扫描，完成后立即更新 A 面',
    });
    let payload = {};
    if (mode === '7d') {
      payload = { lookbackHours: 168 };
    } else if (mode === 'today') {
      const now = new Date();
      const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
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
      const skipMsg = data.skippedBlockCount ? `，其中 ${data.skippedBlockCount} 个块已整理` : '';
      showToast(
        `扫描完成（0 Token）：提取 ${data.rawCount} 条原始记录，待分析 ${data.pendingCount} 个块${skipMsg}`,
      );
      await loadDates(true);
      await refreshData();
    } finally {
      setProgress(null);
      setScanBusy(false);
    }
  }

  async function triggerAnalyze(range, force = false) {
    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ range, date: selectedDate, force }),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || '启动失败', true);
      return;
    }
    showToast(data.message || '已触发异步分析');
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
      showToast('已删除');
    }
  }

  async function reportSelected() {
    const res = await fetch('/api/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || '上报失败', true);
      return;
    }
    showToast(`成功上报 ${data.reportedCount} 条到飞书多维表格`);
    refreshData();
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
    showToast(data.message || '已触发推送');
  }

  async function sendDailyReport(targetDate = selectedDate) {
    setProgress({ text: '📝 正在汇总当天节点生成日报...', sub: '请稍候' });
    try {
      const res = await fetch('/api/daily-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: targetDate, notify: true }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || '日报生成失败', true);
        return;
      }
      showToast(data.message || '日报处理完成');
      if (data.report) setModalReport(data.report);
      refreshData();
    } finally {
      setProgress(null);
    }
  }

  async function openSavedDailyReport() {
    const q = selectedDate ? `?date=${encodeURIComponent(selectedDate)}` : '';
    const res = await fetch(`/api/daily-report${q}`);
    const data = await res.json();
    if (!data.report) {
      showToast('该日期尚未生成日报，请先点击「🧠 分析 ▾ → 生成今日日报」', true);
      return;
    }
    setModalReport(data.report);
  }

  async function copyMarkdown(md) {
    await navigator.clipboard.writeText(md || '');
    showToast('已复制日报 Markdown 到剪贴板');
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
  const filteredReports = kw
    ? reportItems.filter((r) => `${r.date} ${r.markdown}`.toLowerCase().includes(kw))
    : reportItems;

  const selectedCount = timelineItems.filter(
    (i) => i.selected && i.status === 'draft' && !excludeSet.has(i.project),
  ).length;
  const inspectedItem = timelineItems.find((i) => i.id === selectedGanttId) || null;

  return html`
    <div class="app-shell">
      <div class="top-bar">
        <header>
          <div class="brand">
            <h1>Worklog Sync · Agent 工作时间轴</h1>
            ${health &&
            html`
              <div class="badges">
                <span class="badge ${health.llmConfigured ? 'ok' : ''}">
                  ${health.llmConfigured ? 'LLM: 已连接' : 'LLM: 本地规则兜底'}
                </span>
                <span class="badge ${health.botConfigured ? 'ok' : ''}">
                  ${health.botConfigured ? '飞书群机器人: 已配置' : '飞书群机器人: 未配置'}
                </span>
                <span class="badge ${health.bitableConfigured ? 'ok' : ''}">
                  ${health.bitableConfigured ? '飞书多维表格: 已配置' : '飞书多维表格: 未配置'}
                </span>
              </div>
            `}
          </div>

          <div class="ab-switch" role="tablist">
            <button
              class="ab-btn ${activeSide === 'B' ? 'active' : ''}"
              onClick=${() => setActiveSide('B')}
            >
              ✨ B面 · 智能时间轴
            </button>
            <button
              class="ab-btn ${activeSide === 'A' ? 'active' : ''}"
              onClick=${() => setActiveSide('A')}
            >
              🧾 A面 · 原始会话流
            </button>
            <button
              class="ab-btn ${activeSide === 'R' ? 'active' : ''}"
              onClick=${() => setActiveSide('R')}
            >
              📅 历史日报
            </button>
          </div>
        </header>

        <div class="toolbar">
          <input
            type="text"
            placeholder="搜索项目或内容..."
            value=${keyword}
            onInput=${(e) => setKeyword(e.target.value)}
            style="min-width:190px;"
          />
          ${activeSide === 'B' &&
          html`
            <div class="sub-switch">
              <button
                class="sub-btn ${bMode === 'gantt' ? 'active' : ''}"
                onClick=${() => setBMode('gantt')}
              >
                📊 甘特图
              </button>
              <button
                class="sub-btn ${bMode === 'list' ? 'active' : ''}"
                onClick=${() => setBMode('list')}
              >
                📜 时间轴
              </button>
            </div>
            ${bMode === 'gantt' &&
            html`
              <button
                class="btn ${showLegend ? 'primary' : ''}"
                onClick=${() => setShowLegend((v) => !v)}
              >
                🎨 ${showLegend ? '隐藏图例' : '图例'}
              </button>
            `}
          `}
          <button class="btn" onClick=${() => setShowExcludeModal(true)}>
            ⚙️ 上报过滤${excludeProjects.length ? ` (${excludeProjects.length})` : ''}
          </button>
          <div style="flex:1;"></div>
          <div class="dropdown">
            <button
              class="btn"
              disabled=${scanBusy}
              onClick=${(e) => {
                e.stopPropagation();
                setOpenMenu(openMenu === 'scan' ? null : 'scan');
              }}
            >
              🔍 扫描 ▾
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
                  扫描 7 天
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
              🧠 分析 ▾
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
                  分析今天（仅增量）
                </button>
                <button
                  class="dropdown-item"
                  onClick=${() => {
                    setOpenMenu(null);
                    triggerAnalyze('today', true);
                  }}
                >
                  🔄 重新分析当天（覆盖草稿）
                </button>
                <button
                  class="dropdown-item"
                  onClick=${() => {
                    setOpenMenu(null);
                    triggerAnalyze('7d', false);
                  }}
                >
                  分析 7 天（仅增量）
                </button>
                <div style="height:1px; background:var(--border); margin:3px 4px;"></div>
                <button
                  class="dropdown-item"
                  onClick=${() => {
                    setOpenMenu(null);
                    sendDailyReport(selectedDate);
                  }}
                >
                  生成今日日报
                </button>
              </div>
            `}
          </div>
          <button class="btn" onClick=${openSavedDailyReport}>📋 查看日报</button>
        </div>

        ${progress &&
        html`
          <div class="progress-banner">
            <div class="progress-head">
              <span>${progress.text}</span>
              <span style="font-size:12px; color:var(--muted);">${progress.sub}</span>
            </div>
            <div class="progress-track"><div class="progress-fill"></div></div>
          </div>
        `}
      </div>

      <main class="main-page">
        ${activeSide === 'B' &&
        (bMode === 'gantt'
          ? html`<${GanttView}
              items=${filteredTimeline}
              twoLine=${ganttTwoLine}
              onToggleTwoLine=${() => setGanttTwoLine((v) => !v)}
              showLegend=${showLegend}
              selectedId=${selectedGanttId}
              onSelectId=${setSelectedGanttId}
              excludeProjects=${excludeProjects}
              onContextMenuProject=${(project, x, y) => setCtxMenu({ project, x, y })}
            />`
          : html`<${TimelineView}
              items=${filteredTimeline}
              onPatch=${patchItem}
              onToggleSelect=${toggleSelect}
              onDelete=${deleteItem}
            />`)}
        ${activeSide === 'A' && html`<${RawStreamView} items=${filteredRaw} />`}
        ${activeSide === 'R' &&
        html`<${HistoryReportsView}
          reports=${filteredReports}
          onCopy=${copyMarkdown}
          onRegenerate=${sendDailyReport}
        />`}
      </main>

      <footer class="bottom-dock">
        <div class="date-strip" ref=${dateStripRef} title="可点击或滚轮横向滚动切换日期（按日期从小到大排列）">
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

        ${activeSide === 'B' &&
        html`
          <div class="bottom-actions">
            <span style="font-size:12.5px; color:var(--muted);">
              已选 <strong style="color:var(--text);">${selectedCount}</strong> 项
            </span>
            <button class="btn" onClick=${() => sendDailyReport(selectedDate)}>
              📝 生成今日日报
            </button>
            <button class="btn" onClick=${notifyBot}>发送待确认提醒</button>
            <button class="btn success" onClick=${reportSelected}>
              上报飞书多维表格
            </button>
          </div>
        `}
      </footer>

      <${ItemInspectorModal}
        item=${inspectedItem}
        isExcluded=${inspectedItem ? excludeSet.has(inspectedItem.project) : false}
        onClose=${() => setSelectedGanttId(null)}
        onPatch=${patchItem}
        onToggleSelect=${toggleSelect}
        onDelete=${deleteItem}
      />

      <${ExcludeConfigModal}
        open=${showExcludeModal}
        excludeProjects=${excludeProjects}
        hideExcludedProjects=${hideExcludedProjects}
        onClose=${() => setShowExcludeModal(false)}
        onSaveConfig=${saveConfig}
      />

      <${ReportModal}
        report=${modalReport}
        onClose=${() => setModalReport(null)}
        onCopy=${copyMarkdown}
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
                    saveConfig({
                      excludeProjects: excludeProjects.filter((p) => p !== ctxMenu.project),
                    });
                    setCtxMenu(null);
                  }}
                >
                  ✅ 恢复上报「${ctxMenu.project}」
                </button>
              `
            : html`
                <button
                  class="dropdown-item"
                  onClick=${() => {
                    saveConfig({
                      excludeProjects: [...excludeProjects, ctxMenu.project],
                    });
                    setCtxMenu(null);
                  }}
                >
                  🚫 排除上报「${ctxMenu.project}」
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
