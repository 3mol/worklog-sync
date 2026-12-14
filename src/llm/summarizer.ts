import OpenAI from 'openai';
import { z } from 'zod';
import type { ActivityBlock } from '../scanners/types.js';
import type { NewTimelineItem, TimelineItem } from '../db/sqlite.js';

const TimelineOutputSchema = z.object({
  items: z.array(
    z.object({
      blockIds: z.array(z.number()).optional(),
      date: z.string(),
      startTime: z.string(),
      endTime: z.string(),
      project: z.string(),
      title: z.string(),
      summary: z.string(),
      category: z.string(),
      meaningful: z.boolean(),
    }),
  ),
});

export const DEFAULT_LLM_TIMEOUT_MS = 90_000;
export const DEFAULT_LLM_MAX_RETRIES = 2;

export interface SummarizerConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs?: number;
  maxRetries?: number;
}

export function createOpenAIClient(llmConfig: SummarizerConfig): OpenAI {
  return new OpenAI({
    apiKey: llmConfig.apiKey,
    baseURL: llmConfig.baseUrl,
    timeout: llmConfig.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS,
    maxRetries: llmConfig.maxRetries ?? DEFAULT_LLM_MAX_RETRIES,
  });
}

export interface LlmTokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  durationMs: number;
  model: string;
}

export function extractTokenUsage(
  usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null | undefined,
  model: string,
  startedAt: number,
): LlmTokenUsage | undefined {
  if (!usage) return undefined;
  const promptTokens = Number(usage.prompt_tokens ?? 0);
  const completionTokens = Number(usage.completion_tokens ?? 0);
  const totalTokens = Number(usage.total_tokens ?? promptTokens + completionTokens);
  return {
    promptTokens: Number.isFinite(promptTokens) ? Math.max(0, promptTokens) : 0,
    completionTokens: Number.isFinite(completionTokens) ? Math.max(0, completionTokens) : 0,
    totalTokens: Number.isFinite(totalTokens) ? Math.max(0, totalTokens) : 0,
    durationMs: Math.max(0, Date.now() - startedAt),
    model,
  };
}

function fallbackSummarize(blocks: ActivityBlock[]): NewTimelineItem[] {
  return blocks.map((block) => {
    const firstPrompt = block.prompts[0] ?? '日常开发与调试';
    const cleanFirst = firstPrompt.replace(/\s+/g, ' ').slice(0, 48);
    const title = cleanFirst.length < firstPrompt.length ? `${cleanFirst}...` : cleanFirst;
    const samplePrompts = block.prompts
      .slice(0, 3)
      .map((p) => p.replace(/\s+/g, ' ').slice(0, 80))
      .join('；');

    const extraProjects =
      block.touchedProjects.length > 1
        ? ` [跨项目修改: ${block.touchedProjects.join(', ')}]`
        : '';

    return {
      date: block.date,
      startTime: block.startTime,
      endTime: block.endTime,
      project: block.project,
      touchedProjects: block.touchedProjects,
      title,
      summary: `共 ${block.prompts.length} 条交互${extraProjects}：${samplePrompts}`,
      category: '开发调试',
      source: block.source,
      selected: true,
      rawCount: block.prompts.length,
    };
  });
}

