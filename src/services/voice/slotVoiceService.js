// src/services/voice/slotVoiceService.js
// 单槽语音合成、重读、批量按序合成、运行时状态管理与带共享引用守护的磁盘音频删除服务。

import { chat, getCurrentChatDetails } from '../../../../../../../script.js';
import configManager from '../../singleton/configManager.js';
import voiceProfileStore from '../../singleton/voiceProfileStore.js';
import voiceIndexStore from '../../singleton/voiceIndexStore.js';
import imageCharacterStore from '../../singleton/imageCharacterStore.js';
import { deleteAudio } from '../../shared/audioBridge.js';
import { extractDomParagraphs, splitPlainTextToParagraphs } from '../image/paragraphAnchor.js';
import { sortVoiceSlotsByReadingOrder } from './sentenceMatcherCore.js';
import { synthesizeAndSaveVoice } from './voiceProvider.js';
import {
    readVoicePlanVersion,
    appendAudioToSlot,
    removeAudioFromSlot,
} from './voicePlanStore.js';
import { countOtherChatAudioRefs } from './voicePlanParser.js';
import {
    getPlaybackState,
    playSlotAudio,
    playFloorSequence,
    stopPlayback,
    registerVoiceSlotSynthesizer,
} from './voicePlayer.js';
import { showToast } from '../../shared/Toast.js';
import { debugLog, errorLog, warnLog } from '../../utils/logger.js';
import externalChatStore from '../../singleton/externalChatStore.js';

export const VOICE_SLOT_STATE_EVENT = 'ccore-voice-slot-state-changed';

const LOG_TAG = '[SlotVoiceService]';
const slotRuntimeStates = new Map();
const floorBatchStates = new Map();

function makeFloorBatchKey(chatKey, mesId, outerSwipeId, planSwipeId) {
    return `${chatKey}::${mesId}::${outerSwipeId}::${planSwipeId}`;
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
        window.dispatchEvent(new CustomEvent(VOICE_SLOT_STATE_EVENT, { detail }));
    } catch { /* 忽略 */ }
}

export function getVoiceSlotRuntimeState(mesId, outerSwipeId, planSwipeId, slotId) {
    const key = makeSlotRuntimeKey(getCurrentChatKey(), mesId, outerSwipeId, planSwipeId, slotId);
    return slotRuntimeStates.get(key) || { status: 'idle' };
}

export function abortVoiceSlotSynthesis(mesId, outerSwipeId, planSwipeId, slotId) {
    const key = makeSlotRuntimeKey(getCurrentChatKey(), mesId, outerSwipeId, planSwipeId, slotId);
    const state = slotRuntimeStates.get(key);
    if (!state || state.status !== 'synthesizing' || !state.controller) return false;
    try {
        state.controller.abort();
        return true;
    } catch {
        return false;
    }
}

/**
 * 判断槽位对应角色是否已在角色库中配置好可调用 TTS 的声线
 * @param {Object|null} slot
 * @param {Object|null} [voiceConfig=null]
 * @returns {boolean}
 */
export function isSlotVoiceConfigured(slot, voiceConfig = null) {
    if (!slot || typeof slot !== 'object') return false;
    const utt = slot.utterance || {};
    const speakerRef = utt.speakerRef;
    if (!speakerRef || (!speakerRef.voiceId && !speakerRef.name)) return false;
    const cfg = voiceConfig || configManager.getVoiceConfig();
    const provider = String(utt.providerOverride || cfg?.provider || 'fish').trim().toLowerCase();
    return Boolean(voiceProfileStore.resolveConfiguredVoiceForRef(speakerRef, provider));
}

/**
 * 为指定槽位合成一条新音频（追加到 slot.audios[] 并设 activeAudioId；可选立即播放）。
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @param {number|string} planSwipeId
 * @param {string} slotId
 * @param {{ autoPlay?: boolean, silentSkip?: boolean }} [options]
 * @returns {Promise<{ ok: boolean, aborted?: boolean, skipped?: boolean, audioRecord?: Object, error?: string }>}
 */
