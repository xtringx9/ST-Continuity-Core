// src/services/image/extraInlineImageRenderer.js
// 番外文章（图文阅读器「番外」& 生成内容总览）行内配图卡片渲染与交互控制器。
// 与 ST 宿主页 inlineImageRenderer 复用同一套 ccore-host-ui.css / inline-image-cards.css / FontAwesome 图标（零 backdrop-filter）。

import configManager from '../../singleton/configManager.js';
import { toFetchUrl, uploadImage, generateImageId, IMAGE_FOLDERS } from '../../shared/imageBridge.js';
import { getCurrentChatDetails } from '../../../../../../../script.js';
import { recordIndexedImage, getIndexedImagePresetId } from '../../singleton/imageIndexStore.js';
import { openImageTransformDialog } from '../../shared/ImageTransformDialog.js';
import { ensureUnifiedLightboxCss, downloadLightboxImageResource } from '../../shared/imageLightboxUtils.js';
import { resolvePresetDisplayLabel } from './presetResolver.js';
import {
    extractDomParagraphs,
    locateAnchorInParagraphs,
} from './paragraphAnchor.js';
import {
    switchExtraSlotActiveImage,
    appendImageToExtraSlot,
    updateSlotInExtraPlan,
} from './extraImageStore.js';
import {
    getExtraSlotRuntimeState,
    abortExtraSlotGeneration,
    generateExtraSlotImage,
    deleteExtraSlotSingleImage,
} from './extraImageService.js';
import { IMAGE_SLOT_STATE_EVENT } from './slotImageService.js';
import {
    isCcoreImageFavorited,
    toggleCcoreImageFavorite,
} from './imageFavoriteBridge.js';
import { ensureInlineImageCss, openImageSlotEditor } from '../../ui/imageSlotEditorModal.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';

const EXTRA_IMG_CARD_ATTR = 'data-ccore-extra-img-card';
const INLINE_IMG_CARD_ATTR = 'data-ccore-inline-image';
const FA_CLONE_ATTR = 'data-ccore-fa-clone';
const replacedImageVersions = new Map();