export async function summarizeBlocks(
  blocks: ActivityBlock[],
  llmConfig: SummarizerConfig,
): Promise<{ items: NewTimelineItem[]; usedLlm: boolean; usage?: LlmTokenUsage; error?: string }> {
  if (blocks.length === 0) {
    return { items: [], usedLlm: false };
  }

  if (!llmConfig.apiKey) {
    return { items: fallbackSummarize(blocks), usedLlm: false };
  }

  const client = createOpenAIClient(llmConfig);

  const payload = blocks.map((b, idx) => ({
    index: idx,
    source: b.source,
    project: b.project,
    touchedProjects: b.touchedProjects,
    date: b.date,
    startTime: b.startTime,
    endTime: b.endTime,
    prompts: b.prompts.slice(0, 25),
  }));

  const systemPrompt = [
    '你是一个研发工作日志整理助手。',
    '你会收到用户在 AI 编程助手中的原始对话片段（已按主项目与时间段聚类，每个片段有 index，以及工具调用实际读写/调研过的 touchedProjects 列表）。',
    '请过滤掉无意义的碎语、单纯的报错粘贴或闲聊，把连续工作提炼为领导能看懂的工作时间线。',
    '跨项目拆分规则：如果同一个片段的 touchedProjects 包含多个不同项目，或对话内容明显同时涉及/调研/修改了其他项目（B、C），请按实际涉及的项目拆分成多条独立的时间线节点，分别填入对应的 project 名称；同一时间段内同一项目的连续工作则合并精简。',
    '请严格输出 JSON 对象，格式为：{ "items": [ { "blockIds": [0, 1], "date": "YYYY-MM-DD", "startTime": "HH:mm", "endTime": "HH:mm", "project": "项目名", "title": "15-25字工作标题", "summary": "1-2句清晰产出摘要", "category": "功能开发|Bug修复|方案调研|重构优化|运维配置|生产数据修改|其他", "meaningful": true } ] }。',
    '其中「生产数据修改」用于线上/生产环境数据订正、SQL 补数、数据迁移或生产数据修复操作。',
    '重要：不要编造时间，必须使用输入中的 date/startTime/endTime（若合并多个片段，取最早 startTime 和最晚 endTime）；绝对不要输出 NA。',
  ].join('\n');

  let rawText = '';
  let usage: LlmTokenUsage | undefined;
  const startedAt = Date.now();
  try {
    const completion = await client.chat.completions.create({
      model: llmConfig.model,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: `请整理以下工作片段为精简时间线：\n${JSON.stringify(payload, null, 2)}`,
        },
      ],
    });
    rawText = completion.choices[0]?.message?.content ?? '';
    usage = extractTokenUsage(completion.usage, completion.model || llmConfig.model, startedAt);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn('[llm] 时间线分析调用失败，已中止写入降级结果:', reason);
    return { items: [], usedLlm: false, error: reason };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    const reason = 'LLM 返回非合法 JSON';
    console.warn(`[llm] ${reason}，已中止写入降级结果`);
    return { items: [], usedLlm: false, usage, error: reason };
  }

  const parsed = TimelineOutputSchema.safeParse(parsedJson);
  if (!parsed.success) {
    const reason = 'LLM 返回结构校验失败';
    console.warn(`[llm] ${reason}，已中止写入降级结果`);
    return { items: [], usedLlm: false, usage, error: reason };
  }

  const isBlankOrNa = (v: string) => !v || /^(n\/?a|unknown|none|null|-+)$/i.test(v.trim());

  const items: NewTimelineItem[] = parsed.data.items.map((item, idx) => {
    const matchedBlocks =
      item.blockIds && item.blockIds.length > 0
        ? item.blockIds.map((id) => blocks[id]).filter(Boolean)
        : [blocks[idx] ?? blocks[0]];
    const firstBlock = matchedBlocks[0] ?? blocks[0];
    const lastBlock = matchedBlocks[matchedBlocks.length - 1] ?? firstBlock;
    const rawCount = matchedBlocks.reduce((acc, b) => acc + b.prompts.length, 0);
    const project = isBlankOrNa(item.project) ? firstBlock.project : item.project;
    const touchedSet = new Set<string>([project]);
    for (const b of matchedBlocks) {
      for (const p of b.touchedProjects) touchedSet.add(p);
    }

    return {
      date: isBlankOrNa(item.date) ? firstBlock.date : item.date,
      startTime: isBlankOrNa(item.startTime) ? firstBlock.startTime : item.startTime,
      endTime: isBlankOrNa(item.endTime) ? lastBlock.endTime : item.endTime,
      project,
      touchedProjects: [...touchedSet],
      title: item.title,
      summary: item.summary,
      category: item.category,
      source: firstBlock.source ?? 'claude-code',
      selected: item.meaningful,
      rawCount: Math.max(1, rawCount),
    };
  });

  return { items, usedLlm: true, usage };
}

