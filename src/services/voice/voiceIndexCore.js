// src/services/voice/voiceIndexCore.js
// 多引用音声索引纯核心逻辑（零 ST 依赖）：
//   按规范化音频路径索引全部聊天内生成语音（正文 + 番外），兼容 fork 聊天共享引用、
//   删除前多引用防误删判定、按聊天增量同步与未关联条目识别（绝不自动删除孤儿文件）。

import { normalizeAudioPath, normalizeAudioFormat } from './audioPathCore.js';

export const VOICE_INDEX_VERSION = 1;

export function createEmptyVoiceIndex() {
    return {
        version: VOICE_INDEX_VERSION,
        updatedAt: 0,
        items: {},
    };
}

function normalizeVoiceRef(raw, fallback = null) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const fb = fallback && typeof fallback === 'object' ? fallback : {};
    return {
        charName: String(src.charName ?? fb.charName ?? '').trim(),
        charId: String(src.charId ?? fb.charId ?? '').trim(),
        chatName: String(src.chatName ?? fb.chatName ?? '').trim(),
        mesId: Number.isFinite(Number(src.mesId ?? fb.mesId)) ? Math.trunc(Number(src.mesId ?? fb.mesId)) : 0,
        outerSwipeId: Number.isFinite(Number(src.outerSwipeId ?? fb.outerSwipeId)) ? Math.trunc(Number(src.outerSwipeId ?? fb.outerSwipeId)) : 0,
        planSwipeId: Number.isFinite(Number(src.planSwipeId ?? fb.planSwipeId)) ? Math.trunc(Number(src.planSwipeId ?? fb.planSwipeId)) : 0,
        extraGenName: String(src.extraGenName ?? fb.extraGenName ?? '').trim(),
        extraVersionId: (src.extraVersionId ?? fb.extraVersionId) ?? null,
        slotId: String(src.slotId ?? fb.slotId ?? '').trim(),
        audioId: String(src.audioId ?? fb.audioId ?? '').trim(),
    };
}

export function buildVoiceRefKey(ref) {
    return [
        ref.charName || '',
        ref.chatName || '',
        ref.mesId ?? 0,
        ref.outerSwipeId ?? 0,
        ref.planSwipeId ?? 0,
        ref.extraGenName || '',
        ref.extraVersionId ?? '',
        ref.slotId || '',
        ref.audioId || '',
    ].join('\0');
}

function refMatchesScope(ref, refScope = {}) {
    if (!ref || !refScope || typeof refScope !== 'object') return false;
    if (refScope.charName !== undefined && ref.charName !== String(refScope.charName || '').trim()) return false;
    if (refScope.chatName !== undefined && ref.chatName !== String(refScope.chatName || '').trim()) return false;
    if (refScope.mesId !== undefined && Number(ref.mesId) !== Number(refScope.mesId)) return false;
    if (refScope.outerSwipeId !== undefined && Number(ref.outerSwipeId) !== Number(refScope.outerSwipeId)) return false;
    if (refScope.planSwipeId !== undefined && Number(ref.planSwipeId) !== Number(refScope.planSwipeId)) return false;
    if (refScope.extraGenName !== undefined && String(ref.extraGenName || '') !== String(refScope.extraGenName || '')) return false;
    if (refScope.extraVersionId !== undefined && refScope.extraVersionId !== null && String(ref.extraVersionId ?? '') !== String(refScope.extraVersionId)) return false;
    if (refScope.slotId !== undefined && String(ref.slotId || '') !== String(refScope.slotId || '')) return false;
    if (refScope.audioId !== undefined && String(ref.audioId || '') !== String(refScope.audioId || '')) return false;
    return true;
}

