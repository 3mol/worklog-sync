import { html } from 'htm/preact';
import { useState } from 'preact/hooks';
import { formatMinutesShort } from './DonutChart.js';

const LEFT_DOMAINS = ['frontend', 'backend', 'data'];
const RIGHT_DOMAINS = ['ai_engineering', 'architecture', 'devops'];

const ROW_HEIGHT = 32;
const BRANCH_GAP = 22;
const PAD_Y = 24;
const MAX_LEAVES_PER_BRANCH = 7;

function truncateLabel(name, maxLen = 15) {
  const s = String(name || '');
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

function layoutSideBranches(branches, domainKeys) {
  const branchMap = new Map((branches || []).map((b) => [b.key, b]));
  const items = [];
  let cursorY = 0;

  for (const key of domainKeys) {
    const branch = branchMap.get(key);
    if (!branch) continue;
    const visibleNodes = (branch.nodes || []).slice(0, MAX_LEAVES_PER_BRANCH);
    const rows = Math.max(1, visibleNodes.length);
    const blockHeight = Math.max(52, rows * ROW_HEIGHT + 12);
    const hubY = cursorY + blockHeight / 2;

    const leaves = visibleNodes.map((node, idx) => {
      const leafY =
        visibleNodes.length === 1
          ? hubY
          : cursorY + 6 + (idx + 0.5) * ROW_HEIGHT;
      return { node, y: leafY };
    });

    items.push({
      branch,
      hubY,
      blockHeight,
      leaves,
      extraCount: Math.max(0, (branch.nodes || []).length - visibleNodes.length),
    });

    cursorY += blockHeight + BRANCH_GAP;
  }

  const totalHeight = items.length > 0 ? cursorY - BRANCH_GAP : 0;
  return { items, totalHeight };
}

export function SkillTreeCanvas({
  branches,
  totalSkills,
  totalMinutes,
  selectedSlug,
  activeDomain,
  newSkillSlugs = [],
  onSelectSkill,
  onSelectDomain,
}) {
  const [hoverDomain, setHoverDomain] = useState(null);
  const newSlugSet = new Set(newSkillSlugs);

  const svgWidth = 920;
  const cx = 460;
  const leftHubX = 292;
  const rightHubX = 628;
  const hubW = 114;
  const hubH = 30;
  const leftLeafX = 194;
  const rightLeafX = 726;

  const leftLayout = layoutSideBranches(branches, LEFT_DOMAINS);
  const rightLayout = layoutSideBranches(branches, RIGHT_DOMAINS);
  const contentHeight = Math.max(leftLayout.totalHeight, rightLayout.totalHeight);
  const svgHeight = Math.max(380, contentHeight + PAD_Y * 2);
  const cy = svgHeight / 2;

  const leftOffsetY = (svgHeight - leftLayout.totalHeight) / 2;
  const rightOffsetY = (svgHeight - rightLayout.totalHeight) / 2;

  const focusDomain = hoverDomain || (activeDomain !== 'all' ? activeDomain : null);
  const activeBranch =
    activeDomain !== 'all'
      ? (branches || []).find((b) => b.key === activeDomain)
      : null;

  const renderSide = (layout, offsetY, side) => {
    const isLeft = side === 'left';
    const hubX = isLeft ? leftHubX : rightHubX;
    const leafX = isLeft ? leftLeafX : rightLeafX;
    const hubInnerX = isLeft ? hubX + hubW / 2 : hubX - hubW / 2;
    const hubOuterX = isLeft ? hubX - hubW / 2 : hubX + hubW / 2;
    const trunkAttachX = isLeft ? cx - 42 : cx + 42;

    return layout.items.map(({ branch, hubY: rawHubY, leaves, extraCount }) => {
      const hubY = rawHubY + offsetY;
      const isDimmed = focusDomain && focusDomain !== branch.key;
      const isDomainActive = activeDomain === branch.key;
      const strokeW =
        branch.nodeCount > 0 ? Math.max(2, Math.min(6.5, 1.8 + branch.ratio * 12)) : 1.5;

      const midTrunkX = (trunkAttachX + hubInnerX) / 2;
      const trunkPath = `M ${trunkAttachX} ${cy} C ${midTrunkX} ${cy}, ${midTrunkX} ${hubY}, ${hubInnerX} ${hubY}`;

      return html`
        <g
          key=${branch.key}
          class="tree-branch-group ${isDimmed ? 'dimmed' : ''}"
          onMouseEnter=${() => setHoverDomain(branch.key)}
          onMouseLeave=${() => setHoverDomain(null)}
        >
          <path
            d=${trunkPath}
            fill="none"
            stroke=${branch.color}
            stroke-width=${strokeW}
            stroke-opacity=${branch.nodeCount > 0 ? 0.55 : 0.18}
            stroke-linecap="round"
          />

          ${leaves.map(({ node, y: rawLeafY }) => {
            const leafY = rawLeafY + offsetY;
            const leafR = 7 + node.level * 1.25;
            const isSelected = selectedSlug === node.slug;
            const isNew = newSlugSet.has(node.slug);
            const leafMidX = (hubOuterX + leafX) / 2;
            const leafPath = `M ${hubOuterX} ${hubY} C ${leafMidX} ${hubY}, ${leafMidX} ${leafY}, ${leafX} ${leafY}`;
            const labelX = isLeft ? leafX - 18 : leafX + 18;
            const labelAnchor = isLeft ? 'end' : 'start';

            return html`
              <g
                key=${node.slug}
                class="tree-leaf-node ${isSelected ? 'selected' : ''}"
                style="cursor:pointer;"
                onClick=${(e) => {
                  e.stopPropagation();
                  onSelectSkill(node.slug);
                }}
              >
                <path
                  d=${leafPath}
                  fill="none"
                  stroke=${branch.color}
                  stroke-width=${isSelected ? 2.2 : 1.35}
                  stroke-opacity=${isSelected ? 0.88 : 0.42}
                />
                ${isSelected &&
                html`
                  <circle
                    cx=${leafX}
                    cy=${leafY}
                    r=${leafR + 4.5}
                    fill="none"
                    stroke=${branch.color}
                    stroke-width="1.8"
                    stroke-dasharray="3 2"
                  />
                `}
                <circle
                  cx=${leafX}
                  cy=${leafY}
                  r=${leafR}
                  fill="var(--surface)"
                  stroke=${branch.color}
                  stroke-width=${isSelected ? 2.6 : 1.8}
                />
                <circle
                  cx=${leafX}
                  cy=${leafY}
                  r=${Math.max(3, leafR - 3.5)}
                  fill=${branch.color}
                  fill-opacity=${0.2 + node.level * 0.14}
                />
                <text
                  x=${leafX}
                  y=${leafY + 3.5}
                  text-anchor="middle"
                  class="tree-leaf-lvl"
                >
                  ${node.level}
                </text>
                ${isNew &&
                html`
                  <circle
                    cx=${leafX + (isLeft ? -leafR * 0.72 : leafR * 0.72)}
                    cy=${leafY - leafR * 0.72}
                    r="3.8"
                    fill="var(--green)"
                    stroke="var(--surface)"
                    stroke-width="1.4"
                  />
                `}
                <text
                  x=${labelX}
                  y=${leafY + 4}
                  text-anchor=${labelAnchor}
                  class="tree-leaf-label ${isSelected ? 'selected' : ''}"
                >
                  ${truncateLabel(node.name)}
                </text>
                <title>
                  ${node.name} · Lv.${node.level} · ${formatMinutesShort(node.totalMinutes)} (${node.evidenceCount} 次实践)
                </title>
              </g>
            `;
          })}

          <g
            style="cursor:pointer;"
            onClick=${() => onSelectDomain(isDomainActive ? 'all' : branch.key)}
          >
            <rect
              x=${hubX - hubW / 2}
              y=${hubY - hubH / 2}
              width=${hubW}
              height=${hubH}
              rx="15"
              fill="var(--surface)"
              stroke=${branch.color}
              stroke-width=${isDomainActive ? 2.6 : 1.7}
            />
            <circle
              cx=${hubX - hubW / 2 + 15}
              cy=${hubY}
              r="4"
              fill=${branch.color}
            />
            <text
              x=${hubX - hubW / 2 + 25}
              y=${hubY + 4}
              text-anchor="start"
              class="tree-hub-title"
            >
              ${branch.shortLabel}
            </text>
            <text
              x=${hubX + hubW / 2 - 11}
              y=${hubY + 3.5}
              text-anchor="end"
              class="tree-hub-sub"
            >
              ${branch.nodeCount > 0 ? `${Math.round(branch.ratio * 100)}%` : '0%'}
            </text>
            ${extraCount > 0 &&
            html`
              <text
                x=${hubX}
                y=${hubY + hubH / 2 + 13}
                text-anchor="middle"
                class="tree-hub-extra"
              >
                +${extraCount} 项（点击展开）
              </text>
            `}
          </g>
        </g>
      `;
    });
  };

  return html`
    <div class="skill-tree-card">
      <div class="skill-tree-head">
        <div>
          <span class="periodic-section-title">个人技能树 🌳</span>
          <span class="view-meta" style="margin-left:8px;">
            点击技能节点查看能力注记与工作证据溯源
          </span>
        </div>
        <div class="domain-filter-pills">
          <button
            type="button"
            class="domain-pill ${activeDomain === 'all' ? 'active' : ''}"
            onClick=${() => onSelectDomain('all')}
          >
            全部 (${totalSkills})
          </button>
          ${(branches || []).map(
            (b) => html`
              <button
                key=${b.key}
                type="button"
                class="domain-pill ${activeDomain === b.key ? 'active' : ''}"
                onMouseEnter=${() => setHoverDomain(b.key)}
                onMouseLeave=${() => setHoverDomain(null)}
                onClick=${() => onSelectDomain(activeDomain === b.key ? 'all' : b.key)}
              >
                <span class="gantt-lane-dot" style="background:${b.color};"></span>
                <span>${b.shortLabel}</span>
                <span class="view-meta">${b.nodeCount}</span>
              </button>
            `,
          )}
        </div>
      </div>

      <div class="skill-tree-svg-wrap">
        <svg
          class="skill-tree-svg"
          viewBox="0 0 ${svgWidth} ${svgHeight}"
          role="img"
          aria-label="个人技术画像技能树"
        >
          ${renderSide(leftLayout, leftOffsetY, 'left')}
          ${renderSide(rightLayout, rightOffsetY, 'right')}

          <g class="tree-trunk-node">
            <circle
              cx=${cx}
              cy=${cy}
              r="42"
              fill="var(--surface-2)"
              stroke="var(--border-strong)"
              stroke-width="2"
            />
            <text x=${cx} y=${cy - 6} text-anchor="middle" font-size="20">🌳</text>
            <text x=${cx} y=${cy + 14} text-anchor="middle" class="tree-trunk-title">
              ${totalSkills} 项技能
            </text>
            <text x=${cx} y=${cy + 28} text-anchor="middle" class="tree-trunk-sub">
              ${formatMinutesShort(totalMinutes)}
            </text>
          </g>
        </svg>
      </div>

      ${activeBranch &&
      html`
        <div class="skill-branch-tray">
          <div class="skill-branch-tray-head">
            <span class="gantt-lane-dot" style="background:${activeBranch.color};"></span>
            <strong>${activeBranch.label}</strong>
            <span class="view-meta">
              ${activeBranch.nodeCount} 项技能 · ${formatMinutesShort(activeBranch.totalMinutes)}
            </span>
          </div>
          ${activeBranch.nodes.length === 0
            ? html`<span class="view-meta">该主干暂无已点亮技能</span>`
            : html`
                <div class="skill-chip-tray">
                  ${activeBranch.nodes.map(
                    (n) => html`
                      <button
                        key=${n.slug}
                        type="button"
                        class="skill-tray-chip ${selectedSlug === n.slug ? 'active' : ''}"
                        onClick=${() => onSelectSkill(n.slug)}
                      >
                        <span>${n.name}</span>
                        <span class="view-meta">Lv.${n.level} · ${formatMinutesShort(n.totalMinutes)}</span>
                      </button>
                    `,
                  )}
                </div>
              `}
        </div>
      `}
    </div>
  `;
}
