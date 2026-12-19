// src/services/image/imageIndexCore.js
// 持久化媒体索引纯核心逻辑（零 ST 依赖）：
//   按规范化图片路径索引全部聊天内生成图（正文 + 番外），支持离线浏览、来源追溯、按聊天增量替换与孤立磁盘图识别。

import {
    normalizeMediaPath,
    collectCharacterAvatarAssets,
    collectOutfitPreviewAssets,
    collectPresetPreviewAssets,
} from './ccoreMediaCore.js';

export const IMAGE_INDEX_VERSION = 1;

export function createEmptyImageIndex() {
    return {
        version: IMAGE_INDEX_VERSION,
        updatedAt: 0,
        items: {},
        contentHashes: {},
    };
}

/**
 * 规范化单条索引记录；path 为空返回 null
 * @param {Object} raw
 * @returns {Object|null}
 */
export function normalizeImageIndexRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const path = normalizeMediaPath(raw.path);
    if (!path) return null;

    const rec = {
        path,
        charName: String(raw.charName ?? raw.characterName ?? '').trim(),
        chatName: String(raw.chatName ?? raw.chatId ?? '').trim(),
        mesId: Number.isFinite(Number(raw.mesId)) ? Math.trunc(Number(raw.mesId)) : 0,
        outerSwipeId: Number.isFinite(Number(raw.outerSwipeId)) ? Math.trunc(Number(raw.outerSwipeId)) : 0,
        planSwipeId: Number.isFinite(Number(raw.planSwipeId)) ? Math.trunc(Number(raw.planSwipeId)) : 0,
        slotId: String(raw.slotId || '').trim(),
        slotIndex: Number.isFinite(Number(raw.slotIndex)) ? Math.trunc(Number(raw.slotIndex)) : 0,
        imageId: String(raw.imageId || '').trim(),
        promptSummary: String(raw.promptSummary || '').trim(),
        presetId: String(raw.presetId || '').trim(),
        seed: (raw.seed !== null && raw.seed !== undefined && raw.seed !== '') ? Number(raw.seed) : null,
        createdAt: Number(raw.createdAt) || 0,
        isActive: Boolean(raw.isActive),
        speaker: String(raw.speaker || '').trim(),
    };
    if (raw.extraGenName) {
        rec.extraGenName = String(raw.extraGenName).trim();
        rec.extraVersionId = raw.extraVersionId ?? null;
    }
    return rec;
}

/**
 * 规范化整个索引对象
 * @param {Object} raw
 * @returns {{ version: number, updatedAt: number, items: Record<string, Object> }}
 */
export function normalizeImageIndex(raw) {
    const out = createEmptyImageIndex();
    if (!raw || typeof raw !== 'object') return out;
    out.version = IMAGE_INDEX_VERSION;
    out.updatedAt = Number(raw.updatedAt) || 0;
    const srcItems = (raw.items && typeof raw.items === 'object') ? raw.items : {};
    for (const [k, v] of Object.entries(srcItems)) {
        const rec = normalizeImageIndexRecord(v && typeof v === 'object' ? { ...v, path: v.path || k } : null);
        if (rec) out.items[rec.path] = rec;
    }
    const srcHashes = (raw.contentHashes && typeof raw.contentHashes === 'object') ? raw.contentHashes : {};
    for (const [rawHash, rawPath] of Object.entries(srcHashes)) {
        const hash = String(rawHash || '').trim().toLowerCase();
        const path = normalizeMediaPath(rawPath);
        if (hash && path) out.contentHashes[hash] = path;
    }
    return out;
}

/**
 * 写入/更新单条索引记录
 * @param {Object} index
 * @param {Object} rawRecord
 * @returns {boolean}
 */
export function upsertImageIndexRecord(index, rawRecord) {
    if (!index || typeof index !== 'object') return false;
    if (!index.items || typeof index.items !== 'object') index.items = {};
    const rec = normalizeImageIndexRecord(rawRecord);
    if (!rec) return false;
    index.items[rec.path] = rec;
    index.updatedAt = Date.now();
    return true;
}

