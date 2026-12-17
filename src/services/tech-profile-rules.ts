import type { RawActivityRecord, TimelineItem } from '../db/sqlite.js';
import { computeItemInterval, getMonthKey, mergeIntervalMinutes } from './analytics.js';

export type TechDomainKey =
  | 'frontend'
  | 'backend'
  | 'data'
  | 'devops'
  | 'ai_engineering'
  | 'architecture';

export interface TechDomainDef {
  key: TechDomainKey;
  label: string;
  shortLabel: string;
  color: string;
  description: string;
}

export const TECH_DOMAINS: TechDomainDef[] = [
  {
    key: 'frontend',
    label: '前端与交互',
    shortLabel: '前端交互',
    color: '#3b82f6',
    description: 'TypeScript、UI 组件、浏览器交互、可视化与样式工程',
  },
  {
    key: 'backend',
    label: '后端与服务',
    shortLabel: '后端服务',
    color: '#10b981',
    description: 'Node.js / Java / Python / Go 服务端开发、接口设计与并发处理',
  },
  {
    key: 'data',
    label: '数据与存储',
    shortLabel: '数据存储',
    color: '#f59e0b',
    description: 'SQLite / SQL / Redis、数据建模迁移、工时统计与生产数据治理',
  },
  {
    key: 'devops',
    label: '工程化与运维',
    shortLabel: '工程运维',
    color: '#06b6d4',
    description: 'Git 工作流、CI/CD、Linux/Systemd、飞书集成与脚本提效',
  },
  {
    key: 'ai_engineering',
    label: 'AI 协作与提效',
    shortLabel: 'AI 工程',
    color: '#a855f7',
    description: 'LLM 应用开发、Prompt 工程、AI Agent 协作与自动化工作流编排',
  },
  {
    key: 'architecture',
    label: '架构与排障',
    shortLabel: '架构排障',
    color: '#f43f5e',
    description: '架构重构、复杂故障根因定位、性能优化、方案选型与测试保障',
  },
];

export interface TechSkillNode {
  slug: string;
  name: string;
  domain: TechDomainKey;
  level: number;
  xp: number;
  totalMinutes: number;
  evidenceCount: number;
  firstSeenDate: string;
  lastSeenDate: string;
  summary: string;
  sampleItemIds: number[];
  updatedAt: number;
}

export interface TechSkillPeriodStat {
  periodKey: string;
  skillSlug: string;
  minutes: number;
  itemCount: number;
  isNew: boolean;
  updatedAt: number;
}

export interface TechProfileMeta {
  personaTitle: string;
  coreStrengths: string[];
  recentFocus: string;
  growthSuggestions: string[];
  rangeLabel: string;
  analyzedProjects: string[];
  monthlyActiveMinutes?: Record<string, number>;
  domainActiveMinutes?: Record<TechDomainKey, number>;
  totalItemsAnalyzed: number;
  totalMinutesAnalyzed: number;
  usedLlm: boolean;
  updatedAt: number;
}

export interface TechDomainBranch {
  key: TechDomainKey;
  label: string;
  shortLabel: string;
  color: string;
  totalMinutes: number;
  totalXp: number;
  ratio: number;
  nodeCount: number;
  nodes: TechSkillNode[];
}

export interface MonthlyEvolutionPoint {
  periodKey: string;
  totalMinutes: number;
  domainMinutes: Record<TechDomainKey, number>;
  newSkills: Array<{ slug: string; name: string; domain: TechDomainKey }>;
}

export interface TechProfileOverview {
  hasData: boolean;
  meta: TechProfileMeta | null;
  branches: TechDomainBranch[];
  totalMinutes: number;
  totalSkills: number;
  monthlyEvolution: MonthlyEvolutionPoint[];
}

interface SkillCatalogEntry {
  slug: string;
  name: string;
  domain: TechDomainKey;
  patterns: RegExp[];
  categoryMatch?: RegExp;
  sourceMatch?: RegExp;
  defaultSummary: string;
}

