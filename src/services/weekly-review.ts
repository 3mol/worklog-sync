import { formatLocalDate, getIsoWeekday, getIsoWeekKey, getWeekDateBounds } from './analytics.js';

export type ReviewTopicSource =
  | 'worklog_ai'
  | 'preset_tech'
  | 'preset_biz'
  | 'preset_retro'
  | 'custom';

export type ReviewFinalOutputType = 'note_300' | 'pitch_1min';
export type ReviewStatus = 'active' | 'archived';
export type ReviewStepStatus = 'pending' | 'in_progress' | 'min_done' | 'completed';

export type ReviewStepKey =
  | 'mon_scope'
  | 'tue_tradeoff'
  | 'wed_biz_value'
  | 'thu_compress'
  | 'fri_archive';

export interface WeeklyStepDefinition {
  weekday: 1 | 2 | 3 | 4 | 5;
  dayLabel: string;
  stepKey: ReviewStepKey;
  title: string;
  actionHint: string;
  deliverableLabel: string;
  placeholder: string;
  limitMinutes: number;
}

export const WEEKLY_STEP_DEFS: WeeklyStepDefinition[] = [
  {
    weekday: 1,
    dayLabel: '周一',
    stepKey: 'mon_scope',
    title: '定切口 + 抛问题',
    actionHint: '确定本周极小切口，只写下 3 个最核心的问题（背景是什么、痛点在哪、为什么现有方案不够好）。',
    deliverableLabel: '3 个核心问题清单',
    placeholder: '1. 背景是什么：\n2. 核心痛点在哪：\n3. 为什么现有方案不够好：',
    limitMinutes: 20,
  },
  {
    weekday: 2,
    dayLabel: '周二',
    stepKey: 'tue_tradeoff',
    title: '拆解核心取舍',
    actionHint: '针对周一的问题，写出 2 种备选方案的优缺点对比，明确「为什么选 A 不选 B」。',
    deliverableLabel: '简短的方案对比草稿',
    placeholder: '- 方案 A（优点 / 代价）：\n- 方案 B（优点 / 代价）：\n- 最终取舍（为什么选 A 不选 B）：',
    limitMinutes: 20,
  },
  {
    weekday: 3,
    dayLabel: '周三',
    stepKey: 'wed_biz_value',
    title: '翻译成业务语言',
    actionHint: '跳出纯技术视角，补充两句话：这件事省了多少成本/时间，以及兜住了什么业务风险。',
    deliverableLabel: '2 句量化价值总结',
    placeholder: '1. 省了多少成本 / 时间：\n2. 兜住了什么业务风险：',
    limitMinutes: 20,
  },
  {
    weekday: 4,
    dayLabel: '周四',
    stepKey: 'thu_compress',
    title: '压缩成最终成品',
    actionHint: '把前三天的碎纸片整理成一篇 300 字以内的结构化笔记，或一段 1 分钟口述稿。',
    deliverableLabel: '1 份可复用的标准产出',
    placeholder: '将周一至周三的核心逻辑压缩成 300 字以内结构化笔记或 1 分钟汇报口述稿...',
    limitMinutes: 20,
  },
  {
    weekday: 5,
    dayLabel: '周五',
    stepKey: 'fri_archive',
    title: '归档与微复盘',
    actionHint: '把成品归档进个人知识库，顺便花 5 分钟写下下周一要聊的极小切口。',
    deliverableLabel: '知识库新增 1 条资产',
    placeholder: '微复盘（本周节奏感受 / 哪一步最省力或卡壳）：',
    limitMinutes: 20,
  },
];

export interface PresetReviewTopic {
  id: string;
  category: string;
  source: ReviewTopicSource;
  title: string;
  promptHint: string;
}

export const PRESET_REVIEW_TOPICS: PresetReviewTopic[] = [
  {
    id: 'preset_tech',
    category: '技术向',
    source: 'preset_tech',
    title: '复盘最近处理过的一个棘手 Bug 或线上故障',
    promptHint: '它的根本原因是什么？以后怎么从机制上避免？',
  },
  {
    id: 'preset_biz',
    category: '业务向',
    source: 'preset_biz',
    title: '拆解核心模块停摆 1 小时的上下游业务影响',
    promptHint: '你目前负责的核心模块如果突然停摆 1 小时，会对上游或下游业务造成什么具体损失？',
  },
  {
    id: 'preset_retro',
    category: '复盘向',
    source: 'preset_retro',
    title: '回顾过去半年最费劲的需求：重来会砍掉哪 30% 无用功',
    promptHint: '如果重来一次，你会砍掉哪 30% 的无用功？背后是需求边界还是方案取舍问题？',
  },
];

export interface WeeklyReviewStep {
  id: number;
  reviewId: number;
  weekday: number;
  stepKey: ReviewStepKey;
  content: string;
  aiDraft: string;
  durationSeconds: number;
  status: ReviewStepStatus;
  completedAt: number | null;
  updatedAt: number;
}

