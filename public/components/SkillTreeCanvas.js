import { html } from 'htm/preact';
import { useState } from 'preact/hooks';
import { formatMinutesShort } from './DonutChart.js';

const BRANCH_ANCHORS = {
  frontend: { x: 250, y: 122, startDeg: -165, endDeg: -65 },
  ai_engineering: { x: 610, y: 122, startDeg: -115, endDeg: -15 },
  backend: { x: 218, y: 260, startDeg: 130, endDeg: 230 },
  architecture: { x: 642, y: 260, startDeg: -50, endDeg: 50 },
  data: { x: 250, y: 398, startDeg: 65, endDeg: 165 },
  devops: { x: 610, y: 398, startDeg: 15, endDeg: 115 },
};

function computeLeafCoords(hub, count, radius = 76) {
  if (count <= 0) return [];
  if (count === 1) {
    const mid = ((hub.startDeg + hub.endDeg) / 2) * (Math.PI / 180);
    return [{ x: hub.x + Math.cos(mid) * radius, y: hub.y + Math.sin(mid) * radius, angle: mid }];
  }
  const coords = [];
  for (let i = 0; i < count; i += 1) {
    const t = i / (count - 1);
    const deg = hub.startDeg + t * (hub.endDeg - hub.startDeg);
    const rad = deg * (Math.PI / 180);
    coords.push({
      x: hub.x + Math.cos(rad) * radius,
      y: hub.y + Math.sin(rad) * radius,
      angle: rad,
    });
  }
  return coords;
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
  const cx = 430;
  const cy = 260;

  const focusDomain = hoverDomain || (activeDomain !== 'all' ? activeDomain : null);
  const activeBranch =
    activeDomain !== 'all'
      ? branches.find((b) => b.key === activeDomain)
      : null;

  return html`
    <div class="skill-tree-card">
      <div class="skill-tree-head">
        <div>
          <span class="periodic-section-title">个人技能树 🌳</span>
          <span class="view-meta" style="margin-left:8px;">
            点击任意技能节点查看能力注记与工作证据溯源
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
          ${branches.map(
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
          viewBox="0 0 860 520"
          role="img"
          aria-label="个人技术画像技能树"
        >
          ${branches.map((branch) => {
            const hub = BRANCH_ANCHORS[branch.key];
            if (!hub) return null;
            const isDimmed = focusDomain && focusDomain !== branch.key;
            const strokeW = branch.nodeCount > 0 ? Math.max(2.2, Math.min(7.5, 2 + branch.ratio * 14)) : 1.5;
            const midX = (cx + hub.x) / 2;
            const pathD = `M ${cx} ${cy} C ${midX} ${cy}, ${midX} ${hub.y}, ${hub.x} ${hub.y}`;
            const topLeaves = branch.nodes.slice(0, 6);
            const coords = computeLeafCoords(hub, topLeaves.length, 76);

            return html`
              <g
                key=${branch.key}
                class="tree-branch-group ${isDimmed ? 'dimmed' : ''}"
                onMouseEnter=${() => setHoverDomain(branch.key)}
                onMouseLeave=${() => setHoverDomain(null)}
              >
                <path
                  d=${pathD}
                  fill="none"
                  stroke=${branch.color}
                  stroke-width=${strokeW}
                  stroke-opacity=${branch.nodeCount > 0 ? 0.52 : 0.18}
                  stroke-linecap="round"
                />

                ${topLeaves.map((node, idx) => {
                  const pos = coords[idx];
                  const leafR = 8 + node.level * 2.2;
                  const isSelected = selectedSlug === node.slug;
                  const isNew = newSlugSet.has(node.slug);
                  const isLeft = pos.x < cx;
                  const labelX = isLeft ? pos.x - leafR - 6 : pos.x + leafR + 6;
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
                      <line
                        x1=${hub.x}
                        y1=${hub.y}
                        x2=${pos.x}
                        y2=${pos.y}
                        stroke=${branch.color}
                        stroke-width=${isSelected ? 2.4 : 1.4}
                        stroke-opacity=${isSelected ? 0.85 : 0.38}
                      />
                      ${isSelected &&
                      html`
                        <circle
                          cx=${pos.x}
                          cy=${pos.y}
                          r=${leafR + 5}
                          fill="none"
                          stroke=${branch.color}
                          stroke-width="2"
                          stroke-dasharray="3 2"
                        />
                      `}
                      <circle
                        cx=${pos.x}
                        cy=${pos.y}
                        r=${leafR}
                        fill="var(--surface)"
                        stroke=${branch.color}
                        stroke-width=${isSelected ? 2.8 : 2}
                      />
                      <circle
                        cx=${pos.x}
                        cy=${pos.y}
                        r=${Math.max(3, leafR - 4.5)}
                        fill=${branch.color}
                        fill-opacity=${0.2 + node.level * 0.14}
                      />
                      <text
                        x=${pos.x}
                        y=${pos.y + 3.5}
                        text-anchor="middle"
                        class="tree-leaf-lvl"
                      >
                        ${node.level}
                      </text>
                      ${isNew &&
                      html`
                        <circle
                          cx=${pos.x + leafR * 0.72}
                          cy=${pos.y - leafR * 0.72}
                          r="4"
                          fill="var(--green)"
                          stroke="var(--surface)"
                          stroke-width="1.5"
                        />
                      `}
                      <text
                        x=${labelX}
                        y=${pos.y + 4}
                        text-anchor=${labelAnchor}
                        class="tree-leaf-label ${isSelected ? 'selected' : ''}"
                      >
                        ${node.name}
                      </text>
                      <title>
                        ${node.name} · Lv.${node.level} · ${formatMinutesShort(node.totalMinutes)} (${node.evidenceCount} 次实践)
                      </title>
                    </g>
                  `;
                })}

                <g
                  style="cursor:pointer;"
                  onClick=${() => onSelectDomain(activeDomain === branch.key ? 'all' : branch.key)}
                >
                  <circle
                    cx=${hub.x}
                    cy=${hub.y}
                    r="27"
                    fill="var(--surface)"
                    stroke=${branch.color}
                    stroke-width=${activeDomain === branch.key ? 3 : 2}
                  />
                  <text
                    x=${hub.x}
                    y=${hub.y - 2}
                    text-anchor="middle"
                    class="tree-hub-title"
                  >
                    ${branch.shortLabel}
                  </text>
                  <text
                    x=${hub.x}
                    y=${hub.y + 13}
                    text-anchor="middle"
                    class="tree-hub-sub"
                  >
                    ${branch.nodeCount > 0 ? `${Math.round(branch.ratio * 100)}%` : '待点亮'}
                  </text>
                </g>
              </g>
            `;
          })}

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
