import OpenAI from 'openai';
import { z } from 'zod';
import type { TimelineItem } from '../db/sqlite.js';
import { extractTokenUsage, type LlmTokenUsage, type SummarizerConfig } from './summarizer.js';
import {
  PRESET_REVIEW_TOPICS,
  WEEKLY_STEP_DEFS,
  type ReviewTopicSource,
  type WeeklyReview,
} from '../services/weekly-review.js';

export interface SuggestedTopic {
  title: string;
  angle: string;
  reason: string;
  source: ReviewTopicSource;
  relatedProjects: string[];
  relatedItemIds: number[];
}

const SuggestTopicsSchema = z.object({
  topics: z
    .array(
      z.object({
        title: z.string().min(2).max(120),
        angle: z.string().max(40),
        reason: z.string().max(200),
        relatedProjects: z.array(z.string()).optional(),
      }),
    )
    .min(1)
    .max(5),
});

function fallbackSuggestTopics(items: TimelineItem[]): SuggestedTopic[] {
  const candidates: SuggestedTopic[] = [];

  if (items.length > 0) {
    // 1. Most frequent project this week
    const byProject = new Map<string, TimelineItem[]>();
    for (const item of items) {
      const list = byProject.get(item.project) ?? [];
      list.push(item);
      byProject.set(item.project, list);
    }
    const topProjects = [...byProject.entries()].sort((a, b) => b[1].length - a[1].length);

    const bugItems = items.filter(
      (i) => i.category.includes('Bug') || i.category.includes('修复') || i.category.includes('生产'),
    );
    if (bugItems.length > 0) {
      const sample = bugItems[0];
      candidates.push({
        title: `复盘 ${sample.project} 的「${sample.title.slice(0, 24)}」根因与兜底机制`,
        angle: '技术向',
        reason: `近 7 天在 ${sample.project} 处理了 ${bugItems.length} 次修复/数据订正，适合提炼防复发机制。`,
        source: 'worklog_ai',
        relatedProjects: [...new Set(bugItems.map((i) => i.project))].slice(0, 3),
        relatedItemIds: bugItems.slice(0, 5).map((i) => i.id),
      });
    }

    if (topProjects.length > 0) {
      const [proj, list] = topProjects[0];
      const sampleTitles = list
        .slice(0, 2)
        .map((i) => i.title)
        .join('、');
      candidates.push({
        title: `梳理 ${proj} 核心改动背后的方案取舍与业务价值`,
        angle: '业务向',
        reason: `本周在 ${proj} 投入了 ${list.length} 个工作节点（${sampleTitles.slice(0, 40)}），素材最完整。`,
        source: 'worklog_ai',
        relatedProjects: [proj],
        relatedItemIds: list.slice(0, 6).map((i) => i.id),
      });
    }
  }

  for (const preset of PRESET_REVIEW_TOPICS) {
    if (candidates.length >= 3) break;
    candidates.push({
      title: preset.title,
      angle: preset.category,
      reason: preset.promptHint,
      source: preset.source,
      relatedProjects: [],
      relatedItemIds: [],
    });
  }

  return candidates.slice(0, 3);
}

