// src/services/image/imageIndexCore.js
// 持久化媒体索引纯核心逻辑（零 ST 依赖）：
//   按规范化图片路径索引全部聊天内生成图（正文 + 番外），支持离线浏览、来源追溯、按聊天增量替换与孤立磁盘图识别。

import {
    normalizeMediaPath,
    collectChatCcoreImages,
    collectCharacterAvatarAssets,
    collectOutfitPreviewAssets,
    collectPresetPreviewAssets,
} from './ccoreMediaCore.js';

export const IMAGE_INDEX_VERSION = 2;

export function createEmptyImageIndex() {
    return {
        version: IMAGE_INDEX_VERSION,
        updatedAt: 0,
        items: {},
        archived: {},
        assetMeta: {},
        contentHashes: {},
    };
}

/**
 * 规范化单条媒体资产固有元数据（presetId / seed / updatedAt），
 * 适用于头像、服装预览等非聊天资产或跨处覆盖真源；两者均为空返回 null
 * @param {Object} raw
 * @returns {{ presetId: string, seed: number|null, updatedAt: number }|null}
 */
export function normalizeAssetMetaRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const presetId = String(raw.presetId ?? '').trim();
    const rawSeed = raw.seed;
    const hasSeed = rawSeed !== null && rawSeed !== undefined && rawSeed !== '' && Number.isFinite(Number(rawSeed));
    const seed = hasSeed ? Number(rawSeed) : null;
    if (!presetId && seed === null) return null;
    return {
        presetId,
        seed,
        updatedAt: Number(raw.updatedAt) || 0,
    };
}

/**
 * 规范化单条归档图片记录（未关联聊天的独立图，如从智绘姬批量转入的剩余图）
 * @param {Object} raw
 * @returns {Object|null}
 */
export function normalizeArchivedImageRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const path = normalizeMediaPath(raw.path);
    if (!path) return null;
    return {
        path,
        label: String(raw.label || '').trim(),
        prompt: String(raw.prompt || '').trim(),
        source: String(raw.source || 'chatu8').trim(),
        category: String(raw.category || 'chat').trim(),
        yushe: String(raw.yushe || '').trim(),
        createdAt: Number(raw.createdAt) || 0,
        sizeBytes: Math.max(0, Math.round(Number(raw.sizeBytes) || 0)),
        originalPath: normalizeMediaPath(raw.originalPath || ''),
    };
}

function normalizeImageRef(raw, fallback = null) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const fb = fallback && typeof fallback === 'object' ? fallback : {};
    const ref = {
        charName: String(src.charName ?? src.characterName ?? fb.charName ?? fb.characterName ?? '').trim(),
        chatName: String(src.chatName ?? src.chatId ?? fb.chatName ?? fb.chatId ?? '').trim(),
        mesId: Number.isFinite(Number(src.mesId ?? fb.mesId)) ? Math.trunc(Number(src.mesId ?? fb.mesId)) : 0,
        outerSwipeId: Number.isFinite(Number(src.outerSwipeId ?? fb.outerSwipeId)) ? Math.trunc(Number(src.outerSwipeId ?? fb.outerSwipeId)) : 0,
        planSwipeId: Number.isFinite(Number(src.planSwipeId ?? fb.planSwipeId)) ? Math.trunc(Number(src.planSwipeId ?? fb.planSwipeId)) : 0,
        slotId: String(src.slotId ?? fb.slotId ?? '').trim(),
        slotIndex: Number.isFinite(Number(src.slotIndex ?? fb.slotIndex)) ? Math.trunc(Number(src.slotIndex ?? fb.slotIndex)) : 0,
        imageId: String(src.imageId ?? fb.imageId ?? '').trim(),
        promptSummary: String(src.promptSummary ?? fb.promptSummary ?? '').trim(),
        presetId: String(src.presetId ?? fb.presetId ?? '').trim(),
        seed: (src.seed !== null && src.seed !== undefined && src.seed !== '')
            ? Number(src.seed)
            : ((fb.seed !== null && fb.seed !== undefined && fb.seed !== '') ? Number(fb.seed) : null),
        createdAt: Number(src.createdAt ?? fb.createdAt) || 0,
        isActive: Boolean(src.isActive ?? fb.isActive),
        speaker: String(src.speaker ?? fb.speaker ?? '').trim(),
    };
    const extraGenName = String(src.extraGenName ?? fb.extraGenName ?? '').trim();
    if (extraGenName) {
        ref.extraGenName = extraGenName;
        ref.extraVersionId = src.extraVersionId ?? fb.extraVersionId ?? null;
    }
    return ref;
}

