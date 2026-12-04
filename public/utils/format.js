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
  { label: '功能开发', color: 'linear-gradient(135deg, #6366f1, #4f46e5)' },
  { label: 'Bug修复', color: 'linear-gradient(135deg, #f43f5e, #e11d48)' },
  { label: '方案调研', color: 'linear-gradient(135deg, #06b6d4, #0891b2)' },
  { label: '重构优化', color: 'linear-gradient(135deg, #a855f7, #7e22ce)' },
  { label: '运维配置', color: 'linear-gradient(135deg, #f59e0b, #d97706)' },
  { label: '生产数据修改', color: 'linear-gradient(135deg, #f97316, #ea580c)' },
  { label: '其他 / 调试', color: 'linear-gradient(135deg, #3b82f6, #2563eb)' },
  { label: '不上报（已排除）', color: 'linear-gradient(135deg, #475569, #334155)' },
];

export function getCategoryColor(cat) {
  const c = String(cat || '');
  if (c.includes('功能') || c.includes('开发')) return CATEGORY_LEGEND[0].color;
  if (c.includes('Bug') || c.includes('修复')) return CATEGORY_LEGEND[1].color;
  if (c.includes('调研') || c.includes('方案')) return CATEGORY_LEGEND[2].color;
  if (c.includes('重构') || c.includes('优化')) return CATEGORY_LEGEND[3].color;
  if (c.includes('运维') || c.includes('配置')) return CATEGORY_LEGEND[4].color;
  if (c.includes('生产') || c.includes('数据')) return CATEGORY_LEGEND[5].color;
  return CATEGORY_LEGEND[6].color;
}

export function getProjectDotColor(project) {
  const palette = ['#818cf8', '#22d3ee', '#34d399', '#f472b6', '#fbbf24', '#a78bfa'];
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
