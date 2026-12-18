// src/services/image/imagePresetPreview.js
// 画风预设预览图管理：文件压缩、上传至 user/images/ccore_images/preset_preview_*、
// URL 解析、孤立预览图清理以及从智绘姬（服务器存储 / IndexedDB）提取图片载荷。

import {
    IMAGE_FOLDERS,
    generateImageId,
    uploadImage,
    deleteImage,
    toFetchUrl,
    fetchImageBlob,
} from '../../shared/imageBridge.js';
import {
    PRESET_PREVIEW_FILE_PREFIX,
    findOrphanPresetPreviewPaths,
} from './imagePresetCore.js';
import { debugLog, warnLog, errorLog } from '../../utils/logger.js';

const PREVIEW_MAX_EDGE = 1024;
const PREVIEW_QUALITY = 0.85;
const MAX_RAW_IMAGE_BYTES = 20 * 1024 * 1024;

function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 32768;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return window.btoa(binary);
}

/**
 * 将本地 File 压缩缩放为适合预设预览的 JPEG base64 载荷（最长边 1024px）
 * @param {Document} doc
 * @param {File} file
 * @returns {Promise<{ data: string, format: string }|null>}
 */
export function compressPresetPreviewFile(doc, file) {
    return new Promise((resolve) => {
        if (!file || !file.type || !file.type.startsWith('image/')) return resolve(null);
        if (file.size > MAX_RAW_IMAGE_BYTES) return resolve(null);
        const reader = new FileReader();
        reader.onload = () => {
            const img = new Image();
            img.onload = () => {
                try {
                    const scale = Math.min(1, PREVIEW_MAX_EDGE / Math.max(img.width, img.height));
                    const w = Math.max(1, Math.round(img.width * scale));
                    const h = Math.max(1, Math.round(img.height * scale));
                    const canvas = (doc || document).createElement('canvas');
                    canvas.width = w;
                    canvas.height = h;
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#fff';
                    ctx.fillRect(0, 0, w, h);
                    ctx.drawImage(img, 0, 0, w, h);
                    canvas.toBlob((blob) => {
                        if (!blob) return resolve(null);
                        const fr = new FileReader();
                        fr.onload = () => {
                            const dataUrl = String(fr.result || '');
                            const comma = dataUrl.indexOf(',');
                            resolve(comma >= 0 ? { data: dataUrl.slice(comma + 1), format: 'jpeg' } : null);
                        };
                        fr.onerror = () => resolve(null);
                        fr.readAsDataURL(blob);
                    }, 'image/jpeg', PREVIEW_QUALITY);
                } catch (err) {
                    errorLog('[ImagePresetPreview] 压缩预览图失败:', err);
                    resolve(null);
                }
            };
            img.onerror = () => resolve(null);
            img.src = String(reader.result || '');
        };
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
    });
}

/**
 * 上传预设预览图到 user/images/ccore_images/preset_preview_*.jpg|png
 * @param {{ data: string, format: string }} payload
 * @returns {Promise<{ provider: 'ccore', path: string }|null>}
 */
export async function uploadPresetPreviewToCcore(payload) {
    if (!payload?.data) return null;
    const saved = await uploadImage({
        image: payload.data,
        format: payload.format || 'jpeg',
        imageId: generateImageId(PRESET_PREVIEW_FILE_PREFIX.replace(/_+$/, '')),
        folder: IMAGE_FOLDERS.images,
    });
    return saved?.path ? { provider: 'ccore', path: saved.path } : null;
}

/**
 * 根据 previewImageRef 解析可直接展示的图片 URL
 * @param {{ provider?: string, path?: string }|null} previewImageRef
 * @returns {string}
 */
export function resolvePresetPreviewSrc(previewImageRef) {
    const path = String(previewImageRef?.path || '').trim();
    if (!path) return '';
    return toFetchUrl(path);
}

/**
 * 安全删除不再被任何 `image` 预设引用的独立预览图（仅限 ccore_images/preset_preview_*）
 * @param {string[]} candidatePaths
 * @param {Object} library
 * @returns {Promise<{ deleted: number, failed: number }>}
 */
