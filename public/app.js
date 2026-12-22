import { html, render } from 'htm/preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { GanttView } from './components/GanttView.js';
import { RawStreamView } from './components/RawStreamView.js';
import { WeeklyReviewView } from './components/WeeklyReviewView.js';
import { ReportsHubView } from './components/ReportsHubView.js';
import { TechProfileView } from './components/TechProfileView.js';
import { SettingsView } from './components/SettingsView.js';
import {
  findMatchingWhitelistRule,
  isProjectAllowedForReport,
} from './utils/report-whitelist.js';
import { ItemInspectorModal } from './components/ItemInspectorModal.js';
import { RangeActionModal } from './components/RangeActionModal.js';
import { SyncSplitButton } from './components/SyncSplitButton.js';
import { UnifiedDateBar, getWeekDatesFor } from './components/UnifiedDateBar.js';
import { TimeAllocationPanel } from './components/TimeAllocationPanel.js';
import { getWeekday } from './utils/format.js';
import { isMobileUserAgent } from './utils/device.js';
import {
  IconBan,
  IconCheck,
  IconClose,
  IconGantt,
  IconLogo,
  IconMoon,
  IconPlus,
  IconReport,
  IconReview,
  IconSend,
  IconSettings,
  IconStream,
  IconSun,
  IconTree,
  IconUpload,
} from './utils/icons.js';

