import * as lark from '@larksuiteoapi/node-sdk';
import type { TimelineItem } from '../db/sqlite.js';
import {
  buildBitableDedupKey,
  extractBitableFieldText,
  partitionDuplicateReportItems,
} from '../services/report-dedup.js';

export interface FeishuBitableConfig {
  appId: string;
  appSecret: string;
  appToken: string;
  tableId: string;
}

export interface BitableReportResult {
  reportedCount: number;
  deduplicatedCount: number;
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

export type BitableMemberType =
  | 'email'
  | 'openid'
  | 'unionid'
  | 'userid'
  | 'openchat'
  | 'mobile';

type DrivePermissionMemberType = 'email' | 'openid' | 'unionid' | 'userid' | 'openchat';

export interface CreateWorklogBitableOptions {
  appId: string;
  appSecret: string;
  appName?: string;
  tableName?: string;
  folderToken?: string;
  memberId?: string;
  memberType?: BitableMemberType;
  enableTenantEdit?: boolean;
  transferOwner?: boolean;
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
    ownerTransferred: boolean;
    tenantEditGranted: boolean;
    warnings: string[];
  };
}

export interface GrantBitablePermissionOptions {
  appId: string;
  appSecret: string;
  appToken: string;
  memberId?: string;
  memberType?: BitableMemberType;
  perm?: 'view' | 'edit' | 'full_access';
  enableTenantEdit?: boolean;
  transferOwner?: boolean;
}

export interface GrantBitablePermissionResult {
  appToken: string;
  url: string;
  memberGranted: boolean;
  memberId: string;
  memberType: string;
  ownerTransferred: boolean;
  tenantEditGranted: boolean;
  warnings: string[];
}

export function detectFeishuMemberType(memberId: string): 'email' | 'openid' | 'userid' {
  const clean = memberId.trim();
  if (clean.includes('@')) return 'email';
  if (clean.startsWith('ou_')) return 'openid';
  return 'userid';
}

export function detectFeishuMemberTarget(rawInput: string): {
  memberType: BitableMemberType;
  entityType: 'user' | 'chat';
  memberId: string;
} {
  const clean = rawInput.trim();
  if (clean.includes('@')) {
    return { memberType: 'email', entityType: 'user', memberId: clean };
  }
  if (clean.startsWith('ou_')) {
    return { memberType: 'openid', entityType: 'user', memberId: clean };
  }
  if (clean.startsWith('on_')) {
    return { memberType: 'unionid', entityType: 'user', memberId: clean };
  }
  if (clean.startsWith('oc_')) {
    return { memberType: 'openchat', entityType: 'chat', memberId: clean };
  }
  if (/^\+?\d{11,15}$/.test(clean)) {
    return { memberType: 'mobile', entityType: 'user', memberId: clean };
  }
  return { memberType: 'userid', entityType: 'user', memberId: clean };
}