function getExtraImageUrl(rawPath) {
    const base = toFetchUrl(rawPath);
    if (!base) return base;
    const key = String(rawPath ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
    const v = replacedImageVersions.get(key);
    if (!v) return base;
    return `${base}${base.includes('?') ? '&' : '?'}v=${encodeURIComponent(v)}`;
}

function getExtraPresetLabel(presetId) {
    return resolvePresetDisplayLabel(presetId);
}

function supportsHoverFine() {
    return typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function syncDisplaySize(doc) {
    if (!doc?.documentElement) return;
    const disp = configManager.getImageConfig()?.display || {};
    const sizeMode = disp.sizeMode === 'percent' ? 'percent' : 'maxHeight';
    const maxHeight = Math.max(120, Math.min(2000, Math.round(Number(disp.maxHeight) || 520)));
    const widthPercent = Math.max(15, Math.min(100, Math.round(Number(disp.widthPercent) || 60)));
    doc.documentElement.setAttribute('data-ccore-img-size-mode', sizeMode);
    doc.documentElement.style.setProperty('--ccore-img-max-height', `${maxHeight}px`);
    doc.documentElement.style.setProperty('--ccore-img-width-percent', `${widthPercent}%`);
}

const EXTRA_FA_STYLE_ID = 'ccore-extra-fa-style';

function extractFontAwesomeFontFaces() {
    if (typeof document === 'undefined') return [];
    const faces = [];
    const seen = new Set();
    const sheets = Array.from(document.styleSheets || []);
    for (const sheet of sheets) {
        let rules;
        try {
            rules = sheet.cssRules;
        } catch {
            continue;
        }
        if (!rules) continue;
        const baseHref = sheet.href || document.baseURI;
        for (let i = 0; i < rules.length; i++) {
            const rule = rules[i];
            if (!rule || rule.type !== 5) continue; // CSSFontFaceRule
            const text = rule.cssText || '';
            if (!/font\s*awesome/i.test(text)) continue;
            // 将相对 url(...) 转为基于所属 stylesheet 的绝对 URL，避免在 iframe 内解析失败
            const rewritten = text.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote, rawUrl) => {
                const u = String(rawUrl || '').trim();
                if (!u || /^data:|^blob:|^https?:|^\//i.test(u)) return full;
                try {
                    const abs = new URL(u, baseHref).href;
                    return `url(${quote || '"'}${abs}${quote || '"'})`;
                } catch {
                    return full;
                }
            });
            if (!seen.has(rewritten)) {
                seen.add(rewritten);
                faces.push(rewritten);
            }
        }
    }
    return faces;
}

export function ensureFontAwesomeInDoc(doc) {
    if (!doc?.head || typeof document === 'undefined' || doc === document) return;
    const clonedHrefs = new Set(
        Array.from(doc.head.querySelectorAll(`link[${FA_CLONE_ATTR}="1"]`))
            .map(l => l.href || l.getAttribute('href') || '')
            .filter(Boolean),
    );
    const appendFaLink = (href) => {
        if (!href || clonedHrefs.has(href)) return;
        const clone = doc.createElement('link');
        clone.rel = 'stylesheet';
        clone.href = href;
        clone.setAttribute(FA_CLONE_ATTR, '1');
        doc.head.appendChild(clone);
        clonedHrefs.add(href);
    };

    // 仅克隆文件名明确属于独立 FontAwesome CSS 的 <link>，严禁克隆 ST 主 style.css / themes / extensions
    const faFileRe = /(?:^|\/)(?:font-?awesome[^/]*|fontawesome[^/]*|all(?:\.min)?|fa-(?:all|solid|regular|brands|v4-shims)(?:\.min)?|(?:solid|regular|brands)(?:\.min)?)\.css(?:[?#]|$)/i;
    const excludeRe = /\/(?:style|themes|extensions)\b/i;
    const links = Array.from(document.head.querySelectorAll('link[rel="stylesheet"]'));
    for (const srcLink of links) {
        const rawHref = srcLink.href || srcLink.getAttribute('href') || '';
        if (!rawHref || excludeRe.test(rawHref) || !faFileRe.test(rawHref)) continue;
        appendFaLink(rawHref);
    }

    // 零污染兜底：仅提取 FontAwesome 的 @font-face 与行内图实际使用的少量图标规则，不引入任何宿主页布局 CSS
    if (!doc.getElementById(EXTRA_FA_STYLE_ID)) {
        const fontFaces = extractFontAwesomeFontFaces();
        const style = doc.createElement('style');
        style.id = EXTRA_FA_STYLE_ID;
        style.setAttribute('data-ccore-fa-style', '1');
        style.textContent = `
${fontFaces.join('\n')}
.fa-solid, .fa-regular {
    font-family: "Font Awesome 6 Free", "Font Awesome 5 Free", "FontAwesome";
    font-style: normal;
    font-variant: normal;
    line-height: 1;
    text-rendering: auto;
    -webkit-font-smoothing: antialiased;
    display: inline-block;
}
.fa-solid { font-weight: 900; }
.fa-regular { font-weight: 400; }
.fa-spin { animation: ccore-fa-spin 1.2s infinite linear; }
@keyframes ccore-fa-spin {
    0% { transform: rotate(0deg); }
    100% { transform: rotate(360deg); }
}
.fa-image::before { content: "\\f03e"; }
.fa-pen-to-square::before { content: "\\f044"; }
.fa-play::before { content: "\\f04b"; }
.fa-pause::before { content: "\\f04c"; }
.fa-stop::before { content: "\\f04d"; }
.fa-rotate-right::before { content: "\\f2f9"; }
.fa-chevron-left::before { content: "\\f053"; }
.fa-chevron-right::before { content: "\\f054"; }
.fa-volume-high::before { content: "\\f028"; }
.fa-spinner::before { content: "\\f110"; }
.fa-triangle-exclamation::before { content: "\\f071"; }
.fa-expand::before { content: "\\f065"; }
.fa-heart::before { content: "\\f004"; }
.fa-trash-can::before { content: "\\f2ed"; }
.fa-xmark::before { content: "\\f00d"; }
        `.trim();
        doc.head.appendChild(style);
    }
}

function ensureExtraInlineAssets(doc) {
    if (!doc?.head) return;
    ensureInlineImageCss(doc);
    ensureFontAwesomeInDoc(doc);
    syncDisplaySize(doc);
}

function openExtraLightbox(doc, slot, startImageId, ctx = null) {
    if (!doc?.body) return;
    ensureUnifiedLightboxCss(doc);
    const images = Array.isArray(slot?.images) ? slot.images : [];
    if (images.length === 0) return;

    doc.querySelector('dialog.ccore-img-lightbox')?.remove();
    let currentIdx = Math.max(0, images.findIndex(img => img.imageId === startImageId));
    const dlg = doc.createElement('dialog');
    dlg.className = 'ccore-img-lightbox ccore-lb-root';
    let controlsOpen = false;
    let detailsOpen = false;

    const closeLb = () => {
        try { if (dlg.open) dlg.close(); } catch { /* 忽略 */ }
        dlg.remove();
    };

    const isReadOnly = Boolean(ctx?.readOnly);
    const openEditor = (mode) => {
        if (isReadOnly) return;
        const targetImg = images[currentIdx];
        if (!targetImg) return;
        const resolvedPresetId = String(targetImg?.presetId || slot?.prompt?.presetId || getIndexedImagePresetId(targetImg?.path) || '').trim();
        openImageTransformDialog(doc, {
            initialMode: mode,
            theme: 'iframe',
            title: '图片编辑',
            source: {
                path: targetImg.path || '',
                label: `${ctx?.genName ? `番外 ${ctx.genName} · ` : ''}${slot?.slotId ? `槽位 ${slot.slotId}` : ''}`,
                presetId: resolvedPresetId,
            },
            onSaveNew: async (payload) => {
                const saved = await uploadImage({
                    image: payload.base64,
                    format: payload.format || 'png',
                    imageId: generateImageId('img_edit'),
                    folder: IMAGE_FOLDERS.images,
                });
                if (ctx && !ctx.readOnly && ctx.mesId !== undefined && ctx.mesId !== null && ctx.genName) {
                    const recordSeed = (Number.isInteger(payload.seed) && payload.seed >= 0) ? payload.seed : null;
                    const record = {
                        imageId: saved.imageId,
                        path: saved.path,
                        seed: recordSeed,
                        createdAt: saved.createdAt || Date.now(),
                        ...(resolvedPresetId ? { presetId: resolvedPresetId } : {}),
                    };
                    const written = appendImageToExtraSlot(
                        ctx.mesId,
                        ctx.genName,
                        ctx.outerSwipeId,
                        ctx.extraVersionId,
                        ctx.planSwipeId,
                        ctx.slot.slotId,
                        record,
                    );
                    if (!written) throw new Error('写回番外配图槽位失败（槽位可能已变化）');
                    try {
                        const details = getCurrentChatDetails?.() || {};
                        recordIndexedImage({
                            path: saved.path,
                            charName: details.characterName || '',
                            chatName: details.sessionName || '',
                            mesId: ctx.mesId,
                            outerSwipeId: ctx.outerSwipeId,
                            planSwipeId: ctx.planSwipeId,
                            slotId: ctx.slot.slotId,
                            slotIndex: 0,
                            imageId: saved.imageId,
                            extraGenName: ctx.genName,
                            extraVersionId: ctx.extraVersionId,
                            promptSummary: String(ctx.slot?.prompt?.scene || ctx.slot?.prompt?.nl || ctx.slot?.slotId || '').trim(),
                            presetId: resolvedPresetId,
                            seed: recordSeed,
                            createdAt: record.createdAt,
                            isActive: true,
                            speaker: `${details.characterName || ''} · 番外:${ctx.genName}`,
                        });
                    } catch { /* 忽略索引异常 */ }
                }
                return saved;
            },
            onSaved: async (res) => {
                if (res.mode === 'replace') {
                    const p = res.path || targetImg.path || '';
                    if (p) {
                        const key = String(p).trim().replace(/\\/g, '/').replace(/^\/+/, '');
                        replacedImageVersions.set(key, String(Date.now()));
                    }
                    dataUrlCache.clear();
                    if (ctx && !ctx.readOnly && Number.isInteger(res.seed) && res.seed >= 0) {
                        try {
                            updateSlotInExtraPlan(
                                ctx.mesId,
                                ctx.genName,
                                ctx.outerSwipeId,
                                ctx.extraVersionId,
                                ctx.planSwipeId,
                                ctx.slot.slotId,
                                (slot) => {
                                    const list = Array.isArray(slot.images) ? slot.images : [];
                                    const rec = list.find(im => im && (im.path === p || im.imageId === targetImg.imageId));
                                    if (!rec) return false;
                                    rec.seed = res.seed;
                                    return slot;
                                },
                            );
                        } catch { /* 忽略 */ }
                    }
                }
                closeLb();
                if (typeof ctx?.onRefresh === 'function') {
                    try { ctx.onRefresh(); } catch { /* 忽略 */ }
                }
            },
        });
    };

    const renderLb = () => {
        const img = images[currentIdx];
        const multi = images.length > 1;
        const hasValidSeed = img.seed !== null && img.seed !== undefined && Number.isFinite(Number(img.seed));
        const seedText = hasValidSeed ? `Seed: ${img.seed}` : 'Seed: 未知';
        const sizeText = String(slot?.prompt?.size || '').trim() || '未知';
        const presetText = getExtraPresetLabel(img?.presetId || slot?.prompt?.presetId || getIndexedImagePresetId(img?.path));
        const slotText = String(slot?.slotId || '').trim();
        const genText = String(ctx?.genName || '').trim();
        const favOn = isCcoreImageFavorited(img.path);
        const charPrompts = (Array.isArray(slot?.prompt?.characters) ? slot.prompt.characters : [])
            .map(c => String(c?.tags || '').trim())
            .filter(Boolean);
        const detailRows = [
            genText ? `<div class="ccore-lb-details-row"><b>番外：</b>${escapeHtml(genText)}</div>` : '',
            slotText ? `<div class="ccore-lb-details-row"><b>槽位：</b>${escapeHtml(slotText)}</div>` : '',
            `<div class="ccore-lb-details-row"><b>尺寸：</b>${escapeHtml(sizeText)}</div>`,
            `<div class="ccore-lb-details-row"><b>预设：</b>${escapeHtml(presetText)}</div>`,
            `<div class="ccore-lb-details-row"><b>Seed：</b>${escapeHtml(hasValidSeed ? String(img.seed) : '未知')}</div>`,
            slot?.prompt?.scene ? `<div class="ccore-lb-details-row"><b>正向提示词：</b>${escapeHtml(String(slot.prompt.scene))}</div>` : '',
            slot?.prompt?.neg ? `<div class="ccore-lb-details-row"><b>负面提示词：</b>${escapeHtml(String(slot.prompt.neg))}</div>` : '',
            charPrompts.length ? `<div class="ccore-lb-details-row"><b>角色词：</b>${escapeHtml(charPrompts.join(' / '))}</div>` : '',
        ].filter(Boolean).join('');
        dlg.classList.toggle('is-controls-open', controlsOpen);
        dlg.classList.toggle('is-details-open', detailsOpen);
        dlg.innerHTML = `
            <div class="ccore-lb-stage">
                <img class="ccore-lb-img" src="${escapeHtml(getExtraImageUrl(img.path))}" alt="${escapeHtml(slotText)}" />
                <div class="ccore-lb-top">
                    <div class="ccore-lb-info">
                        ${genText ? `<span>番外 ${escapeHtml(genText)}</span>` : ''}
                        ${slotText ? `<span>槽位 ${escapeHtml(slotText)}</span>` : ''}
                        <span>尺寸 ${escapeHtml(sizeText)}</span>
                        <span>预设：${escapeHtml(presetText)}</span>
                        <span>${escapeHtml(seedText)}</span>
                    </div>
                    <button type="button" class="ccore-lb-btn ccore-lb-close" data-lb="close" title="关闭">✕</button>
                </div>
                <div class="ccore-lb-bottom">
                    <div class="ccore-lb-group left">
                        <button type="button" class="ccore-lb-btn ccore-lb-fav${favOn ? ' on' : ''}" data-lb="fav" title="${favOn ? '取消收藏' : '收藏'}">${favOn ? '♥' : '♡'}</button>
                    </div>
                    <div class="ccore-lb-counter">${currentIdx + 1} / ${images.length}</div>
                    <div class="ccore-lb-group right">
                        ${isReadOnly ? '' : '<button type="button" class="ccore-lb-btn" data-lb="inpaint" title="局部重绘 / 表情差分">🖌 局部重绘</button>'}
                        <button type="button" class="ccore-lb-btn" data-lb="download" title="下载原图">⤓ 下载</button>
                        <button type="button" class="ccore-lb-btn${detailsOpen ? ' is-active' : ''}" data-lb="more" title="更多信息" aria-expanded="${detailsOpen ? 'true' : 'false'}">ℹ 更多信息</button>
                    </div>
                </div>
                <div class="ccore-lb-details">
                    <div class="ccore-lb-details-title">${escapeHtml(genText ? `番外 ${genText} · 槽位 ${slotText}` : (slotText ? `槽位 ${slotText}` : '图片信息'))}</div>
                    ${img.path ? `<div class="ccore-lb-details-file">${escapeHtml(img.path)}</div>` : ''}
                    ${detailRows}
                </div>
            </div>
            ${multi ? `<button type="button" class="ccore-lb-nav prev" data-lb="prev" title="上一张"${currentIdx <= 0 ? ' disabled' : ''}>‹</button>` : ''}
            ${multi ? `<button type="button" class="ccore-lb-nav next" data-lb="next" title="下一张"${currentIdx >= images.length - 1 ? ' disabled' : ''}>›</button>` : ''}
        `;
        dlg.querySelector('.ccore-lb-img')?.addEventListener('click', (e) => {
            e.stopPropagation();
            if (!supportsHoverFine()) {
                controlsOpen = !controlsOpen;
                dlg.classList.toggle('is-controls-open', controlsOpen);
            }
        });
        dlg.querySelector('[data-lb="prev"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            switchTo(currentIdx - 1);
        });
        dlg.querySelector('[data-lb="next"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            switchTo(currentIdx + 1);
        });
        dlg.querySelector('[data-lb="inpaint"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            openEditor('inpaint');
        });
        dlg.querySelector('[data-lb="download"]')?.addEventListener('click', async (e) => {
            e.stopPropagation();
            const targetImg = images[currentIdx];
            const imgEl = dlg.querySelector('.ccore-lb-img');
            try {
                await downloadLightboxImageResource(doc, {
                    path: targetImg?.path || '',
                    src: imgEl?.src || '',
                    title: `${ctx?.genName || 'extra'}_${slot?.slotId || 'image'}_${targetImg?.imageId || ''}`,
                });
            } catch (err) {
                showToast(doc, err?.message || '下载失败', 'error');
            }
        });
        dlg.querySelector('[data-lb="fav"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const targetImg = images[currentIdx];
            if (!targetImg?.path) return;
            const nextFav = toggleCcoreImageFavorite({
                path: targetImg.path,
                cat: 'ccore_chat',
                label: `番外 ${ctx?.genName || ''} · ${slot?.slotId || ''}`,
            });
            showToast(doc, nextFav ? '已收藏 ♥' : '已取消收藏', nextFav ? 'success' : 'info');
            renderLb();
        });
        dlg.querySelector('[data-lb="more"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            detailsOpen = !detailsOpen;
            renderLb();
        });
        dlg.querySelector('[data-lb="close"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            closeLb();
        });
    };

    // 切图：先加载目标图，加载完成后再替换显示（旧图保留到新图就绪，避免黑闪）
    let lbSwitchToken = 0;
    const switchTo = (nextIdx) => {
        if (nextIdx < 0 || nextIdx >= images.length) return;
        const target = images[nextIdx];
        const token = ++lbSwitchToken;
        const url = getExtraImageUrl(target.path);
        const loader = new Image();
        const apply = () => {
            if (token !== lbSwitchToken) return;
            currentIdx = nextIdx;
            renderLb();
        };
        loader.onload = apply;
        loader.onerror = apply;
        loader.src = url;
    };

    dlg.addEventListener('cancel', (e) => {
        e.preventDefault();
        closeLb();
    });
    dlg.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft') {
            switchTo(currentIdx - 1);
        } else if (e.key === 'ArrowRight') {
            switchTo(currentIdx + 1);
        }
    });
    dlg.addEventListener('click', (e) => {
        if (e.target === dlg) closeLb();
    });

    renderLb();
    doc.body.appendChild(dlg);
    dlg.showModal();
}

