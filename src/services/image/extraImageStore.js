// src/services/image/extraImageStore.js
// 番外版本内嵌 ImagePlanBucket（chat[mesId].ccore.generators[genName][outerSwipe].swipes[extraVersionId].images）读写封装。

import configManager from '../../singleton/configManager.js';
import {
    readGeneratorVersion,
    writeGeneratorVersion,
    getActiveGeneratorSwipe,
} from '../../core/floorModuleStore.js';
import {
    normalizeImagePlan,
    normalizeSlot,
    createEmptySlot,
    nextSlotId,
} from './imagePlanModel.js';
import { serializeImagePlanToTags } from './imagePlanParser.js';
import {
    getExtraImagePlanIdsFromVersion,
    readExtraImagePlanFromVersion,
    getActiveExtraImagePlanFromVersion,
    writeExtraImagePlanOnVersion,
    appendExtraImagePlanOnVersion,
    setActiveExtraImagePlanOnVersion,
    deleteExtraImagePlanOnVersion,
} from './extraImageBucketCore.js';

export const EXTRA_IMAGE_UPDATED_EVENT = 'ccore-extra-image-updated';

function getDefaultImageSize() {
    return configManager.getImageConfig()?.nai?.defaultSize || '832x1216';
}

function emitExtraImageUpdated(mesId, genName, outerSwipeId, extraVersionId) {
    try {
        window.dispatchEvent(new CustomEvent(EXTRA_IMAGE_UPDATED_EVENT, {
            detail: { mesId, genName, outerSwipeId, extraVersionId },
        }));
    } catch { /* 忽略 */ }
}

/**
 * 读取番外某版本的全部配图方案版本 id
 */
export function getExtraImagePlanIds(mesId, genName, outerSwipeId, extraVersionId) {
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    return getExtraImagePlanIdsFromVersion(ver);
}

/**
 * 读取番外某版本指定配图方案
 */
export function readExtraImagePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId) {
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    if (!ver) return null;
    return readExtraImagePlanFromVersion(ver, planSwipeId, { defaultSize: getDefaultImageSize() });
}

/**
 * 读取番外某版本当前激活配图方案
 */
export function getExtraActiveImagePlan(mesId, genName, outerSwipeId, extraVersionId) {
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    if (!ver) return null;
    return getActiveExtraImagePlanFromVersion(ver, { defaultSize: getDefaultImageSize() });
}

/**
 * 保存番外配图方案（append 新增并激活，或 overwrite 覆盖当前激活配图方案）
 */
export function saveExtraImagePlan(mesId, genName, outerSwipeId, extraVersionId, planObj, { mode = 'append' } = {}) {
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    if (!ver) return -1;
    const defaultSize = getDefaultImageSize();

    if (mode === 'overwrite') {
        const active = getActiveExtraImagePlanFromVersion(ver, { defaultSize });
        if (active) {
            const nextVer = writeExtraImagePlanOnVersion(ver, active.planSwipeId, planObj, { defaultSize });
            const ok = writeGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId, nextVer);
            if (ok) emitExtraImageUpdated(mesId, genName, outerSwipeId, extraVersionId);
            return ok ? active.planSwipeId : -1;
        }
    }

    const { versionObj, planSwipeId } = appendExtraImagePlanOnVersion(ver, planObj, { defaultSize });
    const ok = writeGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId, versionObj);
    if (!ok) return -1;
    emitExtraImageUpdated(mesId, genName, outerSwipeId, extraVersionId);
    return planSwipeId;
}

/**
 * 覆写番外指定 planSwipeId 的配图方案
 */
export function writeExtraImagePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, planObj, { silent = false } = {}) {
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    if (!ver) return false;
    const nextVer = writeExtraImagePlanOnVersion(ver, planSwipeId, planObj, { defaultSize: getDefaultImageSize() });
    const ok = writeGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId, nextVer);
    if (ok && !silent) emitExtraImageUpdated(mesId, genName, outerSwipeId, extraVersionId);
    return ok;
}

/**
 * 切换番外当前激活配图方案版本
 */
export function setActiveExtraImagePlanSwipe(mesId, genName, outerSwipeId, extraVersionId, planSwipeId) {
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    if (!ver) return false;
    const nextVer = setActiveExtraImagePlanOnVersion(ver, planSwipeId);
    if (!nextVer) return false;
    const ok = writeGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId, nextVer);
    if (ok) emitExtraImageUpdated(mesId, genName, outerSwipeId, extraVersionId);
    return ok;
}

/**
 * 删除番外指定配图方案版本
 */
export function deleteExtraImagePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId) {
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    if (!ver) return false;
    const { versionObj, deleted } = deleteExtraImagePlanOnVersion(ver, planSwipeId);
    if (!deleted) return false;
    const ok = writeGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId, versionObj);
    if (ok) emitExtraImageUpdated(mesId, genName, outerSwipeId, extraVersionId);
    return ok;
}

/**
 * 向番外当前激活配图方案（若无则新建）追加一个槽位
 */
