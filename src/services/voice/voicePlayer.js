// src/services/voice/voicePlayer.js
// 全局单例音频播放器与「本楼顺序连播」控制器。
// - 同一时刻仅播放一条音频，切播自动停止上一条；
// - 实时响应 voice_config.playback.volume 音量变更；
// - 支持已合成秒播、未合成按需现合成并播（ensureSynthesized），尊重 gapMs。

import { chat, getCurrentChatDetails } from '../../../../../../../script.js';
import configManager from '../../singleton/configManager.js';
import { toAudioFetchUrl } from '../../shared/audioBridge.js';
import { extractDomParagraphs, splitPlainTextToParagraphs } from '../image/paragraphAnchor.js';
import { sortVoiceSlotsByReadingOrder } from './sentenceMatcherCore.js';
import { readVoicePlanVersion } from './voicePlanStore.js';
import { showToast } from '../../shared/Toast.js';

export const VOICE_PLAYBACK_EVENT = 'ccore-voice-playback-changed';

let audioEl = null;
let currentKey = '';
let currentMeta = null;
let status = 'idle'; // 'idle' | 'playing' | 'paused'
let sequenceToken = 0;
let gapTimer = null;
let volumeListenerBound = false;

let sequenceState = {
    active: false,
    mesId: null,
    outerSwipeId: null,
    planSwipeId: null,
    extraGenName: '',
    extraVersionId: null,
    currentIndex: -1,
    total: 0,
    currentSlotId: '',
};

let slotSynthesizerFn = null;

/**
 * 注册单槽合成器回调（避免 voicePlayer <-> slotVoiceService 顶层循环依赖）
 * @param {Function|null} fn
 */
export function registerVoiceSlotSynthesizer(fn) {
    slotSynthesizerFn = typeof fn === 'function' ? fn : null;
}

function getCurrentChatKey() {
    try {
        const d = getCurrentChatDetails();
        return `${d?.characterName || ''}::${d?.sessionName || ''}`;
    } catch {
        return 'unknown';
    }
}

export function makePlaybackKey({ chatKey, mesId, outerSwipeId, planSwipeId, slotId, audioId, extraGenName = '', extraVersionId = '' }) {
    const ck = chatKey || getCurrentChatKey();
    const extraPart = extraGenName ? `::extra:${extraGenName}:${extraVersionId}` : '';
    return `${ck}::${mesId}::${outerSwipeId}::${planSwipeId}${extraPart}::${slotId}::${audioId}`;
}

function ensureAudioElement() {
    if (!volumeListenerBound && typeof window !== 'undefined') {
        volumeListenerBound = true;
        window.addEventListener('ccore-voice-config-changed', () => {
            if (audioEl) {
                const vol = Number(configManager.getVoiceConfig()?.playback?.volume);
                audioEl.volume = Number.isFinite(vol) ? Math.max(0, Math.min(1, vol)) : 1.0;
            }
        });
    }
    if (audioEl) return audioEl;
    if (typeof Audio === 'undefined') return null;

    audioEl = new Audio();
    audioEl.preload = 'auto';
    audioEl.addEventListener('play', () => {
        status = 'playing';
        emitPlaybackChanged();
    });
    audioEl.addEventListener('pause', () => {
        if (status === 'playing' && !audioEl.ended) {
            status = 'paused';
            emitPlaybackChanged();
        }
    });
    audioEl.addEventListener('ended', () => {
        if (!sequenceState.active) {
            status = 'idle';
            currentKey = '';
            currentMeta = null;
            emitPlaybackChanged();
        }
    });
    audioEl.addEventListener('error', () => {
        if (!sequenceState.active) {
            status = 'idle';
            currentKey = '';
            currentMeta = null;
            emitPlaybackChanged();
        }
    });
    return audioEl;
}

function emitPlaybackChanged() {
    try {
        window.dispatchEvent(new CustomEvent(VOICE_PLAYBACK_EVENT, {
            detail: getPlaybackState(),
        }));
    } catch { /* 忽略 */ }
}

/**
 * 读取当前播放器与连播状态快照
 */
export function getPlaybackState() {
    return {
        status,
        currentKey,
        currentMeta: currentMeta ? { ...currentMeta } : null,
        sequence: { ...sequenceState },
    };
}

export function isFloorSequencePlaying(mesId) {
    return sequenceState.active && !sequenceState.extraGenName && Number(sequenceState.mesId) === Number(mesId);
}

