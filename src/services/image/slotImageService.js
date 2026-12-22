// src/services/image/slotImageService.js
// 单槽生图、重绘、运行时状态管理与磁盘图片清理服务。

import { chat, getCurrentChatDetails } from '../../../../../../../script.js';
import configManager from '../../singleton/configManager.js';
import { generateAndSaveImage } from './imageProvider.js';
import { IMAGE_FOLDERS, deleteImage } from '../../shared/imageBridge.js';
import { resolvePreset } from './presetResolver.js';
import { assembleSlotPromptCore } from './promptAssemblerCore.js';
import {
    readImagePlanVersion,
    appendImageToSlot,
    removeImageFromSlot,
} from './imagePlanStore.js';
import {
    recordIndexedImage,
    removeIndexedImages,
    countOtherIndexedRefs,
    removeIndexedImageRef,
} from '../../singleton/imageIndexStore.js';
import { countOtherChatSlotRefs } from './imageIndexCore.js';
import { showToast } from '../../shared/Toast.js';
import { debugLog, errorLog, warnLog } from '../../utils/logger.js';
import externalChatStore from '../../singleton/externalChatStore.js';

export const IMAGE_SLOT_STATE_EVENT = 'ccore-image-slot-state-changed';

const LOG_TAG = '[SlotImageService]';
const slotRuntimeStates = new Map();

// M3 预留：后续由 characterResolver 注册自定义角色展开钩子
let customCharacterResolverFn = null;

/**
 * 注册 M3 角色字段展开函数（预留扩展口）
 * @param {Function|null} fn
 */
export function setSlotCharacterResolver(fn) {
    customCharacterResolverFn = typeof fn === 'function' ? fn : null;
}

function getCurrentChatKey() {
    try {
        const d = getCurrentChatDetails();
        return `${d?.characterName || ''}::${d?.sessionName || ''}`;
    } catch {
        return 'unknown';
    }
}

function makeSlotRuntimeKey(chatKey, mesId, outerSwipeId, planSwipeId, slotId) {
    return `${chatKey}::${mesId}::${outerSwipeId}::${planSwipeId}::${slotId}`;
}

function emitSlotStateChanged(detail) {
    try {
        window.dispatchEvent(new CustomEvent(IMAGE_SLOT_STATE_EVENT, { detail }));
    } catch {
        // 忽略
    }
}

/**
 * 读取指定槽位在当前聊天下的内存运行态（generating / error）
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {number|string} planSwipeId
 * @param {string} slotId
 * @returns {{ status: 'idle'|'generating'|'error', error?: string, startedAt?: number }}
 */
export function getSlotRuntimeState(mesId, outerSwipeId, planSwipeId, slotId) {
    const key = makeSlotRuntimeKey(getCurrentChatKey(), mesId, outerSwipeId, planSwipeId, slotId);
    return slotRuntimeStates.get(key) || { status: 'idle' };
}

/**
 * 中止正在进行的单槽生图任务
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {number|string} planSwipeId
 * @param {string} slotId
 * @returns {boolean}
 */
export function abortSlotGeneration(mesId, outerSwipeId, planSwipeId, slotId) {
    const key = makeSlotRuntimeKey(getCurrentChatKey(), mesId, outerSwipeId, planSwipeId, slotId);
    const state = slotRuntimeStates.get(key);
    if (!state || state.status !== 'generating' || !state.controller) return false;
    try {
        state.controller.abort();
        return true;
    } catch {
        return false;
    }
}

/**
 * 组装单个槽位的生图请求与提示词预览
 * @param {Object} slot
 * @param {Object} [options]
 * @returns {{ request: Object, presetInfo: Object, preview: Object }}
 */
export function assembleSlotPrompt(slot, options = {}) {
    const imageConfig = options.imageConfig || configManager.getImageConfig();
    const defaultPresetId = imageConfig?.nai?.defaultPresetId || '';

    return assembleSlotPromptCore(slot, {
        imageConfig,
        resolvePresetFn: (presetRef) => resolvePreset(presetRef, {
            fallbackToDefault: presetRef === undefined,
            deps: { defaultPresetId },
        }),
        characterResolverFn: options.characterResolverFn || customCharacterResolverFn,
    });
}

/**
 * 为指定槽位连续生成多张图片（串行生成，每出完 1 张立即落盘并更新槽位指针，可随时中止）
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {number|string} planSwipeId
 * @param {string} slotId
 * @param {number} [count=1]
 * @returns {Promise<{ ok: boolean, aborted?: boolean, generatedCount: number, imageRecords: Array, error?: string }>}
 */
