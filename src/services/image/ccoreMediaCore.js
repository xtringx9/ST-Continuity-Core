// src/services/image/ccoreMediaCore.js
// 本插件原生生图资产收集、阅读流构建与收藏切换纯核心逻辑（零 ST 依赖）。

import { normalizeImagePlan } from './imagePlanModel.js';
import { flattenLibraryImagePresets } from './imagePresetCore.js';

export const IMAGE_GEN_BUCKET_KEY = 'images';

/**
 * 规范化图片相对路径（统一正斜杠并去除前导斜杠）
 * @param {string} raw
 * @returns {string}
 */
export function normalizeMediaPath(raw) {
    return String(raw ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
}

/**
 * 构造本插件图片收藏唯一 key
 * @param {string} rawPath
 * @returns {string}
 */
export function makeCcoreFavKey(rawPath) {
    const clean = normalizeMediaPath(rawPath);
    return clean ? `ccore:${clean}` : '';
}

function listSortedNumericKeys(obj) {
    if (!obj || typeof obj !== 'object') return [];
    return Object.keys(obj)
        .map(key => ({ key, num: Number(key) }))
        .filter(it => Number.isFinite(it.num))
        .sort((a, b) => a.num - b.num);
}

function resolveActiveSwipeId(node, sortedEntries) {
    if (!node || typeof node !== 'object' || !Array.isArray(sortedEntries) || sortedEntries.length === 0) {
        return null;
    }
    const rawId = Number(node.swipe_id);
    if (Number.isFinite(rawId) && sortedEntries.some(e => e.num === rawId)) {
        return rawId;
    }
    return sortedEntries[sortedEntries.length - 1].num;
}

function pushPlanSlots(results, plan, {
    mesId,
    outerSwipeId,
    planSwipeId,
    speaker,
    chatId,
    chatName,
    extraGenName = '',
    extraVersionId = null,
    isActiveBranch = true,
}) {
    for (let slotIdx = 0; slotIdx < plan.slots.length; slotIdx++) {
        const slot = plan.slots[slotIdx];
        const imgs = Array.isArray(slot.images) ? slot.images : [];
        if (imgs.length === 0) continue;

        const charNames = (slot.prompt?.characters || [])
            .map(c => String(c?.ref?.name || c?.tags || '').trim())
            .filter(Boolean);
        const promptSummary = String(
            slot.prompt?.scene
            || slot.prompt?.nl
            || charNames.join(', ')
            || slot.slotId
        ).trim();

        for (let imgIdx = 0; imgIdx < imgs.length; imgIdx++) {
            const img = imgs[imgIdx];
            const cleanPath = normalizeMediaPath(img.path);
            if (!cleanPath) continue;

            const item = {
                key: makeCcoreFavKey(cleanPath),
                source: 'ccore',
                cat: 'ccore_chat',
                mesId,
                outerSwipeId,
                planSwipeId,
                slotId: slot.slotId,
                slotIndex: slotIdx,
                imageId: img.imageId,
                path: cleanPath,
                seed: img.seed ?? null,
                createdAt: Number(img.createdAt) || 0,
                isActive: Boolean(isActiveBranch) && img.imageId === slot.activeImageId,
                imgIndex: imgIdx,
                totalInSlot: imgs.length,
                promptSummary,
                presetId: String(img.presetId || slot.prompt?.presetId || '').trim(),
                characterNames: charNames,
                speaker,
                chatId,
                chatName,
            };
            if (extraGenName) {
                item.extraGenName = extraGenName;
                item.extraVersionId = extraVersionId;
            }
            results.push(item);
        }
    }
}

/**
 * 收集当前聊天全部本插件楼层配图资产（默认覆盖全部外层 swipe 与全部配图方案版本，含正文插图与番外内嵌配图）
 * @param {Array<Object>} chatMessages
 * @param {{ chatId?: string, chatName?: string, characterName?: string, defaultSize?: string, includeAllSwipes?: boolean, includeAllPlanVersions?: boolean }} [options]
 * @returns {Array<Object>}
 */
export function collectChatCcoreImages(chatMessages = [], {
    chatId = '',
    chatName = '',
    characterName = '',
    defaultSize = '832x1216',
    includeAllSwipes = true,
    includeAllPlanVersions = true,
} = {}) {
    const messages = Array.isArray(chatMessages) ? chatMessages : [];
    const results = [];

    for (let mesId = 0; mesId < messages.length; mesId++) {
        const mes = messages[mesId];
        if (!mes) continue;
        const speaker = mes.is_user
            ? (mes.name || '用户')
            : (mes.name || characterName || '角色');
        const currentOuterSwipeId = Number.isFinite(Number(mes.swipe_id)) ? Math.trunc(Number(mes.swipe_id)) : 0;

        const bagContainer = mes.ccore || mes.extra?.ccore || null;
        const gens = bagContainer?.generators;
        if (!gens || typeof gens !== 'object') continue;

        // 1. 正文插图（遍历全部外层 swipe 与全部配图方案版本）
        const imgGenBag = gens[IMAGE_GEN_BUCKET_KEY];
        if (imgGenBag && typeof imgGenBag === 'object') {
            const outerEntries = listSortedNumericKeys(imgGenBag)
                .filter(e => includeAllSwipes || e.num === currentOuterSwipeId);
            for (const { key: outerKey, num: outerSwipeId } of outerEntries) {
                const outerNode = imgGenBag[outerKey];
                const planEntries = listSortedNumericKeys(outerNode?.swipes);
                if (planEntries.length === 0) continue;
                const activePlanId = resolveActiveSwipeId(outerNode, planEntries);
                const iterPlans = includeAllPlanVersions
                    ? planEntries
                    : planEntries.filter(p => p.num === activePlanId);
                for (const { key: planKey, num: planSwipeId } of iterPlans) {
                    const rawPlan = outerNode.swipes[planKey];
                    if (!rawPlan) continue;
                    const plan = normalizeImagePlan(rawPlan, { defaultSize });
                    pushPlanSlots(results, plan, {
                        mesId,
                        outerSwipeId,
                        planSwipeId,
                        speaker,
                        chatId,
                        chatName,
                        isActiveBranch: (outerSwipeId === currentOuterSwipeId) && (planSwipeId === activePlanId),
                    });
                }
            }
        }

        // 2. 番外内嵌配图（遍历全部外层 swipe、全部番外版本与全部配图方案版本）
        for (const genName of Object.keys(gens)) {
            if (genName === 'modules' || genName === IMAGE_GEN_BUCKET_KEY) continue;
            const genBag = gens[genName];
            if (!genBag || typeof genBag !== 'object') continue;
            const outerEntries = listSortedNumericKeys(genBag)
                .filter(e => includeAllSwipes || e.num === currentOuterSwipeId);
            for (const { key: outerKey, num: outerSwipeId } of outerEntries) {
                const outerNode = genBag[outerKey];
                const verEntries = listSortedNumericKeys(outerNode?.swipes);
                if (verEntries.length === 0) continue;

                for (const { key: verKey, num: extraVersionId } of verEntries) {
                    const verEntry = outerNode.swipes[verKey];
                    if (!verEntry || typeof verEntry !== 'object' || !verEntry.images) continue;
                    const extraPlanEntries = listSortedNumericKeys(verEntry.images?.swipes);
                    if (extraPlanEntries.length === 0) continue;
                    const activeExtraPlanId = resolveActiveSwipeId(verEntry.images, extraPlanEntries);
                    const iterExtraPlans = includeAllPlanVersions
                        ? extraPlanEntries
                        : extraPlanEntries.filter(p => p.num === activeExtraPlanId);
                    for (const { key: planKey, num: planSwipeId } of iterExtraPlans) {
                        const rawPlan = verEntry.images.swipes[planKey];
                        if (!rawPlan) continue;
                        const plan = normalizeImagePlan(rawPlan, { defaultSize });
                        pushPlanSlots(results, plan, {
                            mesId,
                            outerSwipeId,
                            planSwipeId,
                            speaker: `${speaker} · 番外:${genName}`,
                            chatId,
                            chatName,
                            extraGenName: genName,
                            extraVersionId,
                            isActiveBranch: (outerSwipeId === currentOuterSwipeId)
                                && (planSwipeId === activeExtraPlanId),
                        });
                    }
                }
            }
        }
    }

    return results;
}

/**
 * 收集角色库中的全部头像资产
 * @param {Object} characterStore
 * @returns {Array<Object>}
 */
export function collectCharacterAvatarAssets(characterStore) {
    const chars = Array.isArray(characterStore?.characters) ? characterStore.characters : [];
    const results = [];

    for (const ch of chars) {
        if (!ch || typeof ch !== 'object') continue;
        const rawList = [];
        if (ch.avatarPath) rawList.push(ch.avatarPath);
        if (Array.isArray(ch.avatarPaths)) rawList.push(...ch.avatarPaths);

        const seen = new Set();
        const activeClean = normalizeMediaPath(ch.avatarPath);
        for (const raw of rawList) {
            const clean = normalizeMediaPath(raw);
            if (!clean || seen.has(clean)) continue;
            seen.add(clean);
            results.push({
                key: makeCcoreFavKey(clean),
                source: 'ccore',
                cat: 'ccore_char',
                charId: ch.id || '',
                charName: ch.name || '未命名角色',
                group: ch.group || '未分组',
                path: clean,
                isCurrentAvatar: clean === activeClean,
                presetId: String(ch.avatarPresetMap?.[clean] || '').trim(),
                createdAt: Number(ch.updatedAt) || 0,
            });
        }
    }

    return results;
}

/**
 * 收集服装库中的全部服装预览图资产
 * @param {Object} outfitStore
 * @returns {Array<Object>}
 */
export function collectOutfitPreviewAssets(outfitStore) {
    const outfits = Array.isArray(outfitStore?.outfits) ? outfitStore.outfits : [];
    const results = [];

    for (const o of outfits) {
        if (!o || typeof o !== 'object') continue;
        const rawList = [];
        if (o.previewPath) rawList.push(o.previewPath);
        if (Array.isArray(o.previewPaths)) rawList.push(...o.previewPaths);

        const seen = new Set();
        const activeClean = normalizeMediaPath(o.previewPath);
        for (const raw of rawList) {
            const clean = normalizeMediaPath(raw);
            if (!clean || seen.has(clean)) continue;
            seen.add(clean);
            results.push({
                key: makeCcoreFavKey(clean),
                source: 'ccore',
                cat: 'ccore_outfit',
                outfitId: o.id || '',
                outfitName: o.name || '未命名服装',
                group: o.group || '未分组',
                path: clean,
                isCurrentPreview: clean === activeClean,
                tryOnCharId: String(o.previewCharMap?.[clean] || '').trim(),
                presetId: String(o.previewPresetMap?.[clean] || '').trim(),
                createdAt: Number(o.updatedAt) || 0,
            });
        }
    }

    return results;
}

/**
 * 收集已关联试穿角色的服装预览图资产（供图片管理「服装试穿」分类按角色展示）
 * @param {Object} outfitStore
 * @param {Object} characterStore
 * @returns {Array<Object>}
 */
export function collectOutfitTryOnAssets(outfitStore, characterStore) {
    const outfitAssets = collectOutfitPreviewAssets(outfitStore);
    const chars = Array.isArray(characterStore?.characters) ? characterStore.characters : [];
    const charById = new Map(chars.filter(c => c && c.id).map(c => [c.id, c]));
    const results = [];

    for (const a of outfitAssets) {
        const cid = String(a?.tryOnCharId || '').trim();
        if (!cid) continue;
        const ch = charById.get(cid);
        results.push({
            key: a.key,
            source: 'ccore',
            cat: 'ccore_outfit_tryon',
            charId: cid,
            charName: ch?.name || cid,
            charGroup: ch?.group || '未分组',
            charAvatarPath: String(ch?.avatarPath || '').trim(),
            outfitId: a.outfitId,
            outfitName: a.outfitName,
            outfitGroup: a.group,
            path: a.path,
            isCurrentPreview: a.isCurrentPreview,
            presetId: a.presetId || '',
            createdAt: a.createdAt || 0,
        });
    }

    return results;
}

/**
 * 收集提示词库 `type: 'image'` 画风预设的独立预览图资产
 * @param {Object} promptLibrary
 * @returns {Array<Object>}
 */
export function collectPresetPreviewAssets(promptLibrary) {
    const presets = flattenLibraryImagePresets(promptLibrary);
    const results = [];
    for (const p of presets) {
        const clean = normalizeMediaPath(p?.previewImageRef?.path);
        if (!clean) continue;
        results.push({
            key: makeCcoreFavKey(clean),
            source: 'ccore',
            cat: 'ccore_preset',
            presetId: p.id,
            label: p.label || p.name || '未命名预设',
            groupId: p.groupId || '',
            groupName: p.groupName || '画风预设',
            provider: p.provider || 'nai',
            path: clean,
            createdAt: Number(p.updatedAt) || Number(p.createdAt) || 0,
        });
    }
    return results;
}

/**
 * 按楼层与槽位整理本插件阅读模式数据
 * @param {Array<Object>} chatImages
 * @param {{ onlyCurrent?: boolean, floorOrder?: 'asc'|'desc' }} [options]
 * @returns {Array<{ floor: number, speaker: string, slots: Array<{ slotId: string, promptSummary: string, images: Array<Object> }> }>}
 */
export function buildCcoreReadFloors(chatImages = [], { onlyCurrent = false, floorOrder = 'asc' } = {}) {
    const list = Array.isArray(chatImages) ? chatImages : [];
    const byFloor = new Map();

    for (const item of list) {
        if (!item) continue;
        if (onlyCurrent && !item.isActive) continue;

        const floor = Number(item.mesId);
        if (!Number.isInteger(floor)) continue;

        if (!byFloor.has(floor)) {
            byFloor.set(floor, {
                floor,
                speaker: item.speaker || '角色',
                slotMap: new Map(),
            });
        }
        const fNode = byFloor.get(floor);
        if (!item.extraGenName && item.speaker) {
            fNode.speaker = item.speaker;
        }
        const rawSlotId = item.slotId || `slot_${item.slotIndex}`;
        const sKey = item.extraGenName
            ? `${item.extraGenName}::v${item.extraVersionId ?? 0}::${rawSlotId}`
            : rawSlotId;
        if (!fNode.slotMap.has(sKey)) {
            fNode.slotMap.set(sKey, {
                slotId: rawSlotId,
                slotIndex: Number(item.slotIndex) || 0,
                isExtra: Boolean(item.extraGenName),
                extraOrder: item.extraGenName ? `${item.extraGenName}::${String(item.extraVersionId ?? 0).padStart(6, '0')}` : '',
                promptSummary: item.extraGenName
                    ? `[番外:${item.extraGenName}] ${item.promptSummary || rawSlotId}`
                    : (item.promptSummary || rawSlotId),
                images: [],
            });
        }
        fNode.slotMap.get(sKey).images.push(item);
    }

    const floors = [...byFloor.values()].map(fNode => {
        const slots = [...fNode.slotMap.values()]
            .sort((a, b) => {
                if (a.isExtra !== b.isExtra) return a.isExtra ? 1 : -1;
                if (a.extraOrder !== b.extraOrder) return a.extraOrder.localeCompare(b.extraOrder);
                return a.slotIndex - b.slotIndex;
            })
            .filter(s => s.images.length > 0)
            .map(({ slotId, slotIndex, promptSummary, images }) => ({
                slotId,
                slotIndex,
                promptSummary,
                images,
            }));
        return {
            floor: fNode.floor,
            speaker: fNode.speaker,
            slots,
        };
    }).filter(f => f.slots.length > 0);

    floors.sort((a, b) => (floorOrder === 'desc' ? b.floor - a.floor : a.floor - b.floor));
    return floors;
}

/**
 * 在 imageFavorites 数据结构上切换一张本插件图片的收藏态（按规范化 path 匹配）
 * @param {{ tags?: Array, items?: Array }} favData
 * @param {{ path: string, cat?: string, label?: string, tags?: string[] }} entry
 * @returns {{ favData: { tags: Array, items: Array }, favorited: boolean }}
 */
export function toggleFavoriteInStoreData(favData, entry) {
    const srcTags = Array.isArray(favData?.tags) ? [...favData.tags] : [];
    const srcItems = Array.isArray(favData?.items) ? [...favData.items] : [];
    const cleanPath = normalizeMediaPath(entry?.path);
    if (!cleanPath) {
        return { favData: { tags: srcTags, items: srcItems }, favorited: false };
    }

    const key = makeCcoreFavKey(cleanPath);
    const existingIdx = srcItems.findIndex(it => (
        it && (it.key === key || (it.source === 'ccore' && normalizeMediaPath(it.path) === cleanPath))
    ));

    if (existingIdx >= 0) {
        srcItems.splice(existingIdx, 1);
        return {
            favData: { tags: srcTags, items: srcItems },
            favorited: false,
        };
    }

    const now = Date.now();
    const cat = ['ccore_chat', 'ccore_char', 'ccore_outfit', 'ccore_preset'].includes(entry?.cat)
        ? entry.cat
        : 'ccore_chat';

    srcItems.unshift({
        key,
        source: 'ccore',
        cat,
        path: cleanPath,
        label: String(entry?.label || '').trim(),
        hash: '',
        tags: Array.isArray(entry?.tags) ? entry.tags : [],
        createdAt: now,
        updatedAt: now,
    });

    return {
        favData: { tags: srcTags, items: srcItems },
        favorited: true,
    };
}