const SKILL_CATALOG: SkillCatalogEntry[] = [
  // Frontend
  {
    slug: 'typescript',
    name: 'TypeScript',
    domain: 'frontend',
    patterns: [/\btypescript\b/i, /\btsc\b/i, /\.tsx?\b/i, /类型检查/, /typecheck/i],
    defaultSummary: '使用 TypeScript 进行严格类型建模与工程静态校验。',
  },
  {
    slug: 'javascript-esm',
    name: 'JavaScript / ESM',
    domain: 'frontend',
    patterns: [/\bjavascript\b/i, /\besm\b/i, /\.mjs\b/i, /node --check/i, /原生\s*js/i],
    defaultSummary: '编写与维护现代化 ESM JavaScript 模块与浏览器端脚本。',
  },
  {
    slug: 'react-preact',
    name: 'React / Preact',
    domain: 'frontend',
    patterns: [/\breact\b/i, /\bpreact\b/i, /\bhtm\b/i, /\bjsx\b/i, /前端组件|ui\s*组件|\bhooks?\b/i],
    defaultSummary: '基于组件化状态流构建响应式前端界面与交互逻辑。',
  },
  {
    slug: 'vue',
    name: 'Vue',
    domain: 'frontend',
    patterns: [/\bvue\b/i, /\bpinia\b/i, /\bnuxt\b/i, /element-?plus/i],
    defaultSummary: '基于 Vue 生态开发页面组件与前端状态管理。',
  },
  {
    slug: 'css-ui',
    name: 'CSS / 界面设计',
    domain: 'frontend',
    patterns: [/\bcss\b/i, /tailwind/i, /暗黑模式|主题切换|样式|排版|响应式|弹窗|modal/i],
    defaultSummary: '打磨界面视觉层次、双主题变量体系与交互体验细节。',
  },
  {
    slug: 'svg-viz',
    name: 'SVG / 数据可视化',
    domain: 'frontend',
    patterns: [/\bsvg\b/i, /甘特图|gantt|大饼图|环形图|donut|echarts|图表|技能树|可视化/i],
    defaultSummary: '构建基于 SVG/图表的交互式时间线与指标可视化视图。',
  },
  {
    slug: 'browser-perf',
    name: 'Web / 浏览器调试',
    domain: 'frontend',
    patterns: [/浏览器|webview|localStorage|前端路由|web\s*ui|\bdom\b/i],
    defaultSummary: '处理前端路由状态同步、本地缓存与跨端交互细节。',
  },

  // Backend
  {
    slug: 'nodejs',
    name: 'Node.js',
    domain: 'backend',
    patterns: [/\bnode\.?js\b/i, /\bhono\b/i, /\bexpress\b/i, /\bfastify\b/i, /\btsx\b/i, /服务端/],
    defaultSummary: '基于 Node.js 构建轻量高性能后端服务与异步任务管线。',
  },
  {
    slug: 'java-spring',
    name: 'Java / Spring',
    domain: 'backend',
    patterns: [/\bjava\b/i, /spring\s*boot/i, /\bmaven\b/i, /\bgradle\b/i, /\bmybatis\b/i, /\bjvm\b/i],
    defaultSummary: '进行 Java / Spring 生态业务开发与后端服务维护。',
  },
  {
    slug: 'python',
    name: 'Python',
    domain: 'backend',
    patterns: [/\bpython\b/i, /\bfastapi\b/i, /\bdjango\b/i, /\bpytest\b/i, /\.py\b/i],
    defaultSummary: '使用 Python 编写服务接口、数据处理脚本或自动化工具。',
  },
  {
    slug: 'golang',
    name: 'Go',
    domain: 'backend',
    patterns: [/\bgolang\b/i, /\bgo\.mod\b/i, /\bgin\b/i, /\bgoroutine\b/i],
    defaultSummary: '使用 Go 语言构建高并发后端组件与命令行工具。',
  },
  {
    slug: 'rust',
    name: 'Rust',
    domain: 'backend',
    patterns: [/\brust\b/i, /\bcargo\b/i, /\btokio\b/i],
    defaultSummary: '使用 Rust 开发高性能系统模块或 CLI 工具。',
  },
  {
    slug: 'rest-api',
    name: 'API 接口设计',
    domain: 'backend',
    patterns: [/\/api\//i, /\brest\b/i, /\bhttp\b/i, /接口|路由|endpoint|webhook|sse|websocket/i],
    defaultSummary: '设计与实现结构清晰、校验完备的服务端 HTTP/API 接口。',
  },
  {
    slug: 'concurrency',
    name: '并发与异步调度',
    domain: 'backend',
    patterns: [/并发|concurrency|线程池|异步队列|重试|retry|限流|分布式锁/i],
    defaultSummary: '设计有界并发、延迟重试与后台定时调度任务机制。',
  },
  {
    slug: 'auth-security',
    name: '权限与安全',
    domain: 'backend',
    patterns: [/鉴权|授权|权限|\bjwt\b|oauth|access.?token|hmac|签名|脱敏|安全|permission|rbac|\bsso\b/i],
    defaultSummary: '保障凭证脱敏、签名校验、接口授权与访问边界安全。',
  },

  // Data
  {
    slug: 'sqlite',
    name: 'SQLite',
    domain: 'data',
    patterns: [/sqlite/i, /node:sqlite/i, /worklog\.db/i, /kv_state/i],
    defaultSummary: '基于 SQLite 设计轻量本地持久化存储与并发安全查询。',
  },
  {
    slug: 'sql-rdbms',
    name: 'MySQL / PostgreSQL',
    domain: 'data',
    patterns: [/\bmysql\b/i, /\bpostgres/i, /慢查询|分库|事务锁/i],
    defaultSummary: '编写与调优关系型数据库 SQL、索引与事务处理逻辑。',
  },
  {
    slug: 'redis-cache',
    name: 'Redis / 缓存',
    domain: 'data',
    patterns: [/\bredis\b/i, /缓存|cache|ttl|分布式锁/i],
    defaultSummary: '运用缓存策略与键值存储提升系统响应与去重效率。',
  },
  {
    slug: 'data-modeling',
    name: '数据建模与迁移',
    domain: 'data',
    patterns: [/建表|schema|alter\s+table|迁移|migration|版本化|字段设计/i],
    defaultSummary: '设计向前兼容的数据库 Schema 演进与版本化存储模型。',
  },
  {
    slug: 'data-analytics',
    name: '数据统计与指标分析',
    domain: 'data',
    patterns: [/统计|占比|工时|汇总|聚合|analytics|metric|维度|切片|报表/i],
    defaultSummary: '构建多维度指标聚合算法与去重工时统计模型。',
  },
  {
    slug: 'prod-data-ops',
    name: '生产数据治理',
    domain: 'data',
    patterns: [/生产数据|订正|补数|对账|清洗|去重|dedup/i],
    categoryMatch: /生产数据/,
    defaultSummary: '严谨处理线上数据订正、补数迁移与幂等去重校验。',
  },

  // DevOps
  {
    slug: 'git-workflow',
    name: 'Git 工作流',
    domain: 'devops',
    patterns: [/\bgit\b/i, /worktree|rebase|merge|branch|pr\b|pull request|commit/i],
    sourceMatch: /^git$/i,
    defaultSummary: '熟练运用 Git 分支策略、Worktree 隔离与规范化 PR 协作。',
  },
  {
    slug: 'docker-k8s',
    name: 'Docker / 容器化',
    domain: 'devops',
    patterns: [/\bdocker\b/i, /k8s|kubernetes|容器|compose|镜像/i],
    defaultSummary: '通过容器化与编排配置保障应用环境一致性。',
  },
  {
    slug: 'cicd',
    name: 'CI/CD 流水线',
    domain: 'devops',
    patterns: [/github\s*actions|ci\/cd|workflow|pipeline|自动化测试|构建/i],
    defaultSummary: '搭建自动化构建、类型检查与持续集成验证流水线。',
  },
  {
    slug: 'linux-systemd',
    name: 'Linux / Systemd 运维',
    domain: 'devops',
    patterns: [/systemd|install\.sh|shell|bash|nginx|端口|进程|守护|部署/i],
    categoryMatch: /运维配置/,
    defaultSummary: '编写安装运维脚本与 Systemd 服务配置，提升部署可靠性。',
  },
  {
    slug: 'third-party-api',
    name: '第三方接口集成',
    domain: 'backend',
    patterns: [/飞书|feishu|lark|多维表格|bitable|开放平台|webhook|\bsdk\b|三方|外部接口|平台对接|仓.*对接/i],
    defaultSummary: '对接第三方开放平台、Webhook 回调、SDK 与外部系统数据同步。',
  },

  // AI Engineering
  {
    slug: 'llm-app',
    name: 'LLM 应用开发',
    domain: 'ai_engineering',
    patterns: [/\bllm\b|openai|claude|gemini|大模型|token|模型调用|summarizer/i],
    defaultSummary: '集成大语言模型能力实现工作日志提炼、周月报与智能辅助。',
  },
  {
    slug: 'prompt-engineering',
    name: 'Prompt 工程',
    domain: 'ai_engineering',
    patterns: [/prompt|提示词|system\s*prompt|少样本|few-shot|亮点挖掘/i],
    defaultSummary: '针对研发场景设计高信噪比、结构可控的 Prompt 模板。',
  },
  {
    slug: 'ai-agent-collab',
    name: 'AI Agent 协同开发',
    domain: 'ai_engineering',
    patterns: [/claude\s*code|\bmcp\b|ai\s*agent|codex|cursor|orca|agent\s*工作流|智能体/i],
    defaultSummary: '高频结合多种 AI Coding Agent 进行需求拆解、开发与验证。',
  },
  {
    slug: 'structured-output',
    name: '结构化输出与兜底',
    domain: 'ai_engineering',
    patterns: [/\bzod\b|json_object|json\s*schema|降级|兜底|fallback|校验/i],
    defaultSummary: '通过 Schema 严格校验与本地规则降级保障 AI 链路稳定性。',
  },
  {
    slug: 'workflow-automation',
    name: '自动化工作流编排',
    domain: 'ai_engineering',
    patterns: [/工作流|自动补齐|扫描|定时|cron|自动推送|状态机|复盘/i],
    defaultSummary: '串联多数据源采集、自动分析与定时触达的端到端自动化链路。',
  },

  // Architecture
  {
    slug: 'arch-refactor',
    name: '架构设计与重构',
    domain: 'architecture',
    patterns: [/架构|重构|refactor|模块化|解耦|抽象|设计方案|规范/i],
    categoryMatch: /重构优化/,
    defaultSummary: '持续优化代码模块边界、消除重复逻辑并沉淀架构规范。',
  },
  {
    slug: 'root-cause-debug',
    name: '复杂故障排障',
    domain: 'architecture',
    patterns: [/bug|修复|排查|定位|异常|报错|崩溃|泄露|重复|冲突|fix/i],
    categoryMatch: /bug|修复/i,
    defaultSummary: '快速定位跨模块隐蔽缺陷与边界异常，推动从机制上根治。',
  },
  {
    slug: 'performance-opt',
    name: '性能优化',
    domain: 'architecture',
    patterns: [/性能|优化|缓存|去重|耗时|加速|慢查询|内存|压缩/i],
    defaultSummary: '识别核心链路瓶颈并实施耗时、存储与上下文压缩优化。',
  },
  {
    slug: 'tech-research',
    name: '方案调研与选型',
    domain: 'architecture',
    patterns: [/调研|选型|对比|取舍|tradeoff|poc|评估|方案设计/i],
    categoryMatch: /方案调研/,
    defaultSummary: '针对关键技术问题开展方案对比、权衡取舍与可行性验证。',
  },
  {
    slug: 'testing-quality',
    name: '单元测试与质量保障',
    domain: 'architecture',
    patterns: [/单测|单元测试|test|assert|冒烟|验证|质量|回归/i],
    defaultSummary: '编写可独立运行的单元测试与回归校验体系，守住交付质量。',
  },
];

export function computeLevelFromXp(xp: number): number {
  if (xp >= 900) return 5;
  if (xp >= 480) return 4;
  if (xp >= 220) return 3;
  if (xp >= 90) return 2;
  return 1;
}

export function isBusinessFeatureSkillName(name: string): boolean {
  const clean = String(name || '').trim();
  if (!clean || clean === '第三方接口集成') return false;
  return /对接|业务|需求|改造|功能|模块|项目|订单|商品|物流|仓库|多仓|速卖通|淘宝|拼多多|京东|抖音|亚马逊|跨境|商城|支付渠道|审批流|上架|履约|售后|库存/.test(
    clean,
  );
}

export function computeNetActiveMinutes(
  items: Array<Pick<TimelineItem, 'date' | 'startTime' | 'endTime'>>,
): number {
  if (items.length === 0) return 0;
  const dayIntervals = new Map<string, Array<[number, number]>>();
  for (const item of items) {
    const { startMin, endMin } = computeItemInterval(item);
    const list = dayIntervals.get(item.date) ?? [];
    list.push([startMin, endMin]);
    dayIntervals.set(item.date, list);
  }
  let total = 0;
  for (const intervals of dayIntervals.values()) {
    total += mergeIntervalMinutes(intervals);
  }
  return total;
}

export function computeMonthlyNetActiveMinutes(
  items: Array<Pick<TimelineItem, 'date' | 'startTime' | 'endTime'>>,
): Record<string, number> {
  const byMonth = new Map<string, Array<Pick<TimelineItem, 'date' | 'startTime' | 'endTime'>>>();
  for (const item of items) {
    const mk = getMonthKey(item.date);
    const list = byMonth.get(mk) ?? [];
    list.push(item);
    byMonth.set(mk, list);
  }
  const out: Record<string, number> = {};
  for (const [mk, list] of byMonth.entries()) {
    out[mk] = computeNetActiveMinutes(list);
  }
  return out;
}

export function computeDomainNetActiveMinutes(
  nodes: TechSkillNode[],
  items: TimelineItem[],
): Record<TechDomainKey, number> {
  const itemById = new Map(items.map((i) => [i.id, i]));
  const result: Record<TechDomainKey, number> = {
    frontend: 0,
    backend: 0,
    data: 0,
    devops: 0,
    ai_engineering: 0,
    architecture: 0,
  };

  for (const domain of TECH_DOMAINS) {
    const uniqueIds = new Set<number>();
    for (const node of nodes) {
      if (node.domain === domain.key) {
        for (const id of node.sampleItemIds) {
          uniqueIds.add(id);
        }
      }
    }
    const domainItems = [...uniqueIds]
      .map((id) => itemById.get(id))
      .filter((it): it is TimelineItem => Boolean(it));
    result[domain.key] = computeNetActiveMinutes(domainItems);
  }

  return result;
}

export function capSkillsPerDomain(
  nodes: TechSkillNode[],
  maxPerDomain: number,
  maxTotal: number,
): TechSkillNode[] {
  const domainCounts = new Map<TechDomainKey, number>();
  const kept: TechSkillNode[] = [];
  for (const node of nodes) {
    const cnt = domainCounts.get(node.domain) ?? 0;
    if (cnt >= maxPerDomain) continue;
    kept.push(node);
    domainCounts.set(node.domain, cnt + 1);
    if (kept.length >= maxTotal) break;
  }
  return kept;
}

export function extractRuleBasedSkills(
  items: TimelineItem[],
  _rawActivities: RawActivityRecord[] = [],
  nowMs: number = Date.now(),
): {
  nodes: TechSkillNode[];
  periodStats: TechSkillPeriodStat[];
} {
  if (items.length === 0) {
    return { nodes: [], periodStats: [] };
  }

  interface SkillAcc {
    entry: SkillCatalogEntry;
    evidenceCount: number;
    firstSeenDate: string;
    lastSeenDate: string;
    itemScores: Array<{ id: number; score: number }>;
    dayIntervals: Map<string, Array<[number, number]>>;
    monthDayIntervals: Map<string, Map<string, Array<[number, number]>>>;
    monthItemCounts: Map<string, number>;
  }

  const accMap = new Map<string, SkillAcc>();

  for (const item of items) {
    const { startMin, endMin, durationMinutes } = computeItemInterval(item);
    const monthKey = getMonthKey(item.date);
    const text = `${item.project} ${item.touchedProjects.join(' ')} ${item.title} ${item.summary} ${item.category}`;

    const rankedMatches: Array<{ entry: SkillCatalogEntry; priority: number }> = [];
    for (const entry of SKILL_CATALOG) {
      const patternHits = entry.patterns.filter((re) => re.test(text)).length;
      const hitCategory = entry.categoryMatch ? entry.categoryMatch.test(item.category) : false;
      const hitSource = entry.sourceMatch ? entry.sourceMatch.test(item.source) : false;
      if (patternHits > 0 || hitCategory || hitSource) {
        rankedMatches.push({
          entry,
          priority: patternHits * 10 + (hitCategory ? 3 : 0) + (hitSource ? 2 : 0),
        });
      }
    }

    rankedMatches.sort((a, b) => b.priority - a.priority);
    const matched = rankedMatches.slice(0, 5).map((m) => m.entry);

    // Fallback strictly by explicit category/git-source; never force unrelated work into AI skills
    if (matched.length === 0) {
      let fallbackSlug: string | null = null;
      if (item.source === 'git') fallbackSlug = 'git-workflow';
      else if (item.category.includes('生产')) fallbackSlug = 'prod-data-ops';
      else if (item.category.toLowerCase().includes('bug') || item.category.includes('修复')) fallbackSlug = 'root-cause-debug';
      else if (item.category.includes('重构') || item.category.includes('优化')) fallbackSlug = 'arch-refactor';
      else if (item.category.includes('调研') || item.category.includes('方案')) fallbackSlug = 'tech-research';
      else if (item.category.includes('运维') || item.category.includes('配置')) fallbackSlug = 'linux-systemd';

      if (fallbackSlug) {
        const fallbackEntry = SKILL_CATALOG.find((e) => e.slug === fallbackSlug);
        if (fallbackEntry) matched.push(fallbackEntry);
      }
    }

    for (const entry of matched) {
      let acc = accMap.get(entry.slug);
      if (!acc) {
        acc = {
          entry,
          evidenceCount: 0,
          firstSeenDate: item.date,
          lastSeenDate: item.date,
          itemScores: [],
          dayIntervals: new Map(),
          monthDayIntervals: new Map(),
          monthItemCounts: new Map(),
        };
        accMap.set(entry.slug, acc);
      }

      acc.evidenceCount += 1;
      if (item.date < acc.firstSeenDate) acc.firstSeenDate = item.date;
      if (item.date > acc.lastSeenDate) acc.lastSeenDate = item.date;
      acc.itemScores.push({
        id: item.id,
        score: durationMinutes + (item.status === 'reported' ? 20 : 0),
      });

      const dList = acc.dayIntervals.get(item.date) ?? [];
      dList.push([startMin, endMin]);
      acc.dayIntervals.set(item.date, dList);

      let mMap = acc.monthDayIntervals.get(monthKey);
      if (!mMap) {
        mMap = new Map();
        acc.monthDayIntervals.set(monthKey, mMap);
      }
      const mdList = mMap.get(item.date) ?? [];
      mdList.push([startMin, endMin]);
      mMap.set(item.date, mdList);

      acc.monthItemCounts.set(monthKey, (acc.monthItemCounts.get(monthKey) ?? 0) + 1);
    }
  }

  let nodes: TechSkillNode[] = [];
  const rawPeriodStats: TechSkillPeriodStat[] = [];

  for (const acc of accMap.values()) {
    let netMinutes = 0;
    for (const intervals of acc.dayIntervals.values()) {
      netMinutes += mergeIntervalMinutes(intervals);
    }

    const xp = Math.round(netMinutes + acc.evidenceCount * 20);
    const level = computeLevelFromXp(xp);

    const uniqueItemIds: number[] = [];
    const seenIds = new Set<number>();
    const sortedEvidence = [...acc.itemScores].sort((a, b) => b.score - a.score || b.id - a.id);
    for (const ev of sortedEvidence) {
      if (seenIds.has(ev.id)) continue;
      seenIds.add(ev.id);
      uniqueItemIds.push(ev.id);
      if (uniqueItemIds.length >= 20) break;
    }

    nodes.push({
      slug: acc.entry.slug,
      name: acc.entry.name,
      domain: acc.entry.domain,
      level,
      xp,
      totalMinutes: netMinutes,
      evidenceCount: acc.evidenceCount,
      firstSeenDate: acc.firstSeenDate,
      lastSeenDate: acc.lastSeenDate,
      summary: acc.entry.defaultSummary,
      sampleItemIds: uniqueItemIds,
      updatedAt: nowMs,
    });

    const sortedMonths = [...acc.monthDayIntervals.entries()].sort((a, b) =>
      a[0].localeCompare(b[0]),
    );
    for (const [idx, [periodKey, dayMap]] of sortedMonths.entries()) {
      let monthNet = 0;
      for (const intervals of dayMap.values()) {
        monthNet += mergeIntervalMinutes(intervals);
      }
      rawPeriodStats.push({
        periodKey,
        skillSlug: acc.entry.slug,
        minutes: monthNet,
        itemCount: acc.monthItemCounts.get(periodKey) ?? 0,
        isNew: idx === 0,
        updatedAt: nowMs,
      });
    }
  }

  nodes.sort((a, b) => b.xp - a.xp || b.totalMinutes - a.totalMinutes || a.slug.localeCompare(b.slug));

  // Prune one-off low-signal noise when dataset is substantial
  if (items.length >= 8) {
    const strong = nodes.filter((n) => n.evidenceCount >= 2 || n.totalMinutes >= 45);
    if (strong.length >= 6) {
      nodes = strong;
    }
  }

  nodes = capSkillsPerDomain(nodes, 4, 18);
  const keptSlugs = new Set(nodes.map((n) => n.slug));
  const periodStats = rawPeriodStats
    .filter((s) => keptSlugs.has(s.skillSlug))
    .sort((a, b) => b.periodKey.localeCompare(a.periodKey) || b.minutes - a.minutes);

  return { nodes, periodStats };
}

export function buildFallbackProfileMeta(
  nodes: TechSkillNode[],
  items: TimelineItem[],
  opts?: {
    rangeLabel?: string;
    analyzedProjects?: string[];
    nowMs?: number;
  },
): TechProfileMeta {
  const nowMs = opts?.nowMs ?? Date.now();
  const domainActiveMinutes = computeDomainNetActiveMinutes(nodes, items);

  const rankedDomains = TECH_DOMAINS.map((def) => ({
    def,
    minutes: domainActiveMinutes[def.key] ?? 0,
  })).sort((a, b) => b.minutes - a.minutes);

  const primary = rankedDomains[0]?.def;
  const secondary = rankedDomains[1]?.minutes ? rankedDomains[1].def : null;

  const personaTitle =
    primary && secondary
      ? `${primary.shortLabel}主攻 · ${secondary.shortLabel}协同`
      : primary
        ? `${primary.label}实践者`
        : '全栈工程探索者';

  const topSkills = nodes.slice(0, 4);
  const coreStrengths = topSkills.map(
    (s) => `${s.name}（Lv.${s.level} · ${(s.totalMinutes / 60).toFixed(1)}h）`,
  );

  const sortedDates = items.map((i) => i.date).sort();
  const firstDate = sortedDates[0] ?? '';
  const lastDate = sortedDates[sortedDates.length - 1] ?? '';
  const rangeLabel =
    opts?.rangeLabel ||
    (firstDate && lastDate ? `全部历史 (${firstDate} ~ ${lastDate})` : '全部历史');

  const projectMinutes = new Map<string, number>();
  for (const item of items) {
    const mins = computeItemInterval(item).durationMinutes;
    projectMinutes.set(item.project, (projectMinutes.get(item.project) ?? 0) + mins);
  }
  const analyzedProjects =
    opts?.analyzedProjects ??
    [...projectMinutes.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([p]) => p);

  const recentProjects = [...new Set(items.slice(-20).map((i) => i.project))].slice(0, 3);
  const recentFocus =
    recentProjects.length > 0
      ? `近期主要聚焦于 ${recentProjects.join('、')} 等项目推进${lastDate ? `（最近活跃于 ${lastDate}）` : ''}。`
      : '暂无近期项目聚焦记录。';

  const weakest = rankedDomains.filter((d) => d.minutes === 0).slice(0, 2);
  const growthSuggestions =
    weakest.length > 0
      ? weakest.map(
          (w) => `当前「${w.def.label}」相关沉淀较少，可结合实际需求逐步补齐 ${w.def.description.split('、')[0]} 能力。`,
        )
      : ['各核心技术领域均有稳定沉淀，建议持续提炼跨项目复用方案与周/月度方法论。'];

  const totalMinutesAnalyzed = computeNetActiveMinutes(items);
  const monthlyActiveMinutes = computeMonthlyNetActiveMinutes(items);

  return {
    personaTitle,
    coreStrengths: coreStrengths.length > 0 ? coreStrengths : ['持续积累日常工程实践'],
    recentFocus,
    growthSuggestions,
    rangeLabel,
    analyzedProjects,
    monthlyActiveMinutes,
    domainActiveMinutes,
    totalItemsAnalyzed: items.length,
    totalMinutesAnalyzed,
    usedLlm: false,
    updatedAt: nowMs,
  };
}
