// src/singleton/imageIndexStore.js
// 持久化媒体索引单例（独立存储于 user/files/ccore_image_index_store.json）：
//   内存缓存同步读 + 启动异步加载 + 读取失败禁写保护 + 防抖串行落盘 + 增量更新/全量聊天回填扫描。

import { readRawDocument, writeRawDocument } from '../shared/userFileBridge.js';
import {
    listRealCharacters,
    fetchChatListForCharacter,
    loadChatMessagesForChat,
    getCurrentChatInfo,
} from '../core/foreignChatData.js';
import { collectChatCcoreImages } from '../services/image/ccoreMediaCore.js';
import {
    createEmptyImageIndex,
    normalizeImageIndex,
    upsertImageIndexRecord,
    removeImageIndexByPaths,
    replaceChatImagesInIndex,
    findPathByContentHash,
    setContentHashMapping,
} from '../services/image/imageIndexCore.js';
import { debugLog, warnLog, errorLog } from '../utils/logger.js';

export const IMAGE_INDEX_SCOPE = 'image-index';
export const IMAGE_INDEX_UPDATED_EVENT = 'ccore-image-index-updated';

const SAVE_DEBOUNCE_MS = 400;

let _cache = createEmptyImageIndex();
let _loaded = false;
let _loadError = null;
let _loadPromise = null;
let _saveTimer = null;
let _saveChain = Promise.resolve();
let _scanRunning = false;

function emitUpdated(detail = {}) {
    try {
        window.dispatchEvent(new CustomEvent(IMAGE_INDEX_UPDATED_EVENT, { detail }));
    } catch { /* 忽略 */ }
}

async function performSaveNow() {
    if (_loadError) {
        warnLog('[ImageIndexStore] 处于读取失败保护态，跳过落盘以防覆盖原文件');
        return false;
    }
    const snapshot = JSON.parse(JSON.stringify(_cache));
    const task = async () => {
        await writeRawDocument(IMAGE_INDEX_SCOPE, snapshot);
        debugLog(`[ImageIndexStore] 已落盘 ${Object.keys(snapshot.items || {}).length} 条媒体索引`);
        return true;
    };
    _saveChain = _saveChain.then(task, task);
    return _saveChain;
}

function scheduleSave() {
    if (_loadError) return;
    if (_saveTimer) clearTimeout(_saveTimer);
    _saveTimer = setTimeout(() => {
        _saveTimer = null;
        performSaveNow().catch(err => errorLog('[ImageIndexStore] 防抖落盘失败:', err));
    }, SAVE_DEBOUNCE_MS);
}

/**
 * 异步加载（幂等）
 */
export function ready() {
    if (_loaded) return Promise.resolve(_cache);
    if (_loadPromise) return _loadPromise;

    _loadPromise = (async () => {
        try {
            const raw = await readRawDocument(IMAGE_INDEX_SCOPE);
            if (raw === null) {
                _cache = createEmptyImageIndex();
            } else {
                _cache = normalizeImageIndex(raw);
            }
            _loadError = null;
            _loaded = true;
            emitUpdated({ reason: 'load' });
        } catch (err) {
            _loadError = String(err?.message || err || '读取媒体索引失败');
            _loaded = true;
            errorLog('[ImageIndexStore] 读取失败，已启用禁写保护:', err);
        } finally {
            _loadPromise = null;
        }
        return _cache;
    })();

    return _loadPromise;
}

export function isImageIndexLoaded() {
    return _loaded;
}

export function getImageIndex() {
    return _cache;
}

export function getImageIndexError() {
    return _loadError;
}

export function saveImageIndexNow() {
    if (_saveTimer) {
        clearTimeout(_saveTimer);
        _saveTimer = null;
    }
    return performSaveNow();
}

export function recordIndexedImage(record) {
    if (!_loaded) {
        ready().then(() => {
            if (upsertImageIndexRecord(_cache, record)) {
                scheduleSave();
                emitUpdated({ reason: 'upsert' });
            }
        }).catch(() => {});
        return false;
    }
    const ok = upsertImageIndexRecord(_cache, record);
    if (ok) {
        scheduleSave();
        emitUpdated({ reason: 'upsert' });
    }
    return ok;
}

