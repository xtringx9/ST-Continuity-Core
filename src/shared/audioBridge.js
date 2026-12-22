// src/shared/audioBridge.js
// 封装 SillyTavern 原生 /api/files/{upload,delete,verify} 接口与客户端音频读取/时长探测桥接。
// 落盘路径：user/files/ccore_aud_<ts36>_<rand>.<ext>（单层文件名，兼容 ST validateAssetFileName）。

import { getRequestHeaders } from '../../../../../../script.js';
import { debugLog, errorLog } from '../utils/logger.js';
import {
    AUDIO_FILE_PREFIX,
    SUPPORTED_AUDIO_FORMATS,
    AUDIO_MIME_BY_FORMAT,
    generateAudioId,
    normalizeAudioFormat,
    normalizeAudioPath,
    buildAudioFileName,
    toAudioFetchUrl,
} from '../services/voice/audioPathCore.js';

export {
    AUDIO_FILE_PREFIX,
    SUPPORTED_AUDIO_FORMATS,
    AUDIO_MIME_BY_FORMAT,
    generateAudioId,
    normalizeAudioFormat,
    normalizeAudioPath,
    buildAudioFileName,
    toAudioFetchUrl,
};

const LOG_TAG = '[AudioBridge]';

function bytesToBase64(bytes) {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

async function normalizeAudioInput(audio, fallbackFormat = 'mp3') {
    let format = normalizeAudioFormat(fallbackFormat);

    if (typeof audio === 'string') {
        const trimmed = audio.trim();
        const match = trimmed.match(/^data:audio\/([^;,]+)(?:;[^,]*)?;base64,([\s\S]+)$/i);
        if (match) {
            format = normalizeAudioFormat(match[1]);
            return { base64: match[2].trim(), format };
        }
        return { base64: trimmed, format };
    }

    if (ArrayBuffer.isView(audio)) {
        return { base64: bytesToBase64(new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength)), format };
    }

    if (audio instanceof ArrayBuffer) {
        return { base64: bytesToBase64(new Uint8Array(audio)), format };
    }

    if (typeof Blob !== 'undefined' && audio instanceof Blob) {
        if (audio.type && audio.type.startsWith('audio/')) {
            format = normalizeAudioFormat(audio.type);
        }
        const ab = await audio.arrayBuffer();
        return { base64: bytesToBase64(new Uint8Array(ab)), format };
    }

    throw new Error(`${LOG_TAG} 不支持的音频数据类型`);
}

/**
 * 上传音频到 SillyTavern 用户文件目录（user/files/ccore_aud_*.<ext>）
 * @param {Object} params
 * @param {string|Uint8Array|ArrayBuffer|Blob} params.audio
 * @param {string} [params.format='mp3']
 * @param {string} [params.audioId]
 * @returns {Promise<{ audioId: string, path: string, format: string, createdAt: number }>}
 */
export async function uploadAudio({ audio, format = 'mp3', audioId } = {}) {
    if (!audio) {
        throw new Error(`${LOG_TAG} 上传音频失败：缺少音频数据`);
    }

    const normalizedInput = await normalizeAudioInput(audio, format);
    if (!normalizedInput.base64) {
        throw new Error(`${LOG_TAG} 上传音频失败：音频 base64 内容为空`);
    }

    const { audioId: resolvedAudioId, format: safeFormat, fileName } = buildAudioFileName(audioId, normalizedInput.format);

    const response = await fetch('/api/files/upload', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            name: fileName,
            data: normalizedInput.base64,
        }),
    });

    if (!response.ok) {
        const errText = await response.text().catch(() => '');
        const msg = errText ? `HTTP ${response.status}: ${errText.slice(0, 200)}` : `HTTP ${response.status}`;
        throw new Error(`${LOG_TAG} 上传音频失败: ${msg}`);
    }

    const result = await response.json().catch(() => ({}));
    const savedPath = normalizeAudioPath(result?.path || `user/files/${fileName}`);
    debugLog(LOG_TAG, '上传成功', { audioId: resolvedAudioId, path: savedPath, format: safeFormat });

    return {
        audioId: resolvedAudioId,
        path: savedPath,
        format: safeFormat,
        createdAt: Date.now(),
    };
}

/**
 * 删除已落盘的音频文件（调用方必须先通过引用计数确认无其他引用）
 * @param {string} rawPath
 * @returns {Promise<{ ok: boolean, notFound: boolean }>}
 */
