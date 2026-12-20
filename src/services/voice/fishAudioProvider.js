// src/services/voice/fishAudioProvider.js
// Fish Audio TTS 适配器：支持 direct（浏览器直连）与 proxy（ST /proxy/:encodedUrl）两种模式。

import { getRequestHeaders } from '../../../../../../../script.js';
import configManager from '../../singleton/configManager.js';
import voiceProfileStore from '../../singleton/voiceProfileStore.js';
import { FISH_DEFAULT_ENDPOINT, resolveEffectiveVoiceTargetLanguage } from '../../config/voiceConfigTemplate.js';
import {
    formatFishUtteranceText,
    buildFishTtsUrl,
    buildFishCorsProxyUrl,
    buildFishTtsRequest,
} from './fishAudioPayload.js';
import { debugLog } from '../../utils/logger.js';

const LOG_TAG = '[FishAudioProvider]';

async function parseErrorMessage(response) {
    const raw = await response.text().catch(() => '');
    if (!raw) return response.statusText || `HTTP ${response.status}`;
    try {
        const parsed = JSON.parse(raw);
        if (parsed?.message) return String(parsed.message);
        if (parsed?.detail) return typeof parsed.detail === 'string' ? parsed.detail : JSON.stringify(parsed.detail);
        if (parsed?.error) return typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error);
    } catch {
        // 忽略 JSON 解析失败
    }
    return raw.slice(0, 300);
}

/**
 * 调用 Fish Audio /v1/tts 合成单句音频
 * @param {Object} request
 * @param {string} request.text
 * @param {Object|null} [request.speakerRef]
 * @param {Object|null} [request.voiceProfile]
 * @param {string} [request.referenceId]
 * @param {string} [request.emotion='neutral']
 * @param {string[]} [request.tags=[]]
 * @param {string} [request.model]
 * @param {number} [request.speed]
 * @param {string} [request.lang]
 * @param {boolean} [request.normalize=true]
 * @param {string} [request.format]
 * @param {number} [request.mp3Bitrate]
 * @param {string} [request.latency]
 * @param {Object} [options]
 * @param {Object} [options.voiceConfig]
 * @param {boolean} [options.strictVoiceBinding=false]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ bytes: Uint8Array, format: string, model: string, provider: string, mode: string, referenceId: string, resolvedText: string, requestUrl: string, requestPayload: Object, synthMs: number }>}
 */
