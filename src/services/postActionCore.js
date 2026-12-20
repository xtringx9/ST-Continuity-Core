// src/services/postActionCore.js
// 提示词库「返回后动作（Post-Action）」纯核心逻辑（零 ST 依赖）：
// 声明式动作配置规范化、可复用脚本 store 规范化、FNV-1a 代码哈希与信任校验、
// 导入安全净化（强制取消信任），以及按 slotId 覆盖合并配图方案。

import { normalizeImagePlan } from './image/imagePlanModel.js';
import { serializeImagePlanToTags } from './image/imagePlanParser.js';
import { normalizeVoicePlan } from './voice/voicePlanModel.js';
import { serializeVoicePlanToTags } from './voice/voicePlanParser.js';

export const POST_ACTION_STORE_VERSION = 1;

export const POST_ACTION_TYPES = Object.freeze([
    'follow',
    'module_update',
    'save_generator',
    'image_plan_merge',
    'image_slot_update',
    'voice_plan_merge',
    'voice_slot_update',
    'copy_only',
    'custom_script',
]);

export const POST_ACTION_TYPE_LABELS = Object.freeze({
    follow: '跟随调用入口（默认）',
    module_update: '写入模块数据',
    save_generator: '写入指定生成任务',
    image_plan_merge: '合并到配图方案',
    image_slot_update: '更新当前配图槽位',
    voice_plan_merge: '合并到配音方案',
    voice_slot_update: '更新当前配音槽位',
    copy_only: '仅复制到剪贴板',
    custom_script: '执行自定义脚本',
});

/**
 * 纯 JS 确定性 64-bit FNV-1a 十六进制哈希（无 HTTPS / subtle 依赖）
 * @param {string} text
 * @returns {string}
 */
