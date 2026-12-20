// src/services/voice/voicePlanStore.js
// 基于 floorModuleStore (generators.voices) 的正文配音方案存取与原子槽位更新封装。
// 完全镜像 src/services/image/imagePlanStore.js。

import { chat } from '../../../../../../../script.js';
import configManager from '../../singleton/configManager.js';
import voiceProfileStore from '../../singleton/voiceProfileStore.js';
import { resolveEffectiveVoiceTargetLanguage } from '../../config/voiceConfigTemplate.js';
import {
    VOICE_GEN_NAME,
    readGeneratorVersion,
    writeGeneratorVersion,
    appendGeneratorVersion,
    deleteGeneratorContent,
    getActiveGeneratorSwipe,
    setActiveGeneratorSwipe,
    getGeneratorVersionIds,
} from '../../core/floorModuleStore.js';
import {
    normalizeVoicePlan,
    normalizeVoiceSlot,
    createEmptyVoiceSlot,
    nextVoiceSlotId,
} from './voicePlanModel.js';
import { serializeVoicePlanToTags } from './voicePlanParser.js';

function getDefaultLang() {
    const tl = resolveEffectiveVoiceTargetLanguage(
        configManager.getVoiceConfig(),
        voiceProfileStore.getCurrentBindingContext()?.cardKey,
    );
    return tl === 'same' ? 'auto' : tl;
}

export function getOuterSwipeId(mesId) {
    return chat?.[mesId]?.swipe_id ?? 0;
}

export function readVoicePlanVersion(mesId, outerSwipeId, planSwipeId) {
    const raw = readGeneratorVersion(mesId, VOICE_GEN_NAME, outerSwipeId, planSwipeId);
    if (!raw) return null;
    return normalizeVoicePlan(raw, { defaultLang: getDefaultLang() });
}

export function getActiveVoicePlan(mesId, outerSwipeId = getOuterSwipeId(mesId)) {
    const planIds = getGeneratorVersionIds(mesId, VOICE_GEN_NAME, outerSwipeId);
    if (planIds.length === 0) return null;

    let planSwipeId = getActiveGeneratorSwipe(mesId, VOICE_GEN_NAME, outerSwipeId);
    if (!planIds.includes(planSwipeId)) {
        planSwipeId = planIds[planIds.length - 1];
    }
    const plan = readVoicePlanVersion(mesId, outerSwipeId, planSwipeId);
    if (!plan) return null;

    return {
        plan,
        outerSwipeId,
        planSwipeId,
        planIds,
    };
}

export function saveVoicePlan(mesId, outerSwipeId, planObj, { mode = 'append' } = {}) {
    const normalized = normalizeVoicePlan(planObj, { defaultLang: getDefaultLang() });
    if (mode === 'overwrite') {
        const planIds = getGeneratorVersionIds(mesId, VOICE_GEN_NAME, outerSwipeId);
        if (planIds.length > 0) {
            const active = getActiveGeneratorSwipe(mesId, VOICE_GEN_NAME, outerSwipeId);
            const targetId = planIds.includes(active) ? active : planIds[planIds.length - 1];
            const ok = writeGeneratorVersion(mesId, VOICE_GEN_NAME, outerSwipeId, targetId, normalized);
            return ok ? targetId : -1;
        }
    }
    return appendGeneratorVersion(mesId, VOICE_GEN_NAME, outerSwipeId, normalized);
}

export function writeVoicePlanVersion(mesId, outerSwipeId, planSwipeId, planObj) {
    const normalized = normalizeVoicePlan(planObj, { defaultLang: getDefaultLang() });
    if (!normalized.text && normalized.slots.length > 0) {
        normalized.text = serializeVoicePlanToTags(normalized);
    }
    return writeGeneratorVersion(mesId, VOICE_GEN_NAME, outerSwipeId, planSwipeId, normalized);
}

export function createEmptyVoicePlanVersion(mesId, outerSwipeId = getOuterSwipeId(mesId)) {
    const plan = normalizeVoicePlan({
        text: '',
        source: 'manual',
        createdAt: Date.now(),
        slots: [],
    }, { defaultLang: getDefaultLang() });
    return appendGeneratorVersion(mesId, VOICE_GEN_NAME, outerSwipeId, plan);
}

export function setActiveVoicePlan(mesId, outerSwipeId, planSwipeId) {
    return setActiveGeneratorSwipe(mesId, VOICE_GEN_NAME, outerSwipeId, planSwipeId);
}

