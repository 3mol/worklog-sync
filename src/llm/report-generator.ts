import { z } from 'zod';
import type {
  PeriodicReportRecord,
  TimelineItem,
  WorkHighlight,
} from '../db/sqlite.js';
import {
  computeItemInterval,
  type PeriodStatsSummary,
} from '../services/analytics.js';
import type { WeeklyReview } from '../services/weekly-review.js';
import {
  createOpenAIClient,
  extractTokenUsage,
  type LlmTokenUsage,
  type SummarizerConfig,
} from './summarizer.js';

const HighlightItemSchema = z.object({
  title: z.string().trim().min(1),
  project: z.string().trim().min(1),
  category: z.string().trim().min(1),
  impactLevel: z.enum(['high', 'medium']).default('medium'),
  techValue: z.string().trim().min(1),
  bizValue: z.string().trim().min(1),
  evidenceItemIds: z.array(z.number().int()).default([]),
});

const PeriodicReportOutputSchema = z.object({
  reportMarkdown: z.string().trim().min(1),
  highlights: z.array(HighlightItemSchema).default([]),
});

export interface GeneratedPeriodicReport {
  reportMarkdown: string;
  highlights: WorkHighlight[];
  usedLlm: boolean;
  usage?: LlmTokenUsage;
}

export interface WeeklyReportInput {
  periodKey: string;
  startDate: string;
  endDate: string;
  items: TimelineItem[];
  stats: PeriodStatsSummary;
  weeklyReview: WeeklyReview | null;
}

export interface MonthlyReportInput {
  periodKey: string;
  startDate: string;
  endDate: string;
  items: TimelineItem[];
  stats: PeriodStatsSummary;
  weeklyReports: PeriodicReportRecord[];
  weeklyReviews: WeeklyReview[];
}

function formatDurationText(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h === 0) return `${rem}m`;
  if (rem === 0) return `${h}h`;
  return `${h}h ${rem}m`;
}

function buildItemDurationMap(items: TimelineItem[]): Map<number, TimelineItem & { durationMinutes: number }> {
  const map = new Map<number, TimelineItem & { durationMinutes: number }>();
  for (const item of items) {
    const { durationMinutes } = computeItemInterval(item);
    map.set(item.id, { ...item, durationMinutes });
  }
  return map;
}

function sanitizeHighlights(
  rawHighlights: z.infer<typeof HighlightItemSchema>[],
  itemMap: Map<number, TimelineItem & { durationMinutes: number }>,
  maxCount: number,
): WorkHighlight[] {
  return rawHighlights.slice(0, maxCount).map((h, idx) => {
    const validIds = [...new Set(h.evidenceItemIds)].filter((id) => itemMap.has(id));
    const durationMinutes = validIds.reduce(
      (sum, id) => sum + (itemMap.get(id)?.durationMinutes ?? 0),
      0,
    );
    return {
      id: `hl-${idx + 1}`,
      title: h.title,
      project: h.project,
      category: h.category,
      impactLevel: h.impactLevel,
      techValue: h.techValue,
      bizValue: h.bizValue,
      durationMinutes,
      evidenceItemIds: validIds,
    };
  });
}

function scoreItemForHighlight(item: TimelineItem, durationMinutes: number): number {
  let score = durationMinutes;
  if (item.category.includes('功能') || item.category.includes('开发')) score += 45;
  else if (item.category.includes('重构') || item.category.includes('优化')) score += 40;
  else if (item.category.toLowerCase().includes('bug') || item.category.includes('修复')) score += 35;
  else if (item.category.includes('方案') || item.category.includes('调研')) score += 25;
  if (item.status === 'reported') score += 10;
  return score;
}

