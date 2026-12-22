// src/services/voice/extraVoiceService.js
// 番外配音单槽合成、运行时状态管理、磁盘音频清理（带共享引用保护）与顺序连播服务。

import { chat, getCurrentChatDetails } from '../../../../../../../script.js';
import configManager from '../../singleton/configManager.js';
import voiceProfileStore from '../../singleton/voiceProfileStore.js';
import voiceIndexStore from '../../singleton/voiceIndexStore.js';
import imageCharacterStore from '../../singleton/imageCharacterStore.js';
import { deleteAudio } from '../../shared/audioBridge.js';
import { splitPlainTextToParagraphs } from '../image/paragraphAnchor.js';
import { sortVoiceSlotsByReadingOrder } from './sentenceMatcherCore.js';
import { synthesizeAndSaveVoice } from './voiceProvider.js';
import {
    readExtraVoicePlanVersion,
    appendAudioToExtraVoiceSlot,
} from './extraVoiceStore.js';
import { countOtherChatAudioRefs } from './voicePlanParser.js';
import { isSlotVoiceConfigured } from './slotVoiceService.js';
import {
    playSlotAudio,
    stopPlayback,
    playExtraVoiceSequence,
    isExtraVoiceSequencePlaying,
} from './voicePlayer.js';
import { showToast } from '../../shared/Toast.js';
import { debugLog, errorLog, warnLog } from '../../utils/logger.js';
import externalChatStore from '../../singleton/externalChatStore.js';

export const EXTRA_VOICE_STATE_EVENT = 'ccore-extra-voice-state-changed';

const LOG_TAG = '[ExtraVoiceService]';
const extraSlotRuntimeStates = new Map();
const extraBatchStates = new Map();

function makeExtraBatchKey(chatKey, mesId, genName, outerSwipeId, extraVersionId, planSwipeId) {
    return `${chatKey}::${mesId}::${genName}::${outerSwipeId}::${extraVersionId}::${planSwipeId}`;
}

function getCurrentChatKey() {
    try {
        const d = getCurrentChatDetails();
        return `${d?.characterName || ''}::${d?.sessionName || ''}`;
    } catch {
        return 'unknown';
    }
}

function makeKey(chatKey, mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId) {
    return `${chatKey}::${mesId}::${genName}::${outerSwipeId}::${extraVersionId}::${planSwipeId}::${slotId}`;
}

function emitExtraVoiceState(detail) {
    try {
        window.dispatchEvent(new CustomEvent(EXTRA_VOICE_STATE_EVENT, { detail }));
    } catch { /* 忽略 */ }
}

export function getExtraVoiceSlotRuntimeState(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId) {
    const key = makeKey(getCurrentChatKey(), mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId);
    return extraSlotRuntimeStates.get(key) || { status: 'idle' };
}

export function abortExtraVoiceSlotSynthesis(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId) {
    const key = makeKey(getCurrentChatKey(), mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId);
    const state = extraSlotRuntimeStates.get(key);
    if (!state || state.status !== 'synthesizing' || !state.controller) return false;
    try {
        state.controller.abort();
        return true;
    } catch {
        return false;
    }
}

export { isExtraVoiceSequencePlaying };

export function stopExtraVoiceSequence() {
    stopPlayback();
    emitExtraVoiceState({ type: 'sequence-stop' });
}

/**
 * 构建番外连播的动态数据钩子：读最新方案、批量生成状态、生成状态事件订阅（边生成边连播等待）、
 * 以及「槽位是否已配声线」判定（用于把未生成的已配声线槽位纳入连播序列）。
 */
