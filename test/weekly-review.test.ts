import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateStepBaseline,
  getWeekBoundsFromWeekKey,
  isValidWeekKey,
  renderWeeklyReviewMarkdown,
  resolveAutoStepStatus,
  type WeeklyReview,
} from '../src/services/weekly-review.js';
import { groupActivitiesIntoBlocks } from '../src/scanners/claude-code.js';

describe('weekly-review domain logic', () => {
  it('validates ISO week keys and resolves week boundaries', () => {
    assert.equal(isValidWeekKey('2026-W50'), true);
    assert.equal(isValidWeekKey('2026-W01'), true);
    assert.equal(isValidWeekKey('2026-W00'), false);
    assert.equal(isValidWeekKey('2026-W54'), false);
    assert.equal(isValidWeekKey('2026-50'), false);

    const bounds = getWeekBoundsFromWeekKey('2026-W50');
    assert.equal(bounds.weekStart, '2026-12-07');
    assert.equal(bounds.weekEnd, '2026-12-13');
  });

  it('evaluates 3-line or 5-minute baseline and resolves step status transitions', () => {
    assert.equal(evaluateStepBaseline('line1\nline2', 60).meetsMinBaseline, false);
    assert.equal(evaluateStepBaseline('line1\nline2\nline3', 0).meetsMinBaseline, true);
    assert.equal(evaluateStepBaseline('short', 300).meetsMinBaseline, true);

    assert.equal(resolveAutoStepStatus('pending', '', 0), 'pending');
    assert.equal(resolveAutoStepStatus('pending', 'draft line', 30), 'in_progress');
    assert.equal(resolveAutoStepStatus('in_progress', 'a\nb\nc', 30), 'min_done');
    assert.equal(resolveAutoStepStatus('completed', '', 0), 'completed');
    assert.equal(resolveAutoStepStatus('pending', '', 0, 'completed'), 'completed');
  });

  it('renders structured weekly review markdown', () => {
    const review: WeeklyReview = {
      id: 1,
      weekKey: '2026-W50',
      weekStart: '2026-12-07',
      weekEnd: '2026-12-13',
      topicTitle: '重分析版本化防丢数据方案',
      topicSource: 'worklog_ai',
      relatedProjects: ['worklog-sync'],
      relatedItemIds: [1, 2],
      finalOutputType: 'note_300',
      finalOutputMarkdown: '核心结论：非破坏性版本写入避免重分析空白。',
      nextWeekTopicSeed: 'SQLite WAL 并发调优',
      status: 'active',
      archivedAt: null,
      createdAt: 0,
      updatedAt: 0,
      steps: [
        {
          id: 1,
          reviewId: 1,
          weekday: 1,
          stepKey: 'mon_scope',
          content: '1. 背景\n2. 痛点\n3. 缺陷',
          aiDraft: '',
          durationSeconds: 360,
          status: 'min_done',
          completedAt: null,
          updatedAt: 0,
        },
      ],
    };

    const md = renderWeeklyReviewMarkdown(review);
    assert.ok(md.includes('# 重分析版本化防丢数据方案 (2026-W50)'));
    assert.ok(md.includes('核心结论：非破坏性版本写入避免重分析空白。'));
    assert.ok(md.includes('## 下周一选题预埋'));
    assert.ok(md.includes('SQLite WAL 并发调优'));
  });
});

describe('activity block clustering', () => {
  it('merges same-project prompts within gapMinutes and splits across gaps or projects', () => {
    const base = new Date(2026, 11, 13, 10, 0, 0).getTime();
    const blocks = groupActivitiesIntoBlocks(
      [
        {
          source: 'claude-code',
          sessionId: 's1',
          project: 'worklog-sync',
          touchedProjects: ['worklog-sync'],
          timestamp: base,
          userPrompt: 'p1',
        },
        {
          source: 'claude-code',
          sessionId: 's1',
          project: 'worklog-sync',
          touchedProjects: ['worklog-sync', 'docs'],
          timestamp: base + 10 * 60 * 1000,
          userPrompt: 'p2',
        },
        {
          source: 'claude-code',
          sessionId: 's2',
          project: 'worklog-sync',
          touchedProjects: ['worklog-sync'],
          timestamp: base + 60 * 60 * 1000, // 50m gap > 30m
          userPrompt: 'p3',
        },
        {
          source: 'git',
          sessionId: 'g1',
          project: 'other-repo',
          touchedProjects: ['other-repo'],
          timestamp: base + 65 * 60 * 1000,
          userPrompt: 'commit 1',
        },
      ],
      30,
    );

    assert.equal(blocks.length, 3);
    assert.deepEqual(blocks[0].prompts, ['p1', 'p2']);
    assert.deepEqual(blocks[0].touchedProjects, ['worklog-sync', 'docs']);
    assert.deepEqual(blocks[1].prompts, ['p3']);
    assert.equal(blocks[2].project, 'other-repo');
  });
});