function normalizeEntry(rawPath, rawEntry) {
    const path = normalizeAudioPath(rawEntry?.path || rawPath);
    if (!path) return null;
    const refs = [];
    const seen = new Set();
    if (Array.isArray(rawEntry?.refs)) {
        for (const r of rawEntry.refs) {
            const norm = normalizeVoiceRef(r);
            const key = buildVoiceRefKey(norm);
            if (seen.has(key)) continue;
            seen.add(key);
            refs.push(norm);
        }
    }
    const durNum = Number(rawEntry?.durationMs);
    const createdNum = Number(rawEntry?.createdAt);
    return {
        path,
        audioId: String(rawEntry?.audioId || '').trim(),
        format: normalizeAudioFormat(rawEntry?.format || path.split('.').pop() || 'mp3'),
        durationMs: Number.isFinite(durNum) && durNum > 0 ? Math.round(durNum) : 0,
        provider: String(rawEntry?.provider || 'fish').trim().toLowerCase() || 'fish',
        voiceName: String(rawEntry?.voiceName || '').trim(),
        charId: String(rawEntry?.charId || '').trim(),
        referenceId: String(rawEntry?.referenceId || '').trim(),
        model: String(rawEntry?.model || '').trim(),
        voiceId: String(rawEntry?.voiceId || '').trim(),
        textPreview: String(rawEntry?.textPreview || '').trim().slice(0, 80),
        createdAt: Number.isFinite(createdNum) && createdNum > 0 ? createdNum : 0,
        refs,
    };
}

/**
 * 规范化整份音声索引文档
 * @param {*} raw
 * @returns {Object}
 */
export function normalizeVoiceIndex(raw) {
    if (!raw || typeof raw !== 'object') return createEmptyVoiceIndex();
    const items = {};
    if (raw.items && typeof raw.items === 'object') {
        for (const [k, v] of Object.entries(raw.items)) {
            const norm = normalizeEntry(k, v);
            if (norm) items[norm.path] = norm;
        }
    }
    const updatedNum = Number(raw.updatedAt);
    return {
        version: VOICE_INDEX_VERSION,
        updatedAt: Number.isFinite(updatedNum) && updatedNum > 0 ? updatedNum : 0,
        items,
    };
}

/**
 * 扫描聊天消息数组中的全部 ccore 语音引用（正文 generators.voices + 番外 versionObj.voices）
 * @param {Array<Object>} messages
 * @param {{ charName?: string, chatName?: string }} [chatMeta]
 * @returns {Array<Object>}
 */
