// 文生图配置模板 - 定义 image_config 的 JSON schema、校验、规范化与默认值
// 独立顶层键，存储在 extension_settings[extensionName]['image_config']

export const IMAGE_CONFIG_KEY = 'image_config';

export const IMAGE_CONFIG_CONSTANTS = {
    version: '1.0.0',
};

export const NAI_MODES = ['direct', 'proxy', 'st'];
export const NAI_DEFAULT_ENDPOINT = 'https://image.novelai.net';

export const NAI_MODELS = [
    { value: 'nai-diffusion-5-full', label: 'nai-diffusion-5-full' },
    { value: 'nai-diffusion-5-curated', label: 'nai-diffusion-5-curated' },
    { value: 'nai-diffusion-4-5-full', label: 'nai-diffusion-4-5-full' },
    { value: 'nai-diffusion-4-5-curated', label: 'nai-diffusion-4-5-curated' },
    { value: 'nai-diffusion-4-full', label: 'nai-diffusion-4-full' },
    { value: 'nai-diffusion-4-curated-preview', label: 'nai-diffusion-4-curated-preview' },
    { value: 'nai-diffusion-3', label: 'nai-diffusion-3' },
    { value: 'nai-diffusion-furry-3', label: 'nai-diffusion-furry-3' },
];

export const NAI_SAMPLERS = [
    'k_euler_ancestral',
    'k_euler',
    'k_dpmpp_2s_ancestral',
    'k_dpmpp_2m',
    'k_dpmpp_2m_sde',
    'k_dpmpp_sde',
    'ddim_v3',
];

export const NAI_NOISE_SCHEDULES = [
    'karras',
    'native',
    'exponential',
    'polyexponential',
];

export const NAI_SIZE_PRESETS = [
    { value: '832x1216', label: '竖图 832×1216 (Portrait)' },
    { value: '1216x832', label: '横图 1216×832 (Landscape)' },
    { value: '1024x1024', label: '方图 1024×1024 (Square)' },
    { value: '512x768', label: '竖图 512×768 (Small)' },
    { value: '768x512', label: '横图 768×512 (Small)' },
    { value: '640x640', label: '方图 640×640 (Small)' },
];

export const DEFAULT_IMAGE_CONFIG = {
    version: IMAGE_CONFIG_CONSTANTS.version,
    enabled: false,
    provider: 'nai',
    nai: {
        mode: 'direct',
        endpoint: NAI_DEFAULT_ENDPOINT,
        apiKey: '',
        profiles: [],
        model: 'nai-diffusion-4-5-full',
        defaultSize: '832x1216',
        steps: 28,
        scale: 5,
        sampler: 'k_euler_ancestral',
        noiseSchedule: 'karras',
        defaultPresetId: '',
    },
    prompt: {
        promptGroupIds: [],
        prefixPrompt: '',
        suffixPrompt: '',
        defaultGroupSeeded: false,
        charAiPromptSeeded: false,
        outfitAiPromptSeeded: false,
        supplementPromptSeeded: false,
        slotEditPromptSeeded: false,
        planDefaultPromptId: '',
        charAiPromptId: '',
        outfitAiPromptId: '',
        slotEditDefaultPromptId: '',
        recentFloors: 1,
        moduleFilterMode: 'selected',
        selectedModules: [],
        suppressModulePrompt: true,
        autoGenerateOnMessageEnd: false,
        autoGenerateTrigger: 'always',
    },
    async: {
        followGlobal: true,
        presetName: '',
        useIndependentApi: false,
        customApi: {
            apiurl: '',
            key: '',
            model: '',
            source: 'openai',
            temperature: 0.3,
            max_tokens: 0,
        },
        showDebug: true,
        pushUserMessageAsLast: false,
        askPromptBeforeGenerate: false,
    },
    display: {
        autoRender: true,
        sizeMode: 'maxHeight',
        maxHeight: 520,
        widthPercent: 60,
    },
};

/**
 * 创建深拷贝后的默认文生图配置，避免共享嵌套对象引用
 * @returns {Object}
 */
