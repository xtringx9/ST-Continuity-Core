// src/services/voice/extraVoiceStore.js
// 番外版本内嵌 VoicePlanBucket（chat[mesId].ccore.generators[genName][outerSwipe].swipes[extraVersionId].voices）读写封装。
// 镜像 src/services/image/extraImageStore.js。

import configManager from '../../singleton/configManager.js';
import {
    readGeneratorVersion,
    writeGeneratorVersion,
} from '../../core/floorModuleStore.js';
import { normalizeVoiceSlot, createEmptyVoiceSlot, nextVoiceSlotId } from './voicePlanModel.js';
import { resolveEffectiveVoiceTargetLanguage } from '../../config/voiceConfigTemplate.js';
import voiceProfileStore from '../../singleton/voiceProfileStore.js';
import { serializeVoicePlanToTags } from './voicePlanParser.js';
import {
    getExtraVoicePlanIdsFromVersion,
    readExtraVoicePlanFromVersion,
    getActiveExtraVoicePlanFromVersion,
    writeExtraVoicePlanOnVersion,
    appendExtraVoicePlanOnVersion,
    setActiveExtraVoicePlanOnVersion,
    deleteExtraVoicePlanOnVersion,
} from './extraVoiceBucketCore.js';

export const EXTRA_VOICE_UPDATED_EVENT = 'ccore-extra-voice-updated';

function getDefaultLang() {
    const tl = resolveEffectiveVoiceTargetLanguage(
        configManager.getVoiceConfig(),
        voiceProfileStore.getCurrentBindingContext()?.cardKey,
    );
    return tl === 'same' ? 'auto' : tl;
}

function emitExtraVoiceUpdated(mesId, genName, outerSwipeId, extraVersionId) {
    try {
        window.dispatchEvent(new CustomEvent(EXTRA_VOICE_UPDATED_EVENT, {
            detail: { mesId, genName, outerSwipeId, extraVersionId },
        }));
    } catch { /* 忽略 */ }
}

/** 读取番外某版本的全部配音方案版本 id */
export function getExtraVoicePlanIds(mesId, genName, outerSwipeId, extraVersionId) {
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    return getExtraVoicePlanIdsFromVersion(ver);
}

/** 读取番外某版本指定配音方案 */
export function readExtraVoicePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId) {
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    if (!ver) return null;
    return readExtraVoicePlanFromVersion(ver, planSwipeId, { defaultLang: getDefaultLang() });
}

/** 读取番外某版本当前激活配音方案 */
export function getExtraActiveVoicePlan(mesId, genName, outerSwipeId, extraVersionId) {
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    if (!ver) return null;
    return getActiveExtraVoicePlanFromVersion(ver, { defaultLang: getDefaultLang() });
}

/** 保存番外配音方案（append 新增并激活，或 overwrite 覆盖当前激活配音方案） */
export function saveExtraVoicePlan(mesId, genName, outerSwipeId, extraVersionId, planObj, { mode = 'append' } = {}) {
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    if (!ver) return -1;
    const defaultLang = getDefaultLang();

    if (mode === 'overwrite') {
        const active = getActiveExtraVoicePlanFromVersion(ver, { defaultLang });
        if (active) {
            const nextVer = writeExtraVoicePlanOnVersion(ver, active.planSwipeId, planObj, { defaultLang });
            const ok = writeGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId, nextVer);
            if (ok) emitExtraVoiceUpdated(mesId, genName, outerSwipeId, extraVersionId);
            return ok ? active.planSwipeId : -1;
        }
    }

    const { versionObj, planSwipeId } = appendExtraVoicePlanOnVersion(ver, planObj, { defaultLang });
    const ok = writeGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId, versionObj);
    if (!ok) return -1;
    emitExtraVoiceUpdated(mesId, genName, outerSwipeId, extraVersionId);
    return planSwipeId;
}

/** 覆写番外指定 planSwipeId 的配音方案 */
export function writeExtraVoicePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, planObj) {
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    if (!ver) return false;
    const nextVer = writeExtraVoicePlanOnVersion(ver, planSwipeId, planObj, { defaultLang: getDefaultLang() });
    const ok = writeGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId, nextVer);
    if (ok) emitExtraVoiceUpdated(mesId, genName, outerSwipeId, extraVersionId);
    return ok;
}

/** 切换番外当前激活配音方案版本 */
export function setActiveExtraVoicePlanSwipe(mesId, genName, outerSwipeId, extraVersionId, planSwipeId) {
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    if (!ver) return false;
    const nextVer = setActiveExtraVoicePlanOnVersion(ver, planSwipeId);
    if (!nextVer) return false;
    const ok = writeGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId, nextVer);
    if (ok) emitExtraVoiceUpdated(mesId, genName, outerSwipeId, extraVersionId);
    return ok;
}

/** 删除番外指定配音方案版本 */
export function deleteExtraVoicePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId) {
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    if (!ver) return false;
    const { versionObj, deleted } = deleteExtraVoicePlanOnVersion(ver, planSwipeId);
    if (!deleted) return false;
    const ok = writeGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId, versionObj);
    if (ok) emitExtraVoiceUpdated(mesId, genName, outerSwipeId, extraVersionId);
    return ok;
}

