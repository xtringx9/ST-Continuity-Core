// src/shared/imageBridge.js
// 封装 SillyTavern 内置 /api/images/{upload,delete,list} 接口与客户端读图桥接。
//
// ⚠️ 注意：ST 服务端对 /api/images/upload 的 ch_name 和 /api/images/list 的 folder
//   都会执行 sanitize-filename(...)，会剥离 '/'，因此目录名必须是单层文件夹名，
//   统一使用 IMAGE_STORAGE_FOLDER = 'ccore_images'（落盘路径 user/images/ccore_images/...）。

import { getRequestHeaders } from '../../../../../../script.js';
import { debugLog, errorLog } from '../utils/logger.js';

const LOG_TAG = '[ImageBridge]';

export const IMAGE_FOLDERS = Object.freeze({
    images: 'ccore_images',
    test: 'ccore_test',
});
export const IMAGE_STORAGE_FOLDER = IMAGE_FOLDERS.images;
export const IMAGE_TEST_FOLDER = IMAGE_FOLDERS.test;
export const TEST_IMAGE_PREFIX = 'test_img_';

/**
 * 生成全局唯一图片 id：<prefix>_<时间36进制>_<随机>
 * @param {string} [prefix='img']
 * @returns {string}
 */
export function generateImageId(prefix = 'img') {
    const cleanPrefix = String(prefix || 'img').replace(/[^a-zA-Z0-9_-]/g, '') || 'img';
    return `${cleanPrefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 规范化图片指针路径（统一正斜杠并去除多余前导斜杠）
 * @param {string} rawPath
 * @returns {string}
 */
export function normalizeImagePath(rawPath) {
    if (typeof rawPath !== 'string') return '';
    return rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
}

/**
 * 转为可用于浏览器 fetch 的根相对 URL（对每段路径进行安全编码并保留 '/'）
 * @param {string} rawPath
 * @returns {string}
 */
export function toFetchUrl(rawPath) {
    const normalized = normalizeImagePath(rawPath);
    if (!normalized) return '';
    const encoded = normalized
        .split('/')
        .filter(Boolean)
        .map(seg => encodeURIComponent(seg))
        .join('/');
    return `/${encoded}`;
}

function normalizeImageFormat(fmt) {
    const lower = String(fmt || 'png').trim().toLowerCase();
    if (lower === 'jpg') return 'jpeg';
    if (lower === 'png' || lower === 'jpeg' || lower === 'webp') return lower;
    return 'png';
}

function bytesToBase64(bytes) {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

async function normalizeImageInput(image, fallbackFormat = 'png') {
    let format = normalizeImageFormat(fallbackFormat);

    if (typeof image === 'string') {
        const trimmed = image.trim();
        const match = trimmed.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,([\s\S]+)$/);
        if (match) {
            format = normalizeImageFormat(match[1]);
            return { base64: match[2].trim(), format };
        }
        return { base64: trimmed, format };
    }

    if (image instanceof Uint8Array) {
        return { base64: bytesToBase64(image), format };
    }

    if (image instanceof ArrayBuffer) {
        return { base64: bytesToBase64(new Uint8Array(image)), format };
    }

    if (typeof Blob !== 'undefined' && image instanceof Blob) {
        if (image.type && image.type.startsWith('image/')) {
            format = normalizeImageFormat(image.type.slice('image/'.length));
        }
        const ab = await image.arrayBuffer();
        return { base64: bytesToBase64(new Uint8Array(ab)), format };
    }

    throw new Error(`${LOG_TAG} 不支持的图片数据类型`);
}

/**
 * 上传图片到 SillyTavern 用户图片目录（默认 user/images/ccore_images/）
 * @param {Object} params
 * @param {string|Uint8Array|ArrayBuffer|Blob} params.image
 * @param {string} [params.format='png']
 * @param {string} [params.imageId]
 * @param {string} [params.folder=IMAGE_STORAGE_FOLDER]
 * @returns {Promise<{ imageId: string, path: string, format: string, createdAt: number }>}
 */
export async function uploadImage({ image, format = 'png', imageId, folder = IMAGE_STORAGE_FOLDER } = {}) {
    if (!image) {
        throw new Error(`${LOG_TAG} 上传图片失败：缺少图片数据`);
    }

    const resolvedImageId = (typeof imageId === 'string' && imageId.trim()) ? imageId.trim() : generateImageId();
    const resolvedFolder = (typeof folder === 'string' && folder.trim())
        ? folder.trim().replace(/[\\/]/g, '_')
        : IMAGE_STORAGE_FOLDER;

    const normalizedInput = await normalizeImageInput(image, format);
    if (!normalizedInput.base64) {
        throw new Error(`${LOG_TAG} 上传图片失败：图片 base64 内容为空`);
    }

    const response = await fetch('/api/images/upload', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            image: normalizedInput.base64,
            format: normalizedInput.format,
            ch_name: resolvedFolder,
            filename: resolvedImageId,
        }),
    });

    if (!response.ok) {
        let errMsg = `HTTP ${response.status}`;
        try {
            const errJson = await response.json();
            if (errJson?.error) errMsg = `${errMsg}: ${errJson.error}`;
        } catch {
            // 忽略 JSON 解析失败
        }
        throw new Error(`${LOG_TAG} 上传图片失败: ${errMsg}`);
    }

    const result = await response.json();
    if (!result?.path) {
        throw new Error(`${LOG_TAG} 上传图片失败：服务端未返回文件路径`);
    }

    const normalizedPath = normalizeImagePath(result.path);
    debugLog(LOG_TAG, '上传成功', { imageId: resolvedImageId, path: normalizedPath });

    return {
        imageId: resolvedImageId,
        path: normalizedPath,
        format: normalizedInput.format,
        createdAt: Date.now(),
    };
}

/**
 * 删除已落盘的图片
 * @param {string} rawPath
 * @returns {Promise<{ ok: boolean, notFound: boolean }>}
 */
export async function deleteImage(rawPath) {
    const normalizedPath = normalizeImagePath(rawPath);
    if (!normalizedPath) {
        throw new Error(`${LOG_TAG} 删除图片失败：缺少路径`);
    }

    const response = await fetch('/api/images/delete', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ path: normalizedPath }),
    });

    if (response.status === 404) {
        return { ok: true, notFound: true };
    }

    if (!response.ok) {
        const text = await response.text().catch(() => '');
        const msg = text ? `HTTP ${response.status}: ${text}` : `HTTP ${response.status}`;
        errorLog(LOG_TAG, '删除图片失败:', msg);
        throw new Error(`${LOG_TAG} 删除图片失败: ${msg}`);
    }

    return { ok: true, notFound: false };
}

/**
 * 列出指定图片目录中的图片文件
 * @param {Object} [params]
 * @param {string} [params.folder=IMAGE_STORAGE_FOLDER]
 * @param {'date'|'name'} [params.sortField='date']
 * @param {'asc'|'desc'} [params.sortOrder='desc']
 * @returns {Promise<Array<{ filename: string, path: string, imageId: string }>>}
 */
export async function listImages({ folder = IMAGE_STORAGE_FOLDER, sortField = 'date', sortOrder = 'desc' } = {}) {
    const resolvedFolder = (typeof folder === 'string' && folder.trim())
        ? folder.trim().replace(/[\\/]/g, '_')
        : IMAGE_STORAGE_FOLDER;

    const response = await fetch('/api/images/list', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            folder: resolvedFolder,
            type: 1,
            sortField,
            sortOrder,
        }),
    });

    if (!response.ok) {
        throw new Error(`${LOG_TAG} 列出图片失败: HTTP ${response.status}`);
    }

    const files = await response.json();
    if (!Array.isArray(files)) return [];

    return files.map(filename => {
        const nameStr = String(filename || '');
        const imageId = nameStr.replace(/\.[^.]+$/, '');
        return {
            filename: nameStr,
            path: normalizeImagePath(`user/images/${resolvedFolder}/${nameStr}`),
            imageId,
        };
    });
}

/**
 * 从 ST 服务端读取已落盘图片原始 Blob 与 MIME 信息（兼容请求鉴权）
 * @param {string} rawPath
 * @returns {Promise<{ blob: Blob, size: number, type: string }>}
 */
export async function fetchImageBlob(rawPath) {
    const urlPath = toFetchUrl(rawPath);
    if (!urlPath) {
        throw new Error(`${LOG_TAG} 读取图片失败：路径为空`);
    }

    const response = await fetch(urlPath, {
        method: 'GET',
        headers: getRequestHeaders(),
        cache: 'no-store',
    });

    if (!response.ok) {
        throw new Error(`${LOG_TAG} 读取图片失败 (${rawPath}): HTTP ${response.status}`);
    }

    const blob = await response.blob();
    return {
        blob,
        size: blob.size,
        type: blob.type || 'image/png',
    };
}

/**
 * 从 ST 服务端读取已落盘图片并生成 objectURL（兼容 iframe 相对路径与请求鉴权）
 * 调用方在不再需要时应调用 URL.revokeObjectURL(url)。
 * @param {string} rawPath
 * @returns {Promise<{ url: string, size: number, type: string }>}
 */
export async function fetchImageBlobUrl(rawPath) {
    const { blob, size, type } = await fetchImageBlob(rawPath);
    const objectUrl = URL.createObjectURL(blob);
    return {
        url: objectUrl,
        size,
        type,
    };
}

/**
 * 按过滤条件批量清理已落盘图片
 * @param {(item: { filename: string, path: string, imageId: string }) => boolean} predicate
 * @param {Object} [options]
 * @param {string} [options.folder=IMAGE_STORAGE_FOLDER]
 * @returns {Promise<{ total: number, deleted: number, failed: number }>}
 */
export async function clearImagesByFilter(predicate, { folder = IMAGE_STORAGE_FOLDER } = {}) {
    const all = await listImages({ folder, sortField: 'date', sortOrder: 'desc' });
    const targets = typeof predicate === 'function' ? all.filter(predicate) : all;
    let deleted = 0;
    let failed = 0;

    for (const item of targets) {
        try {
            await deleteImage(item.path);
            deleted++;
        } catch (err) {
            failed++;
            errorLog(LOG_TAG, `批量删除失败 (${item.path}):`, err);
        }
    }

    return {
        total: targets.length,
        deleted,
        failed,
    };
}

/**
 * 清空指定单层图片目录（默认清空测试图目录 ccore_test）
 * @param {string} [folder=IMAGE_TEST_FOLDER]
 * @returns {Promise<{ total: number, deleted: number, failed: number }>}
 */
export async function clearImageFolder(folder = IMAGE_TEST_FOLDER) {
    return clearImagesByFilter(() => true, { folder });
}
