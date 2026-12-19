// src/singleton/postActionStore.js
// 可复用提示词后置动作脚本 Store（独立文件 user/files/ccore-post-actions-store.json）。
// 内存缓存同步读取 + 启动异步加载 + 读取失败防误覆盖保护 + 防抖串行落盘。

import { readRawDocument, writeRawDocument } from '../shared/userFileBridge.js';
import {
    createEmptyPostActionStore,
    normalizePostActionStore,
    normalizePostActionScript,
    computeActionCodeHash,
    sanitizeImportedPostActions,
} from '../services/postActionCore.js';
import { debugLog, errorLog, infoLog } from '../utils/logger.js';

export const POST_ACTIONS_SCOPE = 'post-actions';
export const POST_ACTIONS_EVENT = 'ccore:post-actions-changed';
export const POST_ACTIONS_SAVED_EVENT = 'ccore:post-actions-saved';

const SAVE_DEBOUNCE_MS = 300;

let storeData = null;
let loaded = false;
let loadingPromise = null;
let loadError = null;
let dirty = false;
let saveTimer = null;
let savePromise = Promise.resolve();
let lastSaveError = null;

function dispatch(name, detail = {}) {
    try {
        window.dispatchEvent(new CustomEvent(name, { detail }));
    } catch { /* 非浏览器环境忽略 */ }
}

function ensureLoadedSync() {
    if (!storeData) storeData = createEmptyPostActionStore();
    return storeData;
}

function assertWritable() {
    if (loadError) throw loadError;
    if (!loaded) throw new Error('后置动作脚本库尚未加载完成');
}

function scheduleSave() {
    if (loadError) return;
    dirty = true;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        saveTimer = null;
        flushSave().catch(() => {});
    }, SAVE_DEBOUNCE_MS);
}

function flushSave() {
    if (loadError) return Promise.reject(loadError);
    if (!dirty) return savePromise;
    const snapshot = JSON.parse(JSON.stringify(ensureLoadedSync()));
    savePromise = savePromise.then(async () => {
        try {
            await writeRawDocument(POST_ACTIONS_SCOPE, snapshot);
            dirty = false;
            lastSaveError = null;
            dispatch(POST_ACTIONS_SAVED_EVENT, { updatedAt: snapshot.updatedAt });
            debugLog('[PostActionStore] 已落盘', { count: snapshot.actions.length });
        } catch (err) {
            lastSaveError = err;
            errorLog('[PostActionStore] 保存失败:', err);
            throw err;
        }
    });
    return savePromise;
}

export function ready() {
    if (loaded && !loadError) return Promise.resolve(storeData);
    if (loadingPromise) return loadingPromise;
    loadingPromise = (async () => {
        try {
            const raw = await readRawDocument(POST_ACTIONS_SCOPE);
            storeData = raw ? normalizePostActionStore(raw) : createEmptyPostActionStore();
            loaded = true;
            loadError = null;
            infoLog('[PostActionStore] 加载完成', { count: storeData.actions.length });
            dispatch(POST_ACTIONS_EVENT, { count: storeData.actions.length });
            return storeData;
        } catch (err) {
            loadError = err;
            loaded = true;
            errorLog('[PostActionStore] 读取失败（已启用防误覆盖保护）:', err);
            throw err;
        } finally {
            loadingPromise = null;
        }
    })();
    return loadingPromise;
}

export function isPostActionStoreLoaded() { return loaded; }
export function getPostActionStoreError() { return loadError; }
export function getPostActionStoreSaveError() { return lastSaveError; }

export function getPostActionStore() {
    return ensureLoadedSync();
}

export function getPostActions() {
    return ensureLoadedSync().actions || [];
}

export function getPostActionById(id) {
    if (!id) return null;
    return getPostActions().find(a => a && a.id === id) || null;
}

export function upsertPostAction(actionDraft) {
    assertWritable();
    const doc = ensureLoadedSync();
    const next = normalizePostActionScript({
        ...actionDraft,
        updatedAt: Date.now(),
    });
    const idx = doc.actions.findIndex(a => a && a.id === next.id);
    if (idx >= 0) {
        const prev = doc.actions[idx];
        // 若代码变化且未显式传入新 trustedHash，则自动撤销旧信任态
        if (computeActionCodeHash(prev.code) !== computeActionCodeHash(next.code) && actionDraft?.trusted === undefined) {
            next.trusted = false;
            next.trustedHash = '';
        }
        doc.actions[idx] = next;
    } else {
        doc.actions.push(next);
    }
    doc.updatedAt = Date.now();
    scheduleSave();
    dispatch(POST_ACTIONS_EVENT, { actionId: next.id });
    return next;
}

export function deletePostAction(actionId) {
    assertWritable();
    const doc = ensureLoadedSync();
    const before = doc.actions.length;
    doc.actions = doc.actions.filter(a => a && a.id !== actionId);
    if (doc.actions.length === before) return false;
    doc.updatedAt = Date.now();
    scheduleSave();
    dispatch(POST_ACTIONS_EVENT, { deletedId: actionId });
    return true;
}

export function setPostActionTrusted(actionId, trusted) {
    assertWritable();
    const doc = ensureLoadedSync();
    const hit = doc.actions.find(a => a && a.id === actionId);
    if (!hit) return null;
    const hash = computeActionCodeHash(hit.code);
    hit.trusted = Boolean(trusted) && String(hit.code || '').trim().length > 0;
    hit.trustedHash = hit.trusted ? hash : '';
    hit.updatedAt = Date.now();
    doc.updatedAt = Date.now();
    scheduleSave();
    dispatch(POST_ACTIONS_EVENT, { actionId });
    return hit;
}

export function importPostActionsSafe(rawList) {
    assertWritable();
    const sanitized = sanitizeImportedPostActions(rawList);
    const doc = ensureLoadedSync();
    for (const item of sanitized) {
        const idx = doc.actions.findIndex(a => a && a.id === item.id);
        if (idx >= 0) {
            doc.actions[idx] = item;
        } else {
            doc.actions.push(item);
        }
    }
    doc.updatedAt = Date.now();
    scheduleSave();
    dispatch(POST_ACTIONS_EVENT, { importedCount: sanitized.length });
    return sanitized;
}

export async function savePostActionStoreNow() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    dirty = true;
    return flushSave();
}

export default {
    POST_ACTIONS_SCOPE,
    POST_ACTIONS_EVENT,
    ready,
    isPostActionStoreLoaded,
    getPostActionStoreError,
    getPostActionStore,
    getPostActions,
    getPostActionById,
    upsertPostAction,
    deletePostAction,
    setPostActionTrusted,
    importPostActionsSafe,
    savePostActionStoreNow,
};
