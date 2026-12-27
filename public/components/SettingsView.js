import { html } from 'htm/preact';
import { useEffect, useState } from 'preact/hooks';
import { BitableCreateModal } from './BitableCreateModal.js';
import { BitableGrantModal } from './BitableGrantModal.js';
import { LogsPanel } from './LogsPanel.js';
import { IconClose, IconExternalLink, IconPlus, IconRotate } from '../utils/icons.js';
import {
  classifyWhitelistRule,
  isProjectAllowedForReport,
  validateWhitelistRule,
} from '../utils/report-whitelist.js';

const SECTIONS = [
  { id: 'filters', label: '上报过滤' },
  { id: 'scanners', label: '数据采集' },
  { id: 'llm', label: 'LLM 模型' },
  { id: 'feishu', label: '飞书集成' },
  { id: 'cron', label: '定时任务' },
  { id: 'tokens', label: 'Token 消耗' },
  { id: 'logs', label: '运行日志' },
];

const OPERATION_LABELS = {
  timeline_analyze: '时间线分析',
  daily_report: '每日日报',
  weekly_report: '每周周报',
  monthly_report: '每月月报',
  tech_profile: '个人技术画像',
  review_suggest: '周复盘选题',
  review_draft: '周复盘草稿',
};

const WHITELIST_KIND_LABELS = {
  exact: '精确',
  wildcard: '通配',
  regex: '正则',
};

function formatTokens(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num)) return '0';
  return num.toLocaleString('zh-CN');
}