export function deleteVoicePlan(mesId, outerSwipeId, planSwipeId) {
    return deleteGeneratorContent(mesId, VOICE_GEN_NAME, outerSwipeId, planSwipeId);
}

export function addSlotToPlanVersion(mesId, outerSwipeId, planSwipeId, slotDraft = {}) {
    const existing = readVoicePlanVersion(mesId, outerSwipeId, planSwipeId);
    if (!existing) return null;

    const defaultLang = getDefaultLang();
    const nextPlan = normalizeVoicePlan(JSON.parse(JSON.stringify(existing)), { defaultLang });
    const newId = nextVoiceSlotId(nextPlan.slots);
    const slot = createEmptyVoiceSlot({
        slotId: newId,
        para: slotDraft.para ?? 0,
        quote: slotDraft.quote || '',
        at: slotDraft.at || 'after',
        lang: slotDraft.lang || defaultLang,
        speakerRef: slotDraft.speakerRef || null,
        text: slotDraft.text || '',
    });
    if (slotDraft.utterance && typeof slotDraft.utterance === 'object') {
        slot.utterance = normalizeVoiceSlot({ ...slot, utterance: slotDraft.utterance }, { defaultLang }).utterance;
    }
    nextPlan.slots.push(slot);
    nextPlan.text = serializeVoicePlanToTags(nextPlan);
    const ok = writeGeneratorVersion(mesId, VOICE_GEN_NAME, outerSwipeId, planSwipeId, nextPlan);
    if (!ok) return null;
    return { planSwipeId: Number(planSwipeId), slot: nextPlan.slots[nextPlan.slots.length - 1] };
}

export function addSlotToActivePlan(mesId, outerSwipeId = getOuterSwipeId(mesId), slotDraft = {}) {
    const defaultLang = getDefaultLang();
    const active = getActiveVoicePlan(mesId, outerSwipeId);

    if (!active) {
        const slot = createEmptyVoiceSlot({
            slotId: 'v1',
            para: slotDraft.para ?? 0,
            quote: slotDraft.quote || '',
            at: slotDraft.at || 'after',
            lang: slotDraft.lang || defaultLang,
            speakerRef: slotDraft.speakerRef || null,
            text: slotDraft.text || '',
        });
        if (slotDraft.utterance && typeof slotDraft.utterance === 'object') {
            slot.utterance = normalizeVoiceSlot({ ...slot, utterance: slotDraft.utterance }, { defaultLang }).utterance;
        }
        const plan = normalizeVoicePlan({
            text: '',
            source: 'manual',
            createdAt: Date.now(),
            slots: [slot],
        }, { defaultLang });
        plan.text = serializeVoicePlanToTags(plan);
        const planSwipeId = appendGeneratorVersion(mesId, VOICE_GEN_NAME, outerSwipeId, plan);
        if (planSwipeId < 0) return null;
        return { planSwipeId, slot: plan.slots[0] };
    }

    return addSlotToPlanVersion(mesId, outerSwipeId, active.planSwipeId, slotDraft);
}

/**
 * 原子读-改-写更新指定配音方案中的单个槽位
 */
export function updateSlotInPlan(mesId, outerSwipeId, planSwipeId, slotId, updater) {
    if (typeof updater !== 'function') return null;
    const plan = readVoicePlanVersion(mesId, outerSwipeId, planSwipeId);
    if (!plan) return null;

    const idx = plan.slots.findIndex(s => s && s.slotId === slotId);
    if (idx === -1) return null;

    const defaultLang = getDefaultLang();
    const clonedSlot = JSON.parse(JSON.stringify(plan.slots[idx]));
    const updated = updater(clonedSlot, plan);
    if (updated === false) return null;

    const nextSlot = normalizeVoiceSlot(updated || clonedSlot, { index: idx, defaultLang });
    nextSlot.slotId = slotId;
    plan.slots[idx] = nextSlot;
    plan.text = serializeVoicePlanToTags(plan);

    const ok = writeGeneratorVersion(mesId, VOICE_GEN_NAME, outerSwipeId, planSwipeId, plan);
    if (!ok) return null;
    return { plan, slot: nextSlot };
}

