import { getRuntimeConfig } from '../config-store.js';
import type {
  PeriodicReportRecord,
  PeriodicReportType,
  WorklogDatabase,
} from '../db/sqlite.js';
import { sendFeishuPeriodicReport } from '../integrations/feishu-bot.js';
import {
  generateMonthlyReportAndHighlights,
  generateWeeklyReportAndHighlights,
} from '../llm/report-generator.js';
import {
  computePeriodStats,
  getIsoWeekKey,
  getMonthDateBounds,
  getMonthKey,
  isValidMonthKey,
} from './analytics.js';
import { getTodayLocalDate } from './pipeline.js';
import { getWeekBoundsFromWeekKey, isValidWeekKey } from './weekly-review.js';

export class PeriodValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PeriodValidationError';
  }
}

export function resolvePeriodBounds(
  periodType: PeriodicReportType,
  periodKey?: string,
): { periodKey: string; startDate: string; endDate: string } {
  if (periodType === 'week') {
    const targetKey = periodKey?.trim() || getIsoWeekKey(new Date());
    if (!isValidWeekKey(targetKey)) {
      throw new PeriodValidationError(`无效的 weekKey 格式: "${targetKey}"，应为 YYYY-Www`);
    }
    const bounds = getWeekBoundsFromWeekKey(targetKey);
    return {
      periodKey: bounds.weekKey,
      startDate: bounds.weekStart,
      endDate: bounds.weekEnd,
    };
  }

  const targetKey = periodKey?.trim() || getMonthKey(getTodayLocalDate());
  if (!isValidMonthKey(targetKey)) {
    throw new PeriodValidationError(`无效的 monthKey 格式: "${targetKey}"，应为 YYYY-MM`);
  }
  const bounds = getMonthDateBounds(targetKey);
  return {
    periodKey: bounds.monthKey,
    startDate: bounds.startDate,
    endDate: bounds.endDate,
  };
}

export interface RunPeriodicReportResult {
  periodType: PeriodicReportType;
  periodKey: string;
  hasWorklog: boolean;
  sent: boolean;
  message: string;
  report: PeriodicReportRecord | null;
}

