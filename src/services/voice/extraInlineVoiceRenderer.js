// src/services/voice/extraInlineVoiceRenderer.js
// 番外阅读器句末内联配音线框胶囊渲染器（镜像 inlineVoiceRenderer.js，支持 iframe doc 注入）。

import configManager from '../../singleton/configManager.js';
import { ensureHostUiCss } from '../../shared/hostUiStyle.js';
import {
    VOICE_CARD_ATTR,
    extractDomParagraphs,
    locateAnchorInParagraphs,
} from '../image/paragraphAnchor.js';
import { resolveSlotsToParagraphTargets } from './sentenceMatcherCore.js';
import {
    getExtraActiveVoicePlan,
    switchExtraVoiceSlotActiveAudio,
    readExtraVoicePlanVersion,
} from './extraVoiceStore.js';
import {
    getExtraVoiceSlotRuntimeState,
    abortExtraVoiceSlotSynthesis,
    synthesizeExtraSlotVoice,
} from './extraVoiceService.js';
import { isSlotVoiceConfigured } from './slotVoiceService.js';
import {
    getPlaybackState,
    makePlaybackKey,
    toggleExtraPlayback,
} from './voicePlayer.js';
import { ensureInlineImageCss } from '../../ui/imageSlotEditorModal.js';
import { ensureInlineVoiceCss, openVoiceSlotEditor } from '../../ui/voiceSlotEditorModal.js';
import { ensureFontAwesomeInDoc } from '../image/extraInlineImageRenderer.js';

const INLINE_WRAPPER_TAGS = new Set(['EM', 'SPAN', 'CODE', 'I', 'B', 'STRONG']);

function isSlotPlayableOrSaved(slot, voiceConfig = null) {
    if (!slot || typeof slot !== 'object') return false;
    const hasAudio = Array.isArray(slot.audios) && slot.audios.length > 0;
    return hasAudio || isSlotVoiceConfigured(slot, voiceConfig);
}

function makeBtn(targetDoc, iconClass, title, onClick, extraClass = '') {
    const btn = targetDoc.createElement('button');
    btn.type = 'button';
    btn.className = `ccore-cc-btn${extraClass ? ` ${extraClass}` : ''}`;
    if (title) btn.title = title;
    btn.innerHTML = `<i class="${iconClass}"></i>`;
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick?.(e);
    });
    return btn;
}

