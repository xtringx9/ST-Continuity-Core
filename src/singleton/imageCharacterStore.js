// src/singleton/imageCharacterStore.js
// 文生图角色资产库与自定义字段存储（独立文件 user/files/ccore_image_characters_store.json）
// 模式参照 src/singleton/promptLibraryStore.js：
// - 内存缓存（同步读取，供槽位编辑弹窗 / 提示词装配 / 规划目录注入使用）
// - 启动时异步加载；读取失败不视为空库（禁止保存，避免覆盖已有数据）
// - 修改先更新内存，防抖串行落盘；派发 ccore:image-characters-changed

import { getContext } from '../../../../../extensions.js';
import { readRawDocument, writeRawDocument } from '../shared/userFileBridge.js';
import { debugLog, errorLog, infoLog } from '../utils/logger.js';
import characterStore from './characterStore.js';
import {
    createEmptyImageCharacterStore,
    createCharacterId,
    normalizeImageCharacterStore,
    normalizeCharacterEntry,
    normalizeFieldsList,
    getActiveCharactersFromStore,
    remapCardBindingInBindings,
    deleteCardBindingInBindings,
    removeOutfitReferencesFromCharacters,
} from '../services/image/imageCharacterModel.js';

export const IMAGE_CHARACTERS_SCOPE = 'image-characters';
export const IMAGE_CHARACTERS_EVENT = 'ccore:image-characters-changed';
export const IMAGE_CHARACTERS_SAVED_EVENT = 'ccore:image-characters-saved';

const LOG_TAG = '[ImageCharacterStore]';
const SAVE_DEBOUNCE_MS = 300;

function withCoreStore(fn) {
    try {
        if (characterStore.isCharacterStoreLoaded() && !characterStore.getCharacterStoreError()) {
            fn(characterStore);
        }
    } catch (err) {
        debugLog(LOG_TAG, '同步核心角色库失败（不影响主写）:', err);
    }
}

let storeDoc = null;
let loaded = false;
let loadingPromise = null;
let loadError = null;
let dirty = false;
let saveTimer = null;
let savePromise = Promise.resolve();
let lastSaveError = null;

function emitChanged() {
    try { window.dispatchEvent(new CustomEvent(IMAGE_CHARACTERS_EVENT)); } catch { /* 忽略 */ }
    try { document.dispatchEvent(new CustomEvent(IMAGE_CHARACTERS_EVENT)); } catch { /* 忽略 */ }
}

function emitSaved() {
    try { window.dispatchEvent(new CustomEvent(IMAGE_CHARACTERS_SAVED_EVENT)); } catch { /* 忽略 */ }
    try { document.dispatchEvent(new CustomEvent(IMAGE_CHARACTERS_SAVED_EVENT)); } catch { /* 忽略 */ }
}

async function loadInternal() {
    try {
        const raw = await readRawDocument(IMAGE_CHARACTERS_SCOPE);
        if (raw !== null) {
            if (
                (raw.characters !== undefined && !Array.isArray(raw.characters))
                || (raw.fields !== undefined && !Array.isArray(raw.fields))
            ) {
                throw new Error(`${LOG_TAG} 角色库文件结构无效（fields/characters 非数组）`);
            }
            storeDoc = normalizeImageCharacterStore(raw);
        } else {
            storeDoc = createEmptyImageCharacterStore();
        }
        loadError = null;
        debugLog(LOG_TAG, '已加载角色资产库', {
            characters: storeDoc.characters.length,
            fields: storeDoc.fields.length,
        });
    } catch (err) {
        loadError = err;
        errorLog(`${LOG_TAG} 读取角色库失败（禁止保存以免覆盖已有数据）:`, err);
    } finally {
        loaded = true;
    }
    return storeDoc;
}

/** 等待首次加载完成（成功或失败都 resolve；用 getImageCharacterStoreError 判断失败） */
export function ready() {
    if (!loadingPromise) loadingPromise = loadInternal();
    return loadingPromise;
}

export function isImageCharacterStoreLoaded() {
    return loaded;
}

export function getImageCharacterStoreError() {
    return loadError;
}

export function isImageCharacterStoreDirty() {
    return dirty;
}

export function getImageCharacterStoreSaveError() {
    return lastSaveError;
}

/** 同步取角色库文档（未加载完成时返回空默认结构，仅用于渲染兜底） */
export function getImageCharacterStore() {
    if (!storeDoc) return createEmptyImageCharacterStore();
    return storeDoc;
}

export function getCharacterFields() {
    return getImageCharacterStore().fields;
}

export function getCharacters() {
    return getImageCharacterStore().characters;
}

export function getCharacterById(id) {
    if (!id) return null;
    return getCharacters().find(c => c && c.id === id) || null;
}

