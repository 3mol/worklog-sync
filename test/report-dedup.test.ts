import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBitableDedupKey,
  buildTimelineItemDedupKey,
  extractBitableFieldText,
  partitionDuplicateReportItems,
} from '../src/services/report-dedup.js';

describe('report-dedup', () => {
  it('extracts plain text from string and rich-text Feishu Bitable field values', () => {
    assert.equal(extractBitableFieldText('  proj-a  '), 'proj-a');
    assert.equal(
      extractBitableFieldText([{ text: '09:00' }, { text: '-10:30' }]),
      '09:00-10:30',
    );
    assert.equal(extractBitableFieldText({ text: '实现去重' }), '实现去重');
    assert.equal(extractBitableFieldText(null), '');
  });

  it('partitions already-existing Bitable items and intra-batch duplicates', () => {
    const existing = new Map<string, string | null>([
      [
        buildBitableDedupKey({
          date: '2026-12-15',
          timeRange: '09:00-10:00',
          project: 'work-app',
          title: '实现白名单',
        }),
        'rec_existing_1',
      ],
    ]);

    const items = [
      {
        id: 1,
        date: '2026-12-15',
        startTime: '09:00',
        endTime: '10:00',
        project: 'work-app',
        title: '实现白名单',
      },
      {
        id: 2,
        date: '2026-12-15',
        startTime: '10:30',
        endTime: '11:30',
        project: 'work-app',
        title: '修复重复上报',
      },
      {
        id: 3,
        date: '2026-12-15',
        startTime: '10:30',
        endTime: '11:30',
        project: 'work-app',
        title: '修复重复上报',
      },
    ];

    const res = partitionDuplicateReportItems(items, existing);
    assert.deepEqual(
      res.toCreate.map((i) => i.id),
      [2],
    );
    assert.deepEqual(res.alreadyInBitable, [
      { id: 1, feishuRecordId: 'rec_existing_1' },
      { id: 3, feishuRecordId: null },
    ]);
    assert.equal(
      buildTimelineItemDedupKey(items[0]),
      buildBitableDedupKey({
        date: '2026-12-15',
        timeRange: '09:00-10:00',
        project: 'work-app',
        title: '实现白名单',
      }),
    );
  });
});