function buildFallbackHighlights(items: TimelineItem[], maxCount: number): WorkHighlight[] {
  const enriched = items.map((item) => {
    const { durationMinutes } = computeItemInterval(item);
    return {
      item,
      durationMinutes,
      score: scoreItemForHighlight(item, durationMinutes),
    };
  });

  // Group by project + title similarity or pick top distinct items across projects
  enriched.sort((a, b) => b.score - a.score || b.item.date.localeCompare(a.item.date));

  const picked: typeof enriched = [];
  const projectCounts = new Map<string, number>();

  for (const entry of enriched) {
    if (picked.length >= maxCount) break;
    const count = projectCounts.get(entry.item.project) ?? 0;
    if (count >= 2 && enriched.length > maxCount) continue;
    picked.push(entry);
    projectCounts.set(entry.item.project, count + 1);
  }

  // Fill remaining slots if project diversity skip left room
  if (picked.length < maxCount) {
    const pickedIds = new Set(picked.map((p) => p.item.id));
    for (const entry of enriched) {
      if (picked.length >= maxCount) break;
      if (!pickedIds.has(entry.item.id)) {
        picked.push(entry);
        pickedIds.add(entry.item.id);
      }
    }
  }

  return picked.map((entry, idx) => ({
    id: `hl-${idx + 1}`,
    title: entry.item.title,
    project: entry.item.project,
    category: entry.item.category || '其他',
    impactLevel: idx < 2 ? 'high' : 'medium',
    techValue: entry.item.summary || `在 ${entry.item.project} 中完成「${entry.item.title}」相关技术实现与验证。`,
    bizValue: `推进 ${entry.item.project} 核心任务落地，投入约 ${formatDurationText(entry.durationMinutes)}。`,
    durationMinutes: entry.durationMinutes,
    evidenceItemIds: [entry.item.id],
  }));
}

function buildProjectSectionsMarkdown(items: TimelineItem[], stats: PeriodStatsSummary): string[] {
  const byProject = new Map<string, TimelineItem[]>();
  for (const item of items) {
    const list = byProject.get(item.project) ?? [];
    list.push(item);
    byProject.set(item.project, list);
  }

  const lines: string[] = [];
  const orderedProjects = stats.projectSlices.map((s) => s.key);
  for (const p of byProject.keys()) {
    if (!orderedProjects.includes(p)) orderedProjects.push(p);
  }

  for (const project of orderedProjects) {
    const list = byProject.get(project) ?? [];
    if (list.length === 0) continue;
    const slice = stats.projectSlices.find((s) => s.key === project);
    const ratioText = slice ? `（占比 ${Math.round(slice.ratio * 100)}%，约 ${formatDurationText(slice.minutes)}）` : '';
    lines.push(`### ${project}${ratioText}`);
    for (const item of list.slice(0, 6)) {
      const summary = item.summary ? `：${item.summary}` : '';
      lines.push(`- **${item.title}**${summary}`);
    }
    if (list.length > 6) {
      lines.push(`- 其余 ${list.length - 6} 项常规开发与调试推进`);
    }
    lines.push('');
  }

  return lines;
}

function fallbackWeeklyReport(input: WeeklyReportInput): GeneratedPeriodicReport {
  const { periodKey, startDate, endDate, items, stats, weeklyReview } = input;
  const topProjects = stats.projectSlices
    .slice(0, 3)
    .map((s) => `${s.key}（${Math.round(s.ratio * 100)}%）`)
    .join('、');

  const lines: string[] = [
    `## 本周核心成果`,
    `- 周期 **${periodKey}**（${startDate} ~ ${endDate}）共沉淀 **${stats.itemCount}** 条有效工作节点，覆盖 **${stats.activeDays}** 个活跃日，净活跃工时 **${formatDurationText(stats.activeMinutes)}**。`,
  ];

  if (topProjects) {
    lines.push(`- 主要投入项目：${topProjects}。`);
  }

  if (weeklyReview?.finalOutputMarkdown?.trim()) {
    lines.push(`- 周复盘沉淀（${weeklyReview.topicTitle}）：${weeklyReview.finalOutputMarkdown.trim().slice(0, 180)}`);
  }

  lines.push('', '## 分项目进展', '');
  lines.push(...buildProjectSectionsMarkdown(items, stats));

  const draftCount = items.filter((i) => i.status === 'draft').length;
  lines.push('## 风险与待办', '');
  if (draftCount > 0) {
    lines.push(`- 仍有 **${draftCount}** 项时间线处于待确认状态，可在甘特图中复核并上报多维表格。`);
  } else {
    lines.push('- 本周时间线已全部确认或处理，暂无遗留阻塞。');
  }

  lines.push('', '## 下周计划', '');
  if (weeklyReview?.nextWeekTopicSeed?.trim()) {
    lines.push(`- 复盘预埋选题：${weeklyReview.nextWeekTopicSeed.trim()}`);
  } else {
    const primary = stats.projectSlices[0]?.key;
    lines.push(
      primary
        ? `- 持续推进 **${primary}** 后续迭代与稳定性优化。`
        : '- 跟进本周主线项目的后续迭代与验证。',
    );
  }

  return {
    reportMarkdown: lines.join('\n').trim(),
    highlights: buildFallbackHighlights(items, Math.min(4, items.length)),
    usedLlm: false,
  };
}