export function removeIndexedImages(paths = []) {
    if (!Array.isArray(paths) || paths.length === 0) return 0;
    if (!_loaded) {
        ready().then(() => {
            const n = removeImageIndexByPaths(_cache, paths);
            if (n > 0) {
                scheduleSave();
                emitUpdated({ reason: 'remove' });
            }
        }).catch(() => {});
        return 0;
    }
    const n = removeImageIndexByPaths(_cache, paths);
    if (n > 0) {
        scheduleSave();
        emitUpdated({ reason: 'remove' });
    }
    return n;
}

export function syncChatToImageIndex({ charName, chatName, messages, silent = false }) {
    if (!charName && !chatName) return { added: 0, updated: 0, removed: 0 };
    const items = collectChatCcoreImages(Array.isArray(messages) ? messages : [], {
        chatId: chatName,
        chatName,
        characterName: charName,
    });
    const res = replaceChatImagesInIndex(_cache, { charName, chatName, items });
    if (res.added > 0 || res.updated > 0 || res.removed > 0) {
        scheduleSave();
        if (!silent) {
            emitUpdated({ reason: 'sync-chat', charName, chatName });
        }
    }
    return res;
}

export function syncCurrentOpenChatToImageIndex({ silent = false } = {}) {
    try {
        const info = getCurrentChatInfo();
        const ctx = globalThis.SillyTavern?.getContext?.() || null;
        if (!info?.charName || !info?.chatFile || !Array.isArray(ctx?.chat)) return null;
        return syncChatToImageIndex({
            charName: info.charName,
            chatName: info.chatFile,
            messages: ctx.chat,
            silent,
        });
    } catch {
        return null;
    }
}

/**
 * 扫描全部角色卡的历史聊天文件并全量回填媒体索引
 * @param {{ onProgress?: (info: { doneChats: number, totalChats: number, charName: string, chatName: string, imageCount: number }) => void }} [opts]
 * @returns {Promise<{ chars: number, chats: number, images: number, failedChats: number }>}
 */
export async function scanAllChatsToImageIndex({ onProgress } = {}) {
    if (_scanRunning) {
        throw new Error('已有媒体索引扫描任务正在进行');
    }
    await ready();
    if (_loadError) {
        throw new Error(`媒体索引处于读取失败保护态：${_loadError}`);
    }

    _scanRunning = true;
    try {
        const chars = listRealCharacters();
        const chatJobs = [];
        for (const c of chars) {
            try {
                const list = await fetchChatListForCharacter(c.name);
                for (const item of list) {
                    if (item?.name) chatJobs.push({ charName: c.name, chatName: item.name });
                }
            } catch (err) {
                warnLog(`[ImageIndexStore] 枚举角色「${c.name}」聊天失败:`, err);
            }
        }

        let doneChats = 0;
        let failedChats = 0;
        let totalImages = 0;

        for (const job of chatJobs) {
            try {
                const { messages } = await loadChatMessagesForChat(job.charName, job.chatName);
                const items = collectChatCcoreImages(messages, {
                    chatId: job.chatName,
                    chatName: job.chatName,
                    characterName: job.charName,
                });
                replaceChatImagesInIndex(_cache, {
                    charName: job.charName,
                    chatName: job.chatName,
                    items,
                });
                totalImages += items.length;
            } catch (err) {
                failedChats += 1;
                warnLog(`[ImageIndexStore] 扫描聊天失败 ${job.charName}/${job.chatName}:`, err);
            } finally {
                doneChats += 1;
                onProgress?.({
                    doneChats,
                    totalChats: chatJobs.length,
                    charName: job.charName,
                    chatName: job.chatName,
                    imageCount: totalImages,
                });
            }
        }

        await saveImageIndexNow();
        emitUpdated({ reason: 'scan-all', totalImages, chats: chatJobs.length });
        return {
            chars: chars.length,
            chats: chatJobs.length,
            images: totalImages,
            failedChats,
        };
    } finally {
        _scanRunning = false;
    }
}

export function findIndexedPathByHash(hash) {
    return findPathByContentHash(_cache, hash);
}

export function registerImageContentHash(hash, path) {
    const ok = setContentHashMapping(_cache, hash, path);
    if (ok) scheduleSave();
    return ok;
}

export default {
    ready,
    isImageIndexLoaded,
    getImageIndex,
    getImageIndexError,
    saveImageIndexNow,
    recordIndexedImage,
    removeIndexedImages,
    findIndexedPathByHash,
    registerImageContentHash,
    syncChatToImageIndex,
    syncCurrentOpenChatToImageIndex,
    scanAllChatsToImageIndex,
};