export async function generateSlotImagesBatch(mesId, outerSwipeId, planSwipeId, slotId, count = 1) {
    const total = Math.max(1, Math.min(8, Math.round(Number(count) || 1)));
    const originChatKey = getCurrentChatKey();
    const key = makeSlotRuntimeKey(originChatKey, mesId, outerSwipeId, planSwipeId, slotId);
    const existing = slotRuntimeStates.get(key);
    if (existing?.status === 'generating') {
        showToast('该槽位正在生图中…', 'info');
        return { ok: false, generatedCount: 0, imageRecords: [], error: '该槽位正在生图中' };
    }

    const plan = readImagePlanVersion(mesId, outerSwipeId, planSwipeId);
    const slot = plan?.slots?.find(s => s && s.slotId === slotId);
    if (!slot) {
        const msg = `未找到配图槽位 (${slotId})`;
        showToast(msg, 'error');
        return { ok: false, generatedCount: 0, imageRecords: [], error: msg };
    }

    const controller = new AbortController();
    const imageRecords = [];

    for (let i = 0; i < total; i++) {
        const currentNo = i + 1;
        const progressText = total > 1 ? `正在生图 (${currentNo}/${total})…` : '正在生图…';
        slotRuntimeStates.set(key, {
            status: 'generating',
            controller,
            progressText,
            startedAt: Date.now(),
        });
        emitSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId, status: 'generating', progressText });

        try {
            const latestPlan = readImagePlanVersion(mesId, outerSwipeId, planSwipeId);
            const latestSlot = latestPlan?.slots?.find(s => s && s.slotId === slotId);
            if (!latestSlot) {
                throw new Error('配图方案或槽位已被删除');
            }

            const { request } = assembleSlotPrompt(latestSlot);
            debugLog(LOG_TAG, `开始槽位生图 (${currentNo}/${total})`, { mesId, outerSwipeId, planSwipeId, slotId, size: request.size });

            const saved = await generateAndSaveImage(request, {
                folder: IMAGE_FOLDERS.images,
                signal: controller.signal,
                recordMeta: {
                    source: 'slot',
                    mesId,
                    swipeId: outerSwipeId,
                    slotId,
                    sourceLabel: `槽位 ${slotId}`,
                },
            });

            const resolvedPresetId = String(saved?.presetInfo?.id || latestSlot?.prompt?.presetId || '').trim();
            const imageRecord = {
                imageId: saved.imageId,
                path: saved.path,
                seed: Number.isInteger(saved.seed) && saved.seed >= 0 ? saved.seed : null,
                createdAt: saved.createdAt || Date.now(),
                ...(resolvedPresetId ? { presetId: resolvedPresetId } : {}),
            };

            if (getCurrentChatKey() !== originChatKey) {
                warnLog(LOG_TAG, '生图期间聊天已切换，跳过写回楼层指针', { originChatKey, mesId, slotId });
                slotRuntimeStates.delete(key);
                emitSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId, status: 'idle' });
                showToast('生图完成，但当前聊天已切换，图片已存盘但未写入原楼层', 'warning');
                return { ok: false, generatedCount: imageRecords.length, imageRecords, error: '聊天已切换' };
            }

            const written = appendImageToSlot(mesId, outerSwipeId, planSwipeId, slotId, imageRecord);
            if (!written) {
                throw new Error('写回配图方案失败（方案或槽位可能已被删除）');
            }
            try {
                const details = getCurrentChatDetails();
                const latestPlanAfter = readImagePlanVersion(mesId, outerSwipeId, planSwipeId);
                const slotIdx = Math.max(0, (latestPlanAfter?.slots || []).findIndex(s => s && s.slotId === slotId));
                recordIndexedImage({
                    path: imageRecord.path,
                    charName: details?.characterName || '',
                    chatName: details?.sessionName || '',
                    mesId,
                    outerSwipeId,
                    planSwipeId,
                    slotId,
                    slotIndex: slotIdx,
                    imageId: imageRecord.imageId,
                    promptSummary: String(latestSlot?.prompt?.scene || latestSlot?.prompt?.nl || slotId).trim(),
                    presetId: resolvedPresetId,
                    seed: imageRecord.seed,
                    createdAt: imageRecord.createdAt,
                    isActive: true,
                    speaker: details?.characterName || '',
                });
            } catch { /* 索引写入异常不影响主流程 */ }
            imageRecords.push(imageRecord);
        } catch (err) {
            if (err?.name === 'AbortError') {
                slotRuntimeStates.delete(key);
                emitSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId, status: 'idle' });
                showToast(
                    imageRecords.length > 0
                        ? `已中止剩余生图（已完成 ${imageRecords.length}/${total} 张）`
                        : `已中止槽位 ${slotId} 生图`,
                    'info',
                );
                return { ok: false, aborted: true, generatedCount: imageRecords.length, imageRecords, error: '已中止' };
            }

            const errMsg = err?.message || String(err || '生图失败');
            errorLog(LOG_TAG, `槽位 ${slotId} 生图失败 (${currentNo}/${total}):`, err);
            slotRuntimeStates.set(key, {
                status: 'error',
                error: errMsg,
            });
            emitSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId, status: 'error', error: errMsg });
            showToast(`生图失败：${errMsg}`, 'error');
            return { ok: false, generatedCount: imageRecords.length, imageRecords, error: errMsg };
        }
    }

    slotRuntimeStates.delete(key);
    emitSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId, status: 'idle' });
    showToast(
        total > 1 ? `#${mesId} 槽位 ${slotId} 连抽 ${total} 张完成` : `#${mesId} 槽位 ${slotId} 出图完成`,
        'success',
    );
    return {
        ok: true,
        generatedCount: imageRecords.length,
        imageRecords,
        imageRecord: imageRecords[imageRecords.length - 1],
    };
}