function buildCcPillButton(doc, { iconClass = '', label = '', title = '', className = '', onClick }) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = className ? `ccore-cc-btn ${className}` : 'ccore-cc-btn';
    btn.title = title || '';
    if (iconClass) {
        const icon = doc.createElement('i');
        icon.className = iconClass;
        btn.appendChild(icon);
    }
    if (label) {
        const span = doc.createElement('span');
        span.textContent = label;
        btn.appendChild(span);
    }
    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick?.(e, btn);
    });
    return btn;
}

function setBtnIconAndLabel(doc, btn, iconClass, label = '') {
    btn.innerHTML = '';
    if (iconClass) {
        const icon = doc.createElement('i');
        icon.className = iconClass;
        btn.appendChild(icon);
    }
    if (label) {
        const span = doc.createElement('span');
        span.textContent = label;
        btn.appendChild(span);
    }
}

function mountCardAtAnchor(cardEl, articleEl, located, afterCursors) {
    // locateAnchorInParagraphs 返回 { matchedBy, para, occurrence, at, paragraph }（无 .matched 属性）
    const para = located?.paragraph || null;
    if (!para || (!para.insertBeforeNode && !para.insertAfterNode)) {
        articleEl.appendChild(cardEl);
        return;
    }

    if (located.at === 'before' && para.insertBeforeNode && articleEl.contains(para.insertBeforeNode)) {
        para.insertBeforeNode.parentNode.insertBefore(cardEl, para.insertBeforeNode);
        return;
    }

    const anchorKey = `${located.para ?? para.index ?? 0}:after`;
    const prevCursor = afterCursors.get(anchorKey);
    const refNode = (prevCursor && articleEl.contains(prevCursor)) ? prevCursor : para.insertAfterNode;
    if (refNode && refNode.parentNode && articleEl.contains(refNode)) {
        refNode.parentNode.insertBefore(cardEl, refNode.nextSibling);
        afterCursors.set(anchorKey, cardEl);
        return;
    }
    articleEl.appendChild(cardEl);
}