function formatTs(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  const pad = (x) => String(x).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function splitListText(text) {
  return String(text || '')
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function buildDraft(configData) {
  const s = configData?.settings || {};
  return {
    excludeProjects: [...(configData?.excludeProjects || [])],
    hideExcludedProjects: Boolean(configData?.hideExcludedProjects),
    reportWhitelist: [...(configData?.reportWhitelist || [])],
    webUiUrl: s.webUiUrl ?? 'http://localhost:3456',
    claudeHistoryPath: s.claudeHistoryPath ?? '',
    claudeProjectsDir: s.claudeProjectsDir ?? '',
    orcaConfigDir: s.orcaConfigDir ?? '',
    piSessionsDir: s.piSessionsDir ?? '',
    gitScanDirsText: (s.gitScanDirs || []).join('\n'),
    gitAuthorsText: (s.gitAuthors || []).join(', '),
    blockGapMinutes: String(s.blockGapMinutes ?? 30),
    openaiBaseUrl: s.openaiBaseUrl ?? 'https://api.openai.com/v1',
    openaiModel: s.openaiModel ?? 'gpt-4o-mini',
    analyzeConcurrency: String(s.analyzeConcurrency ?? 2),
    feishuAppId: s.feishuAppId ?? '',
    feishuBitableAppToken: s.feishuBitableAppToken ?? '',
    feishuBitableTableId: s.feishuBitableTableId ?? '',
    cronSchedule: s.cronSchedule ?? '*/30 * * * *',
    cronScanAnalyze: Boolean(s.cronScanAnalyze),
    cronScanNotify: Boolean(s.cronScanNotify),
    dailyReportCron: s.dailyReportCron ?? '30 18 * * *',
    reviewReminderEnabled: Boolean(s.reviewReminderEnabled),
    reviewReminderCron: s.reviewReminderCron ?? '20 9 * * 1-5',
    weeklyReportCron: s.weeklyReportCron ?? 'off',
    monthlyReportCron: s.monthlyReportCron ?? 'off',
    openaiApiKey: '',
    feishuWebhookUrl: '',
    feishuWebhookSecret: '',
    feishuAppSecret: '',
  };
}

function ToggleRow({ title, desc, checked, onChange }) {
  return html`
    <label class="toggle-row">
      <div>
        <div class="toggle-row-title">${title}</div>
        ${desc && html`<div class="toggle-row-desc">${desc}</div>`}
      </div>
      <span class="switch">
        <input
          type="checkbox"
          checked=${checked}
          onChange=${(e) => onChange(e.target.checked)}
        />
        <span class="switch-slider"></span>
      </span>
    </label>
  `;
}

function SecretField({
  label,
  hint,
  value,
  secretInfo,
  markedClear,
  placeholder,
  onInput,
  onToggleClear,
}) {
  const isConfigured = Boolean(secretInfo?.configured);
  let badgeText = '未配置';
  if (markedClear) {
    badgeText = '保存后清空';
  } else if (isConfigured) {
    badgeText = `已配置 ${secretInfo.masked}`;
  }

  return html`
    <div class="form-field">
      <div class="form-label">
        <span>${label}</span>
        <span class="secret-badge">${badgeText}</span>
      </div>
      <div class="secret-row">
        <input
          type="password"
          autocomplete="off"
          value=${value}
          placeholder=${isConfigured ? '输入新值覆盖，留空保持原配置' : placeholder || '未配置'}
          onInput=${(e) => onInput(e.target.value)}
        />
        ${(isConfigured || markedClear) &&
        html`
          <button type="button" class="btn sm" onClick=${onToggleClear}>
            ${markedClear ? '撤销清空' : '清空'}
          </button>
        `}
      </div>
      ${hint && html`<span class="form-hint">${hint}</span>`}
    </div>
  `;
}

export function SettingsView({
  configData,
  saving,
  onSave,
  onConfigUpdated,
  onToast,
}) {
  const [section, setSection] = useState('filters');
  const [draft, setDraft] = useState(() => buildDraft(configData));
  const [clearedSecrets, setClearedSecrets] = useState([]);
  const [newProjectInput, setNewProjectInput] = useState('');
  const [newWhitelistInput, setNewWhitelistInput] = useState('');
  const [showBitableModal, setShowBitableModal] = useState(false);
  const [showGrantModal, setShowGrantModal] = useState(false);
  const [bitableBusy, setBitableBusy] = useState(false);
  const [bitableResult, setBitableResult] = useState(null);
  const [tokenStats, setTokenStats] = useState(null);
  const [tokenLoading, setTokenLoading] = useState(false);
  const [detectedAgentsOverride, setDetectedAgentsOverride] = useState(null);
  const [detectingAgents, setDetectingAgents] = useState(false);

  const loadTokenStats = async () => {
    setTokenLoading(true);
    try {
      const res = await fetch('/api/token-usage?days=30&limit=30');
      if (res.ok) {
        setTokenStats(await res.json());
      }
    } catch {
      // Ignore
    } finally {
      setTokenLoading(false);
    }
  };

  useEffect(() => {
    if (section === 'tokens') {
      loadTokenStats();
    }
  }, [section]);

  useEffect(() => {
    setDraft(buildDraft(configData));
    setClearedSecrets([]);
    setDetectedAgentsOverride(null);
  }, [configData]);

  if (!configData) {
    return html`<div class="empty-state"><p>正在加载配置...</p></div>`;
  }

  const base = buildDraft(configData);
  const secrets = configData.secrets || {};
  const detectedAgents = detectedAgentsOverride || configData.detectedAgents || {};
  const knownProjects = configData.knownProjects || [];

  const handleRefreshDetect = async () => {
    if (detectingAgents) return;
    setDetectingAgents(true);
    try {
      const res = await fetch('/api/config');
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onToast?.(data.error || '重新检测目录失败', true);
        return;
      }
      if (data.detectedAgents) {
        setDetectedAgentsOverride(data.detectedAgents);
      }
      onToast?.('已重新检测本地 Agent 目录');
    } catch {
      onToast?.('重新检测目录失败', true);
    } finally {
      setDetectingAgents(false);
    }
  };

  const resetAllAgentPathsToAuto = () => {
    setDraft((prev) => ({
      ...prev,
      claudeHistoryPath: '',
      claudeProjectsDir: '',
      orcaConfigDir: '',
      piSessionsDir: '',
    }));
  };

  const renderAgentPathField = (key, label) => {
    const val = draft[key] ?? '';
    const trimmed = val.trim();
    const info = detectedAgents[key] || {};
    const savedTrimmed = (base[key] ?? '').trim();

    let badgeText = '自动检测';
    let badgeTone = 'muted';
    if (trimmed) {
      if (trimmed !== savedTrimmed) {
        badgeText = '自定义（待保存）';
        badgeTone = 'warn';
      } else if (info.exists) {
        badgeText = '自定义 · 已存在';
        badgeTone = 'ok';
      } else {
        badgeText = '自定义 · 路径不存在';
        badgeTone = 'warn';
      }
    } else if (info.detected) {
      badgeText = '自动 · 已发现';
      badgeTone = 'ok';
    } else {
      badgeText = '自动 · 未找到';
      badgeTone = 'muted';
    }

    const placeholderText = info.detectedPath
      ? `自动检测：${info.detectedPath}`
      : '留空自动检测';

    return html`
      <div class="form-field">
        <div class="form-label">
          <span>${label}</span>
          <span class="detect-badge ${badgeTone}">${badgeText}</span>
        </div>
        <div class="secret-row">
          <input
            type="text"
            value=${val}
            placeholder=${placeholderText}
            onInput=${(e) => updateField(key, e.target.value)}
          />
          ${trimmed &&
          html`
            <button
              type="button"
              class="btn sm"
              title="清空并恢复自动检测"
              onClick=${() => updateField(key, '')}
            >
              自动
            </button>
          `}
        </div>
        ${!trimmed &&
        info.detectedPath &&
        html`
          <span class="form-hint">
            当前解析路径：<code>${info.detectedPath}</code>
          </span>
        `}
      </div>
    `;
  };
  const hasAppCredentials = Boolean(
    draft.feishuAppId.trim() &&
      (draft.feishuAppSecret.trim() ||
        (secrets.feishuAppSecret?.configured &&
          !clearedSecrets.includes('feishuAppSecret'))),
  );

  const openCreateBitableModal = () => {
    if (!hasAppCredentials) {
      onToast?.('请先填写 App ID 和 App Secret', true);
      return;
    }
    setShowBitableModal(true);
  };

  const openGrantBitableModal = () => {
    if (!hasAppCredentials || !draft.feishuBitableAppToken.trim()) {
      onToast?.('请先填写 App ID、App Secret 和 Bitable App Token', true);
      return;
    }
    setShowGrantModal(true);
  };

  const handleCreateBitable = async (modalParams) => {
    setBitableBusy(true);
    try {
      const res = await fetch('/api/feishu/bitable/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: draft.feishuAppId.trim() || undefined,
          appSecret: draft.feishuAppSecret.trim() || undefined,
          ...modalParams,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onToast?.(data.error || '自动创建多维表格失败', true);
        return;
      }
      if (data.config) {
        onConfigUpdated?.(data.config);
      }
      setBitableResult({
        title: `已创建「${data.appName} / ${data.tableName}」`,
        url: data.url,
        appToken: data.appToken,
        tableId: data.tableId,
        permission: data.permission || {},
      });
      setShowBitableModal(false);
      onToast?.(
        data.permission?.warnings?.length
          ? '多维表格已创建并回填配置，权限授予有提醒请查看下方详情'
          : '已自动创建多维表格并回填配置',
        Boolean(data.permission?.warnings?.length),
      );
    } catch {
      onToast?.('自动创建多维表格失败', true);
    } finally {
      setBitableBusy(false);
    }
  };

  const handleGrantPermission = async (modalParams) => {
    setBitableBusy(true);
    try {
      const res = await fetch('/api/feishu/bitable/grant-permission', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: draft.feishuAppId.trim() || undefined,
          appSecret: draft.feishuAppSecret.trim() || undefined,
          appToken: draft.feishuBitableAppToken.trim() || undefined,
          ...modalParams,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onToast?.(data.error || '补偿授权失败', true);
        return;
      }
      setBitableResult({
        title: '多维表格权限更新结果',
        url: data.url,
        appToken: data.appToken,
        tableId: draft.feishuBitableTableId.trim() || undefined,
        permission: {
          memberGranted: data.memberGranted,
          memberId: data.memberId,
          memberType: data.memberType,
          ownerTransferred: data.ownerTransferred,
          tenantEditGranted: data.tenantEditGranted,
          warnings: data.warnings || [],
        },
      });
      setShowGrantModal(false);
      const grantedAny =
        data.memberGranted || data.tenantEditGranted || data.ownerTransferred;
      const hasWarnings = Boolean(data.warnings?.length);
      onToast?.(
        grantedAny && !hasWarnings
          ? '补偿授权成功'
          : grantedAny
            ? '部分授权完成，请查看下方提醒详情'
            : '补偿授权未能生效，请查看下方原因与建议',
        !grantedAny || hasWarnings,
      );
    } catch {
      onToast?.('补偿授权请求失败', true);
    } finally {
      setBitableBusy(false);
    }
  };

  const handleInitBitableFields = async () => {
    setBitableBusy(true);
    try {
      const res = await fetch('/api/feishu/bitable/init-fields', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: draft.feishuAppId.trim() || undefined,
          appSecret: draft.feishuAppSecret.trim() || undefined,
          appToken: draft.feishuBitableAppToken.trim() || undefined,
          tableId: draft.feishuBitableTableId.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onToast?.(data.error || '补齐字段失败', true);
        return;
      }
      const created = data.createdFields || [];
      onToast?.(
        created.length > 0
          ? `已新增字段：${created.join('、')}`
          : '7 个工作日志字段均已存在，无需补齐',
      );
    } catch {
      onToast?.('补齐字段失败', true);
    } finally {
      setBitableBusy(false);
    }
  };

  const updateField = (key, val) => {
    setDraft((prev) => ({ ...prev, [key]: val }));
  };

  const updateSecret = (key, val) => {
    setDraft((prev) => ({ ...prev, [key]: val }));
    if (val.trim()) {
      setClearedSecrets((prev) => prev.filter((k) => k !== key));
    }
  };

  const toggleClearSecret = (key) => {
    setClearedSecrets((prev) => {
      if (prev.includes(key)) {
        return prev.filter((k) => k !== key);
      }
      setDraft((d) => ({ ...d, [key]: '' }));
      return [...prev, key];
    });
  };

  const toggleExcludeProject = (name) => {
    const clean = name.trim();
    if (!clean) return;
    setDraft((prev) => {
      const exists = prev.excludeProjects.includes(clean);
      return {
        ...prev,
        excludeProjects: exists
          ? prev.excludeProjects.filter((p) => p !== clean)
          : [...prev.excludeProjects, clean],
      };
    });
  };

  const addExcludeProject = () => {
    const clean = newProjectInput.trim();
    if (!clean) return;
    if (!draft.excludeProjects.includes(clean)) {
      updateField('excludeProjects', [...draft.excludeProjects, clean]);
    }
    setNewProjectInput('');
  };

  const addWhitelistRule = (explicitRule) => {
    const raw = typeof explicitRule === 'string' ? explicitRule : newWhitelistInput;
    const clean = raw.trim();
    if (!clean) return;
    const check = validateWhitelistRule(clean);
    if (!check.valid) {
      onToast?.(check.error || '白名单规则格式无效', true);
      return;
    }
    if (!draft.reportWhitelist.includes(clean)) {
      updateField('reportWhitelist', [...draft.reportWhitelist, clean]);
    }
    if (typeof explicitRule !== 'string') {
      setNewWhitelistInput('');
    }
  };

  const removeWhitelistRule = (rule) => {
    updateField(
      'reportWhitelist',
      draft.reportWhitelist.filter((r) => r !== rule),
    );
  };

  const dirty =
    JSON.stringify(draft) !== JSON.stringify(base) || clearedSecrets.length > 0;

  const handleReset = () => {
    setDraft(buildDraft(configData));
    setClearedSecrets([]);
  };

  const handleSave = async () => {
    if (!dirty || saving) return;
    const settingsPayload = {
      webUiUrl: draft.webUiUrl.trim(),
      claudeHistoryPath: draft.claudeHistoryPath.trim(),
      claudeProjectsDir: draft.claudeProjectsDir.trim(),
      orcaConfigDir: draft.orcaConfigDir.trim(),
      piSessionsDir: draft.piSessionsDir.trim(),
      gitScanDirs: splitListText(draft.gitScanDirsText),
      gitAuthors: splitListText(draft.gitAuthorsText),
      blockGapMinutes: Number(draft.blockGapMinutes),
      openaiBaseUrl: draft.openaiBaseUrl.trim(),
      openaiModel: draft.openaiModel.trim(),
      analyzeConcurrency: Number(draft.analyzeConcurrency),
      feishuAppId: draft.feishuAppId.trim(),
      feishuBitableAppToken: draft.feishuBitableAppToken.trim(),
      feishuBitableTableId: draft.feishuBitableTableId.trim(),
      cronSchedule: draft.cronSchedule.trim(),
      cronScanAnalyze: draft.cronScanAnalyze,
      cronScanNotify: draft.cronScanNotify,
      dailyReportCron: draft.dailyReportCron.trim(),
      reviewReminderEnabled: draft.reviewReminderEnabled,
      reviewReminderCron: draft.reviewReminderCron.trim(),
      weeklyReportCron: draft.weeklyReportCron.trim(),
      monthlyReportCron: draft.monthlyReportCron.trim(),
    };

    if (draft.openaiApiKey.trim()) {
      settingsPayload.openaiApiKey = draft.openaiApiKey.trim();
    }
    if (draft.feishuWebhookUrl.trim()) {
      settingsPayload.feishuWebhookUrl = draft.feishuWebhookUrl.trim();
    }
    if (draft.feishuWebhookSecret.trim()) {
      settingsPayload.feishuWebhookSecret = draft.feishuWebhookSecret.trim();
    }
    if (draft.feishuAppSecret.trim()) {
      settingsPayload.feishuAppSecret = draft.feishuAppSecret.trim();
    }

    await onSave({
      excludeProjects: draft.excludeProjects,
      hideExcludedProjects: draft.hideExcludedProjects,
      reportWhitelist: draft.reportWhitelist,
      settings: settingsPayload,
      clearedSecrets,
    });
  };

  return html`
    <div class="settings-layout">
      <nav class="settings-nav" aria-label="设置分类">
        ${SECTIONS.map(
          (sec) => html`
            <button
              key=${sec.id}
              class="settings-nav-btn ${section === sec.id ? 'active' : ''}"
              onClick=${() => setSection(sec.id)}
            >
              ${sec.label}
            </button>
          `,
        )}
      </nav>

      <div class="settings-main">
        <div class="settings-scroll">
          ${section === 'filters' &&
          html`
            <div class="settings-section">
              <div>
                <h2 class="settings-section-title">上报过滤</h2>
                <p class="settings-section-desc">
                  全集先按「排除项目」彻底过滤（不展示于甘特图，也不参与耗时统计、日报、周复盘与上报）；甘特图再按「上报白名单」过滤得到飞书多维表格待上报列表，增删白名单会自动同步草稿勾选状态。
                </p>
              </div>

              <div class="form-field">
                <label class="form-label">
                  <span>上报白名单</span>
                  <span class="secret-badge">
                    ${draft.reportWhitelist.length === 0
                      ? '未启用（允许全部非排除项目）'
                      : `已启用 ${draft.reportWhitelist.length} 条规则`}
                  </span>
                </label>
                <div style="display:flex; gap:8px;">
                  <input
                    type="text"
                    placeholder="输入精确项目名、通配符或正则，如 team-*、/^work-.+/i"
                    value=${newWhitelistInput}
                    onInput=${(e) => setNewWhitelistInput(e.target.value)}
                    onKeyDown=${(e) => {
                      if (e.key === 'Enter') addWhitelistRule();
                    }}
                    style="flex:1;"
                  />
                  <button type="button" class="btn" onClick=${() => addWhitelistRule()}>
                    <${IconPlus} />
                    添加
                  </button>
                </div>
                <span class="form-hint">
                  留空表示不限制。配置后，仅匹配白名单且未在下方排除列表中的项目才允许上报飞书多维表格；支持精确匹配（<code>my-app</code>）、通配符（<code>team-*</code>）与正则表达式（<code>^proj-.*</code> 或 <code>/^proj-.+/i</code>）。
                </span>
              </div>

              <div class="form-field">
                <label class="form-label">
                  <span>当前白名单规则 (${draft.reportWhitelist.length})</span>
                </label>
                <div class="chip-list">
                  ${draft.reportWhitelist.length === 0
                    ? html`<span class="form-hint">暂无白名单规则（默认允许上报所有非排除项目）</span>`
                    : draft.reportWhitelist.map((rule) => {
                        const kind = classifyWhitelistRule(rule);
                        return html`
                          <span class="whitelist-chip" key=${rule}>
                            <span class="rule-kind-tag">${WHITELIST_KIND_LABELS[kind]}</span>
                            <span>${rule}</span>
                            <button
                              type="button"
                              title="移出"
                              onClick=${() => removeWhitelistRule(rule)}
                            >
                              <${IconClose} />
                            </button>
                          </span>
                        `;
                      })}
                </div>
              </div>

              ${knownProjects.length > 0 &&
              draft.reportWhitelist.length > 0 &&
              html`
                <div class="form-field">
                  <label class="form-label">
                    <span>
                      已扫描项目白名单预览（${knownProjects.filter((p) =>
                        isProjectAllowedForReport(p, draft.reportWhitelist, draft.excludeProjects),
                      ).length}
                      / ${knownProjects.length} 个允许上报，点击未匹配项可快速加入）
                    </span>
                  </label>
                  <div class="chip-list">
                    ${knownProjects.map((p) => {
                      const allowed = isProjectAllowedForReport(
                        p,
                        draft.reportWhitelist,
                        draft.excludeProjects,
                      );
                      return html`
                        <button
                          key=${p}
                          type="button"
                          class="project-pick-chip ${allowed ? 'whitelisted' : ''}"
                          title=${allowed ? '允许上报到飞书多维表格' : '点击将该精确项目名加入白名单'}
                          onClick=${() => {
                            if (!allowed) addWhitelistRule(p);
                          }}
                        >
                          <span>${p}</span>
                        </button>
                      `;
                    })}
                  </div>
                </div>
              `}

              <div class="settings-subsection-divider"></div>

              <div class="form-field">
                <label class="form-label">
                  <span>排除项目</span>
                  <span class="secret-badge">彻底隐藏（甘特图 / 统计 / 日报 / 周复盘 / 上报均排除）</span>
                </label>
                <div style="display:flex; gap:8px;">
                  <input
                    type="text"
                    placeholder="输入项目名称，如 dotfiles"
                    value=${newProjectInput}
                    onInput=${(e) => setNewProjectInput(e.target.value)}
                    onKeyDown=${(e) => {
                      if (e.key === 'Enter') addExcludeProject();
                    }}
                    style="flex:1;"
                  />
                  <button type="button" class="btn" onClick=${addExcludeProject}>
                    <${IconPlus} />
                    添加
                  </button>
                </div>
              </div>

              <div class="form-field">
                <label class="form-label">
                  <span>当前已排除 (${draft.excludeProjects.length})</span>
                </label>
                <div class="chip-list">
                  ${draft.excludeProjects.length === 0
                    ? html`<span class="form-hint">暂无排除项目</span>`
                    : draft.excludeProjects.map(
                        (p) => html`
                          <span class="exclude-chip" key=${p}>
                            <span>${p}</span>
                            <button
                              type="button"
                              title="移出"
                              onClick=${() => toggleExcludeProject(p)}
                            >
                              <${IconClose} />
                            </button>
                          </span>
                        `,
                      )}
                </div>
              </div>

              ${knownProjects.length > 0 &&
              html`
                <div class="form-field">
                  <label class="form-label">
                    <span>已扫描到的项目（点击切换排除状态）</span>
                  </label>
                  <div class="chip-list">
                    ${knownProjects.map((p) => {
                      const excluded = draft.excludeProjects.includes(p);
                      return html`
                        <button
                          key=${p}
                          type="button"
                          class="project-pick-chip ${excluded ? 'excluded' : ''}"
                          onClick=${() => toggleExcludeProject(p)}
                        >
                          <span>${p}</span>
                        </button>
                      `;
                    })}
                  </div>
                </div>
              `}
            </div>
          `}

          ${section === 'scanners' &&
          html`
            <div class="settings-section">
              <div>
                <h2 class="settings-section-title">数据采集</h2>
                <p class="settings-section-desc">
                  留空时自动跨平台探测本地 Claude Code、Orca 与 Pi 目录；也可在下方输入框填写自定义路径（支持 ~/ 与 ~\\）手动覆盖。
                </p>
              </div>

              <div class="detect-summary-card">
                <div class="detect-summary-pills">
                  ${[
                    {
                      name: 'Claude Code',
                      ok: Boolean(
                        detectedAgents.claudeHistoryPath?.exists ||
                          detectedAgents.claudeProjectsDir?.exists,
                      ),
                    },
                    {
                      name: 'Orca',
                      ok: Boolean(detectedAgents.orcaConfigDir?.exists),
                    },
                    {
                      name: 'Pi',
                      ok: Boolean(detectedAgents.piSessionsDir?.exists),
                    },
                  ].map(
                    (item) => html`
                      <span
                        key=${item.name}
                        class="detect-pill ${item.ok ? 'ok' : 'muted'}"
                      >
                        <span class="detect-dot"></span>
                        ${item.name}: ${item.ok ? '已检测到' : '未检测到'}
                      </span>
                    `,
                  )}
                </div>
                <div class="detect-summary-actions">
                  ${(draft.claudeHistoryPath.trim() ||
                    draft.claudeProjectsDir.trim() ||
                    draft.orcaConfigDir.trim() ||
                    draft.piSessionsDir.trim()) &&
                  html`
                    <button
                      type="button"
                      class="btn sm"
                      onClick=${resetAllAgentPathsToAuto}
                    >
                      全部恢复自动
                    </button>
                  `}
                  <button
                    type="button"
                    class="btn sm"
                    disabled=${detectingAgents}
                    onClick=${handleRefreshDetect}
                  >
                    <${IconRotate} />
                    ${detectingAgents ? '检测中...' : '重新检测'}
                  </button>
                </div>
              </div>

              <div class="form-grid">
                ${renderAgentPathField('claudeHistoryPath', 'Claude History 文件')}
                ${renderAgentPathField('claudeProjectsDir', 'Claude Projects 目录')}
                ${renderAgentPathField('orcaConfigDir', 'Orca 配置目录')}
                ${renderAgentPathField('piSessionsDir', 'Pi 会话目录')}
              </div>

              <div class="form-field">
                <label class="form-label">Git 扫描根目录</label>
                <textarea
                  rows="3"
                  placeholder="每行一个目录，如 ~/IdeaProjects"
                  value=${draft.gitScanDirsText}
                  onInput=${(e) => updateField('gitScanDirsText', e.target.value)}
                />
                <span class="form-hint">每行或用英文逗号分隔多个目录，留空则不扫描 Git</span>
              </div>

              <div class="form-grid">
                <div class="form-field">
                  <label class="form-label">Git 作者过滤</label>
                  <input
                    type="text"
                    placeholder="多个用逗号分隔，留空匹配全部"
                    value=${draft.gitAuthorsText}
                    onInput=${(e) => updateField('gitAuthorsText', e.target.value)}
                  />
                </div>
                <div class="form-field">
                  <label class="form-label">会话聚合间隔（分钟）</label>
                  <input
                    type="number"
                    min="1"
                    max="480"
                    value=${draft.blockGapMinutes}
                    onInput=${(e) => updateField('blockGapMinutes', e.target.value)}
                  />
                </div>
              </div>
            </div>
          `}

          ${section === 'llm' &&
          html`
            <div class="settings-section">
              <div>
                <h2 class="settings-section-title">LLM 模型</h2>
                <p class="settings-section-desc">
                  用于工作时间块提炼与每日日报生成，未配置 API Key 时回退到本地规则整理。
                </p>
              </div>

              <div class="form-field">
                <label class="form-label">API Base URL</label>
                <input
                  type="text"
                  value=${draft.openaiBaseUrl}
                  onInput=${(e) => updateField('openaiBaseUrl', e.target.value)}
                />
              </div>

              <div class="form-field">
                <label class="form-label">模型名称</label>
                <input
                  type="text"
                  value=${draft.openaiModel}
                  onInput=${(e) => updateField('openaiModel', e.target.value)}
                />
              </div>

              <${SecretField}
                label="API Key"
                value=${draft.openaiApiKey}
                secretInfo=${secrets.openaiApiKey}
                markedClear=${clearedSecrets.includes('openaiApiKey')}
                placeholder="sk-..."
                onInput=${(v) => updateSecret('openaiApiKey', v)}
                onToggleClear=${() => toggleClearSecret('openaiApiKey')}
              />

              <div class="form-field">
                <label class="form-label">多天并发分析数（线程数）</label>
                <input
                  type="number"
                  min="1"
                  max="10"
                  value=${draft.analyzeConcurrency}
                  onInput=${(e) => updateField('analyzeConcurrency', e.target.value)}
                />
                <span class="form-hint">
                  分析或重新分析多天记录时的并发任务数（1–10，默认 2）；数值越大速度越快，但需注意模型 API 速率限制。
                </span>
              </div>
            </div>
          `}

          ${section === 'feishu' &&
          html`
            <div class="settings-section">
              <div>
                <h2 class="settings-section-title">飞书集成</h2>
                <p class="settings-section-desc">
                  配置群机器人 Webhook 与飞书多维表格写入凭据，保存后立即生效。
                </p>
              </div>

              <div class="form-field">
                <label class="form-label">Web UI 访问地址</label>
                <input
                  type="text"
                  value=${draft.webUiUrl}
                  onInput=${(e) => updateField('webUiUrl', e.target.value)}
                />
                <span class="form-hint">用于飞书消息卡片内的跳转按钮链接</span>
              </div>

              <${SecretField}
                label="群机器人 Webhook URL"
                value=${draft.feishuWebhookUrl}
                secretInfo=${secrets.feishuWebhookUrl}
                markedClear=${clearedSecrets.includes('feishuWebhookUrl')}
                placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                onInput=${(v) => updateSecret('feishuWebhookUrl', v)}
                onToggleClear=${() => toggleClearSecret('feishuWebhookUrl')}
              />

              <${SecretField}
                label="群机器人签名密钥"
                value=${draft.feishuWebhookSecret}
                secretInfo=${secrets.feishuWebhookSecret}
                markedClear=${clearedSecrets.includes('feishuWebhookSecret')}
                placeholder="可选，未开启签名校验可留空"
                onInput=${(v) => updateSecret('feishuWebhookSecret', v)}
                onToggleClear=${() => toggleClearSecret('feishuWebhookSecret')}
              />

              <div class="form-grid">
                <div class="form-field">
                  <label class="form-label">多维表格 App ID</label>
                  <input
                    type="text"
                    value=${draft.feishuAppId}
                    onInput=${(e) => updateField('feishuAppId', e.target.value)}
                  />
                </div>
                <${SecretField}
                  label="多维表格 App Secret"
                  value=${draft.feishuAppSecret}
                  secretInfo=${secrets.feishuAppSecret}
                  markedClear=${clearedSecrets.includes('feishuAppSecret')}
                  onInput=${(v) => updateSecret('feishuAppSecret', v)}
                  onToggleClear=${() => toggleClearSecret('feishuAppSecret')}
                />
                <div class="form-field">
                  <label class="form-label">Bitable App Token</label>
                  <input
                    type="text"
                    value=${draft.feishuBitableAppToken}
                    onInput=${(e) => updateField('feishuBitableAppToken', e.target.value)}
                  />
                </div>
                <div class="form-field">
                  <label class="form-label">Bitable Table ID</label>
                  <input
                    type="text"
                    value=${draft.feishuBitableTableId}
                    onInput=${(e) => updateField('feishuBitableTableId', e.target.value)}
                  />
                </div>
              </div>

              <div class="action-card">
                <div class="action-card-head">
                  <div>
                    <div class="action-card-title">多维表格自动化</div>
                    <div class="action-card-desc">
                      自动创建表格并初始化 7 个工作日志字段，或为已有表格补齐缺失列
                    </div>
                  </div>
                  <div style="display:flex; gap:8px; flex-wrap:wrap;">
                    <button
                      type="button"
                      class="btn sm"
                      disabled=${bitableBusy}
                      onClick=${openGrantBitableModal}
                    >
                      补偿授权
                    </button>
                    <button
                      type="button"
                      class="btn sm"
                      disabled=${bitableBusy}
                      onClick=${handleInitBitableFields}
                    >
                      补齐当前表字段
                    </button>
                    <button
                      type="button"
                      class="btn primary sm"
                      disabled=${bitableBusy}
                      onClick=${openCreateBitableModal}
                    >
                      自动创建多维表格
                    </button>
                  </div>
                </div>

                ${bitableResult &&
                html`
                  <div
                    class="result-banner ${bitableResult.permission?.warnings?.length ? 'warn' : ''}"
                  >
                    <div class="result-banner-title">
                      <span>${bitableResult.title}</span>
                      ${bitableResult.url &&
                      html`
                        <a
                          href=${bitableResult.url}
                          target="_blank"
                          rel="noopener"
                        >
                          打开多维表格
                          <${IconExternalLink} />
                        </a>
                      `}
                    </div>
                    <div style="font-family:var(--font-mono); font-size:12px; color:var(--text-secondary);">
                      App Token: ${bitableResult.appToken}
                      ${bitableResult.tableId ? ` · Table ID: ${bitableResult.tableId}` : ''}
                    </div>
                    ${(bitableResult.permission?.memberGranted ||
                      bitableResult.permission?.ownerTransferred ||
                      bitableResult.permission?.tenantEditGranted) &&
                    html`
                      <div style="font-size:12px; color:var(--text-secondary);">
                        ${[
                          bitableResult.permission?.memberGranted
                            ? `已向 ${bitableResult.permission.memberId} 授予可管理/可编辑权限`
                            : '',
                          bitableResult.permission?.ownerTransferred
                            ? '已转移文档所有者'
                            : '',
                          bitableResult.permission?.tenantEditGranted
                            ? '已开启组织内链接可编辑'
                            : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    `}
                    ${(bitableResult.permission?.warnings || []).map(
                      (w, idx) => html`
                        <div key=${idx} style="font-size:12px; color:var(--amber-text);">
                          ${w}
                        </div>
                      `,
                    )}
                  </div>
                `}
              </div>
            </div>
          `}

          ${section === 'cron' &&
          html`
            <div class="settings-section">
              <div>
                <h2 class="settings-section-title">定时任务</h2>
                <p class="settings-section-desc">
                  保存后将自动重载后台 Cron 调度器并立即生效，无需重启服务。
                </p>
              </div>

              <div class="form-grid">
                <div class="form-field">
                  <label class="form-label">定时增量扫描 Cron</label>
                  <input
                    type="text"
                    placeholder="*/30 * * * * 或 off"
                    value=${draft.cronSchedule}
                    onInput=${(e) => updateField('cronSchedule', e.target.value)}
                  />
                  <span class="form-hint">填 off 或留空表示关闭</span>
                </div>
                <div class="form-field">
                  <label class="form-label">每日日报 Cron（支持多时间点）</label>
                  <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
                    <input
                      type="text"
                      style="flex:1; min-width:180px;"
                      placeholder="0 9 * * *; 30 18 * * * 或 off"
                      value=${draft.dailyReportCron}
                      onInput=${(e) => updateField('dailyReportCron', e.target.value)}
                    />
                    <button
                      type="button"
                      class="btn btn-xs"
                      onClick=${() => updateField('dailyReportCron', '0 9 * * *; 30 18 * * *')}
                    >
                      09:00 + 18:30
                    </button>
                    <button
                      type="button"
                      class="btn btn-xs"
                      onClick=${() => updateField('dailyReportCron', '30 18 * * *')}
                    >
                      仅 18:30
                    </button>
                  </div>
                  <span class="form-hint">可用分号 ; 分隔多个 Cron；每次仅汇总上一时间点至今的新增内容，有内容才推送飞书</span>
                </div>
                <div class="form-field">
                  <label class="form-label">每周周报 Cron（可选）</label>
                  <input
                    type="text"
                    placeholder="off 或 0 18 * * 5"
                    value=${draft.weeklyReportCron}
                    onInput=${(e) => updateField('weeklyReportCron', e.target.value)}
                  />
                  <span class="form-hint">默认 off；例如 0 18 * * 5 表示每周五 18:00 推送</span>
                </div>
                <div class="form-field">
                  <label class="form-label">每月月报 Cron（可选）</label>
                  <input
                    type="text"
                    placeholder="off 或 0 18 28-31 * *"
                    value=${draft.monthlyReportCron}
                    onInput=${(e) => updateField('monthlyReportCron', e.target.value)}
                  />
                  <span class="form-hint">默认 off；填 0 18 28-31 * * 会在每月最后一天 18:00 自动触发</span>
                </div>
              </div>

              <${ToggleRow}
                title="定时扫描时同步执行 LLM 整理"
                desc="关闭时仅做本地采集，不消耗 Token"
                checked=${draft.cronScanAnalyze}
                onChange=${(v) => updateField('cronScanAnalyze', v)}
              />

              <${ToggleRow}
                title="定时扫描完成后推送飞书提醒"
                desc="需同时开启同步 LLM 整理并配置群机器人"
                checked=${draft.cronScanNotify}
                onChange=${(v) => updateField('cronScanNotify', v)}
              />

              <div class="settings-divider"></div>

              <div>
                <h3 class="settings-sub-title">每周轻量化复盘 · 寄生时间提醒</h3>
                <p class="settings-section-desc">
                  将每日 20 分钟复盘绑定在固定场景（如早上刚到工位或午休后）。周末自动静默放空，当日已完成或达 5 分钟保底时不再重复打扰。
                </p>
              </div>

              <${ToggleRow}
                title="开启工作日飞书复盘提醒"
                desc="需配置飞书群机器人 Webhook；点击卡片直达每周复盘工作台"
                checked=${draft.reviewReminderEnabled}
                onChange=${(v) => updateField('reviewReminderEnabled', v)}
              />

              <div class="form-field">
                <label class="form-label">复盘提醒 Cron（仅工作日生效）</label>
                <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
                  <input
                    type="text"
                    style="flex:1; min-width:180px;"
                    placeholder="20 9 * * 1-5 或 off"
                    value=${draft.reviewReminderCron}
                    onInput=${(e) => updateField('reviewReminderCron', e.target.value)}
                  />
                  <button
                    type="button"
                    class="btn btn-xs"
                    onClick=${() => updateField('reviewReminderCron', '20 9 * * 1-5')}
                  >
                    工作日 09:20
                  </button>
                  <button
                    type="button"
                    class="btn btn-xs"
                    onClick=${() => updateField('reviewReminderCron', '45 13 * * 1-5')}
                  >
                    工作日 13:45
                  </button>
                  <button
                    type="button"
                    class="btn btn-xs"
                    onClick=${async () => {
                      try {
                        const res = await fetch('/api/reviews/remind', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ forceWeekend: true }),
                        });
                        const data = await res.json().catch(() => ({}));
                        if (!res.ok) {
                          onToast?.(data.error || '发送测试提醒失败', true);
                        } else {
                          onToast?.(data.message || '已发送测试提醒', !data.sent);
                        }
                      } catch {
                        onToast?.('发送测试提醒失败', true);
                      }
                    }}
                  >
                    发送测试卡片
                  </button>
                </div>
                <span class="form-hint">默认 20 9 * * 1-5（周一至周五 09:20）</span>
              </div>
            </div>
          `}

          ${section === 'tokens' &&
          html`
            <div class="settings-section">
              <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px;">
                <div>
                  <h2 class="settings-section-title">Token 消耗统计</h2>
                  <p class="settings-section-desc">
                    自动记录时间线分析、每日日报与周复盘助手的全部 LLM Token 消耗情况。
                  </p>
                </div>
                <button
                  type="button"
                  class="btn sm"
                  disabled=${tokenLoading}
                  onClick=${loadTokenStats}
                >
                  <${IconRotate} />
                  ${tokenLoading ? '刷新中...' : '刷新'}
                </button>
              </div>

              ${!tokenStats
                ? html`<div class="form-hint">${tokenLoading ? '正在加载 Token 统计...' : '暂无数据'}</div>`
                : html`
                    <div class="token-kpi-grid">
                      <div class="token-kpi-card">
                        <div class="token-kpi-label">今日消耗</div>
                        <div class="token-kpi-value">${formatTokens(tokenStats.summary.todayTokens)}</div>
                      </div>
                      <div class="token-kpi-card">
                        <div class="token-kpi-label">近 7 天</div>
                        <div class="token-kpi-value">${formatTokens(tokenStats.summary.last7dTokens)}</div>
                      </div>
                      <div class="token-kpi-card">
                        <div class="token-kpi-label">近 30 天</div>
                        <div class="token-kpi-value">${formatTokens(tokenStats.summary.last30dTokens)}</div>
                      </div>
                      <div class="token-kpi-card">
                        <div class="token-kpi-label">累计总消耗（${tokenStats.summary.callCount} 次调用）</div>
                        <div class="token-kpi-value">${formatTokens(tokenStats.summary.totalTokens)}</div>
                        <div class="token-kpi-sub">
                          输入 ${formatTokens(tokenStats.summary.promptTokens)} · 输出 ${formatTokens(tokenStats.summary.completionTokens)}
                        </div>
                      </div>
                    </div>

                    ${tokenStats.byOperation.length > 0 &&
                    html`
                      <div class="form-field">
                        <label class="form-label">近 30 天按场景分布</label>
                        <div class="token-table-wrap">
                          <table class="token-table">
                            <thead>
                              <tr>
                                <th>场景</th>
                                <th>调用次数</th>
                                <th>输入</th>
                                <th>输出</th>
                                <th>合计</th>
                              </tr>
                            </thead>
                            <tbody>
                              ${tokenStats.byOperation.map(
                                (row) => html`
                                  <tr key=${row.operation}>
                                    <td>${OPERATION_LABELS[row.operation] || row.operation}</td>
                                    <td>${row.callCount}</td>
                                    <td>${formatTokens(row.promptTokens)}</td>
                                    <td>${formatTokens(row.completionTokens)}</td>
                                    <td><strong>${formatTokens(row.totalTokens)}</strong></td>
                                  </tr>
                                `,
                              )}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    `}

                    ${tokenStats.recent.length > 0
                      ? html`
                          <div class="form-field">
                            <label class="form-label">最近调用记录（最新 30 条）</label>
                            <div class="token-table-wrap">
                              <table class="token-table">
                                <thead>
                                  <tr>
                                    <th>时间</th>
                                    <th>场景</th>
                                    <th>目标日期</th>
                                    <th>模型</th>
                                    <th>输入 / 输出</th>
                                    <th>合计</th>
                                    <th>耗时</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  ${tokenStats.recent.map(
                                    (rec) => html`
                                      <tr key=${rec.id}>
                                        <td>${formatTs(rec.createdAt)}</td>
                                        <td>${OPERATION_LABELS[rec.operation] || rec.operation}</td>
                                        <td>${rec.targetDate || '-'}</td>
                                        <td>${rec.model}</td>
                                        <td>${formatTokens(rec.promptTokens)} / ${formatTokens(rec.completionTokens)}</td>
                                        <td><strong>${formatTokens(rec.totalTokens)}</strong></td>
                                        <td>${(rec.durationMs / 1000).toFixed(1)}s</td>
                                      </tr>
                                    `,
                                  )}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        `
                      : html`<span class="form-hint">暂无 LLM 调用记录，触发分析或日报生成后会自动统计。</span>`}
                  `}
            </div>
          `}
          ${section === 'logs' && html`<${LogsPanel} />`}
        </div>

        <div class="settings-footer">
          <span class="view-meta">
            ${dirty ? '有未保存的更改' : '配置已同步，保存后立即生效'}
          </span>
          <div style="display:flex; gap:8px;">
            <button
              type="button"
              class="btn"
              disabled=${!dirty || saving}
              onClick=${handleReset}
            >
              <${IconRotate} />
              重置
            </button>
            <button
              type="button"
              class="btn primary"
              disabled=${!dirty || saving}
              onClick=${handleSave}
            >
              ${saving ? '保存中...' : '保存并生效'}
            </button>
          </div>
        </div>
      </div>

      <${BitableCreateModal}
        open=${showBitableModal}
        busy=${bitableBusy}
        hasAppCredentials=${hasAppCredentials}
        onClose=${() => setShowBitableModal(false)}
        onConfirm=${handleCreateBitable}
      />

      <${BitableGrantModal}
        open=${showGrantModal}
        busy=${bitableBusy}
        appToken=${draft.feishuBitableAppToken.trim()}
        onClose=${() => setShowGrantModal(false)}
        onConfirm=${handleGrantPermission}
      />
    </div>
  `;
}
