// src/services/voice/fishAudioPayload.js
// 零 ST 依赖的 Fish Audio /v1/tts 请求构造与情绪/副语言标签格式化器。

const DEFAULT_FISH_ENDPOINT = 'https://api.fish.audio';
const SHORT_TAG_RE = /\[([a-zA-Z][a-zA-Z0-9 _-]{0,30})\]/g;
const LEGACY_TAG_RE = /\(([a-zA-Z][a-zA-Z0-9 _-]{0,30})\)/;

/**
 * 判断是否为旧版括号标签模型（s1 / speech-1.x 使用 (tag)，s2-pro / s3-pro 等使用 [tag]）
 * @param {string} model
 * @returns {boolean}
 */
export function isLegacyFishTagModel(model) {
    const m = String(model || '').trim().toLowerCase();
    return /^(?:s1|speech-1(?:\.\d+)?)$/.test(m);
}

/**
 * 检测文本中是否已包含内联情绪/副语言标签
 * @param {string} text
 * @param {string} [model='s3-pro-free']
 * @returns {boolean}
 */
export function hasInlineFishTags(text, model = 's3-pro-free') {
    const str = String(text || '');
    if (!str) return false;
    if (isLegacyFishTagModel(model)) {
        return LEGACY_TAG_RE.test(str) || /\[[a-zA-Z][a-zA-Z0-9 _-]{0,30}\]/.test(str);
    }
    return /\[[a-zA-Z][a-zA-Z0-9 _-]{0,30}\]/.test(str);
}

/**
 * 根据模型类型格式化发送给 Fish Audio 的台词文本：
 * - 现代模型（s2-pro / s3-pro）：保留内联 [tag]；若无内联标签则在句首拼 [tag]
 * - 旧模型（s1 / speech-1.x）：将短英文 [tag] 转为 (tag)；若无内联标签则在句首拼 (tag)
 * @param {Object} params
 * @param {string} params.text
 * @param {string} [params.emotion='neutral']
 * @param {string[]} [params.tags=[]]
 * @param {string} [params.model='s3-pro-free']
 * @returns {string}
 */
export function formatFishUtteranceText({ text = '', emotion = 'neutral', tags = [], model = 's3-pro-free' } = {}) {
    let clean = String(text ?? '').trim();
    if (!clean) return '';

    const legacy = isLegacyFishTagModel(model);
    const hasInline = hasInlineFishTags(clean, model);

    if (legacy) {
        clean = clean.replace(SHORT_TAG_RE, '($1)');
    }

    if (hasInline) {
        return clean;
    }

    const cleanTags = Array.isArray(tags)
        ? [...new Set(tags.map(t => String(t ?? '').replace(/[\[\]()]/g, '').trim()).filter(Boolean))]
        : [];
    const cleanEmotion = String(emotion || '').trim().toLowerCase();

    let prefixTokens = cleanTags;
    if (prefixTokens.length === 0 && cleanEmotion && cleanEmotion !== 'neutral') {
        prefixTokens = [cleanEmotion];
    }

    if (prefixTokens.length === 0) {
        return clean;
    }

    const prefix = prefixTokens
        .map(tok => (legacy ? `(${tok})` : `[${tok}]`))
        .join('');
    return `${prefix} ${clean}`;
}

/**
 * 规范化 Fish Audio TTS URL（避免重复拼接 /v1/tts）
 * @param {string} endpoint
 * @returns {string}
 */
export function buildFishTtsUrl(endpoint) {
    const base = String(endpoint || DEFAULT_FISH_ENDPOINT).trim().replace(/\/+$/, '');
    if (/\/v1\/tts$/i.test(base)) return base;
    return `${base}/v1/tts`;
}

/**
 * 构造 SillyTavern 原生 CORS 代理 URL（/proxy/:encodedUrl）
 * @param {string} endpoint
 * @returns {string}
 */
export function buildFishCorsProxyUrl(endpoint) {
    return `/proxy/${encodeURIComponent(buildFishTtsUrl(endpoint))}`;
}

/**
 * 构造 Fish Audio /v1/tts 请求头与 JSON 请求体
 * @param {Object} params
 * @returns {{ headers: Object<string, string>, body: Object }}
 */
export function buildFishTtsRequest({
    text = '',
    referenceId = '',
    model = 's3-pro-free',
    format = 'mp3',
    mp3Bitrate = 128,
    latency = 'normal',
    speed = 1.0,
    language = '',
    normalize = true,
} = {}) {
    const safeModel = String(model || 's3-pro-free').trim() || 's3-pro-free';
    const safeFormat = ['mp3', 'wav', 'opus'].includes(format) ? format : 'mp3';
    const safeLatency = ['normal', 'balanced'].includes(latency) ? latency : 'normal';
    const rawSpeed = Number(speed);
    const safeSpeed = Number.isFinite(rawSpeed)
        ? Math.max(0.5, Math.min(2.0, Math.round(rawSpeed * 100) / 100))
        : 1.0;

    const body = {
        text: String(text || '').trim(),
        format: safeFormat,
        normalize: normalize !== false,
        latency: safeLatency,
        prosody: {
            speed: safeSpeed,
            volume: 0,
        },
    };

    const lang = String(language || '').trim().toLowerCase();
    if (['ja', 'zh', 'en'].includes(lang)) {
        body.language = lang;
    }

    const ref = String(referenceId || '').trim();
    if (ref) {
        body.reference_id = ref;
    }

    if (safeFormat === 'mp3') {
        const br = Number(mp3Bitrate);
        body.mp3_bitrate = [64, 128, 192].includes(br) ? br : 128;
    }

    return {
        headers: {
            model: safeModel,
        },
        body,
    };
}
