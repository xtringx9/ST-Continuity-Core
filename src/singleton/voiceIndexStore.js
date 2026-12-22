// src/singleton/voiceIndexStore.js
// 独立多引用音声索引存储（user/files/ccore_voice_index_store.json）。
// 模式参照 voiceProfileStore.js：内存缓存同步读 + 启动异步加载 + 读取失败禁写保护 + 防抖串行落盘。

import { chat, getCurrentChatDetails } from '../../../../../../script.js';
import { readRawDocument, writeRawDocument } from '../shared/userFileBridge.js';
import {
    listRealCharacters,
    fetchChatListForCharacter,
    loadChatMessagesForChat,
} from '../core/foreignChatData.js';
import { debugLog, errorLog, infoLog } from '../utils/logger.js';
import externalChatStore from './externalChatStore.js';
import imageCharacterStore from './imageCharacterStore.js';
import { findCharacterInStore } from '../services/image/characterResolverCore.js';
import {
    createEmptyVoiceIndex,
    normalizeVoiceIndex,
    collectChatCcoreVoices,
    upsertAudioInVoiceIndex,
    upsertOrphanVoiceInIndex,
    replaceChatRefsInVoiceIndex,
    removeRefFromVoiceIndex,
    countOtherVoiceRefsInIndex,
    deleteEntryFromVoiceIndex,
    batchUpdateVoiceIndexMetadata,
} from '../services/voice/voiceIndexCore.js';

export const VOICE_INDEX_SCOPE = 'voice-index';
export const VOICE_INDEX_EVENT = 'ccore:voice-index-changed';

const LOG_TAG = '[VoiceIndexStore]';
const SAVE_DEBOUNCE_MS = 300;

let storeDoc = null;
let loaded = false;
let loadingPromise = null;
let loadError = null;
let dirty = false;
let saveTimer = null;
let savePromise = Promise.resolve();

function emitChanged() {
    try { window.dispatchEvent(new CustomEvent(VOICE_INDEX_EVENT)); } catch { /* 忽略 */ }
    try { document.dispatchEvent(new CustomEvent(VOICE_INDEX_EVENT)); } catch { /* 忽略 */ }
}

/** 按角色名解析角色库稳定 charId（非 ST avatar；找不到返回空串） */
function resolveCharIdByName(charName) {
    const name = String(charName || '').trim();
    if (!name) return '';
    try {
        const hit = findCharacterInStore(imageCharacterStore.getImageCharacterStore(), name);
        return String(hit?.id || '').trim();
    } catch {
        return '';
    }
}

function getChatMeta() {
    try {
        const d = getCurrentChatDetails();
        const charName = String(d?.characterName || '').trim();
        return {
            charName,
            chatName: String(d?.sessionName || '').trim(),
            charId: resolveCharIdByName(charName),
        };
    } catch {
        return { charName: '', chatName: '', charId: '' };
    }
}

async function loadInternal() {
    try {
        const raw = await readRawDocument(VOICE_INDEX_SCOPE);
        if (raw !== null) {
            storeDoc = normalizeVoiceIndex(raw);
        } else {
            storeDoc = createEmptyVoiceIndex();
        }
        loadError = null;
        debugLog(LOG_TAG, '已加载音声索引', { items: Object.keys(storeDoc.items).length });
    } catch (err) {
        loadError = err;
        errorLog(`${LOG_TAG} 读取音声索引失败（禁止保存以免覆盖已有数据）:`, err);
    } finally {
        loaded = true;
    }
    return storeDoc;
}

export function ready() {
    if (!loadingPromise) loadingPromise = loadInternal();
    return loadingPromise;
}

export function getVoiceIndexStore() {
    return storeDoc || createEmptyVoiceIndex();
}

export function getVoiceIndexLoadError() {
    return loadError;
}

export function getAllVoiceIndexItems() {
    const items = getVoiceIndexStore().items || {};
    return Object.values(items).sort((a, b) => (Number(b?.createdAt) || 0) - (Number(a?.createdAt) || 0));
}

function schedulePersist() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        saveTimer = null;
        saveVoiceIndexStoreNow().catch(() => { /* 错误已记录 */ });
    }, SAVE_DEBOUNCE_MS);
}

