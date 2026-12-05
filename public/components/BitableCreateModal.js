import { html } from 'htm/preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { IconClose } from '../utils/icons.js';

export function BitableCreateModal({
  open,
  busy,
  hasAppCredentials,
  onClose,
  onConfirm,
}) {
  const [appName, setAppName] = useState('工作日志 Worklog');
  const [tableName, setTableName] = useState('工作记录');
  const [memberId, setMemberId] = useState('');
  const [enableTenantEdit, setEnableTenantEdit] = useState(true);
  const [folderToken, setFolderToken] = useState('');
  const manualTenantToggleRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setAppName('工作日志 Worklog');
    setTableName('工作记录');
    setMemberId('');
    setEnableTenantEdit(true);
    setFolderToken('');
    manualTenantToggleRef.current = false;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const isValid = Boolean(hasAppCredentials && appName.trim() && tableName.trim());

  const handleMemberInput = (val) => {
    setMemberId(val);
    if (!manualTenantToggleRef.current) {
      setEnableTenantEdit(!val.trim());
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!isValid || busy) return;
    onConfirm({
      appName: appName.trim(),
      tableName: tableName.trim(),
      memberId: memberId.trim(),
      enableTenantEdit,
      folderToken: folderToken.trim(),
    });
  };

  return html`
    <div
      class="modal-backdrop"
      onClick=${(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div class="modal-card" style="max-width:500px;">
        <div class="modal-head">
          <div class="modal-head-title">
            <h2>自动创建飞书多维表格</h2>
          </div>
          <button
            type="button"
            class="btn ghost sm"
            aria-label="关闭"
            title="Esc"
            onClick=${onClose}
          >
            <${IconClose} />
          </button>
        </div>

        <form class="modal-body editor-form" onSubmit=${handleSubmit}>
          <div class="form-grid">
            <div class="form-field">
              <label class="form-label">多维表格名称</label>
              <input
                type="text"
                value=${appName}
                onInput=${(e) => setAppName(e.target.value)}
              />
            </div>
            <div class="form-field">
              <label class="form-label">工作记录表名称</label>
              <input
                type="text"
                value=${tableName}
                onInput=${(e) => setTableName(e.target.value)}
              />
            </div>
          </div>

          <div class="form-field">
            <label class="form-label">授权给我可编辑（Open ID / 飞书邮箱 / 手机号 / 群 ID）</label>
            <input
              type="text"
              placeholder="ou_xxx / name@company.com / 138... / oc_xxx"
              value=${memberId}
              onInput=${(e) => handleMemberInput(e.target.value)}
            />
            <span class="form-hint">
              填写后会为你授予「可管理 / 可编辑」权限，确保你本人可以直接在飞书中打开、查看和自由修改表格内容。
            </span>
          </div>

          <label class="toggle-row">
            <div>
              <div class="toggle-row-title">开启组织内链接可编辑</div>
              <div class="toggle-row-desc">
                未填邮箱/Open ID 时建议开启，公司同租户成员凭链接即可打开编辑
              </div>
            </div>
            <span class="switch">
              <input
                type="checkbox"
                checked=${enableTenantEdit}
                onChange=${(e) => {
                  manualTenantToggleRef.current = true;
                  setEnableTenantEdit(e.target.checked);
                }}
              />
              <span class="switch-slider"></span>
            </span>
          </label>

          <div class="form-field">
            <label class="form-label">目标文件夹 Token（可选）</label>
            <input
              type="text"
              placeholder="留空则创建在应用默认空间"
              value=${folderToken}
              onInput=${(e) => setFolderToken(e.target.value)}
            />
          </div>

          <div class="range-preview" style="font-family:var(--font-sans); line-height:1.6;">
            创建后会自动建好 7 个工作日志字段，并自动回填 App Token 和 Table ID 立即生效。授予个人权限或链接权限需要应用具备云文档权限管理能力（如未开通，可先在飞书手工建表后点「补齐当前表字段」）。
          </div>

          <div class="editor-actions" style="justify-content:flex-end;">
            <button type="button" class="btn" onClick=${onClose}>取消</button>
            <button type="submit" class="btn primary" disabled=${!isValid || busy}>
              ${busy ? '正在创建...' : '立即创建并应用'}
            </button>
          </div>
        </form>
      </div>
    </div>
  `;
}
