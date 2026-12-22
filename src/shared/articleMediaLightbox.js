// src/shared/articleMediaLightbox.js
// 阅读器 / 番外通用全屏与灯箱增强（突破 ChatReader iframe 边界，真正铺满宿主页视口）：
//   1) <svg> 图表全屏灯箱（挂载在宿主页顶层 document.body，缩放/平移/适应/下载 SVG/ESC 关闭）
//   2) 整页 HTML 阅读 iframe (.ccore-doc-frame-wrap) 无重载宿主页级全屏（参照 IframeModal.setPhoneFullscreen，
//      退出按钮参照「沉浸式阅读」.reader-immersive-exit 的半透明小圆钮）

const STYLE_ID = 'ccore-article-media-lightbox-style';
const SVG_BRIDGE_INSTALLED_KEY = '__ccoreArticleSvgBridgeInstalled';

function getHostDoc(fallbackDoc) {
    return (typeof document !== 'undefined' && document?.body) ? document : fallbackDoc;
}

export function ensureArticleMediaLightboxCss(doc) {
    if (!doc?.head || doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
.ccore-doc-frame-wrap {
    position: relative;
    width: 100%;
}
.ccore-doc-frame-wrap.is-vh-doc {
    height: 100%;
}
.ccore-doc-frame-wrap.is-doc-fullscreen {
    position: fixed;
    inset: 0;
    width: 100vw;
    width: 100dvw;
    height: 100vh;
    height: 100dvh;
    z-index: 99999;
    background: var(--bg-app, #111827);
    border-radius: 0;
    overflow: hidden;
    box-shadow: none;
}
.ccore-doc-frame-wrap.is-doc-fullscreen > iframe.ccore-gen-doc {
    width: 100% !important;
    height: 100% !important;
    min-height: 0 !important;
    border-radius: 0 !important;
}
.ccore-svg-wrap {
    position: relative;
    display: block;
    width: 100%;
    margin: 8px 0;
}
.ccore-svg-wrap > svg {
    display: block;
    cursor: zoom-in;
}
.ccore-media-fs-btn {
    position: absolute;
    top: 8px;
    right: 14px;
    z-index: 10;
    width: 24px;
    height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: rgba(0, 0, 0, 0.28);
    color: #fff;
    font-size: 12px;
    line-height: 1;
    cursor: pointer;
    opacity: 0.22;
    transition: opacity 0.15s ease, background-color 0.15s ease;
    user-select: none;
}
.ccore-media-fs-btn:hover,
.ccore-media-fs-btn:focus-visible,
.ccore-doc-frame-wrap:hover > .ccore-media-fs-btn,
.ccore-svg-wrap:hover > .ccore-media-fs-btn {
    opacity: 0.82;
    background: rgba(0, 0, 0, 0.55);
}
/* 退出全屏按钮：参照「沉浸式阅读」.reader-immersive-exit 极简半透明小圆钮 */
.ccore-doc-frame-wrap.is-doc-fullscreen > .ccore-media-fs-btn {
    position: fixed;
    top: 8px;
    right: 16px;
    z-index: 100001;
    width: 22px;
    height: 22px;
    font-size: 11px;
    background: rgba(0, 0, 0, 0.28);
    color: #fff;
    opacity: 0.16;
}
.ccore-doc-frame-wrap.is-doc-fullscreen > .ccore-media-fs-btn:hover,
.ccore-doc-frame-wrap.is-doc-fullscreen > .ccore-media-fs-btn:focus-visible {
    opacity: 0.78;
    background: rgba(0, 0, 0, 0.55);
}
dialog.ccore-svg-lightbox {
    position: fixed;
    inset: 0;
    width: 100vw;
    width: 100dvw;
    height: 100vh;
    height: 100dvh;
    max-width: none;
    max-height: none;
    margin: 0;
    padding: 0;
    border: 0;
    background: rgba(10, 12, 18, 0.94);
    color: #f3f4f6;
    overflow: hidden;
}
dialog.ccore-svg-lightbox::backdrop {
    background: transparent;
}
/* SVG 灯箱右上角退出按钮：参照 .reader-immersive-exit */
.ccore-svg-lb-exit {
    position: fixed;
    top: 10px;
    right: 16px;
    z-index: 3;
    width: 24px;
    height: 24px;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: rgba(0, 0, 0, 0.32);
    color: #fff;
    font-size: 12px;
    line-height: 1;
    cursor: pointer;
    opacity: 0.25;
    transition: opacity 0.15s ease, background-color 0.15s ease;
}
.ccore-svg-lb-exit:hover,
.ccore-svg-lb-exit:focus-visible {
    opacity: 0.85;
    background: rgba(0, 0, 0, 0.6);
}
.ccore-svg-lb-bar {
    position: fixed;
    bottom: 14px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 2;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 10px;
    border-radius: 999px;
    background: rgba(17, 24, 39, 0.78);
    border: 1px solid rgba(255, 255, 255, 0.14);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    font-size: 12px;
    opacity: 0.45;
    transition: opacity 0.15s ease;
}
.ccore-svg-lb-bar:hover,
.ccore-svg-lb-bar:focus-within {
    opacity: 1;
}
.ccore-svg-lb-btn {
    padding: 3px 9px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.2);
    background: rgba(31, 41, 55, 0.85);
    color: #f3f4f6;
    font-size: 12px;
    line-height: 1.2;
    cursor: pointer;
    white-space: nowrap;
}
.ccore-svg-lb-btn:hover {
    background: rgba(55, 65, 81, 0.95);
}
.ccore-svg-lb-zoom {
    min-width: 44px;
    text-align: center;
    font-variant-numeric: tabular-nums;
    color: #e5e7eb;
}
.ccore-svg-lb-stage {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    padding: 24px 20px 58px;
    box-sizing: border-box;
    cursor: grab;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
}
.ccore-svg-lb-stage.is-dragging {
    cursor: grabbing;
}
.ccore-svg-lb-canvas {
    flex-shrink: 0;
    transform-origin: center center;
    display: flex;
    align-items: center;
    justify-content: center;
    user-select: none;
    -webkit-user-select: none;
}
.ccore-svg-lb-canvas * {
    user-select: none;
    -webkit-user-select: none;
}
.ccore-svg-lb-canvas > svg {
    display: block;
    box-shadow: 0 12px 36px rgba(0, 0, 0, 0.45);
    border-radius: 6px;
}
    `.trim();
    doc.head.appendChild(style);
}

/**
 * 突破 ChatReader 外层模态 iframe，参照 IframeModal.setPhoneFullscreen 将其临时撑满宿主页 100dvw × 100dvh。
 * 仅修改外层容器与 iframe 的样式，不销毁或重载任何 iframe。
 */
function setHostModalFrameFullscreen(iframeDoc, on) {
    const outerFrame = iframeDoc?.defaultView?.frameElement;
    if (!outerFrame) return;
    const outerContainer = outerFrame.parentElement;
    const outerBackdrop = outerContainer?.parentElement;

    if (on) {
        if (!outerFrame.__ccPrevFsStyle) {
            outerFrame.__ccPrevFsStyle = {
                frame: {
                    width: outerFrame.style.width,
                    height: outerFrame.style.height,
                    maxWidth: outerFrame.style.maxWidth,
                    maxHeight: outerFrame.style.maxHeight,
                },
                container: outerContainer ? {
                    width: outerContainer.style.width,
                    height: outerContainer.style.height,
                    maxWidth: outerContainer.style.maxWidth,
                    maxHeight: outerContainer.style.maxHeight,
                    borderRadius: outerContainer.style.borderRadius,
                    boxShadow: outerContainer.style.boxShadow,
                } : null,
                backdrop: outerBackdrop ? {
                    padding: outerBackdrop.style.padding,
                } : null,
            };
        }
        Object.assign(outerFrame.style, {
            width: '100dvw',
            height: '100dvh',
            maxWidth: '100dvw',
            maxHeight: '100dvh',
        });
        if (outerContainer) {
            Object.assign(outerContainer.style, {
                width: '100dvw',
                height: '100dvh',
                maxWidth: '100dvw',
                maxHeight: '100dvh',
                borderRadius: '0',
                boxShadow: 'none',
            });
        }
        if (outerBackdrop) {
            outerBackdrop.style.padding = '0';
        }
    } else {
        const prev = outerFrame.__ccPrevFsStyle;
        if (!prev) return;
        Object.assign(outerFrame.style, prev.frame);
        if (outerContainer && prev.container) {
            Object.assign(outerContainer.style, prev.container);
        }
        if (outerBackdrop && prev.backdrop) {
            outerBackdrop.style.padding = prev.backdrop.padding;
        }
        delete outerFrame.__ccPrevFsStyle;
    }
}

function isSubstantialSvg(svg) {
    if (!svg || svg.nodeType !== 1) return false;
    if (svg.closest('button, .ccore-cc-pill, .ccore-svg-wrap, .ccore-svg-lightbox')) return false;
    const vb = String(svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    if (vb.length === 4 && Number.isFinite(vb[2]) && Number.isFinite(vb[3]) && (vb[2] >= 80 || vb[3] >= 80)) {
        return true;
    }
    const wAttr = String(svg.getAttribute('width') || '').trim();
    const hAttr = String(svg.getAttribute('height') || '').trim();
    if (wAttr.endsWith('%') || hAttr.endsWith('%')) return true;
    const wNum = parseFloat(wAttr);
    const hNum = parseFloat(hAttr);
    if ((Number.isFinite(wNum) && wNum >= 80) || (Number.isFinite(hNum) && hNum >= 80)) return true;
    const rect = svg.getBoundingClientRect?.();
    if (rect && (rect.width >= 80 || rect.height >= 80)) return true;
    return false;
}

/**
 * 打开宿主页顶层 SVG 全屏灯箱（突破 ChatReader iframe 范围；真矢量重栅格缩放 25%–1200%、
 * 光标锚点滚轮缩放、双指捏合缩放、1:1 原始尺寸、拖拽平移、双击适应、下载 SVG、ESC 关闭）
 * @param {Document} doc 当前阅读器文档（仅作回退）
 * @param {SVGElement|string} svgSource
 */
export function openSvgLightbox(doc, svgSource) {
    const targetDoc = getHostDoc(doc);
    if (!targetDoc?.body || !svgSource) return;
    ensureArticleMediaLightboxCss(targetDoc);

    const svgMarkup = typeof svgSource === 'string'
        ? svgSource.trim()
        : String(svgSource.outerHTML || '').trim();
    if (!svgMarkup || !/^<svg\b/i.test(svgMarkup)) return;

    targetDoc.querySelector('dialog.ccore-svg-lightbox')?.remove();
    const dlg = targetDoc.createElement('dialog');
    dlg.className = 'ccore-svg-lightbox';

    const exitBtn = targetDoc.createElement('button');
    exitBtn.type = 'button';
    exitBtn.className = 'ccore-svg-lb-exit';
    exitBtn.textContent = '✕';
    exitBtn.title = '退出全屏 (ESC)';

    const bar = targetDoc.createElement('div');
    bar.className = 'ccore-svg-lb-bar';
    const zoomOutBtn = targetDoc.createElement('button');
    zoomOutBtn.type = 'button';
    zoomOutBtn.className = 'ccore-svg-lb-btn';
    zoomOutBtn.textContent = '−';
    zoomOutBtn.title = '缩小';
    const zoomLabel = targetDoc.createElement('span');
    zoomLabel.className = 'ccore-svg-lb-zoom';
    zoomLabel.textContent = '100%';
    const zoomInBtn = targetDoc.createElement('button');
    zoomInBtn.type = 'button';
    zoomInBtn.className = 'ccore-svg-lb-btn';
    zoomInBtn.textContent = '+';
    zoomInBtn.title = '放大';
    const fitBtn = targetDoc.createElement('button');
    fitBtn.type = 'button';
    fitBtn.className = 'ccore-svg-lb-btn';
    fitBtn.textContent = '适应';
    fitBtn.title = '重置缩放与位置';
    const nativeBtn = targetDoc.createElement('button');
    nativeBtn.type = 'button';
    nativeBtn.className = 'ccore-svg-lb-btn';
    nativeBtn.textContent = '1:1';
    nativeBtn.title = '按 SVG 原始像素尺寸 1:1 显示';
    const dlBtn = targetDoc.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'ccore-svg-lb-btn';
    dlBtn.textContent = '下载 SVG';
    dlBtn.title = '保存为 .svg 文件';
    bar.append(zoomOutBtn, zoomLabel, zoomInBtn, fitBtn, nativeBtn, dlBtn);

    const stage = targetDoc.createElement('div');
    stage.className = 'ccore-svg-lb-stage';
    const canvas = targetDoc.createElement('div');
    canvas.className = 'ccore-svg-lb-canvas';
    canvas.innerHTML = svgMarkup;

    // 显式按 viewBox 计算基准像素宽高，并在缩放时直接改 width/height 触发真矢量重绘（不模糊）
    let natW = 800;
    let natH = 600;
    let baseW = 800;
    let baseH = 600;
    const clonedSvg = canvas.querySelector('svg');
    if (clonedSvg) {
        let detectedW = 0;
        let detectedH = 0;
        const vb = String(clonedSvg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
        if (vb.length === 4 && Number.isFinite(vb[2]) && Number.isFinite(vb[3]) && vb[2] > 0 && vb[3] > 0) {
            detectedW = vb[2];
            detectedH = vb[3];
        } else {
            const wRaw = String(clonedSvg.getAttribute('width') || '').trim();
            const hRaw = String(clonedSvg.getAttribute('height') || '').trim();
            const wNum = wRaw.endsWith('%') ? NaN : parseFloat(wRaw);
            const hNum = hRaw.endsWith('%') ? NaN : parseFloat(hRaw);
            if (Number.isFinite(wNum) && wNum > 0 && Number.isFinite(hNum) && hNum > 0) {
                detectedW = wNum;
                detectedH = hNum;
            } else if (typeof svgSource !== 'string' && svgSource.getBoundingClientRect) {
                const r = svgSource.getBoundingClientRect();
                if (r.width > 0 && r.height > 0) {
                    detectedW = r.width;
                    detectedH = r.height;
                }
            }
        }
        if (detectedW > 0 && detectedH > 0) {
            natW = detectedW;
            natH = detectedH;
        }
        if (!clonedSvg.getAttribute('viewBox')) {
            clonedSvg.setAttribute('viewBox', `0 0 ${natW} ${natH}`);
        }
        const win = targetDoc.defaultView || window;
        const maxW = Math.max(240, (win.innerWidth || 1200) - 48);
        const maxH = Math.max(200, (win.innerHeight || 800) - 96);
        const fitRatio = Math.min(maxW / natW, maxH / natH);
        baseW = Math.max(120, Math.round(natW * fitRatio));
        baseH = Math.max(120, Math.round(natH * fitRatio));
        clonedSvg.style.width = `${baseW}px`;
        clonedSvg.style.height = `${baseH}px`;
        clonedSvg.style.maxWidth = 'none';
        clonedSvg.style.maxHeight = 'none';
        clonedSvg.style.display = 'block';
    }

    stage.appendChild(canvas);
    dlg.append(stage, bar, exitBtn);

    let scale = 1;
    let tx = 0;
    let ty = 0;
    let didDrag = false;
    const activePointers = new Map();
    let dragStart = null;
    let pinchStart = null;

    const clampScale = (v) => Math.max(0.25, Math.min(12, Math.round(v * 1000) / 1000));
    const applyTransform = () => {
        if (clonedSvg) {
            clonedSvg.style.width = `${Math.max(40, Math.round(baseW * scale))}px`;
            clonedSvg.style.height = `${Math.max(40, Math.round(baseH * scale))}px`;
        }
        canvas.style.transform = `translate(${Math.round(tx)}px, ${Math.round(ty)}px)`;
        zoomLabel.textContent = `${Math.round(scale * 100)}%`;
    };
    const zoomAtPoint = (nextScale, clientX, clientY) => {
        const clamped = clampScale(nextScale);
        if (clamped === scale) return;
        const rect = stage.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const dx = clientX - cx;
        const dy = clientY - cy;
        const ratio = clamped / scale;
        tx = dx - (dx - tx) * ratio;
        ty = dy - (dy - ty) * ratio;
        scale = clamped;
        applyTransform();
    };
    const resetView = () => {
        scale = 1;
        tx = 0;
        ty = 0;
        applyTransform();
    };
    const closeLb = () => {
        try { if (dlg.open) dlg.close(); } catch { /* 忽略 */ }
        dlg.remove();
    };

    zoomOutBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        scale = clampScale(scale / 1.25);
        applyTransform();
    });
    zoomInBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        scale = clampScale(scale * 1.25);
        applyTransform();
    });
    fitBtn.addEventListener('click', (e) => { e.stopPropagation(); resetView(); });
    nativeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        scale = clampScale(natW / baseW);
        tx = 0;
        ty = 0;
        applyTransform();
    });
    exitBtn.addEventListener('click', (e) => { e.stopPropagation(); closeLb(); });
    dlBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = targetDoc.createElement('a');
        a.href = url;
        a.download = `ccore_diagram_${Date.now()}.svg`;
        targetDoc.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    stage.addEventListener('wheel', (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : (1 / 1.12);
        zoomAtPoint(scale * factor, e.clientX, e.clientY);
    }, { passive: false });

    const getPinchMetrics = () => {
        const pts = [...activePointers.values()];
        if (pts.length < 2) return null;
        const dx = pts[1].x - pts[0].x;
        const dy = pts[1].y - pts[0].y;
        return {
            dist: Math.hypot(dx, dy) || 1,
            midX: (pts[0].x + pts[1].x) / 2,
            midY: (pts[0].y + pts[1].y) / 2,
        };
    };

    stage.addEventListener('dragstart', (e) => e.preventDefault());
    stage.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        try { stage.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
        if (activePointers.size === 1) {
            didDrag = false;
            dragStart = { x: e.clientX, y: e.clientY, tx, ty };
            pinchStart = null;
            if (e.target !== stage) stage.classList.add('is-dragging');
        } else if (activePointers.size === 2) {
            didDrag = true;
            dragStart = null;
            const pm = getPinchMetrics();
            pinchStart = pm ? { ...pm, scale, tx, ty } : null;
        }
    });
    stage.addEventListener('pointermove', (e) => {
        if (!activePointers.has(e.pointerId)) return;
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (activePointers.size === 2 && pinchStart) {
            const pm = getPinchMetrics();
            if (!pm) return;
            const nextScale = clampScale(pinchStart.scale * (pm.dist / pinchStart.dist));
            const rect = stage.getBoundingClientRect();
            const cx = rect.left + rect.width / 2;
            const cy = rect.top + rect.height / 2;
            const startDx = pinchStart.midX - cx;
            const startDy = pinchStart.midY - cy;
            const ratio = nextScale / pinchStart.scale;
            tx = (pm.midX - cx) - (startDx - pinchStart.tx) * ratio;
            ty = (pm.midY - cy) - (startDy - pinchStart.ty) * ratio;
            scale = nextScale;
            applyTransform();
            return;
        }
        if (activePointers.size === 1 && dragStart) {
            const mx = e.clientX - dragStart.x;
            const my = e.clientY - dragStart.y;
            if (Math.abs(mx) > 3 || Math.abs(my) > 3) {
                didDrag = true;
                stage.classList.add('is-dragging');
            }
            if (didDrag) {
                tx = dragStart.tx + mx;
                ty = dragStart.ty + my;
                applyTransform();
            }
        }
    });
    const endDrag = (e) => {
        activePointers.delete(e.pointerId);
        try { stage.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
        if (activePointers.size < 2) pinchStart = null;
        if (activePointers.size === 1) {
            const [rem] = activePointers.values();
            dragStart = { x: rem.x, y: rem.y, tx, ty };
        } else {
            dragStart = null;
            stage.classList.remove('is-dragging');
        }
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
    stage.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        resetView();
    });
    dlg.addEventListener('cancel', (e) => {
        e.preventDefault();
        closeLb();
    });

    targetDoc.body.appendChild(dlg);
    dlg.showModal();
    applyTransform();
}

function installIframeSvgZoomBridge(doc) {
    const win = doc?.defaultView;
    if (!win || win[SVG_BRIDGE_INSTALLED_KEY]) return;
    win[SVG_BRIDGE_INSTALLED_KEY] = true;
    win.addEventListener('message', (ev) => {
        const d = ev?.data;
        if (!d || d.__ccore !== 'ccExtraSvgZoom' || typeof d.svgHtml !== 'string') return;
        openSvgLightbox(doc, d.svgHtml);
    });
}

function bindDocFrameFullscreen(doc, wrap) {
    if (!wrap || wrap.getAttribute('data-ccore-fs-bound') === '1') return;
    wrap.setAttribute('data-ccore-fs-bound', '1');

    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'ccore-media-fs-btn';
    btn.textContent = '⤢';
    btn.title = '全屏阅读';

    let onEsc = null;
    const setFullscreen = (on) => {
        wrap.classList.toggle('is-doc-fullscreen', on);
        setHostModalFrameFullscreen(doc, on);
        btn.textContent = on ? '✕' : '⤢';
        btn.title = on ? '退出全屏 (ESC)' : '全屏阅读';
        if (on && !onEsc) {
            onEsc = (e) => {
                if (e.key === 'Escape') {
                    e.stopPropagation();
                    setFullscreen(false);
                }
            };
            doc.addEventListener('keydown', onEsc, true);
            doc.defaultView?.addEventListener('keydown', onEsc, true);
            const hostDoc = getHostDoc(doc);
            if (hostDoc && hostDoc !== doc) hostDoc.addEventListener('keydown', onEsc, true);
        } else if (!on && onEsc) {
            doc.removeEventListener('keydown', onEsc, true);
            doc.defaultView?.removeEventListener('keydown', onEsc, true);
            const hostDoc = getHostDoc(doc);
            if (hostDoc && hostDoc !== doc) hostDoc.removeEventListener('keydown', onEsc, true);
            onEsc = null;
        }
    };

    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setFullscreen(!wrap.classList.contains('is-doc-fullscreen'));
    });

    wrap.appendChild(btn);
}

/**
 * 为阅读器/番外容器内的 HTML 阅读 iframe 和 <svg> 图表挂载宿主页级全屏/灯箱入口。
 * @param {Document} doc
 * @param {HTMLElement} containerEl
 */
export function enhanceArticleMediaLightbox(doc, containerEl) {
    if (!doc || !containerEl) return;
    ensureArticleMediaLightboxCss(doc);
    installIframeSvgZoomBridge(doc);

    // 若上一次全屏所在元素已在切页/重渲染中被移除，自动恢复外层模态 iframe 尺寸，防止卡在全屏
    if (!doc.querySelector('.ccore-doc-frame-wrap.is-doc-fullscreen')) {
        setHostModalFrameFullscreen(doc, false);
    }

    // 1) 整页 HTML 阅读 iframe 无重载宿主页全屏按钮
    containerEl.querySelectorAll('.ccore-doc-frame-wrap').forEach((wrap) => {
        bindDocFrameFullscreen(doc, wrap);
    });

    // 2) Markdown / 正文直出 <svg> 全屏灯箱入口（右上角极简圆钮 + 双击 SVG）
    const svgs = Array.from(containerEl.querySelectorAll('svg'));
    for (const svg of svgs) {
        if (!isSubstantialSvg(svg)) continue;
        const wrap = doc.createElement('div');
        wrap.className = 'ccore-svg-wrap';
        svg.parentNode?.insertBefore(wrap, svg);
        wrap.appendChild(svg);

        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'ccore-media-fs-btn';
        btn.textContent = '⤢';
        btn.title = '全屏缩放查看 SVG';
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openSvgLightbox(doc, svg);
        });
        wrap.appendChild(btn);

        svg.addEventListener('dblclick', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openSvgLightbox(doc, svg);
        });
    }
}
