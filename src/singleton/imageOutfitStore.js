// src/singleton/imageOutfitStore.js
// 文生图服装库存储（独立文件 user/files/ccore_image_outfits_store.json）
// 模式参照 src/singleton/imageCharacterStore.js：
// - 内存缓存（同步读取，供槽位编辑弹窗 / 提示词装配 / 规划目录注入使用）
// - 启动时异步加载；读取失败不视为空库（禁止保存，避免覆盖已有数据）
// - 修改先更新内存，防抖串行落盘；派发 ccore:image-outfits-changed

import { readRawDocument, writeRawDocument } from '../shared/userFileBridge.js';
import { debugLog, errorLog, infoLog } from '../utils/logger.js';
import { getCurrentBindingContext } from './imageCharacterStore.js';
import {
    createEmptyImageOutfitStore,
    createOutfitId,
    normalizeImageOutfitStore,
    normalizeOutfitEntry,
    getActiveOutfitsFromStore,
    remapCardBindingInBindings,
    deleteCardBindingInBindings,
} from '../services/image/imageOutfitModel.js';

export const IMAGE_OUTFITS_SCOPE = 'image-outfits';
export const IMAGE_OUTFITS_EVENT = 'ccore:image-outfits-changed';
export const IMAGE_OUTFITS_SAVED_EVENT = 'ccore:image-outfits-saved';

const LOG_TAG = '[ImageOutfitStore]';
const SAVE_DEBOUNCE_MS = 300;

let storeDoc = null;
let loaded = false;
let loadingPromise = null;
let loadError = null;
let dirty = false;
let saveTimer = null;
let savePromise = Promise.resolve();
let lastSaveError = null;

function emitChanged() {
    try { window.dispatchEvent(new CustomEvent(IMAGE_OUTFITS_EVENT)); } catch { /* 忽略 */ }
    try { document.dispatchEvent(new CustomEvent(IMAGE_OUTFITS_EVENT)); } catch { /* 忽略 */ }
}

function emitSaved() {
    try { window.dispatchEvent(new CustomEvent(IMAGE_OUTFITS_SAVED_EVENT)); } catch { /* 忽略 */ }
    try { document.dispatchEvent(new CustomEvent(IMAGE_OUTFITS_SAVED_EVENT)); } catch { /* 忽略 */ }
}

async function loadInternal() {
    try {
        const raw = await readRawDocument(IMAGE_OUTFITS_SCOPE);
        if (raw !== null) {
            if (raw.outfits !== undefined && !Array.isArray(raw.outfits)) {
                throw new Error(`${LOG_TAG} 服装库文件结构无效（outfits 非数组）`);
            }
            storeDoc = normalizeImageOutfitStore(raw);
        } else {
            storeDoc = createEmptyImageOutfitStore();
        }
        loadError = null;
        debugLog(LOG_TAG, '已加载服装库', {
            outfits: storeDoc.outfits.length,
        });
    } catch (err) {
        loadError = err;
        errorLog(`${LOG_TAG} 读取服装库失败（禁止保存以免覆盖已有数据）:`, err);
    } finally {
        loaded = true;
    }
    return storeDoc;
}

/** 等待首次加载完成（成功或失败都 resolve；用 getImageOutfitStoreError 判断失败） */
export function ready() {
    if (!loadingPromise) loadingPromise = loadInternal();
    return loadingPromise;
}

export function isImageOutfitStoreLoaded() {
    return loaded;
}

export function getImageOutfitStoreError() {
    return loadError;
}

export function isImageOutfitStoreDirty() {
    return dirty;
}

export function getImageOutfitStoreSaveError() {
    return lastSaveError;
}

/** 同步取服装库文档（未加载完成时返回空默认结构） */
export function getImageOutfitStore() {
    if (!storeDoc) return createEmptyImageOutfitStore();
    return storeDoc;
}

export function getOutfits() {
    return getImageOutfitStore().outfits;
}

export function getOutfitById(id) {
    if (!id) return null;
    return getOutfits().find(o => o && o.id === id) || null;
}

export function getOutfitBindings() {
    return getImageOutfitStore().bindings || { cardDefaults: {}, chatOverrides: {} };
}

function schedulePersist() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        saveTimer = null;
        saveImageOutfitStoreNow().catch(() => { /* 错误已记录 */ });
    }, SAVE_DEBOUNCE_MS);
}

/**
 * 修改服装库（同步更新内存，防抖落盘）。
 * @param {(doc: Object) => *} mutator
 */
export function mutateImageOutfitStore(mutator) {
    if (loadError) throw loadError;
    if (!loaded || !storeDoc) throw new Error(`${LOG_TAG} 服装库尚未加载完成`);
    const result = mutator(storeDoc);
    storeDoc.updatedAt = Date.now();
    dirty = true;
    schedulePersist();
    emitChanged();
    return result;
}

