import { html } from 'htm/preact';

export function ItemEditorCard({ item, onPatch, onToggleSelect, onDelete }) {
  const isReported = item.status === 'reported';
  const extraProjects = (item.touchedProjects || []).filter((p) => p && p !== item.project);

  return html`
    <div class="tl-card">
      <div class="tl-card-top">
        <input
          type="checkbox"
          class="tl-check"
          checked=${item.selected}
          disabled=${isReported}
          onChange=${(e) => onToggleSelect(item.id, e.target.checked)}
        />
        <span class="pill">${item.startTime} - ${item.endTime}</span>
        <input
          type="text"
          class="proj-input"
          value=${item.project}
          disabled=${isReported}
          onChange=${(e) => onPatch(item.id, { project: e.target.value })}
        />
        <span class="pill cat">${item.category}</span>
        ${extraProjects.length > 0 &&
        html`<span class="pill cross" title="工具调用实际读写或调研了这些项目">
          🔀 跨项目: ${extraProjects.join(', ')}
        </span>`}
        <span class="pill status-${item.status}">${isReported ? '✅ 已上报' : '📝 待确认'}</span>
      </div>
      <input
        type="text"
        class="title-input"
        value=${item.title}
        disabled=${isReported}
        onChange=${(e) => onPatch(item.id, { title: e.target.value })}
      />
      <textarea
        class="summary-input"
        disabled=${isReported}
        value=${item.summary}
        onChange=${(e) => onPatch(item.id, { summary: e.target.value })}
      />
      <div class="tl-card-foot">
        <span>来源：${item.source} · 聚合 ${item.rawCount} 条原始对话</span>
        <button class="btn danger" onClick=${() => onDelete(item.id)}>删除</button>
      </div>
    </div>
  `;
}
