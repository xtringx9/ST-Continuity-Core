// src/services/voice/voicePlayer.js
// 全局单例音频播放器与「按视口连播」控制器。
// - 同一时刻仅播放一条音频，切播自动停止上一条；
// - 实时响应 voice_config.playback.volume 音量变更；
// - 连播按阅读顺序逐句推进，但仅播当前视口内胶囊可见的句子；视口外等待滚动；
// - 支持已合成秒播、未合成按需现合成并播（ensureSynthesized），尊重 gapMs。

import { chat, getCurrentChatDetails } from '../../../../../../../script.js';
import configManager from '../../singleton/configManager.js';
import { toAudioFetchUrl } from '../../shared/audioBridge.js';
import { extractDomParagraphs, splitPlainTextToParagraphs } from '../image/paragraphAnchor.js';
import { sortVoiceSlotsByReadingOrder } from './sentenceMatcherCore.js';
import { readVoicePlanVersion } from './voicePlanStore.js';
import { createMainFloorViewportProbe, createExtraViewportProbe } from './voiceViewport.js';
import { showToast } from '../../shared/Toast.js';

export const VOICE_PLAYBACK_EVENT = 'ccore-voice-playback-changed';

let audioEl = null;
let currentKey = '';
let currentMeta = null;
let status = 'idle'; // 'idle' | 'playing' | 'paused'
let sequenceToken = 0;
let gapTimer = null;
let volumeListenerBound = false;
const viewportWaiters = new Set();
const generationWaiters = new Set();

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
    phase: 'idle', // 'idle' | 'playing' | 'waiting-viewport'
    waitingSlotId: '',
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
    for (const waiter of [...viewportWaiters]) {
        try { waiter.cancel(); } catch { /* 忽略 */ }
    }
    viewportWaiters.clear();
    for (const waiter of [...generationWaiters]) {
        try { waiter.cancel(); } catch { /* 忽略 */ }
    }
    generationWaiters.clear();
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
        phase: 'idle',
        waitingSlotId: '',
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
 * 视口跟读：决定下一个要播放的句子下标。
 * - 顺序继续：自然目标 i 在视口内可见 → 返回 i；
 * - 往下滚过 i（视口第一条 > i）→ 重锚到视口第一条；
 * - 相对「上一句开播时视口第一条 baselineTop」往上滚动（top < baselineTop）→ 重锚到视口第一条；
 * - 其余（视口没动）→ 继续等 i 可见，绝不重读已播过的句子。
 * 取消返回 -1。
 */
function resolveNextTarget(probe, slotIds, i, baselineTop, myToken) {
    return new Promise((resolve) => {
        if (myToken !== sequenceToken) {
            resolve(-1);
            return;
        }
        let settled = false;
        let unsubscribe = () => {};
        const entry = {};
        const finish = (idx) => {
            if (settled) return;
            settled = true;
            try { unsubscribe(); } catch { /* 忽略 */ }
            viewportWaiters.delete(entry);
            resolve(idx);
        };
        const check = () => {
            if (myToken !== sequenceToken) {
                finish(-1);
                return;
            }
            const top = probe.findFirstVisibleIndex(0);
            if (top >= 0) {
                // 往下滚过自然目标 → 重锚到新视口第一条
                if (top > i) {
                    finish(top);
                    return;
                }
                // 相对上一句开播时向上滚动切换了视口 → 从新视口第一条重读
                if (baselineTop >= 0 && top < baselineTop) {
                    finish(top);
                    return;
                }
            }
            if (probe.isVisible(i)) {
                finish(i);
                return;
            }
            enterViewportWait(myToken, slotIds[i]);
        };
        unsubscribe = probe.onChange(check);
        entry.cancel = () => finish(-1);
        viewportWaiters.add(entry);
        check();
    });
}

function enterViewportWait(myToken, waitingSlotId) {
    if (myToken !== sequenceToken) return;
    if (sequenceState.phase === 'waiting-viewport') return;
    sequenceState = {
        ...sequenceState,
        phase: 'waiting-viewport',
        waitingSlotId: String(waitingSlotId || ''),
    };
    emitPlaybackChanged();
}

