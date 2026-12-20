// src/services/voice/voicePlanParser.js
// 正文配音规划协议解析器（零 ST 依赖）：
//   <ccore_voice>
//   [line|pos:正文原句片段|at:after|speaker:角色A|emotion:sad|tags:sigh,whisper|speed:0.95|lang:zh]
//   [sigh] 你终于回来了……[whisper] 我还以为你不会来了。
//   </ccore_voice>
//
// 头部 [line|...] 属性行 + 换行台词体的结构，彻底避免台词体内的 [tag] / | / : 解析冲突。

import { parsePipeKeyValues } from '../image/imagePlanParser.js';
import {
    splitPlainTextToParagraphs,
    computeAnchorForQuote,
    findAllQuoteMatches,
} from '../image/paragraphAnchor.js';
import { normalizeAudioPath } from './audioPathCore.js';
import { normalizeVoiceSlot, normalizeVoiceAnchorAt, VOICE_LANGS_ALLOWED } from './voicePlanModel.js';

const LINE_KNOWN_KEYS = new Set([
    'id', 'slot', 'slotid', 'pos', 'quote', 'at', 'occ', 'occurrence',
    'speaker', 'voice', 'name', 'emotion', 'tags', 'speed', 'lang', 'provider',
]);

const LINE_HEADER_RE = /^\s*\[line\|([^\]]+)\]\s*$/i;

function extractVoiceBlocks(rawText) {
    const blocks = [];
    const tagRe = /<ccore_voice(?:\s[^>]*)?>([\s\S]*?)<\/ccore_voice>/gi;
    let match;
    while ((match = tagRe.exec(rawText)) !== null) {
        if (match[1] && match[1].trim()) {
            blocks.push(match[1]);
        }
    }
    if (blocks.length > 0) return blocks;

    // 兜底：无外层标签包裹但存在行首 [line|...]
    if (/^\s*\[line\|[^\]]+\]\s*$/im.test(rawText)) {
        return [rawText];
    }
    return [];
}

function splitBlockIntoLineEntries(blockText) {
    const lines = String(blockText || '').replace(/\r\n?/g, '\n').split('\n');
    const entries = [];
    let current = null;

    for (const rawLine of lines) {
        const headerMatch = rawLine.match(LINE_HEADER_RE);
        if (headerMatch) {
            if (current) {
                entries.push(current);
            }
            current = {
                headerInner: `line|${headerMatch[1]}`,
                bodyLines: [],
            };
            continue;
        }
        if (current) {
            current.bodyLines.push(rawLine);
        }
    }
    if (current) {
        entries.push(current);
    }

    return entries.map(e => ({
        headerInner: e.headerInner,
        bodyText: e.bodyLines.join('\n').trim(),
    }));
}

/**
 * 解析规划 AI 输出文本为结构化 VoiceSlot 数组，并计算正文锚点（para / occurrence）。
 * @param {string} rawText
 * @param {Object} [options]
 * @param {Array} [options.paragraphs]
 * @param {string} [options.messageText='']
 * @param {string} [options.defaultLang='auto']
 * @param {(speakerName: string) => ({ id?: string, voiceId?: string, name?: string }|null)} [options.resolveVoiceRef]
 * @returns {{ slots: Array, warnings: string[], errors: string[], blockCount: number, explicitSlotIds: string[] }}
 */
