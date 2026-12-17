import { z } from 'zod';
import type { TimelineItem, WorkHighlight } from '../db/sqlite.js';
import { computeItemInterval, getMonthKey } from '../services/analytics.js';
import {
  buildFallbackProfileMeta,
  capSkillsPerDomain,
  computeDomainNetActiveMinutes,
  computeLevelFromXp,
  computeNetActiveMinutes,
  isBusinessFeatureSkillName,
  type TechDomainKey,
  type TechProfileMeta,
  type TechSkillNode,
  type TechSkillPeriodStat,
} from '../services/tech-profile-rules.js';
import {
  createOpenAIClient,
  extractTokenUsage,
  type LlmTokenUsage,
  type SummarizerConfig,
} from './summarizer.js';

const DomainEnum = z.enum([
  'frontend',
  'backend',
  'data',
  'devops',
  'ai_engineering',
  'architecture',
]);

const TechProfileOutputSchema = z.object({
  personaTitle: z.string().trim().min(1).max(80),
  coreStrengths: z.array(z.string().trim().min(1).max(120)).min(1).max(6),
  recentFocus: z.string().trim().min(1).max(300),
  growthSuggestions: z.array(z.string().trim().min(1).max(200)).min(1).max(4),
  dropSlugs: z.array(z.string().trim().min(1)).default([]),
  skillAdjustments: z
    .array(
      z.object({
        slug: z.string().trim().min(1),
        name: z.string().trim().min(1).max(40).optional(),
        domain: DomainEnum.optional(),
        summary: z.string().trim().min(1).max(200),
      }),
    )
    .default([]),
  discoveredSkills: z
    .array(
      z.object({
        slug: z.string().trim().min(1).max(48),
        name: z.string().trim().min(1).max(40),
        domain: DomainEnum,
        summary: z.string().trim().min(1).max(200),
        evidenceItemIds: z.array(z.number().int()).min(1).max(20),
      }),
    )
    .max(3)
    .default([]),
});

export interface SynthesizedTechProfile {
  nodes: TechSkillNode[];
  periodStats: TechSkillPeriodStat[];
  meta: TechProfileMeta;
  usedLlm: boolean;
  usage?: LlmTokenUsage;
}

function buildProjectDigest(items: TimelineItem[]) {
  const byProject = new Map<
    string,
    {
      minutes: number;
      items: TimelineItem[];
      categories: Map<string, number>;
    }
  >();

  for (const item of items) {
    const mins = computeItemInterval(item).durationMinutes;
    let entry = byProject.get(item.project);
    if (!entry) {
      entry = { minutes: 0, items: [], categories: new Map() };
      byProject.set(item.project, entry);
    }
    entry.minutes += mins;
    entry.items.push(item);
    entry.categories.set(item.category, (entry.categories.get(item.category) ?? 0) + 1);
  }

  return [...byProject.entries()]
    .sort((a, b) => b[1].minutes - a[1].minutes)
    .slice(0, 15)
    .map(([project, entry]) => {
      const topCategories = [...entry.categories.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([cat]) => cat);

      // Evenly sample up to 8 titles across the entire project timeline
      const step = Math.max(1, Math.floor(entry.items.length / 8));
      const sampled: string[] = [];
      for (let i = 0; i < entry.items.length && sampled.length < 8; i += step) {
        sampled.push(`${entry.items[i].date}: ${entry.items[i].title}`);
      }

      return {
        project,
        hours: Number((entry.minutes / 60).toFixed(1)),
        itemCount: entry.items.length,
        topCategories,
        sampleTitles: sampled,
      };
    });
}

function sampleRepresentativeItems(items: TimelineItem[], limit = 60) {
  if (items.length <= limit) {
    return items.map((i) => ({
      id: i.id,
      date: i.date,
      project: i.project,
      category: i.category,
      title: i.title,
    }));
  }
  const step = items.length / limit;
  const out = [];
  for (let i = 0; i < limit; i += 1) {
    const item = items[Math.min(items.length - 1, Math.floor(i * step))];
    out.push({
      id: item.id,
      date: item.date,
      project: item.project,
      category: item.category,
      title: item.title,
    });
  }
  return out;
}

