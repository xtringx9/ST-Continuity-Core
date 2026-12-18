// src/services/image/imagePlanStore.js
// 基于 floorModuleStore (generators.images) 的正文配图方案存取与原子槽位更新封装。

import { chat } from '../../../../../../../script.js';
import configManager from '../../singleton/configManager.js';
import {
    IMAGE_GEN_NAME,
    readGeneratorVersion,
    writeGeneratorVersion,
    appendGeneratorVersion,
    deleteGeneratorContent,
    getActiveGeneratorSwipe,
    setActiveGeneratorSwipe,
    getGeneratorVersionIds,
} from '../../core/floorModuleStore.js';
import {
    normalizeImagePlan,
    normalizeSlot,
    createEmptySlot,
    nextSlotId,
} from './imagePlanModel.js';
import { serializeImagePlanToTags } from './imagePlanParser.js';

function getDefaultImageSize() {
    return configManager.getImageConfig()?.nai?.defaultSize || '832x1216';
}

/**
 * 获取指定楼层当前外层正文 swipe_id
 * @param {number} mesId
 * @returns {number|string}
 */
export function getOuterSwipeId(mesId) {
    return chat?.[mesId]?.swipe_id ?? 0;
}

/**
 * 读取指定版本的归一化配图方案
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {number|string} planSwipeId
 * @returns {Object|null}
 */
export function readImagePlanVersion(mesId, outerSwipeId, planSwipeId) {
    const raw = readGeneratorVersion(mesId, IMAGE_GEN_NAME, outerSwipeId, planSwipeId);
    if (!raw) return null;
    return normalizeImagePlan(raw, { defaultSize: getDefaultImageSize() });
}

/**
 * 读取某楼层当前激活的配图方案（无方案时返回 null）
 * @param {number} mesId
 * @param {number|string} [outerSwipeId]
 * @returns {{ plan: Object, outerSwipeId: number|string, planSwipeId: number, planIds: number[] }|null}
 */
export function getActiveImagePlan(mesId, outerSwipeId = getOuterSwipeId(mesId)) {
    const planIds = getGeneratorVersionIds(mesId, IMAGE_GEN_NAME, outerSwipeId);
    if (planIds.length === 0) return null;

    let planSwipeId = getActiveGeneratorSwipe(mesId, IMAGE_GEN_NAME, outerSwipeId);
    if (!planIds.includes(planSwipeId)) {
        planSwipeId = planIds[planIds.length - 1];
    }
    const plan = readImagePlanVersion(mesId, outerSwipeId, planSwipeId);
    if (!plan) return null;

    return {
        plan,
        outerSwipeId,
        planSwipeId,
        planIds,
    };
}

/**
 * 写入配图方案（append 新增方案并激活，或 overwrite 覆盖当前激活方案）
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {Object} planObj
 * @param {{ mode?: 'append'|'overwrite' }} [options]
 * @returns {number} 写入后的 innerSwipeId（失败返回 -1）
 */
export function saveImagePlan(mesId, outerSwipeId, planObj, { mode = 'append' } = {}) {
    const normalized = normalizeImagePlan(planObj, { defaultSize: getDefaultImageSize() });
    if (mode === 'overwrite') {
        const planIds = getGeneratorVersionIds(mesId, IMAGE_GEN_NAME, outerSwipeId);
        if (planIds.length > 0) {
            const active = getActiveGeneratorSwipe(mesId, IMAGE_GEN_NAME, outerSwipeId);
            const targetId = planIds.includes(active) ? active : planIds[planIds.length - 1];
            const ok = writeGeneratorVersion(mesId, IMAGE_GEN_NAME, outerSwipeId, targetId, normalized);
            return ok ? targetId : -1;
        }
    }
    return appendGeneratorVersion(mesId, IMAGE_GEN_NAME, outerSwipeId, normalized);
}

/**
 * 写入指定版本配图方案（覆盖该 planSwipeId）
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {number|string} planSwipeId
 * @param {Object} planObj
 * @returns {boolean}
 */
export function writeImagePlanVersion(mesId, outerSwipeId, planSwipeId, planObj) {
    const normalized = normalizeImagePlan(planObj, { defaultSize: getDefaultImageSize() });
    if (!normalized.text && normalized.slots.length > 0) {
        normalized.text = serializeImagePlanToTags(normalized);
    }
    return writeGeneratorVersion(mesId, IMAGE_GEN_NAME, outerSwipeId, planSwipeId, normalized);
}

/**
 * 新建一个空白配图方案版本并激活
 * @param {number} mesId
 * @param {number|string} [outerSwipeId]
 * @returns {number} 新版本的 innerSwipeId（失败返回 -1）
 */
export function createEmptyImagePlanVersion(mesId, outerSwipeId = getOuterSwipeId(mesId)) {
    const plan = normalizeImagePlan({
        text: '',
        source: 'manual',
        createdAt: Date.now(),
        slots: [],
    }, { defaultSize: getDefaultImageSize() });
    return appendGeneratorVersion(mesId, IMAGE_GEN_NAME, outerSwipeId, plan);
}