export async function synthesizeSlotVoice(mesId, outerSwipeId, planSwipeId, slotId, { autoPlay = true, silentSkip = false } = {}) {
    const originChatKey = getCurrentChatKey();
    const key = makeSlotRuntimeKey(originChatKey, mesId, outerSwipeId, planSwipeId, slotId);
    const existing = slotRuntimeStates.get(key);
    if (existing?.status === 'synthesizing') {
        showToast('该句正在合成中…', 'info');
        return { ok: false, error: '正在合成中' };
    }

    const plan = readVoicePlanVersion(mesId, outerSwipeId, planSwipeId);
    const slot = plan?.slots?.find(s => s && s.slotId === slotId);
    if (!slot) {
        const msg = `未找到配音槽位 (${slotId})`;
        showToast(msg, 'error');
        return { ok: false, error: msg };
    }
    if (!String(slot.utterance?.text || '').trim()) {
        const msg = '该槽位台词为空，请先编辑台词';
        showToast(msg, 'warning');
        return { ok: false, error: msg };
    }

    await Promise.all([
        voiceProfileStore.ready().catch(() => {}),
        imageCharacterStore.ready().catch(() => {}),
    ]);

    const voiceCfg = configManager.getVoiceConfig();
    const preUtt = slot.utterance || {};
    const preProvider = String(preUtt.providerOverride || voiceCfg?.provider || 'fish').trim().toLowerCase();
    const preProfile = voiceProfileStore.resolveConfiguredVoiceForRef(preUtt.speakerRef, preProvider);
    if (!preProfile) {
        if (!silentSkip) {
            showToast(`「${preUtt.speakerRef?.name || '未知角色'}」未在角色库配置声线，已跳过合成`, 'warning');
        }
        return { ok: false, skipped: true, error: '未配置声线' };
    }

    const controller = new AbortController();
    slotRuntimeStates.set(key, {
        status: 'synthesizing',
        controller,
        startedAt: Date.now(),
    });
    emitSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId, status: 'synthesizing' });

    try {
        const latestPlan = readVoicePlanVersion(mesId, outerSwipeId, planSwipeId);
        const latestSlot = latestPlan?.slots?.find(s => s && s.slotId === slotId);
        if (!latestSlot) {
            throw new Error('配音方案或槽位已被删除');
        }

        const utt = latestSlot.utterance || {};
        const latestCfg = configManager.getVoiceConfig();
        const provider = String(utt.providerOverride || latestCfg?.provider || 'fish').trim().toLowerCase();
        const voiceProfile = voiceProfileStore.resolveConfiguredVoiceForRef(utt.speakerRef, provider);
        if (!voiceProfile) {
            slotRuntimeStates.delete(key);
            emitSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId, status: 'idle' });
            if (!silentSkip) {
                showToast(`「${utt.speakerRef?.name || '未知角色'}」未在角色库配置声线，已跳过合成`, 'warning');
            }
            return { ok: false, skipped: true, error: '未配置声线' };
        }
        debugLog(LOG_TAG, '开始合成槽位', { mesId, slotId, speaker: utt.speakerRef?.name || '(默认)', lang: utt.lang });

        const saved = await synthesizeAndSaveVoice(
            {
                text: utt.text,
                speakerRef: utt.speakerRef,
                voiceProfile,
                emotion: utt.emotion,
                tags: utt.tags,
                speed: utt.speed,
                lang: utt.lang,
                providerOverride: utt.providerOverride || '',
            },
            {
                voiceConfig: latestCfg,
                strictVoiceBinding: true,
                signal: controller.signal,
                recordMeta: {
                    mesId,
                    swipeId: outerSwipeId,
                    sourceLabel: utt.speakerRef?.name ? `槽位配音 · ${utt.speakerRef.name}` : `槽位配音 · ${slotId}`,
                },
            },
        );

        const savedRefId = String(saved.referenceId || '').trim();
        const savedModel = String(saved.model || '').trim();
        const savedVoiceId = String(voiceProfile?.id || '').trim();
        const audioRecord = {
            audioId: saved.audioId,
            path: saved.path,
            format: saved.format,
            durationMs: saved.durationMs || 0,
            provider: saved.provider || 'fish',
            createdAt: saved.createdAt || Date.now(),
            ...(savedRefId ? { referenceId: savedRefId } : {}),
            ...(savedModel ? { model: savedModel } : {}),
            ...(savedVoiceId ? { voiceId: savedVoiceId } : {}),
        };

        if (getCurrentChatKey() !== originChatKey) {
            warnLog(LOG_TAG, '合成期间聊天已切换，跳过写回楼层指针', { originChatKey, mesId, slotId });
            slotRuntimeStates.delete(key);
            emitSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId, status: 'idle' });
            showToast('音频已合成存盘，但当前聊天已切换，未写回原楼层', 'warning');
            return { ok: false, error: '聊天已切换' };
        }

        const written = appendAudioToSlot(mesId, outerSwipeId, planSwipeId, slotId, audioRecord);
        if (!written) {
            throw new Error('写回配音方案失败（方案或槽位可能已被删除）');
        }

        // 记录到多引用音声索引（非阻塞，失败不影响播放）
        voiceIndexStore.recordSynthesizedAudio(
            {
                ...audioRecord,
                voiceName: String(utt.speakerRef?.name || '').trim(),
                charId: String(voiceProfile?.charId || '').trim(),
                referenceId: savedRefId,
                model: savedModel,
                voiceId: savedVoiceId,
                textPreview: String(utt.text || '').replace(/\s+/g, ' ').trim().slice(0, 80),
            },
            {
                mesId,
                outerSwipeId,
                planSwipeId,
                extraGenName: '',
                extraVersionId: null,
                slotId,
                audioId: audioRecord.audioId,
            },
        ).catch(() => {});

        slotRuntimeStates.delete(key);
        emitSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId, status: 'idle' });

        if (autoPlay) {
            await playSlotAudio({ mesId, outerSwipeId, planSwipeId, slotId, audio: audioRecord });
        }
        return { ok: true, audioRecord };
    } catch (err) {
        if (err?.name === 'AbortError') {
            slotRuntimeStates.delete(key);
            emitSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId, status: 'idle' });
            showToast(`已中止 ${slotId} 合成`, 'info');
            return { ok: false, aborted: true, error: '已中止' };
        }

        const errMsg = err?.message || String(err || '合成失败');
        errorLog(LOG_TAG, `槽位 ${slotId} 合成失败:`, err);
        slotRuntimeStates.set(key, { status: 'error', error: errMsg });
        emitSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId, status: 'error', error: errMsg });
        showToast(`配音合成失败：${errMsg}`, 'error');
        return { ok: false, error: errMsg };
    }
}