export async function cleanupOrphanPresetPreviews(candidatePaths = [], library = null) {
    const orphans = findOrphanPresetPreviewPaths(candidatePaths, library);
    let deleted = 0;
    let failed = 0;
    for (const p of orphans) {
        try {
            await deleteImage(p);
            deleted += 1;
            debugLog('[ImagePresetPreview] 已回收孤立预设预览图:', p);
        } catch (err) {
            failed += 1;
            warnLog('[ImagePresetPreview] 回收孤立预设预览图失败:', p, err);
        }
    }
    return { deleted, failed };
}

function readChatu8IndexedDbRaw(id) {
    return new Promise((resolve) => {
        try {
            const request = indexedDB.open('chatu8_config_images', 2);
            request.onupgradeneeded = () => { /* 只读场景 */ };
            request.onsuccess = () => {
                try {
                    const db = request.result;
                    if (!db || !db.objectStoreNames.contains('config_images')) {
                        db?.close();
                        return resolve(null);
                    }
                    const getReq = db.transaction('config_images', 'readonly')
                        .objectStore('config_images').get(id);
                    getReq.onsuccess = async () => {
                        const entry = getReq.result;
                        db.close();
                        if (!entry || !entry.data) return resolve(null);
                        try {
                            if (typeof entry.data === 'string') {
                                const m = entry.data.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,([\s\S]+)$/);
                                if (!m) return resolve(null);
                                const rawFmt = m[1].toLowerCase();
                                return resolve({
                                    data: m[2].trim(),
                                    format: rawFmt === 'jpg' ? 'jpeg' : rawFmt,
                                });
                            }
                            if (typeof Blob !== 'undefined' && entry.data instanceof Blob) {
                                const buf = await entry.data.arrayBuffer();
                                return resolve({
                                    data: arrayBufferToBase64(buf),
                                    format: inferImageFormatFromPath('', entry.data.type || entry.mimeType),
                                });
                            }
                            const buf = ArrayBuffer.isView(entry.data)
                                ? entry.data.buffer.slice(entry.data.byteOffset, entry.data.byteOffset + entry.data.byteLength)
                                : entry.data;
                            resolve({
                                data: arrayBufferToBase64(buf),
                                format: inferImageFormatFromPath('', entry.mimeType),
                            });
                        } catch {
                            resolve(null);
                        }
                    };
                    getReq.onerror = () => { db.close(); resolve(null); };
                } catch {
                    resolve(null);
                }
            };
            request.onerror = () => resolve(null);
            request.onblocked = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

function inferImageFormatFromPath(path, mime = '') {
    const m = String(mime || '').toLowerCase();
    if (m.includes('jpeg') || m.includes('jpg')) return 'jpeg';
    if (m.includes('webp')) return 'webp';
    const lower = String(path || '').toLowerCase();
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'jpeg';
    if (lower.endsWith('.webp')) return 'webp';
    return 'png';
}

/**
 * 读取智绘姬预设的预览图（优先 configImageStorage[id].path，回退 IndexedDB），转为独立 base64 载荷供复制进 ccore_images
 * @param {Object} chatu8Settings
 * @param {string} previewImageId
 * @returns {Promise<{ data: string, format: string }|null>}
 */
export async function fetchChatu8PresetPreviewPayload(chatu8Settings, previewImageId) {
    if (!previewImageId) return null;
    const serverPath = String(chatu8Settings?.configImageStorage?.[previewImageId]?.path || '').trim();
    if (serverPath) {
        try {
            const { blob, type } = await fetchImageBlob(serverPath);
            const buf = await blob.arrayBuffer();
            return {
                data: arrayBufferToBase64(buf),
                format: inferImageFormatFromPath(serverPath, type || blob.type),
            };
        } catch (err) {
            warnLog('[ImagePresetPreview] 读取智绘姬服务端预览图失败:', serverPath, err);
        }
    }
    return readChatu8IndexedDbRaw(previewImageId);
}