export function collectChatCcoreVoices(messages, { charName = '', chatName = '', charId = '' } = {}) {
    if (!Array.isArray(messages)) return [];
    const out = [];

    const scanPlan = (plan, mesId, outerSwipeId, planSwipeId, extraGenName, extraVersionId) => {
        const slots = Array.isArray(plan?.slots) ? plan.slots : [];
        for (const slot of slots) {
            if (!slot) continue;
            const voiceName = String(slot.utterance?.speakerRef?.name || '').trim();
            const textPreview = String(slot.utterance?.text || '').replace(/\s+/g, ' ').trim().slice(0, 80);
            const audios = Array.isArray(slot.audios) ? slot.audios : [];
            for (const aud of audios) {
                const path = normalizeAudioPath(aud?.path || '');
                if (!path) continue;
                out.push({
                    path,
                    audioId: String(aud.audioId || '').trim(),
                    format: normalizeAudioFormat(aud.format || path.split('.').pop() || 'mp3'),
                    durationMs: Number.isFinite(Number(aud.durationMs)) && Number(aud.durationMs) > 0 ? Math.round(Number(aud.durationMs)) : 0,
                    provider: String(aud.provider || 'fish').trim().toLowerCase() || 'fish',
                    voiceName,
                    referenceId: String(aud.referenceId || '').trim(),
                    model: String(aud.model || '').trim(),
                    voiceId: String(aud.voiceId || '').trim(),
                    textPreview,
                    createdAt: Number(aud.createdAt) || 0,
                    ref: normalizeVoiceRef({
                        charName,
                        charId,
                        chatName,
                        mesId,
                        outerSwipeId,
                        planSwipeId,
                        extraGenName,
                        extraVersionId,
                        slotId: String(slot.slotId || '').trim(),
                        audioId: String(aud.audioId || '').trim(),
                    }),
                });
            }
        }
    };

    for (let mesIdx = 0; mesIdx < messages.length; mesIdx++) {
        const msg = messages[mesIdx];
        const gens = msg?.ccore?.generators ?? msg?.extra?.ccore?.generators;
        if (!gens || typeof gens !== 'object') continue;

        const voicesBag = gens.voices;
        if (voicesBag && typeof voicesBag === 'object') {
            for (const [outerKey, outerNode] of Object.entries(voicesBag)) {
                const swipes = outerNode?.swipes;
                if (!swipes || typeof swipes !== 'object') continue;
                for (const [planKey, planObj] of Object.entries(swipes)) {
                    scanPlan(planObj, mesIdx, Number(outerKey) || 0, Number(planKey) || 0, '', null);
                }
            }
        }

        for (const [genName, genBag] of Object.entries(gens)) {
            if (genName === 'modules' || genName === 'images' || genName === 'voices' || !genBag || typeof genBag !== 'object') continue;
            for (const [outerKey, outerNode] of Object.entries(genBag)) {
                const swipes = outerNode?.swipes;
                if (!swipes || typeof swipes !== 'object') continue;
                for (const [verKey, verObj] of Object.entries(swipes)) {
                    const extraSwipes = verObj && typeof verObj === 'object' ? verObj.voices?.swipes : null;
                    if (!extraSwipes || typeof extraSwipes !== 'object') continue;
                    const parsedVer = Number(verKey);
                    const extraVerId = Number.isNaN(parsedVer) ? verKey : parsedVer;
                    for (const [planKey, planObj] of Object.entries(extraSwipes)) {
                        scanPlan(planObj, mesIdx, Number(outerKey) || 0, Number(planKey) || 0, genName, extraVerId);
                    }
                }
            }
        }
    }

    return out;
}

/**
 * 向索引写入或追加一条音声引用（原地更新 doc，返回规范化条目）
 */
export function upsertAudioInVoiceIndex(doc, audioMeta, ref) {
    const path = normalizeAudioPath(audioMeta?.path || '');
    if (!path || !doc || typeof doc !== 'object') return null;
    doc.items ||= {};
    const existing = normalizeEntry(path, doc.items[path] || { path });
    const normRef = normalizeVoiceRef(ref);

    if (audioMeta.audioId) existing.audioId = String(audioMeta.audioId).trim();
    if (audioMeta.format) existing.format = normalizeAudioFormat(audioMeta.format);
    if (Number.isFinite(Number(audioMeta.durationMs)) && Number(audioMeta.durationMs) > 0) {
        existing.durationMs = Math.round(Number(audioMeta.durationMs));
    }
    if (audioMeta.provider) existing.provider = String(audioMeta.provider).trim().toLowerCase();
    if (audioMeta.voiceName) existing.voiceName = String(audioMeta.voiceName).trim();
    if (audioMeta.charId) existing.charId = String(audioMeta.charId).trim();
    if (audioMeta.referenceId) existing.referenceId = String(audioMeta.referenceId).trim();
    if (audioMeta.model) existing.model = String(audioMeta.model).trim();
    if (audioMeta.voiceId) existing.voiceId = String(audioMeta.voiceId).trim();
    if (audioMeta.textPreview) existing.textPreview = String(audioMeta.textPreview).trim().slice(0, 80);
    if (Number(audioMeta.createdAt) > 0 && !existing.createdAt) existing.createdAt = Number(audioMeta.createdAt);

    const refKey = buildVoiceRefKey(normRef);
    if (!existing.refs.some(r => buildVoiceRefKey(r) === refKey)) {
        existing.refs.push(normRef);
    }

    doc.items[path] = existing;
    doc.updatedAt = Date.now();
    return existing;
}

