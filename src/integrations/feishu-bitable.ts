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

export interface WorklogBitableFieldDef {
  field_name: string;
  type: number;
  ui_type?: 'Text' | 'SingleSelect';
  property?: {
    options?: Array<{ name: string }>;
  };
}

export const WORKLOG_BITABLE_FIELDS: WorklogBitableFieldDef[] = [
  { field_name: '日期', type: 1, ui_type: 'Text' },
  { field_name: '时间段', type: 1, ui_type: 'Text' },
  { field_name: '项目', type: 1, ui_type: 'Text' },
  { field_name: '工作内容', type: 1, ui_type: 'Text' },
  { field_name: '详细说明', type: 1, ui_type: 'Text' },
  {
    field_name: '分类',
    type: 3,
    ui_type: 'SingleSelect',
    property: {
      options: [
        { name: '功能开发' },
        { name: 'Bug修复' },
        { name: '方案调研' },
        { name: '重构优化' },
        { name: '运维配置' },
        { name: '生产数据修改' },
        { name: '开发调试' },
        { name: '其他' },
      ],
    },
  },
  { field_name: '来源工具', type: 1, ui_type: 'Text' },
];

export interface CreateWorklogBitableOptions {
  appId: string;
  appSecret: string;
  appName?: string;
  tableName?: string;
  folderToken?: string;
  memberId?: string;
  memberType?: 'email' | 'openid' | 'userid';
  enableTenantEdit?: boolean;
}

export interface CreateWorklogBitableResult {
  appToken: string;
  tableId: string;
  url: string;
  appName: string;
  tableName: string;
  fields: string[];
  permission: {
    memberGranted: boolean;
    memberId: string;
    memberType: string;
    tenantEditGranted: boolean;
    warnings: string[];
  };
}

export function detectFeishuMemberType(memberId: string): 'email' | 'openid' | 'userid' {
  const clean = memberId.trim();
  if (clean.includes('@')) return 'email';
  if (clean.startsWith('ou_')) return 'openid';
  return 'userid';
}

function extractLarkError(err: unknown): string {
  if (err && typeof err === 'object') {
    const rec = err as {
      code?: unknown;
      msg?: unknown;
      message?: unknown;
      response?: { data?: { code?: unknown; msg?: unknown } };
    };
    const data = rec.response?.data;
    if (data && (data.code !== undefined || data.msg !== undefined)) {
      return `${data.msg ?? 'Error'} (code ${data.code ?? 'unknown'})`;
    }
    if (rec.code !== undefined && rec.msg !== undefined) {
      return `${rec.msg} (code ${rec.code})`;
    }
    if (typeof rec.message === 'string' && rec.message) {
      return rec.message;
    }
  }
  return String(err);
}

