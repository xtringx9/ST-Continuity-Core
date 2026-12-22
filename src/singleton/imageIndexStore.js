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
import { collectChatCcoreImages, normalizeMediaPath } from '../services/image/ccoreMediaCore.js';
import {
    createEmptyImageIndex,
    normalizeImageIndex,
    upsertImageIndexRecord,
    removeImageIndexByPaths,
    getImageIndexRefs,
    countOtherImageRefs,
    removeImageIndexRefs,
    replaceChatImagesInIndex,
    batchSetImageIndexPreset,
    setImageAssetMeta,
    getImageAssetPresetId,
    pruneMissingChatsInIndex,
    findPathByContentHash,
    setContentHashMapping,
    upsertArchivedImageRecord,
    removeArchivedImageRecords,
    listArchivedImages,
} from '../services/image/imageIndexCore.js';
import { debugLog, warnLog, errorLog } from '../utils/logger.js';
import externalChatStore from './externalChatStore.js';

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

export function getIndexedImageRefs(path) {
    return getImageIndexRefs(_cache, path);
}

export function countOtherIndexedRefs(path, excludeScope) {
    return countOtherImageRefs(_cache, path, excludeScope);
}

export function removeIndexedImageRef(path, scope) {
    if (!_loaded) {
        ready().then(() => {
            const res = removeImageIndexRefs(_cache, path, scope);
            if (res.removed > 0) {
                scheduleSave();
                emitUpdated({ reason: 'remove-ref' });
            }
        }).catch(() => {});
        return { removed: 0, removedEntry: false, remainingRefs: 0 };
    }
    const res = removeImageIndexRefs(_cache, path, scope);
    if (res.removed > 0) {
        scheduleSave();
        emitUpdated({ reason: 'remove-ref' });
    }
    return res;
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
            messages: externalChatStore.getHydratedCurrentChatMessages(),
            silent,
        });
    } catch {
        return null;
    }
}

function stripJsonlExt(name) {
    return String(name ?? '').trim().replace(/\.jsonl$/i, '');
}

/**
 * 按指定范围（单个聊天 / 单角色全部聊天 / 全部角色全部聊天）扫描重建媒体索引。
 * 读取的是消息内已落库的配图方案（msg.ccore.generators.images 与番外 versionObj.images），
 * 即使正文里的旧 <image> 标记已被清理也可完整回填 v2 多引用 refs。
 * @param {Object} [opts]
 * @param {string} [opts.charName=''] 指定角色名；为空表示全部角色
 * @param {string} [opts.chatName=''] 指定聊天名；为空表示目标角色（或全部角色）的全部聊天
 * @param {boolean} [opts.pruneDeletedChats=false] 仅在全角色或整角色全聊天扫描且无失败时，清理已删除聊天的失效引用
 * @param {(info: { doneChats: number, totalChats: number, charName: string, chatName: string, imageCount: number }) => void} [opts.onProgress]
 * @returns {Promise<{ chars: number, chats: number, images: number, failedChats: number, prunedRefs: number, removedEntries: number }>}
 */