export interface DailyReport {
  date: string;
  markdown: string;
  itemCount: number;
  usedLlm: boolean;
  windowLabel?: string;
  usage?: LlmTokenUsage;
  error?: string;
}

function fallbackDailyReport(date: string, items: TimelineItem[], windowLabel?: string): DailyReport {
  const byProject = new Map<string, TimelineItem[]>();
  for (const item of items) {
    const list = byProject.get(item.project) ?? [];
    list.push(item);
    byProject.set(item.project, list);
  }

  const lines: string[] = [];
  for (const [project, list] of [...byProject.entries()].slice(0, 6)) {
    const titles = list
      .slice(0, 3)
      .map((i) => i.title)
      .join('；');
    lines.push(`- **${project}**：${titles}`);
  }

  const draftCount = items.filter((i) => i.status === 'draft').length;
  const pendingTip = draftCount > 0 ? `\n\n**待同步**：有 ${draftCount} 项待确认后上报多维表格。` : '';

  const scopeTag = windowLabel ? `${windowLabel}，` : '';
  return {
    date,
    itemCount: items.length,
    usedLlm: false,
    windowLabel,
    markdown: `**今日重点**（${scopeTag}共 ${items.length} 个节点，聚焦 ${byProject.size} 个项目）\n${lines.join('\n')}${pendingTip}`,
  };
}

export async function generateDailyReport(
  date: string,
  items: TimelineItem[],
  llmConfig: SummarizerConfig,
  options: { windowLabel?: string } = {},
): Promise<DailyReport> {
  const windowLabel = options.windowLabel;
  if (items.length === 0) {
    return { date, itemCount: 0, usedLlm: false, markdown: '', windowLabel };
  }

  if (!llmConfig.apiKey) {
    return fallbackDailyReport(date, items, windowLabel);
  }

  const client = createOpenAIClient(llmConfig);

  const nodes = items.map((i) => ({
    date: i.date,
    time: `${i.startTime}-${i.endTime}`,
    project: i.project,
    category: i.category,
    title: i.title,
    summary: i.summary,
    status: i.status,
  }));

  const systemPrompt = [
    '你是一个研发日报汇总助手，面向忙于业务的技术负责人/自己做快速复盘。',
    '请根据当天的工作时间线节点，提炼一份**极简、突出重点**的中文日报。',
    '格式要求（非常重要，适配飞书卡片）：',
    '1. 绝对不要使用 `#`、`##`、`###` 标题语法，也不要用 `---` 分隔线；小标题统一用 **加粗**（如 **今日重点**）。',
    '2. 合并同一项目的零散调试和重复提交，只保留 3~5 条核心产出，每条控制在 1 句话（不超过 35 字），格式：`- **项目名**：核心产出/解决的问题`。',
    '3. 全文控制在 200 字以内，不要写空话套话，不要逐条罗列时间段。',
    '4. 若有 `status === "draft"` 的节点，最后加一行：`待同步：N 项待确认上报`。',
  ].join('\n');

  const startedAt = Date.now();
  try {
    const completion = await client.chat.completions.create({
      model: llmConfig.model,
      temperature: 0.3,
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: `日报日期：${date}${windowLabel ? `（滚动统计窗口：${windowLabel}）` : ''}\n工作时间线节点：\n${JSON.stringify(nodes, null, 2)}`,
        },
      ],
    });
    const usage = extractTokenUsage(completion.usage, completion.model || llmConfig.model, startedAt);

    const content = completion.choices[0]?.message?.content?.trim();
    if (!content) {
      const reason = 'LLM 返回空日报内容';
      console.warn(`[llm] ${reason}，已跳过不可读兜底摘要`);
      return {
        date,
        itemCount: items.length,
        usedLlm: false,
        windowLabel,
        usage,
        markdown: '',
        error: reason,
      };
    }

    return {
      date,
      itemCount: items.length,
      usedLlm: true,
      windowLabel,
      usage,
      markdown: content,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn('[llm] 日报生成调用失败，已跳过不可读兜底摘要:', reason);
    return {
      date,
      itemCount: items.length,
      usedLlm: false,
      windowLabel,
      markdown: '',
      error: reason,
    };
  }
}
