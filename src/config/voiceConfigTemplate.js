// src/config/voiceConfigTemplate.js
// 配音（TTS）配置模板（零 ST 依赖）—— 存储在 extension_settings[extensionName]['voice_config']

export const VOICE_CONFIG_KEY = 'voice_config';

export const VOICE_CONFIG_CONSTANTS = {
    version: '1.0.0',
};

export const VOICE_PROVIDERS = ['fish', 'gptsovits'];
export const FISH_MODES = ['direct', 'proxy'];
export const FISH_DEFAULT_ENDPOINT = 'https://api.fish.audio';
export const FISH_MODELS = [
    { value: 's3-pro-free', label: 'Fish S3 Pro Free（免费，[tag] 语法）' },
    { value: 's2.1-pro-free', label: 'Fish S2.1 Pro Free（免费，[tag] 语法）' },
    { value: 's2-pro', label: 'Fish S2 Pro（[tag] 语法）' },
    { value: 's3-pro', label: 'Fish S3 Pro（[tag] 语法）' },
    { value: 's2.1-pro', label: 'Fish S2.1 Pro（[tag] 语法）' },
    { value: 'drama-3', label: 'Fish Drama 3（[tag] 语法）' },
    { value: 's1', label: 'Fish S1（旧版，(tag) 语法）' },
];
export const FISH_FORMATS = ['mp3', 'wav', 'opus'];
export const FISH_MP3_BITRATES = [64, 128, 192];
export const FISH_LATENCIES = ['normal', 'balanced'];
export const VOICE_TARGET_LANGUAGES = ['same', 'zh', 'ja', 'en'];
export const GPTSOVITS_DEFAULT_ENDPOINT = 'http://127.0.0.1:9880';
export const GPTSOVITS_MEDIA_TYPES = ['ogg', 'wav', 'mp3'];

export const DEFAULT_VOICE_CONFIG = {
    version: VOICE_CONFIG_CONSTANTS.version,
    enabled: false,
    provider: 'fish',

    fish: {
        mode: 'direct',
        endpoint: FISH_DEFAULT_ENDPOINT,
        apiKey: '',
        profiles: [],
        model: 's3-pro-free',
        format: 'mp3',
        mp3Bitrate: 128,
        latency: 'normal',
        defaultReferenceId: '',
    },

    gptsovits: {
        endpoint: GPTSOVITS_DEFAULT_ENDPOINT,
        textSplitMethod: 'cut5',
        mediaType: 'ogg',
        speedFactor: 1.0,
    },

    prompt: {
        promptGroupIds: [],
        planDefaultPromptId: '',
        prefixPrompt: '',
        suffixPrompt: '',
        optimizeDefaultPromptId: '',
        pronunciationDefaultPromptId: '',
        slotEditDefaultPromptId: '',
        defaultGroupSeeded: false,
        promptEntryId: '',
        systemPrompt: '',
        targetLanguage: 'same',
        cardTargetLanguages: {},
        includeNarration: false,
        recentFloors: 1,
        suppressModulePrompt: true,
        moduleFilterMode: 'all',
        selectedModules: [],
    },

    playback: {
        autoSynthesizeOnPlan: false,
        autoPlayOnSynthesize: false,
        volume: 1.0,
        gapMs: 250,
        autoRender: true,
        viewportFollow: true,
    },
};

/**
 * 深拷贝默认配音配置
 * @returns {Object}
 */
export function createDefaultVoiceConfig() {
    return {
        version: DEFAULT_VOICE_CONFIG.version,
        enabled: DEFAULT_VOICE_CONFIG.enabled,
        provider: DEFAULT_VOICE_CONFIG.provider,
        fish: {
            ...DEFAULT_VOICE_CONFIG.fish,
            profiles: [],
        },
        gptsovits: {
            ...DEFAULT_VOICE_CONFIG.gptsovits,
        },
        prompt: {
            ...DEFAULT_VOICE_CONFIG.prompt,
            promptGroupIds: [],
            cardTargetLanguages: {},
            selectedModules: [],
        },
        playback: {
            ...DEFAULT_VOICE_CONFIG.playback,
        },
    };
}

