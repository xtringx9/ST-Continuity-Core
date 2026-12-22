// src/core/context-ui/inlineImageRenderer.js
// 正文行内图片轻量渲染器与自愈系统（低侵入 Cc 胶囊 / 裸图+底部透明操作栏 / 无闪烁原地切图 / 收藏预留接口 / 原生 dialog Lightbox）。

import configManager from '../../singleton/configManager.js';
import { FLOOR_MODULES_UPDATED_EVENT } from '../floorModuleStore.js';
import { isInChatPage } from '../contextBottomUI.js';
import { toFetchUrl, uploadImage, generateImageId, IMAGE_FOLDERS } from '../../shared/imageBridge.js';
import { ensureHostUiCss } from '../../shared/hostUiStyle.js';
import { Popup, POPUP_TYPE, POPUP_RESULT } from '../../../../../../popup.js';
import { showToast } from '../../shared/Toast.js';
import { debugLog } from '../../utils/logger.js';
import { getCurrentChatDetails } from '../../../../../../../script.js';
import { resolvePresetDisplayLabel, resolveImageEffectivePresetId } from '../../services/image/presetResolver.js';
import { ensureUnifiedLightboxCss, downloadLightboxImageResource } from '../../shared/imageLightboxUtils.js';
import { openImageTransformDialog } from '../../shared/ImageTransformDialog.js';
import { recordIndexedImage, setIndexedImageAssetMeta } from '../../singleton/imageIndexStore.js';
import {
    IMAGE_CARD_ATTR,
    extractDomParagraphs,
    locateAnchorInParagraphs,
} from '../../services/image/paragraphAnchor.js';
import {
    getOuterSwipeId,
    getActiveImagePlan,
    switchSlotActiveImage,
    appendImageToSlot,
    readImagePlanVersion,
    updateSlotInPlan,
} from '../../services/image/imagePlanStore.js';
import {
    getSlotRuntimeState,
    abortSlotGeneration,
    generateSlotImage,
    deleteSlotSingleImage,
} from '../../services/image/slotImageService.js';
import { ensureInlineImageCss, openImageSlotEditor } from '../../ui/imageSlotEditorModal.js';

const LOG_TAG = '[InlineImageRenderer]';
const FINE_HOVER_QUERY = '(hover: hover) and (pointer: fine)';

let initialized = false;
let chatObserver = null;
let observerTimer = null;
const observerPendingIds = new Set();
let scheduleTimer = null;
let pendingAll = false;
const pendingMesIds = new Set();

// 触屏端点图展开的控制栏状态（跨切图重渲染保留）
const openControlsKeys = new Set();
// 收藏（红心）按钮本地视觉状态与预留回调钩子
const favoritedKeys = new Set();
const replacedImageVersions = new Map(); // 替换原图后用于强制刷新 <img> 的版本串

