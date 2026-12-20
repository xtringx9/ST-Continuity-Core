// src/core/context-ui/inlineVoiceRenderer.js
// 正文句末内联配音线框胶囊（对齐生图空槽位 ccore-cc-pill，零 hover/点击拦截、零下划线、保持酒馆原有阅读样式）。
// - 每个已配置声线（或已有历史音频）的槽位直接把紧凑图标胶囊插在对应台词/心声/消息句末；
// - 完整识别 DOM <em> 双语心声整段，胶囊插在 </em> 外侧避免斜体变形；
// - 支持 at:inside（当段，适配无引号自定义样式手机消息）、at:after / at:before（跨段方向查找）；
// - 重渲染前清除旧胶囊并 normalize() 合并切分的文本节点，保证任意次刷新幂等无损。

import configManager from '../../singleton/configManager.js';
import { VOICE_PROFILES_EVENT } from '../../singleton/voiceProfileStore.js';
import { FLOOR_MODULES_UPDATED_EVENT } from '../floorModuleStore.js';
import { isInChatPage } from '../contextBottomUI.js';
import { ensureHostUiCss } from '../../shared/hostUiStyle.js';
import {
    IMAGE_CARD_ATTR,
    VOICE_CARD_ATTR,
    extractDomParagraphs,
    locateAnchorInParagraphs,
} from '../../services/image/paragraphAnchor.js';
import { resolveSlotsToParagraphTargets, findNonMarkdownWidgetContainer } from '../../services/voice/sentenceMatcherCore.js';
import {
    getOuterSwipeId,
    getActiveVoicePlan,
    switchSlotActiveAudio,
} from '../../services/voice/voicePlanStore.js';
import {
    VOICE_SLOT_STATE_EVENT,
    isSlotVoiceConfigured,
    getVoiceSlotRuntimeState,
    abortVoiceSlotSynthesis,
    synthesizeSlotVoice,
} from '../../services/voice/slotVoiceService.js';
import {
    VOICE_PLAYBACK_EVENT,
    getPlaybackState,
    makePlaybackKey,
    togglePlaySlotAudio,
} from '../../services/voice/voicePlayer.js';
import { ensureInlineVoiceCss, openVoiceSlotEditor } from '../../ui/voiceSlotEditorModal.js';
import { debugLog } from '../../utils/logger.js';

const LOG_TAG = '[InlineVoiceRenderer]';
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);

let initialized = false;
let chatObserver = null;
let observerTimer = null;
const observerPendingIds = new Set();
let scheduleTimer = null;
let pendingAll = false;
const pendingMesIds = new Set();

function shouldRenderInlineVoices() {
    if (!configManager.isExtensionEnabled()) return false;
    if (!configManager.isVoiceEnabled()) return false;
    const cfg = configManager.getVoiceConfig();
    if (cfg?.playback?.autoRender === false) return false;
    return isInChatPage();
}

function isSkippedElement(node) {
    if (!node || node.nodeType !== 1) return false;
    const tag = node.nodeName ? String(node.nodeName).toUpperCase() : '';
    if (SKIP_TAGS.has(tag)) return true;
    return node.hasAttribute?.(IMAGE_CARD_ATTR) || node.hasAttribute?.(VOICE_CARD_ATTR);
}

function isSlotPlayableOrSaved(slot, voiceConfig = null) {
    if (!slot || typeof slot !== 'object') return false;
    const hasAudio = Array.isArray(slot.audios) && slot.audios.length > 0;
    return hasAudio || isSlotVoiceConfigured(slot, voiceConfig);
}

function removeAllInlineVoiceElements() {
    document.querySelectorAll(`[${VOICE_CARD_ATTR}]`).forEach(el => el.remove());
    document.querySelectorAll('#chat .mes .mes_text').forEach(mesTextEl => {
        try { mesTextEl.normalize(); } catch { /* 忽略 */ }
    });
}

/**
 * 收集单个段落内的全部文本节点及 <em> 心声元素字符偏移区间（与 extractDomParagraphs 的 .trim() 对齐）。
 * <br> 按 '\n'（长度 1）计偏移，与 collectPlainTextFromNode 保持一致。
 */
