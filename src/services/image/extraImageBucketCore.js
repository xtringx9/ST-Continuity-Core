// src/services/image/extraImageBucketCore.js
// 番外版本内嵌 ImagePlanBucket（versionObj.images）纯逻辑读写（零 ST 依赖）：
// 严格保护番外文本（text）与元信息（promptIds/floorAnchor/refs/externalRefs/createdAt），仅操作 versionObj.images。

import { normalizeVersionEntry, isVersionObject } from '../../core/floorVersionModel.js';
import { normalizeImagePlan } from './imagePlanModel.js';
import { serializeImagePlanToTags } from './imagePlanParser.js';

function getBucket(versionObj) {
    if (!isVersionObject(versionObj) || !isVersionObject(versionObj.images)) return null;
    const swipes = isVersionObject(versionObj.images.swipes) ? versionObj.images.swipes : null;
    if (!swipes) return null;
    return versionObj.images;
}

/**
 * 列出版本对象内按递增排序的所有配图方案版本 id
 * @param {*} versionEntry
 * @returns {number[]}
 */
export function getExtraImagePlanIdsFromVersion(versionEntry) {
    const bucket = getBucket(versionEntry);
    if (!bucket) return [];
    return Object.keys(bucket.swipes || {})
        .map(k => Number(k))
        .filter(n => !Number.isNaN(n))
        .sort((a, b) => a - b);
}

/**
 * 读取番外版本对象中指定配图方案 id
 * @param {*} versionEntry
 * @param {number|string} planSwipeId
 * @param {{ defaultSize?: string }} [options]
 * @returns {Object|null}
 */
export function readExtraImagePlanFromVersion(versionEntry, planSwipeId, { defaultSize = '832x1216' } = {}) {
    const bucket = getBucket(versionEntry);
    if (!bucket) return null;
    const key = String(planSwipeId);
    const raw = bucket.swipes?.[key] ?? bucket.swipes?.[planSwipeId];
    if (!raw || typeof raw !== 'object') return null;
    return normalizeImagePlan(raw, { defaultSize });
}

/**
 * 读取番外版本对象当前激活的配图方案
 * @param {*} versionEntry
 * @param {{ defaultSize?: string }} [options]
 * @returns {{ plan: Object, planSwipeId: number, planIds: number[] }|null}
 */
export function getActiveExtraImagePlanFromVersion(versionEntry, { defaultSize = '832x1216' } = {}) {
    const planIds = getExtraImagePlanIdsFromVersion(versionEntry);
    if (planIds.length === 0) return null;
    const bucket = getBucket(versionEntry);
    let activeId = Number(bucket?.swipe_id);
    if (Number.isNaN(activeId) || !planIds.includes(activeId)) {
        activeId = planIds[planIds.length - 1];
    }
    const plan = readExtraImagePlanFromVersion(versionEntry, activeId, { defaultSize });
    if (!plan) return null;
    return {
        plan,
        planSwipeId: activeId,
        planIds,
    };
}

/**
 * 在版本对象上覆写指定 planSwipeId 的配图方案（保留 text 及全部已有元信息）
 * @param {*} versionEntry
 * @param {number|string} planSwipeId
 * @param {Object} planObj
 * @param {{ defaultSize?: string }} [options]
 * @returns {Object} 更新后的完整版本对象
 */
export function writeExtraImagePlanOnVersion(versionEntry, planSwipeId, planObj, { defaultSize = '832x1216' } = {}) {
    const base = normalizeVersionEntry(versionEntry) || { text: '' };
    const prevBucket = getBucket(base);
    const nextSwipes = prevBucket ? { ...prevBucket.swipes } : {};

    const normalizedPlan = normalizeImagePlan(planObj, { defaultSize });
    if (!normalizedPlan.text && normalizedPlan.slots.length > 0) {
        normalizedPlan.text = serializeImagePlanToTags(normalizedPlan);
    }

    const numericId = Number(planSwipeId);
    const safeId = Number.isNaN(numericId) ? String(planSwipeId) : String(numericId);
    nextSwipes[safeId] = normalizedPlan;

    const prevSwipeId = prevBucket?.swipe_id;
    const activeSwipeId = (prevSwipeId !== undefined && nextSwipes[String(prevSwipeId)] !== undefined)
        ? prevSwipeId
        : (Number.isNaN(numericId) ? safeId : numericId);

    return {
        ...base,
        images: {
            swipe_id: activeSwipeId,
            swipes: nextSwipes,
        },
    };
}