/**
 * 按路径列表批量移除索引记录
 * @param {Object} index
 * @param {string[]} paths
 * @returns {number} 实际移除条数
 */
export function removeImageIndexByPaths(index, paths = []) {
    if (!index?.items || !Array.isArray(paths) || paths.length === 0) return 0;
    let removed = 0;
    const removedSet = new Set();
    for (const p of paths) {
        const clean = normalizeMediaPath(p);
        if (!clean) continue;
        removedSet.add(clean);
        if (Object.prototype.hasOwnProperty.call(index.items, clean)) {
            delete index.items[clean];
            removed += 1;
        }
    }
    if (index.contentHashes && typeof index.contentHashes === 'object' && removedSet.size > 0) {
        for (const [h, mappedPath] of Object.entries(index.contentHashes)) {
            if (removedSet.has(normalizeMediaPath(mappedPath))) {
                delete index.contentHashes[h];
            }
        }
    }
    if (removed > 0) index.updatedAt = Date.now();
    return removed;
}

/**
 * 按内容哈希查找已登记的规范化图片路径
 * @param {Object} index
 * @param {string} hash
 * @returns {string}
 */
export function findPathByContentHash(index, hash) {
    const cleanHash = String(hash || '').trim().toLowerCase();
    if (!cleanHash || !index?.contentHashes || typeof index.contentHashes !== 'object') return '';
    return normalizeMediaPath(index.contentHashes[cleanHash] || '');
}

/**
 * 登记或更新内容哈希到规范化图片路径的映射
 * @param {Object} index
 * @param {string} hash
 * @param {string} rawPath
 * @returns {boolean}
 */
export function setContentHashMapping(index, hash, rawPath) {
    if (!index || typeof index !== 'object') return false;
    const cleanHash = String(hash || '').trim().toLowerCase();
    const cleanPath = normalizeMediaPath(rawPath);
    if (!cleanHash || !cleanPath) return false;
    if (!index.contentHashes || typeof index.contentHashes !== 'object') index.contentHashes = {};
    index.contentHashes[cleanHash] = cleanPath;
    index.updatedAt = Date.now();
    return true;
}

/**
 * 全量替换某个 (charName, chatName) 在索引中的记录（保留其余聊天记录不变）
 * @param {Object} index
 * @param {{ charName: string, chatName: string, items: Array<Object> }} params
 * @returns {{ added: number, updated: number, removed: number }}
 */
export function replaceChatImagesInIndex(index, { charName = '', chatName = '', items = [] } = {}) {
    if (!index || typeof index !== 'object') return { added: 0, updated: 0, removed: 0 };
    if (!index.items || typeof index.items !== 'object') index.items = {};

    const cName = String(charName || '').trim();
    const sName = String(chatName || '').trim();
    if (!cName && !sName) return { added: 0, updated: 0, removed: 0 };

    const nextPaths = new Set();
    let added = 0;
    let updated = 0;
    let removed = 0;

    for (const raw of (Array.isArray(items) ? items : [])) {
        const rec = normalizeImageIndexRecord({ ...raw, charName: cName, chatName: sName });
        if (!rec) continue;
        nextPaths.add(rec.path);
        if (Object.prototype.hasOwnProperty.call(index.items, rec.path)) {
            if (JSON.stringify(index.items[rec.path]) !== JSON.stringify(rec)) {
                updated += 1;
                index.items[rec.path] = rec;
            }
        } else {
            added += 1;
            index.items[rec.path] = rec;
        }
    }

    for (const [k, existing] of Object.entries(index.items)) {
        if (!existing) continue;
        if (existing.charName === cName && existing.chatName === sName && !nextPaths.has(k)) {
            delete index.items[k];
            removed += 1;
        }
    }

    if (added > 0 || updated > 0 || removed > 0) {
        index.updatedAt = Date.now();
    }
    return { added, updated, removed };
}

