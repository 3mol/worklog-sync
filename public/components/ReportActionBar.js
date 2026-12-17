import { html } from 'htm/preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  IconChevronDown,
  IconCopy,
  IconDownload,
  IconEdit,
  IconRefresh,
  IconSend,
} from '../utils/icons.js';

export function ReportActionBar({
  pushed,
  busy,
  editing = false,
  onCopy,
  onPush,
  onRegenerate,
  onToggleEdit,
  exportUrl,
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef(null);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onDocClick = (e) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  return html`
    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
      <button type="button" class="btn" onClick=${onCopy}>
        <${IconCopy} />
        复制
      </button>

      <button
        type="button"
        class="btn ${pushed ? '' : 'primary'}"
        disabled=${busy || editing}
        title=${editing ? '请先保存或取消正文编辑后再推送' : ''}
        onClick=${onPush}
      >
        <${IconSend} />
        ${pushed ? '再次推送' : '推送飞书'}
      </button>

      <div class="dropdown" ref=${menuWrapRef}>
        <button
          type="button"
          class="btn"
          aria-expanded=${menuOpen}
          onClick=${() => setMenuOpen((v) => !v)}
        >
          更多
          <${IconChevronDown} />
        </button>

        ${menuOpen &&
        html`
          <div class="dropdown-menu">
            ${onToggleEdit &&
            html`
              <button
                type="button"
                class="dropdown-item"
                onClick=${() => {
                  setMenuOpen(false);
                  onToggleEdit();
                }}
              >
                <${IconEdit} />
                ${editing ? '取消编辑' : '编辑正文'}
              </button>
            `}
            ${exportUrl &&
            html`
              <a
                class="dropdown-item"
                href=${exportUrl}
                download
                style="text-decoration:none;"
                onClick=${() => setMenuOpen(false)}
              >
                <${IconDownload} />
                导出 .md
              </a>
            `}
            ${(onToggleEdit || exportUrl) && html`<div class="dropdown-divider"></div>`}
            <button
              type="button"
              class="dropdown-item"
              disabled=${busy}
              onClick=${() => {
                setMenuOpen(false);
                onRegenerate();
              }}
            >
              <${IconRefresh} />
              重新生成
            </button>
          </div>
        `}
      </div>
    </div>
  `;
}
