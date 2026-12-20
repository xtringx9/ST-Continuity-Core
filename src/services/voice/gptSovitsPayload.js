// src/services/voice/gptSovitsPayload.js
// 零 ST 依赖的 GPT-SoVITS /tts 请求构造、Fish 风格标签剥离与情绪参考音频路由纯逻辑。

const DEFAULT_GPTSOVITS_ENDPOINT = 'http://127.0.0.1:9880';

/**
 * 剥离 Fish Audio 风格内联控制标签（[...]、成对 <tag>...</tag>、<|...|>、旧版 (emotion)），防止被 GPT-SoVITS 误读出来。
 * @param {string} text
 * @returns {string}
 */
export function stripFishStyleTags(text) {
    let s = String(text ?? '');
    if (!s) return '';
    // <|speaker:0|> / <|phoneme_start|> / <|phoneme_end|>
    s = s.replace(/<\|[^|>]+\|>/g, ' ');
    // <whisper> / </whisper> 等成对或单标签
    s = s.replace(/<\/?[a-zA-Z][a-zA-Z0-9_-]{0,30}>/g, '');
    // [sigh] / [laughing nervously] 等方括号控制标签
    s = s.replace(/\[[a-zA-Z][a-zA-Z0-9 _-]{0,40}\]/g, ' ');
    // 旧版 (happy) / (sigh) 圆括号标签
    s = s.replace(/\([a-zA-Z][a-zA-Z0-9 _-]{0,30}\)/g, ' ');
    return s.replace(/[ \t]{2,}/g, ' ').trim();
}

/**
 * 按情绪解析 GPT-SoVITS 参考音频：优先匹配 emotionRefs[emotion]，未命中或空路径回退 defaultRef。
 * @param {Object|null} voiceProfile
 * @param {string} [emotion='neutral']
 * @returns {{ refAudioPath: string, promptText: string, promptLang: string, matchedEmotion: string } | null}
 */
export function resolveGptSovitsRefForEmotion(voiceProfile, emotion = 'neutral') {
    const gpt = voiceProfile?.gptsovits;
    if (!gpt || typeof gpt !== 'object') return null;

    const key = String(emotion || 'neutral').trim().toLowerCase();
    const emoRefs = gpt.emotionRefs && typeof gpt.emotionRefs === 'object' ? gpt.emotionRefs : {};
    if (key && emoRefs[key] && String(emoRefs[key].refAudioPath || '').trim()) {
        const r = emoRefs[key];
        return {
            refAudioPath: String(r.refAudioPath || '').trim(),
            promptText: String(r.promptText || '').trim(),
            promptLang: String(r.promptLang || 'zh').trim().toLowerCase() || 'zh',
            matchedEmotion: key,
        };
    }

    const def = gpt.defaultRef && typeof gpt.defaultRef === 'object' ? gpt.defaultRef : null;
    if (def && String(def.refAudioPath || '').trim()) {
        return {
            refAudioPath: String(def.refAudioPath || '').trim(),
            promptText: String(def.promptText || '').trim(),
            promptLang: String(def.promptLang || 'zh').trim().toLowerCase() || 'zh',
            matchedEmotion: 'default',
        };
    }

    return null;
}

export function buildGptSovitsTtsUrl(endpoint) {
    const base = String(endpoint || DEFAULT_GPTSOVITS_ENDPOINT).trim().replace(/\/+$/, '');
    if (/\/tts$/i.test(base)) return base;
    return `${base}/tts`;
}

export function buildGptSovitsCorsProxyUrl(endpoint) {
    return `/proxy/${encodeURIComponent(buildGptSovitsTtsUrl(endpoint))}`;
}

/**
 * 构造 GPT-SoVITS v2 POST /tts 请求体
 * @param {Object} params
 * @returns {Object}
 */
export function buildGptSovitsRequest({
    text = '',
    lang = 'zh',
    refAudioPath = '',
    promptText = '',
    promptLang = 'zh',
    textSplitMethod = 'cut5',
    mediaType = 'ogg',
    speedFactor = 1.0,
} = {}) {
    const cleanText = stripFishStyleTags(text);
    const rawLang = String(lang || 'zh').trim().toLowerCase();
    const safeLang = ['zh', 'ja', 'en', 'auto'].includes(rawLang) ? rawLang : 'auto';
    const rawPromptLang = String(promptLang || 'zh').trim().toLowerCase();
    const safePromptLang = ['zh', 'ja', 'en', 'auto'].includes(rawPromptLang) ? rawPromptLang : 'zh';
    const rawFmt = String(mediaType || 'ogg').trim().toLowerCase();
    const safeMediaType = ['ogg', 'wav', 'mp3'].includes(rawFmt) ? rawFmt : 'ogg';
    const rawSpeed = Number(speedFactor);
    const safeSpeed = Number.isFinite(rawSpeed)
        ? Math.max(0.5, Math.min(2.0, Math.round(rawSpeed * 100) / 100))
        : 1.0;

    return {
        text: cleanText,
        text_lang: safeLang,
        ref_audio_path: String(refAudioPath || '').trim(),
        prompt_text: String(promptText || '').trim(),
        prompt_lang: safePromptLang,
        text_split_method: String(textSplitMethod || 'cut5').trim() || 'cut5',
        media_type: safeMediaType,
        speed_factor: safeSpeed,
    };
}