/** 原子读-改-写更新番外配音方案中的单个槽位 */
export function updateExtraVoiceSlot(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, updater) {
    if (typeof updater !== 'function') return null;
    const defaultLang = getDefaultLang();
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    if (!ver) return null;
    const plan = readExtraVoicePlanFromVersion(ver, planSwipeId, { defaultLang });
    if (!plan) return null;

    const idx = plan.slots.findIndex(s => s && s.slotId === slotId);
    if (idx === -1) return null;

    const clonedSlot = JSON.parse(JSON.stringify(plan.slots[idx]));
    const updated = updater(clonedSlot, plan);
    if (updated === false) return null;

    const nextSlot = normalizeVoiceSlot(updated || clonedSlot, { index: idx, defaultLang });
    nextSlot.slotId = slotId;
    plan.slots[idx] = nextSlot;
    plan.text = serializeVoicePlanToTags(plan);

    const nextVer = writeExtraVoicePlanOnVersion(ver, planSwipeId, plan, { defaultLang });
    const ok = writeGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId, nextVer);
    if (!ok) return null;
    emitExtraVoiceUpdated(mesId, genName, outerSwipeId, extraVersionId);
    return { plan, slot: nextSlot };
}

/** 向番外配音槽位追加一条音频指针并设为激活 */
export function appendAudioToExtraVoiceSlot(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, audioRecord) {
    return updateExtraVoiceSlot(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, (slot) => {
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
    });
}

/** 切换番外配音槽位当前激活的音频版本 */
export function switchExtraVoiceSlotActiveAudio(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, directionOrId) {
    return updateExtraVoiceSlot(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, (slot) => {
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

/** 从番外配音槽位移除单条音频指针并自动切换 activeAudioId 至相邻版本 */
export function removeAudioFromExtraVoiceSlot(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, audioId) {
    let removedRecord = null;
    const res = updateExtraVoiceSlot(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, (slot) => {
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
    return { updated: Boolean(res), removedRecord };
}

/** 向番外配音方案新增一个槽位（若尚无方案则自动新建） */
export function addSlotToExtraVoicePlan(mesId, genName, outerSwipeId, extraVersionId, slotDraft = {}) {
    const defaultLang = getDefaultLang();
    const active = getExtraActiveVoicePlan(mesId, genName, outerSwipeId, extraVersionId);
    if (!active) {
        const slot = createEmptyVoiceSlot({
            slotId: 'v1',
            para: slotDraft.para ?? 0,
            quote: slotDraft.quote ?? '',
            at: slotDraft.at ?? 'after',
            lang: slotDraft.lang || defaultLang,
            speakerRef: slotDraft.speakerRef || null,
            text: slotDraft.text || '',
        });
        const plan = { text: serializeVoicePlanToTags({ slots: [slot] }), source: 'manual', createdAt: Date.now(), slots: [slot] };
        const planSwipeId = saveExtraVoicePlan(mesId, genName, outerSwipeId, extraVersionId, plan, { mode: 'append' });
        if (planSwipeId < 0) return null;
        return { planSwipeId, slot: plan.slots[0] };
    }
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    if (!ver) return null;
    const plan = readExtraVoicePlanFromVersion(ver, active.planSwipeId, { defaultLang });
    if (!plan) return null;
    const slotId = nextVoiceSlotId(plan.slots);
    const slot = createEmptyVoiceSlot({
        slotId,
        para: slotDraft.para ?? 0,
        quote: slotDraft.quote ?? '',
        at: slotDraft.at ?? 'after',
        lang: slotDraft.lang || defaultLang,
        speakerRef: slotDraft.speakerRef || null,
        text: slotDraft.text || '',
    });
    plan.slots.push(slot);
    plan.text = serializeVoicePlanToTags(plan);
    const nextVer = writeExtraVoicePlanOnVersion(ver, active.planSwipeId, plan, { defaultLang });
    const ok = writeGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId, nextVer);
    if (!ok) return null;
    emitExtraVoiceUpdated(mesId, genName, outerSwipeId, extraVersionId);
    return { planSwipeId: active.planSwipeId, slot };
}

/** 从番外配音方案删除指定槽位（删空时自动移除方案版本） */
export function removeSlotFromExtraVoicePlan(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId) {
    const defaultLang = getDefaultLang();
    const ver = readGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId);
    if (!ver) return { removed: false, deletedPlan: false };
    const plan = readExtraVoicePlanFromVersion(ver, planSwipeId, { defaultLang });
    if (!plan) return { removed: false, deletedPlan: false };
    const nextSlots = plan.slots.filter(s => s && s.slotId !== slotId);
    if (nextSlots.length === plan.slots.length) return { removed: false, deletedPlan: false };
    if (nextSlots.length === 0) {
        const deleted = deleteExtraVoicePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId);
        return { removed: deleted, deletedPlan: deleted };
    }
    plan.slots = nextSlots;
    plan.text = serializeVoicePlanToTags(plan);
    const nextVer = writeExtraVoicePlanOnVersion(ver, planSwipeId, plan, { defaultLang });
    const ok = writeGeneratorVersion(mesId, genName, outerSwipeId, extraVersionId, nextVer);
    if (ok) emitExtraVoiceUpdated(mesId, genName, outerSwipeId, extraVersionId);
    return { removed: ok, deletedPlan: false };
}
