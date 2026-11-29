// Toast 提示、确认弹窗、编辑防误关保护、草稿暂存与字体主题切换
// 普通 <script> 加载（兼容 file:// 打开），函数与变量为全局共享

// =========================================================================
// 1. 动画 Toast 提示
// =========================================================================
function showToast(msg, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const icons = { success: '✅', warning: '⚠️', error: '❌', info: '✨' };
  const styles = {
    success: 'bg-emerald-900/95 text-emerald-50 border-emerald-700/60',
    warning: 'bg-amber-900/95 text-amber-50 border-amber-700/60',
    error: 'bg-rose-900/95 text-rose-50 border-rose-700/60',
    info: 'bg-slate-900/95 text-white border-slate-700/60'
  };
  const el = document.createElement('div');
  el.className = `toast-item pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-xl text-sm font-medium border shadow-xl backdrop-blur ${styles[type] || styles.info}`;
  el.innerHTML = `<span class="text-base">${icons[type] || icons.info}</span><span>${escapeHtml(msg)}</span>`;
  container.appendChild(el);
  setTimeout(() => {
    el.classList.add('hiding');
    setTimeout(() => el.remove(), 260);
  }, 2500);
}

// =========================================================================
// 2. 自定义确认弹窗（替代浏览器原生 confirm，z-index 高于所有编辑弹窗）
// =========================================================================
function showConfirm({ title = '确认操作', message = '', okText = '确认', cancelText = '取消', danger = true }) {
  return new Promise((resolve) => {
    confirmResolver = resolve;
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMessage').textContent = message;
    const cancelBtn = document.getElementById('confirmCancelBtn');
    if (cancelBtn) cancelBtn.textContent = cancelText || '取消';
    const okBtn = document.getElementById('confirmOkBtn');
    okBtn.textContent = okText;
    okBtn.className = danger
      ? 'btn-tactile px-4 py-2 rounded-xl text-sm font-semibold bg-red-600 text-white hover:bg-red-700 shadow-sm'
      : 'btn-tactile px-4 py-2 rounded-xl text-sm font-semibold bg-blue-600 text-white hover:bg-blue-700 shadow-sm';
    document.getElementById('confirmIcon').textContent = danger ? '⚠️' : '🔄';
    document.getElementById('confirmModal').classList.add('open');
  });
}

function closeConfirmModal(result) {
  const modal = document.getElementById('confirmModal');
  if (modal) modal.classList.remove('open');
  if (confirmResolver) {
    const fn = confirmResolver;
    confirmResolver = null;
    fn(result);
  }
}

// =========================================================================
// 3. 编辑弹窗防误关保护 + 自动草稿暂存
//    原则：编辑卡片时除了点击 ✕ / 取消 / 保存，点弹窗外部任何地方都不退出
// =========================================================================
let lastBackdropGuardToastAt = 0;

function guardEditorBackdrop(backdropEl) {
  const panel = backdropEl ? backdropEl.querySelector('.modal-panel') : null;
  if (panel) {
    panel.classList.remove('modal-nudge');
    void panel.offsetWidth; // 强制重排以重放轻晃提示
    panel.classList.add('modal-nudge');
  }
  const now = Date.now();
  if (now - lastBackdropGuardToastAt > 3200) {
    lastBackdropGuardToastAt = now;
    showToast('编辑中已锁定空白处防误关，请点「保存」「取消」或右上角 ✕', 'info');
  }
}

function confirmDiscardEdits(modalLabel = '当前内容') {
  return showConfirm({
    title: '有未保存的编辑内容',
    message: `${modalLabel}包含尚未保存的修改，确定放弃并关闭吗？`,
    okText: '放弃并关闭',
    cancelText: '继续编辑',
    danger: true
  });
}

const LS_EDITOR_DRAFT_PREFIX = 'kaoyan_editor_draft_';

function saveEditorDraft(draftKey, payload) {
  try {
    localStorage.setItem(LS_EDITOR_DRAFT_PREFIX + draftKey, JSON.stringify({
      savedAt: Date.now(),
      payload
    }));
  } catch {}
}