/**
 * 向版本对象追加一个新的配图方案并设其为当前激活
 * @param {*} versionEntry
 * @param {Object} planObj
 * @param {{ defaultSize?: string }} [options]
 * @returns {{ versionObj: Object, planSwipeId: number }}
 */
export function appendExtraImagePlanOnVersion(versionEntry, planObj, { defaultSize = '832x1216' } = {}) {
    const base = normalizeVersionEntry(versionEntry) || { text: '' };
    const existingIds = getExtraImagePlanIdsFromVersion(base);
    const nextId = existingIds.length > 0 ? existingIds[existingIds.length - 1] + 1 : 0;

    const normalizedPlan = normalizeImagePlan(planObj, { defaultSize });
    if (!normalizedPlan.text && normalizedPlan.slots.length > 0) {
        normalizedPlan.text = serializeImagePlanToTags(normalizedPlan);
    }

    const prevBucket = getBucket(base);
    const nextSwipes = prevBucket ? { ...prevBucket.swipes } : {};
    nextSwipes[String(nextId)] = normalizedPlan;

    return {
        versionObj: {
            ...base,
            images: {
                swipe_id: nextId,
                swipes: nextSwipes,
            },
        },
        planSwipeId: nextId,
    };
}

/**
 * 切换版本对象内嵌配图桶的激活方案 id
 * @param {*} versionEntry
 * @param {number|string} planSwipeId
 * @returns {Object|null}
 */
export function setActiveExtraImagePlanOnVersion(versionEntry, planSwipeId) {
    const bucket = getBucket(versionEntry);
    if (!bucket) return null;
    const key = String(planSwipeId);
    if (!bucket.swipes || bucket.swipes[key] === undefined) return null;
    const numId = Number(planSwipeId);
    return {
        ...versionEntry,
        images: {
            ...bucket,
            swipe_id: Number.isNaN(numId) ? key : numId,
        },
    };
}

/**
 * 从版本对象内嵌配图桶删除指定配图方案；删空时清除 images 字段
 * @param {*} versionEntry
 * @param {number|string} planSwipeId
 * @returns {{ versionObj: Object, deleted: boolean }}
 */
export function deleteExtraImagePlanOnVersion(versionEntry, planSwipeId) {
    const base = normalizeVersionEntry(versionEntry);
    if (!base) return { versionObj: base, deleted: false };
    const bucket = getBucket(base);
    const key = String(planSwipeId);
    if (!bucket || !bucket.swipes || bucket.swipes[key] === undefined) {
        return { versionObj: base, deleted: false };
    }

    const nextSwipes = { ...bucket.swipes };
    delete nextSwipes[key];
    const remainingIds = Object.keys(nextSwipes)
        .map(k => Number(k))
        .filter(n => !Number.isNaN(n))
        .sort((a, b) => a - b);

    if (remainingIds.length === 0) {
        const cleaned = { ...base };
        delete cleaned.images;
        return { versionObj: cleaned, deleted: true };
    }

    let nextActive = Number(bucket.swipe_id);
    if (String(nextActive) === key || Number.isNaN(nextActive) || !remainingIds.includes(nextActive)) {
        nextActive = remainingIds[remainingIds.length - 1];
    }

    return {
        versionObj: {
            ...base,
            images: {
                swipe_id: nextActive,
                swipes: nextSwipes,
            },
        },
        deleted: true,
    };
}