export async function suggestWeeklyTopics(
  items: TimelineItem[],
  llmConfig: SummarizerConfig,
): Promise<{ topics: SuggestedTopic[]; usedLlm: boolean; usage?: LlmTokenUsage }> {
  if (!llmConfig.apiKey || items.length === 0) {
    return { topics: fallbackSuggestTopics(items), usedLlm: false };
  }

  const client = new OpenAI({
    apiKey: llmConfig.apiKey,
    baseURL: llmConfig.baseUrl,
  });

  const condensed = items.slice(0, 40).map((i) => ({
    date: i.date,
    project: i.project,
    category: i.category,
    title: i.title,
    summary: i.summary.slice(0, 120),
  }));

  const systemPrompt = [
    '你是一个面向低能量期研发工程师的轻量化复盘教练。',
    '根据用户近 7 天的工作时间线节点，推荐 3 个「极小切口」的本周复盘选题（每天 20 分钟、一周攒下 1 篇 300 字结构化笔记或 1 分钟汇报稿）。',
    '要求：',
    '1. 选题要小、具体、可落地，避免宏大空泛的主题。',
    '2. 尽量覆盖 3 个不同角度：技术向（根因/兜底/性能取舍）、业务向（影响面/降本提效）、复盘向（需求边界/减法取舍）。',
    '3. 严格输出 JSON：{ "topics": [ { "title": "不超过32字的切口标题", "angle": "技术向|业务向|复盘向", "reason": "1句推荐理由", "relatedProjects": ["项目名"] } ] }。',
  ].join('\n');

  const startedAt = Date.now();
  try {
    const completion = await client.chat.completions.create({
      model: llmConfig.model,
      temperature: 0.4,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: `近 7 天工作节点如下：\n${JSON.stringify(condensed, null, 2)}`,
        },
      ],
    });
    const usage = extractTokenUsage(completion.usage, completion.model || llmConfig.model, startedAt);
    const raw = completion.choices[0]?.message?.content ?? '';
    const parsed = SuggestTopicsSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      return { topics: fallbackSuggestTopics(items), usedLlm: false, usage };
    }

    const topics: SuggestedTopic[] = parsed.data.topics.slice(0, 3).map((t) => {
      const relProjs = (t.relatedProjects ?? []).filter(Boolean);
      const relIds = items
        .filter((it) => relProjs.includes(it.project))
        .slice(0, 8)
        .map((it) => it.id);
      return {
        title: t.title,
        angle: t.angle || '复盘向',
        reason: t.reason,
        source: 'worklog_ai',
        relatedProjects: relProjs,
        relatedItemIds: relIds,
      };
    });

    return { topics, usedLlm: true, usage };
  } catch (err) {
    console.warn('[review-assistant] 选题推荐调用 LLM 失败，已降级到本地规则:', err);
    return { topics: fallbackSuggestTopics(items), usedLlm: false };
  }
}

function fallbackStepDraft(review: WeeklyReview, weekday: number, items: TimelineItem[]): string {
  const topic = review.topicTitle || '本周复盘主题';
  const relItems =
    review.relatedProjects.length > 0
      ? items.filter((i) => review.relatedProjects.includes(i.project))
      : items;
  const contextLine =
    relItems.length > 0
      ? relItems
          .slice(0, 3)
          .map((i) => `[${i.project}] ${i.title}`)
          .join('；')
      : '暂无关联工作日志，可直接补充你的真实场景';

  const getStep = (day: number) => review.steps.find((s) => s.weekday === day)?.content?.trim() || '';

  if (weekday === 1) {
    return [
      `1. 背景是什么：围绕「${topic}」（参考日志：${contextLine}），近期触发的核心场景是？`,
      '2. 痛点在哪：目前最卡顿/最容易出错的环节具体是什么？',
      '3. 为什么现有方案不够好：旧做法在效率、稳定性或扩展性上有哪些硬伤？',
    ].join('\n');
  }

  if (weekday === 2) {
    return [
      `- 方案 A（推荐）：核心思路是什么？优点是实现轻量/可控，代价是需要承担什么折中？`,
      `- 方案 B（备选）：更彻底或更保守的做法是什么？为什么现阶段不选它？`,
      `- 核心取舍（为什么选 A 不选 B）：围绕「${topic}」，当前阶段最看重的约束条件是？`,
    ].join('\n');
  }

  if (weekday === 3) {
    return [
      `1. 省了多少成本/时间：针对「${topic}」，落地后预计减少多少人工排查/返工耗时，或提升多少处理效率？`,
      '2. 兜住了什么业务风险：如果不处理，最坏情况下会影响哪条核心业务链路或带来什么损失？',
    ].join('\n');
  }

  if (weekday === 4) {
    const mon = getStep(1);
    const tue = getStep(2);
    const wed = getStep(3);
    if (review.finalOutputType === 'pitch_1min') {
      return [
        `本周我重点梳理了「${topic}」。`,
        mon ? `核心背景与痛点在于：${mon.replace(/\s+/g, ' ').slice(0, 90)}。` : '此前这一环节存在明显瓶颈与隐患。',
        tue ? `在方案取舍上，${tue.replace(/\s+/g, ' ').slice(0, 90)}。` : '对比两种方案后，我们选择了性价比更高的落地路径。',
        wed ? `从业务价值看，${wed.replace(/\s+/g, ' ').slice(0, 90)}。` : '这不仅节省了日常研发与排查成本，也兜住了关键业务风险。',
      ].join('');
    }
    return [
      `**主题**：${topic}`,
      `- **问题**：${mon ? mon.replace(/\s+/g, ' ').slice(0, 85) : '（待补充周一核心痛点）'}`,
      `- **取舍**：${tue ? tue.replace(/\s+/g, ' ').slice(0, 85) : '（待补充周二选 A 不选 B 理由）'}`,
      `- **价值**：${wed ? wed.replace(/\s+/g, ' ').slice(0, 85) : '（待补充周三量化价值与风险兜底）'}`,
    ].join('\n');
  }

  return [
    '- 本周最顺手的一步：',
    '- 下周可延续的小切口灵感：',
  ].join('\n');
}