const BRIDGE_MAP_KEY = '__ccoreExtraIframeBridgeMap';
const BRIDGE_INSTALLED_KEY = '__ccoreExtraIframeBridgeInstalled';
const dataUrlCache = new Map();

function getDisplayConfigSnapshot() {
    const disp = configManager.getImageConfig()?.display || {};
    return {
        sizeMode: disp.sizeMode === 'percent' ? 'percent' : 'maxHeight',
        maxHeight: Math.max(120, Math.min(2000, Math.round(Number(disp.maxHeight) || 520))),
        widthPercent: Math.max(15, Math.min(100, Math.round(Number(disp.widthPercent) || 60))),
    };
}

function toAbsoluteFetchUrl(relPath) {
    const rel = getExtraImageUrl(relPath);
    if (!rel) return '';
    try {
        return new URL(rel, window.location.href).href;
    } catch {
        return rel;
    }
}

async function fetchImageAsDataUrl(relPath) {
    const rel = getExtraImageUrl(relPath);
    if (!rel) return '';
    if (dataUrlCache.has(rel)) return dataUrlCache.get(rel);
    const resp = await fetch(rel, { credentials: 'same-origin' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const blob = await resp.blob();
    const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || new Error('FileReader failed'));
        reader.readAsDataURL(blob);
    });
    if (dataUrlCache.size >= 60) {
        const oldestKey = dataUrlCache.keys().next().value;
        if (oldestKey) dataUrlCache.delete(oldestKey);
    }
    dataUrlCache.set(rel, dataUrl);
    return dataUrl;
}