function fallbackMonthlyReport(input: MonthlyReportInput): GeneratedPeriodicReport {
  const { periodKey, startDate, endDate, items, stats, weeklyReports } = input;
  const topProjects = stats.projectSlices
    .slice(0, 4)
    .map((s) => `${s.key}（${Math.round(s.ratio * 100)}%，${formatDurationText(s.minutes)}）`)
    .join('、');

  const lines: string[] = [
    `## 本月核心产出`,
    `- 周期 **${periodKey}**（${startDate} ~ ${endDate}）累计沉淀 **${stats.itemCount}** 条有效工作节点，覆盖 **${stats.activeDays}** 个活跃日，净活跃工时 **${formatDurationText(stats.activeMinutes)}**。`,
  ];

  if (topProjects) {
    lines.push(`- 核心投入分布：${topProjects}。`);
  }
  if (weeklyReports.length > 0) {
    lines.push(`- 本月已整合 **${weeklyReports.length}** 份周报与周度亮点记录。`);
  }

  lines.push('', '## 重点项目进展与投入', '');
  lines.push(...buildProjectSectionsMarkdown(items, stats));

  const topCategories = stats.categorySlices
    .slice(0, 3)
    .map((s) => `${s.key}（${Math.round(s.ratio * 100)}%）`)
    .join('、');

  lines.push('## 关键突破与沉淀', '');
  if (topCategories) {
    lines.push(`- 工作类型结构以 ${topCategories} 为主。`);
  }
  lines.push('- 建议结合下方「月度工作亮点」整理本月代表性交付成果与可复用方法论。');

  lines.push('', '## 下月重点', '');
  const primary = stats.projectSlices[0]?.key;
  lines.push(
    primary
      ? `- 深化 **${primary}** 核心主线演进，并持续收敛技术债与工程提效。`
      : '- 规划下月重点项目排期与关键里程碑目标。',
  );

  return {
    reportMarkdown: lines.join('\n').trim(),
    highlights: buildFallbackHighlights(items, Math.min(5, items.length)),
    usedLlm: false,
  };
}

function summarizeItemsForPrompt(items: TimelineItem[], limit: number) {
  const enriched = items.map((item) => {
    const { durationMinutes } = computeItemInterval(item);
    return {
      id: item.id,
      date: item.date,
      project: item.project,
      category: item.category,
      title: item.title,
      summary: item.summary,
      durationMinutes,
      status: item.status,
      score: scoreItemForHighlight(item, durationMinutes),
    };
  });

  if (enriched.length <= limit) {
    return enriched.map(({ score: _score, ...rest }) => rest);
  }

  return enriched
    .sort((a, b) => b.score - a.score || b.date.localeCompare(a.date))
    .slice(0, limit)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(({ score: _score, ...rest }) => rest);
}

async function callPeriodicReportLlm(params: {
  label: '周报' | '月报';
  systemPrompt: string;
  userContent: string;
  llmConfig: SummarizerConfig;
  items: TimelineItem[];
  itemMap: Map<number, TimelineItem & { durationMinutes: number }>;
  maxHighlights: number;
  fallbackHighlightCount: number;
  buildFallback: () => GeneratedPeriodicReport;
}): Promise<GeneratedPeriodicReport> {
  const client = createOpenAIClient(params.llmConfig);
  const startedAt = Date.now();
  let usage: LlmTokenUsage | undefined;

  try {
    const completion = await client.chat.completions.create({
      model: params.llmConfig.model,
      temperature: 0.25,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: params.userContent },
      ],
    });

    usage = extractTokenUsage(
      completion.usage,
      completion.model || params.llmConfig.model,
      startedAt,
    );

    const rawText = completion.choices[0]?.message?.content ?? '';
    const parsedJson = JSON.parse(rawText);
    const parsed = PeriodicReportOutputSchema.safeParse(parsedJson);
    if (!parsed.success) {
      console.warn(`[llm] ${params.label}结构校验失败，已回退到本地规则生成`);
      return { ...params.buildFallback(), usage };
    }

    const highlights = sanitizeHighlights(
      parsed.data.highlights,
      params.itemMap,
      params.maxHighlights,
    );
    return {
      reportMarkdown: parsed.data.reportMarkdown,
      highlights:
        highlights.length > 0
          ? highlights
          : buildFallbackHighlights(params.items, params.fallbackHighlightCount),
      usedLlm: true,
      usage,
    };
  } catch (err) {
    console.warn(`[llm] 生成${params.label}失败，已回退到本地规则生成:`, err);
    return { ...params.buildFallback(), usage };
  }
}

