import { html } from 'htm/preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { IconClose } from '../utils/icons.js';

const MEMBER_TYPE_OPTIONS = [
  { value: 'auto', label: '自动识别' },
  { value: 'openid', label: 'Open ID (ou_...)' },
  { value: 'email', label: '飞书邮箱' },
  { value: 'mobile', label: '手机号（转 Open ID）' },
  { value: 'userid', label: 'User ID' },
  { value: 'openchat', label: '飞书群 (oc_...)' },
];

export function BitableGrantModal({
  open,
  busy,
  appToken,
  onClose,
  onConfirm,
}) {
  const [memberId, setMemberId] = useState('');
  const [memberType, setMemberType] = useState('auto');
  const [transferOwner, setTransferOwner] = useState(false);
  const [enableTenantEdit, setEnableTenantEdit] = useState(true);
  const manualTenantToggleRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setMemberId('');
    setMemberType('auto');
    setTransferOwner(false);
    setEnableTenantEdit(true);
    manualTenantToggleRef.current = false;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const cleanMemberId = memberId.trim();
  const isChatTarget =
    memberType === 'openchat' || (memberType === 'auto' && cleanMemberId.startsWith('oc_'));
  const canTransferOwner = Boolean(cleanMemberId && !isChatTarget);
  const isValid = Boolean((cleanMemberId || enableTenantEdit) && appToken);

  const handleMemberInput = (val) => {
    setMemberId(val);
    if (!manualTenantToggleRef.current) {
      setEnableTenantEdit(!val.trim());
    }
    if (!val.trim() || val.trim().startsWith('oc_')) {
      setTransferOwner(false);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!isValid || busy) return;
    onConfirm({
      memberId: cleanMemberId,
      memberType: memberType === 'auto' ? undefined : memberType,
      enableTenantEdit,
      transferOwner: canTransferOwner ? transferOwner : false,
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
            <h2>多维表格补偿授权</h2>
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
          <div class="range-preview">
            目标多维表格：${appToken || '未填写'}
          </div>

          <div class="form-grid">
            <div class="form-field">
              <label class="form-label">授权对象</label>
              <input
                type="text"
                placeholder="ou_xxx / 飞书邮箱 / 手机号 / 群 ID oc_xxx"
                value=${memberId}
                onInput=${(e) => handleMemberInput(e.target.value)}
              />
            </div>
            <div class="form-field">
              <label class="form-label">ID 类型</label>
              <select
                value=${memberType}
                onChange=${(e) => {
                  const next = e.target.value;
                  setMemberType(next);
                  if (next === 'openchat') setTransferOwner(false);
                }}
              >
                ${MEMBER_TYPE_OPTIONS.map(
                  (opt) => html`<option value=${opt.value}>${opt.label}</option>`,
                )}
              </select>
            </div>
          </div>

          <label class="toggle-row" style=${canTransferOwner ? '' : 'opacity:0.55; cursor:not-allowed;'}>
            <div>
              <div class="toggle-row-title">同时将文档所有者转移给我</div>
              <div class="toggle-row-desc">
                转移后该表格直接进入你的「个人云文档」管理，且保留应用的可管理权限
              </div>
            </div>
            <span class="switch">
              <input
                type="checkbox"
                checked=${canTransferOwner && transferOwner}
                disabled=${!canTransferOwner}
                onChange=${(e) => setTransferOwner(e.target.checked)}
              />
              <span class="switch-slider"></span>
            </span>
          </label>

          <label class="toggle-row">
            <div>
              <div class="toggle-row-title">开启组织内链接可编辑</div>
              <div class="toggle-row-desc">
                同公司租户下任何获得链接的人均可查看并编辑，适合绕过个人账号匹配失败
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

          <div class="range-preview" style="font-family:var(--font-sans); line-height:1.6;">
            若填写企业邮箱时报 1063001，通常是飞书账号未绑定该邮箱或不在应用可用范围内；可直接改用飞书 Open ID（ou_...）、手机号，或开启上方「组织内链接可编辑」后打开链接直接编辑。
          </div>

          <div class="editor-actions" style="justify-content:flex-end;">
            <button type="button" class="btn" onClick=${onClose}>取消</button>
            <button type="submit" class="btn primary" disabled=${!isValid || busy}>
              ${busy ? '正在授权...' : '执行补偿授权'}
            </button>
          </div>
        </form>
      </div>
    </div>
  `;
}