function extractLarkErrorCode(err: unknown): number | null {
  if (err && typeof err === 'object') {
    const rec = err as {
      code?: unknown;
      response?: { data?: { code?: unknown } };
    };
    const code = rec.response?.data?.code ?? rec.code;
    if (typeof code === 'number' && Number.isFinite(code)) return code;
  }
  return null;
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

async function resolveMemberToOpenId(
  client: lark.Client,
  kind: 'email' | 'mobile',
  value: string,
): Promise<string | null> {
  try {
    const resp = await client.contact.user.batchGetId({
      params: { user_id_type: 'open_id' },
      data: kind === 'email' ? { emails: [value] } : { mobiles: [value] },
    });
    const openId = resp.data?.user_list?.[0]?.user_id;
    return typeof openId === 'string' && openId ? openId : null;
  } catch {
    return null;
  }
}

async function grantWithClient(
  client: lark.Client,
  options: Omit<GrantBitablePermissionOptions, 'appId' | 'appSecret'>,
  existingUrl?: string,
): Promise<GrantBitablePermissionResult> {
  const appToken = options.appToken.trim();
  const cleanMemberId = options.memberId?.trim() || '';
  const perm = options.perm ?? 'full_access';

  let memberGranted = false;
  let ownerTransferred = false;
  let tenantEditGranted = false;
  let resolvedType: DrivePermissionMemberType | '' = '';
  let resolvedId = cleanMemberId;
  const warnings: string[] = [];

  if (cleanMemberId) {
    const detected = detectFeishuMemberTarget(cleanMemberId);
    const effectiveType = options.memberType ?? detected.memberType;
    const entityType: 'user' | 'chat' = effectiveType === 'openchat' ? 'chat' : 'user';

    let readyToGrant = true;
    if (effectiveType === 'mobile') {
      const openId = await resolveMemberToOpenId(client, 'mobile', cleanMemberId);
      if (openId) {
        resolvedType = 'openid';
        resolvedId = openId;
      } else {
        readyToGrant = false;
        resolvedType = 'openid';
        warnings.push(
          `无法通过手机号 ${cleanMemberId} 查询到飞书 Open ID（请确认应用已开通 contact:user.id:readonly，或改填 ou_ 开头的 Open ID / 开启组织内链接可编辑）`,
        );
      }
    } else {
      resolvedType = effectiveType;
    }

    if (readyToGrant && resolvedType) {
      const attemptCreate = async (
        mType: DrivePermissionMemberType,
        mId: string,
      ): Promise<{ ok: boolean; code: number | null; errText: string }> => {
        try {
          const resp = await client.drive.permissionMember.create({
            path: { token: appToken },
            params: { type: 'bitable', need_notification: false },
            data: {
              member_type: mType,
              member_id: mId,
              perm,
              perm_type: 'container',
              type: entityType,
            },
          });
          if (resp.code === 0) {
            return { ok: true, code: 0, errText: '' };
          }
          return {
            ok: false,
            code: typeof resp.code === 'number' ? resp.code : null,
            errText: `${resp.msg ?? 'Unknown error'} (code ${resp.code})`,
          };
        } catch (err) {
          return {
            ok: false,
            code: extractLarkErrorCode(err),
            errText: extractLarkError(err),
          };
        }
      };

      let res = await attemptCreate(resolvedType, resolvedId);

      // Smart 1063001 fallback for email: resolve to Open ID via contact API and retry
      if (!res.ok && res.code === 1063001 && resolvedType === 'email') {
        const openId = await resolveMemberToOpenId(client, 'email', cleanMemberId);
        if (openId) {
          resolvedType = 'openid';
          resolvedId = openId;
          res = await attemptCreate('openid', openId);
        }
      }

      if (res.ok) {
        memberGranted = true;
      } else {
        const hint =
          res.code === 1063001
            ? '（该邮箱可能未绑定在飞书企业账号下或不在应用可用范围内，可改用飞书 Open ID (ou_...)、手机号或勾选「开启组织内链接可编辑」）'
            : '';
        warnings.push(`授予(${cleanMemberId})管理权限失败: ${res.errText}${hint}`);
      }
    }

    if (options.transferOwner && memberGranted && resolvedType) {
      if (
        resolvedType === 'email' ||
        resolvedType === 'openid' ||
        resolvedType === 'userid'
      ) {
        try {
          const txResp = await client.drive.permissionMember.transferOwner({
            path: { token: appToken },
            params: {
              type: 'bitable',
              need_notification: true,
              remove_old_owner: false,
              stay_put: false,
              old_owner_perm: 'full_access',
            },
            data: {
              member_type: resolvedType,
              member_id: resolvedId,
            },
          });
          if (txResp.code === 0) {
            ownerTransferred = true;
          } else {
            warnings.push(
              `转移文档所有者失败: ${txResp.msg ?? 'Unknown error'} (code ${txResp.code})`,
            );
          }
        } catch (err) {
          warnings.push(`转移文档所有者失败: ${extractLarkError(err)}`);
        }
      } else {
        warnings.push('仅支持将所有者转移给 email / openid / userid 类型的个人用户');
      }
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
      '应用创建的多维表格默认仅应用本身有权限，如需在飞书网页端查看/编辑，请填写个人授权或开启链接可编辑。',
    );
  }

  return {
    appToken,
    url: existingUrl || `https://feishu.cn/base/${appToken}`,
    memberGranted,
    memberId: cleanMemberId,
    memberType: resolvedType,
    ownerTransferred,
    tenantEditGranted,
    warnings,
  };
}

export async function grantWorklogBitablePermission(
  options: GrantBitablePermissionOptions,
): Promise<GrantBitablePermissionResult> {
  const appId = options.appId.trim();
  const appSecret = options.appSecret.trim();
  const appToken = options.appToken.trim();
  if (!appId || !appSecret || !appToken) {
    throw new Error('请先填写 App ID、App Secret 和 Bitable App Token');
  }
  const client = new lark.Client({ appId, appSecret });
  return grantWithClient(client, options);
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
  const url = appMeta.url || `https://feishu.cn/base/${appToken}`;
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

  const permResult = await grantWithClient(
    client,
    {
      appToken,
      memberId: options.memberId,
      memberType: options.memberType,
      perm: 'full_access',
      enableTenantEdit: options.enableTenantEdit,
      transferOwner: options.transferOwner,
    },
    url,
  );

  return {
    appToken,
    tableId,
    url: permResult.url,
    appName: appMeta.name ?? targetAppName,
    tableName: targetTableName,
    fields: WORKLOG_BITABLE_FIELDS.map((f) => f.field_name),
    permission: {
      memberGranted: permResult.memberGranted,
      memberId: permResult.memberId,
      memberType: permResult.memberType,
      ownerTransferred: permResult.ownerTransferred,
      tenantEditGranted: permResult.tenantEditGranted,
      warnings: permResult.warnings,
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

async function listExistingBitableRecordKeys(
  client: lark.Client,
  bitableConfig: FeishuBitableConfig,
  targetDates: ReadonlySet<string>,
): Promise<Map<string, string | null>> {
  const existing = new Map<string, string | null>();
  let pageToken: string | undefined;
  const MAX_PAGES = 10;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const resp = await client.bitable.appTableRecord.list({
      path: {
        app_token: bitableConfig.appToken,
        table_id: bitableConfig.tableId,
      },
      params: {
        page_size: 500,
        ...(pageToken ? { page_token: pageToken } : {}),
      },
    });
    if (resp.code !== 0) {
      break;
    }

    const rows = resp.data?.items ?? [];
    for (const row of rows) {
      const fields = (row.fields ?? {}) as Record<string, unknown>;
      const date = extractBitableFieldText(fields['日期']);
      if (!date || !targetDates.has(date)) continue;
      const timeRange = extractBitableFieldText(fields['时间段']);
      const project = extractBitableFieldText(fields['项目']);
      const title = extractBitableFieldText(fields['工作内容']);
      if (!timeRange || !project || !title) continue;
      const key = buildBitableDedupKey({ date, timeRange, project, title });
      if (!existing.has(key)) {
        existing.set(key, row.record_id ?? null);
      }
    }

    if (!resp.data?.has_more || !resp.data?.page_token) {
      break;
    }
    pageToken = resp.data.page_token;
  }

  return existing;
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
    return { reportedCount: 0, deduplicatedCount: 0, records: [] };
  }

  const client = new lark.Client({
    appId: bitableConfig.appId,
    appSecret: bitableConfig.appSecret,
  });

  let existingByKey = new Map<string, string | null>();
  try {
    const targetDates = new Set(items.map((it) => it.date));
    existingByKey = await listExistingBitableRecordKeys(client, bitableConfig, targetDates);
  } catch (err) {
    console.warn(
      `[bitable] 查询多维表格已有记录去重失败，将继续执行上报: ${extractLarkError(err)}`,
    );
  }

  const { toCreate, alreadyInBitable } = partitionDuplicateReportItems(items, existingByKey);

  let createdMapped: Array<{ id: number; feishuRecordId: string | null }> = [];
  if (toCreate.length > 0) {
    const recordsPayload = toCreate.map((item) => ({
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
    createdMapped = toCreate.map((item, idx) => ({
      id: item.id,
      feishuRecordId: createdRecords[idx]?.record_id ?? null,
    }));
  }

  return {
    reportedCount: createdMapped.length,
    deduplicatedCount: alreadyInBitable.length,
    records: [...createdMapped, ...alreadyInBitable],
  };
}
