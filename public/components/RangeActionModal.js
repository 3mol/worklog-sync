import { html } from 'htm/preact';
import { useEffect, useState } from 'preact/hooks';
import { IconClose } from '../utils/icons.js';

function toLocalDateStr(date) {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function getLocalDateOffset(offsetDays) {
  const now = new Date();
  return toLocalDateStr(
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays),
  );
}

function parseYmdMs(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  if (
    dt.getFullYear() !== y ||
    dt.getMonth() !== m - 1 ||
    dt.getDate() !== d
  ) {
    return null;
  }
  return dt.getTime();
}

export function RangeActionModal({
  open,
  defaultAction = 'both',
  busy,
  selectedDate,
  onClose,
  onConfirm,
}) {
  const todayStr = getLocalDateOffset(0);
  const [action, setAction] = useState(defaultAction);
  const [mode, setMode] = useState('incremental');
  const [preset, setPreset] = useState('1d');
  const [customStart, setCustomStart] = useState(selectedDate || todayStr);
  const [customEnd, setCustomEnd] = useState(selectedDate || todayStr);

  useEffect(() => {
    if (!open) return;
    const baseDate = selectedDate || todayStr;
    setAction(defaultAction || 'both');
    setMode('incremental');
    setPreset('1d');
    setCustomStart(baseDate);
    setCustomEnd(baseDate);
  }, [open, defaultAction]);

  if (!open) return null;

  const isForce = mode === 'force';

  let startDate = todayStr;
  let endDate = todayStr;
  if (preset === '7d') {
    startDate = getLocalDateOffset(-6);
  } else if (preset === '30d') {
    startDate = getLocalDateOffset(-29);
  } else if (preset === 'custom') {
    startDate = customStart;
    endDate = customEnd;
  }

  const startMs = parseYmdMs(startDate);
  const endMs = parseYmdMs(endDate);
  let rangeError = '';
  let inclusiveDays = 0;

  if (startMs === null || endMs === null) {
    rangeError = '请选择有效的开始和结束日期';
  } else if (startMs > endMs) {
    rangeError = '开始日期不能晚于结束日期';
  } else {
    inclusiveDays = Math.round((endMs - startMs) / 86400000) + 1;
  }

  const isValid = !rangeError && inclusiveDays > 0;

  let actionDesc = '自动采集本地会话与 Git 提交，有新增时间块时自动衔接 LLM 分析，一步到位。';
  if (action === 'scan') {
    actionDesc = '仅扫描本地会话与 Git 提交入库，不调用 LLM（0 Token）。';
  } else if (action === 'analyze') {
    actionDesc = '跳过本地扫描，直接对数据库中已有的工作时间块执行 LLM 分析。';
  }

  let modeDesc;
  if (action === 'scan') {
    modeDesc = isForce
      ? '清空所选区间内已采集的原始记录并重新扫描写入，已生成的时间轴节点不受影响。'
      : '仅补充采集所选区间内尚未入库的原始会话与 Git 提交，跳过已存在记录。';
  } else if (action === 'analyze') {
    modeDesc = isForce
      ? '保留历史版本不提前删除，多天自动并发分析，完成后生成新版本并切换展示最新结果（已上报飞书的节点会保留）。'
      : '仅对所选区间内尚未生成甘特图节点的时间块执行分析，不改动已有节点。';
  } else {
    modeDesc = isForce
      ? '重新采集原始记录并并发生成新版本时间线（已上报节点会保留），完整刷新区间数据。'
      : '增量采集新记录；仅当存在未分析时间块时才调用 LLM，无新增时不消耗 Token。';
  }

  const submitLabel =
    action === 'scan'
      ? isForce
        ? '开始重新扫描'
        : '开始增量扫描'
      : action === 'analyze'
        ? isForce
          ? '开始重新分析'
          : '开始增量分析'
        : isForce
          ? '开始强制重跑'
          : '开始扫描并分析';

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!isValid || busy) return;
    onConfirm({ action, startDate, endDate, force: isForce });
  };

  return html`
    <div
      class="modal-backdrop"
      onClick=${(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div class="modal-card" style="max-width:480px;">
        <div class="modal-head">
          <div class="modal-head-title">
            <h2>同步与分析工作日志</h2>
          </div>
          <button
            type="button"
            class="btn ghost sm"
            aria-label="关闭"
            title="Esc"
            onClick=${onClose}
          >
            <${IconClose} />
          </button>
        </div>

        <form class="modal-body editor-form" onSubmit=${handleSubmit}>
          <div class="form-field">
            <label class="form-label">执行动作</label>
            <div class="seg-control full cols-3" role="group">
              <button
                type="button"
                class="seg-btn ${action === 'both' ? 'active' : ''}"
                onClick=${() => setAction('both')}
              >
                扫描并分析
              </button>
              <button
                type="button"
                class="seg-btn ${action === 'scan' ? 'active' : ''}"
                onClick=${() => setAction('scan')}
              >
                仅扫描
              </button>
              <button
                type="button"
                class="seg-btn ${action === 'analyze' ? 'active' : ''}"
                onClick=${() => setAction('analyze')}
              >
                仅分析
              </button>
            </div>
            <span class="form-hint">${actionDesc}</span>
          </div>

          <div class="form-field">
            <label class="form-label">执行模式</label>
            <div class="seg-control full cols-2" role="group">
              <button
                type="button"
                class="seg-btn ${mode === 'incremental' ? 'active' : ''}"
                onClick=${() => setMode('incremental')}
              >
                增量（跳过已有）
              </button>
              <button
                type="button"
                class="seg-btn ${mode === 'force' ? 'active' : ''}"
                onClick=${() => setMode('force')}
              >
                强制重跑
              </button>
            </div>
            <span class="form-hint">${modeDesc}</span>
          </div>

          <div class="form-field">
            <div class="form-label">
              <span>时间区间</span>
              ${selectedDate &&
              selectedDate !== todayStr &&
              html`
                <button
                  type="button"
                  class="inline-link-btn"
                  onClick=${() => {
                    setPreset('custom');
                    setCustomStart(selectedDate);
                    setCustomEnd(selectedDate);
                  }}
                >
                  填入当前页日期 (${selectedDate})
                </button>
              `}
            </div>
            <div class="seg-control full cols-4" role="group">
              <button
                type="button"
                class="seg-btn ${preset === '1d' ? 'active' : ''}"
                onClick=${() => setPreset('1d')}
              >
                1天
              </button>
              <button
                type="button"
                class="seg-btn ${preset === '7d' ? 'active' : ''}"
                onClick=${() => setPreset('7d')}
              >
                7天
              </button>
              <button
                type="button"
                class="seg-btn ${preset === '30d' ? 'active' : ''}"
                onClick=${() => setPreset('30d')}
              >
                30天
              </button>
              <button
                type="button"
                class="seg-btn ${preset === 'custom' ? 'active' : ''}"
                onClick=${() => setPreset('custom')}
              >
                自定义
              </button>
            </div>
          </div>

          ${preset === 'custom' &&
          html`
            <div class="form-grid">
              <div class="form-field">
                <label class="form-label">开始日期</label>
                <input
                  type="date"
                  max=${todayStr}
                  value=${customStart}
                  onInput=${(e) => setCustomStart(e.target.value)}
                />
              </div>
              <div class="form-field">
                <label class="form-label">结束日期</label>
                <input
                  type="date"
                  max=${todayStr}
                  value=${customEnd}
                  onInput=${(e) => setCustomEnd(e.target.value)}
                />
              </div>
            </div>
          `}

          <div class="range-preview ${rangeError ? 'err' : ''}">
            ${rangeError
              ? rangeError
              : `生效区间：${startDate} 至 ${endDate}（共 ${inclusiveDays} 天）`}
          </div>

          <div class="editor-actions" style="justify-content:flex-end;">
            <button type="button" class="btn" onClick=${onClose}>取消</button>
            <button type="submit" class="btn primary" disabled=${!isValid || busy}>
              ${busy ? '执行中...' : submitLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  `;
}