export function getBindings() {
    return getImageCharacterStore().bindings;
}

function schedulePersist() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        saveTimer = null;
        saveImageCharacterStoreNow().catch(() => { /* 错误已记录 */ });
    }, SAVE_DEBOUNCE_MS);
}

/**
 * 修改角色库（同步更新内存，防抖落盘）。
 * 读取失败 / 尚未加载时抛错，阻止覆盖已有数据。
 * @param {(doc: Object) => *} mutator
 */
export function mutateImageCharacterStore(mutator) {
    if (loadError) throw loadError;
    if (!loaded || !storeDoc) throw new Error(`${LOG_TAG} 角色库尚未加载完成`);
    const result = mutator(storeDoc);
    storeDoc.updatedAt = Date.now();
    dirty = true;
    schedulePersist();
    emitChanged();
    return result;
}

/** 立即落盘（等待前一次写入后串行执行） */
export function saveImageCharacterStoreNow() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    if (loadError) return Promise.reject(loadError);
    if (!loaded || !storeDoc) return Promise.reject(new Error(`${LOG_TAG} 角色库尚未加载完成`));
    const snapshot = JSON.parse(JSON.stringify(storeDoc));
    dirty = false;
    const task = savePromise.then(async () => {
        try {
            await writeRawDocument(IMAGE_CHARACTERS_SCOPE, snapshot);
            lastSaveError = null;
            infoLog(LOG_TAG, '角色库已保存', {
                characters: snapshot.characters.length,
                fields: snapshot.fields.length,
            });
            emitSaved();
        } catch (err) {
            lastSaveError = err;
            dirty = true;
            throw err;
        }
    });
    savePromise = task.catch(() => {});
    return task;
}

/**
 * 显式提交整份草稿文档：规范化 → 写盘成功后替换内存并派发事件
 * @param {Object} doc
 * @returns {Promise<Object>}
 */
export async function commitImageCharacterStoreDocument(doc) {
    if (loadError) throw loadError;
    if (!loaded) await ready();
    if (loadError) throw loadError;
    if (!storeDoc) throw new Error(`${LOG_TAG} 角色库尚未加载完成`);
    const normalized = normalizeImageCharacterStore(doc);
    normalized.updatedAt = Date.now();
    const snapshot = JSON.parse(JSON.stringify(normalized));
    await writeRawDocument(IMAGE_CHARACTERS_SCOPE, snapshot);
    storeDoc = snapshot;
    dirty = false;
    lastSaveError = null;
    withCoreStore((cs) => cs.syncFromImageCharacterStoreDocument(snapshot));
    infoLog(LOG_TAG, '角色库已提交保存', {
        characters: snapshot.characters.length,
        fields: snapshot.fields.length,
    });
    emitSaved();
    emitChanged();
    return JSON.parse(JSON.stringify(snapshot));
}

/** 重置内存状态并重新加载 */
export function reloadImageCharacterStore() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    storeDoc = null;
    loaded = false;
    loadingPromise = null;
    loadError = null;
    dirty = false;
    lastSaveError = null;
    return ready();
}

/**
 * 新增或更新单个角色
 * @param {Object} charDraft
 * @returns {Object} 规范化后的角色副本
 */
export function upsertCharacter(charDraft, { skipCoreSync = false } = {}) {
    const saved = mutateImageCharacterStore((doc) => {
        const draftId = typeof charDraft?.id === 'string' ? charDraft.id.trim() : '';
        const normalized = normalizeCharacterEntry({
            ...(charDraft || {}),
            id: draftId || createCharacterId(),
        });
        const idx = doc.characters.findIndex(c => c && c.id === normalized.id);
        if (idx >= 0) {
            doc.characters[idx] = normalized;
        } else {
            doc.characters.push(normalized);
        }
        return JSON.parse(JSON.stringify(normalized));
    });
    if (!skipCoreSync) {
        withCoreStore((cs) => cs.syncFromImageCharacter(saved));
    }
    return saved;
}

/**
 * 删除单个角色并清理所有绑定中的该角色 ID（保留 chatOverrides 显式空数组键）
 * @param {string} charId
 * @returns {boolean}
 */
export function deleteCharacter(charId, { skipCoreSync = false } = {}) {
    if (!charId) return false;
    const removed = mutateImageCharacterStore((doc) => {
        const before = doc.characters.length;
        doc.characters = doc.characters.filter(c => c && c.id !== charId);
        if (doc.characters.length === before) return false;

        const cardDefaults = doc.bindings?.cardDefaults || {};
        for (const [k, arr] of Object.entries(cardDefaults)) {
            if (!Array.isArray(arr)) continue;
            const filtered = arr.filter(id => id !== charId);
            if (filtered.length > 0) cardDefaults[k] = filtered;
            else delete cardDefaults[k];
        }

        const chatOverrides = doc.bindings?.chatOverrides || {};
        for (const [k, arr] of Object.entries(chatOverrides)) {
            if (!Array.isArray(arr)) continue;
            // 保留显式覆盖键，即使移除该角色后变为 []
            chatOverrides[k] = arr.filter(id => id !== charId);
        }
        return true;
    });
    if (removed && !skipCoreSync) {
        withCoreStore((cs) => cs.deleteCoreCharacter(charId));
    }
    return removed;
}