function serializeSlotForBridge(slot, { mesId, genName, outerSwipeId, extraVersionId, planSwipeId, readOnly }) {
    const runtime = readOnly
        ? { status: 'idle' }
        : getExtraSlotRuntimeState(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slot.slotId);
    const images = Array.isArray(slot.images) ? slot.images : [];
    const activeIndex = images.length > 0
        ? Math.max(0, images.findIndex(im => im.imageId === slot.activeImageId))
        : -1;
    const activeImg = activeIndex >= 0 ? images[activeIndex] : null;
    return {
        slotId: slot.slotId,
        anchor: slot.anchor || {},
        desc: slot.prompt?.scene || slot.anchor?.quote || slot.slotId,
        status: runtime.status || 'idle',
        progressText: runtime.progressText || '',
        error: runtime.error || '',
        readOnly: Boolean(readOnly),
        activeIndex,
        totalImages: images.length,
        activeImage: activeImg ? {
            imageId: activeImg.imageId,
            url: toAbsoluteFetchUrl(activeImg.path),
        } : null,
        favorited: activeImg ? isCcoreImageFavorited(activeImg.path) : false,
    };
}

function installExtraIframeBridge(doc) {
    const win = doc?.defaultView;
    if (!win) return null;
    if (!win[BRIDGE_MAP_KEY]) win[BRIDGE_MAP_KEY] = new Map();
    const map = win[BRIDGE_MAP_KEY];

    if (!win[BRIDGE_INSTALLED_KEY]) {
        win[BRIDGE_INSTALLED_KEY] = true;
        win.addEventListener('message', async (ev) => {
            const d = ev?.data;
            if (!d || !d.id) return;
            const ctrl = map.get(String(d.id));
            if (!ctrl) return;
            if (!ctrl.iframe || !ctrl.doc.contains(ctrl.iframe)) {
                map.delete(String(d.id));
                return;
            }
            if (d.__ccore === 'ccDocReady') {
                ctrl.pushSlots();
                return;
            }
            if (d.__ccore === 'ccExtraImgNeedDataUrl') {
                const path = ctrl.getImagePath(d.slotId, d.imageId);
                if (!path) return;
                try {
                    const dataUrl = await fetchImageAsDataUrl(path);
                    if (dataUrl && ctrl.iframe?.contentWindow) {
                        ctrl.iframe.contentWindow.postMessage({
                            __ccore: 'ccExtraImgDataUrl',
                            id: ctrl.docId,
                            slotId: d.slotId,
                            imageId: d.imageId,
                            dataUrl,
                        }, '*');
                    }
                } catch { /* 图片加载失败忽略 */ }
                return;
            }
            if (d.__ccore === 'ccExtraImgAction') {
                await ctrl.handleAction(d.action, d.slotId, d.imageId);
            }
        });

        window.addEventListener(IMAGE_SLOT_STATE_EVENT, (ev) => {
            const det = ev?.detail;
            if (!det?.extraTarget) return;
            for (const [docId, ctrl] of map.entries()) {
                if (!ctrl.iframe || !ctrl.doc.contains(ctrl.iframe)) {
                    map.delete(docId);
                    continue;
                }
                if (
                    ctrl.mesId === det.mesId
                    && ctrl.genName === det.extraTarget.genName
                    && ctrl.extraVersionId === det.extraTarget.extraVersionId
                ) {
                    ctrl.pushSlots();
                }
            }
        });
    }
    return map;
}

function getAccessibleChildIframeBody(iframe) {
    if (!iframe || iframe.classList?.contains('ccore-gen-doc')) return null;
    try {
        const subDoc = iframe.contentDocument;
        return subDoc?.body ? { subDoc, body: subDoc.body } : null;
    } catch {
        return null;
    }
}

/**
 * 在番外阅读容器内渲染或刷新全部行内配图卡片（复用 ST 主界面样式与 FontAwesome 图标）。
 * 自动支持：普通 HTML 段落、可访问同源子 iframe、以及沙盒子 iframe（.ccore-gen-doc postMessage 桥）。
 * @param {Document} doc
 * @param {HTMLElement} articleEl
 * @param {Object} params
 */
