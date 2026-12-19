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
const FA_CLONE_ATTR = 'data-ccore-fa-clone';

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

function ensureFontAwesomeInDoc(doc) {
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

function openExtraLightbox(doc, slot, startImageId) {
    if (!doc?.body) return;
    const images = Array.isArray(slot?.images) ? slot.images : [];
    if (images.length === 0) return;

    doc.querySelector('dialog.ccore-img-lightbox')?.remove();
    let currentIdx = Math.max(0, images.findIndex(img => img.imageId === startImageId));
    const dlg = doc.createElement('dialog');
    dlg.className = 'ccore-img-lightbox';

    const closeLb = () => {
        try { if (dlg.open) dlg.close(); } catch { /* 忽略 */ }
        dlg.remove();
    };

    const renderLb = () => {
        const img = images[currentIdx];
        const multi = images.length > 1;
        const seedText = img.seed !== null && img.seed !== undefined ? `Seed: ${img.seed}` : 'Seed: 未知';
        dlg.innerHTML = `
            <div class="ccore-img-lightbox-body">
                <img class="ccore-img-lightbox-img" src="${escapeHtml(toFetchUrl(img.path))}" alt="${escapeHtml(slot.slotId)}" />
            </div>
            <div class="ccore-img-lightbox-bar">
                ${multi ? '<button type="button" class="ccore-cc-btn ccore-cc-box" data-lb="prev" title="上一张">‹ 上一张</button>' : ''}
                <span>${currentIdx + 1} / ${images.length} · ${escapeHtml(slot.prompt?.size || '')} · ${escapeHtml(seedText)}</span>
                ${multi ? '<button type="button" class="ccore-cc-btn ccore-cc-box" data-lb="next" title="下一张">下一张 ›</button>' : ''}
                <button type="button" class="ccore-cc-btn ccore-cc-box" data-lb="close" title="关闭">✕ 关闭</button>
            </div>
        `;
        dlg.querySelector('[data-lb="prev"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            currentIdx = (currentIdx - 1 + images.length) % images.length;
            renderLb();
        });
        dlg.querySelector('[data-lb="next"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            currentIdx = (currentIdx + 1) % images.length;
            renderLb();
        });
        dlg.querySelector('[data-lb="close"]')?.addEventListener('click', closeLb);
    };

    dlg.addEventListener('cancel', (e) => {
        e.preventDefault();
        closeLb();
    });
    dlg.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft' && images.length > 1) {
            currentIdx = (currentIdx - 1 + images.length) % images.length;
            renderLb();
        } else if (e.key === 'ArrowRight' && images.length > 1) {
            currentIdx = (currentIdx + 1) % images.length;
            renderLb();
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
            pill.className = 'ccore-cc-pill ccore-inline-image-pill';
            pill.setAttribute(EXTRA_IMG_CARD_ATTR, '1');
            pill.setAttribute(INLINE_IMG_CARD_ATTR, '1');
            pill.setAttribute('data-slot-id', slot.slotId);

            const isGen = runtime.status === 'generating';
            const isErr = runtime.status === 'error' && !!runtime.error;

            if (isGen) {
                const abortBtn = buildCcPillButton(doc, {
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
                const previewDesc = slot.prompt?.scene || slot.anchor?.quote || slot.slotId;
                const genBtn = buildCcPillButton(doc, {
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

            const editBtn = buildCcPillButton(doc, {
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
            onClick: () => openExtraLightbox(doc, slot, currentImg.imageId),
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
                : (runtime.status === 'error' ? 'fa-solid fa-triangle-exclamation' : 'fa-solid fa-play');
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