export function isExtraVoiceSequencePlaying(mesId, genName, outerSwipeId, extraVersionId, planSwipeId = null) {
    if (!sequenceState.active || !sequenceState.extraGenName) return false;
    if (Number(sequenceState.mesId) !== Number(mesId)) return false;
    if (String(sequenceState.extraGenName) !== String(genName)) return false;
    if (String(sequenceState.outerSwipeId) !== String(outerSwipeId)) return false;
    if (String(sequenceState.extraVersionId) !== String(extraVersionId)) return false;
    if (planSwipeId !== null && planSwipeId !== undefined && Number(sequenceState.planSwipeId) !== Number(planSwipeId)) return false;
    return true;
}

/**
 * 停止当前播放与进行中的顺序连播
 */
export function stopPlayback() {
    sequenceToken += 1;
    if (gapTimer) {
        clearTimeout(gapTimer);
        gapTimer = null;
    }
    sequenceState = {
        active: false,
        mesId: null,
        outerSwipeId: null,
        planSwipeId: null,
        extraGenName: '',
        extraVersionId: null,
        currentIndex: -1,
        total: 0,
        currentSlotId: '',
    };
    if (audioEl) {
        try {
            audioEl.pause();
            audioEl.removeAttribute('src');
            audioEl.load();
        } catch { /* 忽略 */ }
    }
    status = 'idle';
    currentKey = '';
    currentMeta = null;
    emitPlaybackChanged();
}

export function stopFloorSequence() {
    stopPlayback();
}

function playUrlInternal(url) {
    const el = ensureAudioElement();
    if (!el) return Promise.reject(new Error('当前环境不支持 Audio 播放'));
    const vol = Number(configManager.getVoiceConfig()?.playback?.volume);
    el.muted = false;
    el.volume = Number.isFinite(vol) ? Math.max(0, Math.min(1, vol)) : 1.0;
    el.src = url;
    return el.play();
}

function waitForAudioEnd(el, myToken) {
    return new Promise((resolve) => {
        if (!el || myToken !== sequenceToken) {
            resolve(false);
            return;
        }
        let settled = false;
        const finish = (ok) => {
            if (settled) return;
            settled = true;
            el.removeEventListener('ended', onEnd);
            el.removeEventListener('error', onErr);
            resolve(ok);
        };
        const onEnd = () => finish(true);
        const onErr = () => finish(false);
        el.addEventListener('ended', onEnd, { once: true });
        el.addEventListener('error', onErr, { once: true });
    });
}

function waitGap(ms, myToken) {
    const delay = Math.max(0, Math.round(Number(ms) || 0));
    if (delay === 0) return Promise.resolve(myToken === sequenceToken);
    return new Promise((resolve) => {
        gapTimer = setTimeout(() => {
            gapTimer = null;
            resolve(myToken === sequenceToken);
        }, delay);
    });
}

/**
 * 播放单条槽位音频（自动停止当前连播/其他播放）
 */
export async function playSlotAudio({ mesId, outerSwipeId, planSwipeId, slotId, audio, extraGenName = '', extraVersionId = '' }) {
    if (!audio?.path || !audio?.audioId) return false;
    const url = toAudioFetchUrl(audio.path);
    if (!url) return false;

    // 单播时打断连播
    stopPlayback();
    currentKey = makePlaybackKey({ mesId, outerSwipeId, planSwipeId, slotId, audioId: audio.audioId, extraGenName, extraVersionId });
    currentMeta = { mesId, outerSwipeId, planSwipeId, slotId, audioId: audio.audioId, path: audio.path, extraGenName, extraVersionId };
    status = 'playing';
    emitPlaybackChanged();

    try {
        await playUrlInternal(url);
        return true;
    } catch (err) {
        status = 'idle';
        currentKey = '';
        currentMeta = null;
        emitPlaybackChanged();
        if (err?.name === 'NotAllowedError') {
            showToast('音频已合成，浏览器拦截了自动播放，请再点一次胶囊播放', 'info');
        } else {
            showToast(`音频播放失败：${err?.message || err}`, 'error');
        }
        return false;
    }
}

/**
 * 切换某条音频的播放/暂停状态
 */