export function parseVoicePlanText(rawText, options = {}) {
    const warnings = [];
    const errors = [];
    const text = typeof rawText === 'string' ? rawText.trim() : '';
    if (!text) {
        errors.push('配音规划文本为空');
        return { slots: [], warnings, errors, blockCount: 0, explicitSlotIds: [] };
    }

    const defaultLangRaw = String(options.defaultLang || 'auto').trim().toLowerCase();
    const defaultLang = VOICE_LANGS_ALLOWED.includes(defaultLangRaw) ? defaultLangRaw : 'auto';
    const paragraphs = Array.isArray(options.paragraphs)
        ? options.paragraphs
        : splitPlainTextToParagraphs(options.messageText || '');

    const rawBlocks = extractVoiceBlocks(text);
    if (rawBlocks.length === 0) {
        errors.push('未检测到有效的 <ccore_voice>...</ccore_voice> 或 [line|...] 配音标签');
        return { slots: [], warnings, errors, blockCount: 0, explicitSlotIds: [] };
    }

    const rawEntries = [];
    for (let bi = 0; bi < rawBlocks.length; bi++) {
        const parsed = splitBlockIntoLineEntries(rawBlocks[bi]);
        if (parsed.length === 0) {
            warnings.push(`第 ${bi + 1} 个 <ccore_voice> 块未找到 [line|...] 属性行，已跳过`);
            continue;
        }
        rawEntries.push(...parsed);
    }

    if (rawEntries.length === 0) {
        errors.push('所有配音块均缺少有效的 [line|...] 属性行');
        return { slots: [], warnings, errors, blockCount: rawBlocks.length, explicitSlotIds: [] };
    }

    const usedSlotIds = new Set();
    const explicitSlotIds = [];
    const explicitIdRe = /^[a-zA-Z0-9_-]{1,32}$/;

    const prepared = rawEntries.map((entry, idx) => {
        const kv = parsePipeKeyValues(entry.headerInner, LINE_KNOWN_KEYS);
        const rawExplicitId = String(kv.id || kv.slot || kv.slotid || '').trim();
        let reservedId = '';
        if (rawExplicitId && explicitIdRe.test(rawExplicitId) && !usedSlotIds.has(rawExplicitId)) {
            reservedId = rawExplicitId;
            usedSlotIds.add(rawExplicitId);
        }
        return { idx: idx + 1, kv, bodyText: entry.bodyText, reservedId };
    });

    const allocateSlotId = (reservedId) => {
        if (reservedId) {
            explicitSlotIds.push(reservedId);
            return reservedId;
        }
        let n = 1;
        while (usedSlotIds.has(`v${n}`)) n += 1;
        const generated = `v${n}`;
        usedSlotIds.add(generated);
        return generated;
    };

    const autoQuoteCount = new Map();
    const slots = [];

    for (const item of prepared) {
        const { idx, kv, bodyText, reservedId } = item;
        if (!bodyText) {
            warnings.push(`第 ${idx} 句配音台词体为空，已跳过`);
            continue;
        }

        const quote = (kv.pos || kv.quote || '').trim();
        const at = normalizeVoiceAnchorAt(kv.at, 'after');

        let preferredOcc;
        const rawOcc = kv.occurrence ?? kv.occ;
        if (rawOcc !== undefined && rawOcc !== '') {
            const occNum = Number(rawOcc);
            if (Number.isInteger(occNum) && occNum >= 0) {
                preferredOcc = occNum;
            }
        } else if (quote) {
            const seenCount = autoQuoteCount.get(quote) || 0;
            preferredOcc = seenCount;
            autoQuoteCount.set(quote, seenCount + 1);
        }

        const anchorCalc = computeAnchorForQuote(paragraphs, quote, at, preferredOcc);
        if (quote && paragraphs.length > 0 && !anchorCalc.matched) {
            const hits = findAllQuoteMatches(paragraphs, quote);
            if (hits.length === 0) {
                warnings.push(`第 ${idx} 句定位片段未在当前正文找到，将回退至末尾（${quote.slice(0, 20)}）`);
            }
        }

        const speakerName = (kv.speaker || kv.voice || kv.name || '').trim();
        let speakerRef = null;
        if (speakerName) {
            let resolved = null;
            if (typeof options.resolveVoiceRef === 'function') {
                resolved = options.resolveVoiceRef(speakerName);
            }
            if (resolved && typeof resolved === 'object') {
                speakerRef = {
                    voiceId: String(resolved.id || resolved.voiceId || '').trim(),
                    name: String(resolved.name || speakerName).trim(),
                };
            } else {
                speakerRef = { voiceId: '', name: speakerName };
                warnings.push(`第 ${idx} 句声线「${speakerName}」未在角色库配置声线，将不触发 TTS 合成`);
            }
        }

        const tags = String(kv.tags || '')
            .split(/[,，]/)
            .map(t => t.replace(/[\[\]()]/g, '').trim())
            .filter(Boolean);
        const speedRaw = Number(kv.speed);
        const speed = Number.isFinite(speedRaw) ? speedRaw : 1.0;

        const slot = normalizeVoiceSlot({
            slotId: allocateSlotId(reservedId),
            anchor: {
                quote: anchorCalc.quote,
                para: anchorCalc.para,
                occurrence: anchorCalc.occurrence,
                at: anchorCalc.at,
            },
            utterance: {
                speakerRef,
                text: bodyText,
                emotion: kv.emotion || 'neutral',
                tags,
                lang: kv.lang || defaultLang,
                speed,
                providerOverride: kv.provider || '',
            },
            audios: [],
            activeAudioId: '',
        }, { index: slots.length, defaultLang });

        slots.push(slot);
    }

    if (slots.length === 0 && errors.length === 0) {
        errors.push('所有配音条目均无效，未生成可用槽位');
    }

    return {
        slots,
        warnings,
        errors,
        blockCount: rawBlocks.length,
        explicitSlotIds,
    };
}

