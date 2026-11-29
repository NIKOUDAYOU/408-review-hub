// 完整 Markdown 编辑器、本地图片资产管线与卡片放大查看
// 由 408_v4.html 拆分而来：普通 <script> 加载（兼容 file:// 打开），函数与变量为全局共享

// =========================================================================
// 1. 共用本地图片压缩、资产读写与全屏灯箱
// =========================================================================
const assetUrlPendingMap = {};
const mdSessionAssetMap = { 'rec-note': new Set(), 'pol-analysis': new Set() };

function compressImageToBlob(fileOrBlob, maxWidth = 1600, quality = 0.86) {
  return new Promise((resolve, reject) => {
    if (fileOrBlob && fileOrBlob.type === 'image/gif' && fileOrBlob.size <= 3 * 1024 * 1024) {
      resolve(fileOrBlob);
      return;
    }
    const url = URL.createObjectURL(fileOrBlob);
    const img = new Image();
    img.onload = () => {
      try {
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (w > maxWidth) {
          h = Math.round(h * (maxWidth / w));
          w = maxWidth;
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        canvas.toBlob((blob) => {
          if (blob) {
            resolve(blob);
          } else {
            const fbCanvas = document.createElement('canvas');
            fbCanvas.width = w;
            fbCanvas.height = h;
            const fbCtx = fbCanvas.getContext('2d');
            fbCtx.fillStyle = '#ffffff';
            fbCtx.fillRect(0, 0, w, h);
            fbCtx.drawImage(img, 0, 0, w, h);
            fbCanvas.toBlob(fb => fb ? resolve(fb) : reject(new Error('图片压缩失败')), 'image/jpeg', quality);
          }
        }, 'image/webp', quality);
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

function loadAssetObjectUrl(assetId) {
  if (!assetId) return Promise.resolve('');
  const cache = window.mdAssetUrlCache || (window.mdAssetUrlCache = {});
  if (cache[assetId]) return Promise.resolve(cache[assetId]);
  if (assetUrlPendingMap[assetId]) return assetUrlPendingMap[assetId];

  const p = (async () => {
    try {
      let asset = typeof idbGetAsset === 'function' ? await idbGetAsset(assetId) : null;
      if (!asset && typeof dirHandle !== 'undefined' && dirHandle && typeof readAssetFromBoundDir === 'function') {
        asset = await readAssetFromBoundDir(assetId);
        if (asset && asset.blob && typeof idbPutAsset === 'function') await idbPutAsset(asset);
      }
      if (!asset || !asset.blob) return '';
      const url = URL.createObjectURL(asset.blob);
      cache[assetId] = url;
      return url;
    } finally {
      delete assetUrlPendingMap[assetId];
    }
  })();

  assetUrlPendingMap[assetId] = p;
  return p;
}

async function saveImageBlobAsAsset(fileOrBlob, prefix = 'md-img', sessionKey = null) {
  const compressed = await compressImageToBlob(fileOrBlob);
  const mime = compressed.type || 'image/webp';
  const ext = mime.includes('gif') ? 'gif' : (mime.includes('webp') ? 'webp' : (mime.includes('png') ? 'png' : 'jpg'));
  const id = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${ext}`;
  const asset = {
    id,
    blob: compressed,
    mime,
    size: compressed.size,
    createdAt: Date.now()
  };
  if (typeof idbPutAsset === 'function') await idbPutAsset(asset);
  if (typeof dirHandle !== 'undefined' && dirHandle && typeof writeAssetToBoundDir === 'function') {
    await writeAssetToBoundDir(id, compressed);
  }
  const cache = window.mdAssetUrlCache || (window.mdAssetUrlCache = {});
  const url = URL.createObjectURL(compressed);
  cache[id] = url;
  if (sessionKey && mdSessionAssetMap[sessionKey]) {
    mdSessionAssetMap[sessionKey].add(id);
  }
  return { id, url, mime, size: compressed.size };
}

async function cleanupUnusedSessionAssets(sessionKey) {
  const set = mdSessionAssetMap[sessionKey];
  if (!set || !set.size) return;
  const ids = [...set];
  set.clear();
  const usedIds = typeof collectAllReferencedAssetIds === 'function'
    ? collectAllReferencedAssetIds()
    : new Set();
  const cache = window.mdAssetUrlCache || {};
  for (const id of ids) {
    if (usedIds.has(id)) continue;
    if (typeof idbDeleteAsset === 'function') await idbDeleteAsset(id);
    if (typeof dirHandle !== 'undefined' && dirHandle && typeof deleteAssetFromBoundDir === 'function') {
      await deleteAssetFromBoundDir(id);
    }
    if (cache[id]) {
      try { URL.revokeObjectURL(cache[id]); } catch {}
      delete cache[id];
    }
  }
}

async function openImageLightbox(srcOrAssetId, caption = '') {
  if (!srcOrAssetId) return;
  let url = srcOrAssetId;
  if (!/^(?:https?:|data:|blob:)/i.test(srcOrAssetId)) {
    url = await loadAssetObjectUrl(srcOrAssetId);
    if (!url) {
      showToast('未找到该本地图片文件（请检查是否已同步目录 assets/）', 'warning');
      return;
    }
  }
  const lb = document.getElementById('politicsLightbox');
  const img = document.getElementById('politicsLightboxImg');
  const capEl = document.getElementById('imageLightboxCaption');
  if (!lb || !img) return;
  img.src = url;
  if (capEl) {
    const cleanCap = String(caption || '').trim();
    capEl.textContent = cleanCap;
    capEl.classList.toggle('hidden', !cleanCap);
  }
  lb.classList.add('open');
}

function closeImageLightbox() {
  const lb = document.getElementById('politicsLightbox');
  if (lb) lb.classList.remove('open');
}

// =========================================================================
// 2. 完整 Markdown 编辑器核心（编辑/分屏/预览、拖拽分栏、同步滚动、图片粘贴/拖拽/选图、弹出菜单）
// =========================================================================
const MD_EDITOR_CONFIGS = {
  'rec-note': {
    taId: 'rec-note',
    pvId: 'rec-note-preview',
    toolbarId: 'rec-note-toolbar',
    flexId: 'rec-note-flex',
    panelId: 'recordModalPanel',
    tabPrefix: 'rec-note-tab-',
    fullscreenBtnId: 'rec-note-fullscreen-btn',
    dropOverlayId: 'rec-note-drop-overlay',
    fileInputId: 'rec-note-img-input',
    imagesBarId: 'rec-note-images-bar',
    statusBarId: 'rec-note-status-bar',
    syncScrollBtnId: 'rec-note-sync-btn',
    resizerId: 'rec-note-resizer',
    emptyHtml: '<p class="md-p text-slate-400 italic">（暂无内容，在左侧写下你的思考，支持直接 Ctrl+V 粘贴截图…）</p>',
    onSaveModal: () => { if (typeof saveRecordModal === 'function') saveRecordModal(); },
    onDraftChange: () => { if (typeof scheduleRecordDraftSave === 'function') scheduleRecordDraftSave(); }
  },
  'pol-analysis': {
    taId: 'pol-analysis',
    pvId: 'pol-analysis-preview',
    toolbarId: 'pol-note-toolbar',
    flexId: 'pol-note-flex',
    panelId: 'politicsModalPanel',
    tabPrefix: 'pol-note-tab-',
    fullscreenBtnId: 'pol-note-fullscreen-btn',
    dropOverlayId: 'pol-note-drop-overlay',
    fileInputId: 'pol-note-img-input',
    imagesBarId: 'pol-note-images-bar',
    statusBarId: 'pol-note-status-bar',
    syncScrollBtnId: 'pol-note-sync-btn',
    resizerId: 'pol-note-resizer',
    emptyHtml: '<p class="md-p text-slate-400 italic">（暂无解析/笔记，切回「编辑」写下避坑总结，支持直接 Ctrl+V 粘贴截图…）</p>',
    onSaveModal: () => { if (typeof savePoliticsModal === 'function') savePoliticsModal(); },
    onDraftChange: () => { if (typeof schedulePoliticsDraftSave === 'function') schedulePoliticsDraftSave(); }
  }
};

const mdEditorStates = {};
function getMdEditorState(taId) {
  if (!mdEditorStates[taId]) {
    mdEditorStates[taId] = {
      mode: 'split',
      syncScroll: true,
      splitRatio: 50,
      previewTimer: null,
      statusTimer: null,
      bound: false,
      scrollLock: '',
      scrollLockTimer: null,
      lastImagesSig: ''
    };
  }
  return mdEditorStates[taId];
}

function mdGetConfig(taId) {
  return MD_EDITOR_CONFIGS[taId] || null;
}

function mdSwitchTab(taId, mode) {
  const cfg = mdGetConfig(taId);
  if (!cfg) return;
  const st = getMdEditorState(taId);
  const ta = document.getElementById(cfg.taId);
  const pv = document.getElementById(cfg.pvId);
  const toolbar = document.getElementById(cfg.toolbarId);
  const flex = document.getElementById(cfg.flexId);
  const panel = document.getElementById(cfg.panelId);
  const resizer = document.getElementById(cfg.resizerId);
  const syncBtn = document.getElementById(cfg.syncScrollBtnId);
  if (!ta || !pv || !flex || !panel) return;

  const m = ['edit', 'split', 'preview'].includes(mode) ? mode : 'edit';
  st.mode = m;
  const showTa = m !== 'preview';
  const showPv = m !== 'edit';
  const taWrap = ta.closest('.md-editor-pane') || ta;

  taWrap.classList.toggle('hidden', !showTa);
  if (toolbar) toolbar.classList.toggle('hidden', m === 'preview');
  pv.classList.toggle('hidden', !showPv);
  flex.classList.toggle('md-split', m === 'split');
  panel.classList.toggle('md-wide', m === 'split');
  if (resizer) resizer.classList.toggle('hidden', m !== 'split');
  if (syncBtn) {
    syncBtn.classList.toggle('hidden', m !== 'split');
    syncBtn.classList.toggle('md-tab-active', st.syncScroll);
  }
  if (m === 'split') {
    flex.style.setProperty('--md-split-ratio', `${st.splitRatio}%`);
  }
  ['edit', 'split', 'preview'].forEach(k => {
    const btn = document.getElementById(cfg.tabPrefix + k);
    if (btn) btn.classList.toggle('md-tab-active', k === m);
  });
  mdCloseToolbarPopover();
  if (showPv) mdRefreshPreview(taId);
  mdUpdateEditorUi(taId);
}

function mdToggleSyncScroll(taId) {
  const cfg = mdGetConfig(taId);
  if (!cfg) return;
  const st = getMdEditorState(taId);
  st.syncScroll = !st.syncScroll;
  const btn = document.getElementById(cfg.syncScrollBtnId);
  if (btn) btn.classList.toggle('md-tab-active', st.syncScroll);
  showToast(st.syncScroll ? '已开启分屏同步滚动' : '已关闭分屏同步滚动', 'info');
}

function mdLivePreview(taId) {
  const st = getMdEditorState(taId);
  clearTimeout(st.previewTimer);
  st.previewTimer = setTimeout(() => {
    mdRefreshPreview(taId);
    mdUpdateEditorUi(taId);
  }, 85);
}

function mdRefreshPreview(taId) {
  const cfg = mdGetConfig(taId);
  if (!cfg) return;
  const ta = document.getElementById(cfg.taId);
  const pv = document.getElementById(cfg.pvId);
  if (!ta || !pv || pv.classList.contains('hidden')) return;
  pv.innerHTML = renderMarkdown(ta.value) || cfg.emptyHtml;
  renderMathIn(pv);
  if (typeof hydrateMarkdownImages === 'function') hydrateMarkdownImages(pv);
}

// 绑定编辑器的剪贴板贴图、拖拽上传、滚动同步、分栏拖拽与状态栏刷新
function mdInitEditor(taId) {
  const cfg = mdGetConfig(taId);
  if (!cfg) return;
  const st = getMdEditorState(taId);
  const ta = document.getElementById(cfg.taId);
  const pv = document.getElementById(cfg.pvId);
  const flex = document.getElementById(cfg.flexId);
  if (!ta || !pv || !flex) return;

  if (!st.bound) {
    st.bound = true;

    // 1. 剪贴板粘贴图片（Ctrl+V）
    ta.addEventListener('paste', async (e) => {
      const cd = e.clipboardData;
      if (!cd) return;
      const files = [];
      if (cd.items) {
        for (const item of cd.items) {
          if (item.type && item.type.startsWith('image/')) {
            const f = item.getAsFile();
            if (f) files.push(f);
          }
        }
      }
      if (!files.length && cd.files && cd.files.length) {
        for (const f of cd.files) {
          if (f.type && f.type.startsWith('image/')) files.push(f);
        }
      }
      if (!files.length) return;
      e.preventDefault();
      e.stopPropagation();
      await mdInsertImageFiles(taId, files);
    });

    // 2. 拖拽图片进入编辑区
    const hasFileTransfer = (e) => {
      const types = e.dataTransfer && e.dataTransfer.types;
      return types && Array.from(types).includes('Files');
    };
    let dragDepth = 0;
    flex.addEventListener('dragenter', (e) => {
      if (!hasFileTransfer(e)) return;
      e.preventDefault();
      dragDepth++;
      flex.classList.add('md-drop-active');
    });
    flex.addEventListener('dragover', (e) => {
      if (!hasFileTransfer(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      flex.classList.add('md-drop-active');
    });
    flex.addEventListener('dragleave', (e) => {
      if (!hasFileTransfer(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) flex.classList.remove('md-drop-active');
    });
    flex.addEventListener('drop', async (e) => {
      if (!hasFileTransfer(e)) return;
      e.preventDefault();
      e.stopPropagation();
      dragDepth = 0;
      flex.classList.remove('md-drop-active');
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || [])
        .filter(f => (f.type && f.type.startsWith('image/')) || /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(f.name || ''));
      if (!files.length) {
        showToast('请拖入图片文件（PNG / JPG / WebP / GIF）', 'warning');
        return;
      }
      await mdInsertImageFiles(taId, files);
    });

    // 3. 分屏双向比例同步滚动
    const syncScrollPane = (src, dst, who) => {
      if (!st.syncScroll || st.mode !== 'split') return;
      if (st.scrollLock && st.scrollLock !== who) return;
      const srcMax = src.scrollHeight - src.clientHeight;
      const dstMax = dst.scrollHeight - dst.clientHeight;
      if (srcMax <= 0 || dstMax <= 0) return;
      st.scrollLock = who;
      clearTimeout(st.scrollLockTimer);
      dst.scrollTop = (src.scrollTop / srcMax) * dstMax;
      st.scrollLockTimer = setTimeout(() => { st.scrollLock = ''; }, 50);
    };
    ta.addEventListener('scroll', () => syncScrollPane(ta, pv, 'ta'));
    pv.addEventListener('scroll', () => syncScrollPane(pv, ta, 'pv'));

    // 4. 光标移动与输入时刷新底部状态栏
    const scheduleStatus = () => {
      clearTimeout(st.statusTimer);
      st.statusTimer = setTimeout(() => mdUpdateEditorUi(taId), 40);
    };
    ta.addEventListener('keyup', scheduleStatus);
    ta.addEventListener('click', scheduleStatus);
    ta.addEventListener('focus', scheduleStatus);
    ta.addEventListener('input', scheduleStatus);

    // 5. 分栏宽度拖拽手柄
    const resizer = document.getElementById(cfg.resizerId);
    if (resizer) {
      resizer.addEventListener('mousedown', (e) => {
        if (st.mode !== 'split') return;
        e.preventDefault();
        resizer.classList.add('is-dragging');
        const rect = flex.getBoundingClientRect();
        const onMove = (ev) => {
          const pct = Math.min(72, Math.max(28, ((ev.clientX - rect.left) / Math.max(rect.width, 1)) * 100));
          st.splitRatio = Math.round(pct * 10) / 10;
          flex.style.setProperty('--md-split-ratio', `${st.splitRatio}%`);
        };
        const onUp = () => {
          resizer.classList.remove('is-dragging');
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      });
    }
  }

  st.lastImagesSig = '';
  mdUpdateEditorUi(taId);
}

// 插入剪贴板/拖拽/选图得到的图片文件列表
async function mdInsertImageFiles(taId, fileList) {
  const cfg = mdGetConfig(taId);
  const ta = cfg ? document.getElementById(cfg.taId) : document.getElementById(taId);
  if (!ta) return;
  const files = Array.from(fileList || []).filter(f => f && ((f.type && f.type.startsWith('image/')) || /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(f.name || '')));
  if (!files.length) {
    showToast('未检测到有效图片', 'warning');
    return;
  }

  const tags = [];
  let totalBytes = 0;
  for (const f of files) {
    try {
      const saved = await saveImageBlobAsAsset(f, 'md-img', taId);
      totalBytes += saved.size || 0;
      const rawName = (f.name || '').replace(/\.[^.]+$/, '').replace(/[\[\]|()]/g, '').trim();
      const alt = rawName && !/^image$/i.test(rawName) ? rawName.slice(0, 24) : '截图';
      tags.push(`![${alt}](asset:${saved.id})`);
    } catch {
      showToast('部分图片处理失败，请重试', 'error');
    }
  }
  if (!tags.length) return;

  const s = ta.selectionStart;
  const e = ta.selectionEnd;
  const v = ta.value;
  const needLead = s > 0 && v[s - 1] !== '\n' ? '\n' : '';
  const needTrail = e < v.length && v[e] !== '\n' ? '\n' : '';
  const inserted = `${needLead}${tags.join('\n')}${needTrail || '\n'}`;

  mdEditorReplaceRange(ta, s, e, inserted, s + inserted.length, s + inserted.length, () => {
    mdLivePreview(taId);
    if (cfg && cfg.onDraftChange) cfg.onDraftChange();
  });
  mdUpdateEditorUi(taId);

  const sizeLabel = typeof formatBytes === 'function' ? formatBytes(totalBytes) : `${Math.round(totalBytes / 1024)} KB`;
  showToast(`已插入 ${tags.length} 张图片（${sizeLabel}，自动压缩存本地 assets/）`, 'success');
}

function mdPickImageFiles(taId) {
  const cfg = mdGetConfig(taId);
  const inp = cfg ? document.getElementById(cfg.fileInputId) : null;
  mdCloseToolbarPopover();
  if (inp) inp.click();
}

function mdOnImageFileChange(taId, event) {
  const files = event.target && event.target.files;
  if (files && files.length) mdInsertImageFiles(taId, files);
  if (event.target) event.target.value = '';
}

async function mdPasteImageFromButton(taId) {
  mdCloseToolbarPopover();
  if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
    showToast('请直接在编辑区内按 Ctrl+V 粘贴剪贴板截图', 'info');
    const ta = document.getElementById(taId);
    if (ta) ta.focus();
    return;
  }
  try {
    const items = await navigator.clipboard.read();
    const files = [];
    for (const item of items) {
      const imgType = item.types.find(t => t.startsWith('image/'));
      if (imgType) {
        const blob = await item.getType(imgType);
        files.push(blob);
      }
    }
    if (!files.length) {
      showToast('剪贴板中暂无图片（可先截图后再 Ctrl+V）', 'warning');
      return;
    }
    await mdInsertImageFiles(taId, files);
  } catch {
    showToast('请将光标放在编辑区按 Ctrl+V 直接粘贴截图', 'info');
    const ta = document.getElementById(taId);
    if (ta) ta.focus();
  }
}

// 解析当前文本里引用的所有本地 asset:<id> 图片出现位置
function mdScanLocalImagesInText(text) {
  const raw = String(text || '');
  const list = [];
  const re = /!\[([^\]\n]*)\]\(\s*asset:([a-zA-Z0-9._-]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    list.push({
      alt: m[1].split('|')[0].trim() || '截图',
      id: m[2],
      start: m.index,
      end: m.index + m[0].length,
      raw: m[0]
    });
  }
  return list;
}

// 刷新底部状态栏（字数/行数/图数/光标行列）与已插图片管理条
function mdUpdateEditorUi(taId) {
  const cfg = mdGetConfig(taId);
  if (!cfg) return;
  const ta = document.getElementById(cfg.taId);
  if (!ta) return;
  const val = ta.value || '';

  // 1. 状态栏
  const bar = document.getElementById(cfg.statusBarId);
  if (bar) {
    const chars = val.replace(/\r?\n/g, '').length;
    const words = val.replace(/\s+/g, '').length;
    const lines = val ? val.split(/\r?\n/).length : 0;
    const allImgs = (val.match(/!\[[^\]\n]*\]\([^)\n]+\)/g) || []).length;
    const pos = Math.min(val.length, ta.selectionStart || 0);
    const before = val.slice(0, pos);
    const curLine = before.split('\n').length;
    const curCol = pos - before.lastIndexOf('\n');
    bar.innerHTML = `
      <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
        <span>字数 <b class="text-slate-700 tabular-nums">${words}</b> <span class="text-slate-400">(${chars} 字符)</span></span>
        <span>行数 <b class="text-slate-700 tabular-nums">${lines}</b></span>
        ${allImgs ? `<span>图片 <b class="text-blue-600 tabular-nums">${allImgs}</b></span>` : ''}
        <span class="hidden sm:inline text-slate-400">光标 ${curLine}:${curCol}</span>
      </div>
      <div class="text-[11px] text-slate-400 hidden md:block">支持 Ctrl+V 粘贴截图 · 拖入图片 · Ctrl+Enter 保存</div>`;
  }

  // 2. 已插本地图片缩略条
  const imgBar = document.getElementById(cfg.imagesBarId);
  if (!imgBar) return;
  const localImgs = mdScanLocalImagesInText(val);
  if (!localImgs.length) {
    imgBar.classList.add('hidden');
    imgBar.innerHTML = '';
    getMdEditorState(taId).lastImagesSig = '';
    return;
  }
  const sig = localImgs.map((x, idx) => `${idx}:${x.id}:${x.alt}`).join('|');
  const st = getMdEditorState(taId);
  imgBar.classList.remove('hidden');
  if (sig === st.lastImagesSig) return;
  st.lastImagesSig = sig;

  imgBar.innerHTML = `
    <div class="text-[11px] font-semibold text-slate-500 shrink-0 mr-1">🖼️ 本文插图 (${localImgs.length})</div>
    <div class="flex flex-wrap items-center gap-1.5 min-w-0 flex-1">
      ${localImgs.map((item, idx) => `
        <div class="md-img-chip" title="${escapeHtml(item.alt)} (${escapeHtml(item.id)})">
          <img data-md-asset="${escapeHtml(item.id)}" alt="${escapeHtml(item.alt)}" onclick="openImageLightbox('${escapeHtml(item.id)}', '${escapeHtml(item.alt)}')" class="md-img-chip-thumb" />
          <button type="button" onclick="mdFocusAssetInEditor('${taId}', ${idx})" class="md-img-chip-name" title="定位到文本中的图片标记">${escapeHtml(item.alt)}</button>
          <button type="button" onclick="mdRemoveAssetFromEditor('${taId}', ${idx})" class="md-img-chip-del" title="从笔记中移除此图片">✕</button>
        </div>`).join('')}
    </div>`;
  if (typeof hydrateMarkdownImages === 'function') hydrateMarkdownImages(imgBar);
}

function mdFocusAssetInEditor(taId, occIdx) {
  const ta = document.getElementById(taId);
  if (!ta) return;
  const list = mdScanLocalImagesInText(ta.value);
  const item = list[occIdx];
  if (!item) return;
  const cfg = mdGetConfig(taId);
  const st = getMdEditorState(taId);
  if (st.mode === 'preview' && cfg) mdSwitchTab(taId, 'split');
  ta.focus();
  ta.setSelectionRange(item.start, item.end);
  mdUpdateEditorUi(taId);
}

function mdRemoveAssetFromEditor(taId, occIdx) {
  const cfg = mdGetConfig(taId);
  const ta = document.getElementById(taId);
  if (!ta) return;
  const list = mdScanLocalImagesInText(ta.value);
  const item = list[occIdx];
  if (!item) return;
  let s = item.start;
  let e = item.end;
  if (e < ta.value.length && ta.value[e] === '\n') e++;
  else if (s > 0 && ta.value[s - 1] === '\n') s--;
  mdEditorReplaceRange(ta, s, e, '', s, s, () => {
    mdLivePreview(taId);
    if (cfg && cfg.onDraftChange) cfg.onDraftChange();
  });
  mdUpdateEditorUi(taId);
}

// =========================================================================
// 3. 工具栏弹出菜单（标题 / 提示框 / 表格网格选择器 / 代码块语言 / 图片 / 链接 / 快捷键表）
// =========================================================================
let mdPopoverState = { taId: '', kind: '', anchor: null };

function ensureMdPopoverEl() {
  let el = document.getElementById('mdEditorPopover');
  if (!el) {
    el = document.createElement('div');
    el.id = 'mdEditorPopover';
    el.className = 'hidden md-toolbar-popover';
    el.addEventListener('click', (e) => e.stopPropagation());
    document.body.appendChild(el);
  }
  return el;
}

function mdCloseToolbarPopover() {
  const el = document.getElementById('mdEditorPopover');
  if (el) el.classList.add('hidden');
  mdPopoverState = { taId: '', kind: '', anchor: null };
}

function mdOpenToolbarPopover(taId, kind, anchorBtn) {
  const el = ensureMdPopoverEl();
  if (!el.classList.contains('hidden') && mdPopoverState.taId === taId && mdPopoverState.kind === kind) {
    mdCloseToolbarPopover();
    return;
  }
  mdPopoverState = { taId, kind, anchor: anchorBtn };
  const ta = document.getElementById(taId);

  if (kind === 'heading') {
    el.innerHTML = `
      <div class="w-48 space-y-1">
        <div class="px-2 py-1 text-[11px] font-bold text-slate-400">切换段落标题（Ctrl+1~4）</div>
        ${[
          { lv: 1, label: 'H1 一级大标题', cls: 'text-base font-extrabold' },
          { lv: 2, label: 'H2 二级标题', cls: 'text-sm font-bold' },
          { lv: 3, label: 'H3 三级标题', cls: 'text-xs font-bold' },
          { lv: 4, label: 'H4 四级小标题', cls: 'text-xs font-semibold text-slate-600' },
          { lv: 0, label: '正文（清除标题）', cls: 'text-xs text-slate-500 border-t border-slate-100 pt-1.5 mt-1' }
        ].map(h => `
          <button type="button" onclick="mdToggleHeading('${taId}', ${h.lv}); mdCloseToolbarPopover();"
            class="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-blue-50 hover:text-blue-700 transition-colors ${h.cls}">${h.label}</button>
        `).join('')}
      </div>`;
  } else if (kind === 'callout') {
    el.innerHTML = `
      <div class="w-56 space-y-1">
        <div class="px-2 py-1 text-[11px] font-bold text-slate-400">插入提示框 / 避坑框</div>
        <button type="button" onclick="mdInsertCallout('${taId}', 'WARN')" class="md-pop-item text-amber-800 hover:bg-amber-50">⚠️ <b>[!WARN]</b> 易错避坑</button>
        <button type="button" onclick="mdInsertCallout('${taId}', 'KEY')" class="md-pop-item text-indigo-800 hover:bg-indigo-50">📌 <b>[!KEY]</b> 核心结论</button>
        <button type="button" onclick="mdInsertCallout('${taId}', 'TIP')" class="md-pop-item text-emerald-800 hover:bg-emerald-50">💡 <b>[!TIP]</b> 思路提示</button>
        <button type="button" onclick="mdInsertCallout('${taId}', 'NOTE')" class="md-pop-item text-slate-700 hover:bg-slate-100">📝 <b>[!NOTE]</b> 补充说明</button>
      </div>`;
  } else if (kind === 'table') {
    const cells = [];
    for (let r = 1; r <= 6; r++) {
      for (let c = 1; c <= 6; c++) {
        cells.push(`<button type="button" data-r="${r}" data-c="${c}"
          onmouseenter="mdHighlightTableGrid(${r}, ${c})"
          onclick="mdInsertTable('${taId}', ${r}, ${c}); mdCloseToolbarPopover();"
          class="md-tgrid-cell" title="${r} 行 × ${c} 列"></button>`);
      }
    }
    el.innerHTML = `
      <div class="space-y-2 select-none">
        <div class="flex items-center justify-between gap-2 text-xs">
          <span class="font-bold text-slate-700">插入表格</span>
          <span id="md-tgrid-label" class="font-mono text-[11px] font-bold text-blue-600">3 × 3</span>
        </div>
        <div id="md-tgrid" class="md-tgrid" onmouseleave="mdHighlightTableGrid(3, 3)">${cells.join('')}</div>
      </div>`;
    setTimeout(() => mdHighlightTableGrid(3, 3), 0);
  } else if (kind === 'code') {
    const langs = [
      { id: 'cpp', label: 'C++' },
      { id: 'c', label: 'C 语言' },
      { id: 'python', label: 'Python' },
      { id: 'sql', label: 'SQL' },
      { id: 'java', label: 'Java' },
      { id: 'javascript', label: 'JS / TS' },
      { id: 'bash', label: 'Shell' },
      { id: '', label: '纯文本' }
    ];
    el.innerHTML = `
      <div class="w-56 space-y-2">
        <div class="text-[11px] font-bold text-slate-400 px-1">选择代码块语言（Ctrl+Shift+C）</div>
        <div class="grid grid-cols-2 gap-1.5">
          ${langs.map(l => `
            <button type="button" onclick="mdInsertCodeBlock('${taId}', '${l.id}'); mdCloseToolbarPopover();"
              class="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 bg-slate-50 text-slate-700 hover:bg-blue-50 hover:text-blue-700 hover:border-blue-200 text-left">${l.label}</button>
          `).join('')}
        </div>
      </div>`;
  } else if (kind === 'image') {
    el.innerHTML = `
      <div class="w-72 space-y-2.5">
        <div class="text-xs font-bold text-slate-800">🖼️ 插入图片</div>
        <div class="grid grid-cols-2 gap-1.5">
          <button type="button" onclick="mdPickImageFiles('${taId}')" class="btn-tactile px-2.5 py-2 rounded-xl text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700">📁 本地选图</button>
          <button type="button" onclick="mdPasteImageFromButton('${taId}')" class="btn-tactile px-2.5 py-2 rounded-xl text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100">📋 粘贴剪贴板</button>
        </div>
        <div class="text-[11px] text-slate-500 bg-slate-50 rounded-lg px-2.5 py-1.5 border border-slate-200/80">
          提示：在编辑框内直接 <kbd class="px-1 py-0.5 rounded bg-white border border-slate-200">Ctrl+V</kbd> 或拖入图片即可秒插！支持 <code class="font-mono text-[10px]">![描述|360](...)</code> 调宽度
        </div>
        <div class="pt-2 border-t border-slate-100 space-y-1.5">
          <div class="text-[11px] font-semibold text-slate-500">或插入网络图片链接：</div>
          <input type="text" id="md-pop-img-url" placeholder="https://example.com/pic.png"
            onkeydown="if(event.key==='Enter'){event.preventDefault();mdInsertImageFromPopover('${taId}');}"
            class="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs focus:border-blue-500 outline-none" />
          <div class="flex items-center gap-1.5">
            <input type="text" id="md-pop-img-alt" placeholder="图片描述（可选）"
              onkeydown="if(event.key==='Enter'){event.preventDefault();mdInsertImageFromPopover('${taId}');}"
              class="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs focus:border-blue-500 outline-none" />
            <input type="number" id="md-pop-img-w" min="40" max="1600" placeholder="宽px"
              onkeydown="if(event.key==='Enter'){event.preventDefault();mdInsertImageFromPopover('${taId}');}"
              class="w-16 px-2 py-1.5 rounded-lg border border-slate-200 text-xs focus:border-blue-500 outline-none" />
            <button type="button" onclick="mdInsertImageFromPopover('${taId}')" class="btn-tactile px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 text-white hover:bg-slate-900 shrink-0">插入</button>
          </div>
        </div>
      </div>`;
    setTimeout(() => {
      const inp = document.getElementById('md-pop-img-url');
      if (inp) inp.focus();
    }, 20);
  } else if (kind === 'link') {
    const sel = ta ? ta.value.slice(ta.selectionStart, ta.selectionEnd) : '';
    const selIsUrl = /^https?:\/\/\S+$/i.test(sel.trim());
    el.innerHTML = `
      <div class="w-72 space-y-2">
        <div class="text-xs font-bold text-slate-800">🔗 插入超链接（Ctrl+K）</div>
        <input type="text" id="md-pop-link-text" value="${escapeHtml(selIsUrl ? '' : sel)}" placeholder="链接显示文字"
          onkeydown="if(event.key==='Enter'){event.preventDefault();mdInsertLinkFromPopover('${taId}');}"
          class="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs focus:border-blue-500 outline-none" />
        <input type="text" id="md-pop-link-url" value="${escapeHtml(selIsUrl ? sel.trim() : 'https://')}" placeholder="https://..."
          onkeydown="if(event.key==='Enter'){event.preventDefault();mdInsertLinkFromPopover('${taId}');}"
          class="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-mono focus:border-blue-500 outline-none" />
        <div class="flex justify-end gap-1.5 pt-1">
          <button type="button" onclick="mdCloseToolbarPopover()" class="px-2.5 py-1 rounded-lg text-xs text-slate-500 hover:bg-slate-100">取消</button>
          <button type="button" onclick="mdInsertLinkFromPopover('${taId}')" class="btn-tactile px-3 py-1 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700">插入链接</button>
        </div>
      </div>`;
    setTimeout(() => {
      const target = document.getElementById(sel && !selIsUrl ? 'md-pop-link-url' : 'md-pop-link-text');
      if (target) { target.focus(); target.select(); }
    }, 20);
  } else if (kind === 'help') {
    el.innerHTML = `
      <div class="w-[min(90vw,28rem)] space-y-2.5 text-xs">
        <div class="flex items-center justify-between pb-1.5 border-b border-slate-100">
          <span class="font-bold text-slate-800">⌨️ Markdown 快捷键与语法速查</span>
          <button type="button" onclick="mdCloseToolbarPopover()" class="text-slate-400 hover:text-slate-700">✕</button>
        </div>
        <div class="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px] text-slate-600">
          <div><kbd class="md-kbd">Ctrl+V</kbd> 直接粘贴截图</div>
          <div><kbd class="md-kbd">Ctrl+Enter</kbd> 保存卡片</div>
          <div><kbd class="md-kbd">Ctrl+B / I</kbd> 加粗 / 斜体</div>
          <div><kbd class="md-kbd">Ctrl+H / E</kbd> 高亮 / 行内代码</div>
          <div><kbd class="md-kbd">Ctrl+K</kbd> 插入链接</div>
          <div><kbd class="md-kbd">Ctrl+1~4</kbd> 切换 H1~H4 标题</div>
          <div><kbd class="md-kbd">Ctrl+M</kbd> 行内公式 $...$</div>
          <div><kbd class="md-kbd">Ctrl+Shift+M</kbd> 公式编辑器</div>
          <div><kbd class="md-kbd">Ctrl+Shift+X</kbd> 矩阵生成器</div>
          <div><kbd class="md-kbd">Ctrl+Shift+C</kbd> 插入代码块</div>
          <div><kbd class="md-kbd">Tab / Shift+Tab</kbd> 缩进 / 表格跳格</div>
          <div><kbd class="md-kbd">Enter</kbd> 列表与引用自动续行</div>
        </div>
        <div class="pt-2 border-t border-slate-100 text-[11px] text-slate-500 space-y-1">
          <div>• 荧光高亮：<code class="md-kbd">==重点==</code> · 删除线：<code class="md-kbd">~~文字~~</code></div>
          <div>• 限制图宽：<code class="md-kbd">![描述|360](asset:...)</code>（表格内支持 <code class="md-kbd">&lt;br&gt;</code> 换行）</div>
          <div>• 提示框：<code class="md-kbd">&gt; [!WARN]</code> / <code class="md-kbd">[!KEY]</code> / <code class="md-kbd">[!TIP]</code> / <code class="md-kbd">[!NOTE]</code></div>
        </div>
      </div>`;
  }

  el.classList.remove('hidden');
  if (anchorBtn && anchorBtn.getBoundingClientRect) {
    const r = anchorBtn.getBoundingClientRect();
    const pw = el.offsetWidth || 260;
    const ph = el.offsetHeight || 180;
    const left = Math.min(window.innerWidth - pw - 12, Math.max(12, r.left));
    const top = (r.bottom + 6 + ph > window.innerHeight - 12 && r.top - ph - 6 > 12)
      ? r.top - ph - 6
      : r.bottom + 6;
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }
}

function mdHighlightTableGrid(rows, cols) {
  const lbl = document.getElementById('md-tgrid-label');
  if (lbl) lbl.textContent = `${rows} × ${cols}`;
  const grid = document.getElementById('md-tgrid');
  if (!grid) return;
  grid.querySelectorAll('.md-tgrid-cell').forEach(cell => {
    const r = Number(cell.dataset.r);
    const c = Number(cell.dataset.c);
    cell.classList.toggle('is-active', r <= rows && c <= cols);
  });
}

function mdInsertTable(taId, rows, cols) {
  const cfg = mdGetConfig(taId);
  const ta = document.getElementById(taId);
  if (!ta) return;
  const rCount = Math.max(1, Math.min(8, Number(rows) || 3));
  const cCount = Math.max(1, Math.min(8, Number(cols) || 3));
  const header = `| ${Array.from({ length: cCount }, (_, idx) => `列${idx + 1}`).join(' | ')} |`;
  const sep = `| ${Array.from({ length: cCount }, () => '---').join(' | ')} |`;
  const bodyRows = Array.from({ length: rCount }, () => `| ${Array.from({ length: cCount }, () => ' ').join(' | ')} |`).join('\n');
  const s = ta.selectionStart;
  const e = ta.selectionEnd;
  const needLead = s > 0 && ta.value[s - 1] !== '\n' ? '\n' : '';
  const block = `${needLead}${header}\n${sep}\n${bodyRows}\n`;
  const firstColStart = s + needLead.length + 2;
  mdEditorReplaceRange(ta, s, e, block, firstColStart, firstColStart + 2, () => {
    mdLivePreview(taId);
    if (cfg && cfg.onDraftChange) cfg.onDraftChange();
  });
}

function mdInsertCodeBlock(taId, lang = '') {
  const cfg = mdGetConfig(taId);
  const ta = document.getElementById(taId);
  if (!ta) return;
  const s = ta.selectionStart;
  const e = ta.selectionEnd;
  const sel = ta.value.slice(s, e) || '代码内容';
  const needLead = s > 0 && ta.value[s - 1] !== '\n' ? '\n' : '';
  const needTrail = e < ta.value.length && ta.value[e] !== '\n' ? '\n' : '';
  const head = `${needLead}\`\`\`${lang}\n`;
  const block = `${head}${sel}\n\`\`\`${needTrail || '\n'}`;
  mdEditorReplaceRange(ta, s, e, block, s + head.length, s + head.length + sel.length, () => {
    mdLivePreview(taId);
    if (cfg && cfg.onDraftChange) cfg.onDraftChange();
  });
}

function mdInsertCallout(taId, kind = 'WARN') {
  const cfg = mdGetConfig(taId);
  const ta = document.getElementById(taId);
  if (!ta) return;
  mdCloseToolbarPopover();
  const titles = { WARN: '易错避坑', KEY: '核心结论', TIP: '思路提示', NOTE: '补充说明' };
  const s = ta.selectionStart;
  const e = ta.selectionEnd;
  const sel = ta.value.slice(s, e).trim();
  const body = sel ? sel.split('\n').map(l => `> ${l}`).join('\n') : '> 写下关键内容...';
  const needLead = s > 0 && ta.value[s - 1] !== '\n' ? '\n' : '';
  const header = `${needLead}> [!${kind}] ${titles[kind] || ''}\n`;
  const block = `${header}${body}\n`;
  const selStart = s + header.length + 2;
  const selEnd = s + header.length + body.length;
  mdEditorReplaceRange(ta, s, e, block, selStart, selEnd, () => {
    mdLivePreview(taId);
    if (cfg && cfg.onDraftChange) cfg.onDraftChange();
  });
}

function mdInsertImageFromPopover(taId) {
  const cfg = mdGetConfig(taId);
  const ta = document.getElementById(taId);
  const urlEl = document.getElementById('md-pop-img-url');
  const altEl = document.getElementById('md-pop-img-alt');
  const wEl = document.getElementById('md-pop-img-w');
  if (!ta || !urlEl) return;
  const url = urlEl.value.trim();
  if (!/^https?:\/\/\S+$/i.test(url)) {
    showToast('请输入以 http:// 或 https:// 开头的图片地址', 'warning');
    urlEl.focus();
    return;
  }
  const altRaw = (altEl ? altEl.value.trim() : '') || '图片';
  const width = wEl ? parseInt(wEl.value, 10) : 0;
  const altWithSize = width >= 40 ? `${altRaw}|${Math.min(1600, width)}` : altRaw;
  const md = `![${altWithSize}](${url})`;
  mdCloseToolbarPopover();
  mdEditorInsert(ta, md, () => {
    mdLivePreview(taId);
    if (cfg && cfg.onDraftChange) cfg.onDraftChange();
  });
}

function mdInsertLinkFromPopover(taId) {
  const cfg = mdGetConfig(taId);
  const ta = document.getElementById(taId);
  const txtEl = document.getElementById('md-pop-link-text');
  const urlEl = document.getElementById('md-pop-link-url');
  if (!ta || !urlEl) return;
  const url = urlEl.value.trim();
  if (!url || /^\s*(javascript|vbscript|data)\s*:/i.test(url)) {
    showToast('请输入有效的链接地址', 'warning');
    urlEl.focus();
    return;
  }
  const txt = (txtEl ? txtEl.value.trim() : '') || url;
  const md = `[${txt}](${url})`;
  mdCloseToolbarPopover();
  mdEditorInsert(ta, md, () => {
    mdLivePreview(taId);
    if (cfg && cfg.onDraftChange) cfg.onDraftChange();
  });
}

function mdToggleHeading(taId, level) {
  const cfg = mdGetConfig(taId);
  const ta = document.getElementById(taId);
  if (!ta) return;
  const s = ta.selectionStart;
  const e = ta.selectionEnd;
  const v = ta.value;
  const ls = v.lastIndexOf('\n', s - 1) + 1;
  let le = v.indexOf('\n', e);
  if (le === -1) le = v.length;
  const lines = v.slice(ls, le).split('\n');
  const prefix = level > 0 ? `${'#'.repeat(Math.min(6, level))} ` : '';
  const patched = lines.map(ln => {
    const stripped = ln.replace(/^#{1,6}\s+/, '');
    if (level <= 0) return stripped;
    return ln.startsWith(prefix) ? stripped : prefix + stripped;
  });
  const block = patched.join('\n');
  mdEditorReplaceRange(ta, ls, le, block, ls + block.length, ls + block.length, () => {
    mdLivePreview(taId);
    if (cfg && cfg.onDraftChange) cfg.onDraftChange();
  });
}

document.addEventListener('click', (e) => {
  const pop = document.getElementById('mdEditorPopover');
  if (!pop || pop.classList.contains('hidden')) return;
  if (pop.contains(e.target)) return;
  if (mdPopoverState.anchor && mdPopoverState.anchor.contains && mdPopoverState.anchor.contains(e.target)) return;
  mdCloseToolbarPopover();
});

// =========================================================================
// 4. 数学/408 备注编辑器兼容封装 & 顶部属性折叠控制
// =========================================================================
function recNoteSwitchTab(mode) {
  mdSwitchTab('rec-note', mode);
}

function recNoteLivePreview() {
  mdLivePreview('rec-note');
}

function recNoteRefreshPreview() {
  mdRefreshPreview('rec-note');
}

function toggleRecordMetaCollapsed(forceState = null) {
  const wrap = document.getElementById('rec-meta-wrap');
  const btn = document.getElementById('rec-meta-toggle-btn');
  const summaryEl = document.getElementById('rec-meta-summary');
  if (!wrap) return;
  const next = typeof forceState === 'boolean' ? forceState : !wrap.classList.contains('hidden');
  wrap.classList.toggle('hidden', next);
  if (btn) {
    btn.textContent = next ? '▸ 展开属性' : '▾ 收起属性';
    btn.title = next ? '展开科目、知识点名称、来源、遗忘次数等属性' : '收起上方属性区，专注 Markdown 写作';
  }
  if (summaryEl) {
    summaryEl.classList.toggle('hidden', !next);
  }
  updateRecordMetaSummary();
}

function updateRecordMetaSummary() {
  const summaryEl = document.getElementById('rec-meta-summary');
  if (!summaryEl) return;
  const sub = document.getElementById('rec-subject')?.value || '';
  const topic = document.getElementById('rec-topic')?.value.trim() || '未填写知识点标题';
  const status = document.getElementById('rec-status')?.value || '待解决';
  summaryEl.textContent = `${sub ? `[${sub}] ` : ''}${topic} · ${status}`;
}

// =========================================================================
// 5. 卡片放大查看（FLIP：从卡片位置平滑放大到弹窗）
// =========================================================================
let viewerCtx = null; // { mod, id, backdrop, panel, closing }

function cardClick(e, mod, id) {
  if (e.target.closest('button, select, a, input, textarea, label, option, img.md-img, .md-code-copy')) return;
  openRecordViewer(mod, id, e.currentTarget);
}

function buildViewerHtml(mod, rec) {
  const fc = Number(rec.forgetCount) || 1;
  const isHigh = fc >= 3;
  const fcColor = fc >= 3 ? 'text-rose-600' : (fc === 2 ? 'text-amber-600' : 'text-blue-600');
  const statusIcon = { '待解决': '🔴', '复习中': '🟡', '已掌握': '🟢' }[rec.status] || '';
  const statusStyle = rec.status === '已掌握'
    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
    : (rec.status === '复习中' ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-rose-50 text-rose-700 border-rose-200');
  const subjectBadge = mod === 'math'
    ? 'bg-blue-50 text-blue-700 border-blue-100'
    : 'bg-violet-50 text-violet-700 border-violet-100';
  return `
    <div class="flex flex-wrap items-center gap-2">
      <span class="px-2.5 py-1 rounded-lg text-xs font-semibold border ${subjectBadge}">${escapeHtml(rec.subject)}</span>
      <span class="px-2.5 py-1 rounded-lg text-xs font-medium bg-slate-100 text-slate-600">${escapeHtml(rec.type || '未分类')}</span>
      ${rec.source ? `<span class="px-2.5 py-1 rounded-lg text-xs font-medium bg-indigo-50/70 text-indigo-600">📌 ${escapeHtml(rec.source)}</span>` : ''}
      <span class="ml-auto px-3 py-1 rounded-full text-xs font-semibold border ${statusStyle}">${statusIcon} ${escapeHtml(rec.status || '待解决')}</span>
    </div>
    <h2 class="text-2xl font-bold text-slate-900 leading-snug tracking-tight break-words">${escapeHtml(rec.topic)}</h2>
    <div class="flex flex-wrap items-center gap-x-4 gap-y-2 bg-gradient-to-r from-slate-50 to-blue-50/40 border border-slate-200/70 rounded-xl px-4 py-3">
      <div class="flex items-baseline gap-2.5">
        <span class="text-xs font-semibold text-slate-500 uppercase tracking-wider">累计遗忘</span>
        <span class="text-2xl font-extrabold ${fcColor} tabular-nums">${fc}</span>
        <span class="text-xs text-slate-400">次</span>
        ${isHigh ? `<span class="ml-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700">高频易忘</span>` : ''}
      </div>
      <div class="ml-auto text-xs text-slate-500">
        最近：<b class="text-slate-700 font-semibold">${escapeHtml(rec.dateStr || '-')}</b>
        <span class="text-slate-300 mx-1">|</span>首次：${escapeHtml(rec.firstDateStr || rec.dateStr || '-')}
      </div>
    </div>
    <div>
      <div class="text-xs font-semibold text-slate-500 mb-2.5">备注 / 反思（Markdown 渲染）</div>
      <div class="md-body text-sm text-slate-700 bg-slate-50/75 border border-slate-200/75 rounded-2xl px-6 sm:px-8 py-5 sm:py-6 min-h-[16rem]">
        ${rec.note ? renderMarkdown(rec.note) : '<p class="md-p text-slate-400 italic">（暂无备注，点击下方「编辑此记录」补充...）</p>'}
      </div>
    </div>
    ${forgetTrailHtml(rec)}
  `;
}

// 检测卡片/紧凑表格备注是否超出当前可见高度（严格批量读 → 批量写，消除强制同步回流，并同帧合并重复触发）
const pendingOverflowRoots = new Set();
let noteOverflowRaf = 0;

function runMarkNoteOverflows(root) {
  const target = (!root || root === document)
    ? document.querySelector('.view-section.active')
    : root;
  if (!target || !target.querySelectorAll) return;

  const els = target.querySelectorAll('.k-card-note, .tbl-note-preview');
  if (!els.length) return;

  const measurements = [];
  for (let i = 0; i < els.length; i++) {
    const el = els[i];
    const h = el.clientHeight;
    if (!h) continue;
    const body = el.querySelector('.md-body');
    let overflow;
    if (body) {
      const boxRect = el.getBoundingClientRect();
      const bodyRect = body.getBoundingClientRect();
      overflow = bodyRect.bottom > boxRect.bottom - 2;
    } else {
      overflow = el.scrollHeight > h + 4;
    }
    measurements.push({ el, overflow });
  }

  for (let i = 0; i < measurements.length; i++) {
    const item = measurements[i];
    item.el.classList.toggle('is-overflow', item.overflow);
  }
}

function markNoteOverflows(root = document) {
  if (!root || !root.querySelectorAll) return;
  pendingOverflowRoots.add(root);
  if (noteOverflowRaf) return;
  noteOverflowRaf = requestAnimationFrame(() => {
    noteOverflowRaf = 0;
    const roots = Array.from(pendingOverflowRoots);
    pendingOverflowRoots.clear();
    if (roots.includes(document)) {
      runMarkNoteOverflows(document);
    } else {
      roots.forEach(r => runMarkNoteOverflows(r));
    }
  });
}

let noteOverflowResizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(noteOverflowResizeTimer);
  noteOverflowResizeTimer = setTimeout(() => {
    if (typeof markTabsLayoutStale === 'function') markTabsLayoutStale();
    markNoteOverflows(document);
  }, 120);
});

if (document.fonts) {
  document.fonts.ready.then(() => {
    if (typeof markTabsLayoutStale === 'function') markTabsLayoutStale();
    markNoteOverflows(document);
  });
  if (typeof document.fonts.addEventListener === 'function') {
    document.fonts.addEventListener('loadingdone', () => {
      if (typeof markTabsLayoutStale === 'function') markTabsLayoutStale();
      markNoteOverflows(document);
    });
  }
}
if (typeof MutationObserver === 'function' && document.body) {
  new MutationObserver(() => {
    if (typeof markTabsLayoutStale === 'function') markTabsLayoutStale();
    markNoteOverflows(document);
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
}

function openRecordViewer(mod, id, cardEl) {
  if (viewerCtx) return;
  const rec = appData[mod].records.find(r => r.id === id);
  if (!rec) return;
  const backdrop = document.getElementById('viewerModal');
  const panel = document.getElementById('viewerPanel');
  const body = document.getElementById('viewerBody');
  body.innerHTML = buildViewerHtml(mod, rec);
  renderMathIn(body);
  if (typeof hydrateMarkdownImages === 'function') hydrateMarkdownImages(body);
  document.getElementById('viewerEditBtn').onclick = () => {
    closeRecordViewer(true);
    openRecordModal(mod, id);
  };
  const useFlip = Boolean(cardEl && cardEl.classList && cardEl.classList.contains('k-card'));
  viewerCtx = { mod, id, backdrop, panel, useFlip, closing: false };

  backdrop.style.transition = 'none';
  backdrop.style.opacity = '0';
  backdrop.classList.add('open');
  backdrop.getBoundingClientRect();
  backdrop.style.transition = '';

  const target = panel.getBoundingClientRect();
  if (useFlip) {
    panel.style.transformOrigin = 'top left';
    const cr = cardEl.getBoundingClientRect();
    const sx = Math.max(cr.width, 80) / Math.max(target.width, 1);
    panel.style.transform = `translate(${cr.left - target.left}px, ${cr.top - target.top}px) scale(${sx})`;
  } else {
    panel.style.transformOrigin = 'center center';
    panel.style.transform = 'scale(0.94)';
  }
  panel.style.opacity = '0';
  requestAnimationFrame(() => requestAnimationFrame(() => {
    backdrop.style.opacity = '';
    panel.style.transition = 'transform 0.42s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.3s ease';
    panel.style.transform = 'translate(0, 0) scale(1)';
    panel.style.opacity = '1';
  }));
}

function closeRecordViewer(skipAnim = false) {
  if (!viewerCtx || viewerCtx.closing) return;
  const { id, backdrop, panel, useFlip } = viewerCtx;
  viewerCtx.closing = true;
  if (skipAnim) {
    backdrop.classList.remove('open');
    panel.style.cssText = '';
    viewerCtx = null;
    return;
  }
  const cardEl = useFlip ? document.querySelector(`article.k-card[data-rid="${id}"]`) : null;
  const cr = cardEl ? cardEl.getBoundingClientRect() : null;
  if (cr && cr.width) {
    const target = panel.getBoundingClientRect();
    const sx = Math.max(cr.width, 80) / Math.max(target.width, 1);
    panel.style.transformOrigin = 'top left';
    panel.style.transition = 'transform 0.34s cubic-bezier(0.55, 0, 0.55, 0.2), opacity 0.28s ease';
    panel.style.transform = `translate(${cr.left - target.left}px, ${cr.top - target.top}px) scale(${sx})`;
  } else {
    panel.style.transformOrigin = 'center center';
    panel.style.transition = 'transform 0.24s ease, opacity 0.22s ease';
    panel.style.transform = 'scale(0.95)';
  }
  panel.style.opacity = '0';
  backdrop.style.opacity = '0';
  setTimeout(() => {
    backdrop.classList.remove('open');
    panel.style.cssText = '';
    backdrop.style.opacity = '';
    viewerCtx = null;
  }, cr && cr.width ? 360 : 250);
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && viewerCtx && !viewerCtx.closing) closeRecordViewer();
});

// =========================================================================
// 6. 通用 Markdown 文本域编辑增强（Ctrl+Z 撤回、智能续行、表格跳格、缩进、成对包裹、全套快捷键）
// =========================================================================
function mdEditorReplaceRange(ta, start, end, text, selStart = start + text.length, selEnd = selStart, onAfter = null) {
  if (!ta) return;
  ta.focus();
  ta.setSelectionRange(start, end);
  const beforeLen = ta.value.length;
  const beforeSlice = ta.value.slice(start, end);
  let replacedByCommand = false;
  try {
    if (typeof document.execCommand === 'function') {
      replacedByCommand = document.execCommand('insertText', false, text);
    }
  } catch (_) {
    replacedByCommand = false;
  }
  const expectedLen = beforeLen - beforeSlice.length + text.length;
  if (!replacedByCommand || ta.value.length !== expectedLen) {
    ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
  }
  ta.setSelectionRange(selStart, selEnd);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  if (typeof onAfter === 'function') onAfter();
}

function mdEditorWrapSel(ta, before, after, placeholder, onAfter = null) {
  if (!ta) return;
  const s = ta.selectionStart, e = ta.selectionEnd;
  const sel = ta.value.slice(s, e) || placeholder || '';
  const inserted = before + sel + after;
  mdEditorReplaceRange(ta, s, e, inserted, s + before.length, s + before.length + sel.length, onAfter);
}

function mdEditorInsert(ta, text, onAfter = null) {
  if (!ta) return;
  const s = ta.selectionStart, e = ta.selectionEnd;
  mdEditorReplaceRange(ta, s, e, text, s + text.length, s + text.length, onAfter);
}

function mdEditorPrefixLines(ta, prefix, autoNum = false, onAfter = null) {
  if (!ta) return;
  const s = ta.selectionStart, e = ta.selectionEnd;
  const v = ta.value;
  const ls = v.lastIndexOf('\n', s - 1) + 1;
  let le = v.indexOf('\n', e);
  if (le === -1) le = v.length;
  const lines = v.slice(ls, le).split('\n');
  const patched = lines.map((ln, idx) => {
    const p = autoNum ? `${idx + 1}. ` : prefix;
    const stripped = autoNum ? ln.replace(/^\s*\d+[.)]\s+/, '') : ln;
    return stripped.startsWith(p) ? stripped : p + stripped;
  });
  const block = patched.join('\n');
  mdEditorReplaceRange(ta, ls, le, block, ls, ls + block.length, onAfter);
}

function mdEditorHandleTableTab(ta, shiftKey) {
  const s = ta.selectionStart;
  const v = ta.value;
  const ls = v.lastIndexOf('\n', s - 1) + 1;
  let le = v.indexOf('\n', s);
  if (le === -1) le = v.length;
  const line = v.slice(ls, le);
  if (!/^\s*\|.*\|\s*$/.test(line)) return false;

  const pipes = [];
  for (let idx = 0; idx < line.length; idx++) {
    if (line[idx] === '|' && line[idx - 1] !== '\\') pipes.push(ls + idx);
  }
  if (pipes.length < 2) return false;

  const cells = [];
  for (let idx = 0; idx < pipes.length - 1; idx++) {
    let cs = pipes[idx] + 1;
    let ce = pipes[idx + 1];
    while (cs < ce && v[cs] === ' ') cs++;
    while (ce > cs && v[ce - 1] === ' ') ce--;
    cells.push({ start: cs, end: ce, rawStart: pipes[idx] + 1, rawEnd: pipes[idx + 1] });
  }
  if (!cells.length) return false;

  let curIdx = cells.findIndex(c => s >= c.rawStart && s <= c.rawEnd);
  if (curIdx < 0) curIdx = 0;
  const nextIdx = shiftKey ? curIdx - 1 : curIdx + 1;
  if (nextIdx >= 0 && nextIdx < cells.length) {
    const target = cells[nextIdx];
    ta.setSelectionRange(target.start, target.end);
    return true;
  }
  return false;
}

function mdEditorHandleIndent(ta, shiftKey, onAfter = null) {
  if (ta.selectionStart === ta.selectionEnd && mdEditorHandleTableTab(ta, shiftKey)) {
    return;
  }
  const s = ta.selectionStart, e = ta.selectionEnd;
  const v = ta.value;
  if (s === e && !shiftKey) {
    mdEditorReplaceRange(ta, s, e, '  ', s + 2, s + 2, onAfter);
    return;
  }
  const ls = v.lastIndexOf('\n', s - 1) + 1;
  let le = v.indexOf('\n', e);
  if (le === -1) le = v.length;
  const lines = v.slice(ls, le).split('\n');
  const patched = lines.map(ln => {
    if (shiftKey) {
      if (ln.startsWith('  ')) return ln.slice(2);
      if (ln.startsWith('\t') || ln.startsWith(' ')) return ln.slice(1);
      return ln;
    }
    return '  ' + ln;
  });
  const block = patched.join('\n');
  mdEditorReplaceRange(ta, ls, le, block, ls, ls + block.length, onAfter);
}

function mdEditorHandleSmartEnter(e, ta, onAfter = null) {
  if (e.isComposing || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
  const s = ta.selectionStart, end = ta.selectionEnd;
  if (s !== end) return false;
  const v = ta.value;
  const ls = v.lastIndexOf('\n', s - 1) + 1;
  const beforeCursor = v.slice(ls, s);
  const restOfLineEnd = v.indexOf('\n', s);
  const restOfLine = restOfLineEnd === -1 ? v.slice(s) : v.slice(s, restOfLineEnd);

  // 任务清单: - [ ] / - [x]
  let m = beforeCursor.match(/^(\s*)([-*+])\s+\[[ xX]\]\s*(.*)$/);
  if (m) {
    e.preventDefault();
    if (!m[3] && !restOfLine.trim()) {
      mdEditorReplaceRange(ta, ls, s, '', ls, ls, onAfter);
    } else {
      const next = `\n${m[1]}${m[2]} [ ] `;
      mdEditorReplaceRange(ta, s, s, next, s + next.length, s + next.length, onAfter);
    }
    return true;
  }
  // 无序列表: - / * / +
  m = beforeCursor.match(/^(\s*)([-*+])\s+(.*)$/);
  if (m) {
    e.preventDefault();
    if (!m[3] && !restOfLine.trim()) {
      mdEditorReplaceRange(ta, ls, s, '', ls, ls, onAfter);
    } else {
      const next = `\n${m[1]}${m[2]} `;
      mdEditorReplaceRange(ta, s, s, next, s + next.length, s + next.length, onAfter);
    }
    return true;
  }
  // 有序列表: 1. / 2)
  m = beforeCursor.match(/^(\s*)(\d+)([.)])\s+(.*)$/);
  if (m) {
    e.preventDefault();
    if (!m[4] && !restOfLine.trim()) {
      mdEditorReplaceRange(ta, ls, s, '', ls, ls, onAfter);
    } else {
      const next = `\n${m[1]}${Number(m[2]) + 1}${m[3]} `;
      mdEditorReplaceRange(ta, s, s, next, s + next.length, s + next.length, onAfter);
    }
    return true;
  }
  // 引用块: >
  const qm = beforeCursor.match(/^(\s*>\s?)(.*)$/);
  if (qm) {
    e.preventDefault();
    if (!qm[2] && !restOfLine.trim()) {
      mdEditorReplaceRange(ta, ls, s, '', ls, ls, onAfter);
    } else {
      const next = `\n${qm[1]}`;
      mdEditorReplaceRange(ta, s, s, next, s + next.length, s + next.length, onAfter);
    }
    return true;
  }
  return false;
}

function mdEditorHandleKeydown(e, ta, onAfter = null) {
  if (!ta) return;
  const mod = e.ctrlKey || e.metaKey;
  const k = (e.key || '').toLowerCase();

  if (mod && !e.shiftKey && !e.altKey) {
    if (k === 'b') { e.preventDefault(); mdEditorWrapSel(ta, '**', '**', '加粗文字', onAfter); return; }
    if (k === 'i') { e.preventDefault(); mdEditorWrapSel(ta, '*', '*', '斜体文字', onAfter); return; }
    if (k === 'h') { e.preventDefault(); mdEditorWrapSel(ta, '==', '==', '重点高亮', onAfter); return; }
    if (k === 'e') { e.preventDefault(); mdEditorWrapSel(ta, '`', '`', '代码', onAfter); return; }
    if (k === 'k') {
      e.preventDefault();
      const linkBtn = document.getElementById(ta.id === 'pol-analysis' ? 'pol-note-link-btn' : 'rec-note-link-btn');
      if (linkBtn) mdOpenToolbarPopover(ta.id, 'link', linkBtn);
      else mdEditorWrapSel(ta, '[', '](https://)', '链接文字', onAfter);
      return;
    }
    if (k === 'm') { e.preventDefault(); mdEditorWrapSel(ta, '$', '$', 'x^2', onAfter); return; }
    if (['1', '2', '3', '4'].includes(k)) {
      e.preventDefault();
      mdToggleHeading(ta.id, Number(k));
      return;
    }
    if (k === 'enter' && !e.isComposing) {
      const cfg = mdGetConfig(ta.id);
      if (cfg && typeof cfg.onSaveModal === 'function') {
        e.preventDefault();
        cfg.onSaveModal();
        return;
      }
    }
  }
  if (mod && e.shiftKey && !e.altKey) {
    if (k === 's') { e.preventDefault(); mdEditorWrapSel(ta, '~~', '~~', '删除文字', onAfter); return; }
    if (k === 'c') { e.preventDefault(); mdInsertCodeBlock(ta.id, ''); return; }
    if (k === 'm' && typeof openMathStudio === 'function') {
      e.preventDefault();
      openMathStudio(ta.id, 'formula');
      return;
    }
    if (k === 'x' && typeof openMathStudio === 'function') {
      e.preventDefault();
      openMathStudio(ta.id, 'matrix');
      return;
    }
  }
  if (e.key === 'Tab') {
    e.preventDefault();
    mdEditorHandleIndent(ta, e.shiftKey, onAfter);
    return;
  }
  if (e.key === 'Enter') {
    if (mdEditorHandleSmartEnter(e, ta, onAfter)) return;
  }
  // 选中文字时按 $ / * / ` / = / ~ 自动成对包裹
  if (!mod && !e.altKey && ta.selectionStart !== ta.selectionEnd) {
    if (e.key === '$' || e.key === '*' || e.key === '`') {
      e.preventDefault();
      mdEditorWrapSel(ta, e.key, e.key, '', onAfter);
      return;
    }
    if (e.key === '=') {
      e.preventDefault();
      mdEditorWrapSel(ta, '==', '==', '', onAfter);
      return;
    }
    if (e.key === '~') {
      e.preventDefault();
      mdEditorWrapSel(ta, '~~', '~~', '', onAfter);
    }
  }
}

let recMetaCollapsedBeforeFullscreen = false;
function toggleModalEditorFullscreen(panelId, btnId, forceState = null) {
  const panel = document.getElementById(panelId);
  if (!panel) return;
  const wasFull = panel.classList.contains('md-fullscreen');
  const next = typeof forceState === 'boolean' ? forceState : !wasFull;
  panel.classList.toggle('md-fullscreen', next);
  const btn = document.getElementById(btnId);
  if (btn) {
    btn.classList.toggle('md-tab-active', next);
    btn.textContent = next ? '🗗 还原' : '⛶ 放大';
    btn.title = next ? '还原默认弹窗大小' : '放大写作空间';
  }
  if (panelId === 'recordModalPanel') {
    const wrap = document.getElementById('rec-meta-wrap');
    if (next && !wasFull) {
      recMetaCollapsedBeforeFullscreen = wrap ? wrap.classList.contains('hidden') : false;
      toggleRecordMetaCollapsed(true);
    } else if (!next && wasFull) {
      toggleRecordMetaCollapsed(recMetaCollapsedBeforeFullscreen);
    }
  }
}

function recNoteWrapSel(before, after, placeholder) {
  mdEditorWrapSel(document.getElementById('rec-note'), before, after, placeholder, recNoteLivePreview);
}

function recNoteInsert(text) {
  mdEditorInsert(document.getElementById('rec-note'), text, recNoteLivePreview);
}

function recNotePrefixLines(prefix, autoNum) {
  mdEditorPrefixLines(document.getElementById('rec-note'), prefix, autoNum, recNoteLivePreview);
}

function recNoteKeydown(e) {
  mdEditorHandleKeydown(e, document.getElementById('rec-note'), recNoteLivePreview);
}