export async function togglePlaySlotAudio({ mesId, outerSwipeId, planSwipeId, slotId, audio, extraGenName = '', extraVersionId = '' }) {
    if (!audio?.path || !audio?.audioId) return false;
    const targetKey = makePlaybackKey({ mesId, outerSwipeId, planSwipeId, slotId, audioId: audio.audioId, extraGenName, extraVersionId });
    if (currentKey === targetKey && audioEl) {
        if (status === 'playing') {
            audioEl.pause();
            status = 'paused';
            emitPlaybackChanged();
            return true;
        }
        if (status === 'paused') {
            try {
                await audioEl.play();
                status = 'playing';
                emitPlaybackChanged();
                return true;
            } catch {
                // 重新加载播放
            }
        }
    }
    return playSlotAudio({ mesId, outerSwipeId, planSwipeId, slotId, audio, extraGenName, extraVersionId });
}

function getParagraphsForMainFloor(mesId) {
    if (typeof document !== 'undefined') {
        const mesTextEl = document.querySelector(`#chat .mes[mesid="${CSS.escape(String(mesId))}"] .mes_text`);
        if (mesTextEl) {
            const domParas = extractDomParagraphs(mesTextEl);
            if (domParas.length > 0) return domParas;
        }
    }
    const rawText = chat?.[mesId]?.extra?.display_text || chat?.[mesId]?.mes || '';
    return splitPlainTextToParagraphs(rawText);
}

/**
 * 本楼顺序连播：已合成秒播；未合成在 ensureSynthesized=true 时按需现合成后立即播放。
 */
export async function playFloorSequence({
    mesId,
    outerSwipeId,
    planSwipeId,
    startSlotId = '',
    ensureSynthesized = true,
} = {}) {
    const plan = readVoicePlanVersion(mesId, outerSwipeId, planSwipeId);
    const allSlots = Array.isArray(plan?.slots) ? plan.slots : [];
    const orderedSlots = sortVoiceSlotsByReadingOrder(allSlots, getParagraphsForMainFloor(mesId));
    const slots = ensureSynthesized
        ? orderedSlots
        : orderedSlots.filter(s => Array.isArray(s?.audios) && s.audios.length > 0);
    if (slots.length === 0) {
        showToast(
            ensureSynthesized
                ? '当前楼层没有可连播的配音槽位'
                : '当前楼层尚无已合成的配音，可先点击「全部排队生成」或单句播放合成',
            'info',
        );
        return false;
    }

    stopPlayback();
    const myToken = sequenceToken;
    let startIdx = 0;
    if (startSlotId) {
        const hit = slots.findIndex(s => s && s.slotId === startSlotId);
        if (hit >= 0) startIdx = hit;
    }

    const gapMs = Number(configManager.getVoiceConfig()?.playback?.gapMs ?? 250);
    sequenceState = {
        active: true,
        mesId,
        outerSwipeId,
        planSwipeId,
        extraGenName: '',
        extraVersionId: null,
        currentIndex: startIdx,
        total: slots.length,
        currentSlotId: slots[startIdx]?.slotId || '',
    };
    emitPlaybackChanged();

    try {
        for (let i = startIdx; i < slots.length; i++) {
            if (myToken !== sequenceToken) return false;
            const latestPlan = readVoicePlanVersion(mesId, outerSwipeId, planSwipeId);
            const slot = latestPlan?.slots?.find(s => s && s.slotId === slots[i].slotId) || slots[i];
            if (!slot) continue;

            sequenceState = {
                ...sequenceState,
                currentIndex: i,
                total: slots.length,
                currentSlotId: slot.slotId,
            };
            emitPlaybackChanged();

            const audios = Array.isArray(slot.audios) ? slot.audios : [];
            let activeAudio = audios.find(a => a.audioId === slot.activeAudioId) || audios[audios.length - 1] || null;

            if (!activeAudio && ensureSynthesized) {
                if (!slotSynthesizerFn) {
                    showToast('合成器未初始化，跳过未合成槽位', 'warning');
                    continue;
                }
                const synthRes = await slotSynthesizerFn(mesId, outerSwipeId, planSwipeId, slot.slotId, { autoPlay: false, silentSkip: true });
                if (myToken !== sequenceToken) return false;
                if (!synthRes?.ok || !synthRes.audioRecord) {
                    if (synthRes?.aborted) return false;
                    // 单槽失败继续下一句，不卡死连播
                    continue;
                }
                activeAudio = synthRes.audioRecord;
            }

            if (!activeAudio?.path) continue;
            const url = toAudioFetchUrl(activeAudio.path);
            if (!url) continue;

            currentKey = makePlaybackKey({ mesId, outerSwipeId, planSwipeId, slotId: slot.slotId, audioId: activeAudio.audioId });
            currentMeta = { mesId, outerSwipeId, planSwipeId, slotId: slot.slotId, audioId: activeAudio.audioId, path: activeAudio.path };
            status = 'playing';
            emitPlaybackChanged();

            try {
                await playUrlInternal(url);
                await waitForAudioEnd(audioEl, myToken);
            } catch (err) {
                if (myToken !== sequenceToken) return false;
                showToast(`第 ${i + 1} 句播放失败，已跳过：${err?.message || err}`, 'warning');
            }

            if (myToken !== sequenceToken) return false;
            if (i < slots.length - 1) {
                const okWait = await waitGap(gapMs, myToken);
                if (!okWait) return false;
            }
        }
        return true;
    } finally {
        if (myToken === sequenceToken) {
            stopPlayback();
        }
    }
}