/**
 * 将结构化 VoicePlan 序列化回 <ccore_voice> + [line|...] + 换行台词体格式（往返编辑）
 * @param {Object} plan
 * @returns {string}
 */
export function serializeVoicePlanToTags(plan) {
    const slots = Array.isArray(plan?.slots) ? plan.slots : [];
    if (slots.length === 0) return '';

    const san = (s) => String(s ?? '').replace(/[\r\n|]+/g, ' ').trim();
    const blocks = slots.map((slot) => {
        const anchor = slot?.anchor || {};
        const utt = slot?.utterance || {};
        const parts = ['line'];
        if (san(slot?.slotId)) parts.push(`id:${san(slot.slotId)}`);
        if (san(anchor.quote)) parts.push(`pos:${san(anchor.quote)}`);
        parts.push(`at:${normalizeVoiceAnchorAt(anchor.at, 'after')}`);
        if (Number.isInteger(anchor.occurrence) && anchor.occurrence > 0) {
            parts.push(`occ:${anchor.occurrence}`);
        }
        const speakerName = san(utt.speakerRef?.name || '');
        if (speakerName) parts.push(`speaker:${speakerName}`);
        if (san(utt.emotion) && san(utt.emotion) !== 'neutral') {
            parts.push(`emotion:${san(utt.emotion)}`);
        }
        if (Array.isArray(utt.tags) && utt.tags.length > 0) {
            parts.push(`tags:${utt.tags.map(san).filter(Boolean).join(',')}`);
        }
        if (Number.isFinite(Number(utt.speed)) && Math.abs(Number(utt.speed) - 1.0) > 0.001) {
            parts.push(`speed:${Number(utt.speed)}`);
        }
        if (san(utt.lang) && san(utt.lang) !== 'auto') {
            parts.push(`lang:${san(utt.lang)}`);
        }
        if (san(utt.providerOverride)) {
            parts.push(`provider:${san(utt.providerOverride)}`);
        }
        return `[${parts.join('|')}]\n${String(utt.text || '').trim()}`;
    });

    return blocks.map(b => `<ccore_voice>\n${b}\n</ccore_voice>`).join('\n\n');
}

/**
 * 生成配音方案摘要文本（供生成记录面板查看）
 * @param {Object} plan
 * @returns {string}
 */
export function formatVoicePlanSummary(plan) {
    const slots = Array.isArray(plan?.slots) ? plan.slots : [];
    if (slots.length === 0) return '（无有效配音槽位）';
    return slots.map((slot, idx) => {
        const a = slot.anchor || {};
        const u = slot.utterance || {};
        const speaker = u.speakerRef?.name || '默认声线';
        const audioCount = Array.isArray(slot.audios) ? slot.audios.length : 0;
        const atLabel = a.at === 'before' ? '段前' : (a.at === 'inside' ? '当段' : '段后');
        const lines = [
            `[${idx + 1}] ${slot.slotId} · ${speaker} · 段落 #${(a.para ?? 0) + 1} (${atLabel}) · ${u.lang || 'auto'} · 音频 ${audioCount} 条`,
        ];
        if (a.quote) lines.push(`  定位: ${a.quote}`);
        lines.push(`  台词: ${u.text}`);
        return lines.join('\n');
    }).join('\n\n');
}

/**
 * 纯函数：编辑配音方案文本重解析后，保留既有槽位中的 audios 与 activeAudioId。
 * 优先级：1) 显式 slotId → 2) quote+speaker+text → 3) 无显式 id 且数量一致时按索引兜底。
 */
