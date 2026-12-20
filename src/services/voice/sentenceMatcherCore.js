// src/services/voice/sentenceMatcherCore.js
// 零 ST 依赖的句子定位与非重叠范围解析纯工具（供 inlineVoiceRenderer 与 Node 单测共用）。

import { locateAnchorInParagraphs } from '../image/paragraphAnchor.js';

const MAX_SENTENCE_LEN = 240;

const BALANCED_PAIRS = Object.freeze([
    ['“', '”'],
    ['「', '」'],
    ['『', '』'],
    ['（', '）'],
    ['(', ')'],
]);

const OPENING_QUOTES = new Set(['“', '「', '『', '"']);
const CLOSING_TRAIL = new Set(['”', '」', '』', '）', ')', '"', "'", '’']);
const SENTENCE_END = new Set(['。', '！', '？', '!', '?', '\n']);
const MD_SYMBOLS_RE = /[*_`~]/;

/**
 * 去除常见行内 Markdown 样式符号（* _ ` ~）
 * @param {string} text
 * @returns {string}
 */
export function stripMarkdownSymbols(text) {
    if (typeof text !== 'string') return '';
    return text.replace(/[*_`~]+/g, '');
}

/**
 * 将字符归一化为模糊比较字符（折叠空白/省略号/引号，跳过 Markdown 符号）
 * 同时保留原字符串字符索引映射
 */
function buildNormalizedIndexMap(rawText) {
    const str = String(rawText || '');
    const chars = [];
    const map = []; // normIndex -> { start, end } in rawText

    let i = 0;
    let lastWasSpace = true;
    while (i < str.length) {
        const ch = str[i];

        // 跳过行内 Markdown 符号
        if (MD_SYMBOLS_RE.test(ch)) {
            i += 1;
            continue;
        }

        // 折叠连续空白为单个空格（去首尾空白）
        if (/\s/.test(ch)) {
            const wsStart = i;
            while (i < str.length && /\s/.test(str[i])) i += 1;
            if (!lastWasSpace) {
                chars.push(' ');
                map.push({ start: wsStart, end: i });
                lastWasSpace = true;
            }
            continue;
        }

        // 折叠连续 ASCII 句点 ... 为 …
        if (ch === '.' && i + 2 < str.length && str[i + 1] === '.' && str[i + 2] === '.') {
            const dotStart = i;
            while (i < str.length && str[i] === '.') i += 1;
            chars.push('…');
            map.push({ start: dotStart, end: i });
            lastWasSpace = false;
            continue;
        }

        let norm = ch;
        if (ch === '“' || ch === '”' || ch === '「' || ch === '」' || ch === '『' || ch === '』') {
            norm = '"';
        } else if (ch === '‘' || ch === '’') {
            norm = "'";
        }

        chars.push(norm);
        map.push({ start: i, end: i + 1 });
        lastWasSpace = false;
        i += 1;
    }

    // 去除末尾多余空格
    while (chars.length > 0 && chars[chars.length - 1] === ' ') {
        chars.pop();
        map.pop();
    }

    return { normText: chars.join(''), map };
}

function normalizeQueryString(quote) {
    return buildNormalizedIndexMap(String(quote || '').trim()).normText;
}

function matchWithNormalizedMap(normText, map, normNeedle, minNormFrom = 0) {
    if (!normNeedle || !normText) return null;
    const hitIdx = normText.indexOf(normNeedle, Math.max(0, minNormFrom));
    if (hitIdx < 0) return null;
    const endIdx = hitIdx + normNeedle.length - 1;
    if (!map[hitIdx] || !map[endIdx]) return null;
    return {
        start: map[hitIdx].start,
        end: map[endIdx].end,
    };
}

/**
 * 在段落纯文本中查找 quote 命中的原始字符范围 [start, end)
 * @param {string} paraText
 * @param {string} quote
 * @returns {{ start: number, end: number } | null}
 */
export function findQuoteSpanInText(paraText, quote) {
    const text = String(paraText || '');
    const rawQuote = typeof quote === 'string' ? quote.trim() : '';
    if (!text || !rawQuote) return null;

    // Pass 1: 精确匹配
    const exactIdx = text.indexOf(rawQuote);
    if (exactIdx >= 0) {
        return { start: exactIdx, end: exactIdx + rawQuote.length };
    }

    // Pass 2: 剥离 Markdown 符号 + 空白/省略号/引号归一化匹配（保留原索引映射）
    const { normText, map } = buildNormalizedIndexMap(text);
    const normQuote = normalizeQueryString(rawQuote);
    const fuzzyHit = matchWithNormalizedMap(normText, map, normQuote);
    if (fuzzyHit) return fuzzyHit;

    // Pass 3: 长引文兜底（去外围标点后按标点分片取最长片段 >= 4 字符）
    const stripped = stripMarkdownSymbols(rawQuote).replace(/^[\s“”「」『』"‘’'（）()《》]+|[\s“”「」『』"‘’'（）()《》]+$/g, '');
    if (stripped.length >= 6) {
        const strippedNorm = normalizeQueryString(stripped);
        const sHit = matchWithNormalizedMap(normText, map, strippedNorm);
        if (sHit) return sHit;

        const segs = stripped
            .split(/[，。！？、…；：,!?;:\n]+/)
            .map(s => s.trim())
            .filter(s => s.length >= 4)
            .sort((a, b) => b.length - a.length);
        for (const seg of segs) {
            const segHit = matchWithNormalizedMap(normText, map, normalizeQueryString(seg));
            if (segHit) return segHit;
        }
    }

    return null;
}

function findEnclosingBalancedPair(text, start, end) {
    let best = null;
    for (const [open, close] of BALANCED_PAIRS) {
        let openIdx = -1;
        let depth = 0;
        for (let i = start; i >= 0; i--) {
            if (i < start && text[i] === close) depth += 1;
            if (text[i] === open) {
                if (depth === 0) {
                    openIdx = i;
                    break;
                }
                depth -= 1;
            }
        }
        if (openIdx < 0) continue;

        let closeIdx = -1;
        depth = 0;
        for (let i = Math.max(openIdx + 1, end - 1); i < text.length; i++) {
            if (text[i] === open && i !== openIdx) depth += 1;
            if (text[i] === close) {
                if (i >= end - 1 && depth === 0) {
                    closeIdx = i;
                    break;
                }
                if (depth > 0) depth -= 1;
            }
        }
        if (closeIdx < 0) continue;

        const len = (closeIdx + 1) - openIdx;
        if (len <= MAX_SENTENCE_LEN) {
            if (!best || len < (best.end - best.start)) {
                best = { start: openIdx, end: closeIdx + 1 };
            }
        }
    }

    // 处理成对 ASCII 双引号 "..."
    const beforeQuotes = [];
    for (let i = 0; i < text.length; i++) {
        if (text[i] === '"') beforeQuotes.push(i);
    }
    for (let q = 0; q + 1 < beforeQuotes.length; q += 2) {
        const o = beforeQuotes[q];
        const c = beforeQuotes[q + 1];
        if (o <= start && c + 1 >= end) {
            const len = (c + 1) - o;
            if (len <= MAX_SENTENCE_LEN && (!best || len < (best.end - best.start))) {
                best = { start: o, end: c + 1 };
            }
        }
    }

    return best;
}

function findTrailingQuotedDialogue(text, end) {
    let cursor = end;
    let gap = 0;
    while (cursor < text.length && gap <= 4 && /[:：，,\s]/.test(text[cursor])) {
        cursor += 1;
        gap += 1;
    }
    if (cursor >= text.length || !OPENING_QUOTES.has(text[cursor])) return null;

    const open = text[cursor];
    const closeMap = { '“': '”', '「': '」', '『': '』', '"': '"' };
    const close = closeMap[open];
    const closeIdx = text.indexOf(close, cursor + 1);
    if (closeIdx < 0) return null;
    const len = (closeIdx + 1) - cursor;
    if (len <= MAX_SENTENCE_LEN) {
        return { start: cursor, end: closeIdx + 1 };
    }
    return null;
}

function findInnerBalancedPair(text, start, end) {
    let best = null;
    const checkPair = (open, close, isQuote) => {
        for (let i = start; i < end; i++) {
            if (text[i] !== open) continue;
            let closeIdx = -1;
            let depth = 0;
            for (let j = i + 1; j < text.length && (j - i) <= MAX_SENTENCE_LEN; j++) {
                if (open !== close && text[j] === open) depth += 1;
                if (text[j] === close) {
                    if (depth === 0) {
                        closeIdx = j;
                        break;
                    }
                    depth -= 1;
                }
            }
            if (closeIdx < 0) continue;
            // 完整包含在 [start, end) 内，或起始引号落在 [start, end) 内且闭合在后（如“他轻声说：「别走”）
            const isFullInner = closeIdx < end;
            const isCrossingQuote = isQuote && closeIdx >= end;
            if (!isFullInner && !isCrossingQuote) continue;

            const len = (closeIdx + 1) - i;
            if (len < 2 || len > MAX_SENTENCE_LEN) continue;
            // 优先引号对话，再取更长外层成对块
            if (
                !best
                || (isQuote && !best.isQuote)
                || (isQuote === best.isQuote && len > (best.end - best.start))
            ) {
                best = { start: i, end: closeIdx + 1, isQuote };
            }
        }
    };

    for (const [open, close] of BALANCED_PAIRS) {
        const isQuote = OPENING_QUOTES.has(open);
        checkPair(open, close, isQuote);
    }
    checkPair('"', '"', true);

    return best ? { start: best.start, end: best.end } : null;
}

/**
 * 将命中范围 [start, end) 扩展至完整句子或完整对话引号/心声括号边界
 * @param {string} paraText
 * @param {number} start
 * @param {number} end
 * @returns {{ start: number, end: number }}
 */
export function expandRangeToSentence(paraText, start, end) {
    const text = String(paraText || '');
    const safeStart = Math.max(0, Math.min(text.length, start));
    const safeEnd = Math.max(safeStart, Math.min(text.length, end));
    if (!text) return { start: 0, end: 0 };

    // 1. 优先匹配包围的成对引号/括号（如 “……”、「……」、（……））
    const enclosed = findEnclosingBalancedPair(text, safeStart, safeEnd);
    if (enclosed) return enclosed;

    // 2. 若命中片段内部包含完整对话/心声成对括号，或从引导语跨入引号，收敛至该内层台词
    const inner = findInnerBalancedPair(text, safeStart, safeEnd);
    if (inner) return inner;

    // 3. 若引文是引导语（如“他轻声答道”）且紧跟冒号/引号，优先高亮其后紧接的对话
    const snippet = text.slice(safeStart, safeEnd);
    if (/(?:说道|问道|答道|低声|喃喃|开口|喊道|笑道|冷哼|轻声|道|说|问|答|喊|笑|叹|哼|唤|呼|念|读|[:：])$/.test(snippet.trim())) {
        const trailing = findTrailingQuotedDialogue(text, safeEnd);
        if (trailing) return trailing;
    }

    // 4. 常规句子边界扩展
    let left = safeStart;
    while (left > 0 && !SENTENCE_END.has(text[left - 1])) {
        left -= 1;
        if (safeEnd - left >= MAX_SENTENCE_LEN) break;
    }
    while (left < safeStart && (/\s/.test(text[left]) || CLOSING_TRAIL.has(text[left]))) left += 1;

    let right = safeEnd;
    while (right < text.length && !SENTENCE_END.has(text[right])) {
        right += 1;
        if (right - left >= MAX_SENTENCE_LEN) break;
    }
    if (right < text.length && SENTENCE_END.has(text[right]) && text[right] !== '\n') {
        right += 1;
    }
    while (right < text.length && CLOSING_TRAIL.has(text[right])) {
        right += 1;
    }
    while (right > left && /\s/.test(text[right - 1])) right -= 1;

    return { start: left, end: right };
}

/**
 * 在段落文本中定位完整句子范围（找不到返回 null）
 * @param {string} paraText
 * @param {string} quote
 * @returns {{ start: number, end: number } | null}
 */
export function locateSentenceRangeInText(paraText, quote) {
    const hit = findQuoteSpanInText(paraText, quote);
    if (!hit) return null;
    return expandRangeToSentence(paraText, hit.start, hit.end);
}

function rangesOverlap(a, b) {
    return a.start < b.end && b.start < a.end;
}

/**
 * 为同一段落内的多个槽位分配尽量不重叠的句子高亮范围
 * @param {string} paraText
 * @param {Array<{ slot: Object, quote: string }>} items
 * @returns {Array<{ slot: Object, range: { start: number, end: number } | null }>}
 */
export function resolveNonOverlappingSentenceRanges(paraText, items) {
    const text = String(paraText || '');
    const list = Array.isArray(items) ? items : [];
    const claimed = [];
    const results = [];

    for (const item of list) {
        const quote = item?.quote || item?.slot?.anchor?.quote || '';
        const expanded = locateSentenceRangeInText(text, quote);
        if (!expanded || expanded.end <= expanded.start) {
            results.push({ slot: item.slot, range: null });
            continue;
        }
        if (!claimed.some(r => rangesOverlap(r, expanded))) {
            claimed.push(expanded);
            results.push({ slot: item.slot, range: expanded });
            continue;
        }
        // 重叠时退回精准 quote span，避免两个槽位整段双包
        const rawSpan = findQuoteSpanInText(text, quote);
        if (rawSpan && rawSpan.end > rawSpan.start && !claimed.some(r => rangesOverlap(r, rawSpan))) {
            claimed.push(rawSpan);
            results.push({ slot: item.slot, range: rawSpan });
        } else {
            results.push({ slot: item.slot, range: null });
        }
    }
    return results;
}

const DIALOGUE_OPEN_MAP = Object.freeze({
    '“': { close: '”', kind: 'quote' },
    '「': { close: '」', kind: 'quote' },
    '『': { close: '』', kind: 'quote' },
    '"': { close: '"', kind: 'quote' },
    '（': { close: '）', kind: 'thought' },
    '(': { close: ')', kind: 'thought' },
});

/**
 * 提取文本中顶层（不嵌套）的成对对话引号/心声括号范围，并融合 DOM <em> 心声范围，按从左到右顺序返回。
 * 若某个引号/括号完全位于 <em> 内，则保留整个 <em>；若某个 <em> 严格位于外层引号内，则保留外层引号。
 * @param {string} text
 * @param {Array<{ start: number, end: number }>} [emSpans=[]]
 * @returns {Array<{ start: number, end: number, kind: 'quote'|'thought'|'em' }>}
 */
export function extractDialogueSpansInText(text, emSpans = []) {
    const str = String(text || '');
    const scanned = [];
    let i = 0;

    while (i < str.length) {
        const spec = DIALOGUE_OPEN_MAP[str[i]];
        if (!spec) {
            i += 1;
            continue;
        }
        const open = str[i];
        const { close, kind } = spec;
        let closeIdx = -1;
        let depth = 0;
        for (let j = i + 1; j < str.length && (j - i) <= MAX_SENTENCE_LEN; j++) {
            if (open !== close && str[j] === open) {
                depth += 1;
            } else if (str[j] === close) {
                if (depth === 0) {
                    closeIdx = j;
                    break;
                }
                depth -= 1;
            }
        }
        if (closeIdx >= 0 && (closeIdx + 1) - i >= 2) {
            scanned.push({ start: i, end: closeIdx + 1, kind });
            i = closeIdx + 1;
            continue;
        }
        i += 1;
    }

    const validEm = (Array.isArray(emSpans) ? emSpans : [])
        .filter(e => e && Number.isFinite(e.start) && Number.isFinite(e.end) && e.end - e.start >= 2 && e.end - e.start <= MAX_SENTENCE_LEN)
        .map(e => ({ start: Math.max(0, Math.floor(e.start)), end: Math.min(str.length, Math.ceil(e.end)), kind: 'em' }))
        .filter(e => e.end - e.start >= 2);

    if (validEm.length === 0) return scanned;

    const filteredScanned = scanned.filter(s =>
        !validEm.some(em => em.start <= s.start && em.end >= s.end),
    );
    const filteredEm = validEm.filter(em =>
        !filteredScanned.some(s => s.kind === 'quote' && s.start <= em.start && s.end >= em.end && (s.start < em.start || s.end > em.end)),
    );

    return [...filteredScanned, ...filteredEm].sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
}

function findEnclosingEmSpan(emSpans, start, end) {
    const list = Array.isArray(emSpans) ? emSpans : [];
    const hitLen = Math.max(0, end - start);
    if (list.length === 0 || hitLen === 0) return null;

    let best = null;
    for (const em of list) {
        if (!em || !Number.isFinite(em.start) || !Number.isFinite(em.end)) continue;
        if (em.end - em.start < 2 || em.end - em.start > MAX_SENTENCE_LEN) continue;
        const fullyContained = em.start <= start && em.end >= end;
        const overlap = Math.min(em.end, end) - Math.max(em.start, start);
        const majorOverlap = overlap > 0 && overlap >= hitLen * 0.5;
        if (!fullyContained && !majorOverlap) continue;
        if (!best || (fullyContained && !best.fullyContained) || (fullyContained === best.fullyContained && overlap > best.overlap)) {
            best = { start: em.start, end: em.end, kind: 'em', fullyContained, overlap };
        }
    }
    return best ? { start: best.start, end: best.end, kind: 'em' } : null;
}

/**
 * 按段落锚点与 at 方向（inside/after/before）定位每个槽位对应的实际对话/心声/样式单元范围。
 * @param {Array<{ index: number, text: string, emSpans?: Array<{ start: number, end: number }> }>} paragraphs
 * @param {Array<{ slot: Object, anchorParaIndex: number, quote: string, at: 'before'|'inside'|'after' }>} slotItems
 * @returns {Array<{ slot: Object, paraIndex: number, range: { start: number, end: number, kind?: string } | null }>}
 */
export function resolveSlotsToParagraphTargets(paragraphs, slotItems) {
    const paras = Array.isArray(paragraphs) ? paragraphs : [];
    const items = Array.isArray(slotItems) ? slotItems : [];
    const claimedByPara = new Map();
    const results = [];

    const isUnclaimed = (paraIndex, range) => {
        if (!range || range.end <= range.start) return false;
        const list = claimedByPara.get(paraIndex);
        if (!list || list.length === 0) return true;
        return !list.some(r => rangesOverlap(r, range));
    };

    const claim = (paraIndex, range) => {
        const cleanRange = { start: range.start, end: range.end };
        if (range.kind) cleanRange.kind = range.kind;
        if (!claimedByPara.has(paraIndex)) claimedByPara.set(paraIndex, []);
        claimedByPara.get(paraIndex).push(cleanRange);
        return cleanRange;
    };

    for (const item of items) {
        const slot = item?.slot;
        const anchorParaIndex = Number(item?.anchorParaIndex);
        let posInArr = paras.findIndex(p => p && p.index === anchorParaIndex);
        if (posInArr < 0 && Number.isInteger(anchorParaIndex) && anchorParaIndex >= 0 && anchorParaIndex < paras.length) {
            posInArr = anchorParaIndex;
        }
        const anchorPara = posInArr >= 0 ? paras[posInArr] : null;
        if (!anchorPara) {
            results.push({ slot, paraIndex: -1, range: null });
            continue;
        }

        const atRaw = String(item?.at || '').trim().toLowerCase();
        const at = atRaw === 'before' ? 'before' : (atRaw === 'inside' ? 'inside' : 'after');
        const dir = at === 'before' ? -1 : 1;
        const quote = String(item?.quote || '');
        const emSpans = Array.isArray(anchorPara.emSpans) ? anchorPara.emSpans : [];
        const hit = findQuoteSpanInText(anchorPara.text, quote);

        // 优先级 1：pos 直接命中 <em> 心声或对话/心声成对括号（优先 <em> 以保留双语心声整段）
        if (hit) {
            const emDirect = findEnclosingEmSpan(emSpans, hit.start, hit.end);
            if (emDirect && isUnclaimed(anchorPara.index, emDirect)) {
                results.push({ slot, paraIndex: anchorPara.index, range: claim(anchorPara.index, emDirect) });
                continue;
            }
            const direct = findEnclosingBalancedPair(anchorPara.text, hit.start, hit.end)
                || findInnerBalancedPair(anchorPara.text, hit.start, hit.end);
            if (direct && isUnclaimed(anchorPara.index, direct)) {
                results.push({ slot, paraIndex: anchorPara.index, range: claim(anchorPara.index, direct) });
                continue;
            }
        }

        // 当段模式（at: inside）：严格停留在当前段落，绝不跳去前后段落（适配无引号手机消息等自定义样式块）
        if (at === 'inside') {
            const expandedInside = locateSentenceRangeInText(anchorPara.text, quote);
            if (expandedInside && isUnclaimed(anchorPara.index, expandedInside)) {
                results.push({ slot, paraIndex: anchorPara.index, range: claim(anchorPara.index, expandedInside) });
                continue;
            }
            if (hit && isUnclaimed(anchorPara.index, hit)) {
                results.push({ slot, paraIndex: anchorPara.index, range: claim(anchorPara.index, hit) });
                continue;
            }
            if (anchorPara.text.length > 0 && anchorPara.text.length <= MAX_SENTENCE_LEN) {
                const wholeRange = { start: 0, end: anchorPara.text.length };
                if (isUnclaimed(anchorPara.index, wholeRange)) {
                    results.push({ slot, paraIndex: anchorPara.index, range: claim(anchorPara.index, wholeRange) });
                    continue;
                }
            }
            const anySpan = extractDialogueSpansInText(anchorPara.text, emSpans)
                .find(s => isUnclaimed(anchorPara.index, s));
            if (anySpan) {
                results.push({ slot, paraIndex: anchorPara.index, range: claim(anchorPara.index, anySpan) });
                continue;
            }
            results.push({ slot, paraIndex: anchorPara.index, range: null });
            continue;
        }

        // 优先级 2：同段落内沿 at 方向查找未占用的对话/心声
        const sameSpans = extractDialogueSpansInText(anchorPara.text, emSpans);
        let matchedSame = null;
        if (dir === 1) {
            const minStart = hit ? hit.end : 0;
            matchedSame = sameSpans.find(s => s.start >= minStart && isUnclaimed(anchorPara.index, s)) || null;
        } else {
            const maxEnd = hit ? hit.start : anchorPara.text.length;
            for (let i = sameSpans.length - 1; i >= 0; i--) {
                if (sameSpans[i].end <= maxEnd && isUnclaimed(anchorPara.index, sameSpans[i])) {
                    matchedSame = sameSpans[i];
                    break;
                }
            }
        }
        if (matchedSame) {
            results.push({ slot, paraIndex: anchorPara.index, range: claim(anchorPara.index, matchedSame) });
            continue;
        }

        // 优先级 3：沿 at 方向查找相邻段落（最多 2 段）内的对话/心声
        let matchedAdj = null;
        for (let step = 1; step <= 2; step++) {
            const adj = paras[posInArr + dir * step];
            if (!adj) continue;
            const adjEm = Array.isArray(adj.emSpans) ? adj.emSpans : [];
            const adjSpans = extractDialogueSpansInText(adj.text, adjEm).filter(s => isUnclaimed(adj.index, s));
            if (adjSpans.length > 0) {
                const picked = dir === 1 ? adjSpans[0] : adjSpans[adjSpans.length - 1];
                matchedAdj = { paraIndex: adj.index, range: picked };
                break;
            }
        }
        if (matchedAdj) {
            results.push({ slot, paraIndex: matchedAdj.paraIndex, range: claim(matchedAdj.paraIndex, matchedAdj.range) });
            continue;
        }

        // 优先级 4：锚点段内另一侧的未占用对话/心声兜底
        const oppositeUnclaimed = sameSpans.filter(s => isUnclaimed(anchorPara.index, s));
        if (oppositeUnclaimed.length > 0) {
            const picked = dir === 1
                ? oppositeUnclaimed[oppositeUnclaimed.length - 1]
                : oppositeUnclaimed[0];
            results.push({ slot, paraIndex: anchorPara.index, range: claim(anchorPara.index, picked) });
            continue;
        }

        // 优先级 5：纯旁白/无引号兜底
        const fallbackExpanded = locateSentenceRangeInText(anchorPara.text, quote);
        if (fallbackExpanded && isUnclaimed(anchorPara.index, fallbackExpanded)) {
            results.push({ slot, paraIndex: anchorPara.index, range: claim(anchorPara.index, fallbackExpanded) });
            continue;
        }
        if (hit && isUnclaimed(anchorPara.index, hit)) {
            results.push({ slot, paraIndex: anchorPara.index, range: claim(anchorPara.index, hit) });
            continue;
        }

        results.push({ slot, paraIndex: anchorPara.index, range: null });
    }

    return results;
}

const STANDARD_MD_BLOCK_TAGS = new Set(['P', 'BLOCKQUOTE', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE']);
const STANDARD_MD_DESC_SELECTOR = 'p, blockquote, ul, ol, h1, h2, h3, h4, h5, h6, pre';
const STANDARD_MD_DESC_TAGS = new Set(['P', 'BLOCKQUOTE', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE']);

function getElTag(node) {
    if (!node || node.nodeType !== 1) return '';
    return String(node.nodeName || node.tagName || '').toUpperCase();
}

function parentContainsStandardMdBlock(parent) {
    if (!parent) return false;
    if (typeof parent.querySelector === 'function') {
        return Boolean(parent.querySelector(STANDARD_MD_DESC_SELECTOR));
    }
    const stack = [...(parent.childNodes || [])];
    while (stack.length > 0) {
        const cur = stack.pop();
        if (!cur || cur.nodeType !== 1) continue;
        if (STANDARD_MD_DESC_TAGS.has(getElTag(cur))) return true;
        const ch = cur.childNodes || [];
        for (let i = 0; i < ch.length; i++) stack.push(ch[i]);
    }
    return false;
}

function isDescendantOf(ancestor, node) {
    if (!ancestor || !node) return false;
    if (typeof ancestor.contains === 'function') {
        return ancestor.contains(node);
    }
    let cur = node;
    while (cur) {
        if (cur === ancestor) return true;
        cur = cur.parentNode || null;
    }
    return false;
}

/**
 * 识别自定义 HTML 卡片（非标准 Markdown 块）的最近外层挂载容器。
 * - 标准 Markdown 块（p/blockquote/li/h1-h6/pre）或裸行内文本一律返回 null，绝不被外层包裹 <div> 劫持到消息末尾；
 * - 自定义消息卡片向上寻界时，遇到包含标准 Markdown 块或其他槽位目标块的容器立即停止，避免多条消息堆叠到外层末尾。
 * @param {Object|null} paragraph
 * @param {Element|null} rootEl
 * @param {Iterable<Element>|null} [allTargetBlocks=null]
 * @returns {Element|null}
 */
export function findNonMarkdownWidgetContainer(paragraph, rootEl, allTargetBlocks = null) {
    if (!paragraph || !rootEl) return null;
    const blockEl = paragraph.blockEl;
    if (!blockEl || blockEl.nodeType !== 1) return null;
    if (STANDARD_MD_BLOCK_TAGS.has(getElTag(blockEl))) return null;

    const others = [];
    if (allTargetBlocks) {
        for (const el of allTargetBlocks) {
            if (el && el !== blockEl) others.push(el);
        }
    }

    let cur = blockEl;
    while (cur && cur.parentNode && cur.parentNode !== rootEl) {
        const parent = cur.parentNode;
        if (parent.nodeType !== 1) break;
        if (parentContainsStandardMdBlock(parent)) break;
        if (others.length > 0 && others.some(other => isDescendantOf(parent, other))) break;
        cur = parent;
    }
    return cur;
}

/**
 * 按正文阅读顺序稳定排序配音槽位（解决补充/新增槽位在数组末尾导致连播或排队乱序）。
 * @param {Array<Object>} slots
 * @param {Array<Object>} [paragraphs=[]]
 * @returns {Array<Object>}
 */
export function sortVoiceSlotsByReadingOrder(slots, paragraphs = []) {
    const list = Array.isArray(slots) ? slots.slice() : [];
    if (list.length <= 1) return list;

    const paras = Array.isArray(paragraphs) ? paragraphs : [];
    if (paras.length === 0) {
        return list
            .map((slot, origIdx) => {
                const p = Number(slot?.anchor?.para);
                const paraKey = Number.isFinite(p) && p >= 0 ? p : Number.MAX_SAFE_INTEGER;
                return { slot, origIdx, paraKey };
            })
            .sort((a, b) => (a.paraKey - b.paraKey) || (a.origIdx - b.origIdx))
            .map(item => item.slot);
    }

    const slotItems = list.map((slot) => {
        const located = locateAnchorInParagraphs(paras, slot?.anchor || {});
        const rawAt = String(slot?.anchor?.at || '').trim().toLowerCase();
        const at = rawAt === 'before' ? 'before' : (rawAt === 'inside' ? 'inside' : 'after');
        return {
            slot,
            anchorParaIndex: located.paragraph ? located.paragraph.index : -1,
            quote: slot?.anchor?.quote || '',
            at,
        };
    });
    const resolved = resolveSlotsToParagraphTargets(paras, slotItems);
    const metaBySlot = new Map();
    for (const target of resolved) {
        if (!target?.slot || metaBySlot.has(target.slot)) continue;
        const pIdx = Number.isFinite(target.paraIndex) && target.paraIndex >= 0
            ? target.paraIndex
            : Number.MAX_SAFE_INTEGER;
        const startOffset = Number.isFinite(target.range?.start)
            ? target.range.start
            : Number.MAX_SAFE_INTEGER;
        metaBySlot.set(target.slot, { pIdx, startOffset });
    }

    return list
        .map((slot, origIdx) => {
            const meta = metaBySlot.get(slot);
            const fallbackPara = Number(slot?.anchor?.para);
            const paraKey = meta
                ? meta.pIdx
                : (Number.isFinite(fallbackPara) && fallbackPara >= 0 ? fallbackPara : Number.MAX_SAFE_INTEGER);
            const offsetKey = meta ? meta.startOffset : Number.MAX_SAFE_INTEGER;
            return { slot, origIdx, paraKey, offsetKey };
        })
        .sort((a, b) => (a.paraKey - b.paraKey) || (a.offsetKey - b.offsetKey) || (a.origIdx - b.origIdx))
        .map(item => item.slot);
}