export interface WeeklyReview {
  id: number;
  weekKey: string;
  weekStart: string;
  weekEnd: string;
  topicTitle: string;
  topicSource: ReviewTopicSource;
  relatedProjects: string[];
  relatedItemIds: number[];
  finalOutputType: ReviewFinalOutputType;
  finalOutputMarkdown: string;
  nextWeekTopicSeed: string;
  status: ReviewStatus;
  archivedAt: number | null;
  createdAt: number;
  updatedAt: number;
  steps: WeeklyReviewStep[];
}

export const MIN_BASELINE_LINES = 3;
export const MIN_BASELINE_SECONDS = 300; // 5 minutes
export const TARGET_LIMIT_SECONDS = 1200; // 20 minutes

export function isValidWeekKey(weekKey: string): boolean {
  return /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/.test(weekKey);
}

export function getWeekBoundsFromWeekKey(weekKey: string): {
  weekKey: string;
  weekStart: string;
  weekEnd: string;
} {
  const m = /^(\d{4})-W(\d{2})$/.exec(weekKey);
  if (!m) {
    throw new Error(`无效周标识: "${weekKey}"，应为 YYYY-Www`);
  }
  const year = Number(m[1]);
  const week = Number(m[2]);

  // ISO week 1 always contains Jan 4
  const jan4 = new Date(year, 0, 4);
  const jan4Weekday = getIsoWeekday(jan4); // 1..7
  const week1Monday = new Date(year, 0, 4 - (jan4Weekday - 1));
  const monday = new Date(
    week1Monday.getFullYear(),
    week1Monday.getMonth(),
    week1Monday.getDate() + (week - 1) * 7,
  );
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
  return {
    weekKey: getIsoWeekKey(monday),
    weekStart: formatLocalDate(monday),
    weekEnd: formatLocalDate(sunday),
  };
}

export function getCurrentWeekContext(now: Date = new Date()): {
  today: string;
  todayWeekday: number; // 1..7
  isWeekend: boolean;
  weekKey: string;
  weekStart: string;
  weekEnd: string;
  previousWeekKey: string;
} {
  const today = formatLocalDate(now);
  const todayWeekday = getIsoWeekday(now);
  const bounds = getWeekDateBounds(today);
  const prevRef = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7);
  return {
    today,
    todayWeekday,
    isWeekend: todayWeekday >= 6,
    weekKey: bounds.weekKey,
    weekStart: bounds.startDate,
    weekEnd: bounds.endDate,
    previousWeekKey: getIsoWeekKey(prevRef),
  };
}

export function countNonEmptyLines(content: string): number {
  return String(content || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0).length;
}

export function evaluateStepBaseline(content: string, durationSeconds: number): {
  nonEmptyLines: number;
  meetsLineBaseline: boolean;
  meetsTimeBaseline: boolean;
  meetsMinBaseline: boolean;
} {
  const nonEmptyLines = countNonEmptyLines(content);
  const meetsLineBaseline = nonEmptyLines >= MIN_BASELINE_LINES;
  const meetsTimeBaseline = durationSeconds >= MIN_BASELINE_SECONDS;
  return {
    nonEmptyLines,
    meetsLineBaseline,
    meetsTimeBaseline,
    meetsMinBaseline: meetsLineBaseline || meetsTimeBaseline,
  };
}

export function resolveAutoStepStatus(
  currentStatus: ReviewStepStatus,
  content: string,
  durationSeconds: number,
  explicitStatus?: ReviewStepStatus,
): ReviewStepStatus {
  if (explicitStatus) return explicitStatus;
  if (currentStatus === 'completed') return 'completed';
  const baseline = evaluateStepBaseline(content, durationSeconds);
  if (baseline.meetsMinBaseline) return 'min_done';
  if (content.trim().length > 0 || durationSeconds > 0) return 'in_progress';
  return 'pending';
}

export function renderWeeklyReviewMarkdown(review: WeeklyReview): string {
  const outputTypeLabel =
    review.finalOutputType === 'pitch_1min' ? '1 分钟业务汇报口述稿' : '300 字结构化笔记';

  const lines: string[] = [
    `# ${review.topicTitle || '每周轻量化复盘'} (${review.weekKey})`,
    '',
    `- 周期：${review.weekStart} ~ ${review.weekEnd}`,
    `- 产出形式：${outputTypeLabel}`,
    `- 状态：${review.status === 'archived' ? '已归档' : '进行中'}`,
  ];

  if (review.relatedProjects.length > 0) {
    lines.push(`- 关联项目：${review.relatedProjects.join('、')}`);
  }

  lines.push('', '## 最终成品', '');
  lines.push(review.finalOutputMarkdown.trim() || '（尚未整理最终成品）');

  lines.push('', '## 周一至周五过程沉淀', '');
  for (const def of WEEKLY_STEP_DEFS) {
    const step = review.steps.find((s) => s.weekday === def.weekday);
    const minutes = step ? Math.round(step.durationSeconds / 60) : 0;
    lines.push(`### ${def.dayLabel} · ${def.title}（${minutes} 分钟）`, '');
    lines.push(step?.content?.trim() || '（未填写）');
    lines.push('');
  }

  if (review.nextWeekTopicSeed.trim()) {
    lines.push('## 下周一选题预埋', '', review.nextWeekTopicSeed.trim(), '');
  }

  return lines.join('\n').trim() + '\n';
}