function buildExtraSlotPill({ targetDoc, slot, ctx, runtime, pbState, onPlanChanged }) {
    const { mesId, genName, outerSwipeId, extraVersionId, planSwipeId, sourceText, containerEl } = ctx;
    const slotId = slot.slotId;
    const audios = Array.isArray(slot.audios) ? slot.audios : [];
    const activeAudio = audios.length > 0
        ? (audios.find(a => a.audioId === slot.activeAudioId) || audios[audios.length - 1])
        : null;
    const activeIdx = audios.length > 0
        ? Math.max(0, audios.findIndex(a => a.audioId === slot.activeAudioId))
        : -1;
    const isSynth = runtime.status === 'synthesizing';
    const hasErr = runtime.status === 'error' && Boolean(runtime.error);
    const playKey = activeAudio
        ? makePlaybackKey({ mesId, outerSwipeId, planSwipeId, slotId, audioId: activeAudio.audioId, extraGenName: genName, extraVersionId })
        : '';
    const isPlaying = Boolean(playKey && pbState.currentKey === playKey && pbState.status === 'playing');
    const isPaused = Boolean(playKey && pbState.currentKey === playKey && pbState.status === 'paused');

    const classes = ['ccore-cc-pill', 'ccore-voice-inline-pill'];
    if (activeAudio) classes.push('is-ready');
    if (isSynth) classes.push('is-synthesizing');
    if (hasErr) classes.push('is-error');
    if (isPlaying) classes.push('is-playing');
    if (isPaused) classes.push('is-paused');

    const pill = targetDoc.createElement('span');
    pill.className = classes.join(' ');
    pill.setAttribute(VOICE_CARD_ATTR, 'slot');
    pill.setAttribute('data-slot-id', slotId);
    pill.addEventListener('click', (e) => e.stopPropagation());

    const speaker = String(slot.utterance?.speakerRef?.name || '').trim();
    const speakerPrefix = speaker ? `${speaker} · ` : '';

    if (isSynth) {
        pill.appendChild(makeBtn(targetDoc, 'fa-solid fa-spinner fa-spin', `${speakerPrefix}正在合成（点击中止）`, () => {
            abortExtraVoiceSlotSynthesis(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId);
        }));
        if (audios.length > 1) {
            const verWrap = targetDoc.createElement('span');
            verWrap.className = 'ccore-voice-ver-wrap';
            verWrap.appendChild(makeBtn(targetDoc, 'fa-solid fa-chevron-left', '上一版本', () => {
                switchExtraVoiceSlotActiveAudio(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, -1);
                onPlanChanged?.();
            }));
            const cnt = targetDoc.createElement('span');
            cnt.className = 'ccore-voice-ver-counter';
            cnt.textContent = `${activeIdx + 1}/${audios.length}`;
            verWrap.appendChild(cnt);
            verWrap.appendChild(makeBtn(targetDoc, 'fa-solid fa-chevron-right', '下一版本', () => {
                switchExtraVoiceSlotActiveAudio(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, 1);
                onPlanChanged?.();
            }));
            pill.appendChild(verWrap);
        }
        if (activeAudio) {
            pill.appendChild(makeBtn(targetDoc, 'fa-solid fa-rotate-right', `${speakerPrefix}正在重合成…`, () => {
                abortExtraVoiceSlotSynthesis(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId);
            }));
        }
    } else if (hasErr) {
        pill.appendChild(makeBtn(targetDoc, 'fa-solid fa-triangle-exclamation', `${speakerPrefix}合成失败（点击重试）：${runtime.error || ''}`, () => {
            synthesizeExtraSlotVoice(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, { autoPlay: true });
        }, 'danger'));
    } else if (activeAudio) {
        const durText = activeAudio.durationMs > 0 ? ` (${(activeAudio.durationMs / 1000).toFixed(1)}s)` : '';
        pill.appendChild(makeBtn(targetDoc, isPlaying ? 'fa-solid fa-pause' : 'fa-solid fa-play', isPlaying ? `${speakerPrefix}暂停` : `${speakerPrefix}播放${durText}`, () => {
            toggleExtraPlayback({
                mesId,
                genName,
                outerSwipeId,
                extraVersionId,
                planSwipeId,
                slotId,
                audio: activeAudio,
                readPlanFn: () => readExtraVoicePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId),
                sourceText,
                viewport: { targetDoc, containerEl },
            });
        }, isPlaying ? 'is-playing' : ''));

        if (audios.length > 1) {
            const verWrap = targetDoc.createElement('span');
            verWrap.className = 'ccore-voice-ver-wrap';
            verWrap.appendChild(makeBtn(targetDoc, 'fa-solid fa-chevron-left', '上一版本', () => {
                switchExtraVoiceSlotActiveAudio(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, -1);
                onPlanChanged?.();
            }));
            const cnt = targetDoc.createElement('span');
            cnt.className = 'ccore-voice-ver-counter';
            cnt.textContent = `${activeIdx + 1}/${audios.length}`;
            verWrap.appendChild(cnt);
            verWrap.appendChild(makeBtn(targetDoc, 'fa-solid fa-chevron-right', '下一版本', () => {
                switchExtraVoiceSlotActiveAudio(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, 1);
                onPlanChanged?.();
            }));
            pill.appendChild(verWrap);
        }

        pill.appendChild(makeBtn(targetDoc, 'fa-solid fa-rotate-right', `${speakerPrefix}重新合成新版本`, () => {
            synthesizeExtraSlotVoice(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, { autoPlay: true });
        }));
    } else {
        pill.appendChild(makeBtn(targetDoc, 'fa-solid fa-play', `${speakerPrefix}生成并播放配音`, () => {
            synthesizeExtraSlotVoice(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, { autoPlay: true });
        }));
    }

    pill.appendChild(makeBtn(targetDoc, 'fa-solid fa-pen-to-square', `${speakerPrefix}编辑配音槽位`, () => {
        openVoiceSlotEditor({
            mesId,
            outerSwipeId,
            planSwipeId,
            slotId,
            hostDoc: targetDoc,
            extraTarget: {
                genName,
                extraVersionId,
                sourceText,
                onChanged: () => onPlanChanged?.(),
            },
        });
    }));

    return pill;
}

function collectTextNodes(paragraph) {
    const entries = [];
    let rawOffset = 0;
    const walk = (node) => {
        if (!node) return;
        if (node.nodeType === 3) {
            const len = node.textContent ? node.textContent.length : 0;
            if (len > 0) {
                entries.push({ node, start: rawOffset, end: rawOffset + len });
                rawOffset += len;
            }
            return;
        }
        if (node.nodeType !== 1 || node.hasAttribute?.(VOICE_CARD_ATTR)) return;
        const tag = String(node.nodeName || '').toUpperCase();
        if (tag === 'SCRIPT' || tag === 'STYLE') return;
        if (tag === 'BR') { rawOffset += 1; return; }
        for (const ch of (node.childNodes || [])) walk(ch);
    };
    if (paragraph?.blockEl) walk(paragraph.blockEl);
    else if (paragraph?.insertBeforeNode && paragraph?.insertAfterNode) {
        let cur = paragraph.insertBeforeNode;
        while (cur) {
            walk(cur);
            if (cur === paragraph.insertAfterNode) break;
            cur = cur.nextSibling;
        }
    }
    let rawText = '';
    let prevEnd = 0;
    for (const e of entries) {
        if (e.start > prevEnd) rawText += '\n'.repeat(e.start - prevEnd);
        rawText += e.node.textContent || '';
        prevEnd = e.end;
    }
    const leadTrim = rawText.length - rawText.trimStart().length;
    return entries.map(e => ({ node: e.node, start: e.start - leadTrim, end: e.end - leadTrim }));
}

