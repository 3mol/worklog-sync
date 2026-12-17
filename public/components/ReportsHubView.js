import { html } from 'htm/preact';
import { HistoryReportsView } from './HistoryReportsView.js';
import { PeriodicReportsView } from './PeriodicReportsView.js';

const SUB_TABS = [
  { id: 'daily', label: '日报' },
  { id: 'week', label: '周报 & 亮点' },
  { id: 'month', label: '月报 & 亮点' },
];

export function ReportsHubView({
  subTab,
  onSubTabChange,
  dailyReports,
  availableDates,
  preferredDate,
  dailyBusy,
  onCopy,
  onGenerateDaily,
  onPushDaily,
  weeklyData,
  monthlyData,
  periodicBusy,
  onGeneratePeriodic,
  onPushPeriodic,
  onSavePeriodicPatch,
  onInspectItem,
  onToast,
}) {
  const activeData = subTab === 'month' ? monthlyData : weeklyData;

  return html`
    <div class="reports-hub">
      <div class="reports-hub-bar">
        <div class="reports-subtabs" role="tablist">
          ${SUB_TABS.map(
            (t) => html`
              <button
                key=${t.id}
                type="button"
                class="reports-subtab ${subTab === t.id ? 'active' : ''}"
                onClick=${() => onSubTabChange(t.id)}
              >
                ${t.label}
              </button>
            `,
          )}
        </div>
        <span class="view-meta">
          ${subTab === 'daily'
            ? '按日沉淀极简工作汇报'
            : subTab === 'week'
              ? '汇总一周投入、产出与 3～5 条高价值亮点'
              : '跨周聚合当月主线成果与里程碑亮点'}
        </span>
      </div>

          ${subTab === 'daily'
        ? html`<${HistoryReportsView}
            reports=${dailyReports}
            availableDates=${availableDates}
            preferredDate=${preferredDate}
            busy=${dailyBusy}
            onCopy=${onCopy}
            onGenerate=${onGenerateDaily}
            onPush=${onPushDaily}
          />`
        : html`<${PeriodicReportsView}
            type=${subTab}
            reports=${activeData?.reports || []}
            availablePeriods=${activeData?.availablePeriods || []}
            busy=${periodicBusy}
            onGenerate=${onGeneratePeriodic}
            onPush=${onPushPeriodic}
            onSavePatch=${onSavePeriodicPatch}
            onCopy=${onCopy}
            onInspectItem=${onInspectItem}
            onToast=${onToast}
          />`}
    </div>
  `;
}