function buildImageRefKey(ref) {
    return [
        ref.charName,
        ref.chatName,
        ref.mesId,
        ref.outerSwipeId,
        ref.planSwipeId,
        ref.extraGenName || '',
        ref.extraVersionId ?? '',
        ref.slotId,
        ref.imageId || '',
    ].join('\0');
}

function compareImageRefs(a, b) {
    return a.charName.localeCompare(b.charName, 'zh-CN')
        || a.chatName.localeCompare(b.chatName, 'zh-CN')
        || (a.mesId - b.mesId)
        || (a.outerSwipeId - b.outerSwipeId)
        || (a.planSwipeId - b.planSwipeId)
        || String(a.extraGenName || '').localeCompare(String(b.extraGenName || ''), 'zh-CN')
        || (a.slotIndex - b.slotIndex)
        || a.slotId.localeCompare(b.slotId, 'zh-CN')
        || a.imageId.localeCompare(b.imageId, 'zh-CN');
}

function dedupeAndSortRefs(refs) {
    const byKey = new Map();
    for (const r of refs) {
        if (!r || typeof r !== 'object') continue;
        byKey.set(buildImageRefKey(r), r);
    }
    return [...byKey.values()].sort(compareImageRefs);
}

function countDistinctChatsInRefs(refs) {
    const chats = new Set();
    for (const r of refs) {
        if (!r) continue;
        chats.add(`${r.charName}\0${r.chatName}`);
    }
    return chats.size;
}

function buildIndexRecordFromRefs(path, refs) {
    const cleanRefs = dedupeAndSortRefs(refs);
    if (cleanRefs.length === 0) return null;
    const primary = cleanRefs[0];
    const rec = {
        path,
        ...primary,
        refs: cleanRefs,
    };
    return rec;
}

function extractEntryRefs(entry) {
    if (!entry || typeof entry !== 'object') return [];
    if (Array.isArray(entry.refs) && entry.refs.length > 0) {
        return dedupeAndSortRefs(entry.refs.map(r => normalizeImageRef(r, entry)));
    }
    return [normalizeImageRef(entry)];
}

function matchesRefScope(ref, scope) {
    if (!ref || !scope || typeof scope !== 'object') return false;
    const strKeys = ['charName', 'chatName', 'slotId', 'imageId', 'extraGenName'];
    for (const k of strKeys) {
        if (scope[k] !== undefined && scope[k] !== null) {
            if (String(ref[k] || '').trim() !== String(scope[k]).trim()) return false;
        }
    }
    const numKeys = ['mesId', 'outerSwipeId', 'planSwipeId'];
    for (const k of numKeys) {
        if (scope[k] !== undefined && scope[k] !== null && scope[k] !== '') {
            if (Math.trunc(Number(ref[k] || 0)) !== Math.trunc(Number(scope[k]))) return false;
        }
    }
    if (scope.extraVersionId !== undefined && scope.extraVersionId !== null && scope.extraVersionId !== '') {
        if (String(ref.extraVersionId ?? '') !== String(scope.extraVersionId)) return false;
    }
    return true;
}

/**
 * 规范化单条索引记录（v2：以 refs 保存全部引用，顶层字段镜像 refs[0] 保持向后兼容）；path 为空返回 null
 * @param {Object} raw
 * @returns {Object|null}
 */
