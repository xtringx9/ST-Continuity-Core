// src/services/voice/gptSovitsProvider.js
// 本地 GPT-SoVITS v2 API 适配器（支持多情绪参考音频路由与 Fish 风格标签自动剥离）。

import configManager from '../../singleton/configManager.js';
import voiceProfileStore from '../../singleton/voiceProfileStore.js';
import { GPTSOVITS_DEFAULT_ENDPOINT, resolveEffectiveVoiceTargetLanguage } from '../../config/voiceConfigTemplate.js';
import {
    stripFishStyleTags,
    resolveGptSovitsRefForEmotion,
    buildGptSovitsTtsUrl,
    buildGptSovitsRequest,
} from './gptSovitsPayload.js';
import { debugLog } from '../../utils/logger.js';

const LOG_TAG = '[GptSovitsProvider]';

async function parseErrorMessage(response) {
    const raw = await response.text().catch(() => '');
    if (!raw) return response.statusText || `HTTP ${response.status}`;
    try {
        const parsed = JSON.parse(raw);
        if (parsed?.message) return String(parsed.message);
        if (parsed?.detail) return typeof parsed.detail === 'string' ? parsed.detail : JSON.stringify(parsed.detail);
        if (parsed?.error) return typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error);
    } catch { /* ignore */ }
    return raw.slice(0, 300);
}

/**
 * 调用本地 GPT-SoVITS /tts 合成单句音频
 */
async function synthesize(request = {}, options = {}) {
    const startedAt = Date.now();
    const cfg = options.voiceConfig || configManager.getVoiceConfig();
    const gptCfg = cfg?.gptsovits || {};
    const endpoint = String(gptCfg.endpoint || GPTSOVITS_DEFAULT_ENDPOINT).trim() || GPTSOVITS_DEFAULT_ENDPOINT;
    const requestUrl = buildGptSovitsTtsUrl(endpoint);

    const voiceProfile = request.voiceProfile
        || (request.speakerRef ? voiceProfileStore.resolveVoiceRef(request.speakerRef) : null);

    const resolvedRef = resolveGptSovitsRefForEmotion(voiceProfile, request.emotion || 'neutral');
    if (!resolvedRef || !resolvedRef.refAudioPath) {
        if (options.strictVoiceBinding) {
            throw new Error('该角色未配置 GPT-SoVITS 参考音频路径（defaultRef 或对应情绪映射），已阻止调用 TTS');
        }
        throw new Error('请先在角色库「配音 → GPT-SoVITS 配置」中填写参考音频路径');
    }

    const reqLang = String(request.lang || '').trim().toLowerCase();
    const cfgLang = String(resolveEffectiveVoiceTargetLanguage(cfg, voiceProfileStore.getCurrentBindingContext()?.cardKey) || '').trim().toLowerCase();
    const language = ['ja', 'zh', 'en'].includes(reqLang)
        ? reqLang
        : (['ja', 'zh', 'en'].includes(cfgLang) ? cfgLang : 'auto');

    const resolvedText = stripFishStyleTags(request.text || '');
    if (!resolvedText) {
        throw new Error('台词文本为空（剥离标签后无有效文字），无法合成音频');
    }

    const mediaType = String(request.format || gptCfg.mediaType || 'ogg').trim().toLowerCase();
    const speedFactor = Number.isFinite(Number(request.speed))
        ? Number(request.speed)
        : (Number.isFinite(Number(gptCfg.speedFactor)) ? Number(gptCfg.speedFactor) : 1.0);
    const textSplitMethod = String(gptCfg.textSplitMethod || 'cut5').trim() || 'cut5';

    const body = buildGptSovitsRequest({
        text: resolvedText,
        lang: language,
        refAudioPath: resolvedRef.refAudioPath,
        promptText: resolvedRef.promptText,
        promptLang: resolvedRef.promptLang,
        textSplitMethod,
        mediaType,
        speedFactor,
    });

    debugLog(LOG_TAG, '开始合成', { url: requestUrl, emo: resolvedRef.matchedEmotion, lang: body.text_lang, format: body.media_type });

    if (typeof options.onRequestBuilt === 'function') {
        try {
            options.onRequestBuilt({
                url: requestUrl,
                mode: 'direct',
                model: `gptsovits:${resolvedRef.matchedEmotion}`,
                format: body.media_type,
                latency: '',
                language: body.text_lang,
                referenceId: resolvedRef.refAudioPath,
                speed: body.speed_factor,
                headers: {},
                payload: body,
            });
        } catch { /* ignore */ }
    }

    let response;
    try {
        response = await fetch(requestUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: options.signal,
        });
    } catch (err) {
        if (err?.name === 'AbortError') throw err;
        throw new Error(`连接本地 GPT-SoVITS (${requestUrl}) 失败，请确认服务已启动且允许浏览器跨域: ${err?.message || err}`);
    }

    if (!response.ok) {
        const msg = await parseErrorMessage(response);
        throw new Error(`GPT-SoVITS 请求失败 (${response.status}): ${msg}`);
    }

    const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
    if (contentType.includes('application/json')) {
        const msg = await parseErrorMessage(response);
        throw new Error(`GPT-SoVITS 返回了错误 JSON 而非音频: ${msg}`);
    }

    const buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    if (bytes.byteLength === 0) {
        throw new Error('GPT-SoVITS 返回空音频数据');
    }

    const synthMs = Date.now() - startedAt;
    debugLog(LOG_TAG, '合成完成', { bytes: bytes.byteLength, format: body.media_type, synthMs });

    return {
        bytes,
        format: body.media_type,
        model: `gptsovits:${resolvedRef.matchedEmotion}`,
        language: body.text_lang,
        provider: 'gptsovits',
        mode: 'direct',
        referenceId: resolvedRef.refAudioPath,
        resolvedText,
        requestUrl,
        requestPayload: body,
        synthMs,
    };
}

export const gptSovitsProvider = {
    id: 'gptsovits',
    synthesize,
};
