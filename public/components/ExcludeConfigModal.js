import { html } from 'htm/preact';
import { useState } from 'preact/hooks';

export function ExcludeConfigModal({
  open,
  excludeProjects,
  hideExcludedProjects,
  onClose,
  onSaveConfig,
}) {
  const [input, setInput] = useState('');

  if (!open) return null;

  const addProject = () => {
    const name = input.trim();
    if (!name) return;
    if (!excludeProjects.includes(name)) {
      onSaveConfig({ excludeProjects: [...excludeProjects, name] });
    }
    setInput('');
  };

  const removeProject = (name) => {
    onSaveConfig({ excludeProjects: excludeProjects.filter((p) => p !== name) });
  };

  return html`
    <div
      class="modal-backdrop"
      onClick=${(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div class="modal-card" style="max-width:560px;">
        <div class="modal-head">
          <h2>⚙️ 上报过滤器（excludeProjects）</h2>
          <button class="btn" onClick=${onClose}>关闭 (Esc)</button>
        </div>
        <div class="modal-body">
          <p style="margin:0 0 12px; font-size:13px; color:var(--muted);">
            被排除的项目默认不勾选、且上报飞书多维表格时会自动跳过。也可以直接在甘特图左侧<strong>右键项目名称</strong>快速加入或移出。
          </p>

          <label
            style="display:flex; align-items:center; gap:8px; margin-bottom:14px; padding:9px 12px; border-radius:9px; background:rgba(15,23,42,0.6); border:1px solid var(--border); cursor:pointer; font-size:13px;"
          >
            <input
              type="checkbox"
              class="tl-check"
              checked=${hideExcludedProjects}
              onChange=${(e) =>
                onSaveConfig({ hideExcludedProjects: e.target.checked })
              }
            />
            <span>在时间轴 / 甘特图中<strong>不展示</strong>已排除的项目（默认展示）</span>
          </label>

          <div style="display:flex; gap:8px;">
            <input
              type="text"
              placeholder="输入项目名（如 dotfiles）..."
              value=${input}
              onInput=${(e) => setInput(e.target.value)}
              onKeyDown=${(e) => {
                if (e.key === 'Enter') addProject();
              }}
              style="flex:1;"
            />
            <button class="btn primary" onClick=${addProject}>添加</button>
          </div>
          <div class="chip-list">
            ${excludeProjects.length === 0
              ? html`<span style="font-size:12.5px; color:var(--dim);">暂无排除项目</span>`
              : excludeProjects.map(
                  (p) => html`
                    <span class="exclude-chip" key=${p}>
                      <span>🚫 ${p}</span>
                      <button title="移出过滤" onClick=${() => removeProject(p)}>×</button>
                    </span>
                  `,
                )}
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn primary" onClick=${onClose}>完成</button>
        </div>
      </div>
    </div>
  `;
}