export function computeActionCodeHash(text) {
    const src = String(text ?? '').replace(/\r\n?/g, '\n');
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b1;
    for (let i = 0; i < src.length; i++) {
        const ch = src.charCodeAt(i);
        h1 ^= ch & 0xff;
        h1 = Math.imul(h1, 0x01000193) >>> 0;
        h2 ^= (ch >>> 8) ^ (i & 0xff);
        h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    return `fnv:${src.length}:${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * 生成唯一可复用后置动作脚本 ID
 * @returns {string}
 */
export function createPostActionId() {
    return `pa_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * 规范化单条提示词内嵌的声明式 postAction 配置
 * @param {*} raw
 * @returns {{ type: string, targetGenerator: string, writeMode: string, confirmBeforeApply: boolean, actionId: string }}
 */
export function normalizePromptPostAction(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const type = POST_ACTION_TYPES.includes(src.type) ? src.type : 'follow';
    const targetGenerator = String(src.targetGenerator ?? '').trim();
    const rawWriteMode = String(src.writeMode ?? '').trim();
    const writeMode = (type === 'image_slot_update' || type === 'voice_slot_update')
        ? 'overwrite'
        : (type === 'voice_plan_merge'
            ? (['replace_by_id', 'append_linked'].includes(rawWriteMode) ? rawWriteMode : 'append')
            : (type === 'image_plan_merge'
                ? (rawWriteMode === 'replace_by_id' ? 'replace_by_id' : 'append')
                : (rawWriteMode === 'overwrite' ? 'overwrite' : 'append')));
    const confirmBeforeApply = Boolean(src.confirmBeforeApply);
    const actionId = String(src.actionId ?? '').trim();

    return {
        type,
        targetGenerator,
        writeMode,
        confirmBeforeApply,
        actionId,
    };
}

/**
 * 判断提示词的 postAction 是否属于默认 follow（用于存储层省略冗余字段）
 * @param {*} pa
 * @returns {boolean}
 */
export function isDefaultPostAction(pa) {
    const norm = normalizePromptPostAction(pa);
    return norm.type === 'follow';
}

/**
 * 规范化单条可复用自定义脚本记录
 * @param {*} raw
 * @returns {Object}
 */
export function normalizePostActionScript(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const id = typeof src.id === 'string' && src.id.trim() ? src.id.trim() : createPostActionId();
    const name = String(src.name ?? '').trim() || '未命名动作脚本';
    const description = String(src.description ?? '').trim();
    const code = String(src.code ?? '');
    const trustedHash = typeof src.trustedHash === 'string' ? src.trustedHash.trim() : '';
    const codeHash = computeActionCodeHash(code);
    const trusted = Boolean(src.trusted) && trustedHash === codeHash && code.trim().length > 0;
    const updatedAtNum = Number(src.updatedAt);
    const updatedAt = Number.isFinite(updatedAtNum) && updatedAtNum > 0 ? updatedAtNum : 0;

    return {
        id,
        name,
        description,
        code,
        trusted,
        trustedHash: trusted ? codeHash : '',
        updatedAt,
    };
}

/**
 * 创建空白可复用后置动作脚本 Store
 * @returns {Object}
 */
export function createEmptyPostActionStore() {
    return {
        schemaVersion: POST_ACTION_STORE_VERSION,
        updatedAt: 0,
        actions: [],
    };
}

/**
 * 规范化整份独立后置动作脚本 Store
 * @param {*} raw
 * @returns {Object}
 */
export function normalizePostActionStore(raw) {
    if (!raw || typeof raw !== 'object') return createEmptyPostActionStore();
    const rawActions = Array.isArray(raw.actions) ? raw.actions : [];
    const actions = [];
    const seen = new Set();
    for (const item of rawActions) {
        const norm = normalizePostActionScript(item);
        if (seen.has(norm.id)) continue;
        seen.add(norm.id);
        actions.push(norm);
    }
    const updatedAtNum = Number(raw.updatedAt);
    return {
        schemaVersion: POST_ACTION_STORE_VERSION,
        updatedAt: Number.isFinite(updatedAtNum) && updatedAtNum > 0 ? updatedAtNum : 0,
        actions,
    };
}

/**
 * 严格校验某条脚本当前是否被用户信任且未被篡改
 * @param {*} action
 * @returns {boolean}
 */
export function isPostActionScriptTrusted(action) {
    if (!action || typeof action !== 'object') return false;
    const code = String(action.code ?? '');
    if (!code.trim()) return false;
    return action.trusted === true && action.trustedHash === computeActionCodeHash(code);
}

/**
 * 净化外部导入的后置动作脚本列表（强制清除信任态，防止第三方 JSON 直接执行代码）
 * @param {Array<Object>} rawList
 * @returns {Array<Object>}
 */
export function sanitizeImportedPostActions(rawList = []) {
    const list = Array.isArray(rawList) ? rawList : [];
    const out = [];
    const seen = new Set();
    for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const norm = normalizePostActionScript({
            ...item,
            trusted: false,
            trustedHash: '',
            updatedAt: Date.now(),
        });
        if (seen.has(norm.id)) {
            norm.id = createPostActionId();
        }
        seen.add(norm.id);
        out.push(norm);
    }
    return out;
}

/**
 * 纯函数：按 slotId 覆盖合并配图方案（保留未改槽位及全部已有图片；新增 slotId 自动追加）
 * @param {Object} targetPlan
 * @param {Object} sourcePlan
 * @param {{ defaultSize?: string }} [options]
 * @returns {{ plan: Object, updatedCount: number, addedCount: number }}
 */
export function mergeImagePlansBySlotIdCore(targetPlan, sourcePlan, { defaultSize = '832x1216' } = {}) {
    const normTarget = normalizeImagePlan(targetPlan || {}, { defaultSize });
    const normSource = normalizeImagePlan(sourcePlan || {}, { defaultSize });

    const nextSlots = normTarget.slots.map(s => JSON.parse(JSON.stringify(s)));
    const idxById = new Map();
    nextSlots.forEach((s, idx) => {
        if (s?.slotId) idxById.set(String(s.slotId).toLowerCase(), idx);
    });

    let updatedCount = 0;
    let addedCount = 0;
    let maxNum = 0;
    const usedIds = new Set(nextSlots.map(s => s?.slotId).filter(Boolean));
    for (const s of nextSlots) {
        const m = /^s(\d+)$/i.exec(String(s?.slotId || ''));
        if (m) maxNum = Math.max(maxNum, Number(m[1]));
    }

    for (const srcSlot of normSource.slots) {
        const key = String(srcSlot?.slotId || '').toLowerCase();
        if (key && idxById.has(key)) {
            const idx = idxById.get(key);
            const prev = nextSlots[idx];
            nextSlots[idx] = {
                ...JSON.parse(JSON.stringify(srcSlot)),
                slotId: prev.slotId,
                anchor: prev.anchor || srcSlot.anchor,
                images: Array.isArray(prev.images) ? prev.images : [],
                activeImageId: prev.activeImageId || '',
                ...(prev.migratedFrom ? { migratedFrom: { ...prev.migratedFrom } } : {}),
            };
            updatedCount += 1;
        } else {
            const copy = JSON.parse(JSON.stringify(srcSlot));
            let nextId = copy.slotId;
            if (!nextId || usedIds.has(nextId)) {
                do {
                    maxNum += 1;
                    nextId = `s${maxNum}`;
                } while (usedIds.has(nextId));
            }
            usedIds.add(nextId);
            copy.slotId = nextId;
            idxById.set(nextId.toLowerCase(), nextSlots.length);
            nextSlots.push(copy);
            addedCount += 1;
        }
    }

    const mergedPlan = normalizeImagePlan({
        ...normTarget,
        slots: nextSlots,
    }, { defaultSize });
    mergedPlan.text = serializeImagePlanToTags(mergedPlan);

    return {
        plan: mergedPlan,
        updatedCount,
        addedCount,
    };
}

/**
 * 纯函数：按 slotId 原地覆盖合并配音方案（保留匹配槽位的全部 audios[] 与 activeAudioId，新增 slotId 自动追加）。
 * 新旧语音共用同一份方案，不会出现新方案有旧语音而旧方案丢失新语音的分叉问题。
 * @param {Object} targetPlan
 * @param {Object} sourcePlan
 * @param {{ defaultLang?: string }} [options]
 * @returns {{ plan: Object, updatedCount: number, addedCount: number, preservedAudioSlotCount: number }}
 */
export function mergeVoicePlansBySlotIdCore(targetPlan, sourcePlan, { defaultLang = 'auto' } = {}) {
    const normTarget = normalizeVoicePlan(targetPlan || {}, { defaultLang });
    const normSource = normalizeVoicePlan(sourcePlan || {}, { defaultLang });

    const nextSlots = normTarget.slots.map(s => JSON.parse(JSON.stringify(s)));
    const idxById = new Map();
    nextSlots.forEach((s, idx) => {
        if (s?.slotId) idxById.set(String(s.slotId).toLowerCase(), idx);
    });

    let updatedCount = 0;
    let addedCount = 0;
    let preservedAudioSlotCount = 0;
    let maxNum = 0;
    const usedIds = new Set(nextSlots.map(s => s?.slotId).filter(Boolean));
    for (const s of nextSlots) {
        const m = /^v(\d+)$/i.exec(String(s?.slotId || ''));
        if (m) maxNum = Math.max(maxNum, Number(m[1]));
    }

    for (const srcSlot of normSource.slots) {
        const key = String(srcSlot?.slotId || '').toLowerCase();
        if (key && idxById.has(key)) {
            const idx = idxById.get(key);
            const prev = nextSlots[idx];
            const prevAudios = Array.isArray(prev.audios) ? prev.audios : [];
            if (prevAudios.length > 0) preservedAudioSlotCount += 1;
            const srcQuote = String(srcSlot?.anchor?.quote || '').trim();
            nextSlots[idx] = {
                slotId: prev.slotId,
                anchor: srcQuote ? JSON.parse(JSON.stringify(srcSlot.anchor)) : JSON.parse(JSON.stringify(prev.anchor)),
                utterance: JSON.parse(JSON.stringify(srcSlot.utterance || prev.utterance)),
                audios: prevAudios,
                activeAudioId: prev.activeAudioId || '',
            };
            updatedCount += 1;
        } else {
            const copy = JSON.parse(JSON.stringify(srcSlot));
            let nextId = copy.slotId;
            if (!nextId || usedIds.has(nextId)) {
                do {
                    maxNum += 1;
                    nextId = `v${maxNum}`;
                } while (usedIds.has(nextId));
            }
            usedIds.add(nextId);
            copy.slotId = nextId;
            copy.audios = [];
            copy.activeAudioId = '';
            idxById.set(nextId.toLowerCase(), nextSlots.length);
            nextSlots.push(copy);
            addedCount += 1;
        }
    }

    const mergedPlan = normalizeVoicePlan({
        ...normTarget,
        slots: nextSlots,
    }, { defaultLang });
    mergedPlan.text = serializeVoicePlanToTags(mergedPlan);

    return {
        plan: mergedPlan,
        updatedCount,
        addedCount,
        preservedAudioSlotCount,
    };
}

/**
 * 纯函数：将不重复的新配音槽位追加合并至现有方案（按 quote::speaker::text 去重）
 * @param {Object} targetPlan
 * @param {Object} sourcePlan
 * @param {{ defaultLang?: string, preserveSourceAudios?: boolean }} [options]
 * @returns {{ plan: Object, addedCount: number, skippedCount: number }}
 */
export function mergeVoicePlansAppendCore(targetPlan, sourcePlan, { defaultLang = 'auto', preserveSourceAudios = false } = {}) {
    const normTarget = normalizeVoicePlan(targetPlan || {}, { defaultLang });
    const normSource = normalizeVoicePlan(sourcePlan || {}, { defaultLang });

    const sigOf = (s) => `${String(s?.anchor?.quote || '').trim()}::${String(s?.utterance?.speakerRef?.name || '').trim()}::${String(s?.utterance?.text || '').trim()}`;
    const existingSigs = new Set(normTarget.slots.map(sigOf).filter(s => s !== '::::'));
    const nextSlots = normTarget.slots.map(s => JSON.parse(JSON.stringify(s)));
    const usedIds = new Set(nextSlots.map(s => s?.slotId).filter(Boolean));
    let maxNum = 0;
    for (const s of nextSlots) {
        const m = /^v(\d+)$/i.exec(String(s?.slotId || ''));
        if (m) maxNum = Math.max(maxNum, Number(m[1]));
    }

    let addedCount = 0;
    let skippedCount = 0;
    for (const srcSlot of normSource.slots) {
        const sig = sigOf(srcSlot);
        if (sig !== '::::' && existingSigs.has(sig)) {
            skippedCount += 1;
            continue;
        }
        const copy = JSON.parse(JSON.stringify(srcSlot));
        let nextId = copy.slotId;
        if (!nextId || usedIds.has(nextId)) {
            do {
                maxNum += 1;
                nextId = `v${maxNum}`;
            } while (usedIds.has(nextId));
        }
        usedIds.add(nextId);
        copy.slotId = nextId;
        if (!preserveSourceAudios) {
            copy.audios = [];
            copy.activeAudioId = '';
        }
        if (sig !== '::::') existingSigs.add(sig);
        nextSlots.push(copy);
        addedCount += 1;
    }

    const mergedPlan = normalizeVoicePlan({
        ...normTarget,
        slots: nextSlots,
    }, { defaultLang });
    mergedPlan.text = serializeVoicePlanToTags(mergedPlan);

    return {
        plan: mergedPlan,
        addedCount,
        skippedCount,
    };
}

/**
 * 纯函数：保留旧配音方案版本并新建关联方案，双方打上相同的 audioLinkGroupId 实现新旧语音双向共享。
 * @param {Object} targetPlan
 * @param {Object} sourcePlan
 * @param {{ defaultLang?: string, linkGroupId?: string }} [options]
 * @returns {{ updatedTargetPlan: Object, linkedNewPlan: Object, inheritedAudioSlotCount: number, linkGroupId: string }}
 */
export function buildLinkedVoicePlanPairCore(targetPlan, sourcePlan, { defaultLang = 'auto', linkGroupId = '' } = {}) {
    const normTarget = normalizeVoicePlan(targetPlan || {}, { defaultLang });
    const normSource = normalizeVoicePlan(sourcePlan || {}, { defaultLang });

    const groupId = String(linkGroupId || normTarget.audioLinkGroupId || '').trim()
        || `vlg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

    const targetBySlotId = new Map();
    for (const s of normTarget.slots) {
        const key = String(s?.slotId || '').trim().toLowerCase();
        if (key) targetBySlotId.set(key, s);
    }

    let inheritedAudioSlotCount = 0;
    const nextNewSlots = normSource.slots.map((srcSlot) => {
        const copy = JSON.parse(JSON.stringify(srcSlot));
        const key = String(copy.slotId || '').trim().toLowerCase();
        const prev = key ? targetBySlotId.get(key) : null;
        if (prev && Array.isArray(prev.audios) && prev.audios.length > 0) {
            copy.audios = JSON.parse(JSON.stringify(prev.audios));
            copy.activeAudioId = prev.activeAudioId || prev.audios[prev.audios.length - 1].audioId || '';
            inheritedAudioSlotCount += 1;
        }
        return copy;
    });

    const updatedTargetPlan = normalizeVoicePlan({
        ...normTarget,
        audioLinkGroupId: groupId,
    }, { defaultLang });
    updatedTargetPlan.text = serializeVoicePlanToTags(updatedTargetPlan);

    const linkedNewPlan = normalizeVoicePlan({
        ...normSource,
        slots: nextNewSlots,
        audioLinkGroupId: groupId,
    }, { defaultLang });
    linkedNewPlan.text = serializeVoicePlanToTags(linkedNewPlan);

    return {
        updatedTargetPlan,
        linkedNewPlan,
        inheritedAudioSlotCount,
        linkGroupId: groupId,
    };
}