function getInlineImageUrl(rawPath) {
    const base = toFetchUrl(rawPath);
    if (!base) return base;
    const key = String(rawPath ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
    const v = replacedImageVersions.get(key);
    if (!v) return base;
    return `${base}${base.includes('?') ? '&' : '?'}v=${encodeURIComponent(v)}`;
}

function getPresetDisplayLabel(presetId) {
    return resolvePresetDisplayLabel(presetId);
}
let favoriteHandlerFn = null;
let favoriteStateCheckerFn = null;

/**
 * 预留红心收藏回调钩子（后续阶段接入真实收藏落盘时注册）
 * @param {((ctx: Object) => (boolean|Promise<boolean>|void))|null} fn
 */
export function setImageFavoriteHandler(fn) {
    favoriteHandlerFn = typeof fn === 'function' ? fn : null;
}

/**
 * 注册行内插图红心收藏态检查器
 * @param {((ctx: Object) => boolean)|null} fn
 */
export function setImageFavoriteStateChecker(fn) {
    favoriteStateCheckerFn = typeof fn === 'function' ? fn : null;
}

function isCtxFavorited(cur) {
    if (!cur || !cur.activeImg) return false;
    if (favoriteStateCheckerFn) {
        try {
            return Boolean(favoriteStateCheckerFn(cur));
        } catch {
            return false;
        }
    }
    const favKey = `${cur.mesId}:${cur.outerSwipeId}:${cur.planSwipeId}:${cur.slot?.slotId || ''}:${cur.activeImg.imageId}`;
    return favoritedKeys.has(favKey);
}

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function supportsHoverFine() {
    return typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia(FINE_HOVER_QUERY).matches;
}

function syncDisplaySize(doc = null) {
    const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
    if (!targetDoc?.documentElement) return;
    const disp = configManager.getImageConfig()?.display || {};
    const sizeMode = disp.sizeMode === 'percent' ? 'percent' : 'maxHeight';
    const maxHeight = Math.max(120, Math.min(2000, Math.round(Number(disp.maxHeight) || 520)));
    const widthPercent = Math.max(15, Math.min(100, Math.round(Number(disp.widthPercent) || 60)));
    targetDoc.documentElement.setAttribute('data-ccore-img-size-mode', sizeMode);
    targetDoc.documentElement.style.setProperty('--ccore-img-max-height', `${maxHeight}px`);
    targetDoc.documentElement.style.setProperty('--ccore-img-width-percent', `${widthPercent}%`);
}

function shouldRenderInlineImages() {
    if (!configManager.isExtensionEnabled()) return false;
    if (!configManager.isImageGenerationEnabled()) return false;
    const cfg = configManager.getImageConfig();
    if (cfg?.display?.autoRender === false) return false;
    return isInChatPage();
}

/**
 * 使用浏览器原生 <dialog>.showModal() 打开大图预览 Lightbox（全端正中，无 backdrop-filter）
 */
function openImageLightbox(slot, startImageId, ctx = null) {
    ensureUnifiedLightboxCss(document);
    const images = Array.isArray(slot?.images) ? slot.images : [];
    if (images.length === 0) return;

    let currentIdx = Math.max(0, images.findIndex(img => img.imageId === startImageId));
    const dlg = document.createElement('dialog');
    dlg.className = 'ccore-img-lightbox ccore-lb-root';
    let controlsOpen = false;
    let detailsOpen = false;

    const openEditor = (mode) => {
        const targetImg = images[currentIdx];
        if (!targetImg) return;
        const resolvedPresetId = resolveImageEffectivePresetId({ image: targetImg, slot, path: targetImg?.path });
        openImageTransformDialog(document, {
            initialMode: mode,
            theme: 'st',
            title: '图片编辑',
            source: {
                path: targetImg.path || '',
                label: slot?.slotId ? `槽位 ${slot.slotId}` : '',
                presetId: resolvedPresetId,
            },
            onSaveNew: async (payload) => {
                const saved = await uploadImage({
                    image: payload.base64,
                    format: payload.format || 'png',
                    imageId: generateImageId('img_edit'),
                    folder: IMAGE_FOLDERS.images,
                });
                if (ctx) {
                    const savedPresetId = String(payload?.presetId || resolvedPresetId || '').trim();
                    const recordSeed = (Number.isInteger(payload.seed) && payload.seed >= 0) ? payload.seed : null;
                    const record = {
                        imageId: saved.imageId,
                        path: saved.path,
                        seed: recordSeed,
                        createdAt: saved.createdAt || Date.now(),
                        ...(savedPresetId ? { presetId: savedPresetId } : {}),
                    };
                    const written = appendImageToSlot(
                        ctx.mesId,
                        ctx.outerSwipeId,
                        ctx.planSwipeId,
                        ctx.slot.slotId,
                        record,
                    );
                    if (!written) throw new Error('写回配图槽位失败（槽位可能已变化）');
                    try {
                        const details = getCurrentChatDetails?.() || {};
                        const planAfter = readImagePlanVersion(ctx.mesId, ctx.outerSwipeId, ctx.planSwipeId);
                        const slotIdx = Math.max(0, (planAfter?.slots || []).findIndex(s => s && s.slotId === ctx.slot.slotId));
                        recordIndexedImage({
                            path: saved.path,
                            charName: details.characterName || '',
                            chatName: details.sessionName || '',
                            mesId: ctx.mesId,
                            outerSwipeId: ctx.outerSwipeId,
                            planSwipeId: ctx.planSwipeId,
                            slotId: ctx.slot.slotId,
                            slotIndex: slotIdx,
                            imageId: saved.imageId,
                            promptSummary: String(ctx.slot?.prompt?.scene || ctx.slot?.prompt?.nl || ctx.slot?.slotId || '').trim(),
                            presetId: savedPresetId,
                            seed: recordSeed,
                            createdAt: record.createdAt,
                            isActive: true,
                            speaker: details.characterName || '',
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
                        const metaPatch = {};
                        if (res.presetId) metaPatch.presetId = res.presetId;
                        if (Number.isInteger(res.seed) && res.seed >= 0) metaPatch.seed = res.seed;
                        if (Object.keys(metaPatch).length > 0) {
                            setIndexedImageAssetMeta(p, metaPatch);
                        }
                    }
                    if (ctx && ((Number.isInteger(res.seed) && res.seed >= 0) || res.presetId)) {
                        try {
                            updateSlotInPlan(ctx.mesId, ctx.outerSwipeId, ctx.planSwipeId, ctx.slot.slotId, (slot) => {
                                const list = Array.isArray(slot.images) ? slot.images : [];
                                const rec = list.find(im => im && (im.path === p || im.imageId === targetImg.imageId));
                                if (!rec) return false;
                                if (Number.isInteger(res.seed) && res.seed >= 0) rec.seed = res.seed;
                                if (res.presetId) rec.presetId = res.presetId;
                                return slot;
                            });
                        } catch { /* 忽略 */ }
                    }
                }
                closeLb();
                if (ctx?.mesId !== undefined && ctx?.mesId !== null) {
                    renderInlineImagesForMessage(ctx.mesId);
                }
            },
        });
    };

    const freshCtx = (targetImg) => ({
        ...(ctx && typeof ctx === 'object' ? ctx : {}),
        slot,
        activeImg: targetImg,
    });

    const isFavState = (targetImg) => {
        if (favoriteStateCheckerFn) {
            try { return Boolean(favoriteStateCheckerFn(freshCtx(targetImg))); } catch { /* 忽略 */ }
        }
        const favKey = `${ctx?.mesId ?? ''}:${ctx?.outerSwipeId ?? ''}:${ctx?.planSwipeId ?? ''}:${slot?.slotId || ''}:${targetImg?.imageId || ''}`;
        return favoritedKeys.has(favKey);
    };

    const renderLb = () => {
        const img = images[currentIdx];
        const multi = images.length > 1;
        const hasValidSeed = img.seed !== null && img.seed !== undefined && Number.isFinite(Number(img.seed));
        const seedText = hasValidSeed ? `Seed: ${img.seed}` : 'Seed: 未知';
        const sizeText = String(slot?.prompt?.size || '').trim() || '未知';
        const presetText = resolvePresetDisplayLabel(resolveImageEffectivePresetId({ image: img, slot, path: img?.path }));
        const slotText = String(slot?.slotId || '').trim();
        const favOn = isFavState(img);
        const charPrompts = (Array.isArray(slot?.prompt?.characters) ? slot.prompt.characters : [])
            .map(c => String(c?.tags || '').trim())
            .filter(Boolean);
        const detailRows = [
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
                <img class="ccore-lb-img" src="${escapeHtml(getInlineImageUrl(img.path))}" alt="${escapeHtml(slotText)}" />
                <div class="ccore-lb-top">
                    <div class="ccore-lb-info">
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
                        <button type="button" class="ccore-lb-btn" data-lb="inpaint" title="局部重绘 / 表情差分">🖌 局部重绘</button>
                        <button type="button" class="ccore-lb-btn" data-lb="download" title="下载原图">⤓ 下载</button>
                        <button type="button" class="ccore-lb-btn${detailsOpen ? ' is-active' : ''}" data-lb="more" title="更多信息" aria-expanded="${detailsOpen ? 'true' : 'false'}">ℹ 更多信息</button>
                    </div>
                </div>
                <div class="ccore-lb-details">
                    <div class="ccore-lb-details-title">${escapeHtml(slotText ? `槽位 ${slotText}` : '图片信息')}</div>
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
                await downloadLightboxImageResource(document, {
                    path: targetImg?.path || '',
                    src: imgEl?.src || '',
                    title: `${slot?.slotId || 'image'}_${targetImg?.imageId || ''}`,
                });
            } catch (err) {
                showToast(err?.message || '下载失败', 'error');
            }
        });
        dlg.querySelector('[data-lb="fav"]')?.addEventListener('click', async (e) => {
            e.stopPropagation();
            const targetImg = images[currentIdx];
            const nextState = !isFavState(targetImg);
            let handled = true;
            if (favoriteHandlerFn) {
                try {
                    const res = await favoriteHandlerFn({
                        mesId: ctx?.mesId,
                        outerSwipeId: ctx?.outerSwipeId,
                        planSwipeId: ctx?.planSwipeId,
                        slotId: slot?.slotId,
                        image: targetImg,
                        favorited: nextState,
                    });
                    if (res === false) handled = false;
                } catch { handled = false; }
            }
            window.dispatchEvent(new CustomEvent('ccore-image-favorite-click', {
                detail: {
                    mesId: ctx?.mesId,
                    outerSwipeId: ctx?.outerSwipeId,
                    planSwipeId: ctx?.planSwipeId,
                    slotId: slot?.slotId,
                    image: targetImg,
                    favorited: nextState,
                },
            }));
            if (handled) {
                const favKey = `${ctx?.mesId ?? ''}:${ctx?.outerSwipeId ?? ''}:${ctx?.planSwipeId ?? ''}:${slot?.slotId || ''}:${targetImg?.imageId || ''}`;
                if (nextState) favoritedKeys.add(favKey);
                else favoritedKeys.delete(favKey);
            }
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

    const closeLb = () => {
        if (dlg.open) dlg.close();
        dlg.remove();
    };

    // 切图：先加载目标图，加载完成后再替换显示（旧图保留到新图就绪，避免黑闪）
    let lbSwitchToken = 0;
    const switchTo = (nextIdx) => {
        if (nextIdx < 0 || nextIdx >= images.length) return;
        const target = images[nextIdx];
        const token = ++lbSwitchToken;
        const url = getInlineImageUrl(target.path);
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
    document.body.appendChild(dlg);
    dlg.showModal();
}

function buildCcPillButton({ iconClass = '', label = '', title = '', className = '', onClick }) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ccore-cc-btn${className ? ` ${className}` : ''}`;
    if (title) btn.title = title;
    const parts = [];
    if (iconClass) parts.push(`<i class="${iconClass}"></i>`);
    if (label) parts.push(`<span>${escapeHtml(label)}</span>`);
    btn.innerHTML = parts.join('');
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick?.(e, btn);
    });
    return btn;
}

/**
 * 构建空槽位（无图状态）的轻量 Cc 胶囊按钮
 */
function buildEmptySlotElement({ mesId, outerSwipeId, planSwipeId, slot, runtime }) {
    const isGenerating = runtime.status === 'generating';
    const hasError = runtime.status === 'error' && !!runtime.error;
    const previewDesc = slot.prompt?.scene
        || slot.prompt?.characters?.map(c => c.tags).filter(Boolean).join(' / ')
        || slot.anchor?.quote
        || '生成配图';

    const pill = document.createElement('div');
    pill.className = 'ccore-inline-image-pill ccore-cc-pill';
    pill.setAttribute(IMAGE_CARD_ATTR, '1');
    pill.setAttribute('data-mesid', String(mesId));
    pill.setAttribute('data-slot-id', slot.slotId);

    if (isGenerating) {
        const label = runtime.progressText || '生成中…';
        pill.appendChild(buildCcPillButton({
            iconClass: 'fa-solid fa-spinner fa-spin',
            label,
            title: '正在生图（点击中止）',
            onClick: () => abortSlotGeneration(mesId, outerSwipeId, planSwipeId, slot.slotId),
        }));
    } else if (hasError) {
        pill.appendChild(buildCcPillButton({
            iconClass: 'fa-solid fa-triangle-exclamation',
            label: '重试',
            title: `生图失败（点击重试）：${runtime.error}`,
            className: 'danger',
            onClick: () => generateSlotImage(mesId, outerSwipeId, planSwipeId, slot.slotId),
        }));
    } else {
        pill.appendChild(buildCcPillButton({
            iconClass: 'fa-regular fa-image',
            label: '生成',
            title: `生成配图：${previewDesc}`,
            onClick: () => generateSlotImage(mesId, outerSwipeId, planSwipeId, slot.slotId),
        }));
    }

    pill.appendChild(buildCcPillButton({
        iconClass: 'fa-solid fa-pen-to-square',
        title: `编辑配图槽位 ${slot.slotId}`,
        onClick: () => openImageSlotEditor({ mesId, outerSwipeId, planSwipeId, slotId: slot.slotId }),
    }));

    return pill;
}

function showMissingImagePill(wrap) {
    const ctx = wrap._ccoreCtx;
    if (!ctx) return;
    const { mesId, outerSwipeId, planSwipeId, slot, activeImg } = ctx;

    const missingPill = document.createElement('div');
    missingPill.className = 'ccore-inline-image-pill ccore-cc-pill';
    missingPill.setAttribute(IMAGE_CARD_ATTR, '1');
    missingPill.setAttribute('data-mesid', String(mesId));
    missingPill.setAttribute('data-slot-id', slot.slotId);

    const hint = document.createElement('span');
    hint.style.cssText = 'display:inline-flex;align-items:center;gap:4px;padding:2px 4px;opacity:0.85;';
    hint.title = activeImg?.path || '';
    hint.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i> <span>图片缺失</span>';
    missingPill.appendChild(hint);

    missingPill.appendChild(buildCcPillButton({
        iconClass: 'fa-solid fa-play',
        label: '重生',
        title: '重新生成图片',
        onClick: () => generateSlotImage(mesId, outerSwipeId, planSwipeId, slot.slotId),
    }));
    missingPill.appendChild(buildCcPillButton({
        iconClass: 'fa-solid fa-xmark',
        label: '移除',
        title: '移除失效图片记录',
        className: 'danger',
        onClick: async () => {
            if (!activeImg) return;
            await deleteSlotSingleImage(mesId, outerSwipeId, planSwipeId, slot.slotId, activeImg.imageId, { deleteDiskFile: false });
        },
    }));

    wrap.replaceWith(missingPill);
}

/**
 * 预加载并解码新图后原地替换 img.src，避免切换图片时出现消失/闪白
 */
function swapImageSrcSmooth(wrap, imgEl, nextUrl) {
    if (!nextUrl) return;
    wrap.dataset.activeImageUrl = nextUrl;

    const token = (Number(wrap._ccoreSwapToken) || 0) + 1;
    wrap._ccoreSwapToken = token;

    if (!imgEl.getAttribute('src')) {
        imgEl.src = nextUrl;
        return;
    }

    const loader = new Image();
    loader.src = nextUrl;

    const commit = () => {
        if (wrap._ccoreSwapToken !== token) return;
        imgEl.src = nextUrl;
    };

    const fail = () => {
        if (wrap._ccoreSwapToken !== token) return;
        imgEl.src = nextUrl;
    };

    if (typeof loader.decode === 'function') {
        loader.decode().then(commit).catch(() => {
            if (loader.complete && loader.naturalWidth > 0) commit();
            else {
                loader.onload = commit;
                loader.onerror = fail;
            }
        });
    } else {
        loader.onload = commit;
        loader.onerror = fail;
    }
}

/**
 * 更新已有图片包装节点的图片地址、底部按钮状态与左上角状态标（零销毁刷新）
 */
function patchSlotImageWrap(wrap, ctx) {
    const { mesId, outerSwipeId, planSwipeId, slot, activeImg, activeIdx, images, runtime } = ctx;
    wrap._ccoreCtx = ctx;

    const slotKey = `${mesId}:${slot.slotId}`;
    wrap.classList.toggle('is-controls-open', openControlsKeys.has(slotKey));

    const imgEl = wrap.querySelector('.ccore-inline-image-img');
    if (imgEl) {
        imgEl.alt = slot.prompt?.scene || slot.slotId;
        const nextUrl = getInlineImageUrl(activeImg.path);
        if (wrap.dataset.activeImageUrl !== nextUrl) {
            swapImageSrcSmooth(wrap, imgEl, nextUrl);
        }
    }

    // 1. 红心状态
    const favBtn = wrap.querySelector('[data-act="favorite"]');
    if (favBtn) {
        const isFav = isCtxFavorited(ctx);
        favBtn.classList.toggle('is-active', isFav);
        favBtn.innerHTML = `<i class="${isFav ? 'fa-solid' : 'fa-regular'} fa-heart"></i>`;
        favBtn.title = isFav ? '取消收藏' : '收藏';
    }

    // 2. 多图切换条显隐与页码
    const switchGroup = wrap.querySelector('[data-group="switch"]');
    const counterEl = wrap.querySelector('.ccore-img-counter');
    if (switchGroup && counterEl) {
        if (images.length > 1) {
            switchGroup.style.display = 'inline-flex';
            counterEl.textContent = `${activeIdx + 1}/${images.length}`;
        } else {
            switchGroup.style.display = 'none';
            counterEl.textContent = '';
        }
    }

    // 3. 将生成中 / 打断 / 报错统一合并到「重绘」按钮，移出图片时顺滑缩回右下角
    const isGenerating = runtime.status === 'generating';
    const hasError = runtime.status === 'error' && !!runtime.error;
    wrap.classList.toggle('is-generating', isGenerating);
    wrap.classList.toggle('is-error', !isGenerating && hasError);

    const regenBtn = wrap.querySelector('[data-act="regen"]');
    if (regenBtn) {
        if (isGenerating) {
            regenBtn.dataset.state = 'generating';
            regenBtn.classList.remove('danger');
            regenBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
            regenBtn.title = `${runtime.progressText || '正在生图…'}（点击中止）`;
        } else if (hasError) {
            regenBtn.dataset.state = 'error';
            regenBtn.classList.add('danger');
            regenBtn.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i>';
            regenBtn.title = `生图失败（点击重试）：${runtime.error}`;
        } else {
            regenBtn.dataset.state = 'idle';
            regenBtn.classList.remove('danger');
            regenBtn.innerHTML = '<i class="fa-solid fa-play"></i>';
            regenBtn.title = '再生成 1 张追加到此槽位';
        }
    }
}

/**
 * 构建有图状态的纯净图片包装（全部交互通过 wrap._ccoreCtx 读取最新状态，支持原地无闪切图）
 */
function buildSlotImageWrap(ctx) {
    const { mesId, slot } = ctx;
    const wrap = document.createElement('div');
    wrap.className = 'ccore-inline-image-wrap';
    wrap.setAttribute(IMAGE_CARD_ATTR, '1');
    wrap.setAttribute('data-mesid', String(mesId));
    wrap.setAttribute('data-slot-id', slot.slotId);

    const imgEl = document.createElement('img');
    imgEl.className = 'ccore-inline-image-img';
    imgEl.loading = 'lazy';
    imgEl.decoding = 'async';
    imgEl.addEventListener('click', (e) => {
        e.stopPropagation();
        if (supportsHoverFine()) return;
        const cur = wrap._ccoreCtx;
        if (!cur) return;
        const slotKey = `${cur.mesId}:${cur.slot.slotId}`;
        const nextOpen = !wrap.classList.contains('is-controls-open');
        wrap.classList.toggle('is-controls-open', nextOpen);
        if (nextOpen) openControlsKeys.add(slotKey);
        else openControlsKeys.delete(slotKey);
    });
    imgEl.addEventListener('error', () => showMissingImagePill(wrap));
    wrap.appendChild(imgEl);

    // 底部透明操作栏（左：收藏红心；中：多图 ‹ 1/N ›；右：重绘 / 编辑 / 删图）；大图预览按钮单独置于右上角
    const bar = document.createElement('div');
    bar.className = 'ccore-img-bar-bottom';

    const leftGroup = document.createElement('div');
    leftGroup.className = 'ccore-img-bar-group';
    const favBtn = buildCcPillButton({
        iconClass: 'fa-regular fa-heart',
        title: '收藏（预留接口）',
        onClick: async (_e, btn) => {
            const cur = wrap._ccoreCtx;
            if (!cur) return;
            const favKey = `${cur.mesId}:${cur.outerSwipeId}:${cur.planSwipeId}:${cur.slot.slotId}:${cur.activeImg.imageId}`;
            const nextState = !isCtxFavorited(cur);
            let handledResult = true;
            if (favoriteHandlerFn) {
                const res = await favoriteHandlerFn({
                    mesId: cur.mesId,
                    outerSwipeId: cur.outerSwipeId,
                    planSwipeId: cur.planSwipeId,
                    slotId: cur.slot.slotId,
                    image: cur.activeImg,
                    favorited: nextState,
                });
                if (res === false) handledResult = false;
            }
            window.dispatchEvent(new CustomEvent('ccore-image-favorite-click', {
                detail: {
                    mesId: cur.mesId,
                    outerSwipeId: cur.outerSwipeId,
                    planSwipeId: cur.planSwipeId,
                    slotId: cur.slot.slotId,
                    image: cur.activeImg,
                    favorited: nextState,
                },
            }));
            if (handledResult) {
                if (nextState) favoritedKeys.add(favKey);
                else favoritedKeys.delete(favKey);
                btn.classList.toggle('is-active', nextState);
                btn.innerHTML = `<i class="${nextState ? 'fa-solid' : 'fa-regular'} fa-heart"></i>`;
            }
        },
    });
    favBtn.setAttribute('data-act', 'favorite');
    leftGroup.appendChild(favBtn);

    const midGroup = document.createElement('div');
    midGroup.className = 'ccore-img-bar-group';
    midGroup.setAttribute('data-group', 'switch');
    midGroup.appendChild(buildCcPillButton({
        label: '‹',
        title: '上一张',
        onClick: () => {
            const cur = wrap._ccoreCtx;
            if (cur) switchSlotActiveImage(cur.mesId, cur.outerSwipeId, cur.planSwipeId, cur.slot.slotId, -1);
        },
    }));
    const counter = document.createElement('span');
    counter.className = 'ccore-img-counter';
    midGroup.appendChild(counter);
    midGroup.appendChild(buildCcPillButton({
        label: '›',
        title: '下一张',
        onClick: () => {
            const cur = wrap._ccoreCtx;
            if (cur) switchSlotActiveImage(cur.mesId, cur.outerSwipeId, cur.planSwipeId, cur.slot.slotId, 1);
        },
    }));

    const rightGroup = document.createElement('div');
    rightGroup.className = 'ccore-img-bar-group';
    const regenBtn = buildCcPillButton({
        iconClass: 'fa-solid fa-play',
        title: '再生成 1 张追加到此槽位',
        onClick: () => {
            const cur = wrap._ccoreCtx;
            if (!cur) return;
            if (cur.runtime?.status === 'generating') {
                abortSlotGeneration(cur.mesId, cur.outerSwipeId, cur.planSwipeId, cur.slot.slotId);
            } else {
                generateSlotImage(cur.mesId, cur.outerSwipeId, cur.planSwipeId, cur.slot.slotId);
            }
        },
    });
    regenBtn.setAttribute('data-act', 'regen');
    rightGroup.appendChild(regenBtn);

    const editBtn = buildCcPillButton({
        iconClass: 'fa-solid fa-pen-to-square',
        title: '编辑配图槽位',
        onClick: () => {
            const cur = wrap._ccoreCtx;
            if (cur) openImageSlotEditor({ mesId: cur.mesId, outerSwipeId: cur.outerSwipeId, planSwipeId: cur.planSwipeId, slotId: cur.slot.slotId });
        },
    });
    editBtn.setAttribute('data-act', 'edit');
    rightGroup.appendChild(editBtn);

    const delBtn = buildCcPillButton({
        iconClass: 'fa-solid fa-trash-can',
        title: '删除当前这张图片',
        className: 'danger',
        onClick: async () => {
            const cur = wrap._ccoreCtx;
            if (!cur) return;
            const body = document.createElement('div');
            body.textContent = '确定永久删除当前这张图片吗？';
            const delPopup = new Popup(body, POPUP_TYPE.CONFIRM, '', {
                okButton: '删除',
                cancelButton: '取消',
            });
            delPopup.dlg?.classList.add('ccore-st-popup');
            const res = await delPopup.show();
            if (res !== POPUP_RESULT.AFFIRMATIVE) return;
            await deleteSlotSingleImage(cur.mesId, cur.outerSwipeId, cur.planSwipeId, cur.slot.slotId, cur.activeImg.imageId, { deleteDiskFile: true });
            showToast('已删除图片', 'success');
        },
    });
    delBtn.setAttribute('data-act', 'delete');
    rightGroup.appendChild(delBtn);

    bar.append(leftGroup, midGroup, rightGroup);
    wrap.appendChild(bar);

    // 顶部通栏渐变黑影 + 右上角独立大图预览按钮
    const topBar = document.createElement('div');
    topBar.className = 'ccore-img-bar-top';
    const expandBtn = buildCcPillButton({
        iconClass: 'fa-solid fa-expand',
        title: '查看大图预览',
        onClick: () => {
            const cur = wrap._ccoreCtx;
            if (cur) openImageLightbox(cur.slot, cur.activeImg.imageId, cur);
        },
    });
    expandBtn.setAttribute('data-act', 'expand');
    topBar.appendChild(expandBtn);
    wrap.appendChild(topBar);

    patchSlotImageWrap(wrap, ctx);
    return wrap;
}

/**
 * 若目标元素已处于期望锚点位置，则跳过 DOM 移动以免浏览器重绘图片
 */
function ensureMountedAtAnchor(el, mesTextEl, located, afterCursors) {
    const targetPara = located.paragraph;
    if (!targetPara || (!targetPara.insertBeforeNode && !targetPara.insertAfterNode)) {
        if (el.parentNode !== mesTextEl || el.nextSibling !== null) {
            mesTextEl.appendChild(el);
        }
        return;
    }

    if (located.at === 'before') {
        const refNode = targetPara.insertBeforeNode;
        if (refNode && refNode.parentNode) {
            if (el.parentNode !== refNode.parentNode || el.nextSibling !== refNode) {
                refNode.parentNode.insertBefore(el, refNode);
            }
        } else if (el.parentNode !== mesTextEl || el.nextSibling !== null) {
            mesTextEl.appendChild(el);
        }
        return;
    }

    const cursorKey = `${located.para}:after`;
    const anchorNode = afterCursors.get(cursorKey) || targetPara.insertAfterNode;
    if (anchorNode && anchorNode.parentNode) {
        if (el.parentNode !== anchorNode.parentNode || el !== anchorNode.nextSibling) {
            anchorNode.parentNode.insertBefore(el, anchorNode.nextSibling);
        }
        afterCursors.set(cursorKey, el);
    } else if (el.parentNode !== mesTextEl || el.nextSibling !== null) {
        mesTextEl.appendChild(el);
    }
}

/**
 * 清理指定节点（或整个聊天容器）下仅属于行内配图的 DOM 节点
 * @param {Element} [rootEl]
 */
export function removeInlineImageCardsIn(rootEl = null) {
    const scope = rootEl || document.getElementById('chat');
    if (!scope) return;
    scope.querySelectorAll(`[${IMAGE_CARD_ATTR}="1"]`).forEach(el => el.remove());
}

/**
 * 移除聊天区全部自有行内配图节点
 */
export function removeAllInlineImageCards() {
    removeInlineImageCardsIn(null);
}

/**
 * 渲染单条消息的行内配图（有图槽位原地增量更新+预加载换图，同段落多槽位按 slots 顺序保序注入）
 * @param {number} mesId
 */
export function renderInlineImagesForMessage(mesId) {
    const idx = Number(mesId);
    if (!Number.isInteger(idx) || idx < 0) return;

    const mesEl = document.querySelector(`#chat .mes[mesid="${CSS.escape(String(idx))}"]`);
    if (!mesEl) return;
    const mesTextEl = mesEl.querySelector('.mes_text');
    if (!mesTextEl) return;

    if (!shouldRenderInlineImages()) {
        removeInlineImageCardsIn(mesEl);
        return;
    }

    ensureHostUiCss();
    ensureInlineImageCss();
    syncDisplaySize();

    const active = getActiveImagePlan(idx, getOuterSwipeId(idx));
    if (!active || !Array.isArray(active.plan?.slots) || active.plan.slots.length === 0) {
        removeInlineImageCardsIn(mesEl);
        return;
    }

    // 收集既有配图 DOM 节点，供原地平滑更新（避免先删再插引发图片闪烁）
    const existingBySlot = new Map();
    mesEl.querySelectorAll(`[${IMAGE_CARD_ATTR}="1"]`).forEach((el) => {
        const sid = el.getAttribute('data-slot-id');
        if (sid && !existingBySlot.has(sid)) {
            existingBySlot.set(sid, el);
        } else {
            el.remove();
        }
    });

    const { plan, outerSwipeId, planSwipeId } = active;
    const paragraphs = extractDomParagraphs(mesTextEl);
    const afterCursors = new Map();

    for (const slot of plan.slots) {
        const runtime = getSlotRuntimeState(idx, outerSwipeId, planSwipeId, slot.slotId);
        const images = Array.isArray(slot.images) ? slot.images : [];
        const activeIdx = images.length > 0
            ? Math.max(0, images.findIndex(img => img.imageId === slot.activeImageId))
            : -1;
        const activeImg = activeIdx >= 0 ? images[activeIdx] : null;
        const located = locateAnchorInParagraphs(paragraphs, slot.anchor);

        const existingEl = existingBySlot.get(slot.slotId);
        if (existingEl) existingBySlot.delete(slot.slotId);

        let slotEl;
        if (activeImg) {
            const ctx = {
                mesId: idx,
                outerSwipeId,
                planSwipeId,
                slot,
                activeImg,
                activeIdx,
                images,
                runtime,
            };
            if (existingEl && existingEl.classList.contains('ccore-inline-image-wrap')) {
                patchSlotImageWrap(existingEl, ctx);
                slotEl = existingEl;
            } else {
                if (existingEl) existingEl.remove();
                slotEl = buildSlotImageWrap(ctx);
            }
        } else {
            if (existingEl) existingEl.remove();
            slotEl = buildEmptySlotElement({
                mesId: idx,
                outerSwipeId,
                planSwipeId,
                slot,
                runtime,
            });
        }

        ensureMountedAtAnchor(slotEl, mesTextEl, located, afterCursors);
    }

    // 清理已从方案中删除的旧槽位 DOM
    existingBySlot.forEach(el => el.remove());
}

/**
 * 渲染当前 DOM 中所有消息的行内配图
 */
export function renderInlineImagesForAllMessages() {
    if (!shouldRenderInlineImages()) {
        removeAllInlineImageCards();
        return;
    }
    syncDisplaySize();
    const nodes = document.querySelectorAll('#chat .mes');
    nodes.forEach(el => {
        const id = Number(el.getAttribute('mesid'));
        if (Number.isInteger(id) && id >= 0) {
            renderInlineImagesForMessage(id);
        }
    });
}

/**
 * 防抖调度行内配图刷新（单条或全量）
 * @param {number|null} [mesId=null]
 */
export function scheduleInlineImagesRender(mesId = null) {
    if (mesId === null || mesId === undefined || mesId === '') {
        pendingAll = true;
    } else {
        const idx = Number(mesId);
        if (Number.isInteger(idx) && idx >= 0) pendingMesIds.add(idx);
    }

    if (scheduleTimer) clearTimeout(scheduleTimer);
    scheduleTimer = setTimeout(() => {
        scheduleTimer = null;
        const doAll = pendingAll;
        const ids = [...pendingMesIds];
        pendingAll = false;
        pendingMesIds.clear();

        if (doAll) {
            renderInlineImagesForAllMessages();
        } else {
            for (const id of ids) renderInlineImagesForMessage(id);
        }
    }, 80);
}

function setupInlineImageObserver() {
    const chatEl = document.getElementById('chat');
    if (!chatEl) {
        setTimeout(setupInlineImageObserver, 500);
        return;
    }
    if (chatObserver) chatObserver.disconnect();

    chatObserver = new MutationObserver((mutations) => {
        if (!shouldRenderInlineImages()) return;
        const affectedIds = [];
        for (const m of mutations) {
            for (const node of (m.addedNodes || [])) {
                if (node.nodeType === 1 && node.classList?.contains('mes')) {
                    const id = Number(node.getAttribute('mesid'));
                    if (Number.isInteger(id) && id >= 0) affectedIds.push(id);
                }
            }
        }
        if (affectedIds.length === 0) return;

        for (const id of affectedIds) {
            observerPendingIds.add(id);
        }

        if (observerTimer) clearTimeout(observerTimer);
        observerTimer = setTimeout(() => {
            observerTimer = null;
            const ids = [...observerPendingIds];
            observerPendingIds.clear();
            for (const id of ids) {
                renderInlineImagesForMessage(id);
            }
        }, 200);
    });

    chatObserver.observe(chatEl, { childList: true });
}

/**
 * 初始化正文行内配图渲染与自愈监听（幂等）
 */
export function initInlineImageRenderer() {
    if (initialized) return;
    initialized = true;

    ensureHostUiCss();
    ensureInlineImageCss();
    syncDisplaySize();
    setupInlineImageObserver();

    // 触屏点图片外部自动收起底部操作栏
    document.addEventListener('pointerdown', (e) => {
        if (openControlsKeys.size === 0) return;
        const target = e.target;
        if (target instanceof Element && target.closest('.ccore-inline-image-wrap')) return;
        openControlsKeys.clear();
        document.querySelectorAll('.ccore-inline-image-wrap.is-controls-open')
            .forEach(el => el.classList.remove('is-controls-open'));
    }, true);

    window.addEventListener(FLOOR_MODULES_UPDATED_EVENT, (e) => {
        const kind = e?.detail?.kind;
        if (kind && kind !== 'images') return;
        scheduleInlineImagesRender(e?.detail?.mesId ?? null);
    });

    window.addEventListener('ccore-image-slot-state-changed', (e) => {
        const mesId = e?.detail?.mesId;
        if (mesId !== undefined && mesId !== null) {
            renderInlineImagesForMessage(mesId);
        }
    });

    window.addEventListener('ccore-image-config-changed', () => {
        syncDisplaySize();
        scheduleInlineImagesRender(null);
    });

    window.addEventListener('ccore-image-favorites-changed', () => {
        document.querySelectorAll('.ccore-inline-image-wrap').forEach((wrap) => {
            const cur = wrap._ccoreCtx;
            const favBtn = wrap.querySelector('[data-act="favorite"]');
            if (!cur || !favBtn) return;
            const isFav = isCtxFavorited(cur);
            favBtn.classList.toggle('is-active', isFav);
            favBtn.innerHTML = `<i class="${isFav ? 'fa-solid' : 'fa-regular'} fa-heart"></i>`;
            favBtn.title = isFav ? '取消收藏' : '收藏';
        });
    });

    if (shouldRenderInlineImages()) {
        renderInlineImagesForAllMessages();
    }

    debugLog(LOG_TAG, '行内配图渲染器已初始化');
}
