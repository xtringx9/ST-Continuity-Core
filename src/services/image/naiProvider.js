// src/services/image/naiProvider.js
// NovelAI 生图适配器：统一支持 direct（浏览器直连）、proxy（服务端插件转发）、st（酒馆内置接口）三种模式。

import { getRequestHeaders } from '../../../../../../../script.js';
import configManager from '../../singleton/configManager.js';
import { parseImageSize, NAI_MODES, NAI_DEFAULT_ENDPOINT } from '../../config/imageConfigTemplate.js';
import { resolvePreset, applyPresetToPrompts, stripPromptChineseTranslations } from './presetResolver.js';
import {
    buildNaiGenerateUrl,
    buildStCorsProxyUrl,
    buildNaiDirectPayload,
    buildStNaiPayload,
    generateRandomSeed,
} from './naiPayload.js';
import { extractImageFromResponse, bytesToBase64 } from './zipExtractor.js';
import { debugLog, warnLog } from '../../utils/logger.js';

const LOG_TAG = '[NaiProvider]';

async function parseErrorMessage(response) {
    const raw = await response.text().catch(() => '');
    if (!raw) return response.statusText || `HTTP ${response.status}`;
    try {
        const parsed = JSON.parse(raw);
        if (parsed?.message) return String(parsed.message);
        if (parsed?.error) return typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error);
    } catch {
        // 忽略 JSON 解析失败
    }
    return raw.slice(0, 300);
}

/**
 * 调用 NovelAI 生成单张图片
 * @param {Object} request
 * @param {string} [request.prompt='']
 * @param {string} [request.negative='']
 * @param {string} [request.size]
 * @param {string|null|false} [request.presetId] - undefined=跟随默认预设；null/false/''=不用预设；非空字符串=指定预设
 * @param {number} [request.seed]
 * @param {Array} [request.characters]
 * @param {Object} [request.naiOverrides]
 * @param {Object} [options]
 * @param {Object} [options.imageConfig]
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.timeoutMs]
 * @param {boolean} [options.strictPreset=false]
 * @returns {Promise<{ base64: string, format: string, seed: number, width: number, height: number, model: string, provider: string, mode: string, resolvedPrompt: string, resolvedNegative: string, presetInfo: Object, durationMs: number }>}
 */
