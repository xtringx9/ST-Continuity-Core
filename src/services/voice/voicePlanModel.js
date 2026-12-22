// src/services/voice/voicePlanModel.js
// 配音方案（VoicePlan）与槽位（VoiceSlot）数据模型归一化（零 ST 依赖）。
// 音频指针化：slot.audios[] 仅存最小指针（audioId/path/format/durationMs/provider/createdAt），绝不存 base64。

import { normalizeAudioFormat, normalizeAudioPath } from './audioPathCore.js';

export const VOICE_PROVIDERS_ALLOWED = Object.freeze(['fish', 'gptsovits']);
export const VOICE_LANGS_ALLOWED = Object.freeze(['zh', 'ja', 'en', 'auto']);

function clampFloat(val, min, max, fallback, decimals = 2) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    const clamped = Math.max(min, Math.min(max, n));
    const factor = 10 ** decimals;
    return Math.round(clamped * factor) / factor;
}

function normalizeTagsArray(raw) {
    if (Array.isArray(raw)) {
        return [...new Set(raw.map(t => String(t ?? '').replace(/[\[\]()]/g, '').trim()).filter(Boolean))];
    }
    if (typeof raw === 'string') {
        return [...new Set(raw.split(/[,，]/).map(t => t.replace(/[\[\]()]/g, '').trim()).filter(Boolean))];
    }
    return [];
}

/**
 * 规范化说话人引用（未入库时允许 voiceId 为空但保留 name；全空返回 null）
 * @param {*} rawRef
 * @returns {{ voiceId: string, name: string }|null}
 */
export function normalizeSpeakerRef(rawRef) {
    if (!rawRef) return null;
    if (typeof rawRef === 'string') {
        const name = rawRef.trim();
        return name ? { voiceId: '', name } : null;
    }
    if (typeof rawRef !== 'object' || Array.isArray(rawRef)) return null;
    const voiceId = typeof rawRef.voiceId === 'string' ? rawRef.voiceId.trim() : '';
    const name = typeof rawRef.name === 'string' ? rawRef.name.trim() : '';
    if (!voiceId && !name) return null;
    return { voiceId, name };
}

/**
 * 规范化单条音频指针记录（过滤任何疑似 base64 内容）
 * @param {*} rawAudio
 * @returns {{ audioId: string, path: string, format: string, durationMs: number, provider: string, createdAt: number }|null}
 */