export function buildExtraVoiceSequenceHooks(mesId, genName, outerSwipeId, extraVersionId, planSwipeId) {
    return {
        readPlanFn: () => readExtraVoicePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId),
        getBatchStateFn: () => getExtraVoiceBatchState(mesId, genName, outerSwipeId, extraVersionId, planSwipeId),
        subscribeStateFn: (cb) => {
            const handler = (ev) => {
                const d = ev?.detail;
                if (!d || d.type === 'sequence-stop') return;
                if (Number(d.mesId) !== Number(mesId)) return;
                if (String(d.genName || '') !== String(genName || '')) return;
                if (String(d.outerSwipeId ?? '') !== String(outerSwipeId ?? '')) return;
                if (String(d.extraVersionId ?? '') !== String(extraVersionId ?? '')) return;
                if (d.planSwipeId !== undefined && d.planSwipeId !== null && Number(d.planSwipeId) !== Number(planSwipeId)) return;
                cb();
            };
            window.addEventListener(EXTRA_VOICE_STATE_EVENT, handler);
            return () => window.removeEventListener(EXTRA_VOICE_STATE_EVENT, handler);
        },
        isSlotConfiguredFn: (slot) => isSlotVoiceConfigured(slot, configManager.getVoiceConfig()),
        getSlotStateFn: (slotId) => getExtraVoiceSlotRuntimeState(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId),
    };
}

export function playExtraVoicePlanSequence(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, { sourceText = '', viewport = null, startSlotId = '' } = {}) {
    return playExtraVoiceSequence({
        mesId,
        genName,
        outerSwipeId,
        extraVersionId,
        planSwipeId,
        sourceText,
        viewport,
        startSlotId,
        ...buildExtraVoiceSequenceHooks(mesId, genName, outerSwipeId, extraVersionId, planSwipeId),
    });
}

export function getExtraVoiceBatchState(mesId, genName, outerSwipeId, extraVersionId, planSwipeId) {
    const key = makeExtraBatchKey(getCurrentChatKey(), mesId, genName, outerSwipeId, extraVersionId, planSwipeId);
    const b = extraBatchStates.get(key);
    return b ? { running: true, done: b.done, total: b.total, currentSlotId: b.currentSlotId } : null;
}

export function abortExtraVoiceBatch(mesId, genName, outerSwipeId, extraVersionId, planSwipeId) {
    const key = makeExtraBatchKey(getCurrentChatKey(), mesId, genName, outerSwipeId, extraVersionId, planSwipeId);
    const batch = extraBatchStates.get(key);
    if (!batch) return false;
    batch.aborted = true;
    if (batch.currentSlotId) {
        abortExtraVoiceSlotSynthesis(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, batch.currentSlotId);
    }
    emitExtraVoiceState({ mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId: batch.currentSlotId || '', status: 'idle', batch: true });
    return true;
}

