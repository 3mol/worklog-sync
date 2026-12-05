import { html } from 'htm/preact';
import { useEffect, useState } from 'preact/hooks';
import { IconTrash } from '../utils/icons.js';

const CATEGORY_OPTIONS = [
  '功能开发',
  'Bug修复',
  '方案调研',
  '重构优化',
  '运维配置',
  '生产数据修改',
  '其他',
];

export function ItemEditorCard({
  item,
  isExcluded,
  onPatch,
  onToggleSelect,
  onDelete,
  onClose,
}) {
  const isReported = item.status === 'reported';
  const extraProjects = (item.touchedProjects || []).filter(
    (p) => p && p !== item.project,
  );

  const [project, setProject] = useState(item.project || '');
  const [category, setCategory] = useState(item.category || '功能开发');
  const [title, setTitle] = useState(item.title || '');
  const [summary, setSummary] = useState(item.summary || '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setProject(item.project || '');
    setCategory(item.category || '功能开发');
    setTitle(item.title || '');
    setSummary(item.summary || '');
  }, [item.id, item.updatedAt, item.project, item.category, item.title, item.summary]);

  const dirty =
    project !== (item.project || '') ||
    category !== (item.category || '') ||
    title !== (item.title || '') ||
    summary !== (item.summary || '');

  const handleSave = async () => {
    if (!dirty || isReported || saving) return;
    setSaving(true);
    try {
      await onPatch(item.id, {
        project: project.trim() || item.project,
        category,
        title: title.trim() || item.title,
        summary: summary.trim(),
      });
    } finally {
      setSaving(false);
    }
  };

  const onFormKeyDown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      handleSave();
    }
  };

  return html`
    <div class="editor-form" onKeyDown=${onFormKeyDown}>
      <div class="form-grid">
        <div class="form-field">
          <label class="form-label">项目</label>
          <input
            type="text"
            value=${project}
            disabled=${isReported}
            onInput=${(e) => setProject(e.target.value)}
          />
        </div>
        <div class="form-field">
          <label class="form-label">分类</label>
          <select
            value=${category}
            disabled=${isReported}
            onChange=${(e) => setCategory(e.target.value)}
          >
            ${!CATEGORY_OPTIONS.includes(category) &&
            html`<option value=${category}>${category}</option>`}
            ${CATEGORY_OPTIONS.map((c) => html`<option value=${c}>${c}</option>`)}
          </select>
        </div>
      </div>

      <div class="form-field">
        <label class="form-label">标题</label>
        <input
          type="text"
          value=${title}
          disabled=${isReported}
          onInput=${(e) => setTitle(e.target.value)}
        />
      </div>

      <div class="form-field">
        <label class="form-label">摘要</label>
        <textarea
          rows="3"
          style="resize:vertical;"
          value=${summary}
          disabled=${isReported}
          onInput=${(e) => setSummary(e.target.value)}
        />
      </div>

      ${extraProjects.length > 0 &&
      html`
        <div class="chip-list">
          ${extraProjects.map(
            (p) => html`<span class="pill cross" key=${p}>涉及项目: ${p}</span>`,
          )}
        </div>
      `}

      <div class="editor-meta-bar">
        <span>来源 ${item.source} · 聚合 ${item.rawCount} 条对话</span>
        <label style="display:inline-flex; align-items:center; gap:7px; cursor:pointer; color:var(--text);">
          <input
            type="checkbox"
            class="tl-check"
            checked=${Boolean(item.selected)}
            disabled=${isReported || isExcluded}
            onChange=${(e) => onToggleSelect(item.id, e.target.checked)}
          />
          <span>纳入飞书上报</span>
        </label>
      </div>

      <div class="editor-actions">
        <button class="btn danger sm" onClick=${() => onDelete(item.id)}>
          <${IconTrash} />
          删除
        </button>
        <div style="display:flex; gap:8px;">
          ${onClose &&
          html`<button class="btn" onClick=${onClose}>取消</button>`}
          <button
            class="btn primary"
            disabled=${!dirty || isReported || saving}
            onClick=${handleSave}
          >
            ${saving ? '保存中...' : '保存修改'}
          </button>
        </div>
      </div>
    </div>
  `;
}
