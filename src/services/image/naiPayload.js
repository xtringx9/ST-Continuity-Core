// src/services/image/naiPayload.js
// 零 ST 依赖的 NAI 请求体构造器（支持 direct/proxy 原生 JSON 与 ST 内置端点格式）。

import { joinPromptParts, stripPromptChineseTranslations } from './presetResolverCore.js';

const GRID_COLUMNS = { A: 0.1, B: 0.3, C: 0.5, D: 0.7, E: 0.9 };

/**
 * 判断模型是否为 NAI V5（需要 params_version: 4 + v4_prompt 结构）
 * @param {string} model
 * @returns {boolean}
 */
export function isV5Model(model) {
    const m = String(model || '').trim().toLowerCase();
    return /^nai-diffusion-5(?:[.-]|$)/.test(m);
}

/**
 * 判断模型是否为 NAI V4+（支持 v4_prompt / v4_negative_prompt / char_captions）
 * @param {string} model
 * @returns {boolean}
 */
export function isV4PlusModel(model) {
    const m = String(model || '').trim().toLowerCase();
    return /^nai-diffusion-(?:4|5)(?:[.-]|$)/.test(m);
}

/**
 * 规范化 NAI 生图 URL，避免重复拼接 /ai/generate-image
 * @param {string} endpoint
 * @returns {string}
 */
export function buildNaiGenerateUrl(endpoint) {
    const base = String(endpoint || 'https://image.novelai.net').trim().replace(/\/+$/, '');
    if (/\/ai\/generate-image$/i.test(base)) return base;
    return `${base}/ai/generate-image`;
}

/**
 * 构造 SillyTavern 原生 CORS 代理 URL（/proxy/:encodedUrl，需在酒馆 config.yaml 开启 enableCorsProxy: true）
 * @param {string} endpoint
 * @returns {string}
 */
export function buildStCorsProxyUrl(endpoint) {
    const targetUrl = buildNaiGenerateUrl(endpoint);
    return `/proxy/${encodeURIComponent(targetUrl)}`;
}

/**
 * 生成安全的 NAI 随机种子（[0, 4294967294]）
 * @returns {number}
 */
export function generateRandomSeed() {
    return Math.floor(Math.random() * 4294967295);
}

/**
 * 解析 NAI 角色坐标（支持 A1~E5 网格、x,y 浮点、{x,y} 对象）
 * @param {string|{x:number,y:number}|null|undefined} pos
 * @returns {{ x: number, y: number, explicit: boolean }}
 */
export function parseNaiGridPos(pos) {
    if (!pos) return { x: 0.5, y: 0.5, explicit: false };

    if (typeof pos === 'object' && !Array.isArray(pos)) {
        const x = Number(pos.x);
        const y = Number(pos.y);
        if (Number.isFinite(x) && Number.isFinite(y)) {
            return {
                x: Math.max(0, Math.min(1, x)),
                y: Math.max(0, Math.min(1, y)),
                explicit: true,
            };
        }
        return { x: 0.5, y: 0.5, explicit: false };
    }

    const str = String(pos).trim().toUpperCase();
    if (!str) return { x: 0.5, y: 0.5, explicit: false };

    const gridMatch = str.match(/^([A-E])\s*([1-5])$/);
    if (gridMatch) {
        const col = GRID_COLUMNS[gridMatch[1]];
        const row = (Number(gridMatch[2]) - 1) * 0.2 + 0.1;
        return {
            x: Math.round(col * 10) / 10,
            y: Math.round(row * 10) / 10,
            explicit: true,
        };
    }

    const floatMatch = str.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (floatMatch) {
        const x = Number(floatMatch[1]);
        const y = Number(floatMatch[2]);
        if (Number.isFinite(x) && Number.isFinite(y)) {
            return {
                x: Math.max(0, Math.min(1, x)),
                y: Math.max(0, Math.min(1, y)),
                explicit: true,
            };
        }
    }

    return { x: 0.5, y: 0.5, explicit: false };
}

function dedupeTokens(str) {
    const parts = String(str || '').split(',').map(s => s.trim()).filter(Boolean);
    const seen = new Set();
    const out = [];
    for (const part of parts) {
        const key = part.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(part);
    }
    return out.join(', ');
}

/**
 * 构造 direct / proxy 模式下的 NAI 原生请求 JSON
 * @param {Object} params
 * @returns {Object}
 */
