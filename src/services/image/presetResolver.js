// src/services/image/presetResolver.js
// 画风预设解析器（ST 薄包装）：默认只从本插件提示词库 `type: 'image'` 组读取，彻底与外部预设解耦；
// 若调用方显式传 legacy deps（测试或智绘姬对比场景），仍兼容回退 presetResolverCore。

import { extension_settings } from '../../../../../../extensions.js';
import configManager from '../../singleton/configManager.js';
import promptLibraryStore from '../../singleton/promptLibraryStore.js';
import { getIndexedImagePresetId } from '../../singleton/imageIndexStore.js';
import {
    flattenLibraryImagePresets,
    resolveLibraryImagePreset,
} from './imagePresetCore.js';
import {
    CHATU8_SETTINGS_KEY,
    EXT_PRESET_ID_PREFIX,
    joinPromptParts,
    stripPromptChineseTranslations,
    mergePresetList,
    resolvePresetFromSources,
    applyPresetToPrompts,
    resolveImageEffectivePresetIdCore,
} from './presetResolverCore.js';

export {
    CHATU8_SETTINGS_KEY,
    EXT_PRESET_ID_PREFIX,
    joinPromptParts,
    stripPromptChineseTranslations,
    applyPresetToPrompts,
    resolveImageEffectivePresetIdCore,
};

function hasLegacySources(deps = {}) {
    return deps && (deps.localPresets !== undefined || deps.externalYushe !== undefined);
}

function readLegacyPresetSources(deps = {}) {
    const localPresets = Array.isArray(deps.localPresets)
        ? deps.localPresets
        : configManager.getNaiPresets();

    let externalYushe = deps.externalYushe;
    if (!externalYushe) {
        const chatu8 = (typeof extension_settings !== 'undefined' && extension_settings)
            ? extension_settings[CHATU8_SETTINGS_KEY]
            : null;
        externalYushe = (chatu8 && typeof chatu8.yushe === 'object') ? chatu8.yushe : {};
    }

    const defaultPresetId = deps.defaultPresetId !== undefined
        ? deps.defaultPresetId
        : (configManager.getImageConfig()?.nai?.defaultPresetId || '');

    return { localPresets, externalYushe, defaultPresetId };
}

/**
 * 列出所有可用画风预设（默认仅列出本插件提示词库 `type: 'image'` 组）
 * @param {{ deps?: Object }} [options]
 * @returns {Array<{ id: string, name: string, tags: string[], favorite: boolean, available: boolean, prefix: string, suffix: string, negative: string }>}
 */
export function listAvailablePresets(options = {}) {
    if (hasLegacySources(options.deps)) {
        const { localPresets, externalYushe } = readLegacyPresetSources(options.deps);
        return mergePresetList(localPresets, externalYushe);
    }
    const lib = options.deps?.library || promptLibraryStore.getPromptLibrary();
    return flattenLibraryImagePresets(lib);
}

/**
 * 按 presetId / name 解析画风预设（presetRef 为空时回退 defaultPresetId；显式传 null/false 则不使用预设）
 * @param {string|null|false|undefined} presetRef
 * @param {{ fallbackToDefault?: boolean, deps?: Object }} [options]
 * @returns {{ status: 'none'|'ok'|'missing', id: string, name: string, prefix: string, suffix: string, negative: string, missing: boolean, reason: string }}
 */