export async function generateWeeklyReportAndHighlights(
  input: WeeklyReportInput,
  llmConfig: SummarizerConfig,
): Promise<GeneratedPeriodicReport> {
  if (input.items.length === 0) {
    return { reportMarkdown: '', highlights: [], usedLlm: false };
  }

  if (!llmConfig.apiKey) {
    return fallbackWeeklyReport(input);
  }

  const itemMap = buildItemDurationMap(input.items);
  const promptPayload = {
    periodKey: input.periodKey,
    dateRange: `${input.startDate} ~ ${input.endDate}`,
    stats: {
      itemCount: input.stats.itemCount,
      activeDays: input.stats.activeDays,
      activeHours: Number((input.stats.activeMinutes / 60).toFixed(1)),
      topProjects: input.stats.projectSlices.slice(0, 8).map((s) => ({
        project: s.key,
        hours: Number((s.minutes / 60).toFixed(1)),
        ratioPercent: Math.round(s.ratio * 100),
        itemCount: s.itemCount,
      })),
      topCategories: input.stats.categorySlices.slice(0, 6).map((s) => ({
        category: s.key,
        ratioPercent: Math.round(s.ratio * 100),
      })),
      dailyRhythm: (input.stats.dailyBreakdown ?? [])
        .filter((d) => d.itemCount > 0)
        .map((d) => ({
          date: d.date,
          activeHours: Number((d.activeMinutes / 60).toFixed(1)),
          itemCount: d.itemCount,
          topProject: d.topProject,
          topCategory: d.categorySlices[0]?.key ?? null,
        })),
    },
    weeklyReview: input.weeklyReview
      ? {
          topicTitle: input.weeklyReview.topicTitle,
          finalOutputMarkdown: input.weeklyReview.finalOutputMarkdown,
          nextWeekTopicSeed: input.weeklyReview.nextWeekTopicSeed,
        }
      : null,
    items: summarizeItemsForPrompt(input.items, 100),
  };

  const systemPrompt = [
    '你是一个资深研发效能与技术汇报助手，负责根据本周真实工作记录撰写高质量的「一周周报」并挖掘「一周工作亮点」。',
    '请严格输出合法的 JSON 对象，结构如下：',
    '{',
    '  "reportMarkdown": "string",',
    '  "highlights": [',
    '    {',
    '      "title": "12-28字的亮点标题",',
    '      "project": "所属项目名",',
    '      "category": "功能开发|Bug修复|架构优化|方案调研|提效工具|运维配置|其他",',
    '      "impactLevel": "high | medium",',
    '      "techValue": "一句话说明技术难度、架构设计或根因解决亮点",',
    '      "bizValue": "一句话说明业务影响、效率提升或兜住的风险",',
    '      "evidenceItemIds": [12, 15]',
    '    }',
    '  ]',
    '}',
    '撰写要求：',
    '1. reportMarkdown 必须使用结构化中文 Markdown（使用 ## 小标题：## 本周核心成果、## 分项目进展、## 风险与待办、## 下周计划），合并碎片调试与重复项，结合工时分布突出实质产出，不写空话套话，控制在 350~700 字之间。',
    '2. highlights 提炼 3~5 条真正有含金量的工作亮点（过滤无意义的纯杂活或零散配置微调）；若提供了 weeklyReview，请优先吸收其方案取舍与业务价值判断。',
    '3. evidenceItemIds 只能填入输入 items 中真实存在的整数 id，绝不能编造不存在的 id。',
  ].join('\n');

  return callPeriodicReportLlm({
    label: '周报',
    systemPrompt,
    userContent: `请基于以下本周工作数据生成周报与工作亮点：\n${JSON.stringify(promptPayload, null, 2)}`,
    llmConfig,
    items: input.items,
    itemMap,
    maxHighlights: 5,
    fallbackHighlightCount: 3,
    buildFallback: () => fallbackWeeklyReport(input),
  });
}

