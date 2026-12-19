// src/services/image/extraInlineImageRenderer.js
// 番外文章（图文阅读器「番外」& 生成内容总览）行内配图卡片渲染与交互控制器。
// 与 ST 宿主页 inlineImageRenderer 复用同一套 ccore-host-ui.css / inline-image-cards.css / FontAwesome 图标（零 backdrop-filter）。

import configManager from '../../singleton/configManager.js';
import { toFetchUrl } from '../../shared/imageBridge.js';
import {
    extractDomParagraphs,
    locateAnchorInParagraphs,
} from './paragraphAnchor.js';
import {
    removeSlotFromExtraPlan,
    switchExtraSlotActiveImage,
} from './extraImageStore.js';
import {
    getExtraSlotRuntimeState,
    abortExtraSlotGeneration,
    generateExtraSlotImage,
    deleteExtraSlotSingleImage,
} from './extraImageService.js';
import {
    isCcoreImageFavorited,
    toggleCcoreImageFavorite,
} from './imageFavoriteBridge.js';
import { ensureInlineImageCss, openImageSlotEditor } from '../../ui/imageSlotEditorModal.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';

const EXTRA_IMG_CARD_ATTR = 'data-ccore-extra-img-card';
const INLINE_IMG_CARD_ATTR = 'data-ccore-inline-image';
const EXTRA_LIGHTBOX_STYLE_ID = 'ccore-extra-inline-lightbox-style';
const FA_CLONE_ATTR = 'data-ccore-fa-clone';

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function syncDisplayMaxWidth(doc) {
    if (!doc?.documentElement) return;
    const width = Number(configManager.getImageConfig()?.display?.maxWidth) || 420;
    doc.documentElement.style.setProperty('--ccore-img-max-width', `${width}px`);
}

function ensureFontAwesomeInDoc(doc) {
    if (!doc?.head || typeof document === 'undefined' || doc === document) return;
    if (doc.head.querySelector(`link[${FA_CLONE_ATTR}="1"]`)) return;
    const links = Array.from(document.head.querySelectorAll('link[rel="stylesheet"]'));
    for (const srcLink of links) {
        const href = srcLink.href || srcLink.getAttribute('href') || '';
        if (!/font-?awesome|\/all(\.min)?\.css/i.test(href)) continue;
        const clone = doc.createElement('link');
        clone.rel = 'stylesheet';
        clone.href = srcLink.href;
        clone.setAttribute(FA_CLONE_ATTR, '1');
        doc.head.appendChild(clone);
    }
}