export function resolvePreset(presetRef, options = {}) {
    const defaultPresetId = options.deps?.defaultPresetId !== undefined
        ? options.deps.defaultPresetId
        : (configManager.getImageConfig()?.nai?.defaultPresetId || '');

    if (hasLegacySources(options.deps)) {
        const { localPresets, externalYushe } = readLegacyPresetSources(options.deps);
        if (presetRef === false || presetRef === null) {
            return resolvePresetFromSources('', { localPresets, externalYushe, defaultPresetId: '' });
        }
        const fallbackDefault = options.fallbackToDefault !== false ? defaultPresetId : '';
        return resolvePresetFromSources(presetRef, {
            localPresets,
            externalYushe,
            defaultPresetId: fallbackDefault,
        });
    }

    const lib = options.deps?.library || promptLibraryStore.getPromptLibrary();
    if (presetRef === false || presetRef === null) {
        return resolveLibraryImagePreset('', { library: lib, defaultPresetId: '' });
    }
    const fallbackDefault = options.fallbackToDefault !== false ? defaultPresetId : '';
    return resolveLibraryImagePreset(presetRef, {
        library: lib,
        defaultPresetId: fallbackDefault,
    });
}

/**
 * 解析 presetRef 的实际显示名称（供灯箱/信息展示）：
 *   - '__none__' -> 不使用预设
 *   - 空字符串 -> 跟随默认预设，并解析出 image_config.nai.defaultPresetId 对应的实际预设名
 *   - 其他 -> 按 id / name 在可用预设列表中匹配出名称，找不到时回退 id/去前缀名称
 * @param {string|null|undefined} presetRef
 * @param {{ deps?: Object }} [options]
 * @returns {string}
 */
export function resolvePresetDisplayLabel(presetRef, options = {}) {
    const raw = String(presetRef ?? '').trim();
    if (raw === '__none__') return '不使用预设';

    let target = raw;
    let isDefaultFallback = false;
    if (!target) {
        isDefaultFallback = true;
        try {
            target = String(configManager.getImageConfig()?.nai?.defaultPresetId || '').trim();
        } catch { /* 忽略 */ }
    }
    if (!target) return '未设置默认预设';

    try {
        const list = listAvailablePresets(options);
        const hit = list.find(p => p && (p.id === target || p.name === target));
        if (hit?.name) return hit.name;
    } catch { /* 忽略 */ }

    if (target.startsWith(EXT_PRESET_ID_PREFIX)) {
        const stripped = target.slice(EXT_PRESET_ID_PREFIX.length).trim();
        if (stripped) return stripped;
    }
    return target || (isDefaultFallback ? '未设置默认预设' : raw);
}

/**
 * 单点解析图片或槽位的有效画风预设 ID（自动读取媒体索引与全局默认预设）
 * @param {Object} [params]
 * @returns {string}
 */
export function resolveImageEffectivePresetId({
    image = null,
    slot = null,
    path = '',
    assetPresetMap = null,
    mode = 'asset',
    fallbackToDefault = false,
    deps = null,
} = {}) {
    const rawPath = path || image?.path || '';
    const indexedPresetId = deps?.indexedPresetId !== undefined
        ? deps.indexedPresetId
        : (rawPath ? getIndexedImagePresetId(rawPath) : '');
    let defaultPresetId = '';
    if (deps?.defaultPresetId !== undefined) {
        defaultPresetId = deps.defaultPresetId;
    } else if (fallbackToDefault) {
        try {
            defaultPresetId = String(configManager.getImageConfig()?.nai?.defaultPresetId || '').trim();
        } catch { /* 忽略 */ }
    }
    return resolveImageEffectivePresetIdCore({
        image,
        slot,
        indexedPresetId,
        assetPresetMap,
        path: rawPath,
        defaultPresetId,
        mode,
        fallbackToDefault,
    });
}

/**
 * 读取外部预设源当前激活的预设名（供智绘姬切换模式读取）
 * @returns {string}
 */
export function getExternalActivePresetName() {
    try {
        const chatu8 = (typeof extension_settings !== 'undefined' && extension_settings)
            ? extension_settings[CHATU8_SETTINGS_KEY]
            : null;
        if (!chatu8 || typeof chatu8 !== 'object') return '';
        const mode = chatu8.mode || 'comfyui';
        return String(chatu8[`yusheid_${mode}`] || '');
    } catch {
        return '';
    }
}
