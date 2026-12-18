// src/services/image/presetResolver.js
// 画风预设解析器（ST 薄包装）：隔离外部预设数据源与本地预设配置，供生图管线与 UI 使用。

import { extension_settings } from '../../../../../../extensions.js';
import configManager from '../../singleton/configManager.js';
import {
    CHATU8_SETTINGS_KEY,
    EXT_PRESET_ID_PREFIX,
    joinPromptParts,
    mergePresetList,
    resolvePresetFromSources,
    applyPresetToPrompts,
} from './presetResolverCore.js';

export {
    CHATU8_SETTINGS_KEY,
    EXT_PRESET_ID_PREFIX,
    joinPromptParts,
    applyPresetToPrompts,
};

function readPresetSources(deps = {}) {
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
 * 列出所有可用画风预设（合并本地预设与外部预设数据源）
 * @param {{ deps?: Object }} [options]
 * @returns {Array<{ id: string, name: string, tags: string[], favorite: boolean, available: boolean, prefix: string, suffix: string, negative: string }>}
 */
export function listAvailablePresets(options = {}) {
    const { localPresets, externalYushe } = readPresetSources(options.deps);
    return mergePresetList(localPresets, externalYushe);
}

/**
 * 按 presetId / name 解析画风预设（presetRef 为空时回退 defaultPresetId；显式传 null/false 则不使用预设）
 * @param {string|null|false|undefined} presetRef
 * @param {{ fallbackToDefault?: boolean, deps?: Object }} [options]
 * @returns {{ status: 'none'|'ok'|'missing', id: string, name: string, prefix: string, suffix: string, negative: string, missing: boolean, reason: string }}
 */
export function resolvePreset(presetRef, options = {}) {
    const { localPresets, externalYushe, defaultPresetId } = readPresetSources(options.deps);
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

/**
 * 读取外部预设源当前激活的预设名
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
