// src/shared/ImageTransformDialog.js
// 可复用图片编辑弹窗（局部重绘 / 表情差分）：
//   供工作台图片灯箱、正文内/番外行内大图灯箱及后续任意图片查看入口调用。
//   样式对齐 editor-shell 弹窗变量与布局（独立样式注入，不污染宿主页面）。
//   保存时支持：另存为新图（保留原图，两张图）或替换原图。

import configManager from '../singleton/configManager.js';
import { getRequestHeaders } from '../../../../../../script.js';
import { normalizeImageConfig } from '../config/imageConfigTemplate.js';
import { listAvailablePresets, resolveImageEffectivePresetId } from '../services/image/presetResolver.js';
import { generateImage, augmentImage } from '../services/image/imageProvider.js';
import { NAI_EMOTIONS, NAI_EMOTION_LEVELS } from '../services/image/naiDirectorPayload.js';
import {
    IMAGE_FOLDERS,
    generateImageId,
    uploadImage,
    fetchImageBlob,
    normalizeImagePath,
} from './imageBridge.js';
import { showToast } from './Toast.js';
import { errorLog } from '../utils/logger.js';

const STYLE_ID = 'ccore-image-transform-styles';
const FOLLOW_DEFAULT_PRESET = '__DEFAULT__';

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function ensureStyles(doc) {
    if (!doc?.head || doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
        dialog.cc-xt-dialog {
            --xt-bg-card: var(--bg-card, #27272a);
            --xt-bg-panel: var(--bg-panel, var(--bg-card, #202126));
            --xt-border: var(--border-color, rgba(128, 128, 128, 0.35));
            --xt-text: var(--text-primary, #f4f4f5);
            --xt-text-2: var(--text-secondary, #a1a1aa);
            --xt-muted: var(--text-muted, #8b8b94);
            --xt-accent: var(--accent-color, #3b82f6);
            --xt-accent-hover: var(--accent-hover, var(--accent-color, #2563eb));
            --xt-on-accent: #fff;
            --xt-input-bg: var(--bg-input, var(--bg-card, rgba(0, 0, 0, 0.18)));
            --xt-hover: var(--bg-hover, rgba(128, 128, 128, 0.16));
            --xt-shadow: var(--shadow-md, 0 16px 48px rgba(0, 0, 0, 0.35));
            margin: auto;
            padding: 0;
            width: min(94vw, 880px);
            max-width: min(94vw, 880px);
            max-height: 92vh;
            border-radius: 10px;
            border: 1px solid var(--xt-border);
            background: var(--xt-bg-card);
            color: var(--xt-text);
            font-family: inherit;
            accent-color: var(--xt-accent);
            overflow: hidden;
            box-shadow: var(--xt-shadow);
            box-sizing: border-box;
        }
        dialog.cc-xt-dialog[open] {
            display: flex;
            flex-direction: column;
        }
        dialog.cc-xt-dialog::backdrop {
            background: rgba(0, 0, 0, 0.6);
        }
        .cc-xt-dialog * { box-sizing: border-box; }
        .cc-xt-head {
            display: flex;
            align-items: center;
            gap: 12px;
            padding: 8px 14px;
            border-bottom: 1px solid var(--xt-border);
            background: var(--xt-bg-panel);
            flex: 0 0 auto;
            flex-wrap: wrap;
        }
        .cc-xt-head-left {
            display: flex;
            align-items: baseline;
            gap: 10px;
            min-width: 0;
            flex: 1 1 180px;
            flex-wrap: wrap;
        }
        .cc-xt-title {
            margin: 0;
            font-size: 15px;
            font-weight: 600;
            color: var(--xt-text);
            white-space: nowrap;
        }
        .cc-xt-sub {
            font-size: 12px;
            color: var(--xt-text-2);
            min-width: 0;
            max-width: 100%;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .cc-xt-close {
            background: none;
            border: none;
            color: var(--xt-muted);
            font-size: 20px;
            line-height: 1;
            cursor: pointer;
            padding: 2px 6px;
            border-radius: 6px;
            flex: 0 0 auto;
        }
        .cc-xt-close:hover {
            color: var(--xt-text);
            background: var(--xt-hover);
        }
        .cc-xt-body {
            flex: 1 1 auto;
            min-height: 0;
            overflow-y: auto;
            padding: 12px 14px 14px;
            display: flex;
            flex-direction: column;
            gap: 10px;
        }
        .cc-xt-tabs {
            display: flex;
            gap: 6px;
            flex-wrap: wrap;
            flex: 0 0 auto;
        }
        .cc-xt-tab {
            padding: 6px 14px;
            border-radius: 8px;
            border: 1px solid var(--xt-border);
            background: transparent;
            color: var(--xt-text-2);
            cursor: pointer;
            font-size: 13px;
        }
        .cc-xt-tab:hover { background: var(--xt-hover); color: var(--xt-text); }
        .cc-xt-tab.active {
            background: var(--xt-accent);
            border-color: var(--xt-accent);
            color: var(--xt-on-accent);
        }
        .cc-xt-grid {
            display: grid;
            grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr);
            gap: 14px;
            align-items: start;
        }
        @media (max-width: 760px) {
            .cc-xt-grid { grid-template-columns: minmax(0, 1fr); }
        }
        .cc-xt-preview {
            min-width: 0;
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .cc-xt-canvas-wrap {
            display: flex;
            flex-direction: column;
            gap: 8px;
            align-items: flex-start;
        }
        .cc-xt-canvas-wrap canvas,
        .cc-xt-src-img,
        .cc-xt-thumb img {
            display: block;
            align-self: flex-start;
            width: min(100%, var(--xt-media-natural-w, 100%), calc(var(--xt-media-max-h, 260px) * var(--xt-media-ratio, 1)));
            height: auto;
            max-width: 100%;
            max-height: var(--xt-media-max-h, 260px);
            aspect-ratio: var(--xt-media-aspect, auto);
            object-fit: contain;
            border-radius: 8px;
            border: 1px solid var(--xt-border);
        }
        .cc-xt-canvas-wrap canvas {
            --xt-media-max-h: 46vh;
            cursor: crosshair;
            touch-action: none;
            background: #111;
        }
        .cc-xt-src-img {
            --xt-media-max-h: 48vh;
        }
        .cc-xt-toolbar {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
            font-size: 12px;
            color: var(--xt-text-2);
        }
        .cc-xt-toolbar input[type="range"] { width: 130px; }
        .cc-xt-hint {
            font-size: 12px;
            line-height: 1.5;
            color: var(--xt-muted);
        }
        .cc-xt-loading {
            padding: 26px 12px;
            text-align: center;
            color: var(--xt-muted);
            font-size: 13px;
        }
        .cc-xt-controls {
            min-width: 0;
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .cc-xt-field {
            display: flex;
            flex-direction: column;
            gap: 4px;
            min-width: 0;
        }
        .cc-xt-field label {
            font-size: 12px;
            font-weight: 600;
            color: var(--xt-text-2);
        }
        .cc-xt-dialog input[type="text"],
        .cc-xt-dialog input[type="number"],
        .cc-xt-dialog select,
        .cc-xt-dialog textarea {
            width: 100%;
            padding: 6px 8px;
            border: 1px solid var(--xt-border);
            border-radius: 6px;
            background: var(--xt-input-bg);
            color: var(--xt-text);
            font-size: 12.5px;
            font-family: inherit;
            outline: none;
        }
        .cc-xt-dialog textarea { resize: vertical; min-height: 54px; }
        .cc-xt-dialog input:focus,
        .cc-xt-dialog select:focus,
        .cc-xt-dialog textarea:focus {
            border-color: var(--xt-accent);
        }
        .cc-xt-row2 {
            display: grid;
            grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
            gap: 8px;
        }
        .cc-xt-row3 {
            display: grid;
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 8px;
        }
        @media (max-width: 520px) {
            .cc-xt-row2, .cc-xt-row3 { grid-template-columns: minmax(0, 1fr); }
        }
        .cc-xt-run-row {
            display: flex;
            flex-wrap: wrap;
            gap: 8px;
            align-items: center;
            margin-top: 2px;
        }
        .cc-xt-check {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            font-size: 12px;
            color: var(--xt-text-2);
            cursor: pointer;
            user-select: none;
        }
        .cc-xt-check input { accent-color: var(--xt-accent); }
        .cc-xt-btn {
            padding: 6px 12px;
            border-radius: 8px;
            border: 1px solid var(--xt-border);
            background: transparent;
            color: var(--xt-text);
            font-size: 12.5px;
            cursor: pointer;
            transition: background 0.15s, border-color 0.15s, opacity 0.15s;
            white-space: nowrap;
        }
        .cc-xt-btn:hover:not(:disabled) { background: var(--xt-hover); }
        .cc-xt-btn:disabled { opacity: 0.45; cursor: not-allowed; }
        .cc-xt-btn-primary {
            background: var(--xt-accent);
            border-color: var(--xt-accent);
            color: var(--xt-on-accent);
        }
        .cc-xt-btn-primary:hover:not(:disabled) { background: var(--xt-accent-hover, var(--xt-accent)); border-color: var(--xt-accent-hover, var(--xt-accent)); }
        .cc-xt-btn-danger {
            background: rgba(239, 68, 68, 0.14);
            border-color: rgba(239, 68, 68, 0.6);
            color: #f87171;
        }
        .cc-xt-btn-danger:hover:not(:disabled) { background: rgba(239, 68, 68, 0.24); }
        .cc-xt-results {
            border-top: 1px solid var(--xt-border);
            padding-top: 10px;
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .cc-xt-results-title {
            font-size: 12.5px;
            font-weight: 600;
            color: var(--xt-text-2);
        }
        .cc-xt-thumbs {
            display: flex;
            gap: 10px;
            flex-wrap: wrap;
            align-items: flex-start;
        }
        .cc-xt-thumb {
            flex: 1 1 200px;
            min-width: 0;
            max-width: 320px;
            display: flex;
            flex-direction: column;
            align-items: flex-start;
            gap: 4px;
        }
        .cc-xt-thumb-label {
            font-size: 11.5px;
            color: var(--xt-muted);
        }
        .cc-xt-thumb img {
            --xt-media-max-h: 260px;
            cursor: zoom-in;
        }
        dialog.cc-xt-lb-dialog {
            margin: auto;
            padding: 0;
            border: none;
            background: transparent;
            max-width: 96vw;
            max-height: 96vh;
            overflow: visible;
            outline: none;
        }
        dialog.cc-xt-lb-dialog::backdrop {
            background: rgba(0, 0, 0, 0.85);
        }
        dialog.cc-xt-lb-dialog img {
            display: block;
            max-width: 94vw;
            max-height: 94vh;
            width: auto;
            height: auto;
            object-fit: contain;
            border-radius: 6px;
            cursor: zoom-out;
        }
        .cc-xt-lb-counter {
            position: absolute;
            top: 12px;
            left: 12px;
            padding: 5px 10px;
            border-radius: 8px;
            background: rgba(0, 0, 0, 0.6);
            color: #fff;
            font-size: 12px;
            line-height: 1.2;
            pointer-events: none;
        }
        .cc-xt-lb-nav {
            position: absolute;
            top: 50%;
            transform: translateY(-50%);
            width: 42px;
            height: 64px;
            border: none;
            border-radius: 8px;
            background: rgba(0, 0, 0, 0.42);
            color: #fff;
            font-size: 30px;
            line-height: 1;
            cursor: pointer;
            transition: background 0.15s ease, opacity 0.15s ease;
        }
        .cc-xt-lb-nav:hover:not(:disabled) { background: rgba(0, 0, 0, 0.6); }
        .cc-xt-lb-nav:disabled { opacity: 0.25; cursor: default; }
        .cc-xt-lb-nav.prev { left: 12px; }
        .cc-xt-lb-nav.next { right: 12px; }
        .cc-xt-foot {
            flex: 0 0 auto;
            display: flex;
            flex-direction: column;
            align-items: stretch;
            gap: 8px;
            padding: 10px 16px;
            border-top: 1px solid var(--xt-border);
            background: var(--xt-bg-panel);
        }
        .cc-xt-status {
            width: 100%;
            min-width: 0;
            font-size: 12px;
            line-height: 1.5;
            color: var(--xt-text-2);
            word-break: break-word;
        }
        .cc-xt-status:empty { display: none; }
        .cc-xt-status.is-error { color: #f87171; }
        .cc-xt-status.is-success { color: #4ade80; }
        .cc-xt-status.is-warning { color: #fbbf24; }
        dialog.cc-xt-dialog.cc-xt-st-theme {
            box-shadow: var(--xt-shadow);
        }
        dialog.cc-xt-dialog.cc-xt-st-theme .cc-xt-btn-primary,
        dialog.cc-xt-dialog.cc-xt-st-theme .cc-xt-tab.active {
            color: var(--xt-on-accent, #141414);
            font-weight: 600;
        }
        dialog.cc-xt-dialog.cc-xt-st-theme .cc-xt-btn-danger {
            color: #ff8080;
        }
        .cc-xt-foot-bar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            width: 100%;
            flex-wrap: wrap;
        }
        .cc-xt-foot-left,
        .cc-xt-foot-right {
            display: flex;
            align-items: center;
            gap: 8px;
            flex-wrap: wrap;
        }
        .cc-xt-foot-right {
            margin-left: auto;
            justify-content: flex-end;
        }
    `;
    doc.head.appendChild(style);
}

function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result || ''));
        fr.onerror = () => reject(fr.error || new Error('读取图片失败'));
        fr.readAsDataURL(blob);
    });
}

function loadImageElement(dataUrl) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('无法解码图片'));
        img.src = dataUrl;
    });
}

function normalizeFormat(format) {
    const f = String(format || 'png').toLowerCase();
    if (f === 'jpg') return 'jpeg';
    if (f === 'jpeg' || f === 'png' || f === 'webp') return f;
    return 'png';
}

function applyMediaMetrics(el, width, height) {
    if (!el) return;
    const w = Number(width);
    const h = Number(height);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
    el.style.setProperty('--xt-media-natural-w', `${w}px`);
    el.style.setProperty('--xt-media-ratio', String(w / h));
    el.style.setProperty('--xt-media-aspect', `${w} / ${h}`);
}

function findPresetForImage(presetRef, list) {
    const raw = String(presetRef ?? '').trim();
    if (!raw || raw === '__none__') return null;
    const usable = (Array.isArray(list) ? list : []).filter(p => p && p.available !== false);
    const exact = usable.find(p => p.id === raw);
    if (exact) return exact;
    let target = raw;
    if (/^ext:/i.test(target)) target = target.slice(4).trim();
    const lower = target.toLowerCase();
    if (!lower) return null;
    return usable.find(p => String(p.name || '').toLowerCase() === lower)
        || usable.find(p => String(p.externalName || '').toLowerCase() === lower)
        || null;
}

function parseRgbColor(value) {
    const raw = String(value || '').trim();
    const rgbMatch = raw.match(/rgba?\(([^)]+)\)/i);
    if (rgbMatch) {
        const parts = rgbMatch[1].split(/[\s,/]+/).map(v => parseFloat(v));
        if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) return parts.slice(0, 3);
    }
    const srgbMatch = raw.match(/color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/i);
    if (srgbMatch) {
        const parts = srgbMatch.slice(1, 4).map(v => parseFloat(v) * 255);
        if (parts.every(Number.isFinite)) return parts;
    }
    const hex = raw.replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(hex)) {
        return hex.split('').map(c => parseInt(c + c, 16));
    }
    if (/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex)) {
        return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
    }
    return null;
}

function pickReadableTextColor(topWin, color, fallback = '#141414') {
    let resolved = color;
    try {
        const topDoc = topWin?.document;
        if (topDoc?.body && color) {
            const probe = topDoc.createElement('span');
            probe.style.cssText = 'position:absolute;left:-9999px;top:-9999px;visibility:hidden;pointer-events:none;';
            probe.style.color = color;
            topDoc.body.appendChild(probe);
            const computed = topWin.getComputedStyle(probe).color;
            probe.remove();
            if (computed) resolved = computed;
        }
    } catch { /* 忽略取色失败 */ }
    const rgb = parseRgbColor(resolved);
    if (!rgb) return fallback;
    const linear = rgb.map(v => {
        const c = Math.max(0, Math.min(255, v)) / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
    return luminance > 0.45 ? '#141414' : '#ffffff';
}

function inferBlobFormat(blob, fallback = 'png') {
    const t = String(blob?.type || '').toLowerCase();
    if (t.includes('jpeg') || t.includes('jpg')) return 'jpeg';
    if (t.includes('webp')) return 'webp';
    if (t.includes('png')) return 'png';
    return fallback || 'png';
}

function parseReplaceTarget(rawPath) {
    const path = normalizeImagePath(rawPath);
    if (!path) return null;
    const m = path.match(/^user\/images\/([^/]+)\/([^/]+)\.([a-zA-Z0-9]+)$/);
    if (!m) return null;
    const folder = m[1];
    const base = m[2];
    const ext = m[3].toLowerCase();
    if (!['png', 'jpg', 'jpeg', 'webp'].includes(ext)) return null;
    return { folder, base, ext, path: `user/images/${folder}/${base}.${ext}` };
}

async function encodeBase64As(ext, base64, format, doc) {
    const targetExt = ext === 'jpg' ? 'jpeg' : ext;
    const curFmt = normalizeFormat(format);
    if (curFmt === targetExt) return base64;
    const img = await loadImageElement(`data:image/${curFmt};base64,${base64}`);
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const canvas = doc.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建画布编码图片');
    ctx.drawImage(img, 0, 0, w, h);
    const mime = targetExt === 'jpeg' ? 'image/jpeg' : (targetExt === 'webp' ? 'image/webp' : 'image/png');
    const url = canvas.toDataURL(mime, 0.95);
    if (targetExt === 'webp' && !/^data:image\/webp/i.test(url)) {
        throw new Error('当前浏览器不支持 WebP 编码');
    }
    const comma = url.indexOf(',');
    return comma >= 0 ? url.slice(comma + 1) : '';
}

// 精确覆盖原文件：保留原始扩展名（uploadImage 会把 jpg 归一为 jpeg，导致无法覆盖 .jpg 原文件）
async function overwriteImageFile({ base64, format, folder, filename }) {
    const response = await fetch('/api/images/upload', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            image: base64,
            format,
            ch_name: folder,
            filename,
        }),
    });
    if (!response.ok) {
        let msg = `HTTP ${response.status}`;
        try {
            const errJson = await response.json();
            if (errJson?.error) msg = `${msg}: ${errJson.error}`;
        } catch { /* 忽略 */ }
        throw new Error(`覆盖原图失败：${msg}`);
    }
    const data = await response.json();
    if (!data?.path) throw new Error('覆盖原图失败：服务端未返回文件路径');
    return {
        path: normalizeImagePath(data.path),
        imageId: filename,
    };
}

/**
 * 载入并准备原图（按 64 对齐；PNG/JPEG 且已对齐时保持原始字节）
 */
async function prepareSourceImage(source) {
    let blob = null;
    let rawBase64 = '';
    let rawFormat = 'png';
    let rawDataUrl = '';
    let sourcePath = normalizeImagePath(source?.path || '');

    if (source?.base64) {
        rawBase64 = String(source.base64).trim();
        const commaIdx = rawBase64.indexOf(',');
        if (commaIdx >= 0 && /^data:/i.test(rawBase64.slice(0, commaIdx))) {
            const mimeMatch = rawBase64.slice(0, commaIdx).match(/^data:image\/([a-z0-9+.-]+)/i);
            rawFormat = normalizeFormat(mimeMatch?.[1] || source.format);
            rawBase64 = rawBase64.slice(commaIdx + 1);
        } else {
            rawFormat = normalizeFormat(source.format);
        }
        rawDataUrl = `data:image/${rawFormat};base64,${rawBase64}`;
    } else {
        if (sourcePath) {
            const fetched = await fetchImageBlob(sourcePath);
            blob = fetched.blob;
        } else if (source?.src) {
            const res = await fetch(source.src);
            if (!res.ok) throw new Error(`读取图片失败 (HTTP ${res.status})`);
            blob = await res.blob();
        } else {
            throw new Error('缺少可用的原图来源');
        }
        rawDataUrl = await blobToDataUrl(blob);
        const comma = rawDataUrl.indexOf(',');
        rawBase64 = comma >= 0 ? rawDataUrl.slice(comma + 1) : '';
        rawFormat = inferBlobFormat(blob, source?.format || 'png');
    }
    if (!rawBase64) throw new Error('读取原图失败（内容为空）');

    const decoded = await loadImageElement(rawDataUrl);
    const rawW = decoded.naturalWidth || decoded.width;
    const rawH = decoded.naturalHeight || decoded.height;
    if (!rawW || !rawH) throw new Error('无法读取原图尺寸');

    const align64 = (v) => Math.max(64, Math.round(v / 64) * 64);
    const alignedW = align64(rawW);
    const alignedH = align64(rawH);
    const keepRaw = (rawFormat === 'png' || rawFormat === 'jpeg') && rawW === alignedW && rawH === alignedH;

    let base64 = rawBase64;
    let format = rawFormat;
    let width = rawW;
    let height = rawH;
    let resized = false;
    if (!keepRaw) {
        resized = true;
        const canvas = document.createElement('canvas');
        canvas.width = alignedW;
        canvas.height = alignedH;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('无法创建画布处理原图');
        ctx.drawImage(decoded, 0, 0, alignedW, alignedH);
        const pngUrl = canvas.toDataURL('image/png');
        base64 = pngUrl.slice(pngUrl.indexOf(',') + 1);
        format = 'png';
        width = alignedW;
        height = alignedH;
    }

    return {
        base64,
        format,
        width,
        height,
        dataUrl: `data:image/${format};base64,${base64}`,
        rawWidth: rawW,
        rawHeight: rawH,
        resized,
        path: sourcePath,
        label: String(source?.label || '').trim() || sourcePath.split('/').pop() || '原图',
        replaceTarget: parseReplaceTarget(sourcePath),
    };
}

/**
 * 将酒馆主文档的主题色应用到编辑弹窗（仅正文 / 主页面弹窗使用 ST 配色）
 * @param {HTMLDialogElement} dlg
 */
function applyStThemeToDialog(dlg) {
    if (!dlg) return;
    dlg.classList.add('cc-xt-st-theme');
    try {
        const topWin = (typeof window !== 'undefined' && window.top && window.top.document) ? window.top : window;
        const topDoc = topWin.document;
        const cs = topWin.getComputedStyle(topDoc.documentElement);
        const pick = (...names) => {
            for (const n of names) {
                const v = String(cs.getPropertyValue(n) || '').trim();
                if (v) return v;
            }
            return '';
        };
        const bg = pick('--SmartThemeBlurTintColor', '--SmartThemeChatTintColor') || '#27272a';
        const chatBg = pick('--SmartThemeBlurTintColor', '--SmartThemeChatTintColor') || bg;
        const text = pick('--SmartThemeBodyColor') || '#f4f4f5';
        const em = pick('--SmartThemeEmColor', '--SmartThemeBodyColor') || text;
        const quote = pick('--SmartThemeQuoteColor', '--SmartThemeEmColor') || '#3b82f6';
        const border = pick('--SmartThemeBorderColor') || `color-mix(in srgb, ${text} 25%, transparent)`;
        const shadow = pick('--SmartThemeShadowColor');
        const set = (name, val) => { if (val) dlg.style.setProperty(name, val); };
        set('--xt-bg-card', bg);
        set('--xt-bg-panel', chatBg);
        set('--xt-border', border);
        set('--xt-text', text);
        set('--xt-text-2', em);
        set('--xt-muted', em);
        set('--xt-accent', quote);
        set('--xt-accent-hover', `color-mix(in srgb, ${quote} 84%, white)`);
        set('--xt-on-accent', pickReadableTextColor(topWin, quote));
        set('--xt-input-bg', `color-mix(in srgb, ${bg} 84%, ${text} 8%)`);
        set('--xt-hover', `color-mix(in srgb, ${text} 12%, transparent)`);
        set('--xt-shadow', shadow ? `0 16px 48px ${shadow}` : '0 16px 48px rgba(0, 0, 0, 0.45)');
    } catch { /* 忽略主题读取失败 */ }
}

/**
 * 打开图片编辑弹窗（局部重绘 / 表情差分）
 * @param {Document} targetDoc - 弹窗挂载的文档（iframe document 或主页面 document）
 * @param {Object} options
 * @param {'inpaint'|'emotion'} [options.initialMode='inpaint']
 * @param {'iframe'|'st'} [options.theme='iframe'] - st：正文使用酒馆主主题配色；iframe：跟随所在 iframe 主题
 * @param {Object} options.source - { path?, src?, base64?, format?, label?, presetId? }
 * @param {string} [options.title='图片编辑']
 * @param {(payload: Object) => Promise<{path: string, imageId?: string}>} [options.onSaveNew]
 * @param {(payload: Object) => Promise<{path?: string}>} [options.onReplace]
 * @param {(result: Object) => void|Promise<void>} [options.onSaved]
 * @param {() => void} [options.onClose]
 * @returns {{ close: () => void }}
 */
export function openImageTransformDialog(targetDoc, options = {}) {
    const doc = targetDoc || (typeof document !== 'undefined' ? document : null);
    if (!doc?.body) throw new Error('无法打开图片编辑弹窗：缺少目标文档');
    ensureStyles(doc);

    // 同一文档只保留一个编辑弹窗
    doc.querySelectorAll('dialog.cc-xt-dialog').forEach((old) => {
        if (typeof old._ccXtClose === 'function') {
            old._ccXtClose();
        } else {
            try { old.close(); } catch { /* 忽略 */ }
            old.remove();
        }
    });

    const dlg = doc.createElement('dialog');
    dlg.className = 'cc-xt-dialog';
    if (options.theme === 'st') applyStThemeToDialog(dlg);
    dlg.innerHTML = `
        <div class="cc-xt-head">
            <div class="cc-xt-head-left">
                <h3 class="cc-xt-title">${escapeHtml(options.title || '图片编辑')}</h3>
                <span class="cc-xt-sub" data-el="src-info">正在载入原图…</span>
            </div>
            <div class="cc-xt-tabs" role="tablist">
                <button type="button" class="cc-xt-tab" data-mode="inpaint">🖌 局部重绘</button>
                <button type="button" class="cc-xt-tab" data-mode="emotion">😊 表情差分</button>
            </div>
            <button type="button" class="cc-xt-close" data-act="close" title="关闭">✕</button>
        </div>
        <div class="cc-xt-body">
            <div class="cc-xt-grid">
                <div class="cc-xt-preview">
                    <div class="cc-xt-loading" data-el="loading">正在载入原图…</div>
                    <div data-panel="inpaint" style="display:none;">
                        <div class="cc-xt-canvas-wrap" data-el="inpaint-wrap" style="display:none;">
                            <canvas data-el="inpaint-canvas"></canvas>
                            <div class="cc-xt-toolbar">
                                <span>画笔大小</span>
                                <input type="range" data-el="brush" min="8" max="160" step="8" value="48" />
                                <span data-el="brush-val">48px</span>
                                <button type="button" class="cc-xt-btn" data-act="undo">↶ 撤销</button>
                                <button type="button" class="cc-xt-btn" data-act="clear-mask">清空蒙版</button>
                            </div>
                        </div>
                    </div>
                    <div data-panel="emotion" style="display:none;">
                        <img data-el="src-preview" class="cc-xt-src-img" alt="原图" style="display:none;" />
                        <div class="cc-xt-hint">NAI Director Tools · Emotion：对原图做表情差分（需端点支持 /ai/augment-image；不支持的站点会报错）。</div>
                    </div>
                </div>
                <div class="cc-xt-controls">
                    <div data-panel="inpaint" style="display:none;flex-direction:column;gap:8px;">
                        <div class="cc-xt-field">
                            <label>正向提示词</label>
                            <textarea data-el="prompt" rows="3" placeholder="描述整张画面或要重绘出的内容…"></textarea>
                        </div>
                        <div class="cc-xt-field">
                            <label>负向提示词（可选）</label>
                            <textarea data-el="negative" rows="2" placeholder="与所选画风预设的负面拼接"></textarea>
                        </div>
                        <div class="cc-xt-row2">
                            <div class="cc-xt-field">
                                <label>画风预设</label>
                                <select data-el="preset"></select>
                            </div>
                            <div class="cc-xt-field">
                                <label>Seed（留空随机）</label>
                                <input type="number" data-el="seed" min="0" step="1" placeholder="随机" />
                            </div>
                        </div>
                        <div class="cc-xt-field">
                            <label>重绘强度 (0.01~1)</label>
                            <input type="number" data-el="strength" min="0.01" max="1" step="0.01" value="0.5" />
                        </div>
                        <div class="cc-xt-run-row">
                            <label class="cc-xt-check" title="开启后返回图未遮罩区域保留原图；关闭则蒙版外区域也可能被重新生成（更贴近部分官方客户端效果）。">
                                <input type="checkbox" data-el="add-original" /> 保留原图未遮罩区（add_original_image）
                            </label>
                        </div>
                        <div class="cc-xt-run-row">
                            <label class="cc-xt-check" title="开启后自动注入 transparent background（仅 NAI V5 模型支持真实透明底，非 V5 自动忽略）">
                                <input type="checkbox" data-el="transparent-bg" /> 透明底（仅 NAI V5 生效，原图透明时自动勾选）
                            </label>
                        </div>
                        <div class="cc-xt-run-row">
                            <button type="button" class="cc-xt-btn cc-xt-btn-primary" data-act="run-inpaint">🖌 局部重绘</button>
                            <button type="button" class="cc-xt-btn" data-act="abort" style="display:none;">中止</button>
                        </div>
                    </div>
                    <div data-panel="emotion" style="display:none;flex-direction:column;gap:8px;">
                        <div class="cc-xt-row2">
                            <div class="cc-xt-field">
                                <label>目标表情</label>
                                <select data-el="emotion"></select>
                            </div>
                            <div class="cc-xt-field">
                                <label>情绪强度 (defry)</label>
                                <select data-el="emotion-level"></select>
                            </div>
                        </div>
                        <div class="cc-xt-field">
                            <label>补充提示词（可选）</label>
                            <input type="text" data-el="emotion-prompt" placeholder="接在 emotion;; 之后，如 blush, tears" />
                        </div>
                        <div class="cc-xt-run-row">
                            <button type="button" class="cc-xt-btn cc-xt-btn-primary" data-act="run-emotion">😊 表情差分</button>
                            <button type="button" class="cc-xt-btn" data-act="abort-emotion" style="display:none;">中止</button>
                        </div>
                    </div>
                </div>
            </div>
            <div class="cc-xt-results" data-el="results" style="display:none;">
                <div class="cc-xt-results-title">对照 / 结果</div>
                <div class="cc-xt-thumbs">
                    <div class="cc-xt-thumb">
                        <div class="cc-xt-thumb-label">原图</div>
                        <img data-el="thumb-source" alt="原图" />
                    </div>
                    <div class="cc-xt-thumb" data-el="thumb-raw-wrap" style="display:none;">
                        <div class="cc-xt-thumb-label">NAI 原始返回</div>
                        <img data-el="thumb-raw" alt="NAI 原始返回" />
                    </div>
                    <div class="cc-xt-thumb" data-el="thumb-result-wrap" style="display:none;">
                        <div class="cc-xt-thumb-label" data-el="thumb-result-label">当前结果</div>
                        <img data-el="thumb-result" alt="当前结果" />
                    </div>
                </div>
            </div>
        </div>
        <div class="cc-xt-foot">
            <div class="cc-xt-status" data-el="status"></div>
            <div class="cc-xt-foot-bar">
                <div class="cc-xt-foot-left">
                    <button type="button" class="cc-xt-btn cc-xt-btn-danger" data-act="replace" disabled title="直接覆盖替换原图">替换</button>
                    <button type="button" class="cc-xt-btn" data-act="close">取消</button>
                </div>
                <div class="cc-xt-foot-right">
                    <button type="button" class="cc-xt-btn cc-xt-btn-primary" data-act="save-new" disabled title="保留原图并另存为新图">保存</button>
                </div>
            </div>
        </div>
    `;
    doc.body.appendChild(dlg);

    const q = (sel) => dlg.querySelector(sel);
    const els = {
        srcInfo: q('[data-el="src-info"]'),
        loading: q('[data-el="loading"]'),
        inpaintWrap: q('[data-el="inpaint-wrap"]'),
        canvas: q('[data-el="inpaint-canvas"]'),
        brush: q('[data-el="brush"]'),
        brushVal: q('[data-el="brush-val"]'),
        prompt: q('[data-el="prompt"]'),
        negative: q('[data-el="negative"]'),
        preset: q('[data-el="preset"]'),
        seed: q('[data-el="seed"]'),
        strength: q('[data-el="strength"]'),
        addOriginal: q('[data-el="add-original"]'),
        transparentBg: q('[data-el="transparent-bg"]'),
        emotion: q('[data-el="emotion"]'),
        emotionLevel: q('[data-el="emotion-level"]'),
        emotionPrompt: q('[data-el="emotion-prompt"]'),
        srcPreview: q('[data-el="src-preview"]'),
        results: q('[data-el="results"]'),
        thumbSource: q('[data-el="thumb-source"]'),
        thumbResultWrap: q('[data-el="thumb-result-wrap"]'),
        thumbResult: q('[data-el="thumb-result"]'),
        thumbResultLabel: q('[data-el="thumb-result-label"]'),
        status: q('[data-el="status"]'),
        runInpaint: q('[data-act="run-inpaint"]'),
        runEmotion: q('[data-act="run-emotion"]'),
        abort: q('[data-act="abort"]'),
        abortEmotion: q('[data-act="abort-emotion"]'),
        saveNew: q('[data-act="save-new"]'),
        replace: q('[data-act="replace"]'),
    };

    // 填充表情下拉
    els.emotion.innerHTML = NAI_EMOTIONS.map(item => `<option value="${escapeHtml(item.value)}">${escapeHtml(item.label)}（${escapeHtml(item.value)}）</option>`).join('');
    els.emotion.value = 'happy';
    els.emotionLevel.innerHTML = NAI_EMOTION_LEVELS.map(item => `<option value="${String(item.value)}">${escapeHtml(item.label)}</option>`).join('');
    els.emotionLevel.value = '0';

    // 填充画风预设下拉（默认跟随原图预设；原图无记录或预设已不可用时回退默认画风预设）
    const imagePresetRef = resolveImageEffectivePresetId({ image: options.source, path: options.source?.path });
    let presetInitialized = false;
    const fillPresets = () => {
        if (!els.preset) return;
        const prev = presetInitialized ? els.preset.value : null;
        presetInitialized = true;
        let list = [];
        try { list = listAvailablePresets() || []; } catch { list = []; }
        const activeDefaultId = String(normalizeImageConfig(configManager.getImageConfig()).nai?.defaultPresetId || '').trim();
        const activeHit = activeDefaultId
            ? list.find(p => p.id === activeDefaultId || p.name === activeDefaultId)
            : null;
        const imageHit = findPresetForImage(imagePresetRef, list);
        const fallbackSelection = imagePresetRef === '__none__'
            ? ''
            : (imageHit ? imageHit.id : FOLLOW_DEFAULT_PRESET);
        const html = [
            `<option value="${FOLLOW_DEFAULT_PRESET}">跟随默认画风预设${activeHit ? `（当前：${escapeHtml(activeHit.name)}）` : '（当前未设置）'}</option>`,
            '<option value="">不使用画风预设</option>',
            ...list.filter(p => p.available).map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`),
        ].join('');
        els.preset.innerHTML = html;
        const desired = prev !== null ? prev : fallbackSelection;
        els.preset.value = Array.from(els.preset.options).some(o => o.value === desired) ? desired : FOLLOW_DEFAULT_PRESET;
        if (imagePresetRef === '__none__') els.preset.title = '原图未使用画风预设';
        else if (imageHit) els.preset.title = `默认跟随原图预设：${imageHit.name}`;
        else if (imagePresetRef) els.preset.title = `原图预设「${imagePresetRef}」当前不可用，已回退到默认画风预设`;
        else els.preset.title = '原图未记录预设，默认跟随默认画风预设';
    };
    fillPresets();

    // 状态
    let activeMode = options.initialMode === 'emotion' ? 'emotion' : 'inpaint';
    let sourceData = null;
    let activeController = null;
    let busy = false;
    let saving = false;

    let maskCanvas = null;
    let tintCanvas = null;
    let sourceImg = null;
    let maskStrokes = [];
    let drawing = false;
    let currentStroke = null;

    let inpaintResult = null;   // { base64, format, width, height, kind:'inpaint' }
    let emotionResult = null;   // { base64, format, width, height, kind:'emotion' }

    const setStatus = (message, kind = 'info') => {
        if (!els.status) return;
        els.status.textContent = message || '';
        els.status.className = `cc-xt-status${kind && kind !== 'info' ? ` is-${kind}` : ''}`;
    };

    const openLargePreview = (items, startIndex = 0) => {
        const list = (Array.isArray(items) ? items : []).filter(it => it?.src);
        if (list.length === 0) return;
        doc.querySelectorAll('dialog.cc-xt-lb-dialog').forEach((old) => {
            try { if (old.open) old.close(); } catch { /* 忽略 */ }
            old.remove();
        });
        let idx = Math.max(0, Math.min(startIndex, list.length - 1));
        const lb = doc.createElement('dialog');
        lb.className = 'cc-xt-lb-dialog';
        const img = doc.createElement('img');
        const counter = doc.createElement('div');
        counter.className = 'cc-xt-lb-counter';
        const prevBtn = doc.createElement('button');
        prevBtn.type = 'button';
        prevBtn.className = 'cc-xt-lb-nav prev';
        prevBtn.title = '上一张（←）';
        prevBtn.textContent = '‹';
        const nextBtn = doc.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'cc-xt-lb-nav next';
        nextBtn.title = '下一张（→）';
        nextBtn.textContent = '›';
        const update = () => {
            const it = list[idx];
            img.src = it.src;
            img.alt = it.label || '大图预览';
            counter.textContent = `${idx + 1} / ${list.length} · ${it.label || ''}`;
            prevBtn.disabled = idx <= 0;
            nextBtn.disabled = idx >= list.length - 1;
        };
        const step = (dir) => {
            const next = idx + dir;
            if (next < 0 || next >= list.length) return;
            idx = next;
            update();
        };
        prevBtn.addEventListener('click', (e) => { e.stopPropagation(); step(-1); });
        nextBtn.addEventListener('click', (e) => { e.stopPropagation(); step(1); });
        counter.addEventListener('click', (e) => e.stopPropagation());
        lb.appendChild(img);
        lb.appendChild(counter);
        lb.appendChild(prevBtn);
        lb.appendChild(nextBtn);
        const close = () => {
            try { if (lb.open) lb.close(); } catch { /* 忽略 */ }
            lb.remove();
        };
        lb.addEventListener('click', close);
        lb.addEventListener('cancel', (e) => {
            e.preventDefault();
            close();
        });
        lb.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
        });
        doc.body.appendChild(lb);
        update();
        lb.showModal();
    };

    const getCurrentResult = () => (activeMode === 'emotion' ? emotionResult : inpaintResult);

    const getPreviewItems = () => {
        const items = [];
        if (sourceData?.dataUrl) items.push({ src: sourceData.dataUrl, label: '原图' });
        const result = getCurrentResult();
        if (result?.base64) {
            items.push({
                src: `data:image/${result.format || 'png'};base64,${result.base64}`,
                label: activeMode === 'emotion' ? '表情差分结果' : '重绘结果',
            });
        }
        return items;
    };

    const updateSaveButtons = () => {
        const result = getCurrentResult();
        const canSave = Boolean(result?.base64) && !saving && !busy;
        if (els.saveNew) els.saveNew.disabled = !canSave;
        if (els.replace) {
            const canReplace = canSave && Boolean(sourceData?.replaceTarget);
            els.replace.disabled = !canReplace;
            if (!sourceData?.replaceTarget) {
                els.replace.title = '当前图片来源路径不支持直接替换，可另存为新图';
            } else if (!result?.base64) {
                els.replace.title = '生成结果后可替换原图';
            } else {
                els.replace.title = `将直接覆盖原文件：${sourceData.replaceTarget.path}`;
            }
        }
    };

    const updateResultUi = () => {
        if (!els.results) return;
        if (!sourceData) {
            els.results.style.display = 'none';
            return;
        }
        els.results.style.display = '';
        if (els.thumbSource) {
            applyMediaMetrics(els.thumbSource, sourceData.width, sourceData.height);
            els.thumbSource.src = sourceData.dataUrl;
        }
        const isEmotion = activeMode === 'emotion';
        const result = getCurrentResult();
        if (els.thumbResultWrap && els.thumbResult) {
            if (result?.base64) {
                els.thumbResultWrap.style.display = '';
                applyMediaMetrics(els.thumbResult, result.width || sourceData.width, result.height || sourceData.height);
                els.thumbResult.src = `data:image/${result.format || 'png'};base64,${result.base64}`;
                if (els.thumbResultLabel) els.thumbResultLabel.textContent = isEmotion ? '表情差分结果' : '重绘结果';
            } else {
                els.thumbResultWrap.style.display = 'none';
                els.thumbResult.removeAttribute('src');
            }
        }
        updateSaveButtons();
    };

    const updateBusyUi = () => {
        if (els.runInpaint) els.runInpaint.disabled = busy || !sourceData;
        if (els.runEmotion) els.runEmotion.disabled = busy || !sourceData;
        if (els.abort) els.abort.style.display = (busy && activeMode === 'inpaint') ? '' : 'none';
        if (els.abortEmotion) els.abortEmotion.style.display = (busy && activeMode === 'emotion') ? '' : 'none';
        updateSaveButtons();
    };

    const updateModeUi = () => {
        dlg.querySelectorAll('[data-mode]').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-mode') === activeMode);
        });
        dlg.querySelectorAll('[data-panel]').forEach(panel => {
            const show = panel.getAttribute('data-panel') === activeMode;
            panel.style.display = show ? 'flex' : 'none';
            if (show) {
                panel.style.flexDirection = 'column';
                panel.style.gap = '8px';
            }
        });
        if (sourceData) {
            if (activeMode === 'inpaint') {
                if (els.inpaintWrap) els.inpaintWrap.style.display = '';
                if (els.srcPreview) els.srcPreview.style.display = 'none';
            } else {
                if (els.inpaintWrap) els.inpaintWrap.style.display = 'none';
                if (els.srcPreview) {
                    els.srcPreview.src = sourceData.dataUrl;
                    els.srcPreview.style.display = '';
                }
            }
        }
        updateResultUi();
        updateBusyUi();
    };

    // 蒙版画布绘制
    const drawStroke = (ctx, p1, p2, size, color) => {
        if (!ctx) return;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = size;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 0.5) {
            ctx.beginPath();
            ctx.arc(p1.x, p1.y, size / 2, 0, Math.PI * 2);
            ctx.fill();
        } else {
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.stroke();
        }
        ctx.restore();
    };

    const drawStrokesToCanvas = (ctx, brushExpandPx = 0, color = '#ffffff') => {
        if (!ctx) return;
        for (const stroke of maskStrokes) {
            const pts = stroke.points || [];
            const size = Math.max(1, Number(stroke.size) || 1) + Math.max(0, brushExpandPx) * 2;
            for (let i = 0; i < pts.length; i++) {
                const prev = pts[i - 1] || pts[i];
                drawStroke(ctx, prev, pts[i], size, color);
            }
        }
    };

    const renderMaskComposite = () => {
        if (!els.canvas || !maskCanvas || !sourceImg) return;
        const ctx = els.canvas.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, els.canvas.width, els.canvas.height);
        ctx.drawImage(sourceImg, 0, 0, els.canvas.width, els.canvas.height);
        if (!tintCanvas) tintCanvas = doc.createElement('canvas');
        if (tintCanvas.width !== els.canvas.width || tintCanvas.height !== els.canvas.height) {
            tintCanvas.width = els.canvas.width;
            tintCanvas.height = els.canvas.height;
        }
        const tctx = tintCanvas.getContext('2d');
        if (!tctx) return;
        tctx.clearRect(0, 0, tintCanvas.width, tintCanvas.height);
        tctx.fillStyle = 'rgba(255, 60, 60, 0.55)';
        tctx.fillRect(0, 0, tintCanvas.width, tintCanvas.height);
        tctx.globalCompositeOperation = 'destination-in';
        tctx.drawImage(maskCanvas, 0, 0);
        tctx.globalCompositeOperation = 'source-over';
        ctx.drawImage(tintCanvas, 0, 0);
    };

    const rebuildMask = () => {
        if (!maskCanvas) return;
        const mctx = maskCanvas.getContext('2d');
        if (!mctx) return;
        mctx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
        drawStrokesToCanvas(mctx, 0, '#ffffff');
        renderMaskComposite();
    };

    const resetMask = () => {
        maskStrokes = [];
        drawing = false;
        currentStroke = null;
        if (maskCanvas) {
            const mctx = maskCanvas.getContext('2d');
            if (mctx) mctx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
        }
        renderMaskComposite();
    };

    const getBrushSize = () => {
        const v = Number(els.brush?.value);
        return Number.isFinite(v) && v > 0 ? v : 48;
    };

    const getCanvasPoint = (ev, canvas) => {
        const rect = canvas.getBoundingClientRect();
        const scaleX = canvas.width / Math.max(1, rect.width);
        const scaleY = canvas.height / Math.max(1, rect.height);
        return {
            x: Math.max(0, Math.min(canvas.width, (ev.clientX - rect.left) * scaleX)),
            y: Math.max(0, Math.min(canvas.height, (ev.clientY - rect.top) * scaleY)),
        };
    };

    const detectImageHasTransparency = (img, format = '') => {
        const fmt = String(format || '').toLowerCase();
        if (fmt === 'jpeg' || fmt === 'jpg') return false;
        if (!doc || !img) return false;
        try {
            const natW = img.naturalWidth || img.width || 0;
            const natH = img.naturalHeight || img.height || 0;
            if (!natW || !natH) return false;
            const maxDim = 128;
            const scale = Math.min(1, maxDim / Math.max(natW, natH));
            const w = Math.max(1, Math.round(natW * scale));
            const h = Math.max(1, Math.round(natH * scale));
            const c = doc.createElement('canvas');
            c.width = w;
            c.height = h;
            const ctx = c.getContext('2d');
            if (!ctx) return false;
            ctx.clearRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
            const data = ctx.getImageData(0, 0, w, h).data;
            for (let i = 3; i < data.length; i += 4) {
                if (data[i] < 250) return true;
            }
            return false;
        } catch {
            return false;
        }
    };

    const initCanvasForSource = async () => {
        if (!els.canvas || !sourceData) return;
        const img = await loadImageElement(sourceData.dataUrl);
        sourceImg = img;
        if (els.transparentBg) {
            els.transparentBg.checked = detectImageHasTransparency(img, sourceData.format);
        }
        els.canvas.width = sourceData.width;
        els.canvas.height = sourceData.height;
        applyMediaMetrics(els.canvas, sourceData.width, sourceData.height);
        applyMediaMetrics(els.srcPreview, sourceData.width, sourceData.height);
        if (!maskCanvas) maskCanvas = doc.createElement('canvas');
        maskCanvas.width = sourceData.width;
        maskCanvas.height = sourceData.height;
        maskStrokes = [];
        if (!tintCanvas) tintCanvas = doc.createElement('canvas');
        tintCanvas.width = sourceData.width;
        tintCanvas.height = sourceData.height;
        renderMaskComposite();
        if (els.inpaintWrap) els.inpaintWrap.style.display = '';
    };

    // 构造按 8px 网格对齐的蒙版画布（与 NAI 蒙版低分辨率网格一致，等效于 8× 最近邻取块）
    // opaqueBackground=true：不透明黑白 PNG（发往 NAI）；false：透明底 alpha 蒙版（本地合成裁剪用）
    const renderAlignedMaskCanvas = (expandPx, { opaqueBackground = false } = {}) => {
        if (!maskCanvas) return null;
        const w = maskCanvas.width;
        const h = maskCanvas.height;
        const strokeCanvas = doc.createElement('canvas');
        strokeCanvas.width = w;
        strokeCanvas.height = h;
        const sctx = strokeCanvas.getContext('2d');
        const outCanvas = doc.createElement('canvas');
        outCanvas.width = w;
        outCanvas.height = h;
        const octx = outCanvas.getContext('2d');
        if (!sctx || !octx) return null;
        sctx.clearRect(0, 0, w, h);
        drawStrokesToCanvas(sctx, expandPx, '#ffffff');
        try {
            const src = sctx.getImageData(0, 0, w, h).data;
            const out = octx.createImageData(w, h);
            const dst = out.data;
            const grid = 8;
            for (let by = 0; by < h; by += grid) {
                const yEnd = Math.min(h, by + grid);
                for (let bx = 0; bx < w; bx += grid) {
                    const xEnd = Math.min(w, bx + grid);
                    let hit = false;
                    for (let y = by; y < yEnd && !hit; y++) {
                        for (let x = bx; x < xEnd; x++) {
                            if (src[(y * w + x) * 4 + 3] > 127) { hit = true; break; }
                        }
                    }
                    const v = hit ? 255 : 0;
                    for (let y = by; y < yEnd; y++) {
                        for (let x = bx; x < xEnd; x++) {
                            const i = (y * w + x) * 4;
                            if (opaqueBackground) {
                                dst[i] = v; dst[i + 1] = v; dst[i + 2] = v; dst[i + 3] = 255;
                            } else if (hit) {
                                dst[i] = 255; dst[i + 1] = 255; dst[i + 2] = 255; dst[i + 3] = 255;
                            } else {
                                dst[i] = 0; dst[i + 1] = 0; dst[i + 2] = 0; dst[i + 3] = 0;
                            }
                        }
                    }
                }
            }
            octx.putImageData(out, 0, 0);
        } catch {
            if (opaqueBackground) {
                octx.fillStyle = '#000000';
                octx.fillRect(0, 0, w, h);
            }
            drawStrokesToCanvas(octx, expandPx, '#ffffff');
        }
        return outCanvas;
    };

    const buildSendMaskBase64 = (expandPx) => {
        if (!maskCanvas) return '';
        const canvas = renderAlignedMaskCanvas(expandPx, { opaqueBackground: true });
        if (!canvas) return '';
        const url = canvas.toDataURL('image/png');
        return url.slice(url.indexOf(',') + 1);
    };

    const requireTransformConfig = () => {
        const cfg = normalizeImageConfig(configManager.getImageConfig());
        if (cfg.provider && cfg.provider !== 'nai') {
            throw new Error('当前生图后端不是 NovelAI (NAI)，无法使用该功能');
        }
        if (cfg.nai.mode === 'st') {
            throw new Error('当前为酒馆内置接口 (st) 模式，不支持局部重绘/表情差分；请在「生成任务 → 配图 → 引擎」改用 direct 接入模式');
        }
        if (!String(cfg.nai.apiKey || '').trim()) {
            throw new Error('请先在「生成任务 → 配图 → 引擎」填写 NAI API Token');
        }
        try {
            const u = new URL(cfg.nai.endpoint);
            if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('invalid');
        } catch {
            throw new Error('已配置的 NAI 接口地址不是合法 URL');
        }
        return cfg;
    };

    const runInpaint = async () => {
        if (busy || saving || !sourceData) return;
        if (!maskCanvas || maskStrokes.length === 0) {
            showToast(doc, '请先在原图上涂抹要重绘的区域', 'warning');
            return;
        }
        const prompt = String(els.prompt?.value || '').trim();
        if (!prompt) {
            showToast(doc, '请填写重绘提示词', 'warning');
            els.prompt?.focus();
            return;
        }
        const negative = String(els.negative?.value || '').trim();
        let cfg;
        try { cfg = requireTransformConfig(); } catch (err) { setStatus(err?.message || String(err), 'error'); showToast(doc, err?.message || String(err), 'error'); return; }

        const strengthNum = Number(els.strength?.value ?? 0.5);
        if (!Number.isFinite(strengthNum) || strengthNum < 0.01 || strengthNum > 1) {
            setStatus('重绘强度需在 0.01~1 之间', 'error');
            return;
        }
        let seed;
        const seedRaw = String(els.seed?.value || '').trim();
        if (seedRaw !== '') {
            const parsedSeed = Number(seedRaw);
            if (!Number.isInteger(parsedSeed) || parsedSeed < 0) {
                setStatus('Seed 必须是非负整数，或留空随机', 'error');
                return;
            }
            seed = parsedSeed;
        }
        const presetVal = els.preset?.value;
        const presetId = presetVal === FOLLOW_DEFAULT_PRESET ? undefined : presetVal;
        let sendMask;
        try {
            sendMask = buildSendMaskBase64(0);
        } catch (err) {
            setStatus(`导出蒙版失败：${err?.message || err}`, 'error');
            return;
        }
        if (!sendMask) {
            setStatus('导出蒙版失败（蒙版为空）', 'error');
            return;
        }

        const controller = new AbortController();
        activeController = controller;
        busy = true;
        updateBusyUi();
        setStatus('正在请求 NAI 局部重绘…', 'info');

        try {
            const rawResult = await generateImage(
                {
                    action: 'infill',
                    prompt,
                    negative,
                    presetId,
                    seed,
                    width: sourceData.width,
                    height: sourceData.height,
                    image: sourceData.base64,
                    mask: sendMask,
                    strength: strengthNum,
                    addOriginalImage: els.addOriginal?.checked === true,
                    transparentBg: els.transparentBg?.checked === true,
                },
                {
                    imageConfig: cfg,
                    signal: controller.signal,
                    recordMeta: { source: 'image_transform', sourceLabel: '图片编辑 · 局部重绘' },
                },
            );
            const effectivePresetId = String(
                rawResult?.presetInfo?.id
                || (presetVal === '' ? '__none__' : (presetVal === FOLLOW_DEFAULT_PRESET ? String(cfg?.nai?.defaultPresetId || '').trim() : presetVal))
                || ''
            ).trim();
            inpaintResult = {
                base64: rawResult.base64,
                format: rawResult.format || 'png',
                width: sourceData.width,
                height: sourceData.height,
                kind: 'inpaint',
                seed: Number.isInteger(rawResult.seed) && rawResult.seed >= 0 ? rawResult.seed : null,
                presetId: effectivePresetId,
            };
            setStatus(`重绘完成（Seed: ${Number.isInteger(rawResult.seed) ? rawResult.seed : '未知'}），结果可直接保存。`, 'success');
            updateResultUi();
        } catch (err) {
            if (err?.name === 'AbortError') {
                setStatus('已中止本次局部重绘', 'info');
            } else {
                errorLog('[ImageTransformDialog] 局部重绘失败:', err);
                setStatus(`局部重绘失败：${err?.message || err}`, 'error');
            }
        } finally {
            if (activeController === controller) activeController = null;
            busy = false;
            updateBusyUi();
        }
    };

    const runEmotion = async () => {
        if (busy || saving || !sourceData) return;
        let cfg;
        try { cfg = requireTransformConfig(); } catch (err) { setStatus(err?.message || String(err), 'error'); showToast(doc, err?.message || String(err), 'error'); return; }
        const emotion = els.emotion?.value || 'happy';
        const emotionLevel = Number(els.emotionLevel?.value || 0);
        const extraPrompt = String(els.emotionPrompt?.value || '').trim();

        const controller = new AbortController();
        activeController = controller;
        busy = true;
        updateBusyUi();
        setStatus('正在请求 NAI 表情差分…', 'info');
        try {
            const result = await augmentImage(
                {
                    action: 'emotion',
                    image: sourceData.base64,
                    width: sourceData.width,
                    height: sourceData.height,
                    emotion,
                    emotionLevel,
                    prompt: extraPrompt,
                },
                {
                    imageConfig: cfg,
                    signal: controller.signal,
                    recordMeta: { source: 'image_transform', sourceLabel: `图片编辑 · 表情差分(${emotion})` },
                },
            );
            emotionResult = {
                base64: result.base64,
                format: result.format || 'png',
                width: result.width || sourceData.width,
                height: result.height || sourceData.height,
                kind: 'emotion',
                emotion: result.emotion || emotion,
                emotionLevel: result.emotionLevel ?? emotionLevel,
                seed: null,
                presetId: imagePresetRef,
            };
            const label = NAI_EMOTIONS.find(item => item.value === emotion)?.label || '';
            setStatus(`表情差分完成：${emotion}${label ? `（${label}）` : ''} · 强度 ${emotionLevel} · 请选择保存方式。`, 'success');
            updateResultUi();
        } catch (err) {
            if (err?.name === 'AbortError') {
                setStatus('已中止本次表情差分', 'info');
            } else {
                errorLog('[ImageTransformDialog] 表情差分失败:', err);
                setStatus(`表情差分失败：${err?.message || err}（需端点支持 /ai/augment-image）`, 'error');
            }
        } finally {
            if (activeController === controller) activeController = null;
            busy = false;
            updateBusyUi();
        }
    };

    const buildSavePayload = () => {
        const result = getCurrentResult();
        return {
            base64: result.base64,
            format: result.format || 'png',
            width: result.width,
            height: result.height,
            transformKind: result.kind,
            seed: (Number.isInteger(result.seed) && result.seed >= 0) ? result.seed : null,
            presetId: String(result.presetId || '').trim(),
            source: {
                path: sourceData.path || '',
                label: sourceData.label || '',
                width: sourceData.width,
                height: sourceData.height,
            },
        };
    };

    const defaultSaveNew = async (payload) => {
        return uploadImage({
            image: payload.base64,
            format: payload.format || 'png',
            imageId: generateImageId('img_edit'),
            folder: IMAGE_FOLDERS.images,
        });
    };

    const defaultReplace = async (payload) => {
        const target = sourceData?.replaceTarget;
        if (!target) throw new Error('当前原图路径不支持直接替换');
        const base64ForTarget = await encodeBase64As(target.ext, payload.base64, payload.format, doc);
        return overwriteImageFile({
            base64: base64ForTarget,
            format: target.ext,
            folder: target.folder,
            filename: target.base,
        });
    };

    const handleSave = async (mode) => {
        if (saving || busy) return;
        const payload = getCurrentResult() ? buildSavePayload() : null;
        if (!payload) return;
        if (mode === 'replace' && !sourceData?.replaceTarget) {
            showToast(doc, '当前原图不支持直接替换，请选择另存为新图', 'info');
            return;
        }
        saving = true;
        updateSaveButtons();
        setStatus(mode === 'replace' ? '正在替换原图…' : '正在另存为新图…', 'info');
        try {
            let saved = null;
            if (mode === 'replace') {
                saved = typeof options.onReplace === 'function'
                    ? await options.onReplace(payload)
                    : await defaultReplace(payload);
            } else {
                saved = typeof options.onSaveNew === 'function'
                    ? await options.onSaveNew(payload)
                    : await defaultSaveNew(payload);
            }
            if (!saved || !saved.path) throw new Error('保存失败：未返回保存路径');
            const resultPayload = {
                mode,
                path: saved.path,
                imageId: saved.imageId || '',
                source: payload.source,
                transformKind: payload.transformKind,
                seed: payload.seed ?? null,
                presetId: payload.presetId || '',
            };
            showToast(doc, mode === 'replace' ? '已替换原图' : `已另存为新图：${saved.path}`, 'success');
            try { await options.onSaved?.(resultPayload); } catch (err) { errorLog('[ImageTransformDialog] onSaved 回调异常:', err); }
            closeDialog({ skipOnClose: false });
        } catch (err) {
            errorLog('[ImageTransformDialog] 保存失败:', err);
            setStatus(`${mode === 'replace' ? '替换原图' : '另存为新图'}失败：${err?.message || err}`, 'error');
            saving = false;
            updateSaveButtons();
        }
    };

    const closeDialog = ({ skipOnClose = false } = {}) => {
        if (activeController) {
            try { activeController.abort(); } catch { /* 忽略 */ }
            activeController = null;
        }
        try { if (dlg.open) dlg.close(); } catch { /* 忽略 */ }
        dlg.remove();
        if (!skipOnClose && typeof options.onClose === 'function') {
            try { options.onClose(); } catch { /* 忽略 */ }
        }
    };
    dlg._ccXtClose = () => closeDialog({ skipOnClose: true });

    // 事件绑定
    dlg.querySelectorAll('[data-mode]').forEach(btn => {
        btn.addEventListener('click', () => {
            if (busy) return;
            activeMode = btn.getAttribute('data-mode') === 'emotion' ? 'emotion' : 'inpaint';
            updateModeUi();
        });
    });
    dlg.querySelectorAll('[data-act="close"]').forEach(btn => btn.addEventListener('click', () => {
        if (saving) return;
        closeDialog();
    }));
    dlg.addEventListener('cancel', (e) => {
        e.preventDefault();
        if (!saving) closeDialog();
    });
    dlg.addEventListener('click', (e) => {
        if (e.target === dlg && !saving) closeDialog();
    });

    els.brush?.addEventListener('input', () => {
        if (els.brushVal) els.brushVal.textContent = `${getBrushSize()}px`;
    });

    const onPointerDown = (ev) => {
        if (!els.canvas || !maskCanvas || !sourceImg) return;
        if (ev.pointerType === 'mouse' && ev.button !== 0) return;
        ev.preventDefault();
        try { els.canvas.setPointerCapture(ev.pointerId); } catch { /* 忽略 */ }
        const p = getCanvasPoint(ev, els.canvas);
        drawing = true;
        currentStroke = { size: getBrushSize(), points: [p] };
        maskStrokes.push(currentStroke);
        drawStroke(maskCanvas.getContext('2d'), p, p, currentStroke.size, '#ffffff');
        drawStroke(els.canvas.getContext('2d'), p, p, currentStroke.size, 'rgba(255, 60, 60, 0.55)');
    };
    const onPointerMove = (ev) => {
        if (!drawing || !currentStroke || !maskCanvas || !els.canvas) return;
        const pts = currentStroke.points;
        const last = pts[pts.length - 1];
        if (!last) return;
        const p = getCanvasPoint(ev, els.canvas);
        if (Math.hypot(p.x - last.x, p.y - last.y) < 0.5) return;
        pts.push(p);
        drawStroke(maskCanvas.getContext('2d'), last, p, currentStroke.size, '#ffffff');
        drawStroke(els.canvas.getContext('2d'), last, p, currentStroke.size, 'rgba(255, 60, 60, 0.55)');
    };
    const onPointerUp = (ev) => {
        if (!drawing) return;
        drawing = false;
        currentStroke = null;
        if (els.canvas && ev) {
            try { els.canvas.releasePointerCapture(ev.pointerId); } catch { /* 忽略 */ }
        }
        renderMaskComposite();
    };
    els.canvas?.addEventListener('pointerdown', onPointerDown);
    els.canvas?.addEventListener('pointermove', onPointerMove);
    els.canvas?.addEventListener('pointerup', onPointerUp);
    els.canvas?.addEventListener('pointercancel', onPointerUp);

    q('[data-act="undo"]')?.addEventListener('click', () => {
        if (busy || maskStrokes.length === 0) return;
        maskStrokes.pop();
        rebuildMask();
    });
    q('[data-act="clear-mask"]')?.addEventListener('click', () => {
        if (busy || maskStrokes.length === 0) return;
        resetMask();
    });
    els.runInpaint?.addEventListener('click', runInpaint);
    els.abort?.addEventListener('click', () => activeController?.abort());
    els.runEmotion?.addEventListener('click', runEmotion);
    els.abortEmotion?.addEventListener('click', () => activeController?.abort());
    els.saveNew?.addEventListener('click', () => handleSave('new'));
    els.replace?.addEventListener('click', () => handleSave('replace'));

    const bindPreviewClick = (imgEl) => {
        if (!imgEl) return;
        imgEl.title = '点击查看大图（可用 ← → 切换对比）';
        imgEl.addEventListener('click', () => {
            if (!imgEl.src) return;
            const items = getPreviewItems();
            const startIdx = Math.max(0, items.findIndex(it => it.src === imgEl.src));
            openLargePreview(items, startIdx);
        });
    };
    bindPreviewClick(els.thumbSource);
    bindPreviewClick(els.thumbResult);
    bindPreviewClick(els.srcPreview);

    // 初始模式 UI（先显示，再异步载入原图）
    updateModeUi();
    els.abort.style.display = 'none';
    els.abortEmotion.style.display = 'none';

    dlg.showModal();

    (async () => {
        try {
            sourceData = await prepareSourceImage(options.source || {});
            if (!dlg.isConnected) return;
            if (els.loading) els.loading.style.display = 'none';
            const resizeNote = sourceData.resized
                ? `（原图 ${sourceData.rawWidth}×${sourceData.rawHeight} 已按 64 对齐为 ${sourceData.width}×${sourceData.height}）`
                : '';
            if (els.srcInfo) {
                els.srcInfo.textContent = `${sourceData.label} · ${sourceData.width}×${sourceData.height}${resizeNote}${sourceData.replaceTarget ? '' : ' · 仅支持另存为新图'}`;
            }
            if (!dlg.isConnected) return;
            await initCanvasForSource();
            if (!dlg.isConnected) return;
            updateModeUi();
        } catch (err) {
            errorLog('[ImageTransformDialog] 载入原图失败:', err);
            if (els.loading) els.loading.textContent = `载入原图失败：${err?.message || err}`;
            if (els.srcInfo) els.srcInfo.textContent = `载入原图失败：${err?.message || err}`;
            setStatus(`载入原图失败：${err?.message || err}`, 'error');
            updateBusyUi();
        }
    })();

    return { close: closeDialog };
}