export async function deleteAudio(rawPath) {
    const normalizedPath = normalizeAudioPath(rawPath);
    if (!normalizedPath) {
        throw new Error(`${LOG_TAG} 删除音频失败：缺少路径`);
    }

    const response = await fetch('/api/files/delete', {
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
        errorLog(LOG_TAG, '删除音频失败:', msg);
        throw new Error(`${LOG_TAG} 删除音频失败: ${msg}`);
    }

    return { ok: true, notFound: false };
}

/**
 * 批量校验音频文件是否仍在 user/files/ 磁盘上存在
 * @param {string[]} paths
 * @returns {Promise<Object<string, boolean>>}
 */
export async function verifyAudios(paths = []) {
    const urls = [...new Set((Array.isArray(paths) ? paths : []).map(normalizeAudioPath).filter(Boolean))];
    if (urls.length === 0) return {};

    const response = await fetch('/api/files/verify', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ urls }),
    });

    if (!response.ok) {
        throw new Error(`${LOG_TAG} 校验音频失败: HTTP ${response.status}`);
    }

    const result = await response.json().catch(() => ({}));
    return result && typeof result === 'object' ? result : {};
}

/**
 * 通过 SillyTavern 原生 Data Maid 报告列出 user/files 下的配音音频文件名（ccore_aud_*）。
 * 说明：Data Maid 会把未被 ST 自身引用的 user/files 文件视为 loose 文件，因此可拿到磁盘上全部 ccore_aud_* 文件名；
 * 不依赖本扩展的服务端插件。返回文件名（basename）数组。
 * @returns {Promise<string[]>}
 */
export async function listAudioFilesOnDisk({ signal } = {}) {
    const response = await fetch('/api/data-maid/report', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({}),
        signal,
    });
    if (!response.ok) {
        throw new Error(`ST Data Maid 接口不可用（HTTP ${response.status}）`);
    }
    const data = await response.json().catch(() => ({}));
    if (data?.token) {
        fetch('/api/data-maid/finalize', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ token: data.token }),
        }).catch(() => {});
    }
    const files = Array.isArray(data?.report?.files) ? data.report.files : [];
    return files
        .map((it) => String(it?.name || '').trim())
        .filter((name) => name && name.startsWith(AUDIO_FILE_PREFIX));
}

/**
 * 从 ST 服务端读取已落盘音频原始 Blob
 * @param {string} rawPath
 * @returns {Promise<{ blob: Blob, size: number, type: string }>}
 */
export async function fetchAudioBlob(rawPath) {
    const urlPath = toAudioFetchUrl(rawPath);
    if (!urlPath) {
        throw new Error(`${LOG_TAG} 读取音频失败：路径为空`);
    }

    const response = await fetch(urlPath, {
        method: 'GET',
        headers: getRequestHeaders(),
        cache: 'no-store',
    });

    if (!response.ok) {
        throw new Error(`${LOG_TAG} 读取音频失败 (${rawPath}): HTTP ${response.status}`);
    }

    const blob = await response.blob();
    return {
        blob,
        size: blob.size,
        type: blob.type || 'audio/mpeg',
    };
}

/**
 * 从 ST 服务端读取已落盘音频并生成 objectURL（调用方负责 URL.revokeObjectURL）
 * @param {string} rawPath
 * @returns {Promise<{ url: string, size: number, type: string }>}
 */
export async function fetchAudioBlobUrl(rawPath) {
    const { blob, size, type } = await fetchAudioBlob(rawPath);
    return {
        url: URL.createObjectURL(blob),
        size,
        type,
    };
}

/**
 * 尽力探测音频时长（毫秒整数）；无 DOM / 超时 / 失败安全返回 0（不抛错）。
 * @param {string|Blob} urlOrBlob
 * @param {number} [timeoutMs=4000]
 * @returns {Promise<number>}
 */
export function probeAudioDurationMs(urlOrBlob, timeoutMs = 4000) {
    if (typeof document === 'undefined' || typeof Audio === 'undefined') {
        return Promise.resolve(0);
    }
    if (!urlOrBlob) return Promise.resolve(0);

    let objectUrl = '';
    let src = '';
    if (typeof Blob !== 'undefined' && urlOrBlob instanceof Blob) {
        objectUrl = URL.createObjectURL(urlOrBlob);
        src = objectUrl;
    } else if (typeof urlOrBlob === 'string' && urlOrBlob.trim()) {
        src = urlOrBlob.trim();
    } else {
        return Promise.resolve(0);
    }

    return new Promise((resolve) => {
        const audio = new Audio();
        let settled = false;
        let timer = null;

        const finish = (ms) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            try {
                audio.removeAttribute('src');
                audio.load();
            } catch { /* 忽略 */ }
            if (objectUrl) {
                try { URL.revokeObjectURL(objectUrl); } catch { /* 忽略 */ }
            }
            resolve(Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 0);
        };

        timer = setTimeout(() => finish(0), Math.max(500, Number(timeoutMs) || 4000));
        audio.preload = 'metadata';
        audio.addEventListener('loadedmetadata', () => {
            const sec = Number(audio.duration);
            finish(Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0);
        }, { once: true });
        audio.addEventListener('error', () => finish(0), { once: true });
        audio.src = src;
    });
}