export async function synthesizeEmptyExtraVoiceSlots(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, { sourceText = '' } = {}) {
    const originChatKey = getCurrentChatKey();
    const batchKey = makeExtraBatchKey(originChatKey, mesId, genName, outerSwipeId, extraVersionId, planSwipeId);
    if (extraBatchStates.has(batchKey)) {
        showToast('当前番外正在排队生成配音…', 'info');
        return { ok: false, error: '正在排队生成配音' };
    }

    await Promise.all([
        voiceProfileStore.ready().catch(() => {}),
        imageCharacterStore.ready().catch(() => {}),
    ]);

    const plan = readExtraVoicePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId);
    const voiceCfg = configManager.getVoiceConfig();
    const orderedSlots = sortVoiceSlotsByReadingOrder(
        Array.isArray(plan?.slots) ? plan.slots : [],
        splitPlainTextToParagraphs(String(sourceText || '')),
    );
    const targetSlotIds = orderedSlots
        .filter(s => s && s.slotId && (!Array.isArray(s.audios) || s.audios.length === 0))
        .filter(s => isSlotVoiceConfigured(s, voiceCfg))
        .filter(s => getExtraVoiceSlotRuntimeState(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, s.slotId)?.status !== 'synthesizing')
        .map(s => s.slotId);

    if (targetSlotIds.length === 0) {
        showToast('当前番外没有待合成的已配声线槽位', 'info');
        return { ok: true, generated: 0, failed: 0, total: 0 };
    }

    const batch = { done: 0, total: targetSlotIds.length, aborted: false, currentSlotId: '' };
    extraBatchStates.set(batchKey, batch);
    emitExtraVoiceState({ mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId: '', status: 'synthesizing', batch: true });

    let generated = 0;
    let failed = 0;
    try {
        for (const sid of targetSlotIds) {
            if (batch.aborted || getCurrentChatKey() !== originChatKey) break;
            batch.currentSlotId = sid;
            emitExtraVoiceState({ mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId: sid, status: 'synthesizing', batch: true });
            const res = await synthesizeExtraSlotVoice(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, sid, { autoPlay: false });
            batch.done += 1;
            if (res?.ok) generated += 1;
            else if (!res?.aborted && !res?.skipped) failed += 1;
            if (res?.aborted) {
                batch.aborted = true;
                break;
            }
        }
        if (batch.aborted) {
            showToast(`已停止番外排队配音（已完成 ${generated}/${batch.total}）`, 'info');
        } else if (failed > 0) {
            showToast(`番外排队配音完成：成功 ${generated} 句，失败 ${failed} 句`, 'warning');
        } else {
            showToast(`番外排队配音完成：共生成 ${generated} 句`, 'success');
        }
        return { ok: true, generated, failed, total: batch.total, aborted: batch.aborted };
    } finally {
        extraBatchStates.delete(batchKey);
        emitExtraVoiceState({ mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId: '', status: 'idle', batch: true });
    }
}