/**
 * 切换激活的配图方案版本
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {number|string} planSwipeId
 * @returns {boolean}
 */
export function setActiveImagePlan(mesId, outerSwipeId, planSwipeId) {
    return setActiveGeneratorSwipe(mesId, IMAGE_GEN_NAME, outerSwipeId, planSwipeId);
}

/**
 * 删除指定配图方案版本
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {number|string} planSwipeId
 * @returns {boolean}
 */
export function deleteImagePlan(mesId, outerSwipeId, planSwipeId) {
    return deleteGeneratorContent(mesId, IMAGE_GEN_NAME, outerSwipeId, planSwipeId);
}

/**
 * 向指定配图方案版本追加一个槽位（并同步更新 plan.text）
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {number|string} planSwipeId
 * @param {Object} [slotDraft]
 * @returns {{ planSwipeId: number, slot: Object }|null}
 */
export function addSlotToPlanVersion(mesId, outerSwipeId, planSwipeId, slotDraft = {}) {
    const existing = readImagePlanVersion(mesId, outerSwipeId, planSwipeId);
    if (!existing) return null;

    const defaultSize = getDefaultImageSize();
    const nextPlan = normalizeImagePlan(JSON.parse(JSON.stringify(existing)), { defaultSize });
    const newId = nextSlotId(nextPlan.slots);
    const slot = createEmptySlot({
        slotId: newId,
        para: slotDraft.para ?? 0,
        quote: slotDraft.quote || '',
        at: slotDraft.at || 'after',
        defaultSize: slotDraft.size || defaultSize,
    });
    if (slotDraft.prompt && typeof slotDraft.prompt === 'object') {
        slot.prompt = normalizeSlot({ ...slot, prompt: slotDraft.prompt }, { defaultSize }).prompt;
    }
    nextPlan.slots.push(slot);
    nextPlan.text = serializeImagePlanToTags(nextPlan);
    const ok = writeGeneratorVersion(mesId, IMAGE_GEN_NAME, outerSwipeId, planSwipeId, nextPlan);
    if (!ok) return null;
    return { planSwipeId: Number(planSwipeId), slot: nextPlan.slots[nextPlan.slots.length - 1] };
}

/**
 * 向当前激活配图方案追加一个槽位；若尚无配图方案则自动新建一个 manual 方案
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {Object} [slotDraft]
 * @returns {{ planSwipeId: number, slot: Object }|null}
 */
export function addSlotToActivePlan(mesId, outerSwipeId = getOuterSwipeId(mesId), slotDraft = {}) {
    const defaultSize = getDefaultImageSize();
    const active = getActiveImagePlan(mesId, outerSwipeId);

    if (!active) {
        const slot = createEmptySlot({
            slotId: 's1',
            para: slotDraft.para ?? 0,
            quote: slotDraft.quote || '',
            at: slotDraft.at || 'after',
            defaultSize: slotDraft.size || defaultSize,
        });
        if (slotDraft.prompt && typeof slotDraft.prompt === 'object') {
            slot.prompt = normalizeSlot({ ...slot, prompt: slotDraft.prompt }, { defaultSize }).prompt;
        }
        const plan = normalizeImagePlan({
            text: '',
            source: 'manual',
            createdAt: Date.now(),
            slots: [slot],
        }, { defaultSize });
        plan.text = serializeImagePlanToTags(plan);
        const planSwipeId = appendGeneratorVersion(mesId, IMAGE_GEN_NAME, outerSwipeId, plan);
        if (planSwipeId < 0) return null;
        return { planSwipeId, slot: plan.slots[0] };
    }

    return addSlotToPlanVersion(mesId, outerSwipeId, active.planSwipeId, slotDraft);
}

/**
 * 原子读-改-写更新指定方案内的单个槽位（防止多槽并发出图互相覆盖）
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {number|string} planSwipeId
 * @param {string} slotId
 * @param {(slot: Object, plan: Object) => (Object|false|void)} updater
 * @returns {{ plan: Object, slot: Object }|null}
 */
export function updateSlotInPlan(mesId, outerSwipeId, planSwipeId, slotId, updater) {
    if (typeof updater !== 'function') return null;
    const plan = readImagePlanVersion(mesId, outerSwipeId, planSwipeId);
    if (!plan) return null;

    const idx = plan.slots.findIndex(s => s && s.slotId === slotId);
    if (idx === -1) return null;

    const defaultSize = getDefaultImageSize();
    const clonedSlot = JSON.parse(JSON.stringify(plan.slots[idx]));
    const updated = updater(clonedSlot, plan);
    if (updated === false) return null;

    const nextSlot = normalizeSlot(updated || clonedSlot, { index: idx, defaultSize });
    nextSlot.slotId = slotId;
    plan.slots[idx] = nextSlot;
    plan.text = serializeImagePlanToTags(plan);

    const ok = writeGeneratorVersion(mesId, IMAGE_GEN_NAME, outerSwipeId, planSwipeId, plan);
    if (!ok) return null;
    return { plan, slot: nextSlot };
}