/**
 * 替换自定义字段列表
 * @param {Array<Object>} nextFields
 * @returns {Array<Object>}
 */
export function replaceFields(nextFields) {
    return mutateImageCharacterStore((doc) => {
        doc.fields = normalizeFieldsList(nextFields);
        return JSON.parse(JSON.stringify(doc.fields));
    });
}

/**
 * 设置当前角色卡的默认激活角色列表
 * @param {string} cardKey
 * @param {string[]} charIds
 */
export function setCardDefaultBinding(cardKey, charIds, { skipCoreSync = false } = {}) {
    const key = String(cardKey || '').trim();
    if (!key) return [];
    const res = mutateImageCharacterStore((doc) => {
        const validIds = new Set(doc.characters.map(c => c.id));
        const clean = [...new Set((Array.isArray(charIds) ? charIds : []).filter(id => validIds.has(id)))];
        doc.bindings ||= { cardDefaults: {}, chatOverrides: {} };
        doc.bindings.cardDefaults ||= {};
        if (clean.length > 0) {
            doc.bindings.cardDefaults[key] = clean;
        } else {
            delete doc.bindings.cardDefaults[key];
        }
        return [...clean];
    });
    if (!skipCoreSync) {
        withCoreStore((cs) => cs.setCoreCardDefaultBinding(key, charIds));
    }
    return res;
}

/**
 * 设置或清除当前聊天的独立激活覆盖（传 null/undefined 清除覆盖以恢复跟随角色卡默认）
 * @param {string} chatId
 * @param {string[]|null|undefined} charIdsOrNull
 * @param {{ skipCoreSync?: boolean }} [options]
 */
export function setChatOverrideBinding(chatId, charIdsOrNull, { skipCoreSync = false } = {}) {
    const key = String(chatId || '').trim();
    if (!key) return null;
    const res = mutateImageCharacterStore((doc) => {
        doc.bindings ||= { cardDefaults: {}, chatOverrides: {} };
        doc.bindings.chatOverrides ||= {};
        if (charIdsOrNull === null || charIdsOrNull === undefined) {
            delete doc.bindings.chatOverrides[key];
            return null;
        }
        const validIds = new Set(doc.characters.map(c => c.id));
        const clean = [...new Set((Array.isArray(charIdsOrNull) ? charIdsOrNull : []).filter(id => validIds.has(id)))];
        doc.bindings.chatOverrides[key] = clean;
        return [...clean];
    });
    if (!skipCoreSync) {
        withCoreStore((cs) => cs.setCoreChatOverrideBinding(key, charIdsOrNull));
    }
    return res;
}

/**
 * 获取当前 ST 角色卡/群聊与当前聊天的稳定绑定键
 * @returns {{ cardKey: string, cardLabel: string, chatId: string, chatFile: string, chatLabel: string, isGroup: boolean }}
 */
export function getCurrentBindingContext() {
    try {
        const ctx = getContext();
        const isGroup = Boolean(ctx?.groupId);
        let cardKey = '';
        let cardLabel = '';
        if (isGroup) {
            cardKey = `group:${ctx.groupId}`;
            const grp = Array.isArray(ctx?.groups)
                ? ctx.groups.find(g => String(g?.id ?? '') === String(ctx.groupId))
                : null;
            cardLabel = grp?.name || `群聊 (${ctx.groupId})`;
        } else {
            const card = ctx?.characters?.[ctx?.characterId];
            cardKey = String(card?.avatar || card?.name || '').trim();
            cardLabel = String(card?.name || cardKey || '').trim();
        }
        const chatFile = ctx?.chatId ? String(ctx.chatId).trim() : '';
        const chatId = (cardKey && chatFile) ? `${cardKey}::${chatFile}` : chatFile;
        return {
            cardKey,
            cardLabel,
            chatId,
            chatFile,
            chatLabel: chatFile,
            isGroup,
        };
    } catch {
        return {
            cardKey: '',
            cardLabel: '',
            chatId: '',
            chatFile: '',
            chatLabel: '',
            isGroup: false,
        };
    }
}

/**
 * 读取当前上下文激活的角色列表
 * @param {{ cardKey?: string, chatId?: string }} [contextOverride]
 * @returns {{ characters: Array<Object>, charIds: string[], source: 'chat'|'card'|'none', context: Object }}
 */