export function createDefaultImageConfig() {
    return {
        version: DEFAULT_IMAGE_CONFIG.version,
        enabled: DEFAULT_IMAGE_CONFIG.enabled,
        provider: DEFAULT_IMAGE_CONFIG.provider,
        nai: {
            ...DEFAULT_IMAGE_CONFIG.nai,
            profiles: [],
        },
        prompt: {
            ...DEFAULT_IMAGE_CONFIG.prompt,
            promptGroupIds: [],
            selectedModules: [],
        },
        async: {
            ...DEFAULT_IMAGE_CONFIG.async,
            customApi: { ...DEFAULT_IMAGE_CONFIG.async.customApi },
        },
        display: {
            ...DEFAULT_IMAGE_CONFIG.display,
        },
    };
}

/**
 * 生成 NAI 连接档案唯一 id
 * @returns {string}
 */
export function createNaiProfileId() {
    return `npf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * 解析并规范化画幅尺寸字符串（对齐到 64 的倍数并夹紧在 [64, 2048]）
 * @param {string} sizeStr
 * @param {{ width: number, height: number }} [fallback]
 * @returns {{ width: number, height: number }}
 */
export function parseImageSize(sizeStr, fallback = { width: 832, height: 1216 }) {
    const safeFallback = {
        width: Number.isFinite(fallback?.width) ? fallback.width : 832,
        height: Number.isFinite(fallback?.height) ? fallback.height : 1216,
    };
    if (typeof sizeStr !== 'string') return safeFallback;
    const match = sizeStr.trim().match(/^(\d+)\s*[xX×]\s*(\d+)$/);
    if (!match) return safeFallback;

    const alignDim = (raw) => {
        const num = Number(raw);
        if (!Number.isFinite(num) || num <= 0) return null;
        const clamped = Math.max(64, Math.min(2048, num));
        const aligned = Math.round(clamped / 64) * 64;
        return Math.max(64, Math.min(2048, aligned));
    };

    const width = alignDim(match[1]);
    const height = alignDim(match[2]);
    if (!width || !height) return safeFallback;
    return { width, height };
}

function clampInt(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
}

function clampFloat(val, min, max, fallback, decimals = 2) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    const clamped = Math.max(min, Math.min(max, n));
    const factor = 10 ** decimals;
    return Math.round(clamped * factor) / factor;
}

function normalizeProfiles(rawProfiles) {
    if (!Array.isArray(rawProfiles)) return [];
    const seen = new Set();
    const out = [];
    for (const item of rawProfiles) {
        if (!item || typeof item !== 'object') continue;
        const name = String(item.name ?? '').trim();
        if (!name) continue;
        let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : createNaiProfileId();
        if (seen.has(id)) continue;
        seen.add(id);
        const mode = NAI_MODES.includes(item.mode) ? item.mode : 'direct';
        const endpoint = String(item.endpoint ?? '').trim() || NAI_DEFAULT_ENDPOINT;
        const apiKey = String(item.apiKey ?? '').trim();
        out.push({ id, name, mode, endpoint, apiKey });
    }
    return out;
}

function normalizeStringList(rawList) {
    if (!Array.isArray(rawList)) return [];
    return [...new Set(rawList.map(item => String(item ?? '').trim()).filter(Boolean))];
}

function normalizeCustomApi(rawApi, fallbackApi) {
    const src = rawApi && typeof rawApi === 'object' ? rawApi : {};
    const def = fallbackApi || DEFAULT_IMAGE_CONFIG.async.customApi;
    const source = src.source === 'claude' || src.source === 'custom' ? src.source : 'openai';
    return {
        apiurl: String(src.apiurl ?? def.apiurl ?? '').trim(),
        key: String(src.key ?? def.key ?? '').trim(),
        model: String(src.model ?? def.model ?? '').trim(),
        source,
        temperature: clampFloat(src.temperature, 0, 2, def.temperature ?? 0.3, 2),
        max_tokens: clampInt(src.max_tokens, 0, 128000, def.max_tokens ?? 0),
    };
}

/**
 * 规范化文生图配置，补全缺失字段并夹紧越界数值
 * @param {Object} raw
 * @returns {Object}
 */
export function normalizeImageConfig(raw) {
    const defaults = createDefaultImageConfig();
    if (!raw || typeof raw !== 'object') return defaults;

    const rawNai = raw.nai && typeof raw.nai === 'object' ? raw.nai : {};
    const rawPrompt = raw.prompt && typeof raw.prompt === 'object' ? raw.prompt : {};
    const rawAsync = raw.async && typeof raw.async === 'object' ? raw.async : {};
    const rawDisplay = raw.display && typeof raw.display === 'object' ? raw.display : {};

    const parsedSize = parseImageSize(rawNai.defaultSize, { width: 832, height: 1216 });
    const endpoint = String(rawNai.endpoint ?? '').trim() || defaults.nai.endpoint;
    const model = String(rawNai.model ?? '').trim() || defaults.nai.model;
    const sampler = String(rawNai.sampler ?? '').trim() || defaults.nai.sampler;
    const noiseSchedule = String(rawNai.noiseSchedule ?? '').trim() || defaults.nai.noiseSchedule;

    const filterMode = ['none', 'selected', 'all'].includes(rawPrompt.moduleFilterMode)
        ? rawPrompt.moduleFilterMode
        : defaults.prompt.moduleFilterMode;

    return {
        version: IMAGE_CONFIG_CONSTANTS.version,
        enabled: typeof raw.enabled === 'boolean' ? raw.enabled : defaults.enabled,
        provider: String(raw.provider ?? '').trim() || defaults.provider,
        nai: {
            mode: NAI_MODES.includes(rawNai.mode) ? rawNai.mode : defaults.nai.mode,
            endpoint,
            apiKey: String(rawNai.apiKey ?? '').trim(),
            profiles: normalizeProfiles(rawNai.profiles),
            model,
            defaultSize: `${parsedSize.width}x${parsedSize.height}`,
            steps: clampInt(rawNai.steps, 1, 50, defaults.nai.steps),
            scale: clampFloat(rawNai.scale, 0, 30, defaults.nai.scale, 2),
            sampler,
            noiseSchedule,
            defaultPresetId: String(rawNai.defaultPresetId ?? '').trim(),
        },
        prompt: {
            promptGroupIds: normalizeStringList(rawPrompt.promptGroupIds),
            prefixPrompt: typeof rawPrompt.prefixPrompt === 'string' ? rawPrompt.prefixPrompt : '',
            suffixPrompt: typeof rawPrompt.suffixPrompt === 'string' ? rawPrompt.suffixPrompt : '',
            defaultGroupSeeded: typeof rawPrompt.defaultGroupSeeded === 'boolean'
                ? rawPrompt.defaultGroupSeeded
                : defaults.prompt.defaultGroupSeeded,
            charAiPromptSeeded: typeof rawPrompt.charAiPromptSeeded === 'boolean'
                ? rawPrompt.charAiPromptSeeded
                : defaults.prompt.charAiPromptSeeded,
            outfitAiPromptSeeded: typeof rawPrompt.outfitAiPromptSeeded === 'boolean'
                ? rawPrompt.outfitAiPromptSeeded
                : defaults.prompt.outfitAiPromptSeeded,
            supplementPromptSeeded: typeof rawPrompt.supplementPromptSeeded === 'boolean'
                ? rawPrompt.supplementPromptSeeded
                : defaults.prompt.supplementPromptSeeded,
            slotEditPromptSeeded: typeof rawPrompt.slotEditPromptSeeded === 'boolean'
                ? rawPrompt.slotEditPromptSeeded
                : defaults.prompt.slotEditPromptSeeded,
            planDefaultPromptId: String(rawPrompt.planDefaultPromptId ?? '').trim(),
            charAiPromptId: String(rawPrompt.charAiPromptId ?? '').trim(),
            outfitAiPromptId: String(rawPrompt.outfitAiPromptId ?? '').trim(),
            slotEditDefaultPromptId: String(rawPrompt.slotEditDefaultPromptId ?? '').trim(),
            recentFloors: clampInt(rawPrompt.recentFloors, 0, 20, defaults.prompt.recentFloors),
            moduleFilterMode: filterMode,
            selectedModules: normalizeStringList(rawPrompt.selectedModules),
            suppressModulePrompt: typeof rawPrompt.suppressModulePrompt === 'boolean'
                ? rawPrompt.suppressModulePrompt
                : defaults.prompt.suppressModulePrompt,
            autoGenerateOnMessageEnd: typeof rawPrompt.autoGenerateOnMessageEnd === 'boolean'
                ? rawPrompt.autoGenerateOnMessageEnd
                : defaults.prompt.autoGenerateOnMessageEnd,
            autoGenerateTrigger: ['always', 'tailCheck'].includes(rawPrompt.autoGenerateTrigger)
                ? rawPrompt.autoGenerateTrigger
                : defaults.prompt.autoGenerateTrigger,
        },
        async: {
            followGlobal: typeof rawAsync.followGlobal === 'boolean'
                ? rawAsync.followGlobal
                : defaults.async.followGlobal,
            presetName: String(rawAsync.presetName ?? '').trim(),
            useIndependentApi: typeof rawAsync.useIndependentApi === 'boolean'
                ? rawAsync.useIndependentApi
                : defaults.async.useIndependentApi,
            customApi: normalizeCustomApi(rawAsync.customApi, defaults.async.customApi),
            showDebug: typeof rawAsync.showDebug === 'boolean'
                ? rawAsync.showDebug
                : defaults.async.showDebug,
            pushUserMessageAsLast: typeof rawAsync.pushUserMessageAsLast === 'boolean'
                ? rawAsync.pushUserMessageAsLast
                : defaults.async.pushUserMessageAsLast,
            askPromptBeforeGenerate: typeof rawAsync.askPromptBeforeGenerate === 'boolean'
                ? rawAsync.askPromptBeforeGenerate
                : defaults.async.askPromptBeforeGenerate,
        },
        display: {
            autoRender: typeof rawDisplay.autoRender === 'boolean' ? rawDisplay.autoRender : defaults.display.autoRender,
            sizeMode: rawDisplay.sizeMode === 'percent' ? 'percent' : defaults.display.sizeMode,
            maxHeight: clampInt(rawDisplay.maxHeight, 120, 2000, defaults.display.maxHeight),
            widthPercent: clampInt(rawDisplay.widthPercent, 15, 100, defaults.display.widthPercent),
        },
    };
}

/**
 * 校验文生图配置
 * @param {Object} config
 * @returns {{ isValid: boolean, errors: string[], warnings: string[] }}
 */
export function validateImageConfig(config) {
    const errors = [];
    const warnings = [];

    if (!config || typeof config !== 'object') {
        errors.push('配置对象为空或无效');
        return { isValid: false, errors, warnings };
    }

    const nai = config.nai;
    if (!nai || typeof nai !== 'object') {
        errors.push('缺少 nai 配置对象');
        return { isValid: false, errors, warnings };
    }

    if (nai.mode !== undefined && !NAI_MODES.includes(nai.mode)) {
        errors.push(`nai.mode 无效: ${nai.mode}`);
    }

    if (nai.mode !== 'st') {
        const ep = String(nai.endpoint ?? '').trim();
        if (!ep) {
            errors.push('接口地址（endpoint）不能为空');
        } else {
            try {
                const u = new URL(ep);
                if (u.protocol !== 'http:' && u.protocol !== 'https:') {
                    errors.push('接口地址必须使用 http 或 https 协议');
                }
            } catch {
                errors.push('接口地址不是合法的 URL');
            }
        }
    }

    if (nai.defaultSize !== undefined) {
        const m = String(nai.defaultSize).trim().match(/^(\d+)\s*[xX×]\s*(\d+)$/);
        if (!m) {
            errors.push('默认画幅格式应为 宽x高（如 832x1216）');
        } else {
            const w = Number(m[1]);
            const h = Number(m[2]);
            if (w < 64 || w > 2048 || h < 64 || h > 2048) {
                warnings.push('画幅宽高建议在 64~2048 之间，保存时将自动夹紧并按 64 对齐');
            } else if (w % 64 !== 0 || h % 64 !== 0) {
                warnings.push('NAI 宽高需为 64 的倍数，保存时将自动对齐');
            }
        }
    }

    const steps = Number(nai.steps);
    if (!Number.isFinite(steps) || steps < 1 || steps > 50) {
        errors.push('采样步数（steps）须在 1~50 之间');
    }

    const scale = Number(nai.scale);
    if (!Number.isFinite(scale) || scale < 0 || scale > 30) {
        errors.push('引导系数（CFG / scale）须在 0~30 之间');
    }

    return { isValid: errors.length === 0, errors, warnings };
}