export function normalizeAudioRecord(rawAudio) {
    if (!rawAudio || typeof rawAudio !== 'object') return null;
    const audioId = typeof rawAudio.audioId === 'string' ? rawAudio.audioId.trim() : '';
    const rawPath = typeof rawAudio.path === 'string' ? rawAudio.path : '';
    if (/^data:audio\//i.test(rawPath.trim())) return null;
    const path = normalizeAudioPath(rawPath);
    if (!audioId || !path) return null;

    const format = normalizeAudioFormat(rawAudio.format || path.split('.').pop() || 'mp3');
    const durNum = Number(rawAudio.durationMs);
    const durationMs = Number.isFinite(durNum) && durNum > 0 ? Math.round(durNum) : 0;
    const provider = String(rawAudio.provider || 'fish').trim().toLowerCase() || 'fish';
    const createdAtNum = Number(rawAudio.createdAt);
    const createdAt = Number.isFinite(createdAtNum) && createdAtNum > 0 ? createdAtNum : Date.now();
    const referenceId = typeof rawAudio.referenceId === 'string' ? rawAudio.referenceId.trim() : '';
    const model = typeof rawAudio.model === 'string' ? rawAudio.model.trim() : '';
    const voiceId = typeof rawAudio.voiceId === 'string' ? rawAudio.voiceId.trim() : '';

    return {
        audioId,
        path,
        format,
        durationMs,
        provider,
        createdAt,
        ...(referenceId ? { referenceId } : {}),
        ...(model ? { model } : {}),
        ...(voiceId ? { voiceId } : {}),
    };
}

/**
 * 生成不冲突的配音槽位 id（v1, v2, ...）
 * @param {Array} [slots=[]]
 * @returns {string}
 */
export function nextVoiceSlotId(slots = []) {
    const used = new Set((Array.isArray(slots) ? slots : []).map(s => String(s?.slotId || '').trim()).filter(Boolean));
    let n = 1;
    while (used.has(`v${n}`)) n += 1;
    return `v${n}`;
}

export function normalizeVoiceAnchorAt(raw, fallback = 'after') {
    const s = String(raw || '').trim().toLowerCase();
    if (s === 'before') return 'before';
    if (s === 'inside' || s === 'self' || s === 'current') return 'inside';
    if (s === 'after') return 'after';
    return fallback;
}

/**
 * 规范化单个配音槽位
 * @param {*} rawSlot
 * @param {{ index?: number, defaultLang?: string }} [options]
 * @returns {Object}
 */
export function normalizeVoiceSlot(rawSlot, { index = 0, defaultLang = 'auto' } = {}) {
    const src = rawSlot && typeof rawSlot === 'object' ? rawSlot : {};
    const slotId = (typeof src.slotId === 'string' && src.slotId.trim())
        ? src.slotId.trim()
        : `v${index + 1}`;

    const rawAnchor = src.anchor && typeof src.anchor === 'object' ? src.anchor : {};
    const rawPara = Number(rawAnchor.para);
    const rawOcc = Number(rawAnchor.occurrence);
    const anchor = {
        quote: typeof rawAnchor.quote === 'string' ? rawAnchor.quote.trim() : '',
        para: Number.isInteger(rawPara) && rawPara >= 0 ? rawPara : 0,
        occurrence: Number.isInteger(rawOcc) && rawOcc >= 0 ? rawOcc : 0,
        at: normalizeVoiceAnchorAt(rawAnchor.at, 'after'),
    };

    const rawUtt = src.utterance && typeof src.utterance === 'object' ? src.utterance : {};
    const fallbackLang = VOICE_LANGS_ALLOWED.includes(defaultLang) ? defaultLang : 'auto';
    const rawLang = String(rawUtt.lang || '').trim().toLowerCase();
    const lang = VOICE_LANGS_ALLOWED.includes(rawLang) ? rawLang : fallbackLang;
    const rawProvOv = String(rawUtt.providerOverride || '').trim().toLowerCase();
    const providerOverride = VOICE_PROVIDERS_ALLOWED.includes(rawProvOv) ? rawProvOv : '';

    const utterance = {
        speakerRef: normalizeSpeakerRef(rawUtt.speakerRef),
        text: typeof rawUtt.text === 'string' ? rawUtt.text.trim() : '',
        emotion: String(rawUtt.emotion || 'neutral').trim().toLowerCase() || 'neutral',
        tags: normalizeTagsArray(rawUtt.tags),
        lang,
        speed: clampFloat(rawUtt.speed, 0.5, 2.0, 1.0, 2),
        providerOverride,
    };

    const rawAudios = Array.isArray(src.audios) ? src.audios : [];
    const audios = [];
    const seenIds = new Set();
    for (const item of rawAudios) {
        const norm = normalizeAudioRecord(item);
        if (!norm || seenIds.has(norm.audioId)) continue;
        seenIds.add(norm.audioId);
        audios.push(norm);
    }

    let activeAudioId = typeof src.activeAudioId === 'string' ? src.activeAudioId.trim() : '';
    if (audios.length === 0) {
        activeAudioId = '';
    } else if (!seenIds.has(activeAudioId)) {
        activeAudioId = audios[audios.length - 1].audioId;
    }

    return {
        slotId,
        anchor,
        utterance,
        audios,
        activeAudioId,
    };
}

/**
 * 规范化整份配音方案（VoicePlan）
 * @param {*} rawPlan
 * @param {{ defaultLang?: string }} [options]
 * @returns {Object}
 */
export function normalizeVoicePlan(rawPlan, { defaultLang = 'auto' } = {}) {
    const src = rawPlan && typeof rawPlan === 'object' ? rawPlan : {};
    const source = src.source === 'manual' ? 'manual' : 'ai';
    const createdAtNum = Number(src.createdAt);
    const createdAt = Number.isFinite(createdAtNum) && createdAtNum > 0 ? createdAtNum : Date.now();

    const rawSlots = Array.isArray(src.slots) ? src.slots : [];
    const slots = [];
    const seenIds = new Set();
    rawSlots.forEach((slot, idx) => {
        const norm = normalizeVoiceSlot(slot, { index: idx, defaultLang });
        if (seenIds.has(norm.slotId)) {
            norm.slotId = nextVoiceSlotId(slots);
        }
        seenIds.add(norm.slotId);
        slots.push(norm);
    });

    const out = {
        text: typeof src.text === 'string' ? src.text : '',
        source,
        createdAt,
        slots,
    };
    if (Array.isArray(src.promptIds) && src.promptIds.length > 0) {
        out.promptIds = [...new Set(src.promptIds.map(id => String(id || '').trim()).filter(Boolean))];
    }
    const audioLinkGroupId = typeof src.audioLinkGroupId === 'string' ? src.audioLinkGroupId.trim() : '';
    if (audioLinkGroupId) {
        out.audioLinkGroupId = audioLinkGroupId;
    }
    return out;
}

/**
 * 创建空白配音槽位（供手动新增台词槽位使用）
 * @param {Object} [params]
 * @returns {Object}
 */
export function createEmptyVoiceSlot({
    slotId = 'v1',
    para = 0,
    quote = '',
    at = 'after',
    lang = 'auto',
    speakerRef = null,
    text = '',
} = {}) {
    return normalizeVoiceSlot({
        slotId,
        anchor: {
            quote,
            para: Math.max(0, Math.trunc(Number(para) || 0)),
            occurrence: 0,
            at: normalizeVoiceAnchorAt(at, 'after'),
        },
        utterance: {
            speakerRef,
            text,
            emotion: 'neutral',
            tags: [],
            lang,
            speed: 1.0,
            providerOverride: '',
        },
        audios: [],
        activeAudioId: '',
    }, { defaultLang: lang });
}