async function synthesize(request = {}, options = {}) {
    const startedAt = Date.now();
    const cfg = options.voiceConfig || configManager.getVoiceConfig();
    const fishCfg = cfg?.fish || {};

    const mode = fishCfg.mode === 'proxy' ? 'proxy' : 'direct';
    const endpoint = String(fishCfg.endpoint || FISH_DEFAULT_ENDPOINT).trim() || FISH_DEFAULT_ENDPOINT;
    const apiKey = String(fishCfg.apiKey || '').trim();
    if (!apiKey) {
        throw new Error('请先在配音设置中填写 Fish Audio API Key');
    }

    const voiceProfile = request.voiceProfile
        || (request.speakerRef ? voiceProfileStore.resolveVoiceRef(request.speakerRef) : null);

    const strictVoiceBinding = options.strictVoiceBinding === true;
    const referenceId = String(
        request.referenceId
        || voiceProfile?.fish?.referenceId
        || (strictVoiceBinding ? '' : fishCfg.defaultReferenceId)
        || '',
    ).trim();

    if (strictVoiceBinding && !referenceId) {
        throw new Error('该角色未在角色库配置声线 reference_id，已阻止调用 TTS');
    }

    const reqLang = String(request.lang || '').trim().toLowerCase();
    const cfgLang = String(resolveEffectiveVoiceTargetLanguage(cfg, voiceProfileStore.getCurrentBindingContext()?.cardKey) || '').trim().toLowerCase();
    const language = ['ja', 'zh', 'en'].includes(reqLang)
        ? reqLang
        : (['ja', 'zh', 'en'].includes(cfgLang) ? cfgLang : '');

    const model = String(
        request.model
        || voiceProfile?.fish?.modelOverride
        || fishCfg.model
        || 's3-pro-free',
    ).trim() || 's3-pro-free';

    const format = String(request.format || fishCfg.format || 'mp3').trim().toLowerCase();
    const mp3Bitrate = Number(request.mp3Bitrate || fishCfg.mp3Bitrate || 128);
    const latency = String(request.latency || fishCfg.latency || 'normal').trim().toLowerCase();

    const speed = Number.isFinite(Number(request.speed))
        ? Number(request.speed)
        : (Number.isFinite(Number(voiceProfile?.fish?.speed)) ? Number(voiceProfile.fish.speed) : 1.0);

    const resolvedText = formatFishUtteranceText({
        text: request.text || '',
        emotion: request.emotion || 'neutral',
        tags: request.tags || [],
        model,
    });
    if (!resolvedText) {
        throw new Error('台词文本为空，无法合成音频');
    }

    const { headers: reqHeaders, body } = buildFishTtsRequest({
        text: resolvedText,
        referenceId,
        model,
        format,
        mp3Bitrate,
        latency,
        speed,
        language,
        normalize: request.normalize !== false,
    });

    const requestUrl = mode === 'proxy' ? buildFishCorsProxyUrl(endpoint) : buildFishTtsUrl(endpoint);
    debugLog(LOG_TAG, '开始合成', { mode, model, format: body.format, language: body.language || '(auto)', referenceId: referenceId || '(默认)', len: resolvedText.length });

    if (typeof options.onRequestBuilt === 'function') {
        try {
            options.onRequestBuilt({
                url: requestUrl,
                mode,
                model,
                format: body.format,
                latency: body.latency,
                language: body.language || '',
                referenceId,
                speed,
                headers: reqHeaders,
                payload: body,
            });
        } catch { /* 忽略回调异常 */ }
    }

    let response;
    if (mode === 'direct') {
        try {
            response = await fetch(requestUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${apiKey}`,
                    ...reqHeaders,
                },
                body: JSON.stringify(body),
                signal: options.signal,
            });
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            throw new Error(`直连 Fish Audio 请求失败（可能是网络不可达或 CORS 被拦截，建议切换为「酒馆 CORS 代理 (proxy)」模式）: ${err?.message || err}`);
        }
        if (!response.ok) {
            const msg = await parseErrorMessage(response);
            throw new Error(`Fish Audio 直连请求失败 (${response.status}): ${msg}`);
        }
    } else {
        response = await fetch(requestUrl, {
            method: 'POST',
            headers: {
                ...getRequestHeaders(),
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`,
                ...reqHeaders,
            },
            body: JSON.stringify(body),
            signal: options.signal,
        });
        if (response.status === 404) {
            throw new Error('SillyTavern 原生 CORS 代理未开启（404）：请在酒馆 config.yaml 设置 enableCorsProxy: true 并重启酒馆，或切换为「浏览器直连 (direct)」模式');
        }
        if (!response.ok) {
            const msg = await parseErrorMessage(response);
            throw new Error(`Fish Audio 酒馆代理请求失败 (${response.status}): ${msg}`);
        }
    }

    const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
    if (contentType.includes('application/json')) {
        const msg = await parseErrorMessage(response);
        throw new Error(`Fish Audio 返回了错误 JSON 而非音频: ${msg}`);
    }

    const buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    if (bytes.byteLength === 0) {
        throw new Error('Fish Audio 返回空音频数据');
    }

    const isBinaryAudioFmt = body.format === 'mp3' || body.format === 'wav' || body.format === 'opus';
    if (contentType.startsWith('text/') || (isBinaryAudioFmt && (bytes[0] === 0x7b || bytes[0] === 0x3c))) {
        let snippet = '';
        try {
            snippet = new TextDecoder('utf-8').decode(bytes.subarray(0, 300));
        } catch {
            snippet = '';
        }
        throw new Error(`Fish Audio 返回了非音频内容 (${contentType || 'unknown'}): ${snippet}`);
    }

    const synthMs = Date.now() - startedAt;
    debugLog(LOG_TAG, '合成完成', { bytes: bytes.byteLength, format: body.format, synthMs });

    return {
        bytes,
        format: body.format,
        model,
        language: body.language || '',
        provider: 'fish',
        mode,
        referenceId,
        resolvedText,
        requestUrl,
        requestPayload: body,
        synthMs,
    };
}

export const fishAudioProvider = {
    id: 'fish',
    synthesize,
};