export async function scanChatsToImageIndex({
    charName = '',
    chatName = '',
    pruneDeletedChats = false,
    onProgress,
} = {}) {
    if (_scanRunning) {
        throw new Error('已有媒体索引扫描任务正在进行');
    }
    await ready();
    if (_loadError) {
        throw new Error(`媒体索引处于读取失败保护态：${_loadError}`);
    }

    _scanRunning = true;
    try {
        const cleanChar = String(charName || '').trim();
        const cleanChat = String(chatName || '').trim();
        const curInfo = getCurrentChatInfo();
        const ctx = globalThis.SillyTavern?.getContext?.() || null;
        const liveChat = Array.isArray(ctx?.chat) ? ctx.chat : null;
        const liveCharName = String(curInfo?.charName || '').trim();
        const liveChatBase = stripJsonlExt(curInfo?.chatFile);
        const hasLive = Boolean(liveChat && liveCharName && liveChatBase);

        const isSameLiveChat = (cName, sName) => (
            hasLive && cName === liveCharName && stripJsonlExt(sName) === liveChatBase
        );

        const targetChars = cleanChar
            ? [cleanChar]
            : [...new Set([
                ...listRealCharacters().map(c => c.name).filter(Boolean),
                ...(hasLive ? [liveCharName] : []),
            ])];

        const chatJobs = [];
        const validChatsByChar = new Map();
        const listFailedChars = new Set();

        if (cleanChar && cleanChat) {
            chatJobs.push({
                charName: cleanChar,
                chatName: cleanChat,
                isCurrent: isSameLiveChat(cleanChar, cleanChat),
            });
        } else {
            for (const cName of targetChars) {
                const seenBases = new Set();
                const validSet = new Set();
                const isLiveChar = hasLive && cName === liveCharName;
                if (isLiveChar) {
                    const liveName = stripJsonlExt(curInfo.chatFile) || curInfo.chatFile;
                    seenBases.add(liveChatBase);
                    validSet.add(liveChatBase);
                    chatJobs.push({ charName: cName, chatName: liveName, isCurrent: true });
                }
                try {
                    const list = await fetchChatListForCharacter(cName);
                    for (const item of list) {
                        const name = String(item?.name || '').trim();
                        if (!name) continue;
                        const base = stripJsonlExt(name);
                        validSet.add(base);
                        if (seenBases.has(base)) continue;
                        seenBases.add(base);
                        chatJobs.push({
                            charName: cName,
                            chatName: name,
                            isCurrent: isSameLiveChat(cName, name),
                        });
                    }
                    validChatsByChar.set(cName, validSet);
                } catch (err) {
                    listFailedChars.add(cName);
                    warnLog(`[ImageIndexStore] 枚举角色「${cName}」聊天失败:`, err);
                }
            }
        }

        let doneChats = 0;
        let failedChats = 0;
        let totalImages = 0;

        for (const job of chatJobs) {
            try {
                const messages = (job.isCurrent && liveChat)
                    ? externalChatStore.getHydratedCurrentChatMessages()
                    : (await loadChatMessagesForChat(job.charName, job.chatName)).messages;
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

        let prunedRefs = 0;
        let removedEntries = 0;
        if (pruneDeletedChats && !cleanChat && failedChats === 0 && listFailedChars.size === 0 && validChatsByChar.size > 0) {
            const pruneRes = pruneMissingChatsInIndex(_cache, validChatsByChar);
            prunedRefs = pruneRes.prunedRefs;
            removedEntries = pruneRes.removedEntries;
        }

        await saveImageIndexNow();
        emitUpdated({
            reason: cleanChat ? 'scan-chat' : (cleanChar ? 'scan-char' : 'scan-all'),
            charName: cleanChar,
            chatName: cleanChat,
            totalImages,
            chats: chatJobs.length,
            prunedRefs,
            removedEntries,
        });
        return {
            chars: targetChars.length,
            chats: chatJobs.length,
            images: totalImages,
            failedChats,
            prunedRefs,
            removedEntries,
        };
    } finally {
        _scanRunning = false;
    }
}

/**
 * 扫描全部角色卡的历史聊天文件并全量回填媒体索引
 * @param {{ onProgress?: (info: { doneChats: number, totalChats: number, charName: string, chatName: string, imageCount: number }) => void }} [opts]
 * @returns {Promise<{ chars: number, chats: number, images: number, failedChats: number, prunedRefs: number, removedEntries: number }>}
 */
export async function scanAllChatsToImageIndex({ onProgress } = {}) {
    return scanChatsToImageIndex({
        charName: '',
        chatName: '',
        pruneDeletedChats: true,
        onProgress,
    });
}

/**
 * 按路径从已加载的持久化媒体索引（assetMeta / items / archived）读取预设 ID
 * @param {string} rawPath
 * @returns {string}
 */
export function getIndexedImagePresetId(rawPath) {
    return getImageAssetPresetId(_cache, rawPath);
}

/**
 * 写入/合并指定图片路径的固有元数据（presetId / seed）到 assetMeta
 * @param {string} rawPath
 * @param {{ presetId?: string, seed?: number|null }} [patch]
 * @returns {boolean}
 */
export function setIndexedImageAssetMeta(rawPath, patch = {}) {
    if (!_loaded) {
        ready().then(() => {
            if (setImageAssetMeta(_cache, rawPath, patch)) {
                scheduleSave();
                emitUpdated({ reason: 'asset-meta' });
            }
        }).catch(() => {});
        return false;
    }
    const ok = setImageAssetMeta(_cache, rawPath, patch);
    if (ok) {
        scheduleSave();
        emitUpdated({ reason: 'asset-meta' });
    }
    return ok;
}

export function findIndexedPathByHash(hash) {
    return findPathByContentHash(_cache, hash);
}

export async function batchUpdateIndexedImagePresets(paths = [], presetId = '', { overwrite = true } = {}) {
    await ready().catch(() => {});
    if (_loadError) {
        throw new Error(`媒体索引处于读取失败保护态：${_loadError}`);
    }
    const res = batchSetImageIndexPreset(_cache, paths, presetId, { overwrite });
    if (res.updated > 0) {
        await saveImageIndexNow();
        emitUpdated({ reason: 'preset-backfill', updated: res.updated });
    }
    return res;
}

export function registerImageContentHash(hash, path) {
    const ok = setContentHashMapping(_cache, hash, path);
    if (ok) scheduleSave();
    return ok;
}

export function getArchivedImages() {
    return listArchivedImages(_cache);
}

export function recordArchivedImage(record) {
    if (_loadError) {
        warnLog('[ImageIndexStore] 处于读取失败保护态，跳过归档写入');
        return false;
    }
    const ok = upsertArchivedImageRecord(_cache, record);
    if (ok) {
        scheduleSave();
        emitUpdated({ reason: 'archive-upsert' });
    }
    return ok;
}

export function removeArchivedImages(paths = []) {
    if (!Array.isArray(paths) || paths.length === 0) return 0;
    const n = removeArchivedImageRecords(_cache, paths);
    if (n > 0) {
        scheduleSave();
        emitUpdated({ reason: 'archive-remove' });
    }
    return n;
}

export default {
    ready,
    isImageIndexLoaded,
    getImageIndex,
    getImageIndexError,
    saveImageIndexNow,
    recordIndexedImage,
    removeIndexedImages,
    getIndexedImageRefs,
    countOtherIndexedRefs,
    removeIndexedImageRef,
    getIndexedImagePresetId,
    setIndexedImageAssetMeta,
    findIndexedPathByHash,
    registerImageContentHash,
    getArchivedImages,
    recordArchivedImage,
    removeArchivedImages,
    syncChatToImageIndex,
    syncCurrentOpenChatToImageIndex,
    batchUpdateIndexedImagePresets,
    scanChatsToImageIndex,
    scanAllChatsToImageIndex,
};