/**
 * 写入/更新一条「无聊天引用」的孤立音声条目（如角色库试听音频）。
 * 不新增 refs（保持孤立态，由「音声管理」未关联分组展示）；可写入角色 id / 角色名便于按角色分类。
 */
export function upsertOrphanVoiceInIndex(doc, audioMeta = {}) {
    const path = normalizeAudioPath(audioMeta?.path || '');
    if (!path || !doc || typeof doc !== 'object') return null;
    doc.items ||= {};
    const existing = normalizeEntry(path, doc.items[path] || { path });
    if (audioMeta.audioId) existing.audioId = String(audioMeta.audioId).trim();
    if (audioMeta.format) existing.format = normalizeAudioFormat(audioMeta.format);
    if (Number.isFinite(Number(audioMeta.durationMs)) && Number(audioMeta.durationMs) > 0) {
        existing.durationMs = Math.round(Number(audioMeta.durationMs));
    }
    if (audioMeta.provider) existing.provider = String(audioMeta.provider).trim().toLowerCase();
    if (audioMeta.voiceName) existing.voiceName = String(audioMeta.voiceName).trim();
    if (audioMeta.charId) existing.charId = String(audioMeta.charId).trim();
    if (audioMeta.referenceId) existing.referenceId = String(audioMeta.referenceId).trim();
    if (audioMeta.model) existing.model = String(audioMeta.model).trim();
    if (audioMeta.voiceId) existing.voiceId = String(audioMeta.voiceId).trim();
    if (audioMeta.textPreview) existing.textPreview = String(audioMeta.textPreview).trim().slice(0, 80);
    if (Number(audioMeta.createdAt) > 0 && !existing.createdAt) existing.createdAt = Number(audioMeta.createdAt);
    doc.items[path] = existing;
    doc.updatedAt = Date.now();
    return existing;
}

/**
 * 用当前聊天全量扫描结果替换索引中该聊天的旧引用（保留其他聊天的引用及孤儿条目，绝不自动删除）
 */
export function replaceChatRefsInVoiceIndex(doc, { charName = '', chatName = '', charId = '' } = {}, collectedList = []) {
    if (!doc || typeof doc !== 'object') return { addedRefs: 0, removedRefs: 0, totalItems: 0 };
    doc.items ||= {};
    const cName = String(charName || '').trim();
    const sName = String(chatName || '').trim();
    const cId = String(charId || '').trim();

    let removedRefs = 0;
    for (const [path, entry] of Object.entries(doc.items)) {
        if (!entry || !Array.isArray(entry.refs)) continue;
        const before = entry.refs.length;
        entry.refs = entry.refs.filter(r => !(r.charName === cName && r.chatName === sName));
        removedRefs += before - entry.refs.length;
        doc.items[path] = entry;
    }

    let addedRefs = 0;
    for (const item of (Array.isArray(collectedList) ? collectedList : [])) {
        if (!item?.path || !item?.ref) continue;
        upsertAudioInVoiceIndex(doc, item, { ...item.ref, charName: cName, chatName: sName, charId: cId });
        addedRefs += 1;
    }

    doc.updatedAt = Date.now();
    return {
        addedRefs,
        removedRefs,
        totalItems: Object.keys(doc.items).length,
    };
}

/**
 * 从索引指定音频条目移除一条匹配 refScope 的引用（引用归零时保留条目作为「未关联」，绝不自动删磁盘文件）
 */
export function removeRefFromVoiceIndex(doc, path, refScope = {}) {
    const normPath = normalizeAudioPath(path);
    if (!normPath || !doc?.items?.[normPath]) return false;
    const entry = doc.items[normPath];
    const before = Array.isArray(entry.refs) ? entry.refs.length : 0;
    if (before === 0) return false;
    entry.refs = entry.refs.filter(r => !refMatchesScope(r, refScope));
    const removed = entry.refs.length < before;
    if (removed) doc.updatedAt = Date.now();
    return removed;
}