/**
 * 按角色聚合列出索引中全部角色与聊天会话
 * @param {Object} index
 * @returns {Array<{ charName: string, chats: Array<{ chatName: string, count: number, latestAt: number }> }>}
 */
export function listIndexedCharactersAndChats(index) {
    const items = index?.items && typeof index.items === 'object' ? Object.values(index.items) : [];
    const byChar = new Map();

    for (const rec of items) {
        if (!rec || !rec.path) continue;
        const cName = rec.charName || '未关联角色';
        const sName = rec.chatName || '未关联聊天';
        if (!byChar.has(cName)) byChar.set(cName, new Map());
        const chatMap = byChar.get(cName);
        if (!chatMap.has(sName)) {
            chatMap.set(sName, { chatName: sName, count: 0, latestAt: 0 });
        }
        const entry = chatMap.get(sName);
        entry.count += 1;
        entry.latestAt = Math.max(entry.latestAt, Number(rec.createdAt) || 0);
    }

    const result = [];
    for (const [charName, chatMap] of byChar.entries()) {
        const chats = [...chatMap.values()].sort((a, b) => (b.latestAt - a.latestAt) || a.chatName.localeCompare(b.chatName, 'zh-CN'));
        result.push({ charName, chats });
    }
    result.sort((a, b) => a.charName.localeCompare(b.charName, 'zh-CN'));
    return result;
}

/**
 * 获取指定 (charName, chatName) 在索引中的全部图片记录（按楼层 / 槽位 / 时间排序）
 * @param {Object} index
 * @param {string} charName
 * @param {string} chatName
 * @returns {Array<Object>}
 */
export function getIndexedImagesForChat(index, charName, chatName) {
    const cName = String(charName || '').trim();
    const sName = String(chatName || '').trim();
    const items = index?.items && typeof index.items === 'object' ? Object.values(index.items) : [];
    return items
        .filter(rec => rec && rec.charName === cName && rec.chatName === sName)
        .sort((a, b) => (a.mesId - b.mesId) || (a.slotIndex - b.slotIndex) || (a.createdAt - b.createdAt));
}

/**
 * 对比磁盘图片目录与全部已知引用（聊天媒体索引 + 角色头像 + 服装预览图 + 预设预览图），返回孤立图片路径列表
 * @param {string[]} diskPaths
 * @param {{ index?: Object|null, characterStore?: Object|null, outfitStore?: Object|null, promptLibrary?: Object|null }} [refs]
 * @returns {string[]}
 */
export function computeOrphanDiskImages(diskPaths = [], {
    index = null,
    characterStore = null,
    outfitStore = null,
    promptLibrary = null,
} = {}) {
    const referenced = new Set();

    const idxItems = index?.items && typeof index.items === 'object' ? Object.values(index.items) : [];
    for (const rec of idxItems) {
        if (rec?.path) referenced.add(normalizeMediaPath(rec.path));
    }

    if (characterStore) {
        for (const a of collectCharacterAvatarAssets(characterStore)) {
            if (a?.path) referenced.add(normalizeMediaPath(a.path));
        }
    }

    if (outfitStore) {
        for (const a of collectOutfitPreviewAssets(outfitStore)) {
            if (a?.path) referenced.add(normalizeMediaPath(a.path));
        }
    }

    if (promptLibrary) {
        for (const a of collectPresetPreviewAssets(promptLibrary)) {
            if (a?.path) referenced.add(normalizeMediaPath(a.path));
        }
    }

    const seen = new Set();
    const orphans = [];
    for (const raw of (Array.isArray(diskPaths) ? diskPaths : [])) {
        const clean = normalizeMediaPath(raw);
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        if (!referenced.has(clean)) {
            orphans.push(clean);
        }
    }
    return orphans;
}