/**
 * 从方案中移除单个槽位；若方案不再剩任何槽位，则顺便清理空方案避免残留
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {number|string} planSwipeId
 * @param {string} slotId
 * @returns {{ removed: boolean, deletedPlan: boolean }}
 */
export function removeSlotFromPlan(mesId, outerSwipeId, planSwipeId, slotId) {
    const plan = readImagePlanVersion(mesId, outerSwipeId, planSwipeId);
    if (!plan) return { removed: false, deletedPlan: false };

    const nextSlots = plan.slots.filter(s => s && s.slotId !== slotId);
    if (nextSlots.length === plan.slots.length) {
        return { removed: false, deletedPlan: false };
    }

    if (nextSlots.length === 0) {
        const deleted = deleteGeneratorContent(mesId, IMAGE_GEN_NAME, outerSwipeId, planSwipeId);
        return { removed: deleted, deletedPlan: deleted };
    }

    plan.slots = nextSlots;
    plan.text = serializeImagePlanToTags(plan);
    const ok = writeGeneratorVersion(mesId, IMAGE_GEN_NAME, outerSwipeId, planSwipeId, plan);
    return { removed: ok, deletedPlan: false };
}

/**
 * 向槽位追加一张新出图指针并设其为当前激活图
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {number|string} planSwipeId
 * @param {string} slotId
 * @param {{ imageId: string, path: string, seed?: number|null, createdAt?: number }} imageRecord
 * @returns {Object|null}
 */
export function appendImageToSlot(mesId, outerSwipeId, planSwipeId, slotId, imageRecord) {
    return updateSlotInPlan(mesId, outerSwipeId, planSwipeId, slotId, (slot) => {
        const list = Array.isArray(slot.images) ? slot.images : [];
        const exists = list.some(img => img.imageId === imageRecord.imageId);
        if (!exists) {
            list.push({
                imageId: imageRecord.imageId,
                path: imageRecord.path,
                seed: Number.isInteger(imageRecord.seed) && imageRecord.seed >= 0 ? imageRecord.seed : null,
                createdAt: imageRecord.createdAt || Date.now(),
            });
        }
        slot.images = list;
        slot.activeImageId = imageRecord.imageId;
        return slot;
    });
}

/**
 * 切换槽位当前激活的图片（传数字 -1/1 按相对方向切换，或传字符串 imageId 精确切换）
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {number|string} planSwipeId
 * @param {string} slotId
 * @param {number|string} directionOrId
 * @returns {Object|null}
 */
export function switchSlotActiveImage(mesId, outerSwipeId, planSwipeId, slotId, directionOrId) {
    return updateSlotInPlan(mesId, outerSwipeId, planSwipeId, slotId, (slot) => {
        const images = Array.isArray(slot.images) ? slot.images : [];
        if (images.length === 0) return false;

        if (typeof directionOrId === 'string') {
            if (!images.some(img => img.imageId === directionOrId)) return false;
            if (slot.activeImageId === directionOrId) return false;
            slot.activeImageId = directionOrId;
            return slot;
        }

        if (images.length <= 1) return false;
        const dir = Number(directionOrId) >= 0 ? 1 : -1;
        const curIdx = Math.max(0, images.findIndex(img => img.imageId === slot.activeImageId));
        const nextIdx = (curIdx + dir + images.length) % images.length;
        const nextId = images[nextIdx]?.imageId;
        if (!nextId || nextId === slot.activeImageId) return false;
        slot.activeImageId = nextId;
        return slot;
    });
}

/**
 * 从槽位中移除单张图片指针，并自动将 activeImageId 切向相邻保留图
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {number|string} planSwipeId
 * @param {string} slotId
 * @param {string} imageId
 * @returns {{ updated: boolean, removedRecord: Object|null }}
 */
export function removeImageFromSlot(mesId, outerSwipeId, planSwipeId, slotId, imageId) {
    let removedRecord = null;
    const res = updateSlotInPlan(mesId, outerSwipeId, planSwipeId, slotId, (slot) => {
        const images = Array.isArray(slot.images) ? slot.images : [];
        const idx = images.findIndex(img => img.imageId === imageId);
        if (idx === -1) return false;
        removedRecord = images[idx];
        const nextImages = images.filter(img => img.imageId !== imageId);
        slot.images = nextImages;
        if (nextImages.length === 0) {
            slot.activeImageId = '';
        } else if (slot.activeImageId === imageId) {
            const fallbackIdx = Math.min(idx, nextImages.length - 1);
            slot.activeImageId = nextImages[fallbackIdx].imageId;
        }
        return slot;
    });
    return {
        updated: !!res,
        removedRecord,
    };
}
