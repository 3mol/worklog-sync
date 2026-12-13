import { html } from 'htm/preact';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { ReviewTimer } from './ReviewTimer.js';
import { renderMarkdownToHtml } from '../utils/format.js';
import {
  IconAnalyze,
  IconCheck,
  IconCopy,
  IconExternalLink,
  IconPlus,
  IconRefresh,
  IconSearch,
} from '../utils/icons.js';

const STATUS_BADGE = {
  pending: { text: '待开始', cls: 'muted' },
  in_progress: { text: '进行中', cls: 'info' },
  min_done: { text: '保底不断签', cls: 'warn' },
  completed: { text: '已完成', cls: 'ok' },
};

function countNonEmptyLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean).length;
}

export function WeeklyReviewView({ onToast, onCopy }) {
  const [ctx, setCtx] = useState(null);
  const [loading, setLoading] = useState(true);
  const [review, setReview] = useState(null);
  const [activeWeekday, setActiveWeekday] = useState(1);

  // Topic setup state
  const [customTopic, setCustomTopic] = useState('');
  const [suggestedTopics, setSuggestedTopics] = useState([]);
  const [suggestBusy, setSuggestBusy] = useState(false);
  const [creating, setCreating] = useState(false);

  // Active step editor state
  const [content, setContent] = useState('');
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [savingStep, setSavingStep] = useState(false);
  const [assistBusy, setAssistBusy] = useState(false);
  const [aiDraft, setAiDraft] = useState('');
  const [outputType, setOutputType] = useState('note_300');
  const [nextSeed, setNextSeed] = useState('');
  const [archiving, setArchiving] = useState(false);

  // Knowledge base archive list
  const [archives, setArchives] = useState([]);
  const [archiveQuery, setArchiveQuery] = useState('');
  const [selectedArchive, setSelectedArchive] = useState(null);
  const [weekendBypass, setWeekendBypass] = useState(false);

  const saveTimerRef = useRef(null);

  const loadCurrent = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/reviews/current');
      if (!res.ok) return;
      const data = await res.json();
      setCtx(data);
      setReview(data.review || null);
      const defaultDay = data.todayWeekday >= 1 && data.todayWeekday <= 5 ? data.todayWeekday : 5;
      setActiveWeekday(defaultDay);
      if (data.review) {
        setOutputType(data.review.finalOutputType || 'note_300');
        setNextSeed(data.review.nextWeekTopicSeed || '');
      } else if (data.inheritedSeed) {
        setCustomTopic(data.inheritedSeed);
      }
    } catch {
      onToast?.('加载每周复盘状态失败', true);
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  const loadArchives = useCallback(async (q = '') => {
    try {
      const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
      const res = await fetch(`/api/reviews${qs}`);
      if (!res.ok) return;
      const data = await res.json();
      setArchives(data.reviews || []);
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    loadCurrent();
    loadArchives('');
  }, [loadCurrent, loadArchives]);

  // Sync editor fields when switching activeWeekday or review changes
  useEffect(() => {
    if (!review) return;
    const step = (review.steps || []).find((s) => s.weekday === activeWeekday);
    setContent(step?.content || '');
    setAiDraft(step?.aiDraft || '');
    setDurationSeconds(step?.durationSeconds || 0);
    setOutputType(review.finalOutputType || 'note_300');
    setNextSeed(review.nextWeekTopicSeed || '');
  }, [review?.weekKey, activeWeekday]);

  async function fetchTopicSuggestions() {
    setSuggestBusy(true);
    try {
      const res = await fetch('/api/reviews/suggest-topics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ weekKey: ctx?.weekKey }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onToast?.(data.error || '推荐选题失败', true);
        return;
      }
      setSuggestedTopics(data.topics || []);
      onToast?.(data.usedLlm ? '已结合本周日志生成 3 个极小切口选题' : '已按本周项目活跃度生成推荐选题');
    } catch {
      onToast?.('推荐选题失败', true);
    } finally {
      setSuggestBusy(false);
    }
  }

  async function startWeeklyReview(payload) {
    const title = String(payload.topicTitle || '').trim();
    if (!title) {
      onToast?.('请先输入或选择一个本周切口主题', true);
      return;
    }
    setCreating(true);
    try {
      const res = await fetch('/api/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          weekKey: ctx?.weekKey,
          topicTitle: title,
          topicSource: payload.topicSource || 'custom',
          relatedProjects: payload.relatedProjects || [],
          relatedItemIds: payload.relatedItemIds || [],
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onToast?.(data.error || '创建本周复盘失败', true);
        return;
      }
      setReview(data.review);
      setActiveWeekday(ctx?.todayWeekday >= 1 && ctx?.todayWeekday <= 5 ? ctx.todayWeekday : 1);
      onToast?.('本周轻量化复盘已开启，今天先写 3 行即可！');
      loadArchives(archiveQuery);
    } catch {
      onToast?.('创建本周复盘失败', true);
    } finally {
      setCreating(false);
    }
  }

  async function saveStep(patch, silent = false) {
    if (!review) return;
    setSavingStep(true);
    try {
      const res = await fetch(`/api/reviews/${encodeURIComponent(review.weekKey)}/steps/${activeWeekday}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (!silent) onToast?.(data.error || '保存失败', true);
        return;
      }
      setReview(data.review);
      if (!silent) {
        onToast?.(
          patch.status === 'completed'
            ? '今日复盘步骤已完成'
            : data.baseline?.meetsMinBaseline
              ? '已保存（已达成 5 分钟/3 行启动底线）'
              : '草稿已保存',
        );
      }
      loadArchives(archiveQuery);
    } catch {
      if (!silent) onToast?.('保存失败', true);
    } finally {
      setSavingStep(false);
    }
  }

  function handleContentInput(nextVal) {
    setContent(nextVal);
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveStep({ content: nextVal }, true);
    }, 1000);
  }

  const handleTimerSync = useCallback(
    (secs) => {
      setDurationSeconds(secs);
      if (!review) return;
      fetch(`/api/reviews/${encodeURIComponent(review.weekKey)}/steps/${activeWeekday}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ durationSeconds: secs }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.review) setReview(d.review);
        })
        .catch(() => {});
    },
    [review?.weekKey, activeWeekday],
  );

  async function requestAiDraft() {
    if (!review) return;
    setAssistBusy(true);
    try {
      const res = await fetch(
        `/api/reviews/${encodeURIComponent(review.weekKey)}/steps/${activeWeekday}/assist`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ finalOutputType: outputType }),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onToast?.(data.error || '生成 AI 草稿失败', true);
        return;
      }
      setAiDraft(data.draft || '');
      if (data.review) setReview(data.review);
      onToast?.(data.usedLlm ? 'AI 初稿已就绪，可直接采纳微调' : '已生成结构化本地模板初稿');
    } catch {
      onToast?.('生成 AI 草稿失败', true);
    } finally {
      setAssistBusy(false);
    }
  }

  async function switchOutputType(nextType) {
    setOutputType(nextType);
    if (!review) return;
    try {
      const res = await fetch(`/api/reviews/${encodeURIComponent(review.weekKey)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ finalOutputType: nextType }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.review) setReview(data.review);
    } catch {
      // Ignore
    }
  }

  async function handleArchiveWeek() {
    if (!review) return;
    setArchiving(true);
    try {
      const thuContent = (review.steps || []).find((s) => s.weekday === 4)?.content || '';
      const res = await fetch(`/api/reviews/${encodeURIComponent(review.weekKey)}/archive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          finalOutputMarkdown: review.finalOutputMarkdown || thuContent,
          nextWeekTopicSeed: nextSeed,
          fridayNote: content,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onToast?.(data.error || '归档失败', true);
        return;
      }
      setReview(data.review);
      onToast?.('本周复盘已归档至个人知识库，周末彻底放空吧！');
      loadArchives(archiveQuery);
    } catch {
      onToast?.('归档失败', true);
    } finally {
      setArchiving(false);
    }
  }

  if (loading && !ctx) {
    return html`<div class="empty-state"><p>正在加载每周轻量化复盘工作台...</p></div>`;
  }

  const stepDefs = ctx?.stepDefs || [];
  const presetTopics = ctx?.presetTopics || [];
  const currentStepDef = stepDefs.find((d) => d.weekday === activeWeekday) || stepDefs[0];
  const currentStep = review?.steps?.find((s) => s.weekday === activeWeekday);
  const nonEmptyLines = countNonEmptyLines(content);
  const charCount = content.trim().length;
  const meetsBaseline = nonEmptyLines >= 3 || durationSeconds >= 300;
  const isWeekendRest = Boolean(ctx?.isWeekend && !weekendBypass);

  return html`
    <div class="review-page">
      <div class="review-main">
        ${isWeekendRest
          ? html`
              <section class="weekend-card">
                <div class="weekend-badge">周末完全放空 · 满血复活</div>
                <h2>今天不安排任何学习与复盘任务</h2>
                <p>
                  低能量期坚持的关键是防止厌学与过度消耗。周末请彻底恢复精力，下周一再花 20 分钟开启新的极小切口。
                </p>
                <div class="weekend-actions">
                  <button class="btn" onClick=${() => setWeekendBypass(true)}>
                    仍要查看 / 补记本周（${ctx.weekKey}）
                  </button>
                </div>
              </section>
            `
          : !review
            ? html`
                <section class="review-setup-card">
                  <div class="review-setup-head">
                    <div>
                      <div class="review-week-pill">${ctx?.weekKey} · ${ctx?.weekStart} ~ ${ctx?.weekEnd}</div>
                      <h2>选定本周 1 个极小切口</h2>
                      <p class="review-sub">
                        每天严格 20 分钟，到点就停；实在累就写 3 行或坚持 5 分钟，不断签就是胜利。
                      </p>
                    </div>
                    <button
                      class="btn primary"
                      disabled=${suggestBusy}
                      onClick=${fetchTopicSuggestions}
                    >
                      <${IconAnalyze} />
                      ${suggestBusy ? '分析本周日志中...' : 'AI 从本周日志推荐选题'}
                    </button>
                  </div>

                  ${ctx?.inheritedSeed &&
                  html`
                    <div class="review-seed-banner">
                      <span>上周五预埋选题：<strong>${ctx.inheritedSeed}</strong></span>
                      <button
                        class="btn btn-xs primary"
                        disabled=${creating}
                        onClick=${() =>
                          startWeeklyReview({
                            topicTitle: ctx.inheritedSeed,
                            topicSource: 'custom',
                          })}
                      >
                        直接采用
                      </button>
                    </div>
                  `}

                  ${suggestedTopics.length > 0 &&
                  html`
                    <div class="topic-group">
                      <div class="topic-group-title">基于近 7 天工作日志推荐</div>
                      <div class="topic-grid">
                        ${suggestedTopics.map(
                          (t, idx) => html`
                            <button
                              key=${idx}
                              class="topic-card"
                              disabled=${creating}
                              onClick=${() =>
                                startWeeklyReview({
                                  topicTitle: t.title,
                                  topicSource: t.source,
                                  relatedProjects: t.relatedProjects,
                                  relatedItemIds: t.relatedItemIds,
                                })}
                            >
                              <span class="topic-angle">${t.angle}</span>
                              <div class="topic-title">${t.title}</div>
                              <div class="topic-reason">${t.reason}</div>
                            </button>
                          `,
                        )}
                      </div>
                    </div>
                  `}

                  <div class="topic-group">
                    <div class="topic-group-title">不想动脑？直接挑一个示范选题</div>
                    <div class="topic-grid">
                      ${presetTopics.map(
                        (p) => html`
                          <button
                            key=${p.id}
                            class="topic-card"
                            disabled=${creating}
                            onClick=${() =>
                              startWeeklyReview({
                                topicTitle: p.title,
                                topicSource: p.source,
                              })}
                          >
                            <span class="topic-angle">${p.category}</span>
                            <div class="topic-title">${p.title}</div>
                            <div class="topic-reason">${p.promptHint}</div>
                          </button>
                        `,
                      )}
                    </div>
                  </div>

                  <div class="topic-custom-row">
                    <input
                      type="text"
                      placeholder="或输入你自己想梳理的一个具体小问题（例如：某接口重试兜底机制）..."
                      value=${customTopic}
                      onInput=${(e) => setCustomTopic(e.target.value)}
                      onKeyDown=${(e) => {
                        if (e.key === 'Enter') {
                          startWeeklyReview({ topicTitle: customTopic, topicSource: 'custom' });
                        }
                      }}
                    />
                    <button
                      class="btn primary"
                      disabled=${creating || !customTopic.trim()}
                      onClick=${() =>
                        startWeeklyReview({ topicTitle: customTopic, topicSource: 'custom' })}
                    >
                      <${IconPlus} />
                      开启本周复盘
                    </button>
                  </div>
                </section>
              `
            : html`
                <section class="review-workspace">
                  <div class="review-header-card">
                    <div class="review-header-left">
                      <div class="review-week-pill">
                        ${review.weekKey} · ${review.weekStart} ~ ${review.weekEnd}
                        ${review.status === 'archived' && html`<span class="status-tag ok">已归档资产</span>`}
                      </div>
                      <h2 class="review-topic-title">${review.topicTitle}</h2>
                    </div>
                    <div class="review-header-actions">
                      <a
                        class="btn btn-xs"
                        href="/api/reviews/${encodeURIComponent(review.weekKey)}/export.md"
                        download="weekly-review-${review.weekKey}.md"
                      >
                        <${IconExternalLink} />
                        导出 .md
                      </a>
                    </div>
                  </div>

                  <div class="review-stepper" role="tablist">
                    ${stepDefs.map((def) => {
                      const st = (review.steps || []).find((s) => s.weekday === def.weekday);
                      const badge = STATUS_BADGE[st?.status || 'pending'];
                      const isActive = def.weekday === activeWeekday;
                      const isToday = def.weekday === ctx?.todayWeekday;
                      return html`
                        <button
                          key=${def.weekday}
                          class="step-pill ${isActive ? 'active' : ''} ${st?.status || 'pending'}"
                          onClick=${() => setActiveWeekday(def.weekday)}
                        >
                          <div class="step-pill-top">
                            <span class="step-day">${def.dayLabel}${isToday ? ' · 今日' : ''}</span>
                            <span class="step-badge ${badge.cls}">${badge.text}</span>
                          </div>
                          <div class="step-pill-title">${def.title}</div>
                        </button>
                      `;
                    })}
                  </div>

                  ${currentStepDef &&
                  html`
                    <div class="review-editor-card">
                      <div class="review-editor-head">
                        <div>
                          <h3>${currentStepDef.dayLabel} · ${currentStepDef.title}</h3>
                          <p class="review-step-hint">${currentStepDef.actionHint}</p>
                        </div>
                        <span class="review-deliverable-pill">
                          产出物：${currentStepDef.deliverableLabel}
                        </span>
                      </div>

                      <${ReviewTimer}
                        initialSeconds=${currentStep?.durationSeconds || 0}
                        stepKey="${review.weekKey}-${activeWeekday}"
                        onSyncSeconds=${handleTimerSync}
                      />

                      ${activeWeekday === 4 &&
                      html`
                        <div class="review-output-mode">
                          <span class="view-meta">成品形式：</span>
                          <div class="seg-control">
                            <button
                              class="seg-btn ${outputType === 'note_300' ? 'active' : ''}"
                              onClick=${() => switchOutputType('note_300')}
                            >
                              ≤300 字结构化笔记
                            </button>
                            <button
                              class="seg-btn ${outputType === 'pitch_1min' ? 'active' : ''}"
                              onClick=${() => switchOutputType('pitch_1min')}
                            >
                              1 分钟口述稿
                            </button>
                          </div>
                          <span class="char-counter ${charCount > 300 ? 'warn' : ''}">
                            当前 ${charCount} / 300 字
                          </span>
                        </div>
                      `}

                      <textarea
                        class="review-textarea"
                        rows=${activeWeekday === 4 ? 8 : 7}
                        placeholder=${currentStepDef.placeholder}
                        value=${content}
                        onInput=${(e) => handleContentInput(e.target.value)}
                      ></textarea>

                      <div class="review-editor-foot">
                        <div class="review-baseline-info">
                          <span class="baseline-dot ${meetsBaseline ? 'ok' : ''}"></span>
                          <span>
                            有效行数 ${nonEmptyLines} 行
                            ${meetsBaseline
                              ? '（已达启动底线，随时收尾也不算断签）'
                              : '（写满 3 行或专注 5 分钟即算保底完成）'}
                          </span>
                        </div>

                        <div class="review-editor-actions">
                          <button
                            class="btn"
                            disabled=${assistBusy}
                            onClick=${requestAiDraft}
                          >
                            <${IconAnalyze} />
                            ${assistBusy ? '生成中...' : 'AI 助推初稿'}
                          </button>
                          <button
                            class="btn"
                            disabled=${savingStep}
                            onClick=${() => saveStep({ content, durationSeconds })}
                          >
                            保存草稿
                          </button>
                          ${activeWeekday < 5
                            ? html`
                                <button
                                  class="btn primary"
                                  disabled=${savingStep}
                                  onClick=${() =>
                                    saveStep({ content, durationSeconds, status: 'completed' })}
                                >
                                  <${IconCheck} />
                                  完成当日步骤
                                </button>
                              `
                            : html`
                                <button
                                  class="btn success"
                                  disabled=${archiving}
                                  onClick=${handleArchiveWeek}
                                >
                                  <${IconCheck} />
                                  ${archiving ? '归档中...' : '归档入知识库'}
                                </button>
                              `}
                        </div>
                      </div>

                      ${activeWeekday === 5 &&
                      html`
                        <div class="review-friday-box">
                          <div class="form-field">
                            <label class="form-label">下周一选题预埋（花 5 分钟想好下周切口）</label>
                            <input
                              type="text"
                              placeholder="例如：下单接口幂等校验漏斗分析..."
                              value=${nextSeed}
                              onInput=${(e) => setNextSeed(e.target.value)}
                            />
                          </div>
                        </div>
                      `}

                      ${aiDraft &&
                      html`
                        <div class="ai-draft-box">
                          <div class="ai-draft-head">
                            <span>AI 助推初稿（可直接采纳后微调）</span>
                            <div style="display:flex; gap:6px;">
                              <button
                                class="btn btn-xs"
                                onClick=${() => {
                                  const next = content.trim()
                                    ? `${content.trim()}\n\n${aiDraft}`
                                    : aiDraft;
                                  handleContentInput(next);
                                }}
                              >
                                追加到编辑区
                              </button>
                              <button
                                class="btn btn-xs primary"
                                onClick=${() => handleContentInput(aiDraft)}
                              >
                                覆盖填入
                              </button>
                            </div>
                          </div>
                          <pre class="ai-draft-pre">${aiDraft}</pre>
                        </div>
                      `}
                    </div>
                  `}
                </section>
              `}
      </div>

      <aside class="review-sidebar">
        <div class="review-sidebar-head">
          <h3>个人知识库资产</h3>
          <button
            class="btn icon-btn-sm"
            title="刷新归档列表"
            onClick=${() => loadArchives(archiveQuery)}
          >
            <${IconRefresh} />
          </button>
        </div>

        <div class="search-box" style="width:100%;">
          <span class="search-box-icon"><${IconSearch} /></span>
          <input
            type="text"
            placeholder="搜索历史复盘资产..."
            value=${archiveQuery}
            onInput=${(e) => {
              const v = e.target.value;
              setArchiveQuery(v);
              loadArchives(v);
            }}
          />
        </div>

        <div class="archive-list">
          ${archives.length === 0
            ? html`<div class="alloc-empty">完成第一周复盘后，这里会持续沉淀你的个人资产</div>`
            : archives.map(
                (item) => html`
                  <button
                    key=${item.weekKey}
                    class="archive-item ${selectedArchive?.weekKey === item.weekKey ? 'active' : ''}"
                    onClick=${() =>
                      setSelectedArchive(
                        selectedArchive?.weekKey === item.weekKey ? null : item,
                      )}
                  >
                    <div class="archive-item-top">
                      <span class="archive-week">${item.weekKey}</span>
                      <span class="status-tag ${item.status === 'archived' ? 'ok' : 'muted'}">
                        ${item.status === 'archived' ? '已归档' : '进行中'}
                      </span>
                    </div>
                    <div class="archive-title">${item.topicTitle}</div>
                  </button>
                `,
              )}
        </div>

        ${selectedArchive &&
        html`
          <div class="archive-preview">
            <div class="archive-preview-head">
              <strong>${selectedArchive.topicTitle}</strong>
              <div style="display:flex; gap:6px;">
                <button
                  class="btn btn-xs"
                  onClick=${() =>
                    onCopy?.(
                      selectedArchive.finalOutputMarkdown || selectedArchive.topicTitle,
                    )}
                >
                  <${IconCopy} />
                  复制成品
                </button>
                <a
                  class="btn btn-xs"
                  href="/api/reviews/${encodeURIComponent(selectedArchive.weekKey)}/export.md"
                  download="weekly-review-${selectedArchive.weekKey}.md"
                >
                  导出
                </a>
              </div>
            </div>
            <div
              class="markdown-body archive-preview-body"
              dangerouslySetInnerHTML=${{
                __html: renderMarkdownToHtml(
                  selectedArchive.finalOutputMarkdown || '（尚未整理最终成品）',
                ),
              }}
            ></div>
          </div>
        `}
      </aside>
    </div>
  `;
}
