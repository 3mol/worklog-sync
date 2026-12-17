import { getRuntimeConfig } from '../config-store.js';
import type {
  TimelineItem,
  WorkHighlight,
  WorklogDatabase,
} from '../db/sqlite.js';
import { synthesizeTechProfileWithLlm } from '../llm/tech-profiler.js';
import { formatLocalDate, getStartOfLocalDay, getTodayLocalDate } from './pipeline.js';
import {
  TECH_DOMAINS,
  extractRuleBasedSkills,
  type MonthlyEvolutionPoint,
  type TechDomainBranch,
  type TechDomainKey,
  type TechProfileOverview,
  type TechSkillNode,
} from './tech-profile-rules.js';

export function buildMonthlyEvolution(
  nodes: TechSkillNode[],
  periodStats: ReturnType<WorklogDatabase['listTechSkillPeriodStats']>,
  monthlyActiveMinutes?: Record<string, number>,
  maxMonths = 6,
): MonthlyEvolutionPoint[] {
  if (periodStats.length === 0) return [];

  const nodeMap = new Map(nodes.map((n) => [n.slug, n]));
  const byMonth = new Map<
    string,
    {
      maxSkillMinutes: number;
      domainMinutes: Record<TechDomainKey, number>;
      newSkills: Array<{ slug: string; name: string; domain: TechDomainKey }>;
    }
  >();

  for (const stat of periodStats) {
    const node = nodeMap.get(stat.skillSlug);
    if (!node) continue;

    let entry = byMonth.get(stat.periodKey);
    if (!entry) {
      entry = {
        maxSkillMinutes: 0,
        domainMinutes: {
          frontend: 0,
          backend: 0,
          data: 0,
          devops: 0,
          ai_engineering: 0,
          architecture: 0,
        },
        newSkills: [],
      };
      byMonth.set(stat.periodKey, entry);
    }

    entry.maxSkillMinutes = Math.max(entry.maxSkillMinutes, stat.minutes);
    entry.domainMinutes[node.domain] =
      (entry.domainMinutes[node.domain] ?? 0) + stat.minutes;

    if (stat.isNew) {
      entry.newSkills.push({
        slug: node.slug,
        name: node.name,
        domain: node.domain,
      });
    }
  }

  return [...byMonth.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, maxMonths)
    .reverse()
    .map(([periodKey, val]) => ({
      periodKey,
      totalMinutes: monthlyActiveMinutes?.[periodKey] ?? val.maxSkillMinutes,
      domainMinutes: val.domainMinutes,
      newSkills: val.newSkills.slice(0, 6),
    }));
}

export function getTechProfileOverview(db: WorklogDatabase): TechProfileOverview {
  const nodes = db.listTechSkillNodes();
  const periodStats = db.listTechSkillPeriodStats();
  const meta = db.getTechProfileMeta();

  const totalMinutes =
    meta?.totalMinutesAnalyzed ??
    nodes.reduce((max, n) => Math.max(max, n.totalMinutes), 0);

  const rawBranches = TECH_DOMAINS.map((def) => {
    const domainNodes = nodes.filter((n) => n.domain === def.key);
    const branchXp = domainNodes.reduce((sum, n) => sum + n.xp, 0);
    const fallbackMinutes = domainNodes.reduce(
      (max, n) => Math.max(max, n.totalMinutes),
      0,
    );
    const branchMinutes =
      meta?.domainActiveMinutes?.[def.key] ?? Math.min(totalMinutes, fallbackMinutes);
    return {
      def,
      domainNodes,
      branchMinutes,
      branchXp,
    };
  });

  const totalBranchWeight = rawBranches.reduce((sum, b) => sum + b.branchMinutes, 0);
  const branches: TechDomainBranch[] = rawBranches.map(
    ({ def, domainNodes, branchMinutes, branchXp }) => ({
      key: def.key,
      label: def.label,
      shortLabel: def.shortLabel,
      color: def.color,
      totalMinutes: branchMinutes,
      totalXp: branchXp,
      ratio:
        totalBranchWeight > 0
          ? Number((branchMinutes / totalBranchWeight).toFixed(4))
          : 0,
      nodeCount: domainNodes.length,
      nodes: domainNodes,
    }),
  );

  return {
    hasData: nodes.length > 0 && meta !== null,
    meta,
    branches,
    totalMinutes,
    totalSkills: nodes.length,
    monthlyEvolution: buildMonthlyEvolution(
      nodes,
      periodStats,
      meta?.monthlyActiveMinutes,
    ),
  };
}