export function normalizeImageIndexRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const path = normalizeMediaPath(raw.path);
    if (!path) return null;
    const refs = extractEntryRefs(raw);
    return buildIndexRecordFromRefs(path, refs);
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
    const srcArchived = (raw.archived && typeof raw.archived === 'object') ? raw.archived : {};
    for (const [k, v] of Object.entries(srcArchived)) {
        const rec = normalizeArchivedImageRecord(v && typeof v === 'object' ? { ...v, path: v.path || k } : null);
        if (rec) out.archived[rec.path] = rec;
    }
    const srcAssetMeta = (raw.assetMeta && typeof raw.assetMeta === 'object') ? raw.assetMeta : {};
    for (const [k, v] of Object.entries(srcAssetMeta)) {
        const cleanPath = normalizeMediaPath(k);
        if (!cleanPath) continue;
        const metaRec = normalizeAssetMetaRecord(v);
        if (metaRec) out.assetMeta[cleanPath] = metaRec;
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
 * 写入/合并单条索引记录（同一 path 来自不同聊天/槽位的引用会合并进 refs，不再相互覆盖）
 * @param {Object} index
 * @param {Object} rawRecord
 * @returns {boolean}
 */
export function upsertImageIndexRecord(index, rawRecord) {
    if (!index || typeof index !== 'object') return false;
    if (!index.items || typeof index.items !== 'object') index.items = {};
    const rec = normalizeImageIndexRecord(rawRecord);
    if (!rec) return false;
    const prev = index.items[rec.path];
    if (prev) {
        const merged = buildIndexRecordFromRefs(rec.path, [
            ...extractEntryRefs(prev),
            ...extractEntryRefs(rec),
        ]);
        index.items[rec.path] = merged;
    } else {
        index.items[rec.path] = rec;
    }
    index.updatedAt = Date.now();
    return true;
}

/**
 * 读取某图片路径的全部引用记录
 * @param {Object} index
 * @param {string} rawPath
 * @returns {Array<Object>}
 */
export function getImageIndexRefs(index, rawPath) {
    const clean = normalizeMediaPath(rawPath);
    if (!clean || !index?.items || !Object.prototype.hasOwnProperty.call(index.items, clean)) {
        return [];
    }
    return extractEntryRefs(index.items[clean]);
}

/**
 * 统计除 excludeScope 之外仍有几处引用指向该图片（用于删除磁盘文件前判重）
 * @param {Object} index
 * @param {string} rawPath
 * @param {Object} excludeScope
 * @returns {number}
 */
export function countOtherImageRefs(index, rawPath, excludeScope) {
    const refs = getImageIndexRefs(index, rawPath);
    if (refs.length === 0) return 0;
    return refs.filter(r => !matchesRefScope(r, excludeScope)).length;
}

/**
 * 直接扫描当前聊天全部楼层/swipe/方案版本（正文 + 番外），统计除 excludeScope 以外仍在引用同一图片路径的槽位引用数
 * @param {Array<Object>} chatMessages
 * @param {string} rawPath
 * @param {Object} [excludeScope={}]
 * @returns {number}
 */
export function countOtherChatSlotRefs(chatMessages, rawPath, excludeScope = {}) {
    const cleanPath = normalizeMediaPath(rawPath);
    if (!cleanPath || !Array.isArray(chatMessages)) return 0;

    const scopeKeys = ['mesId', 'outerSwipeId', 'planSwipeId', 'slotId', 'imageId', 'extraGenName', 'extraVersionId'];
    const localScope = {};
    for (const k of scopeKeys) {
        if (excludeScope && excludeScope[k] !== undefined && excludeScope[k] !== null) {
            localScope[k] = excludeScope[k];
        }
    }
    if (Object.keys(localScope).length === 0) return 0;

    const allItems = collectChatCcoreImages(chatMessages, {
        includeAllSwipes: true,
        includeAllPlanVersions: true,
    });
    let count = 0;
    for (const item of allItems) {
        if (normalizeMediaPath(item?.path) !== cleanPath) continue;
        if (!matchesRefScope(item, localScope)) count += 1;
    }
    return count;
}

/**
 * 移除指定图片路径下匹配 scope 的引用；若 refs 清空则连同条目与 contentHashes 一并删除
 * @param {Object} index
 * @param {string} rawPath
 * @param {Object} scope
 * @returns {{ removed: number, removedEntry: boolean, remainingRefs: number }}
 */
export function removeImageIndexRefs(index, rawPath, scope) {
    const clean = normalizeMediaPath(rawPath);
    if (!clean || !index?.items || !Object.prototype.hasOwnProperty.call(index.items, clean)) {
        return { removed: 0, removedEntry: false, remainingRefs: 0 };
    }
    const prevRefs = extractEntryRefs(index.items[clean]);
    const remaining = prevRefs.filter(r => !matchesRefScope(r, scope));
    const removed = prevRefs.length - remaining.length;
    if (removed === 0) {
        return { removed: 0, removedEntry: false, remainingRefs: prevRefs.length };
    }
    if (remaining.length === 0) {
        delete index.items[clean];
        if (index.contentHashes && typeof index.contentHashes === 'object') {
            for (const [h, mappedPath] of Object.entries(index.contentHashes)) {
                if (normalizeMediaPath(mappedPath) === clean) {
                    delete index.contentHashes[h];
                }
            }
        }
        index.updatedAt = Date.now();
        return { removed, removedEntry: true, remainingRefs: 0 };
    }
    index.items[clean] = buildIndexRecordFromRefs(clean, remaining);
    index.updatedAt = Date.now();
    return { removed, removedEntry: false, remainingRefs: remaining.length };
}

/**
 * 展开索引中全部 (path, ref) 扁平记录（供图片管理跨聊天展示）
 * @param {Object} index
 * @returns {Array<Object>}
 */
export function expandAllIndexedImageRefs(index) {
    const items = index?.items && typeof index.items === 'object' ? Object.values(index.items) : [];
    const out = [];
    for (const entry of items) {
        const path = normalizeMediaPath(entry?.path);
        if (!path) continue;
        const refs = extractEntryRefs(entry);
        const sharedRefCount = refs.length;
        const sharedChatCount = countDistinctChatsInRefs(refs);
        for (const r of refs) {
            out.push({ path, ...r, sharedRefCount, sharedChatCount });
        }
    }
    return out;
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
        if (index.assetMeta && typeof index.assetMeta === 'object' && Object.prototype.hasOwnProperty.call(index.assetMeta, clean)) {
            delete index.assetMeta[clean];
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
 * 增量替换某个 (charName, chatName) 在索引中的引用（完整保留其余聊天对同一图片的引用）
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

    const incomingByPath = new Map();
    for (const raw of (Array.isArray(items) ? items : [])) {
        const path = normalizeMediaPath(raw?.path);
        if (!path) continue;
        const ref = normalizeImageRef({ ...raw, charName: cName, chatName: sName });
        if (!incomingByPath.has(path)) incomingByPath.set(path, []);
        incomingByPath.get(path).push(ref);
    }

    let added = 0;
    let updated = 0;
    let removed = 0;

    for (const [path, nextChatRefs] of incomingByPath.entries()) {
        if (Object.prototype.hasOwnProperty.call(index.items, path)) {
            const prevRec = index.items[path];
            const prevRefsAll = extractEntryRefs(prevRec);
            const prevPresetFallback = String(prevRec.presetId || prevRefsAll.find(r => r?.presetId)?.presetId || '').trim();
            const prevPresetByRefKey = new Map();
            for (const r of prevRefsAll) {
                if (r?.presetId) prevPresetByRefKey.set(buildImageRefKey(r), r.presetId);
            }
            const mergedIncoming = nextChatRefs.map(r => {
                if (r.presetId) return r;
                const inherited = prevPresetByRefKey.get(buildImageRefKey(r)) || prevPresetFallback;
                return inherited ? { ...r, presetId: inherited } : r;
            });
            const otherRefs = prevRefsAll.filter(r => !(r.charName === cName && r.chatName === sName));
            const nextRec = buildIndexRecordFromRefs(path, [...otherRefs, ...mergedIncoming]);
            if (JSON.stringify(prevRec) !== JSON.stringify(nextRec)) {
                updated += 1;
                index.items[path] = nextRec;
            }
        } else {
            added += 1;
            index.items[path] = buildIndexRecordFromRefs(path, nextChatRefs);
        }
    }

    for (const [path, prevRec] of Object.entries(index.items)) {
        if (!prevRec || incomingByPath.has(path)) continue;
        const prevRefs = extractEntryRefs(prevRec);
        const remaining = prevRefs.filter(r => !(r.charName === cName && r.chatName === sName));
        if (remaining.length === prevRefs.length) continue;
        if (remaining.length === 0) {
            delete index.items[path];
            removed += 1;
        } else {
            index.items[path] = buildIndexRecordFromRefs(path, remaining);
            updated += 1;
        }
    }

    if (added > 0 || updated > 0 || removed > 0) {
        index.updatedAt = Date.now();
    }
    return { added, updated, removed };
}

/**
 * 写入/合并指定路径图片的固有元数据（presetId / seed）到 index.assetMeta
 * @param {Object} index
 * @param {string} rawPath
 * @param {{ presetId?: string, seed?: number|null }} [patch]
 * @returns {boolean}
 */
export function setImageAssetMeta(index, rawPath, patch = {}) {
    if (!index || typeof index !== 'object' || !patch || typeof patch !== 'object') return false;
    const clean = normalizeMediaPath(rawPath);
    if (!clean) return false;
    if (!index.assetMeta || typeof index.assetMeta !== 'object') index.assetMeta = {};

    const prev = index.assetMeta[clean] && typeof index.assetMeta[clean] === 'object'
        ? index.assetMeta[clean]
        : { presetId: '', seed: null, updatedAt: 0 };

    const nextPresetId = patch.presetId !== undefined ? String(patch.presetId ?? '').trim() : String(prev.presetId || '').trim();
    const rawSeed = patch.seed !== undefined ? patch.seed : prev.seed;
    const hasSeed = rawSeed !== null && rawSeed !== undefined && rawSeed !== '' && Number.isFinite(Number(rawSeed));
    const nextSeed = hasSeed ? Number(rawSeed) : null;

    if (!nextPresetId && nextSeed === null) {
        if (Object.prototype.hasOwnProperty.call(index.assetMeta, clean)) {
            delete index.assetMeta[clean];
            index.updatedAt = Date.now();
            return true;
        }
        return false;
    }

    if (prev.presetId === nextPresetId && prev.seed === nextSeed && Object.prototype.hasOwnProperty.call(index.assetMeta, clean)) {
        return false;
    }

    const now = Date.now();
    index.assetMeta[clean] = {
        presetId: nextPresetId,
        seed: nextSeed,
        updatedAt: now,
    };
    index.updatedAt = now;
    return true;
}

/**
 * 读取指定路径图片的预设 ID（真源优先级：assetMeta > items > archived）
 * @param {Object} index
 * @param {string} rawPath
 * @returns {string}
 */
export function getImageAssetPresetId(index, rawPath) {
    const clean = normalizeMediaPath(rawPath);
    if (!clean || !index || typeof index !== 'object') return '';
    const metaPreset = String(index.assetMeta?.[clean]?.presetId || '').trim();
    if (metaPreset) return metaPreset;
    const itemPreset = String(index.items?.[clean]?.presetId || '').trim();
    if (itemPreset) return itemPreset;
    return String(index.archived?.[clean]?.yushe || '').trim();
}

/**
 * 批量为索引内指定路径的图片补录/更新 presetId（兼容 items 引用、archived 归档条目与 assetMeta）
 * @param {Object} index
 * @param {string[]} paths
 * @param {string} presetId
 * @param {{ overwrite?: boolean, upsertAssetMeta?: boolean }} [opts]
 * @returns {{ updated: number, matched: number }}
 */
export function batchSetImageIndexPreset(index, paths = [], presetId = '', { overwrite = true, upsertAssetMeta = false } = {}) {
    if (!index || typeof index !== 'object') return { updated: 0, matched: 0 };
    const cleanPreset = String(presetId ?? '').trim();
    const seen = new Set();
    let matched = 0;
    let updated = 0;

    for (const rawPath of (Array.isArray(paths) ? paths : [])) {
        const path = normalizeMediaPath(rawPath);
        if (!path || seen.has(path)) continue;
        seen.add(path);

        let entryMatched = false;
        let entryUpdated = false;

        if (index.items && Object.prototype.hasOwnProperty.call(index.items, path)) {
            const prevRec = index.items[path];
            if (prevRec && typeof prevRec === 'object') {
                entryMatched = true;
                const prevRefs = extractEntryRefs(prevRec);
                let changed = false;
                const nextRefs = prevRefs.map((r) => {
                    if (!r) return r;
                    if (!overwrite && String(r.presetId || '').trim()) return r;
                    if (String(r.presetId || '').trim() === cleanPreset) return r;
                    changed = true;
                    return { ...r, presetId: cleanPreset };
                });
                if (changed) {
                    index.items[path] = buildIndexRecordFromRefs(path, nextRefs);
                    entryUpdated = true;
                }
            }
        } else if (index.archived && Object.prototype.hasOwnProperty.call(index.archived, path)) {
            const arch = index.archived[path];
            if (arch && typeof arch === 'object') {
                entryMatched = true;
                if ((overwrite || !String(arch.yushe || '').trim()) && String(arch.yushe || '').trim() !== cleanPreset) {
                    arch.yushe = cleanPreset;
                    entryUpdated = true;
                }
            }
        }

        const hasAssetMeta = Boolean(index.assetMeta && Object.prototype.hasOwnProperty.call(index.assetMeta, path));
        if (hasAssetMeta || (upsertAssetMeta && !entryMatched)) {
            entryMatched = true;
            const prevMetaPreset = String(index.assetMeta?.[path]?.presetId || '').trim();
            if (overwrite || !prevMetaPreset) {
                if (setImageAssetMeta(index, path, { presetId: cleanPreset })) {
                    entryUpdated = true;
                }
            }
        }

        if (entryMatched) matched += 1;
        if (entryUpdated) updated += 1;
    }

    if (updated > 0) index.updatedAt = Date.now();
    return { updated, matched };
}

function normalizeChatFileKey(name) {
    return String(name ?? '').trim().replace(/\.jsonl$/i, '');
}

/**
 * 清理指定已扫描角色下、磁盘上已不存在（已删除）的聊天引用；不触碰未纳入 validChatsByChar 的角色，
 * 且保留仍被其他存活聊天引用的共享图片。
 * @param {Object} index
 * @param {Map<string, Set<string>|string[]>|Record<string, Set<string>|string[]>} validChatsByChar
 * @returns {{ prunedRefs: number, removedEntries: number }}
 */
export function pruneMissingChatsInIndex(index, validChatsByChar) {
    if (!index?.items || typeof index.items !== 'object' || !validChatsByChar) {
        return { prunedRefs: 0, removedEntries: 0 };
    }
    const validMap = new Map();
    const entries = validChatsByChar instanceof Map
        ? validChatsByChar.entries()
        : Object.entries(validChatsByChar);
    for (const [charName, chats] of entries) {
        const cleanChar = String(charName ?? '').trim();
        if (!cleanChar) continue;
        const set = new Set();
        const iter = chats instanceof Set ? chats : (Array.isArray(chats) ? chats : []);
        for (const ch of iter) {
            const key = normalizeChatFileKey(ch);
            if (key) set.add(key);
        }
        validMap.set(cleanChar, set);
    }
    if (validMap.size === 0) return { prunedRefs: 0, removedEntries: 0 };

    let prunedRefs = 0;
    let removedEntries = 0;
    for (const [path, entry] of Object.entries(index.items)) {
        if (!entry) continue;
        const prevRefs = extractEntryRefs(entry);
        const remaining = prevRefs.filter((r) => {
            if (!validMap.has(r.charName)) return true;
            return validMap.get(r.charName).has(normalizeChatFileKey(r.chatName));
        });
        const diff = prevRefs.length - remaining.length;
        if (diff === 0) continue;
        prunedRefs += diff;
        if (remaining.length === 0) {
            delete index.items[path];
            removedEntries += 1;
        } else {
            index.items[path] = buildIndexRecordFromRefs(path, remaining);
        }
    }
    if (prunedRefs > 0 || removedEntries > 0) {
        index.updatedAt = Date.now();
    }
    return { prunedRefs, removedEntries };
}

/**
 * 按角色聚合列出索引中全部角色与聊天会话（按全部引用统计，多聊天共享图在各自聊天均计入）
 * @param {Object} index
 * @returns {Array<{ charName: string, chats: Array<{ chatName: string, count: number, latestAt: number }> }>}
 */
export function listIndexedCharactersAndChats(index) {
    const items = index?.items && typeof index.items === 'object' ? Object.values(index.items) : [];
    const byChar = new Map();

    for (const entry of items) {
        const path = normalizeMediaPath(entry?.path);
        if (!path) continue;
        const seenChatInItem = new Set();
        for (const rec of extractEntryRefs(entry)) {
            const cName = rec.charName || '未关联角色';
            const sName = rec.chatName || '未关联聊天';
            const chatPairKey = `${cName}\0${sName}`;
            if (!byChar.has(cName)) byChar.set(cName, new Map());
            const chatMap = byChar.get(cName);
            if (!chatMap.has(sName)) {
                chatMap.set(sName, { chatName: sName, count: 0, latestAt: 0 });
            }
            const chatEntry = chatMap.get(sName);
            if (!seenChatInItem.has(chatPairKey)) {
                seenChatInItem.add(chatPairKey);
                chatEntry.count += 1;
            }
            chatEntry.latestAt = Math.max(chatEntry.latestAt, Number(rec.createdAt) || 0);
        }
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
 * 获取指定 (charName, chatName) 在索引中的全部图片引用记录（按楼层 / 槽位 / 时间排序）
 * @param {Object} index
 * @param {string} charName
 * @param {string} chatName
 * @returns {Array<Object>}
 */
export function getIndexedImagesForChat(index, charName, chatName) {
    const cName = String(charName || '').trim();
    const sName = String(chatName || '').trim();
    const items = index?.items && typeof index.items === 'object' ? Object.values(index.items) : [];
    const out = [];
    for (const entry of items) {
        const path = normalizeMediaPath(entry?.path);
        if (!path) continue;
        const refs = extractEntryRefs(entry);
        const sharedRefCount = refs.length;
        const sharedChatCount = countDistinctChatsInRefs(refs);
        for (const r of refs) {
            if (r.charName === cName && r.chatName === sName) {
                out.push({ path, ...r, sharedRefCount, sharedChatCount });
            }
        }
    }
    return out.sort((a, b) => (a.mesId - b.mesId) || (a.slotIndex - b.slotIndex) || (a.createdAt - b.createdAt));
}

/**
 * 写入/更新单条归档图片记录
 * @param {Object} index
 * @param {Object} rawRecord
 * @returns {boolean}
 */
export function upsertArchivedImageRecord(index, rawRecord) {
    if (!index || typeof index !== 'object') return false;
    if (!index.archived || typeof index.archived !== 'object') index.archived = {};
    const rec = normalizeArchivedImageRecord(rawRecord);
    if (!rec) return false;
    index.archived[rec.path] = rec;
    index.updatedAt = Date.now();
    return true;
}

/**
 * 移除指定路径的归档图片记录（若该路径未同时被聊天索引 items 引用，则一并清理对应 contentHashes）
 * @param {Object} index
 * @param {string[]} paths
 * @returns {number}
 */
export function removeArchivedImageRecords(index, paths = []) {
    if (!index?.archived || typeof index.archived !== 'object' || !Array.isArray(paths) || paths.length === 0) {
        return 0;
    }
    const removedSet = new Set();
    for (const raw of paths) {
        const clean = normalizeMediaPath(raw);
        if (!clean) continue;
        if (Object.prototype.hasOwnProperty.call(index.archived, clean)) {
            delete index.archived[clean];
            removedSet.add(clean);
        }
    }
    if (removedSet.size > 0) {
        if (index.contentHashes && typeof index.contentHashes === 'object') {
            for (const [h, p] of Object.entries(index.contentHashes)) {
                const normP = normalizeMediaPath(p);
                if (removedSet.has(normP) && !Object.prototype.hasOwnProperty.call(index.items || {}, normP)) {
                    delete index.contentHashes[h];
                }
            }
        }
        index.updatedAt = Date.now();
    }
    return removedSet.size;
}

/**
 * 列出全部归档图片记录（按 createdAt 倒序，时间相同按 path 排序）
 * @param {Object} index
 * @returns {Array<Object>}
 */
export function listArchivedImages(index) {
    const src = index?.archived && typeof index.archived === 'object' ? Object.values(index.archived) : [];
    const list = [];
    for (const raw of src) {
        const rec = normalizeArchivedImageRecord(raw);
        if (rec) list.push(rec);
    }
    return list.sort((a, b) => (b.createdAt - a.createdAt) || a.path.localeCompare(b.path));
}

/**
 * 对比磁盘图片目录与全部已知引用（聊天媒体索引 + 归档图片 + 角色头像 + 服装预览图 + 预设预览图），返回孤立图片路径列表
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

    const idxArchived = index?.archived && typeof index.archived === 'object' ? Object.keys(index.archived) : [];
    for (const p of idxArchived) {
        const clean = normalizeMediaPath(p);
        if (clean) referenced.add(clean);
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
