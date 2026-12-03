import * as lark from '@larksuiteoapi/node-sdk';
import type { TimelineItem } from '../db/sqlite.js';

export interface FeishuBitableConfig {
  appId: string;
  appSecret: string;
  appToken: string;
  tableId: string;
}

export interface BitableReportResult {
  reportedCount: number;
  records: Array<{ id: number; feishuRecordId: string | null }>;
}

export async function reportToFeishuBitable(
  items: TimelineItem[],
  bitableConfig: FeishuBitableConfig,
): Promise<BitableReportResult> {
  if (
    !bitableConfig.appId ||
    !bitableConfig.appSecret ||
    !bitableConfig.appToken ||
    !bitableConfig.tableId
  ) {
    throw new Error(
      '飞书多维表格环境变量未完整配置（需要 FEISHU_APP_ID, FEISHU_APP_SECRET, FEISHU_BITABLE_APP_TOKEN, FEISHU_BITABLE_TABLE_ID）',
    );
  }

  if (items.length === 0) {
    return { reportedCount: 0, records: [] };
  }

  const client = new lark.Client({
    appId: bitableConfig.appId,
    appSecret: bitableConfig.appSecret,
  });

  const recordsPayload = items.map((item) => ({
    fields: {
      日期: item.date,
      时间段: `${item.startTime}-${item.endTime}`,
      项目: item.project,
      工作内容: item.title,
      详细说明: item.summary,
      分类: item.category,
      来源工具: item.source,
    },
  }));

  const resp = await client.bitable.appTableRecord.batchCreate({
    path: {
      app_token: bitableConfig.appToken,
      table_id: bitableConfig.tableId,
    },
    data: {
      records: recordsPayload,
    },
  });

  if (resp.code !== 0) {
    throw new Error(`飞书多维表格写入失败 (${resp.code}): ${resp.msg ?? 'Unknown error'}`);
  }

  const createdRecords = resp.data?.records ?? [];
  const mapped = items.map((item, idx) => ({
    id: item.id,
    feishuRecordId: createdRecords[idx]?.record_id ?? null,
  }));

  return {
    reportedCount: mapped.length,
    records: mapped,
  };
}