function loadEditorDraft(draftKey) {
  try {
    const raw = localStorage.getItem(LS_EDITOR_DRAFT_PREFIX + draftKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.payload ? parsed : null;
  } catch {
    return null;
  }
}

function clearEditorDraft(draftKey) {
  try {
    localStorage.removeItem(LS_EDITOR_DRAFT_PREFIX + draftKey);
  } catch {}
}

// =========================================================================
// 4. 字体风格 / 字号缩放 / 字重粗细自由调节（默认 Claude 书卷楷体偏细 350）
// =========================================================================
const FONT_PRESETS = [
  { key: 'claude-kai',   short: '楷体', name: 'Claude 书卷楷体（霞鹜文楷）', bodyClass: 'font-claude-kai' },
  { key: 'claude-serif', short: '宋体', name: 'Claude 衬线宋体（思源宋体）', bodyClass: 'font-claude-serif' },
  { key: 'sans',         short: '黑体', name: '清爽无衬线（Inter / 雅黑）',  bodyClass: 'font-sans-clean' }
];

const FONT_WEIGHT_TIERS = [
  { weight: 300, label: '纤细', body: 300, medium: 300, semibold: 400, bold: 400, extrabold: 500, lightMode: true },
  { weight: 350, label: '偏细', body: 350, medium: 400, semibold: 450, bold: 500, extrabold: 600, lightMode: true },
  { weight: 400, label: '标准', body: 400, medium: 500, semibold: 600, bold: 700, extrabold: 800, lightMode: false },
  { weight: 500, label: '适中', body: 500, medium: 550, semibold: 650, bold: 700, extrabold: 800, lightMode: false },
  { weight: 600, label: '偏粗', body: 600, medium: 650, semibold: 700, bold: 800, extrabold: 800, lightMode: false }
];

let fontLayoutTimer = null;

function normalizeFontScale(v) {
  const n = Number(v);
  if (!isFinite(n)) return 1.0;
  return Math.min(1.25, Math.max(0.85, Math.round(n * 100) / 100));
}

function getFontWeightTier(w) {
  const target = Number(w);
  if (!isFinite(target)) return FONT_WEIGHT_TIERS[1];
  let best = FONT_WEIGHT_TIERS[1];
  let bestDiff = Infinity;
  for (let i = 0; i < FONT_WEIGHT_TIERS.length; i++) {
    const diff = Math.abs(FONT_WEIGHT_TIERS[i].weight - target);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = FONT_WEIGHT_TIERS[i];
    }
  }
  return best;
}

function scheduleFontLayoutRefresh() {
  clearTimeout(fontLayoutTimer);
  fontLayoutTimer = setTimeout(() => {
    if (typeof markTabsLayoutStale === 'function') markTabsLayoutStale();
    if (typeof markNoteOverflows === 'function') markNoteOverflows(document);
    if (typeof currentActiveTab !== 'undefined' && currentActiveTab === 'politics' && typeof schedulePoliticsStageLayout === 'function') {
      const sec = document.getElementById('records-container-politics');
      if (sec) schedulePoliticsStageLayout(sec);
    }
  }, 80);
}