export function getActiveCharacters(contextOverride = null) {
    const context = contextOverride || getCurrentBindingContext();
    const res = getActiveCharactersFromStore(getImageCharacterStore(), context);
    return {
        ...res,
        context,
    };
}

/**
 * 枚举宿主当前存在的所有角色卡与群聊，供「绑定管理/重映射」识别有效或悬空绑定
 * @returns {Array<{ cardKey: string, label: string, isGroup: boolean }>}
 */
export function listKnownHostCards() {
    const out = [];
    const seen = new Set();
    try {
        const ctx = getContext();
        const chars = Array.isArray(ctx?.characters) ? ctx.characters : [];
        chars.forEach((c, idx) => {
            if (!c) return;
            const avatar = String(c.avatar || '').trim();
            const cardKey = String(avatar || c.name || '').trim();
            if (!cardKey || seen.has(cardKey)) return;
            seen.add(cardKey);
            out.push({
                cardKey,
                label: String(c.name || cardKey).trim(),
                avatar,
                charIndex: idx,
                isGroup: false,
            });
        });
        const groups = Array.isArray(ctx?.groups) ? ctx.groups : [];
        for (const g of groups) {
            if (!g || g.id === undefined || g.id === null) continue;
            const cardKey = `group:${g.id}`;
            if (seen.has(cardKey)) continue;
            seen.add(cardKey);
            out.push({
                cardKey,
                label: String(g.name || `群聊 (${g.id})`).trim(),
                avatar: '',
                charIndex: -1,
                isGroup: true,
            });
        }
    } catch {
        // 忽略上下文不可用
    }
    return out;
}

/**
 * 将旧角色卡 cardKey 的默认绑定与聊天覆盖迁移/合并到新角色卡 cardKey
 * @param {string} oldCardKey
 * @param {string} newCardKey
 * @param {{ merge?: boolean }} [options]
 * @returns {{ movedCardDefault: boolean, movedChatOverrides: number }}
 */
export function remapCardBinding(oldCardKey, newCardKey, options = {}) {
    const out = mutateImageCharacterStore((doc) => {
        const res = remapCardBindingInBindings(doc.bindings, oldCardKey, newCardKey, options);
        doc.bindings = res.bindings;
        return {
            movedCardDefault: res.movedCardDefault,
            movedChatOverrides: res.movedChatOverrides,
        };
    });
    if (!options?.skipCoreSync) {
        withCoreStore((cs) => cs.remapCoreCardBinding(oldCardKey, newCardKey, options));
    }
    return out;
}

/**
 * 删除指定角色卡 cardKey 下的默认绑定及关联聊天覆盖
 * @param {string} cardKey
 * @param {{ skipCoreSync?: boolean }} [options]
 * @returns {{ removedCardDefault: boolean, removedChatOverrides: number }}
 */
export function deleteCardBinding(cardKey, options = {}) {
    const out = mutateImageCharacterStore((doc) => {
        const res = deleteCardBindingInBindings(doc.bindings, cardKey);
        doc.bindings = res.bindings;
        return {
            removedCardDefault: res.removedCardDefault,
            removedChatOverrides: res.removedChatOverrides,
        };
    });
    if (!options?.skipCoreSync) {
        withCoreStore((cs) => cs.deleteCoreCardBinding(cardKey));
    }
    return out;
}

/**
 * 从全部角色中移除指定服装 ID 的关联与默认引用
 * @param {string} outfitId
 * @returns {number} 变更的角色数量
 */
export function removeOutfitFromAllCharacters(outfitId) {
    if (!outfitId) return 0;
    return mutateImageCharacterStore((doc) => {
        const res = removeOutfitReferencesFromCharacters(doc.characters, outfitId);
        if (res.changedCount > 0) {
            doc.characters = res.characters;
        }
        return res.changedCount;
    });
}

// 模块加载即预取（不阻塞调用方；失败由 getImageCharacterStoreError 暴露）
ready().catch(() => { /* 忽略 */ });

export default {
    ready,
    isImageCharacterStoreLoaded,
    getImageCharacterStoreError,
    isImageCharacterStoreDirty,
    getImageCharacterStoreSaveError,
    getImageCharacterStore,
    getCharacterFields,
    getCharacters,
    getCharacterById,
    getBindings,
    mutateImageCharacterStore,
    saveImageCharacterStoreNow,
    commitImageCharacterStoreDocument,
    reloadImageCharacterStore,
    upsertCharacter,
    deleteCharacter,
    replaceFields,
    setCardDefaultBinding,
    setChatOverrideBinding,
    getCurrentBindingContext,
    getActiveCharacters,
    listKnownHostCards,
    remapCardBinding,
    deleteCardBinding,
    removeOutfitFromAllCharacters,
};