export function preserveAudiosOnEditedSlots(parsedSlots = [], prevSlots = [], { explicitSlotIds = null } = {}) {
    const nextList = Array.isArray(parsedSlots) ? parsedSlots : [];
    const oldList = Array.isArray(prevSlots) ? prevSlots : [];
    if (oldList.length === 0) return nextList;

    const hasExplicitMeta = Array.isArray(explicitSlotIds) || explicitSlotIds instanceof Set;
    const explicitSet = hasExplicitMeta ? new Set(explicitSlotIds) : null;

    const matchedPrevIdx = new Array(nextList.length).fill(-1);
    const consumedPrev = new Set();

    for (let i = 0; i < nextList.length; i++) {
        const sid = String(nextList[i]?.slotId || '').trim();
        if (!sid) continue;
        if (explicitSet && !explicitSet.has(sid)) continue;
        const pIdx = oldList.findIndex((p, j) => !consumedPrev.has(j) && p && String(p.slotId || '').trim() === sid);
        if (pIdx >= 0) {
            matchedPrevIdx[i] = pIdx;
            consumedPrev.add(pIdx);
        }
    }

    const sigOf = (s) => `${String(s?.anchor?.quote || '').trim()}::${String(s?.utterance?.speakerRef?.name || '').trim()}::${String(s?.utterance?.text || '').trim()}`;
    for (let i = 0; i < nextList.length; i++) {
        if (matchedPrevIdx[i] >= 0) continue;
        const sig = sigOf(nextList[i]);
        if (sig === '::::') continue;
        const pIdx = oldList.findIndex((p, j) => !consumedPrev.has(j) && p && sigOf(p) === sig);
        if (pIdx >= 0) {
            matchedPrevIdx[i] = pIdx;
            consumedPrev.add(pIdx);
        }
    }

    if ((!explicitSet || explicitSet.size === 0) && nextList.length === oldList.length) {
        for (let i = 0; i < nextList.length; i++) {
            if (matchedPrevIdx[i] >= 0) continue;
            if (!consumedPrev.has(i) && oldList[i]) {
                matchedPrevIdx[i] = i;
                consumedPrev.add(i);
            }
        }
    }

    return nextList.map((slot, i) => {
        const pIdx = matchedPrevIdx[i];
        if (pIdx < 0) return slot;
        const prev = oldList[pIdx];
        return {
            ...slot,
            audios: Array.isArray(prev.audios) ? prev.audios : [],
            activeAudioId: prev.activeAudioId || '',
        };
    });
}

/**
 * 零 ST 依赖纯函数：统计聊天消息数组（正文 generators.voices + 番外 versionObj.voices）中
 * 除 refScope 外仍引用 targetPath 的槽位音频数量（用于删除音频防误删守护）。
 * @param {Array<Object>} messages
 * @param {string} targetPath
 * @param {{ mesId?: number, outerSwipeId?: number|string, planSwipeId?: number|string, slotId?: string, audioId?: string, extraGenName?: string }} [refScope]
 * @returns {number}
 */
export function countOtherChatAudioRefs(messages, targetPath, refScope = {}) {
    const normTarget = normalizeAudioPath(targetPath).toLowerCase();
    if (!normTarget || !Array.isArray(messages)) return 0;

    const hasScope = refScope && refScope.mesId !== undefined && refScope.mesId !== null;
    const scMes = hasScope ? Number(refScope.mesId) : -1;
    const scOuter = hasScope && refScope.outerSwipeId !== undefined ? String(refScope.outerSwipeId) : null;
    const scPlan = hasScope && refScope.planSwipeId !== undefined ? String(refScope.planSwipeId) : null;
    const scSlot = hasScope && refScope.slotId ? String(refScope.slotId) : null;
    const scAudio = hasScope && refScope.audioId ? String(refScope.audioId) : null;
    const scExtra = String(refScope?.extraGenName || '');

    let count = 0;

    const scanPlan = (plan, mesIdx, outerKey, planKey, extraGenName) => {
        const slots = Array.isArray(plan?.slots) ? plan.slots : [];
        for (const slot of slots) {
            const audios = Array.isArray(slot?.audios) ? slot.audios : [];
            for (const aud of audios) {
                if (normalizeAudioPath(aud?.path || '').toLowerCase() !== normTarget) continue;
                const isSelf = hasScope
                    && mesIdx === scMes
                    && extraGenName === scExtra
                    && (scOuter === null || outerKey === scOuter)
                    && (scPlan === null || planKey === scPlan)
                    && (scSlot === null || String(slot?.slotId || '') === scSlot)
                    && (scAudio === null || String(aud?.audioId || '') === scAudio);
                if (!isSelf) count += 1;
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
                    scanPlan(planObj, mesIdx, String(outerKey), String(planKey), '');
                }
            }
        }

        // 同时兼容未来 V3 番外 versionObj.voices
        for (const [genName, genBag] of Object.entries(gens)) {
            if (genName === 'modules' || genName === 'images' || genName === 'voices' || !genBag || typeof genBag !== 'object') continue;
            for (const [outerKey, outerNode] of Object.entries(genBag)) {
                const swipes = outerNode?.swipes;
                if (!swipes || typeof swipes !== 'object') continue;
                for (const verObj of Object.values(swipes)) {
                    const extraSwipes = verObj && typeof verObj === 'object' ? verObj.voices?.swipes : null;
                    if (!extraSwipes || typeof extraSwipes !== 'object') continue;
                    for (const [planKey, planObj] of Object.entries(extraSwipes)) {
                        scanPlan(planObj, mesIdx, String(outerKey), String(planKey), genName);
                    }
                }
            }
        }
    }

    return count;
}