// 注册给 voicePlayer 的按需连播回调
registerVoiceSlotSynthesizer(synthesizeSlotVoice);

/**
 * 按槽位顺序合成某楼层所有未合成槽位（供规划后自动合成开关使用）
 */
export async function synthesizeFloorSlots(mesId, outerSwipeId, planSwipeId, { autoPlay = false } = {}) {
    if (autoPlay) {
        return playFloorSequence({ mesId, outerSwipeId, planSwipeId, ensureSynthesized: true });
    }
    const plan = readVoicePlanVersion(mesId, outerSwipeId, planSwipeId);
    const slots = Array.isArray(plan?.slots) ? plan.slots : [];
    const voiceCfg = configManager.getVoiceConfig();
    for (const slot of slots) {
        if (!slot || (Array.isArray(slot.audios) && slot.audios.length > 0)) continue;
        if (!isSlotVoiceConfigured(slot, voiceCfg)) continue;
        const res = await synthesizeSlotVoice(mesId, outerSwipeId, planSwipeId, slot.slotId, { autoPlay: false, silentSkip: true });
        if (res?.aborted) break;
    }
    return true;
}

/**
 * 读取指定楼层配音方案的批量排队合成状态
 */
export function getFloorVoiceBatchState(mesId, outerSwipeId, planSwipeId) {
    const key = makeFloorBatchKey(getCurrentChatKey(), mesId, outerSwipeId, planSwipeId);
    const b = floorBatchStates.get(key);
    return b ? { running: true, done: b.done, total: b.total, currentSlotId: b.currentSlotId } : null;
}

