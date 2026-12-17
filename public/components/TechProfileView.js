import { html } from 'htm/preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { getCategoryStyle, getProjectDotColor } from '../utils/format.js';
import { IconRefresh, IconSparkles, IconTree } from '../utils/icons.js';
import { formatMinutesShort } from './DonutChart.js';
import { SkillTreeCanvas } from './SkillTreeCanvas.js';

export function TechProfileView({
  profile,
  busy,
  onRefresh,
  onInspectItem,
  onToast,
}) {
  const [rangeDays, setRangeDays] = useState(0); // 0 = all, 90, 30
  const [activeDomain, setActiveDomain] = useState('all');
  const [selectedSlug, setSelectedSlug] = useState('');
  const [inspectorTab, setInspectorTab] = useState('detail'); // 'detail' | 'insights' | 'evolution'
  const [evidenceDetail, setEvidenceDetail] = useState(null);
  const [loadingEvidence, setLoadingEvidence] = useState(false);

  const allNodes = useMemo(
    () =>
      (profile?.branches || [])
        .flatMap((b) => b.nodes || [])
        .sort((a, b) => b.xp - a.xp || b.totalMinutes - a.totalMinutes),
    [profile],
  );

  const nodeMap = useMemo(
    () => new Map(allNodes.map((n) => [n.slug, n])),
    [allNodes],
  );

  const branchMap = useMemo(
    () => new Map((profile?.branches || []).map((b) => [b.key, b])),
    [profile],
  );

  useEffect(() => {
    if (allNodes.length === 0) {
      setSelectedSlug('');
      setEvidenceDetail(null);
      return;
    }
    if (!selectedSlug || !nodeMap.has(selectedSlug)) {
      setSelectedSlug(allNodes[0].slug);
    }
  }, [allNodes, nodeMap, selectedSlug]);

  useEffect(() => {
    if (!selectedSlug || !nodeMap.has(selectedSlug)) {
      setEvidenceDetail(null);
      return;
    }
    let cancelled = false;
    setLoadingEvidence(true);
    fetch(`/api/tech-profile/skills/${encodeURIComponent(selectedSlug)}/evidence`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled) {
          setEvidenceDetail(data);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setEvidenceDetail(null);
          onToast?.('加载技能溯源证据失败', true);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingEvidence(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedSlug, profile?.meta?.updatedAt]);

  if (!profile || !profile.hasData) {
    return html`
      <div class="tech-profile-empty">
        <div class="empty-state" style="max-width:540px;">
          <div style="font-size:28px; line-height:1;">🌳</div>
          <h2 style="margin:0; font-size:17px; color:var(--text-strong);">构建你的个人技术画像</h2>
          <p style="margin:0; color:var(--text-secondary); line-height:1.6;">
            系统将基于工作时间线，按 6 大技术主干（前端交互 / 后端服务 / 数据存储 / 工程运维 / AI 工程 / 架构排障）提炼可迁移的通用技能树与月度演进。
          </p>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; justify-content:center;">
            <select
              value=${String(rangeDays)}
              onChange=${(e) => setRangeDays(Number(e.target.value))}
            >
              <option value="0">全部历史记录</option>
              <option value="90">近 90 天</option>
              <option value="30">近 30 天</option>
            </select>
            <button
              type="button"
              class="btn primary"
              disabled=${busy}
              onClick=${() => onRefresh(rangeDays > 0 ? rangeDays : undefined)}
            >
              <${IconTree} />
              ${busy ? '生成中...' : '立即生成个人技术画像'}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  const meta = profile.meta;
  const selectedNode = selectedSlug ? nodeMap.get(selectedSlug) || null : null;
  const selectedBranch = selectedNode ? branchMap.get(selectedNode.domain) || null : null;
  const evolution = profile.monthlyEvolution || [];
  const latestMonthNewSlugs =
    evolution.length > 0 ? evolution[evolution.length - 1].newSkills.map((s) => s.slug) : [];

  const updatedStr = meta?.updatedAt
    ? new Date(meta.updatedAt).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : '';

  const handleSelectSkill = (slug) => {
    setSelectedSlug(slug);
    setInspectorTab('detail');
  };

  return html`
    <div class="tech-profile-cockpit">
      <section class="persona-strip">
        <div class="persona-strip-top">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; min-width:0;">
            <h2 class="persona-title">🌳 ${meta.personaTitle}</h2>
            <span class="pill">${meta.usedLlm ? 'LLM 归纳' : '规则提炼'}</span>
            ${meta.rangeLabel && html`<span class="pill mono">${meta.rangeLabel}</span>`}
            <span class="pill">净活跃 ${formatMinutesShort(profile.totalMinutes)}</span>
            <span
              class="pill"
              title=${(meta.analyzedProjects || []).length > 0 ? `涵盖项目：${meta.analyzedProjects.join('、')}` : ''}
            >
              ${meta.totalItemsAnalyzed || 0} 条 · ${(meta.analyzedProjects || []).length} 项目
            </span>
            ${updatedStr && html`<span class="view-meta">更新于 ${updatedStr}</span>`}
          </div>

          <div style="display:flex; align-items:center; gap:8px; flex-shrink:0;">
            <select
              value=${String(rangeDays)}
              onChange=${(e) => setRangeDays(Number(e.target.value))}
            >
              <option value="0">全部历史</option>
              <option value="90">近 90 天</option>
              <option value="30">近 30 天</option>
            </select>
            <button
              type="button"
              class="btn primary"
              disabled=${busy}
              onClick=${() => onRefresh(rangeDays > 0 ? rangeDays : undefined)}
            >
              <${IconRefresh} />
              ${busy ? '更新中...' : '更新画像'}
            </button>
          </div>
        </div>

        ${(meta.coreStrengths || []).length > 0 &&
        html`
          <div class="persona-strip-strengths">
            ${meta.coreStrengths.slice(0, 4).map(
              (item, idx) => html`<span key=${idx} class="persona-strength-chip">${item}</span>`,
            )}
          </div>
        `}
      </section>

      <section class="tech-profile-grid">
        <${SkillTreeCanvas}
          branches=${profile.branches}
          totalSkills=${profile.totalSkills}
          totalMinutes=${profile.totalMinutes}
          selectedSlug=${selectedSlug}
          activeDomain=${activeDomain}
          newSkillSlugs=${latestMonthNewSlugs}
          onSelectSkill=${handleSelectSkill}
          onSelectDomain=${(domainKey) => setActiveDomain(domainKey)}
        />

        <aside class="skill-inspector-card">
          <div class="seg-control full cols-3" role="tablist">
            <button
              type="button"
              class="seg-btn ${inspectorTab === 'detail' ? 'active' : ''}"
              onClick=${() => setInspectorTab('detail')}
            >
              技能详情
            </button>
            <button
              type="button"
              class="seg-btn ${inspectorTab === 'insights' ? 'active' : ''}"
              onClick=${() => setInspectorTab('insights')}
            >
              画像洞察
            </button>
            <button
              type="button"
              class="seg-btn ${inspectorTab === 'evolution' ? 'active' : ''}"
              onClick=${() => setInspectorTab('evolution')}
            >
              月度演进
            </button>
          </div>

          <div class="skill-inspector-body">
            ${inspectorTab === 'detail' &&
            (selectedNode
              ? html`
                  <div class="skill-detail-head">
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                      <span
                        class="gantt-lane-dot"
                        style="background:${selectedBranch?.color || 'var(--accent)'};"
                      ></span>
                      <h3 class="skill-detail-title">${selectedNode.name}</h3>
                      <span class="pill">Lv.${selectedNode.level}</span>
                    </div>
                    <div class="view-meta" style="margin-top:4px;">
                      ${selectedBranch?.label || selectedNode.domain} · XP ${selectedNode.xp} ·
                      去重投入 ${formatMinutesShort(selectedNode.totalMinutes)}（${selectedNode.evidenceCount} 次）
                    </div>
                    <div class="view-meta" style="margin-top:2px;">
                      跨度：<span class="mono">${selectedNode.firstSeenDate} ~ ${selectedNode.lastSeenDate}</span>
                    </div>
                  </div>

                  <div class="skill-detail-note">${selectedNode.summary}</div>

                  <div class="skill-evidence-section">
                    <div class="periodic-section-head">
                      <span class="period-section-label">代表性工作证据（点击溯源）</span>
                      ${loadingEvidence && html`<span class="view-meta">加载中...</span>`}
                    </div>

                    <div class="evidence-list">
                      ${(evidenceDetail?.items || []).length === 0
                        ? html`<div class="empty-inline">暂无关联的工作时间线记录</div>`
                        : (evidenceDetail?.items || []).map((item) => {
                            const cat = getCategoryStyle(item.category);
                            return html`
                              <button
                                key=${item.id}
                                type="button"
                                class="evidence-row"
                                onClick=${() => onInspectItem?.(item)}
                              >
                                <div class="evidence-row-top">
                                  <span class="mono view-meta">
                                    ${item.date} ${item.startTime}-${item.endTime}
                                  </span>
                                  <span
                                    class="pill"
                                    style="color:${cat.tagColor}; border-color:${cat.border}; background:${cat.bg};"
                                  >
                                    ${item.category}
                                  </span>
                                </div>
                                <div class="evidence-row-title">${item.title}</div>
                                <div class="evidence-row-project">
                                  <span
                                    class="gantt-lane-dot"
                                    style="background:${getProjectDotColor(item.project)};"
                                  ></span>
                                  <span>${item.project}</span>
                                </div>
                              </button>
                            `;
                          })}
                    </div>
                  </div>

                  ${(evidenceDetail?.relatedHighlights || []).length > 0 &&
                  html`
                    <div class="skill-evidence-section">
                      <span class="period-section-label">关联周/月工作亮点</span>
                      <div class="evidence-chips">
                        ${evidenceDetail.relatedHighlights.map(
                          (rh, idx) => html`
                            <span key=${idx} class="pill" title=${rh.highlight.techValue}>
                              ${rh.periodKey} · ${rh.highlight.title}
                            </span>
                          `,
                        )}
                      </div>
                    </div>
                  `}
                `
              : html`<div class="empty-inline">请从左侧技能树选择一个技能节点</div>`)}

            ${inspectorTab === 'insights' &&
            html`
              <div class="persona-meta-box">
                <div class="persona-meta-label">
                  <${IconSparkles} />
                  <span>近期深耕方向</span>
                </div>
                <p class="persona-focus">${meta.recentFocus}</p>
              </div>

              <div class="persona-meta-box">
                <div class="persona-meta-label"><span>核心优势汇总</span></div>
                <div class="persona-strengths">
                  ${(meta.coreStrengths || []).map(
                    (item, idx) => html`<span key=${idx} class="persona-strength-chip">${item}</span>`,
                  )}
                </div>
              </div>

              <div class="persona-meta-box">
                <div class="persona-meta-label"><span>演进建议</span></div>
                <ul class="persona-suggestions">
                  ${(meta.growthSuggestions || []).map(
                    (s, idx) => html`<li key=${idx}>${s}</li>`,
                  )}
                </ul>
              </div>

              ${(meta.analyzedProjects || []).length > 0 &&
              html`
                <div class="persona-meta-box">
                  <div class="persona-meta-label">
                    <span>分析涵盖项目 (${meta.analyzedProjects.length})</span>
                  </div>
                  <div class="persona-strengths">
                    ${meta.analyzedProjects.map(
                      (proj) => html`
                        <span key=${proj} class="pill">
                          <span
                            class="gantt-lane-dot"
                            style="background:${getProjectDotColor(proj)};"
                          ></span>
                          ${proj}
                        </span>
                      `,
                    )}
                  </div>
                </div>
              `}
            `}

            ${inspectorTab === 'evolution' &&
            (evolution.length === 0
              ? html`<div class="empty-inline">暂无月度演进统计数据</div>`
              : html`
                  <div class="period-alloc-legend">
                    ${(profile.branches || []).map(
                      (b) => html`
                        <span key=${b.key} class="period-alloc-chip">
                          <span class="gantt-lane-dot" style="background:${b.color};"></span>
                          <span>${b.shortLabel}</span>
                        </span>
                      `,
                    )}
                  </div>

                  <div class="evolution-list">
                    ${evolution.map((pt) => {
                      const domainSum = Object.values(pt.domainMinutes || {}).reduce(
                        (a, b) => a + b,
                        0,
                      );
                      return html`
                        <div key=${pt.periodKey} class="evolution-row-compact">
                          <div class="evolution-row-head">
                            <span class="evolution-month mono">${pt.periodKey}</span>
                            <span class="mono view-meta">
                              净活跃 ${formatMinutesShort(pt.totalMinutes)}
                            </span>
                          </div>
                          <div class="evolution-bar">
                            ${(profile.branches || []).map((b) => {
                              const mins = pt.domainMinutes?.[b.key] || 0;
                              if (mins <= 0 || domainSum <= 0) return null;
                              const pct = Math.max(
                                2,
                                Math.round((mins / domainSum) * 1000) / 10,
                              );
                              return html`
                                <div
                                  key=${b.key}
                                  class="period-alloc-seg"
                                  style="width:${pct}%; background:${b.color};"
                                  title="${b.label} 权重 ${Math.round((mins / domainSum) * 100)}%"
                                ></div>
                              `;
                            })}
                          </div>
                          ${pt.newSkills.length > 0 &&
                          html`
                            <div class="evolution-new-skills">
                              <span class="view-meta">新点亮：</span>
                              ${pt.newSkills.map(
                                (ns) => html`
                                  <button
                                    key=${ns.slug}
                                    type="button"
                                    class="evidence-chip"
                                    onClick=${() => handleSelectSkill(ns.slug)}
                                  >
                                    ✨ ${ns.name}
                                  </button>
                                `,
                              )}
                            </div>
                          `}
                        </div>
                      `;
                    })}
                  </div>
                `)}
          </div>
        </aside>
      </section>
    </div>
  `;
}
