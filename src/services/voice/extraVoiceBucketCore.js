// src/services/voice/extraVoiceBucketCore.js
// 番外版本内嵌 VoicePlanBucket（versionObj.voices）纯逻辑读写（零 ST 依赖）：
// 严格保护番外文本（text）与元信息（promptIds/floorAnchor/refs/externalRefs/images/createdAt），仅操作 versionObj.voices。

import { normalizeVersionEntry, isVersionObject } from '../../core/floorVersionModel.js';
import { normalizeVoicePlan } from './voicePlanModel.js';
import { serializeVoicePlanToTags } from './voicePlanParser.js';

function getBucket(versionObj) {
    if (!isVersionObject(versionObj) || !isVersionObject(versionObj.voices)) return null;
    const swipes = isVersionObject(versionObj.voices.swipes) ? versionObj.voices.swipes : null;
    if (!swipes) return null;
    return versionObj.voices;
}

/**
 * 列出版本对象内按递增排序的所有配音方案版本 id
 * @param {*} versionEntry
 * @returns {number[]}
 */
export function getExtraVoicePlanIdsFromVersion(versionEntry) {
    const bucket = getBucket(versionEntry);
    if (!bucket) return [];
    return Object.keys(bucket.swipes || {})
        .map(k => Number(k))
        .filter(n => !Number.isNaN(n))
        .sort((a, b) => a - b);
}

/**
 * 读取番外版本对象中指定配音方案 id
 * @param {*} versionEntry
 * @param {number|string} planSwipeId
 * @param {{ defaultLang?: string }} [options]
 * @returns {Object|null}
 */
export function readExtraVoicePlanFromVersion(versionEntry, planSwipeId, { defaultLang = 'auto' } = {}) {
    const bucket = getBucket(versionEntry);
    if (!bucket) return null;
    const key = String(planSwipeId);
    const raw = bucket.swipes?.[key] ?? bucket.swipes?.[planSwipeId];
    if (!raw || typeof raw !== 'object') return null;
    return normalizeVoicePlan(raw, { defaultLang });
}

/**
 * 读取番外版本对象当前激活的配音方案
 * @param {*} versionEntry
 * @param {{ defaultLang?: string }} [options]
 * @returns {{ plan: Object, planSwipeId: number, planIds: number[] }|null}
 */
export function getActiveExtraVoicePlanFromVersion(versionEntry, { defaultLang = 'auto' } = {}) {
    const planIds = getExtraVoicePlanIdsFromVersion(versionEntry);
    if (planIds.length === 0) return null;
    const bucket = getBucket(versionEntry);
    let activeId = Number(bucket?.swipe_id);
    if (Number.isNaN(activeId) || !planIds.includes(activeId)) {
        activeId = planIds[planIds.length - 1];
    }
    const plan = readExtraVoicePlanFromVersion(versionEntry, activeId, { defaultLang });
    if (!plan) return null;
    return {
        plan,
        planSwipeId: activeId,
        planIds,
    };
}

/**
 * 在版本对象上覆写指定 planSwipeId 的配音方案（保留 text 及全部已有元信息/images）
 * @param {*} versionEntry
 * @param {number|string} planSwipeId
 * @param {Object} planObj
 * @param {{ defaultLang?: string }} [options]
 * @returns {Object} 更新后的完整版本对象
 */
export function writeExtraVoicePlanOnVersion(versionEntry, planSwipeId, planObj, { defaultLang = 'auto' } = {}) {
    const base = normalizeVersionEntry(versionEntry) || { text: '' };
    const prevBucket = getBucket(base);
    const nextSwipes = prevBucket ? { ...prevBucket.swipes } : {};

    const normalizedPlan = normalizeVoicePlan(planObj, { defaultLang });
    if (!normalizedPlan.text && normalizedPlan.slots.length > 0) {
        normalizedPlan.text = serializeVoicePlanToTags(normalizedPlan);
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
        voices: {
            swipe_id: activeSwipeId,
            swipes: nextSwipes,
        },
    };
}

/**
 * 向版本对象追加一个新的配音方案并设其为当前激活
 * @param {*} versionEntry
 * @param {Object} planObj
 * @param {{ defaultLang?: string }} [options]
 * @returns {{ versionObj: Object, planSwipeId: number }}
 */
export function appendExtraVoicePlanOnVersion(versionEntry, planObj, { defaultLang = 'auto' } = {}) {
    const base = normalizeVersionEntry(versionEntry) || { text: '' };
    const existingIds = getExtraVoicePlanIdsFromVersion(base);
    const nextId = existingIds.length > 0 ? existingIds[existingIds.length - 1] + 1 : 0;

    const normalizedPlan = normalizeVoicePlan(planObj, { defaultLang });
    if (!normalizedPlan.text && normalizedPlan.slots.length > 0) {
        normalizedPlan.text = serializeVoicePlanToTags(normalizedPlan);
    }

    const prevBucket = getBucket(base);
    const nextSwipes = prevBucket ? { ...prevBucket.swipes } : {};
    nextSwipes[String(nextId)] = normalizedPlan;

    return {
        versionObj: {
            ...base,
            voices: {
                swipe_id: nextId,
                swipes: nextSwipes,
            },
        },
        planSwipeId: nextId,
    };
}

/**
 * 切换版本对象内嵌配音桶的激活方案 id
 * @param {*} versionEntry
 * @param {number|string} planSwipeId
 * @returns {Object|null}
 */
export function setActiveExtraVoicePlanOnVersion(versionEntry, planSwipeId) {
    const bucket = getBucket(versionEntry);
    if (!bucket) return null;
    const key = String(planSwipeId);
    if (!bucket.swipes || bucket.swipes[key] === undefined) return null;
    const numId = Number(planSwipeId);
    return {
        ...versionEntry,
        voices: {
            ...bucket,
            swipe_id: Number.isNaN(numId) ? key : numId,
        },
    };
}

/**
 * 从版本对象内嵌配音桶删除指定配音方案；删空时清除 voices 字段
 * @param {*} versionEntry
 * @param {number|string} planSwipeId
 * @returns {{ versionObj: Object, deleted: boolean }}
 */
export function deleteExtraVoicePlanOnVersion(versionEntry, planSwipeId) {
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
        delete cleaned.voices;
        return { versionObj: cleaned, deleted: true };
    }

    let nextActive = Number(bucket.swipe_id);
    if (String(nextActive) === key || Number.isNaN(nextActive) || !remainingIds.includes(nextActive)) {
        nextActive = remainingIds[remainingIds.length - 1];
    }

    return {
        versionObj: {
            ...base,
            voices: {
                swipe_id: nextActive,
                swipes: nextSwipes,
            },
        },
        deleted: true,
    };
}