export async function generateMonthlyReportAndHighlights(
  input: MonthlyReportInput,
  llmConfig: SummarizerConfig,
): Promise<GeneratedPeriodicReport> {
  if (input.items.length === 0) {
    return { reportMarkdown: '', highlights: [], usedLlm: false };
  }

  if (!llmConfig.apiKey) {
    return fallbackMonthlyReport(input);
  }

  const itemMap = buildItemDurationMap(input.items);
  const promptPayload = {
    periodKey: input.periodKey,
    dateRange: `${input.startDate} ~ ${input.endDate}`,
    stats: {
      itemCount: input.stats.itemCount,
      activeDays: input.stats.activeDays,
      activeHours: Number((input.stats.activeMinutes / 60).toFixed(1)),
      topProjects: input.stats.projectSlices.slice(0, 10).map((s) => ({
        project: s.key,
        hours: Number((s.minutes / 60).toFixed(1)),
        ratioPercent: Math.round(s.ratio * 100),
        itemCount: s.itemCount,
      })),
      topCategories: input.stats.categorySlices.slice(0, 8).map((s) => ({
        category: s.key,
        ratioPercent: Math.round(s.ratio * 100),
      })),
      weeklyRhythm: (input.stats.weeklyBreakdown ?? [])
        .filter((w) => w.itemCount > 0)
        .map((w) => ({
          weekKey: w.weekKey,
          dateRange: `${w.startDate} ~ ${w.endDate}`,
          activeDays: w.activeDays,
          activeHours: Number((w.activeMinutes / 60).toFixed(1)),
          itemCount: w.itemCount,
          topProjects: w.projectSlices.slice(0, 3).map((s) => ({
            project: s.key,
            ratioPercent: Math.round(s.ratio * 100),
          })),
          topCategory: w.categorySlices[0]?.key ?? null,
        })),
    },
    weeklyReports: input.weeklyReports.map((wr) => ({
      weekKey: wr.periodKey,
      dateRange: `${wr.startDate} ~ ${wr.endDate}`,
      highlights: wr.highlights.map((h) => ({
        title: h.title,
        project: h.project,
        techValue: h.techValue,
        bizValue: h.bizValue,
        evidenceItemIds: h.evidenceItemIds,
      })),
      summary: wr.reportMarkdown.slice(0, 600),
    })),
    weeklyReviews: input.weeklyReviews.map((r) => ({
      weekKey: r.weekKey,
      topicTitle: r.topicTitle,
      finalOutputMarkdown: r.finalOutputMarkdown.slice(0, 400),
    })),
    representativeItems: summarizeItemsForPrompt(input.items, 120),
  };

  const systemPrompt = [
    '你是一个资深技术管理与绩效总结助手，负责跨周聚合当月数据，撰写结构化的「月度工作总结」并提炼「月度工作亮点」。',
    '请严格输出合法的 JSON 对象，结构如下：',
    '{',
    '  "reportMarkdown": "string",',
    '  "highlights": [',
    '    {',
    '      "title": "14-30字的月度里程碑亮点标题",',
    '      "project": "所属项目名",',
    '      "category": "功能开发|Bug修复|架构优化|方案调研|提效工具|运维配置|其他",',
    '      "impactLevel": "high | medium",',
    '      "techValue": "一句话概括跨周沉淀的技术突破、架构能力或关键难题攻克",',
    '      "bizValue": "一句话概括业务落地成效、团队提效或系统稳定性收益",',
    '      "evidenceItemIds": [12, 34]',
    '    }',
    '  ]',
    '}',
    '撰写要求：',
    '1. reportMarkdown 使用结构化中文 Markdown（使用 ## 小标题：## 本月核心产出、## 重点项目进展与投入、## 关键突破与沉淀、## 下月重点），将跨周推进的同一主线任务合并为完整成果，可结合 stats.weeklyRhythm 体现各周重心变化（即使部分周次未单独生成周报），过滤零散杂活，控制在 500~950 字之间。',
    '2. highlights 提炼 3~6 条最具代表性的月度里程碑亮点，可结合 weeklyReports 中已识别的亮点进一步合并升华。',
    '3. evidenceItemIds 只能填入输入 representativeItems 或 weeklyReports 中在当月真实存在的整数 id，绝不能编造 id。',
  ].join('\n');

  return callPeriodicReportLlm({
    label: '月报',
    systemPrompt,
    userContent: `请基于以下本月工作数据生成月报与月度工作亮点：\n${JSON.stringify(promptPayload, null, 2)}`,
    llmConfig,
    items: input.items,
    itemMap,
    maxHighlights: 6,
    fallbackHighlightCount: 4,
    buildFallback: () => fallbackMonthlyReport(input),
  });
}