function collectParagraphTextNodesAndEmSpans(paragraph) {
    const entries = [];
    const rawEmSpans = [];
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
        if (node.nodeType !== 1 || isSkippedElement(node)) return;
        const tag = node.nodeName ? String(node.nodeName).toUpperCase() : '';
        if (tag === 'BR') {
            rawOffset += 1;
            return;
        }

        const emStart = tag === 'EM' ? rawOffset : -1;
        const children = node.childNodes || [];
        for (let i = 0; i < children.length; i++) {
            walk(children[i]);
        }
        if (tag === 'EM' && rawOffset > emStart) {
            rawEmSpans.push({ start: emStart, end: rawOffset, el: node });
        }
    };

    if (paragraph?.blockEl) {
        walk(paragraph.blockEl);
    } else if (paragraph?.insertBeforeNode && paragraph?.insertAfterNode) {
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

    return {
        entries: entries.map(e => ({
            node: e.node,
            start: e.start - leadTrim,
            end: e.end - leadTrim,
        })),
        emSpans: rawEmSpans
            .map(em => ({
                start: Math.max(0, em.start - leadTrim),
                end: Math.max(0, em.end - leadTrim),
                el: em.el,
            }))
            .filter(em => em.end > em.start),
    };
}

function getSlotStatusInfo(slot, runtime, pbState, ctx) {
    const audios = Array.isArray(slot.audios) ? slot.audios : [];
    const activeAudio = audios.length > 0
        ? (audios.find(a => a.audioId === slot.activeAudioId) || audios[audios.length - 1])
        : null;
    const isSynth = runtime.status === 'synthesizing';
    const hasErr = runtime.status === 'error' && Boolean(runtime.error);
    const playKey = activeAudio
        ? makePlaybackKey({
            mesId: ctx.mesId,
            outerSwipeId: ctx.outerSwipeId,
            planSwipeId: ctx.planSwipeId,
            slotId: slot.slotId,
            audioId: activeAudio.audioId,
        })
        : '';
    const isPlaying = Boolean(playKey && pbState.currentKey === playKey && pbState.status === 'playing');
    const isPaused = Boolean(playKey && pbState.currentKey === playKey && pbState.status === 'paused');

    const classes = ['ccore-cc-pill', 'ccore-voice-inline-pill'];
    if (activeAudio) classes.push('is-ready');
    if (isSynth) classes.push('is-synthesizing');
    if (hasErr) classes.push('is-error');
    if (isPlaying) classes.push('is-playing');
    if (isPaused) classes.push('is-paused');

    return { classes, audios, activeAudio, isSynth, hasErr, isPlaying, isPaused };
}

