// src/services/voice/audioPathCore.js
// 零 ST 依赖的音频路径与格式纯工具函数（供 audioBridge.js 与 Node 单测共用）。

export const AUDIO_FILE_PREFIX = 'ccore_aud_';
export const SUPPORTED_AUDIO_FORMATS = Object.freeze(['mp3', 'wav', 'ogg', 'opus']);

export const AUDIO_MIME_BY_FORMAT = Object.freeze({
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    opus: 'audio/opus',
});

/**
 * 生成全局唯一音频 id：aud_<时间36进制>_<随机>
 * @param {string} [prefix='aud']
 * @returns {string}
 */
export function generateAudioId(prefix = 'aud') {
    const cleanPrefix = String(prefix || 'aud').replace(/[^a-zA-Z0-9_-]/g, '') || 'aud';
    return `${cleanPrefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 规范化音频格式扩展名（兼容 MIME 类型与 mpeg/mp3）
 * @param {string} fmt
 * @returns {'mp3'|'wav'|'ogg'|'opus'}
 */
export function normalizeAudioFormat(fmt) {
    let lower = String(fmt || 'mp3').trim().toLowerCase();
    if (lower.startsWith('audio/')) {
        lower = lower.slice('audio/'.length).split(';')[0].trim();
    }
    if (lower === 'mpeg' || lower === 'mp3' || lower === 'x-mpeg' || lower === 'x-mp3') return 'mp3';
    if (lower === 'wav' || lower === 'wave' || lower === 'x-wav' || lower === 'vnd.wave') return 'wav';
    if (lower === 'ogg' || lower === 'vorbis') return 'ogg';
    if (lower === 'opus' || lower === 'webm;codecs=opus') return 'opus';
    return 'mp3';
}

/**
 * 规范化音频指针路径（统一正斜杠并去除多余前导斜杠）
 * @param {string} rawPath
 * @returns {string}
 */
export function normalizeAudioPath(rawPath) {
    if (typeof rawPath !== 'string') return '';
    return rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
}

/**
 * 构建符合 SillyTavern validateAssetFileName 规则的单层音频文件名：
 *   ccore_aud_<ts36>_<rand>.<ext>
 * @param {string} [audioId]
 * @param {string} [format='mp3']
 * @returns {{ audioId: string, format: 'mp3'|'wav'|'ogg'|'opus', fileName: string }}
 */
export function buildAudioFileName(audioId, format = 'mp3') {
    const safeFormat = normalizeAudioFormat(format);
    let cleanId = String(audioId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
    if (!cleanId) {
        cleanId = generateAudioId('aud');
    }
    const stripped = cleanId.startsWith('ccore_') ? cleanId.slice('ccore_'.length) : cleanId;
    const withAudPrefix = stripped.startsWith('aud_') ? stripped : `aud_${stripped}`;
    return {
        audioId: withAudPrefix,
        format: safeFormat,
        fileName: `ccore_${withAudPrefix}.${safeFormat}`,
    };
}

/**
 * 将落盘路径（如 user/files/ccore_aud_xxx.mp3）转为浏览器可直接播放/fetch 的根相对 URL
 * @param {string} rawPath
 * @returns {string}
 */
export function toAudioFetchUrl(rawPath) {
    const normalized = normalizeAudioPath(rawPath);
    if (!normalized) return '';
    const encoded = normalized
        .split('/')
        .filter(Boolean)
        .map(seg => encodeURIComponent(seg))
        .join('/');
    return `/${encoded}`;
}