/** 立即落盘（串行执行） */
export function saveImageOutfitStoreNow() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    if (loadError) return Promise.reject(loadError);
    if (!loaded || !storeDoc) return Promise.reject(new Error(`${LOG_TAG} 服装库尚未加载完成`));
    const snapshot = JSON.parse(JSON.stringify(storeDoc));
    dirty = false;
    const task = savePromise.then(async () => {
        try {
            await writeRawDocument(IMAGE_OUTFITS_SCOPE, snapshot);
            lastSaveError = null;
            infoLog(LOG_TAG, '服装库已保存', {
                outfits: snapshot.outfits.length,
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

/** 重置内存状态并重新加载 */
export function reloadImageOutfitStore() {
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
 * 新增或更新单套服装
 * @param {Object} outfitDraft
 * @returns {Object} 规范化后的服装副本
 */
export function upsertOutfit(outfitDraft) {
    return mutateImageOutfitStore((doc) => {
        const draftId = typeof outfitDraft?.id === 'string' ? outfitDraft.id.trim() : '';
        const normalized = normalizeOutfitEntry({
            ...(outfitDraft || {}),
            id: draftId || createOutfitId(),
            updatedAt: Date.now(),
        });
        const idx = doc.outfits.findIndex(o => o && o.id === normalized.id);
        if (idx >= 0) {
            doc.outfits[idx] = normalized;
        } else {
            doc.outfits.push(normalized);
        }
        return JSON.parse(JSON.stringify(normalized));
    });
}

/**
 * 删除单套服装，并同步清理绑定中的该服装 ID（保留 chatOverrides 显式空数组键）
 * @param {string} outfitId
 * @returns {boolean}
 */
export function deleteOutfit(outfitId) {
    if (!outfitId) return false;
    return mutateImageOutfitStore((doc) => {
        const before = doc.outfits.length;
        doc.outfits = doc.outfits.filter(o => o && o.id !== outfitId);
        if (doc.outfits.length === before) return false;

        const cardDefaults = doc.bindings?.cardDefaults || {};
        for (const [k, arr] of Object.entries(cardDefaults)) {
            if (!Array.isArray(arr)) continue;
            const filtered = arr.filter(id => id !== outfitId);
            if (filtered.length > 0) cardDefaults[k] = filtered;
            else delete cardDefaults[k];
        }

        const chatOverrides = doc.bindings?.chatOverrides || {};
        for (const [k, arr] of Object.entries(chatOverrides)) {
            if (!Array.isArray(arr)) continue;
            chatOverrides[k] = arr.filter(id => id !== outfitId);
        }
        return true;
    });
}

/**
 * 设置某角色卡默认激活的服装 ID 列表
 */
export function setOutfitCardDefaultBinding(cardKey, outfitIds) {
    const key = String(cardKey || '').trim();
    if (!key) return [];
    return mutateImageOutfitStore((doc) => {
        const validIds = new Set(doc.outfits.map(o => o.id));
        const clean = [...new Set((Array.isArray(outfitIds) ? outfitIds : []).filter(id => validIds.has(id)))];
        doc.bindings ||= { cardDefaults: {}, chatOverrides: {} };
        doc.bindings.cardDefaults ||= {};
        if (clean.length > 0) {
            doc.bindings.cardDefaults[key] = clean;
        } else {
            delete doc.bindings.cardDefaults[key];
        }
        return [...clean];
    });
}

/**
 * 设置或清除某聊天的独立服装激活覆盖（传 null/undefined 清除覆盖以恢复继承角色卡默认）
 */
export function setOutfitChatOverrideBinding(chatId, outfitIdsOrNull) {
    const key = String(chatId || '').trim();
    if (!key) return null;
    return mutateImageOutfitStore((doc) => {
        doc.bindings ||= { cardDefaults: {}, chatOverrides: {} };
        doc.bindings.chatOverrides ||= {};
        if (outfitIdsOrNull === null || outfitIdsOrNull === undefined) {
            delete doc.bindings.chatOverrides[key];
            return null;
        }
        const validIds = new Set(doc.outfits.map(o => o.id));
        const clean = [...new Set((Array.isArray(outfitIdsOrNull) ? outfitIdsOrNull : []).filter(id => validIds.has(id)))];
        doc.bindings.chatOverrides[key] = clean;
        return [...clean];
    });
}

/**
 * 读取当前上下文激活的服装列表
 */
export function getActiveOutfits(contextOverride = null) {
    const context = contextOverride || getCurrentBindingContext();
    const res = getActiveOutfitsFromStore(getImageOutfitStore(), context);
    return {
        ...res,
        context,
    };
}

/**
 * 将旧角色卡 cardKey 的服装默认绑定与聊天覆盖迁移/合并到新角色卡 cardKey
 */
export function remapOutfitCardBinding(oldCardKey, newCardKey, options = {}) {
    return mutateImageOutfitStore((doc) => {
        const res = remapCardBindingInBindings(doc.bindings, oldCardKey, newCardKey, options);
        doc.bindings = res.bindings;
        return {
            movedCardDefault: res.movedCardDefault,
            movedChatOverrides: res.movedChatOverrides,
        };
    });
}

/**
 * 删除指定角色卡 cardKey 下的服装默认绑定及关联聊天覆盖
 */
export function deleteOutfitCardBinding(cardKey) {
    return mutateImageOutfitStore((doc) => {
        const res = deleteCardBindingInBindings(doc.bindings, cardKey);
        doc.bindings = res.bindings;
        return {
            removedCardDefault: res.removedCardDefault,
            removedChatOverrides: res.removedChatOverrides,
        };
    });
}

// 模块加载即预取（不阻塞调用方；失败由 getImageOutfitStoreError 暴露）
ready().catch(() => { /* 忽略 */ });

export default {
    ready,
    isImageOutfitStoreLoaded,
    getImageOutfitStoreError,
    isImageOutfitStoreDirty,
    getImageOutfitStoreSaveError,
    getImageOutfitStore,
    getOutfits,
    getOutfitById,
    getOutfitBindings,
    mutateImageOutfitStore,
    saveImageOutfitStoreNow,
    reloadImageOutfitStore,
    upsertOutfit,
    deleteOutfit,
    setOutfitCardDefaultBinding,
    setOutfitChatOverrideBinding,
    getActiveOutfits,
    remapOutfitCardBinding,
    deleteOutfitCardBinding,
};
