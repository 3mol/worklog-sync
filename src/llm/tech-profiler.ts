import { z } from 'zod';
import type { TimelineItem, WorkHighlight } from '../db/sqlite.js';
import {
  buildFallbackProfileMeta,
  type TechProfileMeta,
  type TechSkillNode,
} from '../services/tech-profile-rules.js';
import {
  createOpenAIClient,
  extractTokenUsage,
  type LlmTokenUsage,
  type SummarizerConfig,
} from './summarizer.js';

const TechProfileOutputSchema = z.object({
  personaTitle: z.string().trim().min(1).max(80),
  coreStrengths: z.array(z.string().trim().min(1).max(120)).min(1).max(6),
  recentFocus: z.string().trim().min(1).max(300),
  growthSuggestions: z.array(z.string().trim().min(1).max(200)).min(1).max(4),
  skillNotes: z
    .array(
      z.object({
        slug: z.string().trim().min(1),
        summary: z.string().trim().min(1).max(200),
      }),
    )
    .default([]),
});

export interface SynthesizedTechProfile {
  nodes: TechSkillNode[];
  meta: TechProfileMeta;
  usedLlm: boolean;
  usage?: LlmTokenUsage;
}

export async function synthesizeTechProfileWithLlm(
  input: {
    nodes: TechSkillNode[];
    items: TimelineItem[];
    highlights: WorkHighlight[];
  },
  llmConfig: SummarizerConfig,
): Promise<SynthesizedTechProfile> {
  const { nodes, items, highlights } = input;
  const fallbackMeta = buildFallbackProfileMeta(nodes, items);

  if (nodes.length === 0 || !llmConfig.apiKey) {
    return {
      nodes,
      meta: fallbackMeta,
      usedLlm: false,
    };
  }

  const client = createOpenAIClient(llmConfig);
  const startedAt = Date.now();
  let usage: LlmTokenUsage | undefined;

  const payload = {
    totalItems: items.length,
    skills: nodes.slice(0, 30).map((n) => ({
      slug: n.slug,
      name: n.name,
      domain: n.domain,
      level: n.level,
      hours: Number((n.totalMinutes / 60).toFixed(1)),
      evidenceCount: n.evidenceCount,
      span: `${n.firstSeenDate} ~ ${n.lastSeenDate}`,
    })),
    recentHighlights: highlights.slice(0, 10).map((h) => ({
      title: h.title,
      project: h.project,
      techValue: h.techValue,
    })),
    recentItems: items.slice(-25).map((i) => ({
      date: i.date,
      project: i.project,
      category: i.category,
      title: i.title,
    })),
  };

  const systemPrompt = [
    '你是一个资深工程能力顾问，负责根据工程师真实的历史工作记录与已提取的技能权重，生成客观、有洞察的「个人技术画像」。',
    '请严格输出合法 JSON 对象，格式如下：',
    '{',
    '  "personaTitle": "8-18字的个人技术定位标签（如：全栈偏后端 · AI 工程化实践者）",',
    '  "coreStrengths": ["3-5条核心技术优势，每条不超过45字，结合真实投入时长或成果"],',
    '  "recentFocus": "一句话概括近期的技术深耕方向与主线项目",',
    '  "growthSuggestions": ["1-3条务实的下一步能力演进建议"],',
    '  "skillNotes": [ { "slug": "输入skills中的slug", "summary": "结合真实工作场景的一句话能力注记（15-40字）" } ]',
    '}',
    '要求：',
    '1. 严格基于输入数据归纳，不要编造未出现的技术栈或项目。',
    '2. skillNotes 请覆盖排名前 12 个核心技能的 slug，给出贴合用户实际工作的具体注记。',
  ].join('\n');

  try {
    const completion = await client.chat.completions.create({
      model: llmConfig.model,
      temperature: 0.25,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: `请基于以下历史技能统计与近期工作摘要生成个人技术画像：\n${JSON.stringify(payload, null, 2)}`,
        },
      ],
    });

    usage = extractTokenUsage(
      completion.usage,
      completion.model || llmConfig.model,
      startedAt,
    );

    const rawText = completion.choices[0]?.message?.content ?? '';
    const parsedJson = JSON.parse(rawText);
    const parsed = TechProfileOutputSchema.safeParse(parsedJson);
    if (!parsed.success) {
      console.warn('[llm] 个人技术画像结构校验失败，已回退到本地规则归纳');
      return { nodes, meta: fallbackMeta, usedLlm: false, usage };
    }

    const noteMap = new Map(parsed.data.skillNotes.map((n) => [n.slug, n.summary]));
    const enrichedNodes = nodes.map((node) => {
      const note = noteMap.get(node.slug);
      return note ? { ...node, summary: note } : node;
    });

    const meta: TechProfileMeta = {
      personaTitle: parsed.data.personaTitle,
      coreStrengths: parsed.data.coreStrengths,
      recentFocus: parsed.data.recentFocus,
      growthSuggestions: parsed.data.growthSuggestions,
      totalItemsAnalyzed: fallbackMeta.totalItemsAnalyzed,
      totalMinutesAnalyzed: fallbackMeta.totalMinutesAnalyzed,
      usedLlm: true,
      updatedAt: Date.now(),
    };

    return {
      nodes: enrichedNodes,
      meta,
      usedLlm: true,
      usage,
    };
  } catch (err) {
    console.warn('[llm] 生成个人技术画像失败，已回退到本地规则归纳:', err);
    return { nodes, meta: fallbackMeta, usedLlm: false, usage };
  }
}
