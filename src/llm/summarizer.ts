import OpenAI from 'openai';
import { z } from 'zod';
import type { ActivityBlock } from '../scanners/types.js';
import type { NewTimelineItem, TimelineItem } from '../db/sqlite.js';

const TimelineOutputSchema = z.object({
  items: z.array(
    z.object({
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

export interface SummarizerConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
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

    return {
      date: block.date,
      startTime: block.startTime,
      endTime: block.endTime,
      project: block.project,
      title,
      summary: `共 ${block.prompts.length} 条交互：${samplePrompts}`,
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
): Promise<{ items: NewTimelineItem[]; usedLlm: boolean }> {
  if (blocks.length === 0) {
    return { items: [], usedLlm: false };
  }

  if (!llmConfig.apiKey) {
    return { items: fallbackSummarize(blocks), usedLlm: false };
  }

  const client = new OpenAI({
    apiKey: llmConfig.apiKey,
    baseURL: llmConfig.baseUrl,
  });

  const payload = blocks.map((b, idx) => ({
    index: idx,
    source: b.source,
    project: b.project,
    date: b.date,
    startTime: b.startTime,
    endTime: b.endTime,
    prompts: b.prompts.slice(0, 25),
  }));

  const systemPrompt = [
    '你是一个研发工作日志整理助手。',
    '你会收到用户在 AI 编程助手（如 Claude Code）中的原始对话片段（按项目与时间段聚类）。',
    '请过滤掉无意义的碎语、单纯的报错粘贴或闲聊，把同一时间段内的工作提炼为领导能看懂的工作时间线。',
    '请严格输出 JSON 对象，格式为：{ "items": [ { "date": "YYYY-MM-DD", "startTime": "HH:mm", "endTime": "HH:mm", "project": "项目名", "title": "15-25字工作标题", "summary": "1-2句清晰产出摘要", "category": "功能开发|Bug修复|方案调研|重构优化|运维配置|其他", "meaningful": true } ] }。',
    '如果某个片段确实只是纯闲聊或无实质工作内容，将 meaningful 设为 false，但仍尽量合并同类连续任务，保持时间线精简。',
  ].join('\n');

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

  const rawText = completion.choices[0]?.message?.content ?? '';
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    return { items: fallbackSummarize(blocks), usedLlm: false };
  }

  const parsed = TimelineOutputSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return { items: fallbackSummarize(blocks), usedLlm: false };
  }

  const totalRaw = blocks.reduce((acc, b) => acc + b.prompts.length, 0);
  const isBlankOrNa = (v: string) => !v || /^(n\/?a|unknown|none|null|-+)$/i.test(v.trim());

  const items: NewTimelineItem[] = parsed.data.items.map((item, idx) => {
    const fallbackBlock = blocks[idx] ?? blocks[0];
    return {
      date: isBlankOrNa(item.date) ? fallbackBlock.date : item.date,
      startTime: isBlankOrNa(item.startTime) ? fallbackBlock.startTime : item.startTime,
      endTime: isBlankOrNa(item.endTime) ? fallbackBlock.endTime : item.endTime,
      project: isBlankOrNa(item.project) ? fallbackBlock.project : item.project,
      title: item.title,
      summary: item.summary,
      category: item.category,
      source: fallbackBlock.source ?? 'claude-code',
      selected: item.meaningful,
      rawCount:
        blocks[idx]?.prompts.length ??
        Math.max(1, Math.round(totalRaw / parsed.data.items.length)),
    };
  });

  return { items, usedLlm: true };
}

export interface DailyReport {
  date: string;
  markdown: string;
  itemCount: number;
  usedLlm: boolean;
}

function fallbackDailyReport(date: string, items: TimelineItem[]): DailyReport {
  const byProject = new Map<string, TimelineItem[]>();
  for (const item of items) {
    const list = byProject.get(item.project) ?? [];
    list.push(item);
    byProject.set(item.project, list);
  }

  const sections: string[] = [];
  for (const [project, list] of byProject.entries()) {
    const lines = list.map(
      (i) => `- **${i.startTime}-${i.endTime}** [${i.category}] ${i.title}\n  ${i.summary}`,
    );
    sections.push(`**📁 ${project}**\n${lines.join('\n')}`);
  }

  return {
    date,
    itemCount: items.length,
    usedLlm: false,
    markdown: `今日共记录 **${items.length}** 个工作节点：\n\n${sections.join('\n\n')}`,
  };
}

export async function generateDailyReport(
  date: string,
  items: TimelineItem[],
  llmConfig: SummarizerConfig,
): Promise<DailyReport> {
  if (items.length === 0) {
    return { date, itemCount: 0, usedLlm: false, markdown: '' };
  }

  if (!llmConfig.apiKey) {
    return fallbackDailyReport(date, items);
  }

  const client = new OpenAI({
    apiKey: llmConfig.apiKey,
    baseURL: llmConfig.baseUrl,
  });

  const nodes = items.map((i) => ({
    time: `${i.startTime}-${i.endTime}`,
    project: i.project,
    category: i.category,
    title: i.title,
    summary: i.summary,
    status: i.status,
  }));

  const systemPrompt = [
    '你是一个研发日报汇总助手。',
    '请根据当天已经整理好的工作时间线节点，生成一份简洁、结构清晰的中文工作日报（Markdown 格式，适配飞书卡片展示）。',
    '结构建议：',
    '1. **今日概览**：1-2句话总结今天主要推进的事项和产出。',
    '2. **核心工作节点**：按项目分组列出重点工作（保留时间段和关键结果，合并重复琐碎项）。',
    '3. **待同步提醒**：如有未上报多维表格的节点，简短提示。',
    '要求：克制、精准、不要编造未提供的事实。',
  ].join('\n');

  const completion = await client.chat.completions.create({
    model: llmConfig.model,
    temperature: 0.3,
    messages: [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: `日期：${date}\n今日时间线节点：\n${JSON.stringify(nodes, null, 2)}`,
      },
    ],
  });

  const content = completion.choices[0]?.message?.content?.trim();
  if (!content) {
    return fallbackDailyReport(date, items);
  }

  return {
    date,
    itemCount: items.length,
    usedLlm: true,
    markdown: content,
  };
}