/**
 * 等待番外生成状态变化（合成完成/批次结束等）或视口滚动到其他槽位；
 * 取消时立即 resolve(false)。
 * @param {(cb: Function) => Function} subscribeStateFn 订阅生成状态事件，返回取消订阅
 * @param {number} myToken
 * @param {Object|null} [probe] 视口探针（仅在视口跟读启用且探针可用时传入）
 * @param {number} [currentIndex] 当前等待的槽位下标
 * @returns {Promise<boolean>}
 */
function waitForExtraGenChange(subscribeStateFn, myToken, probe = null, currentIndex = -1, baselineTop = -1) {
    return new Promise((resolve) => {
        if (myToken !== sequenceToken || typeof subscribeStateFn !== 'function') {
            resolve(false);
            return;
        }
        let settled = false;
        let unsubscribe = () => {};
        let unsubViewport = () => {};
        const entry = {};
        const finish = (ok) => {
            if (settled) return;
            settled = true;
            try { unsubscribe(); } catch { /* 忽略 */ }
            try { unsubViewport(); } catch { /* 忽略 */ }
            generationWaiters.delete(entry);
            resolve(ok);
        };
        unsubscribe = subscribeStateFn(() => finish(true));
        if (probe && typeof probe.onChange === 'function') {
            // 仅当滚动满足重锚条件（向下越过当前句，或相对基线向上回滚）时唤醒，避免同视口多句时 rAF 空转
            unsubViewport = probe.onChange(() => {
                if (settled) return;
                if (myToken !== sequenceToken) {
                    finish(false);
                    return;
                }
                const top = probe.findFirstVisibleIndex(0);
                if (top >= 0 && (top > Number(currentIndex) || (baselineTop >= 0 && top < baselineTop))) {
                    finish(true);
                }
            });
        }
        entry.cancel = () => finish(false);
        generationWaiters.add(entry);
        if (myToken !== sequenceToken) finish(false);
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

/**
 * 正文句末胶囊点击：当前条正在播/暂停 → 暂停/继续；否则从该条开始按视口连播。
 */
export async function toggleFloorPlayback({ mesId, outerSwipeId, planSwipeId, slotId, audio }) {
    if (!audio?.path || !audio?.audioId) return false;
    const targetKey = makePlaybackKey({ mesId, outerSwipeId, planSwipeId, slotId, audioId: audio.audioId });
    if (currentKey === targetKey && audioEl && (status === 'playing' || status === 'paused')) {
        return togglePlaySlotAudio({ mesId, outerSwipeId, planSwipeId, slotId, audio });
    }
    return playFloorSequence({ mesId, outerSwipeId, planSwipeId, startSlotId: slotId, ensureSynthesized: false });
}

/**
 * 番外句末胶囊点击：当前条正在播/暂停 → 暂停/继续；否则从该条开始按视口连播。
 */
export async function toggleExtraPlayback({
    mesId,
    genName,
    outerSwipeId,
    extraVersionId,
    planSwipeId,
    slotId,
    audio,
    readPlanFn,
    sourceText = '',
    viewport = null,
    getBatchStateFn = null,
    subscribeStateFn = null,
    isSlotConfiguredFn = null,
    getSlotStateFn = null,
}) {
    if (!audio?.path || !audio?.audioId) return false;
    const targetKey = makePlaybackKey({ mesId, outerSwipeId, planSwipeId, slotId, audioId: audio.audioId, extraGenName: genName, extraVersionId });
    if (currentKey === targetKey && audioEl && (status === 'playing' || status === 'paused')) {
        return togglePlaySlotAudio({ mesId, outerSwipeId, planSwipeId, slotId, audio, extraGenName: genName, extraVersionId });
    }
    return playExtraVoiceSequence({
        mesId,
        genName,
        outerSwipeId,
        extraVersionId,
        planSwipeId,
        startSlotId: slotId,
        readPlanFn,
        sourceText,
        viewport,
        getBatchStateFn,
        subscribeStateFn,
        isSlotConfiguredFn,
        getSlotStateFn,
    });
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
 * 本楼按视口连播：已合成秒播；未合成在 ensureSynthesized=true 时按需现合成后立即播放。
 * 每次推进以当前视口为准，仅播视口内胶囊可见的句子；视口外等待滚动（探针不可用则回退连续）。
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

    const voiceCfg = configManager.getVoiceConfig();
    const gapMs = Number(voiceCfg?.playback?.gapMs ?? 250);
    const viewportFollow = voiceCfg?.playback?.viewportFollow !== false;
    const slotIds = slots.map(s => (s?.slotId) || '');
    const probe = createMainFloorViewportProbe({ mesId, slotIds });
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
        phase: 'idle',
        waitingSlotId: '',
    };
    emitPlaybackChanged();

    try {
        let i = startIdx;
        let baselineTop = -1;
        const probeWasAvailable = viewportFollow && probe.canProbe();
        while (i < slots.length) {
            if (myToken !== sequenceToken) return false;

            // 视口跟读：探针初始可用时若中途失效（抽屉关闭/容器隐藏/切 swipe），立即停止而不是退化为后台连续播完
            if (probeWasAvailable) {
                if (!probe.canProbe()) return false;
                const resolved = await resolveNextTarget(probe, slotIds, i, baselineTop, myToken);
                if (resolved < 0) return false;
                i = resolved;
                const topAtPlay = probe.findFirstVisibleIndex(0);
                if (topAtPlay >= 0) baselineTop = topAtPlay;
            }

            const latestPlan = readVoicePlanVersion(mesId, outerSwipeId, planSwipeId);
            const slot = latestPlan?.slots?.find(s => s && s.slotId === slots[i].slotId) || slots[i];
            if (!slot) { i += 1; continue; }

            sequenceState = {
                ...sequenceState,
                currentIndex: i,
                total: slots.length,
                currentSlotId: slot.slotId,
                phase: 'playing',
                waitingSlotId: '',
            };
            emitPlaybackChanged();

            const audios = Array.isArray(slot.audios) ? slot.audios : [];
            let activeAudio = audios.find(a => a.audioId === slot.activeAudioId) || audios[audios.length - 1] || null;

            if (!activeAudio && ensureSynthesized) {
                if (!slotSynthesizerFn) {
                    showToast('合成器未初始化，跳过未合成槽位', 'warning');
                    i += 1;
                    continue;
                }
                const synthRes = await slotSynthesizerFn(mesId, outerSwipeId, planSwipeId, slot.slotId, { autoPlay: false, silentSkip: true });
                if (myToken !== sequenceToken) return false;
                if (!synthRes?.ok || !synthRes.audioRecord) {
                    if (synthRes?.aborted) return false;
                    // 单槽失败继续下一句，不卡死连播
                    i += 1;
                    continue;
                }
                activeAudio = synthRes.audioRecord;
            }

            if (!activeAudio?.path) { i += 1; continue; }
            const url = toAudioFetchUrl(activeAudio.path);
            if (!url) { i += 1; continue; }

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
            // 单句结束即清除播放态，避免等待滚动/合成期间上一句胶囊卡在 ⏸ 高亮
            status = 'idle';
            currentKey = '';
            currentMeta = null;
            emitPlaybackChanged();
            if (i < slots.length - 1) {
                const okWait = await waitGap(gapMs, myToken);
                if (!okWait) return false;
            }
            i += 1;
        }
        return true;
    } finally {
        if (myToken === sequenceToken) {
            stopPlayback();
        }
    }
}

/**
 * 番外按视口连播：仅播放已生成的配音（不触发 TTS 消耗）；未生成且正在排队生成时等待生成后继续，视口外等待滚动。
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
    startSlotId = '',
    viewport = null,
    isSlotConfiguredFn = null,
    getBatchStateFn = null,
    subscribeStateFn = null,
    getSlotStateFn = null,
} = {}) {
    const plan = typeof readPlanFn === 'function' ? readPlanFn() : null;
    const allSlots = Array.isArray(plan?.slots) ? plan.slots : [];
    const resolvedParas = Array.isArray(paragraphs) && paragraphs.length > 0
        ? paragraphs
        : splitPlainTextToParagraphs(String(sourceText || ''));
    const orderedSlots = sortVoiceSlotsByReadingOrder(allSlots, resolvedParas);
    // 连播序列 = 已有音频的槽位 + 已配声线且有非空台词但尚未生成的槽位（便于边生成边连播；未配声线或空台词槽位不在序列内）
    const slots = orderedSlots.filter(s => {
        if (!s) return false;
        if (Array.isArray(s.audios) && s.audios.length > 0) return true;
        if (!String(s.utterance?.text || '').trim()) return false;
        return typeof isSlotConfiguredFn === 'function' ? Boolean(isSlotConfiguredFn(s)) : false;
    });
    if (slots.length === 0) {
        showToast('当前番外尚无已合成的配音，可先点击「全部排队生成」或单句播放合成', 'info');
        return false;
    }
    const hasAnyAudio = slots.some(s => Array.isArray(s.audios) && s.audios.length > 0);
    const batchRunningAtStart = typeof getBatchStateFn === 'function' && Boolean(getBatchStateFn()?.running);
    if (!hasAnyAudio && !batchRunningAtStart) {
        showToast('当前番外尚无已合成的配音，可先点击「全部排队生成」或单句播放合成', 'info');
        return false;
    }

    stopPlayback();
    const myToken = sequenceToken;
    let startIdx = 0;
    if (startSlotId) {
        const hit = slots.findIndex(s => s && s.slotId === startSlotId);
        if (hit >= 0) startIdx = hit;
    }
    const voiceCfg = configManager.getVoiceConfig();
    const gapMs = Number(voiceCfg?.playback?.gapMs ?? 250);
    const viewportFollow = voiceCfg?.playback?.viewportFollow !== false;
    const slotIds = slots.map(s => (s?.slotId) || '');
    const viewportOpts = viewport && typeof viewport === 'object' ? viewport : {};
    const probe = createExtraViewportProbe({
        targetDoc: viewportOpts.targetDoc || null,
        containerEl: viewportOpts.containerEl || null,
        slotIds,
    });
    sequenceState = {
        active: true,
        mesId,
        outerSwipeId,
        planSwipeId,
        extraGenName: String(genName || ''),
        extraVersionId,
        currentIndex: startIdx,
        total: slots.length,
        currentSlotId: slots[startIdx]?.slotId || '',
        phase: 'idle',
        waitingSlotId: '',
    };
    emitPlaybackChanged();

    try {
        let i = startIdx;
        let baselineTop = -1;
        const probeWasAvailable = viewportFollow && probe.canProbe();
        while (i < slots.length) {
            if (myToken !== sequenceToken) return false;

            if (probeWasAvailable) {
                if (!probe.canProbe()) return false;
                const resolved = await resolveNextTarget(probe, slotIds, i, baselineTop, myToken);
                if (resolved < 0) return false;
                i = resolved;
                const topAtPlay = probe.findFirstVisibleIndex(0);
                if (topAtPlay >= 0) baselineTop = topAtPlay;
            }

            const latestPlan = typeof readPlanFn === 'function' ? readPlanFn() : plan;
            const slot = latestPlan?.slots?.find(s => s && s.slotId === slots[i].slotId) || slots[i];
            if (!slot) { i += 1; continue; }

            const audios = Array.isArray(slot.audios) ? slot.audios : [];
            const activeAudio = audios.find(a => a.audioId === slot.activeAudioId) || audios[audios.length - 1] || null;
            if (!activeAudio?.path) {
                // 该句尚未生成：空台词/合成失败/已跳过直接前进；若正在排队生成，则等待生成状态变化（或用户滚到满足重锚条件的位置）后重试
                if (!String(slot.utterance?.text || '').trim()) { i += 1; continue; }
                const slotState = typeof getSlotStateFn === 'function' ? getSlotStateFn(slot.slotId) : null;
                if (slotState?.status === 'error' || slotState?.status === 'skipped') { i += 1; continue; }
                const batchRunning = typeof getBatchStateFn === 'function' && Boolean(getBatchStateFn()?.running);
                if (batchRunning && typeof subscribeStateFn === 'function') {
                    const waitProbe = probeWasAvailable ? probe : null;
                    await waitForExtraGenChange(subscribeStateFn, myToken, waitProbe, i, baselineTop);
                    if (myToken !== sequenceToken) return false;
                    continue;
                }
                i += 1;
                continue;
            }
            const url = toAudioFetchUrl(activeAudio.path);
            if (!url) { i += 1; continue; }

            sequenceState = {
                ...sequenceState,
                currentIndex: i,
                total: slots.length,
                currentSlotId: slot.slotId,
                phase: 'playing',
                waitingSlotId: '',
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
            // 单句结束即清除播放态，避免等待滚动/合成期间上一句胶囊卡在 ⏸ 高亮
            status = 'idle';
            currentKey = '';
            currentMeta = null;
            emitPlaybackChanged();
            if (i < slots.length - 1) {
                const okWait = await waitGap(gapMs, myToken);
                if (!okWait) return false;
            }
            i += 1;
        }
        return true;
    } finally {
        if (myToken === sequenceToken) {
            stopPlayback();
        }
    }
}