function makeVoiceIconBtn(iconClass, title, onClick, extraClass = '') {
    const btn = document.createElement('button');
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

function buildInlineSlotPill({ slot, slotMeta, runtime, pbState }) {
    const { mesId, outerSwipeId, planSwipeId, slotId } = slotMeta;
    const { classes, audios, activeAudio, isSynth, hasErr, isPlaying, isPaused } = getSlotStatusInfo(slot, runtime, pbState, slotMeta);
    const activeIdx = audios.length > 0
        ? Math.max(0, audios.findIndex(a => a.audioId === slot.activeAudioId))
        : -1;
    const speaker = String(slot.utterance?.speakerRef?.name || '').trim();
    const speakerPrefix = speaker ? `${speaker} · ` : '';

    const pill = document.createElement('span');
    pill.className = classes.join(' ');
    pill.setAttribute(VOICE_CARD_ATTR, 'slot');
    pill.setAttribute('data-mesid', String(mesId));
    pill.setAttribute('data-slot-id', slotId);
    pill.addEventListener('click', (e) => e.stopPropagation());

    if (isSynth) {
        pill.appendChild(makeVoiceIconBtn('fa-solid fa-spinner fa-spin', `${speakerPrefix}正在合成（点击中止）`, () => {
            abortVoiceSlotSynthesis(mesId, outerSwipeId, planSwipeId, slotId);
        }));
        if (audios.length > 1) {
            const verWrap = document.createElement('span');
            verWrap.className = 'ccore-voice-ver-wrap';
            verWrap.appendChild(makeVoiceIconBtn('fa-solid fa-chevron-left', '上一版本', () => {
                switchSlotActiveAudio(mesId, outerSwipeId, planSwipeId, slotId, -1);
            }));
            const cnt = document.createElement('span');
            cnt.className = 'ccore-voice-ver-counter';
            cnt.textContent = `${activeIdx + 1}/${audios.length}`;
            verWrap.appendChild(cnt);
            verWrap.appendChild(makeVoiceIconBtn('fa-solid fa-chevron-right', '下一版本', () => {
                switchSlotActiveAudio(mesId, outerSwipeId, planSwipeId, slotId, 1);
            }));
            pill.appendChild(verWrap);
        }
        if (activeAudio) {
            pill.appendChild(makeVoiceIconBtn('fa-solid fa-rotate-right', `${speakerPrefix}正在重合成…`, () => {
                abortVoiceSlotSynthesis(mesId, outerSwipeId, planSwipeId, slotId);
            }));
        }
    } else if (hasErr) {
        pill.appendChild(makeVoiceIconBtn('fa-solid fa-triangle-exclamation', `${speakerPrefix}合成失败（点击重试）：${runtime.error || '未知错误'}`, () => {
            synthesizeSlotVoice(mesId, outerSwipeId, planSwipeId, slotId, { autoPlay: true });
        }, 'danger'));
    } else if (activeAudio) {
        const durText = activeAudio.durationMs > 0 ? ` (${(activeAudio.durationMs / 1000).toFixed(1)}s)` : '';
        const icon = isPlaying ? 'fa-solid fa-pause' : 'fa-solid fa-play';
        const playTitle = isPlaying
            ? `${speakerPrefix}暂停`
            : (isPaused ? `${speakerPrefix}继续播放${durText}` : `${speakerPrefix}播放${durText}`);
        pill.appendChild(makeVoiceIconBtn(icon, playTitle, () => {
            togglePlaySlotAudio({ mesId, outerSwipeId, planSwipeId, slotId, audio: activeAudio });
        }, isPlaying ? 'is-playing' : ''));

        if (audios.length > 1) {
            const verWrap = document.createElement('span');
            verWrap.className = 'ccore-voice-ver-wrap';
            verWrap.appendChild(makeVoiceIconBtn('fa-solid fa-chevron-left', '上一版本', () => {
                switchSlotActiveAudio(mesId, outerSwipeId, planSwipeId, slotId, -1);
            }));
            const cnt = document.createElement('span');
            cnt.className = 'ccore-voice-ver-counter';
            cnt.textContent = `${activeIdx + 1}/${audios.length}`;
            verWrap.appendChild(cnt);
            verWrap.appendChild(makeVoiceIconBtn('fa-solid fa-chevron-right', '下一版本', () => {
                switchSlotActiveAudio(mesId, outerSwipeId, planSwipeId, slotId, 1);
            }));
            pill.appendChild(verWrap);
        }

        pill.appendChild(makeVoiceIconBtn('fa-solid fa-rotate-right', `${speakerPrefix}重新生成新版本`, () => {
            synthesizeSlotVoice(mesId, outerSwipeId, planSwipeId, slotId, { autoPlay: true });
        }));
    } else {
        pill.appendChild(makeVoiceIconBtn('fa-solid fa-play', `${speakerPrefix}生成并播放配音`, () => {
            synthesizeSlotVoice(mesId, outerSwipeId, planSwipeId, slotId, { autoPlay: true });
        }));
    }

    pill.appendChild(makeVoiceIconBtn('fa-solid fa-pen-to-square', `${speakerPrefix}编辑配音槽位`, () => {
        openVoiceSlotEditor({ mesId, outerSwipeId, planSwipeId, slotId });
    }));

    return pill;
}

const INLINE_WRAPPER_TAGS = new Set(['EM', 'SPAN', 'CODE', 'I', 'B', 'STRONG']);

function findOutermostInlineWrapperEndingAt(node, boundaryEl) {
    let outermost = null;
    let cur = node?.parentNode || null;
    while (cur && cur !== boundaryEl) {
        if (cur.nodeType === 1 && INLINE_WRAPPER_TAGS.has(String(cur.nodeName || '').toUpperCase())) {
            if (isLastTextNodeInsideElement(node, cur)) {
                outermost = cur;
            } else {
                break;
            }
        }
        cur = cur.parentNode;
    }
    return outermost;
}

function isLastTextNodeInsideElement(targetNode, rootEl) {
    let found = false;
    let hasTrailingText = false;
    const walk = (n) => {
        if (!n || hasTrailingText) return;
        if (n === targetNode) {
            found = true;
            return;
        }
        if (n.nodeType === 3) {
            if (found && String(n.textContent || '').length > 0) {
                hasTrailingText = true;
            }
            return;
        }
        if (n.nodeType !== 1 || isSkippedElement(n)) return;
        const children = n.childNodes || [];
        for (let i = 0; i < children.length; i++) {
            walk(children[i]);
            if (hasTrailingText) return;
        }
    };
    walk(rootEl);
    return found && !hasTrailingText;
}

function insertInlinePillAtRangeEnd(paragraph, range, pillEl) {
    if (!paragraph || !range || !pillEl) return false;
    const { entries, emSpans } = collectParagraphTextNodesAndEmSpans(paragraph);

    // 1. 命中 <em> 心声整段时，直接插在 </em> 外侧紧邻之后（不破坏斜体样式）
    if (emSpans.length > 0) {
        const exactEm = emSpans.find(em =>
            Math.abs(em.end - range.end) <= 1 && Math.abs(em.start - range.start) <= 1,
        ) || (range.kind === 'em'
            ? emSpans.reduce((best, em) => (!best || Math.abs(em.end - range.end) < Math.abs(best.end - range.end) ? em : best), null)
            : null);
        if (exactEm?.el?.parentNode && (range.kind === 'em' || Math.abs(exactEm.end - range.end) <= 1)) {
            exactEm.el.parentNode.insertBefore(pillEl, exactEm.el.nextSibling);
            return true;
        }
    }

    // 2. 找到 range.end 命中的最后一个文本节点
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

    // 若文本位于行内包装元素（如 <em>、<span class="dynamic-content">）末尾，把胶囊挂到最外层包装元素之外
    const boundaryEl = paragraph.blockEl || parent;
    const inlineWrapper = range.end >= targetEntry.end
        ? findOutermostInlineWrapperEndingAt(node, boundaryEl)
        : null;
    if (inlineWrapper?.parentNode) {
        inlineWrapper.parentNode.insertBefore(pillEl, inlineWrapper.nextSibling);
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

function mountFallbackAtParagraphEnd(pillEl, mesTextEl, paragraph) {
    const target = paragraph?.blockEl || paragraph?.insertAfterNode || null;
    if (target && target.nodeType === 1 && !['UL', 'OL', 'TABLE'].includes(String(target.nodeName || '').toUpperCase())) {
        target.appendChild(pillEl);
        return;
    }
    if (target && target.parentNode) {
        target.parentNode.insertBefore(pillEl, target.nextSibling);
        return;
    }
    mesTextEl.appendChild(pillEl);
}

/**
 * 渲染单条消息的句末内联配音胶囊（连播与批量排队生成统一收口到小 Cc「配音」菜单）
 */
export function renderInlineVoicesForMessage(mesId) {
    const idx = Number(mesId);
    if (!Number.isInteger(idx) || idx < 0) return;

    const mesEl = document.querySelector(`#chat .mes[mesid="${CSS.escape(String(idx))}"]`);
    const mesTextEl = mesEl?.querySelector('.mes_text');
    if (!mesTextEl) return;

    // 1. 清理本楼旧的连播栏与句末胶囊，并合并此前 splitText 拆分的文本节点
    const oldNodes = mesTextEl.querySelectorAll(`[${VOICE_CARD_ATTR}]`);
    oldNodes.forEach(el => el.remove());
    if (oldNodes.length > 0) {
        try { mesTextEl.normalize(); } catch { /* 忽略 */ }
    }

    if (!shouldRenderInlineVoices()) return;

    const outerSwipeId = getOuterSwipeId(idx);
    const active = getActiveVoicePlan(idx, outerSwipeId);
    if (!active || !Array.isArray(active.plan?.slots) || active.plan.slots.length === 0) return;

    const { plan, planSwipeId } = active;
    const voiceCfg = configManager.getVoiceConfig();
    const playableSlots = plan.slots.filter(slot => isSlotPlayableOrSaved(slot, voiceCfg));
    if (playableSlots.length === 0) return;

    const pbState = getPlaybackState();
    const rawParagraphs = extractDomParagraphs(mesTextEl);
    const paragraphsWithEm = rawParagraphs.map((p) => {
        const { emSpans } = collectParagraphTextNodesAndEmSpans(p);
        return {
            ...p,
            emSpans: emSpans.map(e => ({ start: e.start, end: e.end })),
        };
    });

    // 2. 解析每个槽位的目标段落与字符范围（支持 at:inside 与 <em> 整段心声）
    const paraByIndex = new Map(paragraphsWithEm.map(p => [p.index, p]));
    const slotItems = playableSlots.map((slot) => {
        const located = locateAnchorInParagraphs(paragraphsWithEm, slot.anchor);
        const rawAt = String(slot.anchor?.at || '').trim().toLowerCase();
        const at = rawAt === 'before' ? 'before' : (rawAt === 'inside' ? 'inside' : 'after');
        return {
            slot,
            anchorParaIndex: located.paragraph ? located.paragraph.index : -1,
            quote: slot.anchor?.quote || '',
            at,
        };
    });
    const resolvedTargets = resolveSlotsToParagraphTargets(paragraphsWithEm, slotItems);

    const groupedByTargetPara = new Map();
    for (const target of resolvedTargets) {
        const pIdx = target.paraIndex;
        if (!groupedByTargetPara.has(pIdx)) groupedByTargetPara.set(pIdx, []);
        groupedByTargetPara.get(pIdx).push(target);
    }

    // 3. 分流：自定义 HTML 卡片（如手机消息 .msg-render-target）挂到卡片自身容器外；
    //    标准 Markdown 段落绝不被外层 <div> 劫持，按 range.end 降序插入胶囊。
    const allTargetBlocks = new Set();
    for (const pIdx of groupedByTargetPara.keys()) {
        const p = paraByIndex.get(pIdx);
        if (p?.blockEl) allTargetBlocks.add(p.blockEl);
    }
    const widgetAnchorMap = new Map();
    const widgetGroups = new Map();
    for (const [pIdx, entries] of groupedByTargetPara.entries()) {
        const paragraph = paraByIndex.get(pIdx) || null;
        const customWidget = findNonMarkdownWidgetContainer(paragraph, mesTextEl, allTargetBlocks);
        if (customWidget && customWidget.parentNode) {
            if (!widgetGroups.has(customWidget)) widgetGroups.set(customWidget, []);
            widgetGroups.get(customWidget).push(...entries);
            continue;
        }
        entries.sort((a, b) => {
            const ae = a.range?.end ?? -1;
            const be = b.range?.end ?? -1;
            if (be !== ae) return be - ae;
            return (b.range?.start ?? -1) - (a.range?.start ?? -1);
        });

        for (const { slot, range } of entries) {
            const slotMeta = { mesId: idx, outerSwipeId, planSwipeId, slotId: slot.slotId };
            const runtime = getVoiceSlotRuntimeState(idx, outerSwipeId, planSwipeId, slot.slotId);
            const pill = buildInlineSlotPill({ slot, slotMeta, runtime, pbState });

            let inserted = false;
            if (paragraph && range) {
                inserted = insertInlinePillAtRangeEnd(paragraph, range, pill);
            }
            if (!inserted) {
                mountFallbackAtParagraphEnd(pill, mesTextEl, paragraph);
            }
        }
    }

    const slotOrder = new Map(playableSlots.map((s, i) => [s.slotId, i]));
    for (const [customWidget, entries] of widgetGroups.entries()) {
        if (!customWidget?.parentNode) continue;
        entries.sort((a, b) => (slotOrder.get(a.slot.slotId) ?? 0) - (slotOrder.get(b.slot.slotId) ?? 0));
        let anchor = widgetAnchorMap.get(customWidget) || customWidget;
        for (const { slot } of entries) {
            if (!anchor.parentNode) break;
            const slotMeta = { mesId: idx, outerSwipeId, planSwipeId, slotId: slot.slotId };
            const runtime = getVoiceSlotRuntimeState(idx, outerSwipeId, planSwipeId, slot.slotId);
            const pill = buildInlineSlotPill({ slot, slotMeta, runtime, pbState });
            pill.classList.add('ccore-voice-block-pill');
            anchor.parentNode.insertBefore(pill, anchor.nextSibling);
            anchor = pill;
        }
        widgetAnchorMap.set(customWidget, anchor);
    }
}

export function renderInlineVoicesForAllMessages() {
    if (!shouldRenderInlineVoices()) {
        removeAllInlineVoiceElements();
        return;
    }
    const nodes = document.querySelectorAll('#chat .mes');
    nodes.forEach(el => {
        const id = Number(el.getAttribute('mesid'));
        if (Number.isInteger(id) && id >= 0) {
            renderInlineVoicesForMessage(id);
        }
    });
}

export function scheduleInlineVoicesRender(mesId = null) {
    if (mesId === null || mesId === undefined || mesId === '') {
        pendingAll = true;
    } else {
        const idx = Number(mesId);
        if (Number.isInteger(idx) && idx >= 0) pendingMesIds.add(idx);
    }

    if (scheduleTimer) clearTimeout(scheduleTimer);
    scheduleTimer = setTimeout(() => {
        scheduleTimer = null;
        const doAll = pendingAll;
        const ids = [...pendingMesIds];
        pendingAll = false;
        pendingMesIds.clear();

        if (doAll) {
            renderInlineVoicesForAllMessages();
        } else {
            for (const id of ids) renderInlineVoicesForMessage(id);
        }
    }, 80);
}

function setupInlineVoiceObserver() {
    const chatEl = document.getElementById('chat');
    if (!chatEl) {
        setTimeout(setupInlineVoiceObserver, 500);
        return;
    }
    if (chatObserver) chatObserver.disconnect();

    chatObserver = new MutationObserver((mutations) => {
        if (!shouldRenderInlineVoices()) return;
        const affected = new Set();
        for (const m of mutations) {
            for (const node of (m.addedNodes || [])) {
                if (node.nodeType === 1 && node.classList?.contains('mes')) {
                    const id = Number(node.getAttribute('mesid'));
                    if (Number.isInteger(id) && id >= 0) affected.add(id);
                }
            }
        }
        if (affected.size === 0) return;
        for (const id of affected) observerPendingIds.add(id);

        if (observerTimer) clearTimeout(observerTimer);
        observerTimer = setTimeout(() => {
            observerTimer = null;
            const ids = [...observerPendingIds];
            observerPendingIds.clear();
            for (const id of ids) renderInlineVoicesForMessage(id);
        }, 220);
    });

    chatObserver.observe(chatEl, { childList: true });
}

export function initInlineVoiceRenderer() {
    if (initialized) return;
    initialized = true;

    ensureHostUiCss();
    ensureInlineVoiceCss();
    setupInlineVoiceObserver();

    window.addEventListener(FLOOR_MODULES_UPDATED_EVENT, (e) => {
        const kind = e?.detail?.kind;
        if (kind && kind !== 'voices') return;
        scheduleInlineVoicesRender(e?.detail?.mesId ?? null);
    });

    window.addEventListener(VOICE_SLOT_STATE_EVENT, (e) => {
        const mesId = e?.detail?.mesId;
        if (mesId !== undefined && mesId !== null) {
            renderInlineVoicesForMessage(mesId);
        }
    });

    window.addEventListener(VOICE_PLAYBACK_EVENT, () => {
        scheduleInlineVoicesRender(null);
    });

    window.addEventListener('ccore-voice-config-changed', () => {
        scheduleInlineVoicesRender(null);
    });

    window.addEventListener(VOICE_PROFILES_EVENT, () => {
        scheduleInlineVoicesRender(null);
    });

    if (shouldRenderInlineVoices()) {
        renderInlineVoicesForAllMessages();
    }

    debugLog(LOG_TAG, '行内配音渲染器（句末直插紧凑线框胶囊）已初始化');
}
