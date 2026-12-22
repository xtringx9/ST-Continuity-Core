// src/services/image/presetResolverCore.js
// 零 ST 依赖的画风预设解析核心逻辑（兼容合并本地 nai_preset_config.presets 与外部 st-chatu8.yushe）。

export const CHATU8_SETTINGS_KEY = 'st-chatu8';
export const EXT_PRESET_ID_PREFIX = 'ext:';

function trimPromptEdges(part) {
    if (typeof part !== 'string') return '';
    return part.trim().replace(/^[,\s]+|[,\s]+$/g, '').trim();
}

/**
 * 拼接多段英文/tag 提示词：过滤空段并清理各段首尾多余逗号，不破坏 NAI 权重语法
 * @param {Array<string>} parts
 * @returns {string}
 */
export function joinPromptParts(parts) {
    if (!Array.isArray(parts)) return '';
    return parts.map(trimPromptEdges).filter(Boolean).join(', ');
}

/**
 * 清洗生图提示词中附带的中文翻译括号注释（如 `1girl（1个女孩）` / `smile(微笑)`），
 * 保留英文 Danbooru 括号（如 `alice (fate)`）、NAI 权重语法（`1.5::...::`、`((...))`、`{...}`、`[...]`）与 `source#...`。
 * 仅在组装预览与发送生图时调用，不改动存储库中用户可读的原记录。
 * @param {string} text
 * @returns {string}
 */
export function stripPromptChineseTranslations(text) {
    if (typeof text !== 'string' || !text) return '';
    let out = text;
    // 循环剥离嵌套含中文的全角/半角括号注释
    for (let i = 0; i < 6; i++) {
        const next = out
            .replace(/[ \t]*（[^（）]*[\u3400-\u4dbf\u4e00-\u9fff][^（）]*）/g, '')
            .replace(/[ \t]*\([^()]*[\u3400-\u4dbf\u4e00-\u9fff][^()]*\)/g, '');
        if (next === out) break;
        out = next;
    }
    return trimPromptEdges(
        out
            .replace(/，/g, ', ')
            .replace(/[ \t]*,[ \t]*/g, ', ')
            .replace(/(?:,\s*){2,}/g, ', ')
            .replace(/[ \t]{2,}/g, ' '),
    );
}

/**
 * 合并本地预设记录与外部 st-chatu8.yushe 数据源
 * @param {Array} localPresets
 * @param {Object} externalYushe
 * @returns {Array<{ id: string, name: string, tags: string[], favorite: boolean, available: boolean, prefix: string, suffix: string, negative: string }>}
 */
export function mergePresetList(localPresets = [], externalYushe = {}) {
    const locals = Array.isArray(localPresets) ? localPresets : [];
    const yushe = (externalYushe && typeof externalYushe === 'object') ? externalYushe : {};

    const localByName = new Map();
    for (const p of locals) {
        if (!p || !p.name) continue;
        localByName.set(p.name, p);
    }

    const allNames = new Set([
        ...Object.keys(yushe),
        ...localByName.keys(),
    ]);

    const merged = [];
    for (const name of allNames) {
        const own = localByName.get(name);
        const ext = yushe[name];
        const available = Boolean(ext && typeof ext === 'object');
        merged.push({
            id: own?.id ? String(own.id) : `${EXT_PRESET_ID_PREFIX}${name}`,
            name,
            tags: Array.isArray(own?.tags) ? [...own.tags] : [],
            favorite: Boolean(own?.favorite),
            available,
            prefix: available ? String(ext.fixedPrompt || '') : '',
            suffix: available ? String(ext.fixedPrompt_end || '') : '',
            negative: available ? String(ext.negativePrompt || '') : '',
        });
    }

    merged.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    return merged;
}

/**
 * 根据 id / ext:name / name 解析画风预设内容
 * @param {string|null|undefined} presetRef
 * @param {Object} sources
 * @param {Array} [sources.localPresets]
 * @param {Object} [sources.externalYushe]
 * @param {string} [sources.defaultPresetId]
 * @returns {{ status: 'none'|'ok'|'missing', id: string, name: string, prefix: string, suffix: string, negative: string, missing: boolean, reason: string }}
 */