/**
 * 中止当前楼层配音方案的批量排队合成
 */
export function abortFloorVoiceBatch(mesId, outerSwipeId, planSwipeId) {
    const key = makeFloorBatchKey(getCurrentChatKey(), mesId, outerSwipeId, planSwipeId);
    const batch = floorBatchStates.get(key);
    if (!batch) return false;
    batch.aborted = true;
    if (batch.currentSlotId) {
        abortVoiceSlotSynthesis(mesId, outerSwipeId, planSwipeId, batch.currentSlotId);
    }
    emitSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId: batch.currentSlotId || '', status: 'idle', batch: true });
    return true;
}

/**
 * 按顺序排队合成当前楼层所有「已配置声线且尚未合成音频」的槽位（不自动播放）
 */
export async function synthesizeEmptyFloorVoiceSlots(mesId, outerSwipeId, planSwipeId) {
    const originChatKey = getCurrentChatKey();
    const batchKey = makeFloorBatchKey(originChatKey, mesId, outerSwipeId, planSwipeId);
    if (floorBatchStates.has(batchKey)) {
        showToast('当前楼层正在排队生成配音…', 'info');
        return { ok: false, error: '正在排队生成配音' };
    }

    await Promise.all([
        voiceProfileStore.ready().catch(() => {}),
        imageCharacterStore.ready().catch(() => {}),
    ]);

    const plan = readVoicePlanVersion(mesId, outerSwipeId, planSwipeId);
    const voiceCfg = configManager.getVoiceConfig();
    const mesTextEl = typeof document !== 'undefined'
        ? document.querySelector(`#chat .mes[mesid="${CSS.escape(String(mesId))}"] .mes_text`)
        : null;
    const domParas = mesTextEl ? extractDomParagraphs(mesTextEl) : [];
    const paras = domParas.length > 0
        ? domParas
        : splitPlainTextToParagraphs(chat?.[mesId]?.extra?.display_text || chat?.[mesId]?.mes || '');
    const orderedSlots = sortVoiceSlotsByReadingOrder(Array.isArray(plan?.slots) ? plan.slots : [], paras);
    const targetSlotIds = orderedSlots
        .filter(s => s && s.slotId && (!Array.isArray(s.audios) || s.audios.length === 0))
        .filter(s => isSlotVoiceConfigured(s, voiceCfg))
        .filter(s => getVoiceSlotRuntimeState(mesId, outerSwipeId, planSwipeId, s.slotId)?.status !== 'synthesizing')
        .map(s => s.slotId);

    if (targetSlotIds.length === 0) {
        showToast('当前楼层没有待合成的已配声线槽位', 'info');
        return { ok: true, generated: 0, failed: 0, total: 0 };
    }

    const batch = { done: 0, total: targetSlotIds.length, aborted: false, currentSlotId: '' };
    floorBatchStates.set(batchKey, batch);
    emitSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId: '', status: 'synthesizing', batch: true });

    let generated = 0;
    let failed = 0;
    try {
        for (const sid of targetSlotIds) {
            if (batch.aborted || getCurrentChatKey() !== originChatKey) break;
            batch.currentSlotId = sid;
            emitSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId: sid, status: 'synthesizing', batch: true });
            const res = await synthesizeSlotVoice(mesId, outerSwipeId, planSwipeId, sid, { autoPlay: false, silentSkip: true });
            batch.done += 1;
            if (res?.ok) generated += 1;
            else if (!res?.aborted && !res?.skipped) failed += 1;
            if (res?.aborted) {
                batch.aborted = true;
                break;
            }
        }
        if (batch.aborted) {
            showToast(`已停止排队配音（已完成 ${generated}/${batch.total}）`, 'info');
        } else if (failed > 0) {
            showToast(`排队配音完成：成功 ${generated} 句，失败 ${failed} 句`, 'warning');
        } else {
            showToast(`排队配音完成：共生成 ${generated} 句`, 'success');
        }
        return { ok: true, generated, failed, total: batch.total, aborted: batch.aborted };
    } finally {
        floorBatchStates.delete(batchKey);
        emitSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId: '', status: 'idle', batch: true });
    }
}

