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
    '请严格输出 JSON 对象，格式为：{ "items": [ { "blockIds": [0, 1], "date": "YYYY-MM-DD", "startTime": "HH:mm", "endTime": "HH:mm", "project": "项目名", "title": "15-25字工作标题", "summary": "1-2句清晰产出摘要", "category": "功能开发|Bug修复|方案调研|重构优化|运维配置|其他", "meaningful": true } ] }。',
    '重要：不要编造时间，必须使用输入中的 date/startTime/endTime（若合并多个片段，取最早 startTime 和最晚 endTime）；绝对不要输出 NA。',
  ].join('\n');

  let rawText = '';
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
  } catch (err) {
    console.warn('[llm] 调用失败，已回退到本地规则整理:', err);
    return { items: fallbackSummarize(blocks), usedLlm: false };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    console.warn('[llm] 返回非合法 JSON，已回退到本地规则整理');
    return { items: fallbackSummarize(blocks), usedLlm: false };
  }

  const parsed = TimelineOutputSchema.safeParse(parsedJson);
  if (!parsed.success) {
    console.warn('[llm] 返回结构校验失败，已回退到本地规则整理');
    return { items: fallbackSummarize(blocks), usedLlm: false };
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