/**
 * 生成 Fish 连接档案唯一 id
 * @returns {string}
 */
export function createFishProfileId() {
    return `fpf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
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

function normalizeStringList(rawList) {
    if (!Array.isArray(rawList)) return [];
    return [...new Set(rawList.map(item => String(item ?? '').trim()).filter(Boolean))];
}

function normalizeFishProfiles(rawProfiles) {
    if (!Array.isArray(rawProfiles)) return [];
    const seen = new Set();
    const out = [];
    for (const item of rawProfiles) {
        if (!item || typeof item !== 'object') continue;
        const name = String(item.name ?? '').trim();
        if (!name) continue;
        const id = (typeof item.id === 'string' && item.id.trim()) ? item.id.trim() : createFishProfileId();
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({
            id,
            name,
            mode: FISH_MODES.includes(item.mode) ? item.mode : 'direct',
            endpoint: String(item.endpoint ?? '').trim() || FISH_DEFAULT_ENDPOINT,
            apiKey: String(item.apiKey ?? '').trim(),
            model: String(item.model ?? '').trim() || 's3-pro-free',
            defaultReferenceId: String(item.defaultReferenceId ?? '').trim(),
        });
    }
    return out;
}

function normalizeMp3Bitrate(raw, fallback = 128) {
    const n = Number(raw);
    if (FISH_MP3_BITRATES.includes(n)) return n;
    if (!Number.isFinite(n)) return fallback;
    // 夹紧到最近合法码率
    let best = fallback;
    let bestDiff = Infinity;
    for (const br of FISH_MP3_BITRATES) {
        const diff = Math.abs(n - br);
        if (diff < bestDiff) {
            bestDiff = diff;
            best = br;
        }
    }
    return best;
}

/**
 * 规范化配音配置，补全缺失字段并夹紧越界数值
 * @param {Object} raw
 * @returns {Object}
 */
export function normalizeVoiceConfig(raw) {
    const d = createDefaultVoiceConfig();
    if (!raw || typeof raw !== 'object') return d;

    const rawFish = raw.fish && typeof raw.fish === 'object' ? raw.fish : {};
    const rawGpt = raw.gptsovits && typeof raw.gptsovits === 'object' ? raw.gptsovits : {};
    const rawPrompt = raw.prompt && typeof raw.prompt === 'object' ? raw.prompt : {};
    const rawPlayback = raw.playback && typeof raw.playback === 'object' ? raw.playback : {};

    return {
        version: VOICE_CONFIG_CONSTANTS.version,
        enabled: typeof raw.enabled === 'boolean' ? raw.enabled : d.enabled,
        provider: VOICE_PROVIDERS.includes(raw.provider) ? raw.provider : d.provider,
        fish: {
            mode: FISH_MODES.includes(rawFish.mode) ? rawFish.mode : d.fish.mode,
            endpoint: String(rawFish.endpoint ?? '').trim() || d.fish.endpoint,
            apiKey: String(rawFish.apiKey ?? '').trim(),
            profiles: normalizeFishProfiles(rawFish.profiles),
            model: String(rawFish.model ?? '').trim() || d.fish.model,
            format: FISH_FORMATS.includes(rawFish.format) ? rawFish.format : d.fish.format,
            mp3Bitrate: normalizeMp3Bitrate(rawFish.mp3Bitrate, d.fish.mp3Bitrate),
            latency: FISH_LATENCIES.includes(rawFish.latency) ? rawFish.latency : d.fish.latency,
            defaultReferenceId: String(rawFish.defaultReferenceId ?? '').trim(),
        },
        gptsovits: {
            endpoint: String(rawGpt.endpoint ?? '').trim() || d.gptsovits.endpoint,
            textSplitMethod: String(rawGpt.textSplitMethod ?? '').trim() || d.gptsovits.textSplitMethod,
            mediaType: GPTSOVITS_MEDIA_TYPES.includes(rawGpt.mediaType) ? rawGpt.mediaType : d.gptsovits.mediaType,
            speedFactor: clampFloat(rawGpt.speedFactor, 0.5, 2.0, d.gptsovits.speedFactor, 2),
        },
        prompt: {
            promptGroupIds: normalizeStringList(rawPrompt.promptGroupIds),
            planDefaultPromptId: String(rawPrompt.planDefaultPromptId ?? '').trim(),
            prefixPrompt: typeof rawPrompt.prefixPrompt === 'string' ? rawPrompt.prefixPrompt : '',
            suffixPrompt: typeof rawPrompt.suffixPrompt === 'string' ? rawPrompt.suffixPrompt : '',
            optimizeDefaultPromptId: String(rawPrompt.optimizeDefaultPromptId ?? '').trim(),
            pronunciationDefaultPromptId: String(rawPrompt.pronunciationDefaultPromptId ?? '').trim(),
            slotEditDefaultPromptId: String(rawPrompt.slotEditDefaultPromptId ?? '').trim(),
            defaultGroupSeeded: typeof rawPrompt.defaultGroupSeeded === 'boolean'
                ? rawPrompt.defaultGroupSeeded
                : d.prompt.defaultGroupSeeded,
            promptEntryId: String(rawPrompt.promptEntryId ?? '').trim(),
            systemPrompt: typeof rawPrompt.systemPrompt === 'string' ? rawPrompt.systemPrompt : '',
            targetLanguage: VOICE_TARGET_LANGUAGES.includes(rawPrompt.targetLanguage)
                ? rawPrompt.targetLanguage
                : d.prompt.targetLanguage,
            cardTargetLanguages: (() => {
                const out = {};
                const src = rawPrompt.cardTargetLanguages;
                if (src && typeof src === 'object' && !Array.isArray(src)) {
                    for (const [k, v] of Object.entries(src)) {
                        const key = String(k || '').trim();
                        if (key && VOICE_TARGET_LANGUAGES.includes(v)) {
                            out[key] = v;
                        }
                    }
                }
                return out;
            })(),
            includeNarration: typeof rawPrompt.includeNarration === 'boolean'
                ? rawPrompt.includeNarration
                : d.prompt.includeNarration,
            recentFloors: clampInt(rawPrompt.recentFloors, 0, 20, d.prompt.recentFloors),
            suppressModulePrompt: typeof rawPrompt.suppressModulePrompt === 'boolean'
                ? rawPrompt.suppressModulePrompt
                : d.prompt.suppressModulePrompt,
            moduleFilterMode: ['all', 'none', 'selected'].includes(rawPrompt.moduleFilterMode)
                ? rawPrompt.moduleFilterMode
                : d.prompt.moduleFilterMode,
            selectedModules: normalizeStringList(rawPrompt.selectedModules),
        },
        playback: {
            autoSynthesizeOnPlan: typeof rawPlayback.autoSynthesizeOnPlan === 'boolean'
                ? rawPlayback.autoSynthesizeOnPlan
                : d.playback.autoSynthesizeOnPlan,
            autoPlayOnSynthesize: typeof rawPlayback.autoPlayOnSynthesize === 'boolean'
                ? rawPlayback.autoPlayOnSynthesize
                : d.playback.autoPlayOnSynthesize,
            volume: clampFloat(rawPlayback.volume, 0, 1, d.playback.volume, 2),
            gapMs: clampInt(rawPlayback.gapMs, 0, 5000, d.playback.gapMs),
            autoRender: typeof rawPlayback.autoRender === 'boolean'
                ? rawPlayback.autoRender
                : d.playback.autoRender,
            viewportFollow: typeof rawPlayback.viewportFollow === 'boolean'
                ? rawPlayback.viewportFollow
                : d.playback.viewportFollow,
        },
    };
}

function validateHttpUrl(ep, label, errors) {
    const trimmed = String(ep ?? '').trim();
    if (!trimmed) {
        errors.push(`${label}不能为空`);
        return;
    }
    try {
        const u = new URL(trimmed);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
            errors.push(`${label}必须使用 http 或 https 协议`);
        }
    } catch {
        errors.push(`${label}不是合法的 URL`);
    }
}

/**
 * 校验配音配置
 * @param {Object} config
 * @returns {{ isValid: boolean, errors: string[], warnings: string[] }}
 */
export function validateVoiceConfig(config) {
    const errors = [];
    const warnings = [];

    if (!config || typeof config !== 'object') {
        errors.push('配置对象为空或无效');
        return { isValid: false, errors, warnings };
    }

    if (config.provider !== undefined && !VOICE_PROVIDERS.includes(config.provider)) {
        errors.push(`未知配音后端: ${config.provider}`);
    }

    const fish = config.fish;
    if (!fish || typeof fish !== 'object') {
        errors.push('缺少 fish 配置对象');
    } else {
        if (fish.mode !== undefined && !FISH_MODES.includes(fish.mode)) {
            errors.push(`fish.mode 无效: ${fish.mode}`);
        }
        validateHttpUrl(fish.endpoint, 'Fish Audio 接口地址', errors);
        if (fish.format !== undefined && !FISH_FORMATS.includes(fish.format)) {
            errors.push(`fish.format 无效: ${fish.format}`);
        }
        if (fish.mp3Bitrate !== undefined && !FISH_MP3_BITRATES.includes(Number(fish.mp3Bitrate))) {
            errors.push(`fish.mp3Bitrate 仅支持 64 / 128 / 192`);
        }
        if (fish.latency !== undefined && !FISH_LATENCIES.includes(fish.latency)) {
            errors.push(`fish.latency 无效: ${fish.latency}`);
        }
        if (config.enabled && (config.provider === 'fish' || !config.provider) && !String(fish.apiKey || '').trim()) {
            warnings.push('尚未填写 Fish Audio API Key，合成时将无法请求接口');
        }
    }

    const gpt = config.gptsovits;
    if (gpt && typeof gpt === 'object' && gpt.endpoint !== undefined && String(gpt.endpoint).trim()) {
        validateHttpUrl(gpt.endpoint, 'GPT-SoVITS 接口地址', errors);
    }

    const pb = config.playback;
    if (pb && typeof pb === 'object') {
        const vol = Number(pb.volume);
        if (pb.volume !== undefined && (!Number.isFinite(vol) || vol < 0 || vol > 1)) {
            errors.push('音量（volume）须在 0~1 之间');
        }
        const gap = Number(pb.gapMs);
        if (pb.gapMs !== undefined && (!Number.isFinite(gap) || gap < 0 || gap > 5000)) {
            errors.push('连播句间停顿（gapMs）须在 0~5000 毫秒之间');
        }
    }

    return { isValid: errors.length === 0, errors, warnings };
}

/**
 * 解析当前角色卡生效的配音目标语种（优先取 cardTargetLanguages[cardKey]，否则回退全局 prompt.targetLanguage）
 * @param {Object|null} voiceConfig
 * @param {string} [cardKey='']
 * @returns {'same'|'zh'|'ja'|'en'}
 */
export function resolveEffectiveVoiceTargetLanguage(voiceConfig, cardKey = '') {
    const promptCfg = voiceConfig?.prompt || {};
    const map = promptCfg.cardTargetLanguages && typeof promptCfg.cardTargetLanguages === 'object'
        ? promptCfg.cardTargetLanguages
        : {};
    const ck = String(cardKey || '').trim();
    if (ck && VOICE_TARGET_LANGUAGES.includes(map[ck])) {
        return map[ck];
    }
    return VOICE_TARGET_LANGUAGES.includes(promptCfg.targetLanguage)
        ? promptCfg.targetLanguage
        : 'same';
}
