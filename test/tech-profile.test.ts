import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WorklogDatabase } from '../src/db/sqlite.js';
import {
  TECH_DOMAINS,
  computeLevelFromXp,
  extractRuleBasedSkills,
} from '../src/services/tech-profile-rules.js';
import {
  getSkillEvidence,
  getTechProfileOverview,
  refreshTechProfile,
} from '../src/services/tech-profile.js';

function createTempDb(): { db: WorklogDatabase; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-profile-test-'));
  const dbPath = path.join(dir, 'test.db');
  const db = new WorklogDatabase(dbPath);
  db.setRawSettingsOverrides({ openaiApiKey: '', feishuWebhookUrl: '' });
  return {
    db,
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('computeLevelFromXp and extractRuleBasedSkills detect multi-domain skills and monthly new flags', () => {
  assert.equal(computeLevelFromXp(40), 1);
  assert.equal(computeLevelFromXp(120), 2);
  assert.equal(computeLevelFromXp(260), 3);
  assert.equal(computeLevelFromXp(500), 4);
  assert.equal(computeLevelFromXp(950), 5);

  const now = Date.now();
  const sampleItems = [
    {
      id: 1,
      date: '2026-11-10',
      startTime: '09:00',
      endTime: '12:00',
      project: 'worklog-sync',
      touchedProjects: ['worklog-sync'],
      title: '设计 SQLite 数据建模与迁移脚本',
      summary: '新增 TypeScript 类型定义并实现 ALTER TABLE 向前兼容迁移',
      category: '功能开发',
      source: 'claude-code',
      status: 'reported' as const,
      selected: false,
      feishuRecordId: 'rec_1',
      rawCount: 6,
      version: 1,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 2,
      date: '2026-12-16',
      startTime: '14:00',
      endTime: '17:00',
      project: 'worklog-sync',
      touchedProjects: ['worklog-sync'],
      title: '排查并修复并发超时 Bug 与飞书卡片推送异常',
      summary: '定位重试调度逻辑缺陷，补充单元测试保障质量',
      category: 'Bug修复',
      source: 'git',
      status: 'draft' as const,
      selected: true,
      feishuRecordId: null,
      rawCount: 4,
      version: 1,
      createdAt: now,
      updatedAt: now,
    },
  ];

  const { nodes, periodStats } = extractRuleBasedSkills(sampleItems, []);
  const slugs = new Set(nodes.map((n) => n.slug));

  assert.equal(slugs.has('sqlite'), true);
  assert.equal(slugs.has('typescript'), true);
  assert.equal(slugs.has('root-cause-debug'), true);
  assert.equal(slugs.has('feishu-integration'), true);
  assert.equal(slugs.has('testing-quality'), true);
  // Pure SQLite/TypeScript work from claude-code must not pollute AI Agent or MySQL/Postgres
  assert.equal(slugs.has('ai-agent-collab'), false);
  assert.equal(slugs.has('sql-rdbms'), false);

  const falsePositiveGuardItems = [
    {
      ...sampleItems[0],
      id: 10,
      project: 'order-service',
      touchedProjects: ['order-service'],
      title: 'Java 微服务组件与 LLM token 统计优化',
      summary: '新增 Spring Boot 订单微服务接口并统计大模型 token 消耗',
      category: '功能开发',
    },
  ];
  const guardRes = extractRuleBasedSkills(falsePositiveGuardItems, []);
  const guardSlugs = new Set(guardRes.nodes.map((n) => n.slug));
  assert.equal(guardSlugs.has('java-spring'), true);
  assert.equal(guardSlugs.has('llm-app'), true);
  assert.equal(guardSlugs.has('react-preact'), false);
  assert.equal(guardSlugs.has('auth-security'), false);

  const sqliteNode = nodes.find((n) => n.slug === 'sqlite')!;
  assert.equal(sqliteNode.totalMinutes, 180);
  assert.deepEqual(sqliteNode.sampleItemIds, [1]);

  const sqliteNov = periodStats.find(
    (s) => s.skillSlug === 'sqlite' && s.periodKey === '2026-11',
  );
  assert.ok(sqliteNov);
  assert.equal(sqliteNov.isNew, true);

  const debugDec = periodStats.find(
    (s) => s.skillSlug === 'root-cause-debug' && s.periodKey === '2026-12',
  );
  assert.ok(debugDec);
  assert.equal(debugDec.isNew, true);
});

test('refreshTechProfile persists 6 branches, monthly evolution, evidence lookup, and token usage', async () => {
  const { db, cleanup } = createTempDb();
  try {
    db.setExcludeProjects(['noise']);
    const inserted = db.insertTimelineItems([
      {
        date: '2026-11-18',
        startTime: '10:00',
        endTime: '12:00',
        project: 'service-a',
        touchedProjects: ['service-a'],
        title: '基于 Node.js 与 SQLite 构建 REST API',
        summary: '实现接口校验与并发任务调度',
        category: '功能开发',
        source: 'claude-code',
        selected: true,
        rawCount: 5,
      },
      {
        date: '2026-12-16',
        startTime: '14:00',
        endTime: '16:30',
        project: 'service-a',
        touchedProjects: ['service-a'],
        title: '优化 LLM Prompt 结构化输出与 SVG 技能树展示',
        summary: '使用 Zod 校验 JSON 并通过 CSS 双主题适配前端展示',
        category: '重构优化',
        source: 'claude-code',
        selected: true,
        rawCount: 7,
      },
      {
        date: '2026-12-16',
        startTime: '17:00',
        endTime: '18:00',
        project: 'noise',
        touchedProjects: ['noise'],
        title: 'Rust 噪音实验',
        summary: '应被 excludeProjects 过滤',
        category: '其他',
        source: 'git',
        selected: false,
        rawCount: 1,
      },
    ]);

    assert.equal(inserted.length, 3);

    // Initially empty
    const emptyOverview = getTechProfileOverview(db);
    assert.equal(emptyOverview.hasData, false);
    assert.equal(emptyOverview.branches.length, TECH_DOMAINS.length);

    // Refresh in offline fallback mode
    const overview = await refreshTechProfile(db);
    assert.equal(overview.hasData, true);
    assert.ok(overview.meta);
    assert.equal(overview.meta.totalItemsAnalyzed, 2); // 'noise' excluded
    assert.equal(overview.meta.rangeLabel, '全部历史 (2026-11-18 ~ 2026-12-16)');
    assert.deepEqual(overview.meta.analyzedProjects, ['service-a']);
    assert.equal(overview.branches.length, 6);
    assert.ok(overview.totalSkills >= 4);
    assert.equal(overview.monthlyEvolution.length, 2);
    assert.equal(overview.monthlyEvolution[0].periodKey, '2026-11');
    assert.equal(overview.monthlyEvolution[1].periodKey, '2026-12');

    // Excluded project's skill ('rust') must not appear
    const allSlugs = overview.branches.flatMap((b) => b.nodes.map((n) => n.slug));
    assert.equal(allSlugs.includes('rust'), false);

    // Evidence traceability
    const evidence = getSkillEvidence(db, 'llm-app');
    assert.ok(evidence);
    assert.equal(evidence.items.length, 1);
    assert.equal(evidence.items[0].id, inserted[1].id);
    assert.equal(getSkillEvidence(db, 'non-existent-slug'), null);

    // Token usage recording for tech_profile operation
    db.recordTokenUsage({
      operation: 'tech_profile',
      model: 'gpt-4o-mini',
      targetDate: 'all',
      promptTokens: 1800,
      completionTokens: 500,
      totalTokens: 2300,
      durationMs: 2100,
      success: true,
    });
    const stats = db.getTokenUsageStats(30, 10);
    assert.equal(
      stats.byOperation.some((op) => op.operation === 'tech_profile' && op.totalTokens === 2300),
      true,
    );
  } finally {
    cleanup();
  }
});