/**
 * 删除单条槽位音频（带当前聊天多引用防误删守护）
 */
export async function deleteSlotSingleAudio(mesId, outerSwipeId, planSwipeId, slotId, audioId, { deleteDiskFile = true } = {}) {
    const plan = readVoicePlanVersion(mesId, outerSwipeId, planSwipeId);
    const slot = plan?.slots?.find(s => s && s.slotId === slotId);
    const targetAudio = slot?.audios?.find(a => a && a.audioId === audioId) || null;

    if (targetAudio?.path) {
        const pb = getPlaybackState();
        if (pb.currentMeta?.audioId === audioId && pb.currentMeta?.slotId === slotId) {
            stopPlayback();
        }
        const refScope = {
            mesId,
            outerSwipeId,
            planSwipeId,
            slotId,
            audioId,
            extraGenName: '',
        };
        const otherChatRefs = countOtherChatAudioRefs(externalChatStore.getHydratedCurrentChatMessages(), targetAudio.path, refScope);
        const otherIndexRefs = voiceIndexStore.countOtherVoiceRefs(targetAudio.path, refScope);
        const otherRefs = Math.max(otherChatRefs, otherIndexRefs);
        if (deleteDiskFile && otherRefs === 0) {
            try {
                await deleteAudio(targetAudio.path);
                await voiceIndexStore.deleteIndexEntry(targetAudio.path).catch(() => {});
            } catch (err) {
                warnLog(LOG_TAG, `删除磁盘音频失败 (${targetAudio.path})，仍移除指针:`, err);
            }
        } else {
            await voiceIndexStore.removeAudioRef(targetAudio.path, refScope).catch(() => {});
            if (otherRefs > 0) {
                debugLog(LOG_TAG, `音频存在其他 ${otherRefs} 处引用，仅删除当前指针、保留磁盘文件`, targetAudio.path);
            }
        }
    }

    const { updated } = removeAudioFromSlot(mesId, outerSwipeId, planSwipeId, slotId, audioId);
    return updated;
}

/**
 * 删除某份配音方案版本关联的磁盘音频（保留仍被其他位置引用的共享音频）
 */
export async function deletePlanDiskAudios(planOrSlots, scopeOverride = null) {
    const slots = Array.isArray(planOrSlots)
        ? planOrSlots
        : (Array.isArray(planOrSlots?.slots) ? planOrSlots.slots : []);
    const paths = new Set();
    for (const slot of slots) {
        for (const aud of (slot?.audios || [])) {
            if (aud?.path) paths.add(aud.path);
        }
    }

    let deleted = 0;
    let failed = 0;
    let keptShared = 0;
    const refScope = scopeOverride && typeof scopeOverride === 'object' ? scopeOverride : {};

    for (const path of paths) {
        const otherChatRefs = countOtherChatAudioRefs(externalChatStore.getHydratedCurrentChatMessages(), path, refScope);
        const otherIndexRefs = voiceIndexStore.countOtherVoiceRefs(path, refScope);
        const otherRefs = Math.max(otherChatRefs, otherIndexRefs);
        if (otherRefs > 0) {
            keptShared += 1;
            await voiceIndexStore.removeAudioRef(path, refScope).catch(() => {});
            continue;
        }
        try {
            await deleteAudio(path);
            await voiceIndexStore.deleteIndexEntry(path).catch(() => {});
            deleted += 1;
        } catch (err) {
            failed += 1;
            warnLog(LOG_TAG, `清理音频失败 (${path}):`, err);
        }
    }
    return { deleted, failed, keptShared };
}