export function removeSlotFromPlan(mesId, outerSwipeId, planSwipeId, slotId) {
    const plan = readVoicePlanVersion(mesId, outerSwipeId, planSwipeId);
    if (!plan) return { removed: false, deletedPlan: false };

    const nextSlots = plan.slots.filter(s => s && s.slotId !== slotId);
    if (nextSlots.length === plan.slots.length) {
        return { removed: false, deletedPlan: false };
    }

    if (nextSlots.length === 0) {
        const deleted = deleteGeneratorContent(mesId, VOICE_GEN_NAME, outerSwipeId, planSwipeId);
        return { removed: deleted, deletedPlan: deleted };
    }

    plan.slots = nextSlots;
    plan.text = serializeVoicePlanToTags(plan);
    const ok = writeGeneratorVersion(mesId, VOICE_GEN_NAME, outerSwipeId, planSwipeId, plan);
    return { removed: ok, deletedPlan: false };
}

/**
 * 向槽位追加一条新音频指针并设其为当前激活音频
 */
export function appendAudioToSlot(mesId, outerSwipeId, planSwipeId, slotId, audioRecord) {
    const appendIntoSlot = (slot) => {
        const list = Array.isArray(slot.audios) ? slot.audios : [];
        if (!list.some(a => a.audioId === audioRecord.audioId)) {
            list.push({
                audioId: audioRecord.audioId,
                path: audioRecord.path,
                format: audioRecord.format || 'mp3',
                durationMs: Number.isFinite(Number(audioRecord.durationMs)) ? Math.round(Number(audioRecord.durationMs)) : 0,
                provider: audioRecord.provider || 'fish',
                createdAt: audioRecord.createdAt || Date.now(),
            });
        }
        slot.audios = list;
        slot.activeAudioId = audioRecord.audioId;
        return slot;
    };

    const res = updateSlotInPlan(mesId, outerSwipeId, planSwipeId, slotId, appendIntoSlot);
    const linkGroupId = res?.plan?.audioLinkGroupId;
    if (linkGroupId) {
        const planIds = getGeneratorVersionIds(mesId, VOICE_GEN_NAME, outerSwipeId);
        for (const sid of planIds) {
            if (sid === planSwipeId) continue;
            const sibling = readVoicePlanVersion(mesId, outerSwipeId, sid);
            if (!sibling || sibling.audioLinkGroupId !== linkGroupId) continue;
            if (!sibling.slots.some(s => s && s.slotId === slotId)) continue;
            updateSlotInPlan(mesId, outerSwipeId, sid, slotId, appendIntoSlot);
        }
    }
    return res;
}

/**
 * 切换槽位当前激活的音频版本（传 -1/1 相对切换，或传字符串 audioId 精确切换）
 */
export function switchSlotActiveAudio(mesId, outerSwipeId, planSwipeId, slotId, directionOrId) {
    return updateSlotInPlan(mesId, outerSwipeId, planSwipeId, slotId, (slot) => {
        const audios = Array.isArray(slot.audios) ? slot.audios : [];
        if (audios.length === 0) return false;

        if (typeof directionOrId === 'string') {
            if (!audios.some(a => a.audioId === directionOrId)) return false;
            if (slot.activeAudioId === directionOrId) return false;
            slot.activeAudioId = directionOrId;
            return slot;
        }

        if (audios.length <= 1) return false;
        const dir = Number(directionOrId) >= 0 ? 1 : -1;
        const curIdx = Math.max(0, audios.findIndex(a => a.audioId === slot.activeAudioId));
        const nextIdx = (curIdx + dir + audios.length) % audios.length;
        const nextId = audios[nextIdx]?.audioId;
        if (!nextId || nextId === slot.activeAudioId) return false;
        slot.activeAudioId = nextId;
        return slot;
    });
}

/**
 * 从槽位中移除单条音频指针并自动切换 activeAudioId 至相邻版本
 */
export function removeAudioFromSlot(mesId, outerSwipeId, planSwipeId, slotId, audioId) {
    let removedRecord = null;
    const res = updateSlotInPlan(mesId, outerSwipeId, planSwipeId, slotId, (slot) => {
        const audios = Array.isArray(slot.audios) ? slot.audios : [];
        const idx = audios.findIndex(a => a.audioId === audioId);
        if (idx === -1) return false;
        removedRecord = audios[idx];
        const nextAudios = audios.filter(a => a.audioId !== audioId);
        slot.audios = nextAudios;
        if (nextAudios.length === 0) {
            slot.activeAudioId = '';
        } else if (slot.activeAudioId === audioId) {
            slot.activeAudioId = nextAudios[Math.min(idx, nextAudios.length - 1)].audioId;
        }
        return slot;
    });
    return {
        updated: !!res,
        removedRecord,
    };
}
