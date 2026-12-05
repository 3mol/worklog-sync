export function getWeekday(dateStr) {
  const days = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const d = new Date(`${dateStr}T00:00:00`);
  return Number.isNaN(d.getTime()) ? '' : days[d.getDay()];
}

export function timeToMinutes(hhmm) {
  const [h, m] = String(hhmm || '00:00').split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

export const CATEGORY_LEGEND = [
  { label: '功能开发', tag: 'feature', tagColor: 'var(--cat-feature-fg)', accent: '#3b82f6', bg: 'rgba(59, 130, 246, 0.16)', border: 'rgba(59, 130, 246, 0.34)' },
  { label: 'Bug修复', tag: 'bug', tagColor: 'var(--cat-bug-fg)', accent: '#f43f5e', bg: 'rgba(244, 63, 94, 0.16)', border: 'rgba(244, 63, 94, 0.34)' },
  { label: '方案调研', tag: 'research', tagColor: 'var(--cat-research-fg)', accent: '#06b6d4', bg: 'rgba(6, 182, 212, 0.16)', border: 'rgba(6, 182, 212, 0.34)' },
  { label: '重构优化', tag: 'refactor', tagColor: 'var(--cat-refactor-fg)', accent: '#8b5cf6', bg: 'rgba(139, 92, 246, 0.16)', border: 'rgba(139, 92, 246, 0.34)' },
  { label: '运维配置', tag: 'ops', tagColor: 'var(--cat-ops-fg)', accent: '#eab308', bg: 'rgba(234, 179, 8, 0.15)', border: 'rgba(234, 179, 8, 0.34)' },
  { label: '生产数据修改', tag: 'prod-data', tagColor: 'var(--cat-prod-fg)', accent: '#f97316', bg: 'rgba(249, 115, 22, 0.17)', border: 'rgba(249, 115, 22, 0.36)' },
  { label: '其他', tag: 'other', tagColor: 'var(--cat-other-fg)', accent: '#64748b', bg: 'rgba(100, 116, 139, 0.18)', border: 'rgba(100, 116, 139, 0.36)' },
  { label: '不上报', tag: 'skip', tagColor: 'var(--cat-excluded-fg)', accent: '#52525b', bg: 'rgba(82, 82, 91, 0.14)', border: 'rgba(113, 113, 122, 0.28)' },
];

export function getCategoryStyle(cat) {
  const c = String(cat || '');
  if (c.includes('功能') || c.includes('开发')) return CATEGORY_LEGEND[0];
  if (c.toLowerCase().includes('bug') || c.includes('修复')) return CATEGORY_LEGEND[1];
  if (c.includes('调研') || c.includes('方案')) return CATEGORY_LEGEND[2];
  if (c.includes('重构') || c.includes('优化')) return CATEGORY_LEGEND[3];
  if (c.includes('运维') || c.includes('配置')) return CATEGORY_LEGEND[4];
  if (c.includes('生产') || c.includes('数据')) return CATEGORY_LEGEND[5];
  return CATEGORY_LEGEND[6];
}

export function getProjectDotColor(project) {
  const palette = ['#60a5fa', '#22d3ee', '#34d399', '#a78bfa', '#fbbf24', '#fb7185'];
  let hash = 0;
  for (const ch of String(project || '')) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return palette[hash % palette.length];
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderInlineMarkdown(escaped) {
  return escaped
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}

export function renderMarkdownToHtml(md) {
  const lines = String(md ?? '').split(/\r?\n/);
  const out = [];
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) { out.push('</ul>'); inUl = false; }
    if (inOl) { out.push('</ol>'); inOl = false; }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeLists();
      continue;
    }

    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      closeLists();
      const level = Math.min(3, headingMatch[1].length);
      out.push(`<h${level}>${renderInlineMarkdown(escapeHtml(headingMatch[2]))}</h${level}>`);
      continue;
    }

    const ulMatch = line.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (inOl) { out.push('</ol>'); inOl = false; }
      if (!inUl) { out.push('<ul>'); inUl = true; }
      out.push(`<li>${renderInlineMarkdown(escapeHtml(ulMatch[1]))}</li>`);
      continue;
    }

    const olMatch = line.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (!inOl) { out.push('<ol>'); inOl = true; }
      out.push(`<li>${renderInlineMarkdown(escapeHtml(olMatch[1]))}</li>`);
      continue;
    }

    closeLists();
    out.push(`<p>${renderInlineMarkdown(escapeHtml(line))}</p>`);
  }

  closeLists();
  return out.join('');
}