export async function runPeriodicReport(
  db: WorklogDatabase,
  options: {
    periodType: PeriodicReportType;
    periodKey?: string;
    notify?: boolean;
  },
): Promise<RunPeriodicReportResult> {
  const bounds = resolvePeriodBounds(options.periodType, options.periodKey);
  const excludeProjects = db.getExcludeProjects();
  const excludeSet = new Set(excludeProjects);

  const rawItems = db
    .listTimelineItemsByDateRange(bounds.startDate, bounds.endDate)
    .filter((item) => item.status !== 'ignored' && !excludeSet.has(item.project))
    .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));

  const label = options.periodType === 'week' ? '周报' : '月报';
  if (rawItems.length === 0) {
    return {
      periodType: options.periodType,
      periodKey: bounds.periodKey,
      hasWorklog: false,
      sent: false,
      message: `${bounds.periodKey}（${bounds.startDate} ~ ${bounds.endDate}）暂无有效工作记录，跳过${label}生成`,
      report: null,
    };
  }

  const stats = computePeriodStats(rawItems, {
    startDate: bounds.startDate,
    endDate: bounds.endDate,
    excludeProjects,
    includeExcluded: false,
  });

  const cfg = getRuntimeConfig(db);
  const llmConfig = {
    apiKey: cfg.openaiApiKey,
    baseUrl: cfg.openaiBaseUrl,
    model: cfg.openaiModel,
  };

  const generated =
    options.periodType === 'week'
      ? await generateWeeklyReportAndHighlights(
          {
            periodKey: bounds.periodKey,
            startDate: bounds.startDate,
            endDate: bounds.endDate,
            items: rawItems,
            stats,
            weeklyReview: db.getWeeklyReview(bounds.periodKey),
          },
          llmConfig,
        )
      : await generateMonthlyReportAndHighlights(
          {
            periodKey: bounds.periodKey,
            startDate: bounds.startDate,
            endDate: bounds.endDate,
            items: rawItems,
            stats,
            weeklyReports: db.listPeriodicReportsByDateRange(
              'week',
              bounds.startDate,
              bounds.endDate,
            ),
            weeklyReviews: db.listWeeklyReviewsByDateRange(
            bounds.startDate,
            bounds.endDate,
          ),
        },
        llmConfig,
      );

  if (generated.usage) {
    db.recordTokenUsage({
      operation: options.periodType === 'week' ? 'weekly_report' : 'monthly_report',
      model: generated.usage.model,
      targetDate: bounds.periodKey,
      promptTokens: generated.usage.promptTokens,
      completionTokens: generated.usage.completionTokens,
      totalTokens: generated.usage.totalTokens,
      durationMs: generated.usage.durationMs,
      success: generated.usedLlm,
    });
  }

  let saved = db.upsertPeriodicReport({
    periodType: options.periodType,
    periodKey: bounds.periodKey,
    startDate: bounds.startDate,
    endDate: bounds.endDate,
    reportMarkdown: generated.reportMarkdown,
    highlights: generated.highlights,
    stats,
    itemCount: rawItems.length,
    usedLlm: generated.usedLlm,
    pushed: false,
  });

  if (options.notify) {
    const pushRes = await sendFeishuPeriodicReport(saved, {
      webhookUrl: cfg.feishuWebhookUrl,
      webhookSecret: cfg.feishuWebhookSecret,
      webUiUrl: cfg.webUiUrl,
    });
    if (pushRes.sent) {
      saved =
        db.patchPeriodicReport(options.periodType, bounds.periodKey, { pushed: true }) ?? saved;
    }
    return {
      periodType: options.periodType,
      periodKey: bounds.periodKey,
      hasWorklog: true,
      sent: pushRes.sent,
      message: pushRes.message,
      report: saved,
    };
  }

  return {
    periodType: options.periodType,
    periodKey: bounds.periodKey,
    hasWorklog: true,
    sent: false,
    message: `已生成 ${bounds.periodKey} ${label}与 ${saved.highlights.length} 条工作亮点`,
    report: saved,
  };
}

function formatMinutesText(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h === 0) return `${rem}m`;
  if (rem === 0) return `${h}h`;
  return `${h}h ${rem}m`;
}

export function renderPeriodicReportExportMarkdown(report: PeriodicReportRecord): string {
  const isWeek = report.periodType === 'week';
  const title = isWeek ? `周报 · ${report.periodKey}` : `月报 · ${report.periodKey}`;

  const lines: string[] = [
    `# ${title}`,
    '',
    `- 周期：${report.startDate} ~ ${report.endDate}`,
    `- 有效记录：${report.itemCount} 条`,
  ];

  if (report.stats) {
    lines.push(
      `- 活跃天数：${report.stats.activeDays} 天 | 净活跃工时：${formatMinutesText(report.stats.activeMinutes)}`,
    );
    if (report.stats.projectSlices.length > 0) {
      const top = report.stats.projectSlices
        .slice(0, 5)
        .map((s) => `${s.key} (${Math.round(s.ratio * 100)}%, ${formatMinutesText(s.minutes)})`)
        .join(' / ');
      lines.push(`- 项目分布：${top}`);
    }
  }

  if (report.highlights.length > 0) {
    lines.push('', `## ${isWeek ? '本周工作亮点' : '本月工作亮点'}`, '');
    for (const [idx, hl] of report.highlights.entries()) {
      const impactLabel = hl.impactLevel === 'high' ? '核心亮点' : '重点产出';
      lines.push(
        `### ${idx + 1}. ${hl.title}`,
        `- 项目：\`${hl.project}\` · 分类：${hl.category} · 级别：${impactLabel} · 投入：${formatMinutesText(hl.durationMinutes)}`,
        `- 技术价值：${hl.techValue}`,
        `- 业务影响：${hl.bizValue}`,
        '',
      );
    }
  }

  if (report.reportMarkdown.trim()) {
    lines.push(report.reportMarkdown.trim(), '');
  }

  return lines.join('\n').trim() + '\n';
}