export function resolvePresetFromSources(presetRef, { localPresets = [], externalYushe = {}, defaultPresetId = '' } = {}) {
    const rawRef = presetRef === undefined || presetRef === null ? '' : String(presetRef).trim();
    const effectiveRef = rawRef || String(defaultPresetId || '').trim();

    if (!effectiveRef) {
        return {
            status: 'none',
            id: '',
            name: '',
            prefix: '',
            suffix: '',
            negative: '',
            missing: false,
            reason: '',
        };
    }

    const locals = Array.isArray(localPresets) ? localPresets : [];
    const yushe = (externalYushe && typeof externalYushe === 'object') ? externalYushe : {};

    // 1. 按本地 preset.id 匹配
    let localMatch = locals.find(p => p && p.id === effectiveRef) || null;
    // 2. 支持 ext:<name> 虚拟 id
    let targetName = '';
    if (localMatch) {
        targetName = localMatch.name || '';
    } else if (effectiveRef.startsWith(EXT_PRESET_ID_PREFIX)) {
        targetName = effectiveRef.slice(EXT_PRESET_ID_PREFIX.length);
        localMatch = locals.find(p => p && p.name === targetName) || null;
    } else {
        // 3. 按预设 name 匹配（兼容规划 LLM 写预设名）
        targetName = effectiveRef;
        localMatch = locals.find(p => p && p.name === targetName) || null;
    }

    const extEntry = targetName && yushe[targetName] && typeof yushe[targetName] === 'object'
        ? yushe[targetName]
        : null;

    if (extEntry) {
        return {
            status: 'ok',
            id: localMatch?.id || `${EXT_PRESET_ID_PREFIX}${targetName}`,
            name: targetName,
            prefix: String(extEntry.fixedPrompt || ''),
            suffix: String(extEntry.fixedPrompt_end || ''),
            negative: String(extEntry.negativePrompt || ''),
            missing: false,
            reason: '',
        };
    }

    const displayName = targetName || effectiveRef;
    const reason = localMatch
        ? `预设「${displayName}」在外部数据源中已删除或改名，请重新关联或重选预设`
        : `未找到画风预设「${displayName}」`;

    return {
        status: 'missing',
        id: localMatch?.id || effectiveRef,
        name: displayName,
        prefix: '',
        suffix: '',
        negative: '',
        missing: true,
        reason,
    };
}

/**
 * 将解析后的画风预设拼入正/负向提示词
 * @param {Object} params
 * @param {string} [params.prompt]
 * @param {string} [params.negative]
 * @param {Object|null} [params.preset]
 * @returns {{ positive: string, negative: string }}
 */
export function applyPresetToPrompts({ prompt = '', negative = '', preset = null } = {}) {
    if (preset && preset.status === 'ok') {
        return {
            positive: stripPromptChineseTranslations(joinPromptParts([preset.prefix, prompt, preset.suffix])),
            negative: stripPromptChineseTranslations(joinPromptParts([preset.negative, negative])),
        };
    }
    return {
        positive: stripPromptChineseTranslations(String(prompt || '')),
        negative: stripPromptChineseTranslations(String(negative || '')),
    };
}

/**
 * 单点解析图片或槽位的有效画风预设 ID（零 ST 依赖）。
 * - mode='slot'：用于槽位重新生成，优先 slot.prompt.presetId，空则按需回退 defaultPresetId
 * - mode='asset'：用于图片展示 / 局部重绘，优先级为：
 *     1) 媒体元数据真源（indexedPresetId）
 *     2) 资产映射表（assetPresetMap[normPath]）
 *     3) 图片记录轻量兜底（image.presetId / image.yushe）
 *     4) 槽位草稿（slot.prompt.presetId）
 *     5) 按需回退 defaultPresetId
 * @param {Object} [params]
 * @returns {string}
 */
export function resolveImageEffectivePresetIdCore({
    image = null,
    slot = null,
    indexedPresetId = '',
    assetPresetMap = null,
    path = '',
    defaultPresetId = '',
    mode = 'asset',
    fallbackToDefault = false,
} = {}) {
    if (mode === 'slot') {
        const slotPreset = String(slot?.prompt?.presetId ?? '').trim();
        if (slotPreset) return slotPreset;
        return fallbackToDefault ? String(defaultPresetId || '').trim() : '';
    }

    const normPath = String(path || image?.path || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
    const fromIndex = String(indexedPresetId || '').trim();
    if (fromIndex) return fromIndex;

    if (normPath && assetPresetMap && typeof assetPresetMap === 'object') {
        const fromMap = String(assetPresetMap[normPath] || '').trim();
        if (fromMap) return fromMap;
    }

    const fromImage = String(image?.presetId || image?.yushe || '').trim();
    if (fromImage) return fromImage;

    const fromSlot = String(slot?.prompt?.presetId || '').trim();
    if (fromSlot) return fromSlot;

    return fallbackToDefault ? String(defaultPresetId || '').trim() : '';
}
