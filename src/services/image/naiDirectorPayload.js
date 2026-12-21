// src/services/image/naiDirectorPayload.js
// NAI Director Tools 请求体构造器（表情差分等图片变换，零 ST 依赖）。

/**
 * NovelAI Director Tools 官方 emotion 可选值（共 24 种）
 * 来源：/ai/augment-image req_type=emotion
 */
export const NAI_EMOTIONS = Object.freeze([
    { value: 'neutral', label: '平静' },
    { value: 'happy', label: '开心' },
    { value: 'sad', label: '悲伤' },
    { value: 'angry', label: '生气' },
    { value: 'scared', label: '害怕' },
    { value: 'surprised', label: '惊讶' },
    { value: 'tired', label: '疲惫' },
    { value: 'excited', label: '兴奋' },
    { value: 'nervous', label: '紧张' },
    { value: 'thinking', label: '思考' },
    { value: 'confused', label: '困惑' },
    { value: 'shy', label: '害羞' },
    { value: 'disgusted', label: '厌恶' },
    { value: 'smug', label: '得意' },
    { value: 'bored', label: '无聊' },
    { value: 'laughing', label: '大笑' },
    { value: 'irritated', label: '烦躁' },
    { value: 'aroused', label: '激动' },
    { value: 'embarrassed', label: '尴尬' },
    { value: 'worried', label: '担忧' },
    { value: 'love', label: '喜爱' },
    { value: 'determined', label: '坚定' },
    { value: 'hurt', label: '受伤' },
    { value: 'playful', label: '调皮' },
]);

export const NAI_EMOTION_VALUES = Object.freeze(NAI_EMOTIONS.map(item => item.value));

/**
 * emotion 强度（defry / emotion_level）：0 标准（最强）~ 5 最弱
 */
export const NAI_EMOTION_LEVELS = Object.freeze([
    { value: 0, label: '0 · 标准（最强）' },
    { value: 1, label: '1 · 略弱' },
    { value: 2, label: '2 · 较弱' },
    { value: 3, label: '3 · 更弱' },
    { value: 4, label: '4 · 很弱' },
    { value: 5, label: '5 · 最弱' },
]);

/**
 * 规范化 NAI augment-image URL，避免重复拼接 /ai/augment-image
 * @param {string} endpoint
 * @returns {string}
 */
export function buildNaiAugmentUrl(endpoint) {
    const base = String(endpoint || 'https://image.novelai.net').trim().replace(/\/+$/, '');
    if (/\/ai\/augment-image$/i.test(base)) return base;
    return `${base}/ai/augment-image`;
}

/**
 * 将任意目标 URL 包装为 SillyTavern 原生 CORS 代理地址（/proxy/:encodedUrl）
 * @param {string} targetUrl
 * @returns {string}
 */
export function buildStCorsProxyUrlForUrl(targetUrl) {
    const url = String(targetUrl || '').trim();
    if (!url) throw new Error('代理目标 URL 不能为空');
    return `/proxy/${encodeURIComponent(url)}`;
}

/**
 * 剥离 data URL 前缀，返回纯 base64 字符串
 * @param {string} image
 * @returns {string}
 */
export function stripImageDataUrl(image) {
    const str = String(image || '').trim();
    const commaIdx = str.indexOf(',');
    if (commaIdx !== -1 && /^data:/i.test(str.slice(0, commaIdx))) {
        return str.slice(commaIdx + 1).trim();
    }
    return str;
}

/**
 * 构造 /ai/augment-image 的 emotion 请求体
 * 目标表情写在 prompt 前缀 `${emotion};;`，强度通过 defry（0~5）传递。
 * @param {Object} params
 * @param {string} params.image - 原图 base64（支持带 data:image/... 前缀）
 * @param {number} params.width
 * @param {number} params.height
 * @param {string} [params.emotion='happy']
 * @param {string} [params.prompt=''] - 可选补充提示词
 * @param {number} [params.emotionLevel=0] - 0 最强 ~ 5 最弱
 * @returns {{ req_type: 'emotion', width: number, height: number, image: string, prompt: string, defry: number }}
 */
export function buildNaiAugmentEmotionPayload({
    image = '',
    width,
    height,
    emotion = 'happy',
    prompt = '',
    emotionLevel = 0,
} = {}) {
    const base64 = stripImageDataUrl(image);
    if (!base64) {
        throw new Error('缺少原图数据（image 不能为空）');
    }

    const w = Math.round(Number(width));
    const h = Math.round(Number(height));
    if (!Number.isFinite(w) || w < 1 || !Number.isFinite(h) || h < 1) {
        throw new Error('原图尺寸无效（width/height 必须为正整数）');
    }

    const cleanEmotion = String(emotion || '').trim().toLowerCase();
    if (!NAI_EMOTION_VALUES.includes(cleanEmotion)) {
        throw new Error(`不支持的表情: ${emotion}`);
    }

    const levelNum = Number(emotionLevel);
    const defry = Number.isFinite(levelNum)
        ? Math.max(0, Math.min(5, Math.round(levelNum)))
        : 0;

    const extraPrompt = String(prompt || '').trim().replace(/^[,\s]+|[,\s]+$/g, '');
    const finalPrompt = extraPrompt ? `${cleanEmotion};;${extraPrompt},` : `${cleanEmotion};;`;

    return {
        req_type: 'emotion',
        width: w,
        height: h,
        image: base64,
        prompt: finalPrompt,
        defry,
    };
}