export function saveVoiceIndexStoreNow() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    if (loadError) return Promise.reject(loadError);
    if (!loaded || !storeDoc) return Promise.reject(new Error(`${LOG_TAG} 音声索引尚未加载完成`));
    const snapshot = JSON.parse(JSON.stringify(storeDoc));
    dirty = false;
    const task = savePromise.then(async () => {
        try {
            await writeRawDocument(VOICE_INDEX_SCOPE, snapshot);
            infoLog(LOG_TAG, '音声索引已保存', { items: Object.keys(snapshot.items).length });
        } catch (err) {
            dirty = true;
            throw err;
        }
    });
    savePromise = task.catch(() => {});
    return task;
}

function ensureWritableDoc() {
    if (loadError || !loaded || !storeDoc) return null;
    return storeDoc;
}

/** 记录一条新合成的音频及来源引用 */
export async function recordSynthesizedAudio(audioMeta, refOverride = {}) {
    await ready().catch(() => {});
    await imageCharacterStore.ready().catch(() => {});
    const doc = ensureWritableDoc();
    if (!doc) return null;
    const chatMeta = getChatMeta();
    const res = upsertAudioInVoiceIndex(doc, audioMeta, {
        ...chatMeta,
        ...refOverride,
    });
    if (res) {
        dirty = true;
        schedulePersist();
        emitChanged();
    }
    return res;
}

/** 记录一条无聊天引用的孤立音声（如角色库试听音频），可带角色 id 便于分类 */
export async function recordOrphanVoice(audioMeta = {}) {
    await ready().catch(() => {});
    await imageCharacterStore.ready().catch(() => {});
    const doc = ensureWritableDoc();
    if (!doc) return null;
    const res = upsertOrphanVoiceInIndex(doc, audioMeta);
    if (res) {
        dirty = true;
        schedulePersist();
        emitChanged();
    }
    return res;
}

/** 扫描当前聊天并同步其全部语音引用（保留其他聊天引用与未关联条目） */
export async function syncCurrentChatVoices({ silent = false } = {}) {
    await ready().catch(() => {});
    await imageCharacterStore.ready().catch(() => {});
    const doc = ensureWritableDoc();
    if (!doc) return { addedRefs: 0, removedRefs: 0, totalItems: 0 };
    const chatMeta = getChatMeta();
    const collected = collectChatCcoreVoices(externalChatStore.getHydratedCurrentChatMessages(), chatMeta);
    const res = replaceChatRefsInVoiceIndex(doc, chatMeta, collected);
    const changed = res.addedRefs > 0 || res.removedRefs > 0;
    if (changed || !silent) {
        if (changed) {
            dirty = true;
            schedulePersist();
        }
        emitChanged();
    }
    return res;
}

/** 扫描全部真实角色与聊天并重建全局音声索引（只读聊天文件，仅写入索引；支持 AbortSignal 中断） */
export async function syncAllChatsVoices(optionsOrOnProgress = null) {
    const onProgress = typeof optionsOrOnProgress === 'function'
        ? optionsOrOnProgress
        : optionsOrOnProgress?.onProgress;
    const signal = (optionsOrOnProgress && typeof optionsOrOnProgress === 'object')
        ? optionsOrOnProgress.signal
        : null;

    await ready().catch(() => {});
    await imageCharacterStore.ready().catch(() => {});
    const doc = ensureWritableDoc();
    if (!doc) {
        return { scannedChars: 0, scannedChats: 0, addedRefs: 0, removedRefs: 0, failedChats: 0, totalItems: 0, aborted: false };
    }
    const chars = listRealCharacters();
    let scannedChars = 0;
    let scannedChats = 0;
    let addedRefs = 0;
    let removedRefs = 0;
    let failedChats = 0;
    let aborted = false;

    for (let i = 0; i < chars.length; i++) {
        if (signal?.aborted) {
            aborted = true;
            break;
        }
        const ch = chars[i];
        const charName = String(ch?.name || '').trim();
        if (!charName) continue;
        const charId = resolveCharIdByName(charName);
        scannedChars += 1;
        let chatList = [];
        try {
            chatList = await fetchChatListForCharacter(charName);
        } catch (err) {
            failedChats += 1;
            debugLog(LOG_TAG, `获取角色聊天列表失败: ${charName}`, err);
            continue;
        }
        for (const c of chatList) {
            if (signal?.aborted) {
                aborted = true;
                break;
            }
            const chatName = String(c?.name || '').trim();
            if (!chatName) continue;
            if (typeof onProgress === 'function') {
                onProgress({
                    charIndex: i + 1,
                    charTotal: chars.length,
                    charName,
                    chatName,
                    scannedChats,
                });
            }
            try {
                const { messages } = await loadChatMessagesForChat(charName, chatName);
                if (signal?.aborted) {
                    aborted = true;
                    break;
                }
                const chatMeta = { charName, chatName, charId };
                const collected = collectChatCcoreVoices(messages, chatMeta);
                const res = replaceChatRefsInVoiceIndex(doc, chatMeta, collected);
                addedRefs += res.addedRefs;
                removedRefs += res.removedRefs;
                scannedChats += 1;
            } catch (err) {
                failedChats += 1;
                debugLog(LOG_TAG, `扫描聊天失败: ${charName} / ${chatName}`, err);
            }
        }
        if (aborted) break;
    }

    dirty = true;
    await saveVoiceIndexStoreNow().catch(() => {});
    emitChanged();
    const totalItems = Object.keys(doc.items || {}).length;
    return { scannedChars, scannedChats, addedRefs, removedRefs, failedChats, totalItems, aborted };
}