export async function generateStepDraft(
  review: WeeklyReview,
  weekday: number,
  items: TimelineItem[],
  llmConfig: SummarizerConfig,
): Promise<{ draft: string; usedLlm: boolean; usage?: LlmTokenUsage }> {
  const stepDef = WEEKLY_STEP_DEFS.find((d) => d.weekday === weekday);
  if (!stepDef) {
    return { draft: '', usedLlm: false };
  }

  if (!llmConfig.apiKey) {
    return { draft: fallbackStepDraft(review, weekday, items), usedLlm: false };
  }

  const client = new OpenAI({
    apiKey: llmConfig.apiKey,
    baseURL: llmConfig.baseUrl,
  });

  const priorSteps = review.steps
    .filter((s) => s.weekday < weekday && s.content.trim().length > 0)
    .map((s) => {
      const def = WEEKLY_STEP_DEFS.find((d) => d.weekday === s.weekday);
      return `【${def?.dayLabel ?? `周${s.weekday}`} · ${def?.title ?? ''}】\n${s.content.trim()}`;
    })
    .join('\n\n');

  const relItems = (
    review.relatedProjects.length > 0
      ? items.filter((i) => review.relatedProjects.includes(i.project))
      : items
  )
    .slice(0, 15)
    .map((i) => `- [${i.date} ${i.project}/${i.category}] ${i.title}：${i.summary.slice(0, 80)}`)
    .join('\n');

  const stepInstructionMap: Record<number, string> = {
    1: '请帮用户写出「周一：3 个核心问题清单」（1. 背景是什么 2. 痛点在哪 3. 为什么现有方案不够好），每条 1-2 句，精炼具体，允许留出 1-2 处给用户补充真实数据。',
    2: '请基于周一问题，写出「周二：2 种备选方案的优缺点对比 + 为什么选 A 不选 B」，用简短列表表达，控制在 180 字以内。',
    3: '请跳出纯技术视角，写出「周三：2 句业务量化价值总结」（第 1 句讲省了多少成本/时间，第 2 句讲兜住了什么业务风险），像向上级汇报一样清晰直接，若缺少具体数字可用 [待填数据] 标出。',
    4:
      review.finalOutputType === 'pitch_1min'
        ? '请把周一至周三的碎片整理成一段「1 分钟业务汇报口述稿」（严格控制在 220~280 字，自然口语化、逻辑连贯：先抛痛点→再讲取舍→最后给业务价值，不要使用复杂 Markdown 标题）。'
        : '请把周一至周三的碎片压缩成一篇「300 字以内的结构化笔记」（包含 **问题** / **取舍** / **业务价值** 三个要点，干练可直接归档至知识库，总字数严格不超过 300 字）。',
    5: '请基于本周完整复盘，给出 2 句简短的本周微复盘，并顺手提议 1 个自然延伸的下周一极小切口选题。',
  };

  const systemPrompt = [
    '你是一个低能量期轻量化复盘助手，目标是帮用户用 5~20 分钟完成 60 分以上的高价值产出，拒绝空话套话。',
    stepInstructionMap[weekday] ?? stepDef.actionHint,
    '直接输出可供用户编辑的纯文本/轻量 Markdown 草稿，不要加寒暄或解释性前后缀。',
  ].join('\n');

  const userPrompt = [
    `本周切口主题：${review.topicTitle}`,
    review.relatedProjects.length > 0 ? `关联项目：${review.relatedProjects.join('、')}` : '',
    priorSteps ? `前序步骤已写内容：\n${priorSteps}` : '前序步骤暂无填写内容。',
    relItems ? `本周相关工作日志参考：\n${relItems}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const startedAt = Date.now();
  try {
    const completion = await client.chat.completions.create({
      model: llmConfig.model,
      temperature: 0.35,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    });
    const usage = extractTokenUsage(completion.usage, completion.model || llmConfig.model, startedAt);
    const text = completion.choices[0]?.message?.content?.trim();
    if (!text) {
      return { draft: fallbackStepDraft(review, weekday, items), usedLlm: false, usage };
    }
    return { draft: text, usedLlm: true, usage };
  } catch (err) {
    console.warn('[review-assistant] 单步助推调用 LLM 失败，已降级到本地模板:', err);
    return { draft: fallbackStepDraft(review, weekday, items), usedLlm: false };
  }
}