export function addSlotToExtraPlan(mesId, genName, outerSwipeId, extraVersionId, slotDraft = {}) {
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    if (!ver) return null;
    const defaultSize = getDefaultImageSize();
    const active = getActiveExtraImagePlanFromVersion(ver, { defaultSize });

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
        const planSwipeId = saveExtraImagePlan(mesId, genName, outerSwipeId, extraVersionId, plan, { mode: 'append' });
        if (planSwipeId < 0) return null;
        return { planSwipeId, slot: plan.slots[0] };
    }

    const nextPlan = normalizeImagePlan(JSON.parse(JSON.stringify(active.plan)), { defaultSize });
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
    const ok = writeExtraImagePlanVersion(mesId, genName, outerSwipeId, extraVersionId, active.planSwipeId, nextPlan);
    if (!ok) return null;
    return { planSwipeId: active.planSwipeId, slot: nextPlan.slots[nextPlan.slots.length - 1] };
}

/**
 * 原子更新番外配图方案中的单个槽位
 */
export function updateSlotInExtraPlan(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, updater, { silent = false } = {}) {
    if (typeof updater !== 'function') return null;
    const plan = readExtraImagePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId);
    if (!plan) return null;

    const idx = plan.slots.findIndex(s => s && s.slotId === slotId);
    if (idx === -1) return null;

    const defaultSize = getDefaultImageSize();
    const cloned = JSON.parse(JSON.stringify(plan.slots[idx]));
    const updated = updater(cloned, plan);
    if (updated === false) return null;

    const nextSlot = normalizeSlot(updated || cloned, { index: idx, defaultSize });
    nextSlot.slotId = slotId;
    plan.slots[idx] = nextSlot;
    plan.text = serializeImagePlanToTags(plan);

    const ok = writeExtraImagePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, plan, { silent });
    if (!ok) return null;
    return { plan, slot: nextSlot };
}

/**
 * 移除番外配图方案中的单个槽位（空方案自动清除）
 */
export function removeSlotFromExtraPlan(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId) {
    const plan = readExtraImagePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId);
    if (!plan) return { removed: false, deletedPlan: false };

    const nextSlots = plan.slots.filter(s => s && s.slotId !== slotId);
    if (nextSlots.length === plan.slots.length) {
        return { removed: false, deletedPlan: false };
    }

    if (nextSlots.length === 0) {
        const deleted = deleteExtraImagePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId);
        return { removed: deleted, deletedPlan: deleted };
    }

    plan.slots = nextSlots;
    plan.text = serializeImagePlanToTags(plan);
    const ok = writeExtraImagePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, plan);
    return { removed: ok, deletedPlan: false };
}

/**
 * 向番外槽位追加新图片并设其为当前激活
 */
export function appendImageToExtraSlot(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, imageRecord) {
    return updateSlotInExtraPlan(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, (slot) => {
        const list = Array.isArray(slot.images) ? slot.images : [];
        if (list.some(im => im.imageId === imageRecord.imageId)) return false;
        slot.images = [...list, imageRecord];
        slot.activeImageId = imageRecord.imageId;
        return slot;
    });
}

/**
 * 切换番外槽位当前显示的图片版本
 */
export function switchExtraSlotActiveImage(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, directionOrId, { silent = false } = {}) {
    return updateSlotInExtraPlan(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, (slot) => {
        const images = Array.isArray(slot.images) ? slot.images : [];
        if (images.length === 0) return false;

        if (typeof directionOrId === 'string') {
            if (!images.some(im => im.imageId === directionOrId) || slot.activeImageId === directionOrId) return false;
            slot.activeImageId = directionOrId;
            return slot;
        }

        if (images.length <= 1) return false;
        const dir = Number(directionOrId) >= 0 ? 1 : -1;
        const curIdx = Math.max(0, images.findIndex(im => im.imageId === slot.activeImageId));
        const nextIdx = (curIdx + dir + images.length) % images.length;
        const nextId = images[nextIdx]?.imageId;
        if (!nextId || nextId === slot.activeImageId) return false;
        slot.activeImageId = nextId;
        return slot;
    }, { silent });
}

/**
 * 从番外槽位移除单张图片指针
 */
export function removeImageFromExtraSlot(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, imageId) {
    let removedRecord = null;
    const res = updateSlotInExtraPlan(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, (slot) => {
        const images = Array.isArray(slot.images) ? slot.images : [];
        const idx = images.findIndex(im => im.imageId === imageId);
        if (idx === -1) return false;
        removedRecord = images[idx];
        const nextImages = images.filter(im => im.imageId !== imageId);
        slot.images = nextImages;
        if (nextImages.length === 0) {
            slot.activeImageId = '';
        } else if (slot.activeImageId === imageId) {
            const fallbackIdx = Math.min(idx, nextImages.length - 1);
            slot.activeImageId = nextImages[fallbackIdx].imageId;
        }
        return slot;
    });
    return { updated: !!res, removedRecord };
}

/**
 * 解析当前聊天某楼层某番外激活版本的 outerSwipeId & extraVersionId
 */
export function resolveActiveExtraVersionId(mesId, genName, outerSwipeId) {
    return getActiveGeneratorSwipe(mesId, genName, outerSwipeId);
}