export function buildNaiDirectPayload({
    prompt = '',
    negative = '',
    model = 'nai-diffusion-4-5-full',
    width = 832,
    height = 1216,
    steps = 28,
    scale = 5,
    sampler = 'k_euler_ancestral',
    noiseSchedule = 'karras',
    seed,
    characters = [],
} = {}) {
    const resolvedSeed = Number.isInteger(seed) && seed >= 0 ? seed : generateRandomSeed();
    const cleanBasePrompt = stripPromptChineseTranslations(String(prompt || ''));
    const cleanBaseNegative = stripPromptChineseTranslations(String(negative || ''));
    const charList = Array.isArray(characters)
        ? characters
            .filter(Boolean)
            .map(c => ({
                ...c,
                _cleanPrompt: stripPromptChineseTranslations(String(c.prompt ?? c.tags ?? '')),
                _cleanUc: stripPromptChineseTranslations(String(c.uc ?? '')),
            }))
            .filter(c => c._cleanPrompt || c._cleanUc)
        : [];
    const v4 = isV4PlusModel(model);
    const paramsVersion = isV5Model(model) ? 4 : 3;

    if (v4) {
        const posCharCaptions = [];
        const negCharCaptions = [];
        const characterPrompts = [];
        let hasExplicitCoords = false;

        for (const ch of charList) {
            const charCaption = ch._cleanPrompt;
            const charUc = ch._cleanUc;
            const parsedPos = parseNaiGridPos(ch.pos);
            if (parsedPos.explicit) hasExplicitCoords = true;
            const center = { x: parsedPos.x, y: parsedPos.y };

            posCharCaptions.push({
                char_caption: charCaption,
                centers: [center],
            });
            negCharCaptions.push({
                char_caption: charUc,
                centers: [center],
            });
            characterPrompts.push({
                prompt: charCaption,
                uc: charUc,
                center,
            });
        }

        const basePrompt = cleanBasePrompt
            || (charList.length > 0 ? dedupeTokens(joinPromptParts(charList.map(c => c._cleanPrompt))) : '');
        const useCoords = charList.length > 0 && hasExplicitCoords;
        return {
            action: 'generate',
            input: basePrompt,
            model,
            parameters: {
                params_version: paramsVersion,
                width,
                height,
                scale,
                sampler,
                steps,
                n_samples: 1,
                ucPreset: 0,
                qualityToggle: false,
                add_original_image: true,
                controlnet_strength: 1,
                deliberate_euler_ancestral_bug: false,
                prefer_brownian: true,
                autoSmea: false,
                legacy: false,
                legacy_uc: false,
                legacy_v3_extend: false,
                dynamic_thresholding: false,
                cfg_rescale: 0,
                noise_schedule: noiseSchedule,
                seed: resolvedSeed,
                use_coords: useCoords,
                negative_prompt: cleanBaseNegative,
                characterPrompts,
                reference_image_multiple: [],
                reference_information_extracted_multiple: [],
                reference_strength_multiple: [],
                v4_prompt: {
                    caption: {
                        base_caption: basePrompt,
                        char_captions: posCharCaptions,
                    },
                    use_coords: useCoords,
                    use_order: true,
                },
                v4_negative_prompt: {
                    caption: {
                        base_caption: cleanBaseNegative,
                        char_captions: negCharCaptions,
                    },
                    legacy_uc: false,
                },
            },
        };
    }

    // V3 / 非 V4 模型：将多角色词安全合并进主提示词并去重
    const mergedPrompt = charList.length > 0
        ? dedupeTokens(joinPromptParts([cleanBasePrompt, ...charList.map(c => c._cleanPrompt)]))
        : cleanBasePrompt;
    const mergedNeg = charList.length > 0
        ? dedupeTokens(joinPromptParts([cleanBaseNegative, ...charList.map(c => c._cleanUc)]))
        : cleanBaseNegative;

    return {
        action: 'generate',
        input: mergedPrompt,
        model,
        parameters: {
            params_version: 3,
            width,
            height,
            scale,
            sampler,
            steps,
            n_samples: 1,
            ucPreset: 0,
            qualityToggle: false,
            sm: false,
            sm_dyn: false,
            dynamic_thresholding: false,
            controlnet_strength: 1,
            legacy: false,
            legacy_v3_extend: false,
            add_original_image: false,
            uncond_scale: 1,
            noise_schedule: noiseSchedule,
            seed: resolvedSeed,
            negative_prompt: mergedNeg,
        },
    };
}

/**
 * 构造 SillyTavern 内置 /api/novelai/generate-image 端点载荷（与 src/endpoints/novelai.js 对齐）
 * @param {Object} params
 * @returns {Object}
 */
export function buildStNaiPayload({
    prompt = '',
    negative = '',
    model = 'nai-diffusion-4-5-full',
    width = 832,
    height = 1216,
    steps = 28,
    scale = 5,
    sampler = 'k_euler_ancestral',
    noiseSchedule = 'karras',
    seed,
    characters = [],
} = {}) {
    const resolvedSeed = Number.isInteger(seed) && seed >= 0 ? seed : generateRandomSeed();
    const cleanBasePrompt = stripPromptChineseTranslations(String(prompt || ''));
    const cleanBaseNegative = stripPromptChineseTranslations(String(negative || ''));
    const charList = Array.isArray(characters)
        ? characters
            .filter(Boolean)
            .map(c => ({
                _cleanPrompt: stripPromptChineseTranslations(String(c.prompt ?? c.tags ?? '')),
                _cleanUc: stripPromptChineseTranslations(String(c.uc ?? '')),
            }))
            .filter(c => c._cleanPrompt || c._cleanUc)
        : [];
    const mergedPrompt = charList.length > 0
        ? dedupeTokens(joinPromptParts([cleanBasePrompt, ...charList.map(c => c._cleanPrompt)]))
        : cleanBasePrompt;
    const mergedNeg = charList.length > 0
        ? dedupeTokens(joinPromptParts([cleanBaseNegative, ...charList.map(c => c._cleanUc)]))
        : cleanBaseNegative;
    return {
        prompt: mergedPrompt,
        negative_prompt: mergedNeg,
        model,
        width,
        height,
        scale,
        steps,
        seed: resolvedSeed,
        sampler,
        scheduler: noiseSchedule,
    };
}