function ensureExtraInlineAssets(doc) {
    if (!doc?.head) return;
    ensureInlineImageCss(doc);
    ensureFontAwesomeInDoc(doc);
    syncDisplayMaxWidth(doc);
    if (doc.getElementById(EXTRA_LIGHTBOX_STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = EXTRA_LIGHTBOX_STYLE_ID;
    style.textContent = `
        dialog.ccore-extra-lightbox {
            border: 1px solid var(--border-color, rgba(128, 128, 128, 0.35));
            border-radius: 10px;
            padding: 10px;
            max-width: 92vw;
            max-height: 92vh;
            background: var(--bg-card, #18181c);
            color: var(--text-primary, #f3f4f6);
            box-shadow: 0 12px 36px rgba(0, 0, 0, 0.45);
            margin: auto;
        }
        dialog.ccore-extra-lightbox::backdrop {
            background: rgba(0, 0, 0, 0.72);
        }
        .ccore-extra-lightbox-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            margin-bottom: 8px;
            font-size: 12px;
        }
        .ccore-extra-lightbox-img {
            display: block;
            max-width: 86vw;
            max-height: 78vh;
            object-fit: contain;
            border-radius: 6px;
        }
    `;
    doc.head.appendChild(style);
}

function openExtraLightbox(doc, img, slot) {
    if (!doc?.body || !img?.path) return;
    doc.querySelector('dialog.ccore-extra-lightbox')?.remove();
    const dlg = doc.createElement('dialog');
    dlg.className = 'ccore-extra-lightbox';
    const title = slot?.prompt?.scene || slot?.slotId || '番外配图';
    dlg.innerHTML = `
        <div class="ccore-extra-lightbox-head">
            <span>${escapeHtml(title)}</span>
            <button type="button" class="btn-secondary" data-act="close" style="padding:2px 8px;font-size:12px;">✕</button>
        </div>
        <img class="ccore-extra-lightbox-img" src="${escapeHtml(toFetchUrl(img.path))}" alt="${escapeHtml(title)}" />
    `;
    const close = () => {
        try { if (dlg.open) dlg.close(); } catch { /* 忽略 */ }
        dlg.remove();
    };
    dlg.querySelector('[data-act="close"]')?.addEventListener('click', close);
    dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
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

/**
 * 在番外阅读容器内渲染或刷新全部行内配图卡片（复用 ST 主界面样式与 FontAwesome 图标）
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

    const slots = Array.isArray(plan?.slots) ? plan.slots : [];
    if (slots.length === 0) return;

    const paragraphs = extractDomParagraphs(articleEl);
    const afterCursors = new Map();

    const buildExtraTarget = () => ({
        genName,
        extraVersionId,
        sourceText,
        onChanged: () => onRefresh?.(),
    });

    for (const slot of slots) {
        const runtime = readOnly
            ? { status: 'idle' }
            : getExtraSlotRuntimeState(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slot.slotId);
        const images = Array.isArray(slot.images) ? slot.images : [];
        let activeIdx = images.length > 0
            ? Math.max(0, images.findIndex(im => im.imageId === slot.activeImageId))
            : -1;
        const located = locateAnchorInParagraphs(paragraphs, slot.anchor);

        if (activeIdx < 0) {
            if (readOnly) continue;
            const pill = doc.createElement('div');
            pill.className = 'ccore-cc-capsule ccore-inline-image-pill';
            pill.setAttribute(EXTRA_IMG_CARD_ATTR, '1');
            pill.setAttribute(INLINE_IMG_CARD_ATTR, '1');
            pill.setAttribute('data-slot-id', slot.slotId);

            const isGen = runtime.status === 'generating';
            const isErr = runtime.status === 'error' && !!runtime.error;

            if (isGen) {
                const abortBtn = buildCcPillButton(doc, {
                    iconClass: 'fa-solid fa-spinner fa-spin',
                    label: '中止',
                    title: '正在生图，点击中止',
                    onClick: () => {
                        abortExtraSlotGeneration(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slot.slotId);
                    },
                });
                abortBtn.setAttribute('data-act', 'abort');
                pill.appendChild(abortBtn);
            } else if (isErr) {
                const retryBtn = buildCcPillButton(doc, {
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
                const genBtn = buildCcPillButton(doc, {
                    iconClass: 'fa-solid fa-paintbrush',
                    label: slot.slotId,
                    title: slot.prompt?.scene || '生成图片',
                    onClick: () => {
                        generateExtraSlotImage(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slot.slotId);
                    },
                });
                genBtn.setAttribute('data-act', 'generate');
                pill.appendChild(genBtn);
            }

            const editBtn = buildCcPillButton(doc, {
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
            pill.appendChild(editBtn);

            const delBtn = buildCcPillButton(doc, {
                iconClass: 'fa-solid fa-trash-can',
                title: '删除该槽位',
                className: 'danger',
                onClick: async () => {
                    const ok = await confirmWithDialog(doc, {
                        title: '删除槽位',
                        message: `确定删除番外配图槽位「${escapeHtml(slot.slotId)}」？`,
                        confirmText: '删除',
                    });
                    if (!ok) return;
                    removeSlotFromExtraPlan(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slot.slotId);
                    onRefresh?.();
                },
            });
            delBtn.setAttribute('data-act', 'delete');
            pill.appendChild(delBtn);

            mountCardAtAnchor(pill, articleEl, located, afterCursors);
            continue;
        }

        // 已出图卡片（与 ST 正文行内图同构）
        let currentImg = images[activeIdx];
        const wrap = doc.createElement('div');
        wrap.className = 'ccore-inline-image-wrap';
        wrap.setAttribute(EXTRA_IMG_CARD_ATTR, '1');
        wrap.setAttribute(INLINE_IMG_CARD_ATTR, '1');
        wrap.setAttribute('data-slot-id', slot.slotId);
        if (runtime.status === 'generating') wrap.classList.add('is-generating');
        if (runtime.status === 'error' && runtime.error) wrap.classList.add('is-error');

        const imgEl = doc.createElement('img');
        imgEl.className = 'ccore-inline-image-img';
        imgEl.loading = 'lazy';
        imgEl.decoding = 'async';
        imgEl.src = toFetchUrl(currentImg.path);
        imgEl.alt = slot.prompt?.scene || slot.slotId;
        imgEl.addEventListener('click', () => {
            wrap.classList.toggle('is-controls-open');
        });
        wrap.appendChild(imgEl);

        const topBar = doc.createElement('div');
        topBar.className = 'ccore-img-bar-top';
        const expandBtn = buildCcPillButton(doc, {
            iconClass: 'fa-solid fa-expand',
            title: '查看大图预览',
            onClick: () => openExtraLightbox(doc, currentImg, slot),
        });
        expandBtn.setAttribute('data-act', 'expand');
        topBar.appendChild(expandBtn);
        wrap.appendChild(topBar);

        const bottomBar = doc.createElement('div');
        bottomBar.className = 'ccore-img-bar-bottom';

        const leftGroup = doc.createElement('div');
        leftGroup.className = 'ccore-img-bar-group';
        const initFav = isCcoreImageFavorited(currentImg.path);
        const favBtn = buildCcPillButton(doc, {
            iconClass: initFav ? 'fa-solid fa-heart' : 'fa-regular fa-heart',
            title: initFav ? '取消收藏' : '收藏',
            className: initFav ? 'is-active' : '',
            onClick: (_e, btn) => {
                const nextFav = toggleCcoreImageFavorite({
                    path: currentImg.path,
                    cat: 'ccore_chat',
                    label: `番外 ${genName} · ${slot.slotId}`,
                });
                setBtnIconAndLabel(doc, btn, nextFav ? 'fa-solid fa-heart' : 'fa-regular fa-heart');
                btn.title = nextFav ? '取消收藏' : '收藏';
                btn.classList.toggle('is-active', nextFav);
                showToast(doc, nextFav ? '已收藏 ♥' : '已取消收藏', nextFav ? 'success' : 'info');
            },
        });
        favBtn.setAttribute('data-act', 'favorite');
        leftGroup.appendChild(favBtn);
        bottomBar.appendChild(leftGroup);

        const midGroup = doc.createElement('div');
        midGroup.className = 'ccore-img-bar-group';
        midGroup.setAttribute('data-group', 'switch');
        const counterEl = doc.createElement('span');
        counterEl.className = 'ccore-img-counter';

        const syncLocalImageView = () => {
            currentImg = images[activeIdx];
            imgEl.src = toFetchUrl(currentImg.path);
            counterEl.textContent = `${activeIdx + 1}/${images.length}`;
            const favOn = isCcoreImageFavorited(currentImg.path);
            setBtnIconAndLabel(doc, favBtn, favOn ? 'fa-solid fa-heart' : 'fa-regular fa-heart');
            favBtn.title = favOn ? '取消收藏' : '收藏';
            favBtn.classList.toggle('is-active', favOn);
        };

        if (images.length > 1) {
            midGroup.appendChild(buildCcPillButton(doc, {
                label: '‹',
                title: '上一张',
                onClick: () => {
                    if (readOnly) {
                        activeIdx = (activeIdx - 1 + images.length) % images.length;
                        syncLocalImageView();
                    } else {
                        switchExtraSlotActiveImage(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slot.slotId, -1);
                        onRefresh?.();
                    }
                },
            }));
            counterEl.textContent = `${activeIdx + 1}/${images.length}`;
            midGroup.appendChild(counterEl);
            midGroup.appendChild(buildCcPillButton(doc, {
                label: '›',
                title: '下一张',
                onClick: () => {
                    if (readOnly) {
                        activeIdx = (activeIdx + 1) % images.length;
                        syncLocalImageView();
                    } else {
                        switchExtraSlotActiveImage(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slot.slotId, 1);
                        onRefresh?.();
                    }
                },
            }));
        } else {
            midGroup.style.display = 'none';
        }
        bottomBar.appendChild(midGroup);

        const rightGroup = doc.createElement('div');
        rightGroup.className = 'ccore-img-bar-group';
        if (!readOnly) {
            const regenIcon = runtime.status === 'generating'
                ? 'fa-solid fa-spinner fa-spin'
                : (runtime.status === 'error' ? 'fa-solid fa-triangle-exclamation' : 'fa-solid fa-arrows-rotate');
            const regenBtn = buildCcPillButton(doc, {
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

            const editBtn = buildCcPillButton(doc, {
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

            const delBtn = buildCcPillButton(doc, {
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

        mountCardAtAnchor(wrap, articleEl, located, afterCursors);
    }
}