export async function synthesizeTechProfileWithLlm(
  input: {
    nodes: TechSkillNode[];
    periodStats: TechSkillPeriodStat[];
    items: TimelineItem[];
    highlights: WorkHighlight[];
    rangeLabel?: string;
    analyzedProjects?: string[];
  },
  llmConfig: SummarizerConfig,
): Promise<SynthesizedTechProfile> {
  const { nodes, periodStats, items, highlights, rangeLabel, analyzedProjects } = input;
  const fallbackMeta = buildFallbackProfileMeta(nodes, items, {
    rangeLabel,
    analyzedProjects,
  });

  if (nodes.length === 0 || !llmConfig.apiKey) {
    return {
      nodes,
      periodStats,
      meta: fallbackMeta,
      usedLlm: false,
    };
  }

  const client = createOpenAIClient(llmConfig);
  const startedAt = Date.now();
  let usage: LlmTokenUsage | undefined;
  const itemMap = new Map(items.map((i) => [i.id, i]));

  const payload = {
    scope: {
      rangeLabel: fallbackMeta.rangeLabel,
      totalItems: items.length,
      totalHours: Number((fallbackMeta.totalMinutesAnalyzed / 60).toFixed(1)),
      projects: fallbackMeta.analyzedProjects.slice(0, 20),
    },
    projectDigest: buildProjectDigest(items),
    candidateSkills: nodes.slice(0, 32).map((n) => ({
      slug: n.slug,
      name: n.name,
      domain: n.domain,
      level: n.level,
      hours: Number((n.totalMinutes / 60).toFixed(1)),
      evidenceCount: n.evidenceCount,
      span: `${n.firstSeenDate} ~ ${n.lastSeenDate}`,
      sampleTitles: n.sampleItemIds
        .slice(0, 3)
        .map((id) => itemMap.get(id)?.title)
        .filter((t): t is string => Boolean(t)),
    })),
    recentHighlights: highlights.slice(0, 10).map((h) => ({
      title: h.title,
      project: h.project,
      techValue: h.techValue,
    })),
    representativeItems: sampleRepresentativeItems(items, 60),
  };

  const systemPrompt = [
    '你是一个资深工程能力顾问，负责审核规则预提取的候选技能，并基于全量工作摘要修正误归类、提炼真实能力与生成「个人技术画像」。',
    '请严格输出合法 JSON 对象，格式如下：',
    '{',
    '  "personaTitle": "8-18字的个人技术定位标签",',
    '  "coreStrengths": ["3-5条核心技术优势，结合真实投入时长或项目成果"],',
    '  "recentFocus": "一句话概括近期深耕方向与主线项目",',
    '  "growthSuggestions": ["1-3条务实的演进建议"],',
    '  "dropSlugs": ["明显因关键词误匹配的候选slug（例如仅在非前端项目中出现却误判为前端组件等）"],',
    '  "skillAdjustments": [',
    '    {',
    '      "slug": "candidateSkills中的slug",',
    '      "domain": "frontend | backend | data | devops | ai_engineering | architecture（仅当当前domain不准确时调整）",',
    '      "summary": "结合用户真实工作内容的一句话能力注记（15-40字）"',
    '    }',
    '  ],',
    '  "discoveredSkills": [',
    '    {',
    '      "slug": "英文kebab-case标识",',
    '      "name": "技能展示名",',
    '      "domain": "frontend | backend | data | devops | ai_engineering | architecture",',
    '      "summary": "一句话能力注记",',
    '      "evidenceItemIds": [12, 15]',
    '    }',
    '  ]',
    '}',
    '重要约束：',
    '1. 只保留通用、可迁移的工程技术能力或标准技术栈（如 TypeScript、Java / Spring、MySQL、Redis、Kafka、第三方接口集成、架构设计与重构、复杂故障排障、LLM 应用开发等）。',
    '2. 严禁把具体业务模块、业务平台对接或需求名称当作技术技能！例如「速卖通平台对接」「多仓对接」「订单同步」「商品上架」「XX系统改造」都是业务需求而非技术能力，绝不能输出在 discoveredSkills 或 name 中；外部平台/仓库对接类工作应统一归入通用的「第三方接口集成」。',
    '3. 仔细检查 candidateSkills 的 sampleTitles：如果某个技能因关键词误匹配（如仅用 Claude Code 写后端业务代码本身并不是 AI Agent 开发；出现 token 字样指 LLM Token 而非鉴权），或属于偶然低价值噪声，请将其 slug 放入 dropSlugs，保持全树精炼在 8~16 个核心技能（每个主干不超过 4 个）。',
    '4. skillAdjustments 请覆盖保留的核心技能，若候选技能的 domain 归类有偏差，请通过 domain 字段纠正到这 6 个主干中最合适的一个。',
    '5. 若 projectDigest 中有明显标准技术栈/中间件未出现在 candidateSkills 中，可通过 discoveredSkills 补充（最多 3 项），evidenceItemIds 只能填写 representativeItems 中真实存在的整数 id。',
  ].join('\n');

  try {
    const completion = await client.chat.completions.create({
      model: llmConfig.model,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: `请基于以下完整范围的工作摘要审核并生成个人技术画像：\n${JSON.stringify(payload, null, 2)}`,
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
      return { nodes, periodStats, meta: fallbackMeta, usedLlm: false, usage };
    }

    const dropSet = new Set(parsed.data.dropSlugs);
    const adjMap = new Map(parsed.data.skillAdjustments.map((a) => [a.slug, a]));

    // Safeguard: never allow LLM dropSlugs to wipe out all nodes
    let refinedNodes = nodes.filter((n) => !dropSet.has(n.slug));
    if (refinedNodes.length === 0) {
      refinedNodes = [...nodes];
      dropSet.clear();
    }

    refinedNodes = refinedNodes.map((node) => {
      const adj = adjMap.get(node.slug);
      if (!adj) return node;
      const nextName =
        adj.name && !isBusinessFeatureSkillName(adj.name) ? adj.name : node.name;
      return {
        ...node,
        name: nextName,
        domain: (adj.domain ?? node.domain) as TechDomainKey,
        summary: adj.summary || node.summary,
      };
    });

    let refinedPeriodStats = periodStats.filter((s) => !dropSet.has(s.skillSlug));
    const existingSlugSet = new Set(refinedNodes.map((n) => n.slug));
    const nowMs = Date.now();

    for (const disc of parsed.data.discoveredSkills) {
      if (isBusinessFeatureSkillName(disc.name)) continue;
      const cleanSlug = disc.slug.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
      if (!cleanSlug || existingSlugSet.has(cleanSlug)) continue;
      const validIds = [...new Set(disc.evidenceItemIds)].filter((id) => itemMap.has(id));
      if (validIds.length === 0) continue;

      const matchedItems = validIds.map((id) => itemMap.get(id)!);
      const totalMinutes = computeNetActiveMinutes(matchedItems);
      const dates = matchedItems.map((it) => it.date).sort();
      const xp = Math.round(totalMinutes + matchedItems.length * 20);

      refinedNodes.push({
        slug: cleanSlug,
        name: disc.name,
        domain: disc.domain,
        level: computeLevelFromXp(xp),
        xp,
        totalMinutes,
        evidenceCount: matchedItems.length,
        firstSeenDate: dates[0],
        lastSeenDate: dates[dates.length - 1],
        summary: disc.summary,
        sampleItemIds: validIds.slice(0, 10),
        updatedAt: nowMs,
      });
      existingSlugSet.add(cleanSlug);

      const byMonth = new Map<string, TimelineItem[]>();
      for (const it of matchedItems) {
        const mk = getMonthKey(it.date);
        const list = byMonth.get(mk) ?? [];
        list.push(it);
        byMonth.set(mk, list);
      }
      const sortedMonths = [...byMonth.entries()].sort((a, b) => a[0].localeCompare(b[0]));
      for (const [idx, [periodKey, monthItems]] of sortedMonths.entries()) {
        refinedPeriodStats.push({
          periodKey,
          skillSlug: cleanSlug,
          minutes: computeNetActiveMinutes(monthItems),
          itemCount: monthItems.length,
          isNew: idx === 0,
          updatedAt: nowMs,
        });
      }
    }

    refinedNodes.sort(
      (a, b) => b.xp - a.xp || b.totalMinutes - a.totalMinutes || a.slug.localeCompare(b.slug),
    );
    refinedNodes = capSkillsPerDomain(refinedNodes, 4, 16);
    const keptSlugs = new Set(refinedNodes.map((n) => n.slug));
    refinedPeriodStats = refinedPeriodStats
      .filter((s) => keptSlugs.has(s.skillSlug))
      .sort((a, b) => b.periodKey.localeCompare(a.periodKey) || b.minutes - a.minutes);

    const meta: TechProfileMeta = {
      personaTitle: parsed.data.personaTitle,
      coreStrengths: parsed.data.coreStrengths,
      recentFocus: parsed.data.recentFocus,
      growthSuggestions: parsed.data.growthSuggestions,
      rangeLabel: fallbackMeta.rangeLabel,
      analyzedProjects: fallbackMeta.analyzedProjects,
      monthlyActiveMinutes: fallbackMeta.monthlyActiveMinutes,
      domainActiveMinutes: computeDomainNetActiveMinutes(refinedNodes, items),
      totalItemsAnalyzed: fallbackMeta.totalItemsAnalyzed,
      totalMinutesAnalyzed: fallbackMeta.totalMinutesAnalyzed,
      usedLlm: true,
      updatedAt: nowMs,
    };

    return {
      nodes: refinedNodes,
      periodStats: refinedPeriodStats,
      meta,
      usedLlm: true,
      usage,
    };
  } catch (err) {
    console.warn('[llm] 生成个人技术画像失败，已回退到本地规则归纳:', err);
    return { nodes, periodStats, meta: fallbackMeta, usedLlm: false, usage };
  }
}
