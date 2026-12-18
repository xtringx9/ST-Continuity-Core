// src/services/image/characterResolver.js
// M3 角色库运行时桥接：接入 slotImageService 装配钩子、规划提示词目录生成与解析器名称回填。

import imageCharacterStore, {
    getImageCharacterStore,
    getActiveCharacters,
} from '../../singleton/imageCharacterStore.js';
import { setSlotCharacterResolver } from './slotImageService.js';
import {
    findCharacterInStore,
    buildCharLibDirectory,
    resolveCharacterEntryCore,
} from './characterResolverCore.js';

let initialized = false;

/**
 * 展开槽位单个角色条目（透传给 promptAssemblerCore.characterResolverFn）
 * @param {Object} charEntry
 * @returns {Object}
 */
export function resolveSlotCharacter(charEntry) {
    return resolveCharacterEntryCore(charEntry, getImageCharacterStore());
}

/**
 * 生成当前激活角色的极简 [charlib|...] 目录文本（供规划 AI 提示词 {{ccore_image_charlib}} 使用）
 * @param {{ cardKey?: string, chatId?: string }} [contextOverride]
 * @returns {string}
 */
export function buildActiveCharLibText(contextOverride = null) {
    const store = getImageCharacterStore();
    const { characters } = getActiveCharacters(contextOverride);
    return buildCharLibDirectory(characters, store.fields, store.characters);
}

/**
 * 供 imagePlanParser 解析 [char|ref:...] 时回填稳定 charId 与规范 name
 * @param {string|Object} refNameOrObj
 * @returns {{ charId: string, name: string, missing: boolean }}
 */
export function resolveCharacterRefForParser(refNameOrObj) {
    const rawName = typeof refNameOrObj === 'string'
        ? refNameOrObj.trim()
        : String(refNameOrObj?.name || refNameOrObj?.charId || '').trim();
    if (!rawName && !(refNameOrObj && typeof refNameOrObj === 'object' && refNameOrObj.charId)) {
        return { charId: '', name: '', missing: true };
    }
    const hit = findCharacterInStore(getImageCharacterStore(), refNameOrObj);
    if (!hit) {
        return { charId: '', name: rawName, missing: true };
    }
    return {
        charId: hit.id,
        name: hit.name,
        missing: false,
    };
}

/**
 * 初始化 M3 角色解析钩子并预热角色库存储（幂等）
 */
export function initImageCharacterResolver() {
    setSlotCharacterResolver(resolveSlotCharacter);
    if (!initialized) {
        initialized = true;
        imageCharacterStore.ready().catch(() => { /* 失败由 store 状态暴露 */ });
    }
}