function getLocalDateOffsetStr(offsetDays = 0) {
  const now = new Date();
  const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function App() {
  const [theme, setTheme] = useState(() =>
    document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  );
  const [activeTab, setActiveTab] = useState(() => {
    const hash = (window.location.hash || '').replace(/^#/, '');
    return ['gantt', 'review', 'raw', 'reports', 'profile', 'settings'].includes(hash) ? hash : 'gantt';
  });
  const [ganttTwoLine, setGanttTwoLine] = useState(false);
  const [showLegend, setShowLegend] = useState(false);
  const [showAllocation, setShowAllocation] = useState(() => {
    try {
      const saved = localStorage.getItem('worklog-show-alloc');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [allocRefreshToken, setAllocRefreshToken] = useState(0);
  const [datesRefreshToken, setDatesRefreshToken] = useState(0);
  const [selectedGanttId, setSelectedGanttId] = useState(null);
  const [inspectedExternalItem, setInspectedExternalItem] = useState(null);
  const [reportSubTab, setReportSubTab] = useState('daily'); // 'daily' | 'week' | 'month'

  const [dates, setDates] = useState([]);
  const [selectedDate, setSelectedDate] = useState('');
  const [dateMode, setDateMode] = useState('day'); // 'day' | 'week' | 'all'
  const [selectedDateRawCount, setSelectedDateRawCount] = useState(0);
  const [keyword, setKeyword] = useState('');

  const [health, setHealth] = useState(null);
  const [configData, setConfigData] = useState(null);
  const [excludeProjects, setExcludeProjects] = useState([]);
  const [hideExcludedProjects, setHideExcludedProjects] = useState(false);
  const [reportWhitelist, setReportWhitelist] = useState([]);
  const [savingConfig, setSavingConfig] = useState(false);
  const [ctxMenu, setCtxMenu] = useState(null);
  const [rangeModal, setRangeModal] = useState(null);

  const [timelineItems, setTimelineItems] = useState([]);
  const [timelineVersions, setTimelineVersions] = useState([]);
  const [selectedVersion, setSelectedVersion] = useState(null);
  const [activeVersion, setActiveVersion] = useState(null);
  const [latestVersion, setLatestVersion] = useState(null);
  const [rawItems, setRawItems] = useState([]);
  const [reportItems, setReportItems] = useState([]);
  const [weeklyReportsData, setWeeklyReportsData] = useState({ reports: [], availablePeriods: [] });
  const [monthlyReportsData, setMonthlyReportsData] = useState({ reports: [], availablePeriods: [] });
  const [techProfileData, setTechProfileData] = useState(null);

  const [scanBusy, setScanBusy] = useState(false);
  const [analyzeBusy, setAnalyzeBusy] = useState(false);
  const [reportBusy, setReportBusy] = useState(false);
  const [bitableReportBusy, setBitableReportBusy] = useState(false);
  const [periodicBusy, setPeriodicBusy] = useState(false);
  const [techProfileBusy, setTechProfileBusy] = useState(false);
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

  function toggleAllocation() {
    setShowAllocation((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('worklog-show-alloc', String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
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

  function applyConfigResponse(data) {
    if (!data) return;
    setConfigData(data);
    const savedEx = data.excludeProjects || [];
    const savedWhitelist = data.reportWhitelist || [];
    setExcludeProjects(savedEx);
    setHideExcludedProjects(Boolean(data.hideExcludedProjects));
    setReportWhitelist(savedWhitelist);
    if (data.health) setHealth(data.health);

    setTimelineItems((prev) =>
      prev.map((it) =>
        it.status === 'draft'
          ? {
              ...it,
              selected: isProjectAllowedForReport(
                it.project,
                savedWhitelist,
                savedEx,
              ),
            }
          : it,
      ),
    );
  }

  async function loadConfig() {
    try {
      const res = await fetch('/api/config');
      if (!res.ok) return;
      applyConfigResponse(await res.json());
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
      applyConfigResponse(data);
      if (patch && patch.excludeProjects !== undefined) {
        setAllocRefreshToken((t) => t + 1);
        setDatesRefreshToken((t) => t + 1);
      }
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
    setDatesRefreshToken((n) => n + 1);
    try {
      const res = await fetch('/api/dates');
      const data = await res.json();
      const list = data.dates || [];
      setDates(list);
      const preferred =
        data.latestTimelineDate || (list.length > 0 ? list[list.length - 1] : '');
      let resolved = selectedDate;
      if (preferred && (preferLatest || !resolved)) {
        resolved = preferred;
        setSelectedDate(resolved);
      }
      return resolved;
    } catch {
      return selectedDate;
    }
  }

  async function refreshData(
    targetTab = activeTab,
    targetDate = selectedDate,
    targetMode = dateMode,
    targetVersion = selectedVersion,
  ) {
    let q = '';
    if (targetMode === 'week' && targetDate) {
      const wk = getWeekDatesFor(targetDate);
      q = `?startDate=${encodeURIComponent(wk[0])}&endDate=${encodeURIComponent(wk[6])}`;
    } else if (targetMode === 'day' && targetDate) {
      q = `?date=${encodeURIComponent(targetDate)}`;
      if (targetTab === 'gantt' && targetVersion) {
        q += `&version=${encodeURIComponent(String(targetVersion))}`;
      }
    }
    if (targetTab === 'gantt') {
      const res = await fetch(`/api/timeline${q}`);
      const data = await res.json();
      setTimelineItems(data.items || []);
      setSelectedDateRawCount(Number(data.rawCount ?? 0));
      setTimelineVersions(Array.isArray(data.versions) ? data.versions : []);
      setActiveVersion(data.activeVersion ?? null);
      setLatestVersion(data.latestVersion ?? null);
      setAllocRefreshToken((n) => n + 1);
    } else if (targetTab === 'raw') {
      const res = await fetch(`/api/raw${q}`);
      const data = await res.json();
      setRawItems(data.items || []);
    } else if (targetTab === 'reports') {
      const [dailyRes, weekRes, monthRes] = await Promise.all([
        fetch('/api/daily-reports'),
        fetch('/api/periodic-reports?type=week'),
        fetch('/api/periodic-reports?type=month'),
      ]);
      const dailyData = await dailyRes.json().catch(() => ({}));
      const weekData = await weekRes.json().catch(() => ({}));
      const monthData = await monthRes.json().catch(() => ({}));
      setReportItems(dailyData.reports || []);
      setWeeklyReportsData({
        reports: weekData.reports || [],
        availablePeriods: weekData.availablePeriods || [],
      });
      setMonthlyReportsData({
        reports: monthData.reports || [],
        availablePeriods: monthData.availablePeriods || [],
      });
    } else if (targetTab === 'profile') {
      const res = await fetch('/api/tech-profile');
      if (res.ok) {
        setTechProfileData(await res.json());
      }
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
        const activeList =
          Array.isArray(st.analyzeActiveDates) && st.analyzeActiveDates.length > 0
            ? st.analyzeActiveDates.join(', ')
            : st.analyzeCurrentDate || '';
        const concTag = st.analyzeConcurrency > 1 ? ` · ${st.analyzeConcurrency} 并发` : '';
        const dayInfo =
          st.analyzeTotalDays > 0
            ? `${activeList}（${st.analyzeDoneDays}/${st.analyzeTotalDays} 天${concTag}）`
            : `${st.analyzeBlocksCount} 个时间块`;
        setProgress({
          text: `正在按天分析工作时间块 · ${dayInfo}`,
          sub: '保留当前展示版本，完成后自动写入新版本',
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
          setSelectedVersion(null);
          const resolved = await loadDates(false);
          await loadConfig();
          await refreshData(activeTab, resolved, dateMode, null);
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
    pollJobStatus();

    const closeMenus = () => {
      setCtxMenu(null);
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setSelectedGanttId(null);
        setInspectedExternalItem(null);
        setRangeModal(null);
        setCtxMenu(null);
      }
    };

    document.addEventListener('click', closeMenus);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('click', closeMenus);
      document.removeEventListener('keydown', onKeyDown);
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if ((activeTab === 'gantt' || activeTab === 'raw') && dateMode !== 'all' && !selectedDate) {
      return;
    }
    refreshData(activeTab, selectedDate, dateMode);
  }, [activeTab, selectedDate, dateMode]);

  // Keep PC/mobile tabs in sync when switching back to the page
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if ((activeTab === 'gantt' || activeTab === 'raw') && dateMode !== 'all' && !selectedDate) {
        return;
      }
      loadConfig();
      refreshData(activeTab, selectedDate, dateMode, selectedVersion);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [activeTab, selectedDate, dateMode, selectedVersion]);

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

  async function scanLogs({ startDate, endDate, force = false }) {
    setRangeModal(null);
    setScanBusy(true);
    setProgress({
      text: `正在${force ? '重新' : '增量'}扫描 ${startDate} 至 ${endDate}`,
      sub: '完成后立即更新列表',
    });

    try {
      const res = await fetch('/api/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ startDate, endDate, force }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || '扫描失败', true);
        return;
      }
      const deletedHint =
        force && data.deletedRawCount > 0 ? `已清理 ${data.deletedRawCount} 条旧记录，` : '';
      const rangeHint =
        Array.isArray(data.datesFound) && data.datesFound.length > 0
          ? `（${data.datesFound[0]} 至 ${data.datesFound[data.datesFound.length - 1]}）`
          : '';
      showToast(
        `${force ? '重新' : '增量'}扫描完成：${deletedHint}提取 ${data.rawCount} 条，入库 ${data.newRawInserted} 条，待分析 ${data.pendingCount} 块${rangeHint}`,
      );
      const nextDate = await loadDates(false);
      const resolvedDate =
        !selectedDate && Array.isArray(data.datesFound) && data.datesFound.includes(endDate)
          ? endDate
          : nextDate;
      if (resolvedDate && resolvedDate !== selectedDate) {
        setSelectedDate(resolvedDate);
      }
      await loadConfig();
      await refreshData(activeTab, resolvedDate);
    } finally {
      setProgress(null);
      setScanBusy(false);
    }
  }

  async function triggerAnalyze({ startDate, endDate, force = false }) {
    setRangeModal(null);
    setAnalyzeBusy(true);
    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ startDate, endDate, force }),
      });
      const data = await res.json();
      if (!res.ok) {
        setProgress(null);
        showToast(data.error || '启动分析失败', true);
        return;
      }
      showToast(data.message || '已启动分析');
      if (data.started) {
        wasAnalyzeRunningRef.current = true;
        ensurePolling();
      } else {
        setProgress(null);
        await refreshData(activeTab, selectedDate, dateMode);
      }
    } catch {
      setProgress(null);
      showToast('启动分析失败', true);
    } finally {
      setAnalyzeBusy(false);
    }
  }

  async function runSyncAndAnalyze({ startDate, endDate, force = false }) {
    setRangeModal(null);
    setScanBusy(true);
    setProgress({
      text: `步骤 1/2：正在${force ? '重新' : '增量'}扫描 ${startDate} 至 ${endDate}`,
      sub: '扫描完成后将自动衔接分析',
    });

    let shouldAnalyze = false;
    let resolvedDate = selectedDate;
    try {
      const res = await fetch('/api/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ startDate, endDate, force }),
      });
      const data = await res.json();
      if (!res.ok) {
        setProgress(null);
        showToast(data.error || '扫描失败', true);
        return;
      }
      const nextDate = await loadDates(false);
      resolvedDate =
        !selectedDate && Array.isArray(data.datesFound) && data.datesFound.includes(endDate)
          ? endDate
          : nextDate;
      if (resolvedDate && resolvedDate !== selectedDate) {
        setSelectedDate(resolvedDate);
      }
      await loadConfig();

      const pendingCount = Number(data.pendingCount ?? 0);
      if (!force && pendingCount === 0) {
        setProgress(null);
        showToast(
          `扫描完成：提取 ${data.rawCount} 条，入库 ${data.newRawInserted} 条，暂无待分析时间块`,
        );
        await refreshData(activeTab, resolvedDate, dateMode);
        return;
      }

      shouldAnalyze = true;
      setProgress({
        text: `步骤 2/2：已采集 ${data.rawCount} 条，正在启动工作时间块分析`,
        sub: pendingCount > 0 ? `共 ${pendingCount} 个待分析时间块` : '即将开始按天处理',
      });
    } catch {
      setProgress(null);
      showToast('扫描失败', true);
      return;
    } finally {
      setScanBusy(false);
    }

    if (shouldAnalyze) {
      await triggerAnalyze({ startDate, endDate, force });
    }
  }

  const todayStr = getLocalDateOffsetStr(0);
  const quickSyncTargetDate =
    dateMode === 'day' && selectedDate ? selectedDate : todayStr;
  const quickSyncLabel =
    quickSyncTargetDate === todayStr
      ? '同步今日'
      : `同步 ${quickSyncTargetDate.slice(5)}`;

  function quickSyncCurrentDate() {
    runSyncAndAnalyze({
      startDate: quickSyncTargetDate,
      endDate: quickSyncTargetDate,
      force: false,
    });
  }

  function syncRecent7d() {
    runSyncAndAnalyze({
      startDate: getLocalDateOffsetStr(-6),
      endDate: todayStr,
      force: false,
    });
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
      setInspectedExternalItem((prev) =>
        prev && prev.id === id ? { ...prev, ...patch } : prev,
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
      setInspectedExternalItem((prev) => (prev && prev.id === id ? null : prev));
      showToast('已删除节点');
    }
  }

  async function reportSelected() {
    if (bitableReportBusy) return;
    const ids = timelineItems
      .filter(
        (i) =>
          i.selected &&
          i.status === 'draft' &&
          isProjectAllowedForReport(i.project, reportWhitelist, excludeProjects),
      )
      .map((i) => i.id);

    if (ids.length === 0) {
      showToast(
        reportWhitelist.length > 0
          ? '当前没有符合上报白名单的已勾选节点'
          : '当前没有已勾选的待上报节点',
        true,
      );
      return;
    }

    setBitableReportBusy(true);
    try {
      const res = await fetch('/api/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || '上报失败', true);
        refreshData('gantt', selectedDate, dateMode, selectedVersion);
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
      refreshData('gantt', selectedDate, dateMode, selectedVersion);
    } catch {
      showToast('上报请求失败', true);
    } finally {
      setBitableReportBusy(false);
    }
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

  async function pushDailyReportForDate(targetDate) {
    setReportBusy(true);
    setProgress({
      text: `正在推送 ${targetDate || '当天'} 日报到飞书`,
      sub: '直接发送已生成日报，不重新调用 LLM',
    });
    try {
      const res = await fetch('/api/daily-report/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: targetDate }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || '日报推送失败', true);
        return;
      }
      showToast(data.message || '日报推送完成', !data.sent);
      await refreshData('reports', selectedDate);
    } finally {
      setProgress(null);
      setReportBusy(false);
    }
  }

  async function generatePeriodicReport(type, periodKey, notify = false) {
    const label = type === 'week' ? '周报' : '月报';
    setPeriodicBusy(true);
    setProgress({
      text: `正在生成 ${periodKey || ''} ${label}与工作亮点`,
      sub: notify ? '生成后将推送到飞书' : '仅本地保存',
    });
    try {
      const res = await fetch('/api/periodic-reports/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, periodKey, notify }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || `${label}生成失败`, true);
        return;
      }
      showToast(data.message || `${label}处理完成`, !data.hasWorklog);
      await refreshData('reports', selectedDate);
    } finally {
      setProgress(null);
      setPeriodicBusy(false);
    }
  }

  async function pushPeriodicReport(type, periodKey) {
    const label = type === 'week' ? '周报' : '月报';
    setPeriodicBusy(true);
    setProgress({
      text: `正在推送 ${periodKey || ''} ${label}到飞书`,
      sub: '直接发送已保存报告与亮点，不重新调用 LLM',
    });
    try {
      const res = await fetch(
        `/api/periodic-reports/${encodeURIComponent(type)}/${encodeURIComponent(periodKey)}/push`,
        { method: 'POST' },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || `${label}推送失败`, true);
        return;
      }
      showToast(data.message || `${label}推送完成`, !data.sent);
      await refreshData('reports', selectedDate);
    } finally {
      setProgress(null);
      setPeriodicBusy(false);
    }
  }

  async function savePeriodicReportPatch(type, periodKey, patch) {
    try {
      const res = await fetch(
        `/api/periodic-reports/${encodeURIComponent(type)}/${encodeURIComponent(periodKey)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || '保存报告修改失败', true);
        return false;
      }
      const updateBucket = (prev) => ({
        ...prev,
        reports: prev.reports.map((r) => (r.periodKey === periodKey ? data.report : r)),
      });
      if (type === 'week') {
        setWeeklyReportsData(updateBucket);
      } else {
        setMonthlyReportsData(updateBucket);
      }
      showToast('已保存报告修改');
      return true;
    } catch {
      showToast('保存报告修改失败', true);
      return false;
    }
  }

  async function refreshTechProfile(rangeDays) {
    setTechProfileBusy(true);
    setProgress({
      text: '正在提炼个人技术画像与技能树',
      sub: rangeDays ? `统计近 ${rangeDays} 天工作记录` : '全量汇总历史记录与周/月亮点',
    });
    try {
      const res = await fetch('/api/tech-profile/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rangeDays ? { rangeDays } : {}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || '更新技术画像失败', true);
        return;
      }
      setTechProfileData(data);
      if (data.hasData) {
        showToast(`已更新个人技术画像：${data.totalSkills} 项技能`);
      } else {
        showToast('暂无可用工作时间线记录，请先扫描并分析', true);
      }
    } catch {
      showToast('更新技术画像失败', true);
    } finally {
      setProgress(null);
      setTechProfileBusy(false);
    }
  }

  async function copyMarkdown(md, label = '日报 Markdown') {
    await navigator.clipboard.writeText(md || '');
    showToast(`已复制${label}`);
  }

  const kw = keyword.trim().toLowerCase();
  const excludeSet = new Set(excludeProjects);
  const visibleTimeline = timelineItems.filter((i) => !excludeSet.has(i.project));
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
    (i) =>
      i.selected &&
      i.status === 'draft' &&
      isProjectAllowedForReport(i.project, reportWhitelist, excludeProjects),
  ).length;
  const inspectedItem =
    timelineItems.find((i) => i.id === selectedGanttId) || inspectedExternalItem || null;

  const isMobileBrowser = isMobileUserAgent(navigator.userAgent);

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
              class="nav-tab ${activeTab === 'review' ? 'active' : ''}"
              onClick=${() => setActiveTab('review')}
            >
              <${IconReview} />
              每周复盘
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
              报告中心
            </button>
            <button
              class="nav-tab ${activeTab === 'profile' ? 'active' : ''}"
              onClick=${() => setActiveTab('profile')}
            >
              <${IconTree} />
              技术画像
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
          ${isMobileBrowser &&
          html`<a class="btn sm" href="/mobile">上报清单</a>`}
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

          <button
            class="btn icon-btn"
            title=${theme === 'dark' ? '切换到白天模式' : '切换到黑暗模式'}
            aria-label=${theme === 'dark' ? '切换到白天模式' : '切换到黑暗模式'}
            onClick=${toggleTheme}
          >
            ${theme === 'dark' ? html`<${IconSun} />` : html`<${IconMoon} />`}
          </button>

          <${SyncSplitButton}
            label=${quickSyncLabel}
            busy=${scanBusy || analyzeBusy}
            onQuickSync=${quickSyncCurrentDate}
            onOpenModal=${() => setRangeModal({ defaultAction: 'both' })}
          />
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
        ${(activeTab === 'gantt' || activeTab === 'raw') &&
        html`<${UnifiedDateBar}
          scope=${activeTab === 'raw' ? 'all' : 'timeline'}
          selectedDate=${selectedDate}
          dateMode=${dateMode}
          refreshToken=${datesRefreshToken}
          showAllocation=${activeTab === 'gantt' ? showAllocation : undefined}
          onToggleAllocation=${activeTab === 'gantt' ? toggleAllocation : undefined}
          onSelectDate=${(d) => { setSelectedVersion(null); setSelectedDate(d); }}
          onDateModeChange=${(m) => { setSelectedVersion(null); setDateMode(m); }}
          onDatesLoaded=${setDates}
        />`}

        ${activeTab === 'gantt' &&
        showAllocation &&
        html`<${TimeAllocationPanel}
          dateMode=${dateMode}
          selectedDate=${selectedDate}
          excludeProjects=${excludeProjects}
          refreshToken=${allocRefreshToken}
          onSelectDay=${(d) => {
            setSelectedDate(d);
            setDateMode('day');
          }}
          onFilterKeyword=${setKeyword}
        />`}

        ${activeTab === 'gantt' &&
        html`<${GanttView}
          items=${filteredTimeline}
          rawCount=${selectedDateRawCount}
          selectedDate=${selectedDate}
          dateMode=${dateMode}
          weekRangeLabel=${selectedDate ? (() => { const wk = getWeekDatesFor(selectedDate); return `${wk[0].slice(5)} ~ ${wk[6].slice(5)}`; })() : ''}
          twoLine=${ganttTwoLine}
          onToggleTwoLine=${() => setGanttTwoLine((v) => !v)}
          showLegend=${showLegend}
          onToggleLegend=${() => setShowLegend((v) => !v)}
          keyword=${keyword}
          onKeywordChange=${setKeyword}
          selectedId=${selectedGanttId}
          onSelectId=${setSelectedGanttId}
          versions=${timelineVersions}
          activeVersion=${activeVersion}
          latestVersion=${latestVersion}
          onSelectVersion=${(v) => {
            setSelectedVersion(v);
            refreshData('gantt', selectedDate, dateMode, v);
          }}
          excludeProjects=${excludeProjects}
          reportWhitelist=${reportWhitelist}
          onContextMenuProject=${(project, x, y) => setCtxMenu({ project, x, y })}
          onAnalyzeDate=${(d) =>
            triggerAnalyze({ startDate: d, endDate: d, force: false })}
          syncBusy=${scanBusy || analyzeBusy}
          quickSyncLabel=${quickSyncLabel}
          onQuickSync=${quickSyncCurrentDate}
          onOpenSyncModal=${() => setRangeModal({ defaultAction: 'both' })}
          onSync7d=${syncRecent7d}
        />`}

        ${activeTab === 'review' &&
        html`<${WeeklyReviewView}
          onToast=${showToast}
          onCopy=${copyMarkdown}
        />`}

        ${activeTab === 'raw' &&
        html`<${RawStreamView}
          items=${filteredRaw}
          selectedDate=${selectedDate}
          keyword=${keyword}
          onKeywordChange=${setKeyword}
          syncBusy=${scanBusy || analyzeBusy}
          quickSyncLabel=${quickSyncLabel}
          onQuickSync=${quickSyncCurrentDate}
          onOpenSyncModal=${() => setRangeModal({ defaultAction: 'both' })}
          onSync7d=${syncRecent7d}
        />`}

        ${activeTab === 'reports' &&
        html`<${ReportsHubView}
          subTab=${reportSubTab}
          onSubTabChange=${setReportSubTab}
          dailyReports=${reportItems}
          availableDates=${dates}
          preferredDate=${selectedDate}
          dailyBusy=${reportBusy}
          onCopy=${copyMarkdown}
          onGenerateDaily=${generateDailyReportForDate}
          onPushDaily=${pushDailyReportForDate}
          weeklyData=${weeklyReportsData}
          monthlyData=${monthlyReportsData}
          periodicBusy=${periodicBusy}
          onGeneratePeriodic=${generatePeriodicReport}
          onPushPeriodic=${pushPeriodicReport}
          onSavePeriodicPatch=${savePeriodicReportPatch}
          onInspectItem=${(item) => {
            setSelectedGanttId(null);
            setInspectedExternalItem(item);
          }}
          onToast=${showToast}
        />`}

        ${activeTab === 'profile' &&
        html`<${TechProfileView}
          profile=${techProfileData}
          busy=${techProfileBusy}
          onRefresh=${refreshTechProfile}
          onInspectItem=${(item) => {
            setSelectedGanttId(null);
            setInspectedExternalItem(item);
          }}
          onToast=${showToast}
        />`}

        ${activeTab === 'settings' &&
        html`<${SettingsView}
          configData=${configData}
          saving=${savingConfig}
          onSave=${saveConfig}
          onConfigUpdated=${applyConfigResponse}
          onToast=${showToast}
        />`}
      </main>

      ${activeTab === 'gantt' &&
      html`
        <footer class="bottom-dock bottom-dock-actions-only">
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
              disabled=${selectedCount === 0 || bitableReportBusy}
              onClick=${reportSelected}
            >
              <${IconUpload} />
              ${bitableReportBusy ? '上报中...' : '上报多维表'}
            </button>
          </div>
        </footer>
      `}

      <${RangeActionModal}
        open=${Boolean(rangeModal)}
        defaultAction=${rangeModal?.defaultAction || 'both'}
        busy=${scanBusy || analyzeBusy}
        selectedDate=${selectedDate}
        onClose=${() => setRangeModal(null)}
        onConfirm=${({ action, startDate, endDate, force }) => {
          if (action === 'scan') {
            scanLogs({ startDate, endDate, force });
          } else if (action === 'analyze') {
            triggerAnalyze({ startDate, endDate, force });
          } else {
            runSyncAndAnalyze({ startDate, endDate, force });
          }
        }}
      />

      <${ItemInspectorModal}
        item=${inspectedItem}
        isExcluded=${inspectedItem ? excludeSet.has(inspectedItem.project) : false}
        onClose=${() => {
          setSelectedGanttId(null);
          setInspectedExternalItem(null);
        }}
        onPatch=${patchItem}
        onToggleSelect=${toggleSelect}
        onDelete=${deleteItem}
      />

      ${ctxMenu &&
      (() => {
        const proj = ctxMenu.project;
        const isExactWhitelisted = reportWhitelist.includes(proj);
        const matchedRule = isExactWhitelisted
          ? proj
          : findMatchingWhitelistRule(proj, reportWhitelist);

        return html`
          <div
            class="ctx-menu"
            style="left:${ctxMenu.x}px; top:${ctxMenu.y}px;"
            onClick=${(e) => e.stopPropagation()}
          >
            <button
              class="dropdown-item"
              onClick=${() => {
                saveConfig(
                  { excludeProjects: [...excludeProjects, proj] },
                  `已排除项目「${proj}」（不再展示于甘特图，也不参与统计、日报与上报）`,
                );
                setCtxMenu(null);
              }}
            >
              <${IconBan} />
              排除项目「${proj}」
            </button>
            <div class="dropdown-divider"></div>
            ${isExactWhitelisted
              ? html`
                  <button
                    class="dropdown-item"
                    onClick=${() => {
                      const nextWhitelist = reportWhitelist.filter((r) => r !== proj);
                      const msg =
                        nextWhitelist.length === 0
                          ? `已将「${proj}」移出白名单（当前白名单为空，默认允许全部非排除项目上报）`
                          : `已排除「${proj}」上报（已从白名单移出并取消勾选其待上报记录）`;
                      saveConfig({ reportWhitelist: nextWhitelist }, msg);
                      setCtxMenu(null);
                    }}
                  >
                    <${IconClose} />
                    排除上报「${proj}」
                  </button>
                `
              : matchedRule
                ? html`
                    <button
                      class="dropdown-item"
                      disabled
                      title=${`由白名单规则「${matchedRule}」匹配；如需取消上报请在「设置 → 上报过滤」中调整该规则`}
                    >
                      <${IconCheck} />
                      已由白名单允许上报（${matchedRule}）
                    </button>
                  `
                : html`
                    <button
                      class="dropdown-item"
                      onClick=${() => {
                        saveConfig(
                          { reportWhitelist: [...reportWhitelist, proj] },
                          `已加入「${proj}」上报（已加入白名单并同步勾选其待上报记录）`,
                        );
                        setCtxMenu(null);
                      }}
                    >
                      <${IconPlus} />
                      加入上报「${proj}」
                    </button>
                  `}
          </div>
        `;
      })()}

      ${toast &&
      html`<div class="toast ${toast.isError ? 'err' : ''}">${toast.msg}</div>`}
    </div>
  `;
}

render(html`<${App} />`, document.getElementById('app'));