export async function synthesizeExtraSlotVoice(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, { autoPlay = true } = {}) {
    const originChatKey = getCurrentChatKey();
    const key = makeKey(originChatKey, mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId);
    if (extraSlotRuntimeStates.get(key)?.status === 'synthesizing') {
        showToast('该句正在合成中…', 'info');
        return { ok: false, error: '正在合成中' };
    }

    const plan = readExtraVoicePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId);
    const slot = plan?.slots?.find(s => s && s.slotId === slotId);
    if (!slot) {
        const msg = `未找到番外配音槽位 (${slotId})`;
        showToast(msg, 'error');
        return { ok: false, error: msg };
    }
    if (!String(slot.utterance?.text || '').trim()) {
        const msg = '该槽位台词为空，请先编辑台词';
        extraSlotRuntimeStates.set(key, { status: 'skipped', error: msg });
        emitExtraVoiceState({ mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, status: 'skipped', error: msg });
        showToast(msg, 'warning');
        return { ok: false, skipped: true, error: msg };
    }

    await Promise.all([
        voiceProfileStore.ready().catch(() => {}),
        imageCharacterStore.ready().catch(() => {}),
    ]);

    const voiceCfg = configManager.getVoiceConfig();
    const utt = slot.utterance || {};
    const provider = String(utt.providerOverride || voiceCfg?.provider || 'fish').trim().toLowerCase();
    const voiceProfile = voiceProfileStore.resolveConfiguredVoiceForRef(utt.speakerRef, provider);
    if (!voiceProfile) {
        const speakerLabel = utt.speakerRef?.name || '未指定角色';
        const msg = `「${speakerLabel}」未在角色库配置 ${provider} 声线，已阻止调用 TTS`;
        extraSlotRuntimeStates.set(key, { status: 'skipped', error: msg });
        emitExtraVoiceState({ mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, status: 'skipped', error: msg });
        showToast(msg, 'warning');
        return { ok: false, skipped: true, error: msg };
    }

    const controller = new AbortController();
    extraSlotRuntimeStates.set(key, { status: 'synthesizing', controller });
    emitExtraVoiceState({ mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, status: 'synthesizing' });

    try {
        const saved = await synthesizeAndSaveVoice({
            text: utt.text,
            emotion: utt.emotion || 'neutral',
            tags: Array.isArray(utt.tags) ? utt.tags : [],
            lang: utt.lang || 'auto',
            speed: utt.speed ?? 1.0,
            provider,
            voiceProfile,
            signal: controller.signal,
            strictVoiceBinding: true,
            sourceLabel: `番外配音 · ${genName} · ${utt.speakerRef?.name || slotId}`,
        });

        const savedRefId = String(saved.referenceId || '').trim();
        const savedModel = String(saved.model || '').trim();
        const savedVoiceId = String(voiceProfile?.id || '').trim();
        const audioRecord = {
            audioId: saved.audioId,
            path: saved.path,
            format: saved.format,
            durationMs: saved.durationMs || 0,
            provider: saved.provider || provider,
            createdAt: Date.now(),
            ...(savedRefId ? { referenceId: savedRefId } : {}),
            ...(savedModel ? { model: savedModel } : {}),
            ...(savedVoiceId ? { voiceId: savedVoiceId } : {}),
        };

        appendAudioToExtraVoiceSlot(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, audioRecord);

        voiceIndexStore.recordSynthesizedAudio({
            path: audioRecord.path,
            audioId: audioRecord.audioId,
            format: audioRecord.format,
            durationMs: audioRecord.durationMs,
            provider: audioRecord.provider,
            voiceId: savedVoiceId,
            voiceName: utt.speakerRef?.name || voiceProfile.name || '',
            charId: String(voiceProfile?.charId || '').trim(),
            referenceId: savedRefId,
            model: savedModel,
            textPreview: String(utt.text || '').slice(0, 120),
            createdAt: audioRecord.createdAt,
        }, {
            mesId,
            outerSwipeId,
            planSwipeId,
            slotId,
            extraGenName: genName,
            extraVersionId,
        }).catch(() => {});

        extraSlotRuntimeStates.delete(key);
        emitExtraVoiceState({ mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, status: 'idle', audioRecord });

        if (autoPlay && getCurrentChatKey() === originChatKey) {
            await playSlotAudio({
                mesId,
                outerSwipeId,
                planSwipeId,
                slotId,
                audio: audioRecord,
                extraGenName: genName,
                extraVersionId,
            });
        }
        return { ok: true, audioRecord };
    } catch (err) {
        if (err?.name === 'AbortError') {
            extraSlotRuntimeStates.delete(key);
            emitExtraVoiceState({ mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, status: 'idle' });
            return { ok: false, aborted: true };
        }
        const msg = err?.message || String(err);
        errorLog(LOG_TAG, `番外合成失败 (${slotId}):`, err);
        extraSlotRuntimeStates.set(key, { status: 'error', error: msg });
        emitExtraVoiceState({ mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, status: 'error', error: msg });
        showToast(`番外配音合成失败：${msg}`, 'error');
        return { ok: false, error: msg };
    }
}

export async function deleteExtraPlanDiskAudios(slots = [], excludeScope = {}) {
    const list = Array.isArray(slots) ? slots : [];
    const seen = new Set();
    let deleted = 0;
    let skippedShared = 0;
    for (const slot of list) {
        for (const audio of (Array.isArray(slot?.audios) ? slot.audios : [])) {
            const p = String(audio?.path || '').trim();
            if (!p || seen.has(p)) continue;
            seen.add(p);
            const otherChatRefs = countOtherChatAudioRefs(externalChatStore.getHydratedCurrentChatMessages(), p, excludeScope);
            const otherIdxRefs = voiceIndexStore.countOtherVoiceRefs(p, excludeScope);
            if (otherChatRefs > 0 || otherIdxRefs > 0) {
                skippedShared += 1;
                warnLog(LOG_TAG, `跳过删除仍被共享引用的音频: ${p}`);
                continue;
            }
            try {
                await deleteAudio(p);
                deleted += 1;
                await voiceIndexStore.deleteIndexEntry(p).catch(() => {});
            } catch (err) {
                debugLog(LOG_TAG, `删除音频失败: ${p}`, err);
            }
        }
    }
    return { deleted, skippedShared };
}
