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
 * 移除提示词中的纯白/简单背景词（避免与透明底标签冲突）
 * @param {string} prompt
 * @returns {string}
 */
export function stripSimpleBgTags(prompt) {
    const raw = String(prompt || '');
    if (!raw.trim()) return '';
    return raw
        .split(',')
        .map(part => part.trim())
        .filter(part => part && !/^(?:simple\s+white\s+background|simple\s+background|white\s+background)$/i.test(part))
        .join(', ');
}

/**
 * 在提示词中按需注入透明底标签（NAI V5 通过 transparent background 驱动 RGBA 输出；
 * 若指定了非 V5 模型则自动忽略以免画出假棋盘格；已含 transparent background / has alpha 时去重）
 * @param {string} prompt
 * @param {boolean} [transparentBg=false]
 * @param {string} [model='']
 * @returns {string}
 */
export function applyTransparentBgTag(prompt, transparentBg = false, model = '') {
    const raw = String(prompt || '');
    if (!transparentBg) return raw;
    if (String(model || '').trim() && !isV5Model(model)) return raw;
    if (/(?:^|,)\s*(?:transparent\s+background|has\s+alpha)\s*(?:,|$)/i.test(raw)) {
        return raw;
    }
    return joinPromptParts(['transparent background', raw]);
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
    transparentBg = false,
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

        const rawBasePrompt = cleanBasePrompt
            || (charList.length > 0 ? dedupeTokens(joinPromptParts(charList.map(c => c._cleanPrompt))) : '');
        const basePrompt = applyTransparentBgTag(rawBasePrompt, transparentBg, model);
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
    const rawMergedPrompt = charList.length > 0
        ? dedupeTokens(joinPromptParts([cleanBasePrompt, ...charList.map(c => c._cleanPrompt)]))
        : cleanBasePrompt;
    const mergedPrompt = applyTransparentBgTag(rawMergedPrompt, transparentBg, model);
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
 * 剥离 data URL 前缀，返回纯 base64
 * @param {string} data
 * @returns {string}
 */
function stripDataUrlPrefix(data) {
    const str = String(data || '').trim();
    const commaIdx = str.indexOf(',');
    if (commaIdx !== -1 && /^data:/i.test(str.slice(0, commaIdx))) {
        return str.slice(commaIdx + 1).trim();
    }
    return str;
}

/**
 * 各基础模型对应的 NAI inpainting 变体模型名
 * 注：V5 Curated（5C）的局部重绘使用 V4.5 Curated Inpainting（官方/网关约定）。
 */
const NAI_INPAINT_MODEL_MAP = Object.freeze({
    'nai-diffusion-5-full': 'nai-diffusion-5-full-inpainting',
    'nai-diffusion-5-curated': 'nai-diffusion-4-5-curated-inpainting',
    'nai-diffusion-4-5-full': 'nai-diffusion-4-5-full-inpainting',
    'nai-diffusion-4-5-curated': 'nai-diffusion-4-5-curated-inpainting',
    'nai-diffusion-4-full': 'nai-diffusion-4-full-inpainting',
    'nai-diffusion-4-curated-preview': 'nai-diffusion-4-curated-inpainting',
    'nai-diffusion-4-curated': 'nai-diffusion-4-curated-inpainting',
    'nai-diffusion-3': 'nai-diffusion-3-inpainting',
    'nai-diffusion-furry-3': 'nai-diffusion-furry-3-inpainting',
});

/**
 * 解析模型对应的 NAI inpainting 变体模型名
 * @param {string} model
 * @returns {string}
 */
export function resolveNaiInpaintingModel(model) {
    const m = String(model || 'nai-diffusion-4-5-full').trim().toLowerCase();
    if (!m) return 'nai-diffusion-4-5-full-inpainting';
    if (m.endsWith('-inpainting')) return m;
    return NAI_INPAINT_MODEL_MAP[m] || `${m}-inpainting`;
}

/**
 * 构造 direct / proxy 模式下的 NAI 局部重绘（action: infill）请求 JSON
 * width/height 必须与底图及蒙版尺寸一致（本函数不做缩放）；蒙版为同尺寸 PNG（白色/不透明=重绘）。
 * @param {Object} params
 * @returns {Object}
 */
export function buildNaiDirectInfillPayload({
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
    image = '',
    mask = '',
    strength = 0.5,
    addOriginalImage = true,
    extraNoiseSeed,
    transparentBg = false,
} = {}) {
    const cleanImage = stripDataUrlPrefix(image);
    const cleanMask = stripDataUrlPrefix(mask);
    if (!cleanImage) {
        throw new Error('局部重绘缺少底图（image 不能为空）');
    }
    if (!cleanMask) {
        throw new Error('局部重绘缺少蒙版（mask 不能为空）');
    }
    const w = Math.round(Number(width));
    const h = Math.round(Number(height));
    if (!Number.isFinite(w) || w < 1 || !Number.isFinite(h) || h < 1) {
        throw new Error('局部重绘的底图尺寸无效（width/height 必须为正整数）');
    }
    const strengthNum = Number(strength);
    const safeStrength = Number.isFinite(strengthNum)
        ? Math.round(Math.max(0.01, Math.min(1, strengthNum)) * 100) / 100
        : 0.5;

    const mappedModel = resolveNaiInpaintingModel(model);
    const payload = buildNaiDirectPayload({
        prompt,
        negative,
        model: mappedModel,
        width: w,
        height: h,
        steps,
        scale,
        sampler,
        noiseSchedule,
        seed,
        characters,
        transparentBg,
    });

    payload.action = 'infill';
    payload.model = mappedModel;
    payload.parameters.image = cleanImage;
    payload.parameters.mask = cleanMask;
    payload.parameters.strength = safeStrength;
    payload.parameters.inpaintImg2ImgStrength = safeStrength;
    payload.parameters.img2img = {
        strength: safeStrength,
        color_correct: true,
    };
    payload.parameters.add_original_image = !!addOriginalImage;
    payload.parameters.extra_noise_seed = (Number.isInteger(extraNoiseSeed) && extraNoiseSeed >= 0)
        ? extraNoiseSeed
        : payload.parameters.seed;

    return payload;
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
    transparentBg = false,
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
    const rawMergedPrompt = charList.length > 0
        ? dedupeTokens(joinPromptParts([cleanBasePrompt, ...charList.map(c => c._cleanPrompt)]))
        : cleanBasePrompt;
    const mergedPrompt = applyTransparentBgTag(rawMergedPrompt, transparentBg, model);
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