export async function refreshTechProfile(
  db: WorklogDatabase,
  options: { rangeDays?: number } = {},
): Promise<TechProfileOverview> {
  const excludeSet = new Set(db.getExcludeProjects());
  const todayStr = getTodayLocalDate();

  let allItems: TimelineItem[];
  let startBound = '';
  if (typeof options.rangeDays === 'number' && options.rangeDays > 0) {
    startBound = formatLocalDate(getStartOfLocalDay(options.rangeDays - 1));
    allItems = db.listTimelineItemsByDateRange(startBound, todayStr);
  } else {
    allItems = db.listTimelineItemsByDateRange('1970-01-01', todayStr);
  }

  const items = allItems
    .filter((i) => i.status !== 'ignored' && !excludeSet.has(i.project))
    .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));

  if (items.length === 0) {
    return getTechProfileOverview(db);
  }

  const rangeLabel =
    typeof options.rangeDays === 'number' && options.rangeDays > 0
      ? `近 ${options.rangeDays} 天 (${startBound} ~ ${todayStr})`
      : `全部历史 (${items[0].date} ~ ${items[items.length - 1].date})`;

  const { nodes, periodStats } = extractRuleBasedSkills(items);

  const highlights: WorkHighlight[] = [
    ...db.listPeriodicReports('month').flatMap((r) => r.highlights),
    ...db.listPeriodicReports('week').flatMap((r) => r.highlights),
  ];

  const cfg = getRuntimeConfig(db);
  const synthesized = await synthesizeTechProfileWithLlm(
    { nodes, periodStats, items, highlights, rangeLabel },
    {
      apiKey: cfg.openaiApiKey,
      baseUrl: cfg.openaiBaseUrl,
      model: cfg.openaiModel,
    },
  );

  if (synthesized.usage) {
    db.recordTokenUsage({
      operation: 'tech_profile',
      model: synthesized.usage.model,
      targetDate:
        typeof options.rangeDays === 'number' && options.rangeDays > 0
          ? `last-${options.rangeDays}d`
          : 'all',
      promptTokens: synthesized.usage.promptTokens,
      completionTokens: synthesized.usage.completionTokens,
      totalTokens: synthesized.usage.totalTokens,
      durationMs: synthesized.usage.durationMs,
      success: synthesized.usedLlm,
    });
  }

  db.replaceTechProfileData(synthesized.nodes, synthesized.periodStats, synthesized.meta);
  return getTechProfileOverview(db);
}

export function getSkillEvidence(
  db: WorklogDatabase,
  slug: string,
): {
  node: TechSkillNode;
  items: TimelineItem[];
  relatedHighlights: Array<{
    periodType: 'week' | 'month';
    periodKey: string;
    highlight: WorkHighlight;
  }>;
} | null {
  const node = db.getTechSkillNode(slug);
  if (!node) return null;

  const items =
    node.sampleItemIds.length > 0
      ? db
          .getItemsByIds(node.sampleItemIds)
          .sort((a, b) => b.date.localeCompare(a.date) || b.startTime.localeCompare(a.startTime))
      : [];

  const sampleSet = new Set(node.sampleItemIds);
  const relatedHighlights: Array<{
    periodType: 'week' | 'month';
    periodKey: string;
    highlight: WorkHighlight;
  }> = [];

  for (const periodType of ['month', 'week'] as const) {
    for (const report of db.listPeriodicReports(periodType)) {
      for (const highlight of report.highlights) {
        if (highlight.evidenceItemIds.some((id) => sampleSet.has(id))) {
          relatedHighlights.push({
            periodType,
            periodKey: report.periodKey,
            highlight,
          });
        }
      }
    }
  }

  return {
    node,
    items,
    relatedHighlights: relatedHighlights.slice(0, 6),
  };
}
