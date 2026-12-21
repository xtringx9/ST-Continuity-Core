// src/shared/imageLightboxUtils.js
// 统一大图灯箱的共享样式注入与通用工具（正文 / 番外 / 多媒体工作台共用）。

import { fetchImageBlob } from './imageBridge.js';
import { extensionFolderPath } from '../singleton/configManager.js';

export const UNIFIED_LB_CSS_ID = 'ccore-unified-lightbox-css';
const UNIFIED_LB_CSS_VERSION = 5;
const UNIFIED_LB_CRITICAL_ID = 'ccore-unified-lightbox-critical';

/**
 * 向目标文档注入统一灯箱样式（若已存在则跳过）
 * @param {Document} [doc]
 */
export function ensureUnifiedLightboxCss(doc) {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d?.head) return;

    // 先同步注入关键样式：避免首次打开时 <link> 尚未加载，<dialog> 用 UA 默认白底闪一下，
    // 同时保证图片圆角即使外部样式未就绪也立即生效。
    if (!d.getElementById(UNIFIED_LB_CRITICAL_ID)) {
        const s = d.createElement('style');
        s.id = UNIFIED_LB_CRITICAL_ID;
        s.textContent = `
            dialog.ccore-img-lightbox {
                position: fixed; inset: 0; margin: 0; padding: 0;
                width: 100vw; height: 100vh; max-width: none; max-height: none;
                border: none; border-radius: 0; background: transparent; color: #fff;
                overflow: hidden; outline: none;
            }
            dialog.ccore-img-lightbox[open] { display: block; }
            dialog.ccore-img-lightbox::backdrop { background: rgba(0, 0, 0, 0.86); }
            .ccore-lb-stage {
                position: absolute; left: 50%; top: 50%;
                transform: translate(-50%, -50%);
                display: inline-flex; align-items: center; justify-content: center;
                max-width: 94vw; max-height: 92vh;
                line-height: 0;
                border-radius: 12px; overflow: hidden;
            }
            .ccore-lb-img {
                display: block; max-width: 94vw; max-height: 92vh;
                width: auto; height: auto; object-fit: contain;
                border-radius: 12px;
            }
            .ccore-lb-top, .ccore-lb-bottom {
                position: absolute; left: 0; right: 0; z-index: 12;
                opacity: 0; pointer-events: none;
            }
            .ccore-lb-top { top: 0; }
            .ccore-lb-bottom { bottom: 0; }
            .ccore-lb-details {
                position: absolute; opacity: 0; pointer-events: none;
            }
        `;
        d.head.appendChild(s);
    }

    if (d.getElementById(UNIFIED_LB_CSS_ID)) return;
    const link = d.createElement('link');
    link.id = UNIFIED_LB_CSS_ID;
    link.rel = 'stylesheet';
    const baseHref = typeof document !== 'undefined' ? document.baseURI : d.baseURI;
    link.href = new URL(`${extensionFolderPath}/assets/css/image-lightbox.css?v=${UNIFIED_LB_CSS_VERSION}`, baseHref).href;
    d.head.appendChild(link);
}

/**
 * 判断当前是否精细指针 + hover（桌面鼠标），用于区分 hover 显示与点击切换操作层
 * @returns {boolean}
 */
export function supportsHoverFine() {
    try {
        return typeof window !== 'undefined'
            && typeof window.matchMedia === 'function'
            && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    } catch {
        return false;
    }
}

/**
 * 下载灯箱当前图片：优先取原始文件路径（带鉴权），失败时回退当前 img src
 * @param {Document} doc
 * @param {{ path?: string, src?: string, title?: string }} options
 */
export async function downloadLightboxImageResource(doc, { path = '', src = '', title = '' } = {}) {
    let blob = null;
    let filename = '';
    const cleanPath = String(path || '').trim();
    if (cleanPath) {
        try {
            const fetched = await fetchImageBlob(cleanPath);
            blob = fetched.blob;
            filename = cleanPath.split('/').pop() || '';
        } catch { /* 回退 */ }
    }
    if (!blob && src) {
        try {
            const res = await fetch(src);
            if (res.ok) blob = await res.blob();
        } catch { /* 忽略 */ }
    }
    if (!blob) throw new Error('下载失败：无法读取图片');
    const url = URL.createObjectURL(blob);
    const a = doc.createElement('a');
    a.href = url;
    a.download = filename || `${String(title || 'image').replace(/[^\w\u4e00-\u9fa5-]+/g, '_') || 'image'}.png`;
    doc.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
}