function applyFontSettings(presetKey = fontPreset, scale = fontScale, weight = fontWeight) {
  const target = FONT_PRESETS.find(f => f.key === presetKey) || FONT_PRESETS[0];
  const cleanScale = normalizeFontScale(scale);
  const tier = getFontWeightTier(weight);

  fontPreset = target.key;
  fontScale = cleanScale;
  fontWeight = tier.weight;

  FONT_PRESETS.forEach(f => document.body.classList.remove(f.bodyClass));
  document.body.classList.add(target.bodyClass);
  document.body.classList.toggle('font-weight-light', Boolean(tier.lightMode));

  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--app-font-scale', String(cleanScale));
  rootStyle.setProperty('--fw-body', String(tier.body));
  rootStyle.setProperty('--fw-medium', String(tier.medium));
  rootStyle.setProperty('--fw-semibold', String(tier.semibold));
  rootStyle.setProperty('--fw-bold', String(tier.bold));
  rootStyle.setProperty('--fw-extrabold', String(tier.extrabold));

  const pct = Math.round(cleanScale * 100);
  const btn = document.getElementById('fontSwitchBtn');
  const txt = document.getElementById('fontSwitchText');
  if (txt) txt.textContent = pct === 100 ? target.short : `${target.short} · ${pct}%`;
  if (btn) btn.title = `当前：${target.name} · ${pct}% · ${tier.label}(${tier.weight})（点击调整）`;

  // 同步面板控件高亮与数值显示
  document.querySelectorAll('#fontPopover [data-font-preset]').forEach(el => {
    el.classList.toggle('active', el.dataset.fontPreset === target.key);
  });
  document.querySelectorAll('#fontPopover [data-font-weight]').forEach(el => {
    el.classList.toggle('active', Number(el.dataset.fontWeight) === tier.weight);
  });
  const scaleRange = document.getElementById('fontScaleRange');
  const scaleLabel = document.getElementById('fontScaleLabel');
  if (scaleRange) scaleRange.value = String(pct);
  if (scaleLabel) scaleLabel.textContent = `${pct}%`;

  const weightRange = document.getElementById('fontWeightRange');
  const weightLabel = document.getElementById('fontWeightLabel');
  const tierIdx = FONT_WEIGHT_TIERS.findIndex(t => t.weight === tier.weight);
  if (weightRange && tierIdx >= 0) weightRange.value = String(tierIdx);
  if (weightLabel) weightLabel.textContent = `${tier.label} (${tier.weight})`;
}

function applyFontPreset(presetKey) {
  applyFontSettings(presetKey, fontScale, fontWeight);
}

function toggleFontPopover(forceOpen = null) {
  const pop = document.getElementById('fontPopover');
  const btn = document.getElementById('fontSwitchBtn');
  if (!pop) return;
  const open = typeof forceOpen === 'boolean' ? forceOpen : pop.classList.contains('hidden');
  pop.classList.toggle('hidden', !open);
  if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function closeFontPopover() {
  toggleFontPopover(false);
}

function setFontPreset(key) {
  applyFontSettings(key, fontScale, fontWeight);
  if (typeof savePrefs === 'function') savePrefs();
  scheduleFontLayoutRefresh();
}

function setFontScale(scale) {
  applyFontSettings(fontPreset, scale, fontWeight);
  if (typeof savePrefs === 'function') savePrefs();
  scheduleFontLayoutRefresh();
}

function stepFontScale(delta) {
  setFontScale(normalizeFontScale(fontScale + delta));
}

function setFontWeight(w) {
  applyFontSettings(fontPreset, fontScale, w);
  if (typeof savePrefs === 'function') savePrefs();
  scheduleFontLayoutRefresh();
}

function setFontWeightByIndex(idx) {
  const i = Math.min(FONT_WEIGHT_TIERS.length - 1, Math.max(0, parseInt(idx, 10) || 0));
  setFontWeight(FONT_WEIGHT_TIERS[i].weight);
}

function resetFontSettings() {
  applyFontSettings('claude-kai', 1.0, 350);
  if (typeof savePrefs === 'function') savePrefs();
  scheduleFontLayoutRefresh();
  showToast('已恢复默认字体设置（书卷楷体 · 100% · 偏细 350）', 'info');
}

function cycleFontPreset() {
  const idx = FONT_PRESETS.findIndex(f => f.key === fontPreset);
  const next = FONT_PRESETS[(idx + 1) % FONT_PRESETS.length];
  setFontPreset(next.key);
  showToast(`已切换字体：${next.name}`, 'info');
}

document.addEventListener('click', (e) => {
  const wrap = document.getElementById('fontControlWrap');
  const pop = document.getElementById('fontPopover');
  if (!wrap || !pop || pop.classList.contains('hidden')) return;
  if (!wrap.contains(e.target)) closeFontPopover();
});
