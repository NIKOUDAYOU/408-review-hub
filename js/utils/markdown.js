// Markdown 渲染、图片资产占位与 KaTeX 公式
// 由 408_v4.html 拆分而来：普通 <script> 加载（兼容 file:// 打开），函数与变量为全局共享

// 全局内存 ObjectURL 缓存（由 record-note.js / politics.js 共用）
window.mdAssetUrlCache = window.mdAssetUrlCache || {};

// ===================== Markdown 渲染（备注 / 反思 / 解析专用） =====================
function sanitizeMdHref(href) {
  const raw = String(href || '').trim();
  if (!raw) return '';
  if (/^\s*(javascript|vbscript|data)\s*:/i.test(raw)) return '';
  return raw;
}

function sanitizeMdImageSrc(src) {
  const raw = String(src || '').trim();
  if (!raw) return null;
  const assetMatch = raw.match(/^asset:([a-zA-Z0-9._-]+)$/);
  if (assetMatch) {
    return { kind: 'asset', id: assetMatch[1] };
  }
  if (/^https?:\/\/[^\s<>"]+$/i.test(raw)) {
    return { kind: 'url', src: raw };
  }
  const compactData = raw.replace(/\s+/g, '');
  if (/^data:image\/(?:png|jpe?g|gif|webp|bmp|avif);base64,[A-Za-z0-9+/=]+$/i.test(compactData)) {
    return { kind: 'url', src: compactData };
  }
  return null;
}

function parseMdImageToken(rawAlt, rawTarget, rawTitle) {
  let alt = String(rawAlt || '');
  let width = 0;
  let height = 0;
  const sizeMatch = alt.match(/^(.*?)\|(\d{2,4})(?:x(\d{2,4}))?\s*$/);
  if (sizeMatch) {
    alt = sizeMatch[1];
    width = Math.min(2000, Math.max(40, parseInt(sizeMatch[2], 10) || 0));
    height = sizeMatch[3] ? Math.min(2000, Math.max(40, parseInt(sizeMatch[3], 10) || 0)) : 0;
  }
  return {
    alt: alt.trim(),
    width,
    height,
    srcInfo: sanitizeMdImageSrc(rawTarget),
    title: String(rawTitle || '').trim()
  };
}

function renderMdImageHtml(item, standalone = false) {
  if (!item || !item.srcInfo) {
    return `<span class="text-xs text-rose-500">[已拦截不安全图片: ${escapeHtml((item && item.alt) || '')}]</span>`;
  }
  const alt = item.alt || '';
  const escAlt = escapeHtml(alt || '图片');
  const titleAttr = item.title ? ` title="${escapeHtml(item.title)}"` : '';
  const styleParts = [];
  if (item.width > 0) styleParts.push(`width:${item.width}px`);
  if (item.height > 0) styleParts.push(`height:${item.height}px`);
  const styleAttr = styleParts.length ? ` style="${styleParts.join(';')}"` : '';

  let imgHtml = '';
  if (item.srcInfo.kind === 'asset') {
    const escId = escapeHtml(item.srcInfo.id);
    imgHtml = `<img class="md-img" data-md-asset="${escId}" alt="${escAlt}"${titleAttr}${styleAttr} loading="lazy" decoding="async" onclick="mdHandleImageClick(event, this)" />`;
  } else {
    imgHtml = `<img class="md-img" src="${escapeHtml(item.srcInfo.src)}" alt="${escAlt}"${titleAttr}${styleAttr} loading="lazy" decoding="async" onclick="mdHandleImageClick(event, this)" />`;
  }

  if (!standalone) return imgHtml;
  const showCap = Boolean(alt && !['截图', '图片', 'image', 'screenshot'].includes(alt.toLowerCase()));
  return `<figure class="md-figure">${imgHtml}${showCap ? `<figcaption class="md-figcaption">${escapeHtml(alt)}</figcaption>` : ''}</figure>`;
}

// 行内语法：输入已 escapeHtml（含占位符 ⟦ICn⟧ / ⟦Mn⟧ / ⟦IMGn⟧ / ⟦LKn⟧），输出安全 HTML
function mdInline(s) {
  let res = String(s || '')
    .replace(/==([^=\n]+)==/g, '<mark class="md-mark">$1</mark>')
    .replace(/\*\*\*([^*\n]+?)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w\n])__([^_\n]+?)__(?=[^\w\n]|$)/g, '$1<strong>$2</strong>')
    .replace(/(^|[^*\n])\*([^*\n]+?)\*/g, '$1<em>$2</em>')
    .replace(/(^|[^_\w\n])_([^_\n]+?)_(?=[^_\w\n]|$)/g, '$1<em>$2</em>')
    .replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');

  // 裸链接自动识别（跳过占位符 ⟦...⟧ 与已转义标签）
  res = res.replace(/(^|[\s(>：:，、])(https?:\/\/[^\s<>"'⟦]+)/g, (m, pre, url) => {
    let clean = url;
    let tail = '';
    while (/[.,;:!?)\]}>。，、；：！？）】》」』]$/.test(clean)) {
      if (clean.endsWith(')') && (clean.match(/\(/g) || []).length >= (clean.match(/\)/g) || []).length) {
        break;
      }
      tail = clean.slice(-1) + tail;
      clean = clean.slice(0, -1);
    }
    const safe = sanitizeMdHref(clean);
    if (!safe) return m;
    return `${pre}<a href="${safe}" target="_blank" rel="noopener noreferrer">${clean}</a>${tail}`;
  });
  return res;
}