/**
 * 番外顺序连播：仅顺序播放已生成的配音（不触发 TTS 消耗）
 */
export async function playExtraVoiceSequence({
    mesId,
    genName,
    outerSwipeId,
    extraVersionId,
    planSwipeId,
    readPlanFn,
    sourceText = '',
    paragraphs = null,
} = {}) {
    const plan = typeof readPlanFn === 'function' ? readPlanFn() : null;
    const allSlots = Array.isArray(plan?.slots) ? plan.slots : [];
    const resolvedParas = Array.isArray(paragraphs) && paragraphs.length > 0
        ? paragraphs
        : splitPlainTextToParagraphs(String(sourceText || ''));
    const orderedSlots = sortVoiceSlotsByReadingOrder(allSlots, resolvedParas);
    const slots = orderedSlots.filter(s => Array.isArray(s?.audios) && s.audios.length > 0);
    if (slots.length === 0) {
        showToast('当前番外尚无已合成的配音，可先点击「全部排队生成」或单句播放合成', 'info');
        return false;
    }

    stopPlayback();
    const myToken = sequenceToken;
    const gapMs = Number(configManager.getVoiceConfig()?.playback?.gapMs ?? 250);
    sequenceState = {
        active: true,
        mesId,
        outerSwipeId,
        planSwipeId,
        extraGenName: String(genName || ''),
        extraVersionId,
        currentIndex: 0,
        total: slots.length,
        currentSlotId: slots[0]?.slotId || '',
    };
    emitPlaybackChanged();

    try {
        for (let i = 0; i < slots.length; i++) {
            if (myToken !== sequenceToken) return false;
            const latestPlan = typeof readPlanFn === 'function' ? readPlanFn() : plan;
            const slot = latestPlan?.slots?.find(s => s && s.slotId === slots[i].slotId) || slots[i];
            if (!slot) continue;

            const audios = Array.isArray(slot.audios) ? slot.audios : [];
            const activeAudio = audios.find(a => a.audioId === slot.activeAudioId) || audios[audios.length - 1] || null;
            if (!activeAudio?.path) continue;
            const url = toAudioFetchUrl(activeAudio.path);
            if (!url) continue;

            sequenceState = {
                ...sequenceState,
                currentIndex: i,
                total: slots.length,
                currentSlotId: slot.slotId,
            };
            currentKey = makePlaybackKey({
                mesId,
                outerSwipeId,
                planSwipeId,
                slotId: slot.slotId,
                audioId: activeAudio.audioId,
                extraGenName: genName,
                extraVersionId,
            });
            currentMeta = {
                mesId,
                outerSwipeId,
                planSwipeId,
                slotId: slot.slotId,
                audioId: activeAudio.audioId,
                path: activeAudio.path,
                extraGenName: genName,
                extraVersionId,
            };
            status = 'playing';
            emitPlaybackChanged();

            try {
                await playUrlInternal(url);
                await waitForAudioEnd(audioEl, myToken);
            } catch (err) {
                if (myToken !== sequenceToken) return false;
                showToast(`第 ${i + 1} 句播放失败，已跳过：${err?.message || err}`, 'warning');
            }

            if (myToken !== sequenceToken) return false;
            if (i < slots.length - 1) {
                const okWait = await waitGap(gapMs, myToken);
                if (!okWait) return false;
            }
        }
        return true;
    } finally {
        if (myToken === sequenceToken) {
            stopPlayback();
        }
    }
}