export function renderExtraInlineImagesInContainer(doc, articleEl, {
    mesId,
    genName,
    outerSwipeId = 0,
    extraVersionId,
    plan,
    planSwipeId = 0,
    sourceText = '',
    readOnly = false,
    onRefresh,
} = {}) {
    if (!doc || !articleEl) return;
    ensureExtraInlineAssets(doc);

    articleEl.querySelectorAll(`[${EXTRA_IMG_CARD_ATTR}="1"]`).forEach(el => el.remove());

    const allSlots = Array.isArray(plan?.slots) ? plan.slots : [];
    const docIframes = Array.from(articleEl.querySelectorAll('iframe.ccore-gen-doc[data-doc-id]'));
    const sameOriginIframes = Array.from(articleEl.querySelectorAll('iframe'))
        .map(f => ({ iframe: f, acc: getAccessibleChildIframeBody(f) }))
        .filter(item => item.acc);
    for (const item of sameOriginIframes) {
        item.acc.body.querySelectorAll(`[${EXTRA_IMG_CARD_ATTR}="1"]`).forEach(el => el.remove());
    }

    const bridgeMap = docIframes.length > 0 ? installExtraIframeBridge(doc) : null;
    if (allSlots.length === 0) {
        if (bridgeMap) {
            for (const f of docIframes) {
                const docId = f.getAttribute('data-doc-id');
                if (docId) {
                    bridgeMap.delete(docId);
                    try { f.contentWindow?.postMessage({ __ccore: 'ccExtraImgRender', id: docId, slots: [], display: getDisplayConfigSnapshot() }, '*'); } catch { /* 忽略 */ }
                }
            }
        }
        return;
    }

    const paragraphs = extractDomParagraphs(articleEl);
    const sameOriginParas = sameOriginIframes.map(item => ({
        ...item,
        paragraphs: extractDomParagraphs(item.acc.body),
        afterCursors: new Map(),
    }));

    const outerSlots = [];
    const sameOriginBuckets = new Map();
    const bridgeSlots = [];

    for (const slot of allSlots) {
        const outerLoc = locateAnchorInParagraphs(paragraphs, slot.anchor);
        if (paragraphs.length > 0 && outerLoc.matchedBy === 'quote') {
            outerSlots.push({ slot, located: outerLoc });
            continue;
        }
        let matchedSameOrigin = null;
        for (const item of sameOriginParas) {
            const subLoc = locateAnchorInParagraphs(item.paragraphs, slot.anchor);
            if (subLoc.matchedBy === 'quote') {
                matchedSameOrigin = { item, located: subLoc };
                break;
            }
        }
        if (matchedSameOrigin) {
            const arr = sameOriginBuckets.get(matchedSameOrigin.item) || [];
            arr.push({ slot, located: matchedSameOrigin.located });
            sameOriginBuckets.set(matchedSameOrigin.item, arr);
            continue;
        }
        if (docIframes.length > 0) {
            bridgeSlots.push(slot);
        } else {
            outerSlots.push({ slot, located: outerLoc });
        }
    }

    if (bridgeMap && docIframes.length > 0) {
        for (const f of docIframes) {
            const docId = f.getAttribute('data-doc-id');
            if (!docId) continue;
            const localActiveIdx = new Map();
            const switchSeqBySlot = new Map();
            const getResolvedSlot = (slotId) => {
                const s = bridgeSlots.find(x => x.slotId === slotId);
                if (!s) return null;
                if (localActiveIdx.has(slotId)) {
                    const imgs = Array.isArray(s.images) ? s.images : [];
                    const idx = localActiveIdx.get(slotId);
                    if (imgs[idx]) return { ...s, activeImageId: imgs[idx].imageId };
                }
                return s;
            };
            const ctrl = {
                doc,
                docId,
                iframe: f,
                mesId,
                genName,
                extraVersionId,
                pushSlots: () => {
                    try {
                        const payloads = bridgeSlots.map(s =>
                            serializeSlotForBridge(getResolvedSlot(s.slotId) || s, { mesId, genName, outerSwipeId, extraVersionId, planSwipeId, readOnly })
                        );
                        f.contentWindow?.postMessage({
                            __ccore: 'ccExtraImgRender',
                            id: docId,
                            slots: payloads,
                            display: getDisplayConfigSnapshot(),
                        }, '*');
                    } catch { /* 忽略 */ }
                },
                getImagePath: (slotId, imageId) => {
                    const s = bridgeSlots.find(x => x.slotId === slotId);
                    const im = s?.images?.find(x => x.imageId === imageId);
                    return im?.path || '';
                },
                pushSwitch: async (slotId, imageId) => {
                    const seq = (switchSeqBySlot.get(slotId) || 0) + 1;
                    switchSeqBySlot.set(slotId, seq);
                    const s = bridgeSlots.find(x => x.slotId === slotId);
                    const imgs = Array.isArray(s?.images) ? s.images : [];
                    const idx = imgs.findIndex(im => im.imageId === imageId);
                    const im = idx >= 0 ? imgs[idx] : null;
                    if (!im) { ctrl.pushSlots(); return; }
                    let url = toAbsoluteFetchUrl(im.path);
                    try {
                        const dataUrl = await fetchImageAsDataUrl(im.path);
                        if (dataUrl) url = dataUrl;
                    } catch { /* 用绝对 URL 兜底 */ }
                    if (switchSeqBySlot.get(slotId) !== seq) return;
                    try {
                        f.contentWindow?.postMessage({
                            __ccore: 'ccExtraImgSwitch',
                            id: docId,
                            slotId,
                            imageId,
                            url,
                            activeIndex: idx,
                            totalImages: imgs.length,
                            favorited: isCcoreImageFavorited(im.path),
                        }, '*');
                    } catch { /* 忽略 */ }
                },
                handleAction: async (action, slotId, imageId) => {
                    const slot = getResolvedSlot(slotId);
                    if (!slot) return;
                    const imgs = Array.isArray(slot.images) ? slot.images : [];
                    const curIdx = imgs.length > 0 ? Math.max(0, imgs.findIndex(im => im.imageId === (imageId || slot.activeImageId))) : -1;
                    const curImg = curIdx >= 0 ? imgs[curIdx] : null;
                    if (action === 'generate') {
                        if (!readOnly) await generateExtraSlotImage(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId);
                    } else if (action === 'abort') {
                        if (!readOnly) abortExtraSlotGeneration(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId);
                    } else if (action === 'edit') {
                        if (!readOnly) {
                            openImageSlotEditor({
                                mesId,
                                outerSwipeId,
                                planSwipeId,
                                slotId,
                                extraTarget: { genName, extraVersionId, sourceText, onChanged: () => onRefresh?.() },
                                hostDoc: doc,
                            });
                        }
                    } else if (action === 'zoom') {
                        if (curImg) {
                            openExtraLightbox(doc, slot, curImg.imageId, {
                                mesId,
                                genName,
                                outerSwipeId,
                                extraVersionId,
                                planSwipeId,
                                slot,
                                readOnly,
                                onRefresh,
                            });
                        }
                    } else if (action === 'fav') {
                        if (curImg) {
                            const nextFav = toggleCcoreImageFavorite({
                                path: curImg.path,
                                cat: 'ccore_chat',
                                label: `番外 ${genName} · ${slotId}`,
                            });
                            showToast(doc, nextFav ? '已收藏 ♥' : '已取消收藏', nextFav ? 'success' : 'info');
                            ctrl.pushSlots();
                        }
                    } else if (action === 'prev' || action === 'next') {
                        const delta = action === 'prev' ? -1 : 1;
                        if (imgs.length > 1) {
                            const baseIdx = localActiveIdx.has(slotId) ? localActiveIdx.get(slotId) : curIdx;
                            const nextIdx = (baseIdx + delta + imgs.length) % imgs.length;
                            const nextImg = imgs[nextIdx];
                            if (nextImg) {
                                localActiveIdx.set(slotId, nextIdx);
                                if (!readOnly) {
                                    switchExtraSlotActiveImage(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, nextImg.imageId, { silent: true });
                                }
                                ctrl.pushSwitch(slotId, nextImg.imageId);
                            }
                        }
                    } else if (action === 'delete') {
                        if (!readOnly && curImg) {
                            const ok = await confirmWithDialog(doc, {
                                title: '删除当前图片',
                                message: `确定删除番外槽位 ${escapeHtml(slotId)} 的这张图片？`,
                                confirmText: '删除',
                            });
                            if (!ok) return;
                            await deleteExtraSlotSingleImage(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, curImg.imageId);
                            onRefresh?.();
                        }
                    }
                },
            };
            bridgeMap.set(docId, ctrl);
            ctrl.pushSlots();
        }
    }

    const mountTargets = [];
    if (outerSlots.length > 0) {
        mountTargets.push({ targetDoc: doc, targetEl: articleEl, entries: outerSlots, afterCursors: new Map() });
    }
    for (const [item, entries] of sameOriginBuckets.entries()) {
        ensureExtraInlineAssets(item.acc.subDoc);
        mountTargets.push({ targetDoc: item.acc.subDoc, targetEl: item.acc.body, entries, afterCursors: item.afterCursors });
    }

    const buildExtraTarget = () => ({
        genName,
        extraVersionId,
        sourceText,
        onChanged: () => onRefresh?.(),
    });

    for (const target of mountTargets) {
        const mDoc = target.targetDoc;
        const mEl = target.targetEl;
        const afterCursors = target.afterCursors;
        for (const { slot, located } of target.entries) {
        const locatedRef = located;
        const runtime = readOnly
            ? { status: 'idle' }
            : getExtraSlotRuntimeState(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slot.slotId);
        const images = Array.isArray(slot.images) ? slot.images : [];
        let activeIdx = images.length > 0
            ? Math.max(0, images.findIndex(im => im.imageId === slot.activeImageId))
            : -1;

        if (activeIdx < 0) {
            if (readOnly) continue;
            const pill = mDoc.createElement('div');
            pill.className = 'ccore-cc-pill ccore-inline-image-pill';
            pill.setAttribute(EXTRA_IMG_CARD_ATTR, '1');
            pill.setAttribute(INLINE_IMG_CARD_ATTR, '1');
            pill.setAttribute('data-slot-id', slot.slotId);

            const isGen = runtime.status === 'generating';
            const isErr = runtime.status === 'error' && !!runtime.error;

            if (isGen) {
                const abortBtn = buildCcPillButton(mDoc, {
                    iconClass: 'fa-solid fa-spinner fa-spin',
                    label: runtime.progressText || '生成中…',
                    title: '正在生图（点击中止）',
                    onClick: () => {
                        abortExtraSlotGeneration(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slot.slotId);
                    },
                });
                abortBtn.setAttribute('data-act', 'abort');
                pill.appendChild(abortBtn);
            } else if (isErr) {
                const retryBtn = buildCcPillButton(mDoc, {
                    iconClass: 'fa-solid fa-triangle-exclamation',
                    label: '重试',
                    title: `生图失败（点击重试）：${runtime.error}`,
                    className: 'danger',
                    onClick: () => {
                        generateExtraSlotImage(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slot.slotId);
                    },
                });
                retryBtn.setAttribute('data-act', 'generate');
                pill.appendChild(retryBtn);
            } else {
                const previewDesc = slot.prompt?.scene || slot.anchor?.quote || slot.slotId;
                const genBtn = buildCcPillButton(mDoc, {
                    iconClass: 'fa-regular fa-image',
                    label: '生成',
                    title: `生成配图：${previewDesc}`,
                    onClick: () => {
                        generateExtraSlotImage(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slot.slotId);
                    },
                });
                genBtn.setAttribute('data-act', 'generate');
                pill.appendChild(genBtn);
            }

            const editBtn = buildCcPillButton(mDoc, {
                iconClass: 'fa-solid fa-pen-to-square',
                title: `编辑配图槽位 ${slot.slotId}`,
                onClick: () => {
                    openImageSlotEditor({
                        mesId,
                        outerSwipeId,
                        planSwipeId,
                        slotId: slot.slotId,
                        extraTarget: buildExtraTarget(),
                        hostDoc: doc,
                    });
                },
            });
            editBtn.setAttribute('data-act', 'edit');
            pill.appendChild(editBtn);

            mountCardAtAnchor(pill, mEl, locatedRef, afterCursors);
            continue;
        }

        // 已出图卡片（与 ST 正文行内图同构）
        let currentImg = images[activeIdx];
        const wrap = mDoc.createElement('div');
        wrap.className = 'ccore-inline-image-wrap';
        wrap.setAttribute(EXTRA_IMG_CARD_ATTR, '1');
        wrap.setAttribute(INLINE_IMG_CARD_ATTR, '1');
        wrap.setAttribute('data-slot-id', slot.slotId);
        if (runtime.status === 'generating') wrap.classList.add('is-generating');
        if (runtime.status === 'error' && runtime.error) wrap.classList.add('is-error');

        const imgEl = mDoc.createElement('img');
        imgEl.className = 'ccore-inline-image-img';
        imgEl.loading = 'lazy';
        imgEl.decoding = 'async';
        imgEl.src = getExtraImageUrl(currentImg.path);
        imgEl.alt = slot.prompt?.scene || slot.slotId;
        imgEl.addEventListener('click', () => {
            wrap.classList.toggle('is-controls-open');
        });
        wrap.appendChild(imgEl);

        const topBar = mDoc.createElement('div');
        topBar.className = 'ccore-img-bar-top';
        const expandBtn = buildCcPillButton(mDoc, {
            iconClass: 'fa-solid fa-expand',
            title: '查看大图预览',
            onClick: () => openExtraLightbox(doc, slot, currentImg.imageId, {
                mesId,
                genName,
                outerSwipeId,
                extraVersionId,
                planSwipeId,
                slot,
                readOnly,
                onRefresh,
            }),
        });
        expandBtn.setAttribute('data-act', 'expand');
        topBar.appendChild(expandBtn);
        wrap.appendChild(topBar);

        const bottomBar = mDoc.createElement('div');
        bottomBar.className = 'ccore-img-bar-bottom';

        const leftGroup = mDoc.createElement('div');
        leftGroup.className = 'ccore-img-bar-group';
        const initFav = isCcoreImageFavorited(currentImg.path);
        const favBtn = buildCcPillButton(mDoc, {
            iconClass: initFav ? 'fa-solid fa-heart' : 'fa-regular fa-heart',
            title: initFav ? '取消收藏' : '收藏',
            className: initFav ? 'is-active' : '',
            onClick: (_e, btn) => {
                const nextFav = toggleCcoreImageFavorite({
                    path: currentImg.path,
                    cat: 'ccore_chat',
                    label: `番外 ${genName} · ${slot.slotId}`,
                });
                setBtnIconAndLabel(mDoc, btn, nextFav ? 'fa-solid fa-heart' : 'fa-regular fa-heart');
                btn.title = nextFav ? '取消收藏' : '收藏';
                btn.classList.toggle('is-active', nextFav);
                showToast(doc, nextFav ? '已收藏 ♥' : '已取消收藏', nextFav ? 'success' : 'info');
            },
        });
        favBtn.setAttribute('data-act', 'favorite');
        leftGroup.appendChild(favBtn);
        bottomBar.appendChild(leftGroup);

        const midGroup = mDoc.createElement('div');
        midGroup.className = 'ccore-img-bar-group';
        midGroup.setAttribute('data-group', 'switch');
        const counterEl = mDoc.createElement('span');
        counterEl.className = 'ccore-img-counter';

        // 切图：先加载目标图，就绪后再替换 src（旧图保留到新图加载完成，避免高度跳动）
        let swapToken = 0;
        const renderActiveImage = () => {
            counterEl.textContent = `${activeIdx + 1}/${images.length}`;
            const favOn = isCcoreImageFavorited(currentImg.path);
            setBtnIconAndLabel(mDoc, favBtn, favOn ? 'fa-solid fa-heart' : 'fa-regular fa-heart');
            favBtn.title = favOn ? '取消收藏' : '收藏';
            favBtn.classList.toggle('is-active', favOn);
        };
        const swapActiveImage = (nextIdx) => {
            if (nextIdx < 0 || nextIdx >= images.length) return;
            if (nextIdx === activeIdx) return;
            const token = ++swapToken;
            const url = getExtraImageUrl(images[nextIdx].path);
            const loader = new Image();
            const apply = () => {
                if (token !== swapToken) return;
                activeIdx = nextIdx;
                currentImg = images[activeIdx];
                imgEl.src = url;
                renderActiveImage();
            };
            loader.onload = apply;
            loader.onerror = apply;
            loader.src = url;
        };

        if (images.length > 1) {
            midGroup.appendChild(buildCcPillButton(mDoc, {
                label: '‹',
                title: '上一张',
                onClick: () => {
                    const nextIdx = (activeIdx - 1 + images.length) % images.length;
                    if (!readOnly) {
                        switchExtraSlotActiveImage(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slot.slotId, images[nextIdx].imageId, { silent: true });
                    }
                    swapActiveImage(nextIdx);
                },
            }));
            counterEl.textContent = `${activeIdx + 1}/${images.length}`;
            midGroup.appendChild(counterEl);
            midGroup.appendChild(buildCcPillButton(mDoc, {
                label: '›',
                title: '下一张',
                onClick: () => {
                    const nextIdx = (activeIdx + 1) % images.length;
                    if (!readOnly) {
                        switchExtraSlotActiveImage(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slot.slotId, images[nextIdx].imageId, { silent: true });
                    }
                    swapActiveImage(nextIdx);
                },
            }));
        } else {
            midGroup.style.display = 'none';
        }
        bottomBar.appendChild(midGroup);

        const rightGroup = mDoc.createElement('div');
        rightGroup.className = 'ccore-img-bar-group';
        if (!readOnly) {
            const regenIcon = runtime.status === 'generating'
                ? 'fa-solid fa-spinner fa-spin'
                : (runtime.status === 'error' ? 'fa-solid fa-triangle-exclamation' : 'fa-solid fa-play');
            const regenBtn = buildCcPillButton(mDoc, {
                iconClass: regenIcon,
                title: runtime.status === 'generating'
                    ? '正在生图（点击中止）'
                    : (runtime.status === 'error' ? `生图失败（点击重试）：${runtime.error}` : '再生成 1 张追加到此槽位'),
                className: runtime.status === 'error' ? 'danger' : '',
                onClick: () => {
                    if (runtime.status === 'generating') {
                        abortExtraSlotGeneration(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slot.slotId);
                    } else {
                        generateExtraSlotImage(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slot.slotId);
                    }
                },
            });
            regenBtn.setAttribute('data-act', 'regen');
            if (runtime.status === 'error') regenBtn.setAttribute('data-state', 'error');
            rightGroup.appendChild(regenBtn);

            const editBtn = buildCcPillButton(mDoc, {
                iconClass: 'fa-solid fa-pen-to-square',
                title: '编辑配图槽位',
                onClick: () => {
                    openImageSlotEditor({
                        mesId,
                        outerSwipeId,
                        planSwipeId,
                        slotId: slot.slotId,
                        extraTarget: buildExtraTarget(),
                        hostDoc: doc,
                    });
                },
            });
            editBtn.setAttribute('data-act', 'edit');
            rightGroup.appendChild(editBtn);

            const delBtn = buildCcPillButton(mDoc, {
                iconClass: 'fa-solid fa-trash-can',
                title: '删除当前这张图片',
                className: 'danger',
                onClick: async () => {
                    const ok = await confirmWithDialog(doc, {
                        title: '删除当前图片',
                        message: `确定删除番外槽位 ${escapeHtml(slot.slotId)} 的这张图片？`,
                        confirmText: '删除',
                    });
                    if (!ok) return;
                    await deleteExtraSlotSingleImage(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slot.slotId, currentImg.imageId);
                    onRefresh?.();
                },
            });
            delBtn.setAttribute('data-act', 'delete');
            rightGroup.appendChild(delBtn);
        }
        bottomBar.appendChild(rightGroup);
        wrap.appendChild(bottomBar);

        mountCardAtAnchor(wrap, mEl, locatedRef, afterCursors);
        }
    }
}