function insertPillAtEnd(paragraph, range, pillEl) {
    const entries = collectTextNodes(paragraph);
    let targetEntry = null;
    for (let i = entries.length - 1; i >= 0; i--) {
        if (entries[i].start < range.end) {
            targetEntry = entries[i];
            break;
        }
    }
    if (!targetEntry?.node?.parentNode) return false;
    const node = targetEntry.node;
    const parent = node.parentNode;
    const boundary = paragraph.blockEl || parent;
    if (range.end >= targetEntry.end && parent !== boundary && INLINE_WRAPPER_TAGS.has(String(parent.nodeName || '').toUpperCase())) {
        parent.parentNode?.insertBefore(pillEl, parent.nextSibling);
        return true;
    }
    const splitOffset = Math.min(node.textContent.length, Math.max(0, range.end - targetEntry.start));
    if (splitOffset < node.textContent.length) {
        const afterNode = node.splitText(splitOffset);
        parent.insertBefore(pillEl, afterNode);
    } else {
        parent.insertBefore(pillEl, node.nextSibling);
    }
    return true;
}

export function renderExtraInlineVoicesInContainer(targetDoc, containerEl, {
    mesId,
    genName,
    outerSwipeId,
    extraVersionId,
    sourceText = '',
    onPlanChanged = null,
} = {}) {
    if (!targetDoc || !containerEl) return;
    containerEl.querySelectorAll(`[${VOICE_CARD_ATTR}]`).forEach(el => el.remove());
    try { containerEl.normalize(); } catch { /* 忽略 */ }

    if (!configManager.isExtensionEnabled() || !configManager.isVoiceEnabled()) return;
    const active = getExtraActiveVoicePlan(mesId, genName, outerSwipeId, extraVersionId);
    if (!active || !Array.isArray(active.plan?.slots) || active.plan.slots.length === 0) return;

    ensureHostUiCss(targetDoc);
    ensureInlineImageCss(targetDoc);
    ensureInlineVoiceCss(targetDoc);
    ensureFontAwesomeInDoc(targetDoc);

    const voiceCfg = configManager.getVoiceConfig();
    const playableSlots = active.plan.slots.filter(s => isSlotPlayableOrSaved(s, voiceCfg));
    if (playableSlots.length === 0) return;

    const pbState = getPlaybackState();
    const paragraphs = extractDomParagraphs(containerEl);
    const paraByIndex = new Map(paragraphs.map(p => [p.index, p]));
    const slotItems = playableSlots.map(slot => {
        const located = locateAnchorInParagraphs(paragraphs, slot.anchor);
        const rawAt = String(slot.anchor?.at || '').trim().toLowerCase();
        return {
            slot,
            anchorParaIndex: located.paragraph ? located.paragraph.index : -1,
            quote: slot.anchor?.quote || '',
            at: rawAt === 'before' ? 'before' : (rawAt === 'inside' ? 'inside' : 'after'),
        };
    });
    const resolved = resolveSlotsToParagraphTargets(paragraphs, slotItems);
    const grouped = new Map();
    for (const t of resolved) {
        if (!grouped.has(t.paraIndex)) grouped.set(t.paraIndex, []);
        grouped.get(t.paraIndex).push(t);
    }

    // 视口容器必须是滚动容器（#extras-reader-body），而不是内容根 (.ccore-article)，
    // 否则 article rect 覆盖全部内容，视口相交判断会失效。
    const scrollViewportEl = containerEl.closest?.('.extras-body-scroll')
        || targetDoc.getElementById?.('extras-reader-body')
        || containerEl;
    const ctx = { mesId, genName, outerSwipeId, extraVersionId, planSwipeId: active.planSwipeId, sourceText, containerEl: scrollViewportEl };
    for (const [pIdx, entries] of grouped.entries()) {
        const paragraph = paraByIndex.get(pIdx) || null;
        entries.sort((a, b) => ((b.range?.end ?? -1) - (a.range?.end ?? -1)));
        for (const { slot, range } of entries) {
            const runtime = getExtraVoiceSlotRuntimeState(mesId, genName, outerSwipeId, extraVersionId, active.planSwipeId, slot.slotId);
            const pill = buildExtraSlotPill({ targetDoc, slot, ctx, runtime, pbState, onPlanChanged });
            const mounted = paragraph && range ? insertPillAtEnd(paragraph, range, pill) : false;
            if (!mounted) {
                const target = paragraph?.blockEl || containerEl;
                target.appendChild(pill);
            }
        }
    }
}