/** 从索引移除指定音频引用（绝不自动删除磁盘文件） */
export async function removeAudioRef(path, refScope = {}) {
    await ready().catch(() => {});
    const doc = ensureWritableDoc();
    if (!doc) return false;
    const chatMeta = getChatMeta();
    const scope = {
        ...chatMeta,
        ...refScope,
    };
    const removed = removeRefFromVoiceIndex(doc, path, scope);
    if (removed) {
        dirty = true;
        schedulePersist();
        emitChanged();
    }
    return removed;
}

/**
 * 按 charName 为索引内引用补录/校正角色库稳定 charId（非 ST avatar），
 * 供旧数据迁移与后续「按角色 id 分类」使用；返回 { filled, total }。
 */
export async function backfillVoiceIndexCharIds() {
    await ready().catch(() => {});
    await imageCharacterStore.ready().catch(() => {});
    const doc = ensureWritableDoc();
    if (!doc) return { filled: 0, total: 0 };
    let filled = 0;
    let total = 0;
    for (const entry of Object.values(doc.items || {})) {
        if (!entry || !Array.isArray(entry.refs)) continue;
        for (const r of entry.refs) {
            if (!r) continue;
            total += 1;
            const id = resolveCharIdByName(r.charName);
            if (id && String(r.charId || '').trim() !== id) {
                r.charId = id;
                filled += 1;
            }
        }
    }
    if (filled > 0) {
        dirty = true;
        await saveVoiceIndexStoreNow().catch(() => {});
        emitChanged();
    }
    return { filled, total };
}

/** 同步统计除 refScope 外在索引中仍引用该音频的数量 */
export function countOtherVoiceRefs(path, refScope = {}) {
    if (!storeDoc) return 0;
    const chatMeta = getChatMeta();
    return countOtherVoiceRefsInIndex(storeDoc, path, {
        ...chatMeta,
        ...refScope,
    });
}

/** 手动批量补录/更新音声索引的 referenceId / model / voiceId */
export async function batchSetVoiceMetadata(paths = [], patch = {}) {
    await ready().catch(() => {});
    const doc = ensureWritableDoc();
    if (!doc) return { updated: 0, matched: 0 };
    const res = batchUpdateVoiceIndexMetadata(doc, paths, patch);
    if (res.updated > 0) {
        dirty = true;
        await saveVoiceIndexStoreNow().catch(() => {});
        emitChanged();
    }
    return res;
}

/** 删除索引条目（仅在磁盘文件被显式确认删除后调用） */
export async function deleteIndexEntry(path) {
    await ready().catch(() => {});
    const doc = ensureWritableDoc();
    if (!doc) return false;
    const deleted = deleteEntryFromVoiceIndex(doc, path);
    if (deleted) {
        dirty = true;
        schedulePersist();
        emitChanged();
    }
    return deleted;
}

// 预加载
ready().catch(() => { /* 忽略 */ });

export default {
    ready,
    getVoiceIndexStore,
    getVoiceIndexLoadError,
    getAllVoiceIndexItems,
    saveVoiceIndexStoreNow,
    recordSynthesizedAudio,
    recordOrphanVoice,
    syncCurrentChatVoices,
    syncAllChatsVoices,
    backfillVoiceIndexCharIds,
    batchSetVoiceMetadata,
    removeAudioRef,
    countOtherVoiceRefs,
    deleteIndexEntry,
};
