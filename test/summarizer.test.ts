import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_LLM_MAX_RETRIES,
  DEFAULT_LLM_TIMEOUT_MS,
  createOpenAIClient,
  extractTokenUsage,
  generateDailyReport,
  summarizeBlocks,
} from '../src/llm/summarizer.js';
import type { TimelineItem } from '../src/db/sqlite.js';

describe('summarizer helpers & fallbacks', () => {
  it('extracts token usage with total_tokens fallback sum', () => {
    const started = Date.now() - 100;
    const u1 = extractTokenUsage(
      { prompt_tokens: 500, completion_tokens: 180, total_tokens: 680 },
      'gpt-4o-mini',
      started,
    );
    assert.ok(u1);
    assert.equal(u1.promptTokens, 500);
    assert.equal(u1.completionTokens, 180);
    assert.equal(u1.totalTokens, 680);
    assert.equal(u1.model, 'gpt-4o-mini');
    assert.ok(u1.durationMs >= 80);

    const u2 = extractTokenUsage(
      { prompt_tokens: 120, completion_tokens: 30 },
      'deepseek-chat',
      started,
    );
    assert.ok(u2);
    assert.equal(u2.totalTokens, 150);

    assert.equal(extractTokenUsage(undefined, 'gpt-4o-mini', started), undefined);
  });

  it('configures OpenAI client with default and custom timeout/retries', () => {
    assert.equal(DEFAULT_LLM_TIMEOUT_MS, 90_000);
    assert.equal(DEFAULT_LLM_MAX_RETRIES, 2);

    const clientA = createOpenAIClient({
      apiKey: 'sk-test',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    });
    assert.equal(clientA.timeout, 90_000);
    assert.equal(clientA.maxRetries, 2);

    const clientB = createOpenAIClient({
      apiKey: 'sk-test',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      timeoutMs: 30_000,
      maxRetries: 4,
    });
    assert.equal(clientB.timeout, 30_000);
    assert.equal(clientB.maxRetries, 4);
  });

  it('falls back to local heuristic summarization when apiKey is empty', async () => {
    const res = await summarizeBlocks(
      [
        {
          date: '2026-12-13',
          startTime: '09:30',
          endTime: '10:15',
          startTs: 1,
          endTs: 2,
          project: 'worklog-sync',
          touchedProjects: ['worklog-sync', 'docs'],
          source: 'claude-code',
          prompts: ['Fix donut chart label overflow', 'Add unit tests'],
        },
      ],
      { apiKey: '', baseUrl: '', model: '' },
    );

    assert.equal(res.usedLlm, false);
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0].project, 'worklog-sync');
    assert.equal(res.items[0].rawCount, 2);
    assert.ok(res.items[0].summary.includes('跨项目修改'));
  });

  it('generates fallback daily report with optional rolling windowLabel', async () => {
    const items: TimelineItem[] = [
      {
        id: 1,
        date: '2026-12-13',
        startTime: '10:00',
        endTime: '11:30',
        project: 'worklog-sync',
        touchedProjects: ['worklog-sync'],
        title: '补齐自动化测试与 CI',
        summary: '新增 node:test 单测与 GitHub Actions',
        category: '功能开发',
        source: 'claude-code',
        status: 'draft',
        selected: true,
        feishuRecordId: null,
        rawCount: 3,
        version: 1,
        createdAt: 0,
        updatedAt: 0,
      },
    ];

    const withWindow = await generateDailyReport(
      '2026-12-13',
      items,
      { apiKey: '', baseUrl: '', model: '' },
      { windowLabel: '含昨晚 18:30 后' },
    );
    assert.equal(withWindow.usedLlm, false);
    assert.equal(withWindow.windowLabel, '含昨晚 18:30 后');
    assert.ok(withWindow.markdown.includes('含昨晚 18:30 后'));
    assert.ok(withWindow.markdown.includes('待同步'));

    const withoutWindow = await generateDailyReport(
      '2026-12-13',
      items,
      { apiKey: '', baseUrl: '', model: '' },
    );
    assert.equal(withoutWindow.windowLabel, undefined);
    assert.ok(!withoutWindow.markdown.includes('含昨晚'));
  });
});