/**
 * 统计索引中除 refScope 外仍引用该音频路径的数量
 */
export function countOtherVoiceRefsInIndex(doc, path, refScope = {}) {
    const normPath = normalizeAudioPath(path);
    if (!normPath || !doc?.items?.[normPath]) return 0;
    const refs = Array.isArray(doc.items[normPath].refs) ? doc.items[normPath].refs : [];
    const hasScope = refScope && typeof refScope === 'object' && Object.keys(refScope).some(k => refScope[k] !== undefined && refScope[k] !== null);
    if (!hasScope) return refs.length;
    let count = 0;
    for (const r of refs) {
        if (!refMatchesScope(r, refScope)) count += 1;
    }
    return count;
}

/**
 * 列出索引中所有已无聊天引用的条目（「未关联」，仅展示，绝不自动删除）
 */
export function findOrphanVoiceEntries(doc) {
    const items = doc?.items && typeof doc.items === 'object' ? Object.values(doc.items) : [];
    return items.filter(entry => entry && (!Array.isArray(entry.refs) || entry.refs.length === 0));
}

/**
 * 从索引文档中删除条目（仅在用户显式确认删除磁盘文件后调用）
 */
export function deleteEntryFromVoiceIndex(doc, path) {
    const normPath = normalizeAudioPath(path);
    if (!normPath || !doc?.items || !Object.prototype.hasOwnProperty.call(doc.items, normPath)) return false;
    delete doc.items[normPath];
    doc.updatedAt = Date.now();
    return true;
}

/**
 * 批量补录/更新索引条目的 referenceId / model / voiceId（供手动工具箱补录使用）
 * @param {Object} doc
 * @param {string[]} paths
 * @param {{ referenceId?: string, model?: string, voiceId?: string, overwrite?: boolean }} [patch]
 * @returns {{ updated: number, matched: number }}
 */
export function batchUpdateVoiceIndexMetadata(doc, paths = [], { referenceId, model, voiceId, overwrite = true } = {}) {
    if (!doc || typeof doc !== 'object' || !doc.items || typeof doc.items !== 'object') {
        return { updated: 0, matched: 0 };
    }
    const hasRefId = referenceId !== undefined;
    const cleanRefId = hasRefId ? String(referenceId ?? '').trim() : '';
    const hasModel = typeof model === 'string' && model.trim().length > 0;
    const cleanModel = hasModel ? model.trim() : '';
    const hasVoiceId = typeof voiceId === 'string' && voiceId.trim().length > 0;
    const cleanVoiceId = hasVoiceId ? voiceId.trim() : '';

    const seen = new Set();
    let matched = 0;
    let updated = 0;
    for (const rawPath of (Array.isArray(paths) ? paths : [])) {
        const p = normalizeAudioPath(rawPath);
        if (!p || seen.has(p)) continue;
        seen.add(p);
        if (!Object.prototype.hasOwnProperty.call(doc.items, p)) continue;
        const entry = doc.items[p];
        if (!entry || typeof entry !== 'object') continue;
        matched += 1;
        let changed = false;
        if (hasRefId && (overwrite || !String(entry.referenceId || '').trim())) {
            if (String(entry.referenceId || '') !== cleanRefId) {
                entry.referenceId = cleanRefId;
                changed = true;
            }
        }
        if (hasModel && (overwrite || !String(entry.model || '').trim())) {
            if (String(entry.model || '') !== cleanModel) {
                entry.model = cleanModel;
                changed = true;
            }
        }
        if (hasVoiceId && (overwrite || !String(entry.voiceId || '').trim())) {
            if (String(entry.voiceId || '') !== cleanVoiceId) {
                entry.voiceId = cleanVoiceId;
                changed = true;
            }
        }
        if (changed) updated += 1;
    }
    if (updated > 0) doc.updatedAt = Date.now();
    return { updated, matched };
}