/**
 * 为指定槽位生成一张图片（先落盘至 user/images/ccore_images/，再原子写回 Slot）
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {number|string} planSwipeId
 * @param {string} slotId
 * @returns {Promise<{ ok: boolean, aborted?: boolean, imageRecord?: Object, error?: string }>}
 */
export async function generateSlotImage(mesId, outerSwipeId, planSwipeId, slotId) {
    return generateSlotImagesBatch(mesId, outerSwipeId, planSwipeId, slotId, 1);
}

/**
 * 删除单张槽位图片（同时清理磁盘文件与槽位指针）
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {number|string} planSwipeId
 * @param {string} slotId
 * @param {string} imageId
 * @param {{ deleteDiskFile?: boolean }} [options]
 * @returns {Promise<boolean>}
 */
export async function deleteSlotSingleImage(mesId, outerSwipeId, planSwipeId, slotId, imageId, { deleteDiskFile = true } = {}) {
    const plan = readImagePlanVersion(mesId, outerSwipeId, planSwipeId);
    const slot = plan?.slots?.find(s => s && s.slotId === slotId);
    const targetImg = slot?.images?.find(img => img && img.imageId === imageId) || null;
    const details = getCurrentChatDetails?.() || {};
    const refScope = {
        charName: details?.characterName || '',
        chatName: details?.sessionName || '',
        mesId,
        outerSwipeId,
        planSwipeId,
        slotId,
        imageId,
        extraGenName: '',
    };
    const liveMessages = externalChatStore.getHydratedCurrentChatMessages();
    const otherRefs = targetImg?.path
        ? (countOtherIndexedRefs(targetImg.path, refScope) + countOtherChatSlotRefs(liveMessages, targetImg.path, refScope))
        : 0;

    if (deleteDiskFile && targetImg?.path && otherRefs === 0) {
        try {
            await deleteImage(targetImg.path);
        } catch (err) {
            warnLog(LOG_TAG, `删除磁盘图片失败 (${targetImg.path})，仍移除指针:`, err);
        }
    }

    const { updated } = removeImageFromSlot(mesId, outerSwipeId, planSwipeId, slotId, imageId);
    if (targetImg?.path) {
        try { removeIndexedImageRef(targetImg.path, refScope); } catch { /* 忽略 */ }
    }
    return updated;
}

/**
 * 批量删除给定配图方案（或槽位列表）关联的磁盘图片文件（自动保留仍被其他聊天/槽位引用的共享图片）
 * @param {Object|Array} planOrSlots
 * @param {Object|null} [scopeOverride=null]
 * @returns {Promise<{ deleted: number, failed: number, keptShared: number }>}
 */
export async function deletePlanDiskImages(planOrSlots, scopeOverride = null) {
    const slots = Array.isArray(planOrSlots)
        ? planOrSlots
        : (Array.isArray(planOrSlots?.slots) ? planOrSlots.slots : []);

    const paths = new Set();
    for (const slot of slots) {
        for (const img of (slot?.images || [])) {
            if (img?.path) paths.add(img.path);
        }
    }

    const details = getCurrentChatDetails?.() || {};
    const refScope = {
        charName: details?.characterName || '',
        chatName: details?.sessionName || '',
        ...(scopeOverride && typeof scopeOverride === 'object' ? scopeOverride : {}),
    };

    let deleted = 0;
    let failed = 0;
    let keptShared = 0;
    for (const path of paths) {
        const otherRefs = countOtherIndexedRefs(path, refScope) + countOtherChatSlotRefs(externalChatStore.getHydratedCurrentChatMessages(), path, refScope);
        if (otherRefs > 0) {
            keptShared += 1;
            try { removeIndexedImageRef(path, refScope); } catch { /* 忽略 */ }
            continue;
        }
        try {
            await deleteImage(path);
            deleted += 1;
        } catch (err) {
            failed += 1;
            warnLog(LOG_TAG, `清理图片失败 (${path}):`, err);
        }
        try { removeIndexedImages([path]); } catch { /* 忽略 */ }
    }
    return { deleted, failed, keptShared };
}