export async function createWorklogBitable(
  options: CreateWorklogBitableOptions,
): Promise<CreateWorklogBitableResult> {
  const appId = options.appId.trim();
  const appSecret = options.appSecret.trim();
  if (!appId || !appSecret) {
    throw new Error('请先填写飞书自建应用的 App ID 和 App Secret');
  }

  const client = new lark.Client({ appId, appSecret });
  const targetAppName = options.appName?.trim() || '工作日志 Worklog';
  const targetTableName = options.tableName?.trim() || '工作记录';
  const folderToken = options.folderToken?.trim() || '';

  let createdAppResp;
  try {
    createdAppResp = await client.bitable.app.create({
      data: {
        name: targetAppName,
        ...(folderToken ? { folder_token: folderToken } : {}),
      },
    });
  } catch (err) {
    throw new Error(`创建多维表格失败: ${extractLarkError(err)}`);
  }

  if (createdAppResp.code !== 0 || !createdAppResp.data?.app?.app_token) {
    throw new Error(
      `创建多维表格失败 (${createdAppResp.code}): ${createdAppResp.msg ?? 'Unknown error'}`,
    );
  }

  const appMeta = createdAppResp.data.app;
  const appToken = appMeta.app_token!;
  const url = appMeta.url ?? '';
  const defaultTableId = appMeta.default_table_id ?? '';

  let tableResp;
  try {
    tableResp = await client.bitable.appTable.create({
      path: { app_token: appToken },
      data: {
        table: {
          name: targetTableName,
          default_view_name: '工作记录视图',
          fields: WORKLOG_BITABLE_FIELDS,
        },
      },
    });
  } catch (err) {
    throw new Error(`创建工作记录数据表失败: ${extractLarkError(err)}`);
  }

  if (tableResp.code !== 0 || !tableResp.data?.table_id) {
    throw new Error(
      `创建工作记录数据表失败 (${tableResp.code}): ${tableResp.msg ?? 'Unknown error'}`,
    );
  }

  const tableId = tableResp.data.table_id;

  // Best-effort removal of initial blank table
  if (defaultTableId && defaultTableId !== tableId) {
    try {
      await client.bitable.appTable.delete({
        path: { app_token: appToken, table_id: defaultTableId },
      });
    } catch {
      // Ignore cleanup failures
    }
  }

  const cleanMemberId = options.memberId?.trim() || '';
  const memberType = cleanMemberId
    ? (options.memberType ?? detectFeishuMemberType(cleanMemberId))
    : '';
  let memberGranted = false;
  let tenantEditGranted = false;
  const warnings: string[] = [];

  if (cleanMemberId && memberType) {
    try {
      const permResp = await client.drive.permissionMember.create({
        path: { token: appToken },
        params: { type: 'bitable', need_notification: true },
        data: {
          member_type: memberType,
          member_id: cleanMemberId,
          perm: 'full_access',
          type: 'user',
        },
      });
      if (permResp.code === 0) {
        memberGranted = true;
      } else {
        warnings.push(
          `授予用户(${cleanMemberId})管理权限失败: ${permResp.msg ?? 'Unknown error'} (code ${permResp.code})`,
        );
      }
    } catch (err) {
      warnings.push(`授予用户(${cleanMemberId})管理权限失败: ${extractLarkError(err)}`);
    }
  }

  if (options.enableTenantEdit) {
    try {
      const publicResp = await client.drive.permissionPublic.patch({
        path: { token: appToken },
        params: { type: 'bitable' },
        data: {
          external_access: false,
          link_share_entity: 'tenant_editable',
        },
      });
      if (publicResp.code === 0) {
        tenantEditGranted = true;
      } else {
        warnings.push(
          `开启组织内链接可编辑失败: ${publicResp.msg ?? 'Unknown error'} (code ${publicResp.code})`,
        );
      }
    } catch (err) {
      warnings.push(`开启组织内链接可编辑失败: ${extractLarkError(err)}`);
    }
  }

  if (!cleanMemberId && !options.enableTenantEdit) {
    warnings.push(
      '应用创建的多维表格默认仅应用本身有权限，如需在飞书网页端查看/编辑，请填写个人邮箱/Open ID 授权或开启链接可编辑。',
    );
  }

  return {
    appToken,
    tableId,
    url,
    appName: appMeta.name ?? targetAppName,
    tableName: targetTableName,
    fields: WORKLOG_BITABLE_FIELDS.map((f) => f.field_name),
    permission: {
      memberGranted,
      memberId: cleanMemberId,
      memberType,
      tenantEditGranted,
      warnings,
    },
  };
}

export async function ensureWorklogBitableFields(
  bitableConfig: FeishuBitableConfig,
): Promise<{ createdFields: string[]; existingFields: string[] }> {
  if (
    !bitableConfig.appId ||
    !bitableConfig.appSecret ||
    !bitableConfig.appToken ||
    !bitableConfig.tableId
  ) {
    throw new Error('请先完整填写 App ID、App Secret、App Token 和 Table ID');
  }

  const client = new lark.Client({
    appId: bitableConfig.appId,
    appSecret: bitableConfig.appSecret,
  });

  let listResp;
  try {
    listResp = await client.bitable.appTableField.list({
      path: {
        app_token: bitableConfig.appToken,
        table_id: bitableConfig.tableId,
      },
      params: { page_size: 100 },
    });
  } catch (err) {
    throw new Error(`读取多维表格字段失败: ${extractLarkError(err)}`);
  }

  if (listResp.code !== 0) {
    throw new Error(
      `读取多维表格字段失败 (${listResp.code}): ${listResp.msg ?? 'Unknown error'}`,
    );
  }

  const existingSet = new Set(
    (listResp.data?.items ?? []).map((f) => f.field_name).filter(Boolean),
  );
  const existingFields: string[] = [];
  const createdFields: string[] = [];

  for (const fieldDef of WORKLOG_BITABLE_FIELDS) {
    if (existingSet.has(fieldDef.field_name)) {
      existingFields.push(fieldDef.field_name);
      continue;
    }

    let createResp;
    try {
      createResp = await client.bitable.appTableField.create({
        path: {
          app_token: bitableConfig.appToken,
          table_id: bitableConfig.tableId,
        },
        data: fieldDef,
      });
    } catch (err) {
      throw new Error(`创建字段「${fieldDef.field_name}」失败: ${extractLarkError(err)}`);
    }

    if (createResp.code !== 0) {
      throw new Error(
        `创建字段「${fieldDef.field_name}」失败 (${createResp.code}): ${createResp.msg ?? 'Unknown error'}`,
      );
    }
    createdFields.push(fieldDef.field_name);
  }

  return { createdFields, existingFields };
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