async function generate(request = {}, options = {}) {
    const startedAt = Date.now();
    const cfg = options.imageConfig || configManager.getImageConfig();
    const nai = { ...(cfg?.nai || {}), ...(request.naiOverrides || {}) };

    const mode = NAI_MODES.includes(nai.mode) ? nai.mode : 'direct';
    const endpoint = String(nai.endpoint || NAI_DEFAULT_ENDPOINT).trim() || NAI_DEFAULT_ENDPOINT;
    const apiKey = String(nai.apiKey || '').trim();
    const model = String(request.model || nai.model || 'nai-diffusion-4-5-full').trim();
    const steps = Number.isFinite(Number(request.steps)) ? Number(request.steps) : (Number(nai.steps) || 28);
    const scale = Number.isFinite(Number(request.scale)) ? Number(request.scale) : (Number(nai.scale) || 5);
    const sampler = String(request.sampler || nai.sampler || 'k_euler_ancestral').trim();
    const noiseSchedule = String(request.noiseSchedule || nai.noiseSchedule || 'karras').trim();

    const { width, height } = parseImageSize(request.size || nai.defaultSize || '832x1216');
    const seed = (Number.isInteger(request.seed) && request.seed >= 0) ? request.seed : generateRandomSeed();

    // 解析画风预设：undefined -> 回退默认预设；''/null/false -> 明确不用预设
    let presetInfo;
    if (request.presetId === undefined) {
        presetInfo = resolvePreset(undefined, {
            fallbackToDefault: true,
            deps: { ...(options.presetDeps || {}), defaultPresetId: nai.defaultPresetId || '' },
        });
    } else if (request.presetId === false || request.presetId === null || request.presetId === '') {
        presetInfo = resolvePreset(null, { deps: options.presetDeps });
    } else {
        presetInfo = resolvePreset(request.presetId, {
            fallbackToDefault: false,
            deps: options.presetDeps,
        });
    }

    if (presetInfo.missing) {
        if (options.strictPreset) {
            throw new Error(presetInfo.reason || `画风预设不可用: ${presetInfo.name}`);
        }
        warnLog(LOG_TAG, presetInfo.reason);
    }

    const { positive: resolvedPrompt, negative: resolvedNegative } = applyPresetToPrompts({
        prompt: request.prompt || '',
        negative: request.negative || '',
        preset: presetInfo,
    });

    const hasAnyCharPrompt = Array.isArray(request.characters)
        && request.characters.some(c => c && stripPromptChineseTranslations(String(c.prompt ?? c.tags ?? '')));
    if (!String(resolvedPrompt || '').trim() && !hasAnyCharPrompt) {
        throw new Error('提示词为空：请先填写场景正向词或角色正向词');
    }

    debugLog(LOG_TAG, '开始生图', { mode, model, width, height, steps, scale, sampler, seed, preset: presetInfo.name || '(无)' });

    let base64 = '';
    let format = 'png';
    let requestPayload = null;
    let requestUrl = '';

    const emitRequestBuilt = (url, payload) => {
        requestUrl = url;
        requestPayload = payload;
        if (typeof options.onRequestBuilt === 'function') {
            try {
                options.onRequestBuilt({
                    url,
                    mode,
                    model,
                    payload,
                    presetInfo,
                    width,
                    height,
                    steps,
                    scale,
                    sampler,
                    noiseSchedule,
                    seed,
                });
            } catch { /* 忽略回调错误 */ }
        }
    };

    if (mode === 'direct' || mode === 'proxy') {
        if (!apiKey) {
            throw new Error('请先填写 NAI API Token');
        }
        const payload = buildNaiDirectPayload({
            prompt: resolvedPrompt,
            negative: resolvedNegative,
            model,
            width,
            height,
            steps,
            scale,
            sampler,
            noiseSchedule,
            seed,
            characters: request.characters,
        });

        let buffer;
        if (mode === 'direct') {
            const url = buildNaiGenerateUrl(endpoint);
            emitRequestBuilt(url, payload);
            let response;
            try {
                response = await fetch(url, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${apiKey}`,
                        'Accept': 'application/x-zip-compressed, application/zip, image/png, */*',
                    },
                    body: JSON.stringify(payload),
                    signal: options.signal,
                });
            } catch (err) {
                if (err?.name === 'AbortError') throw err;
                throw new Error(`直连 NAI 请求失败（可能是网络不可达或目标反代未开启 CORS，建议切换为「酒馆 CORS 代理 (proxy)」模式）: ${err?.message || err}`);
            }

            if (!response.ok) {
                const msg = await parseErrorMessage(response);
                throw new Error(`NAI 直连请求失败 (${response.status}, mode=direct): ${msg}`);
            }
            buffer = await response.arrayBuffer();
        } else {
            const proxyUrl = buildStCorsProxyUrl(endpoint);
            emitRequestBuilt(proxyUrl, payload);
            const response = await fetch(proxyUrl, {
                method: 'POST',
                headers: {
                    ...getRequestHeaders(),
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${apiKey}`,
                    'Accept': 'application/x-zip-compressed, application/zip, image/png, */*',
                },
                body: JSON.stringify(payload),
                signal: options.signal,
            });

            if (response.status === 404) {
                throw new Error('SillyTavern 原生 CORS 代理未开启（404）：请在酒馆 config.yaml 设置 enableCorsProxy: true 并重启酒馆，或切换为「浏览器直连 (direct)」模式');
            }
            if (!response.ok) {
                const msg = await parseErrorMessage(response);
                throw new Error(`NAI 酒馆代理请求失败 (${response.status}, mode=proxy): ${msg}`);
            }
            buffer = await response.arrayBuffer();
        }

        const extracted = await extractImageFromResponse(buffer);
        base64 = bytesToBase64(extracted.bytes);
        format = extracted.format || 'png';
    } else if (mode === 'st') {
        const stPayload = buildStNaiPayload({
            prompt: resolvedPrompt,
            negative: resolvedNegative,
            model,
            width,
            height,
            steps,
            scale,
            sampler,
            noiseSchedule,
            seed,
            characters: request.characters,
        });
        const stUrl = '/api/novelai/generate-image';
        emitRequestBuilt(stUrl, stPayload);
        const response = await fetch(stUrl, {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(stPayload),
            signal: options.signal,
        });

        if (!response.ok) {
            const msg = await parseErrorMessage(response);
            const hint = response.status === 400
                ? '（酒馆内置接口要求在酒馆 API 设置的 NovelAI 栏填写 Access Token，且部分新模型/参数可能不被酒馆内置接口支持，可改用 direct/proxy 模式）'
                : '';
            throw new Error(`ST 内置 NAI 请求失败 (${response.status}, mode=st): ${msg}${hint}`);
        }
        const text = (await response.text()).trim();
        if (!text) {
            throw new Error('ST 内置 NAI 接口返回为空');
        }
        base64 = text;
        format = 'png';
    } else {
        throw new Error(`不支持的 NAI 接入模式: ${mode}`);
    }

    const durationMs = Date.now() - startedAt;
    debugLog(LOG_TAG, '生图完成', { mode, format, width, height, seed, durationMs });

    return {
        base64,
        format,
        seed,
        width,
        height,
        model,
        provider: 'nai',
        mode,
        resolvedPrompt,
        resolvedNegative,
        presetInfo,
        requestPayload,
        requestUrl,
        durationMs,
    };
}

export const naiProvider = {
    id: 'nai',
    generate,
};