// 提示框 / 避坑框映射
const MD_CALLOUT_MAP = {
  TIP: { cls: 'tip', icon: '💡', title: '思路提示' },
  WARN: { cls: 'warn', icon: '⚠️', title: '易错避坑' },
  WARNING: { cls: 'warn', icon: '⚠️', title: '易错避坑' },
  PITFALL: { cls: 'warn', icon: '⚠️', title: '易错避坑' },
  KEY: { cls: 'key', icon: '📌', title: '核心结论' },
  NOTE: { cls: 'note', icon: '📝', title: '补充说明' }
};

// 块级解析：标题 / 列表(含任务清单) / 引用(含嵌套与提示框) / 代码块 / 独立公式 / 独立图片 / 表格 / 分隔线 / 段落
function mdRender(src, mathStoreRef = [], depth = 0) {
  if (depth > 8) return `<p class="md-p">${mdInline(src)}</p>`;
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  const listStack = [];
  const liOpenStack = []; // 与 listStack 平行：每层列表是否有未闭合 <li>
  const closeLists = (to = 0) => {
    while (liOpenStack.length > to) {
      if (liOpenStack.pop()) out.push('</li>');
      out.push(listStack.pop() === 'ol' ? '</ol>' : '</ul>');
    }
  };
  const splitRow = (row) => row
    .replace(/\\\|/g, '⟦PIPE⟧')
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map(c => c.replace(/⟦PIPE⟧/g, '|').trim());
  const formatCell = (cell) => mdInline(cell).replace(/&lt;br\s*\/?&gt;/gi, '<br>');
  const isStandaloneCodeBlock = (ln) => /^\s*⟦CB\d+⟧\s*$/.test(ln);
  const isStandaloneDisplayMath = (ln) => {
    const m = ln.trim().match(/^⟦M(\d+)⟧$/);
    return Boolean(m && mathStoreRef[+m[1]] && mathStoreRef[+m[1]].display);
  };
  const isStandaloneImageLine = (ln) => /^\s*(?:⟦IMG\d+⟧\s*)+$/.test(ln);
  const isTableHeader = (idx) => {
    if (idx + 1 >= lines.length) return false;
    const cur = lines[idx];
    const next = lines[idx + 1];
    return cur.includes('|') && /-\s*\|/.test(next) && /^\s*\|?[\s:|-]+$/.test(next);
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // 独立代码块占位符 ⟦CBn⟧
    if (isStandaloneCodeBlock(line)) {
      closeLists();
      out.push(line.trim());
      i++;
      continue;
    }
    // 独立公式块占位符 ⟦Mn⟧（display: true）
    if (isStandaloneDisplayMath(line)) {
      closeLists();
      out.push(`<div class="md-math-block">${line.trim()}</div>`);
      i++;
      continue;
    }
    // 独立图片行（仅由 ⟦IMGn⟧ 组成）
    if (isStandaloneImageLine(line)) {
      closeLists();
      const tokens = line.trim().match(/⟦IMG\d+⟧/g) || [];
      if (tokens.length === 1) {
        out.push(`<div class="md-img-block">${tokens[0].replace('⟦IMG', '⟦IMGB')}</div>`);
      } else {
        out.push(`<div class="md-img-row">${tokens.join('')}</div>`);
      }
      i++;
      continue;
    }
    // 兼容未闭合的围栏代码块 ```
    if (/^\s*```/.test(line)) {
      closeLists();
      const lang = line.replace(/^\s*```/, '').trim().split(/\s+/)[0].slice(0, 24);
      const buf = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) { buf.push(lines[i]); i++; }
      i++;
      out.push(
        `<div class="md-code-block">` +
          `<div class="md-code-head">` +
            `<span class="md-code-lang">${lang ? lang.toUpperCase() : 'CODE'}</span>` +
            `<button type="button" class="md-code-copy" onclick="mdCopyCodeBlock(event, this)" title="复制代码">📋 复制</button>` +
          `</div>` +
          `<pre class="md-pre"><code>${buf.join('\n')}</code></pre>` +
        `</div>`
      );
      continue;
    }
    // 空行
    if (!line.trim()) { closeLists(); i++; continue; }
    // 标题
    const h = line.match(/^(#{1,6})\s+(.+)$/);
    if (h) {
      closeLists();
      const lv = h[1].length;
      out.push(`<h${lv} class="md-h md-h${lv}">${mdInline(h[2])}</h${lv}>`);
      i++; continue;
    }
    // 分隔线 --- / *** / ___
    if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) { closeLists(); out.push('<hr class="md-hr">'); i++; continue; }
    // 引用 > （支持 > [!TIP] / > [!WARN] / > [!KEY] / > [!NOTE] 及嵌套列表/多段正文）
    if (/^\s*&gt;/.test(line)) {
      closeLists();
      const buf = [];
      while (i < lines.length && /^\s*&gt;\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*&gt;\s?/, ''));
        i++;
      }
      const calloutMatch = buf[0] && buf[0].match(/^\[!(TIP|WARN|WARNING|KEY|NOTE|PITFALL)\](?:\s+(.*))?$/i);
      if (calloutMatch) {
        const meta = MD_CALLOUT_MAP[calloutMatch[1].toUpperCase()] || MD_CALLOUT_MAP.NOTE;
        const customTitle = (calloutMatch[2] || '').trim();
        const titleHtml = customTitle ? mdInline(customTitle) : meta.title;
        const bodyRaw = buf.slice(1).join('\n').trim();
        const bodyHtml = bodyRaw ? mdRender(bodyRaw, mathStoreRef, depth + 1) : '';
        out.push(
          `<blockquote class="md-quote md-callout md-callout-${meta.cls}">` +
            `<div class="md-callout-title">${meta.icon} ${titleHtml}</div>` +
            bodyHtml +
          `</blockquote>`
        );
      } else {
        const innerHtml = mdRender(buf.join('\n'), mathStoreRef, depth + 1);
        out.push(`<blockquote class="md-quote">${innerHtml}</blockquote>`);
      }
      continue;
    }
    // 表格（当前行含 |，下一行为 |:---:| 形式分隔行）
    if (isTableHeader(i)) {
      closeLists();
      const header = splitRow(line);
      const aligns = splitRow(lines[i + 1]).map(c =>
        c.startsWith(':') && c.endsWith(':') ? 'center' : (c.endsWith(':') ? 'right' : ''));
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) { rows.push(splitRow(lines[i])); i++; }
      const alignAttr = (idx) => aligns[idx] ? ` style="text-align:${aligns[idx]}"` : '';
      out.push(
        `<div class="md-table-wrap"><table class="md-table"><thead><tr>${header.map((c, idx) => `<th${alignAttr(idx)}>${formatCell(c)}</th>`).join('')}</tr></thead><tbody>${
          rows.map(r => `<tr>${header.map((_, idx) => `<td${alignAttr(idx)}>${formatCell(r[idx] || '')}</td>`).join('')}</tr>`).join('')
        }</tbody></table></div>`);
      continue;
    }
    // 列表项（2 空格 = 一层嵌套，支持任务清单 - [ ] / - [x]）
    const li = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.+)$/);
    if (li) {
      const level = Math.floor(li[1].replace(/\t/g, '  ').length / 2);
      const want = /\d/.test(li[2][0]) ? 'ol' : 'ul';
      if (listStack.length > level + 1) closeLists(level + 1);
      if (listStack.length === level + 1 && listStack[listStack.length - 1] !== want) closeLists(level);
      while (listStack.length < level + 1) {
        const t = listStack.length === level ? want : 'ul';
        out.push(`<${t} class="md-list">`);
        listStack.push(t);
        liOpenStack.push(false);
      }
      if (liOpenStack[liOpenStack.length - 1]) out.push('</li>'); // 同级新条目：闭合上一条
      const task = li[3].match(/^\[([ xX])\]\s*(.*)$/);
      if (task) {
        const checked = task[1].toLowerCase() === 'x';
        out.push(`<li class="md-task ${checked ? 'md-task-done' : ''}"><span class="md-task-box" aria-hidden="true">${checked ? '✓' : ''}</span><span class="md-task-text">${mdInline(task[2])}</span>`);
      } else {
        out.push(`<li>${mdInline(li[3])}`);
      }
      liOpenStack[liOpenStack.length - 1] = true;
      i++; continue;
    }
    // 段落：连续非空行合并，单换行转 <br>（兼容旧纯文本备注的换行习惯）
    closeLists();
    const buf = [line];
    i++;
    while (i < lines.length && lines[i].trim() &&
      !isStandaloneCodeBlock(lines[i]) &&
      !isStandaloneDisplayMath(lines[i]) &&
      !isStandaloneImageLine(lines[i]) &&
      !isTableHeader(i) &&
      !/^\s*(#{1,6}\s|```|&gt;|([-*+]|\d+[.)])\s)/.test(lines[i]) &&
      !/^\s*([-*_])\s*(\1\s*){2,}$/.test(lines[i])) {
      buf.push(lines[i]); i++;
    }
    out.push(`<p class="md-p">${buf.map(mdInline).join('<br>')}</p>`);
  }
  closeLists();
  return out.join('');
}

// 公共入口：保护代码 → 保护 \$ 与公式 → 保护图片与链接 → 转义 HTML → 渲染 Markdown → 还原占位符
const MD_CACHE_MAX = 400;
const mdRenderCache = new Map();

function renderMarkdown(text) {
  const raw = String(text || '');
  if (!raw) return '';
  if (mdRenderCache.has(raw)) {
    const cached = mdRenderCache.get(raw);
    mdRenderCache.delete(raw);
    mdRenderCache.set(raw, cached);
    return cached;
  }

  const mathStore = [];
  const codeBlocks = [];
  const inlineCodes = [];
  const imageStore = [];
  const linkStore = [];

  let masked = raw.replace(/\r\n?/g, '\n');

  // 1. 提取围栏代码块 ```lang...```，避免内部 $ / ** / # / ![]() 被误解析
  masked = masked.replace(/^[ \t]*```([^\n]*)\n([\s\S]*?)^[ \t]*```[ \t]*$/gm, (m, info, code) => {
    const lang = String(info || '').trim().split(/\s+/)[0].slice(0, 24);
    codeBlocks.push({ lang, code: code.replace(/\n$/, '') });
    return `\n⟦CB${codeBlocks.length - 1}⟧\n`;
  });

  // 2. 提取行内代码 ``...`` 与 `...`
  masked = masked
    .replace(/``([^\n]+?)``/g, (m, code) => {
      inlineCodes.push(code.trim());
      return `⟦IC${inlineCodes.length - 1}⟧`;
    })
    .replace(/`([^`\n]+)`/g, (m, code) => {
      inlineCodes.push(code);
      return `⟦IC${inlineCodes.length - 1}⟧`;
    });

  // 3. 保护转义美元符号 \$
  masked = masked.replace(/\\\$/g, '⟦DOLLAR⟧');

  // 4. 提取公式：$$...$$ / \[...\]（块级，可跨行）与 $...$ / \(...\)（行内，不跨行）
  masked = masked
    .replace(/\$\$([\s\S]+?)\$\$/g, m => { mathStore.push({ tex: m, display: true }); return `⟦M${mathStore.length - 1}⟧`; })
    .replace(/\\\[([\s\S]+?)\\\]/g, m => { mathStore.push({ tex: m, display: true }); return `⟦M${mathStore.length - 1}⟧`; })
    .replace(/\$([^\$\n]+?)\$/g, m => { mathStore.push({ tex: m, display: false }); return `⟦M${mathStore.length - 1}⟧`; })
    .replace(/\\\(([^\n]+?)\\\)/g, m => { mathStore.push({ tex: m, display: false }); return `⟦M${mathStore.length - 1}⟧`; });

  // 5. 提取 Markdown 图片 ![alt](url "title")（必须在链接之前，避免 []() 误劫持 ![]()）
  masked = masked.replace(/!\[([^\]\n]*)\]\(\s*([^()\s]+(?:\([^()\s]*\)[^()\s]*)*)(?:\s+(?:"([^"\n]*)"|'([^'\n]*)'))?\s*\)/g,
    (m, alt, url, t1, t2) => {
      imageStore.push(parseMdImageToken(alt, url, t1 || t2 || ''));
      return `⟦IMG${imageStore.length - 1}⟧`;
    });

  // 6. 提取 Markdown 链接 [text](url "title")（避免 URL 中下划线/星号被 mdInline 误解析）
  masked = masked.replace(/\[([^\]\n]+)\]\(\s*([^()\s]+(?:\([^()\s]*\)[^()\s]*)*)(?:\s+(?:"([^"\n]*)"|'([^'\n]*)'))?\s*\)/g,
    (m, txt, url, t1, t2) => {
      linkStore.push({ text: txt, href: url, title: t1 || t2 || '' });
      return `⟦LK${linkStore.length - 1}⟧`;
    });

  const escaped = escapeHtml(masked).trim();
  if (!escaped) {
    if (mdRenderCache.size >= MD_CACHE_MAX) {
      mdRenderCache.delete(mdRenderCache.keys().next().value);
    }
    mdRenderCache.set(raw, '');
    return '';
  }
  const html = mdRender(escaped, mathStore);

  // 7. 还原链接、图片、公式、行内代码、代码块与字面美元符号
  const restorePlaceholders = (str) => str
    .replace(/⟦LK(\d+)⟧/g, (m, idx) => {
      const item = linkStore[+idx];
      if (!item) return '';
      const inner = restorePlaceholders(mdInline(escapeHtml(item.text)));
      const safeHref = sanitizeMdHref(item.href);
      if (!safeHref) return inner;
      const titleAttr = item.title ? ` title="${escapeHtml(item.title)}"` : '';
      return `<a href="${escapeHtml(safeHref)}"${titleAttr} target="_blank" rel="noopener noreferrer">${inner}</a>`;
    })
    .replace(/⟦IMGB(\d+)⟧/g, (m, idx) => renderMdImageHtml(imageStore[+idx], true))
    .replace(/⟦IMG(\d+)⟧/g, (m, idx) => renderMdImageHtml(imageStore[+idx], false))
    .replace(/⟦M(\d+)⟧/g, (m, idx) => {
      const item = mathStore[+idx];
      if (!item) return '';
      const esc = escapeHtml(item.tex);
      return item.display ? `<span class="md-math-display">${esc}</span>` : esc;
    })
    .replace(/⟦IC(\d+)⟧/g, (m, idx) => `<code class="md-code">${escapeHtml(inlineCodes[+idx] || '')}</code>`)
    .replace(/⟦CB(\d+)⟧/g, (m, idx) => {
      const cb = codeBlocks[+idx] || { lang: '', code: '' };
      const langLabel = cb.lang ? escapeHtml(cb.lang.toUpperCase()) : 'CODE';
      return (
        `<div class="md-code-block">` +
          `<div class="md-code-head">` +
            `<span class="md-code-lang">${langLabel}</span>` +
            `<button type="button" class="md-code-copy" onclick="mdCopyCodeBlock(event, this)" title="复制代码">📋 复制</button>` +
          `</div>` +
          `<pre class="md-pre"><code>${escapeHtml(cb.code || '')}</code></pre>` +
        `</div>`
      );
    })
    .replace(/⟦DOLLAR⟧/g, '<span class="md-dollar">$</span>');

  const result = restorePlaceholders(html);

  if (mdRenderCache.size >= MD_CACHE_MAX) {
    mdRenderCache.delete(mdRenderCache.keys().next().value);
  }
  mdRenderCache.set(raw, result);
  return result;
}

// 点击代码块复制按钮
function mdCopyCodeBlock(e, btn) {
  if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
  const block = btn && btn.closest ? btn.closest('.md-code-block') : null;
  const codeEl = block ? block.querySelector('pre code') : null;
  if (!codeEl) return;
  const text = codeEl.textContent || '';
  const markCopied = () => {
    const prev = btn.textContent;
    btn.textContent = '✓ 已复制';
    btn.classList.add('is-copied');
    setTimeout(() => {
      btn.textContent = prev || '📋 复制';
      btn.classList.remove('is-copied');
    }, 1500);
  };
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(text).then(markCopied).catch(() => {
      fallbackCopyText(text, markCopied);
    });
  } else {
    fallbackCopyText(text, markCopied);
  }
}

function fallbackCopyText(text, onDone) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    if (typeof onDone === 'function') onDone();
  } catch {}
}

// 点击 Markdown 渲染出的图片：默认弹出全屏灯箱查看大图
function mdHandleImageClick(e, imgEl) {
  if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
  if (!imgEl) return;
  const assetId = imgEl.getAttribute('data-md-asset');
  const src = imgEl.getAttribute('src') || '';
  const alt = imgEl.getAttribute('alt') || '';
  if (typeof openImageLightbox === 'function') {
    openImageLightbox(assetId || src, alt);
  } else if (assetId && typeof openPoliticsLightbox === 'function') {
    openPoliticsLightbox(assetId);
  }
}

// 异步水合容器内的 Markdown 本地图片资产 (img[data-md-asset])
const mdAssetPendingMap = {};
async function resolveMdAssetUrl(assetId) {
  if (!assetId) return '';
  if (window.mdAssetUrlCache[assetId]) return window.mdAssetUrlCache[assetId];
  if (typeof loadAssetObjectUrl === 'function') {
    return loadAssetObjectUrl(assetId);
  }
  if (mdAssetPendingMap[assetId]) return mdAssetPendingMap[assetId];
  const p = (async () => {
    try {
      let asset = typeof idbGetAsset === 'function' ? await idbGetAsset(assetId) : null;
      if (!asset && typeof dirHandle !== 'undefined' && dirHandle && typeof readAssetFromBoundDir === 'function') {
        asset = await readAssetFromBoundDir(assetId);
        if (asset && asset.blob && typeof idbPutAsset === 'function') await idbPutAsset(asset);
      }
      if (!asset || !asset.blob) return '';
      const url = URL.createObjectURL(asset.blob);
      window.mdAssetUrlCache[assetId] = url;
      return url;
    } finally {
      delete mdAssetPendingMap[assetId];
    }
  })();
  mdAssetPendingMap[assetId] = p;
  return p;
}

async function hydrateMarkdownImages(root) {
  if (!root || !root.querySelectorAll) return;
  const imgs = root.querySelectorAll('img[data-md-asset]');
  if (!imgs.length) return;

  const refreshOverflow = () => {
    if (typeof markNoteOverflows === 'function') markNoteOverflows(root);
    if (typeof schedulePoliticsStageLayout === 'function' && root.id === 'records-container-politics') {
      schedulePoliticsStageLayout(root);
    }
  };

  const pendingById = new Map();
  let syncUpdated = false;
  for (let i = 0; i < imgs.length; i++) {
    const img = imgs[i];
    const id = img.getAttribute('data-md-asset');
    if (!id) continue;
    const cached = window.mdAssetUrlCache[id];
    if (cached) {
      if (img.getAttribute('src') !== cached) {
        img.onload = refreshOverflow;
        img.src = cached;
        img.dataset.mdHydrated = '1';
        img.classList.remove('md-img-missing');
        syncUpdated = true;
      }
      continue;
    }
    if (img.dataset.mdHydrated === '1' && img.getAttribute('src')) continue;
    let arr = pendingById.get(id);
    if (!arr) {
      arr = [];
      pendingById.set(id, arr);
    }
    arr.push(img);
  }

  if (syncUpdated) refreshOverflow();
  if (!pendingById.size) return;

  await Promise.all([...pendingById.entries()].map(async ([id, els]) => {
    const url = await resolveMdAssetUrl(id);
    for (let i = 0; i < els.length; i++) {
      const img = els[i];
      if (url) {
        img.onload = refreshOverflow;
        img.dataset.mdHydrated = '1';
        img.classList.remove('md-img-missing');
        img.src = url;
      } else {
        img.alt = `图片未在本地找到 (${id})`;
        img.classList.add('md-img-missing');
      }
    }
  }));

  refreshOverflow();
}

// KaTeX 扫描选项
const KATEX_OPTS = {
  delimiters: [
    { left: '$$', right: '$$', display: true },
    { left: '\\[', right: '\\]', display: true },
    { left: '$', right: '$', display: false },
    { left: '\\(', right: '\\)', display: false }
  ],
  ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code'],
  throwOnError: false
};
const HAS_MATH_RE = /\$|\\\(|\\\[/;

// 对单个已注入 DOM 的 Markdown 容器渲染公式（仅扫描含公式定界符的 .md-body，避免无差别全容器遍历）
function renderMathIn(el) {
  if (!el || !window.renderMathInElement) return;
  try {
    if (el.classList && el.classList.contains('md-body')) {
      if (HAS_MATH_RE.test(el.textContent || '')) {
        window.renderMathInElement(el, KATEX_OPTS);
      }
      return;
    }
    const bodies = el.querySelectorAll ? el.querySelectorAll('.md-body') : [];
    if (bodies.length > 0) {
      bodies.forEach(b => {
        if (HAS_MATH_RE.test(b.textContent || '')) {
          window.renderMathInElement(b, KATEX_OPTS);
        }
      });
    } else if (HAS_MATH_RE.test(el.textContent || '')) {
      window.renderMathInElement(el, KATEX_OPTS);
    }
  } catch (e) { /* 降级：保留原文 */ }
}

// 直接将一段 LaTeX 渲染到预览容器（供公式编辑器 / 矩阵生成器 / 符号速查使用）
function renderTexToEl(el, tex, displayMode = true) {
  if (!el) return { ok: false, error: 'missing target' };
  const raw = String(tex || '').trim();
  if (!raw) {
    el.innerHTML = '<span class="text-xs text-slate-400 italic">（输入或点击上方模板，此处实时渲染预览）</span>';
    return { ok: true, empty: true };
  }
  if (window.katex && typeof window.katex.render === 'function') {
    try {
      window.katex.render(raw, el, { displayMode, throwOnError: true, strict: 'ignore' });
      return { ok: true };
    } catch (err) {
      // 语法未输完时用 throwOnError:false 做温和渲染，并返回错误提示
      try {
        window.katex.render(raw, el, { displayMode, throwOnError: false, strict: 'ignore' });
      } catch (_) {
        el.textContent = raw;
      }
      return { ok: false, error: err && err.message ? err.message : '公式语法尚未完整' };
    }
  }
  el.textContent = displayMode ? `$$${raw}$$` : `$${raw}$`;
  return { ok: true, fallback: true };
}

// KaTeX 加载完成后仅补渲染当前可见标签页与已打开弹窗（避免扫描隐藏标签页）
window.renderMathAll = function () {
  if (!window.renderMathInElement) return;
  const activeSec = document.querySelector('.view-section.active');
  if (activeSec) {
    renderMathIn(activeSec);
    if (typeof markNoteOverflows === 'function') markNoteOverflows(activeSec);
  }
  document.querySelectorAll('.modal-backdrop.open').forEach(modal => renderMathIn(modal));
};
