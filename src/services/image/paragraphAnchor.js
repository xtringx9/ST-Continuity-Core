// src/services/image/paragraphAnchor.js
// 共用切段与锚点定位器（零 ST 依赖，规划期算 para 与渲染期定位段落 100% 共用）。

export const IMAGE_CARD_ATTR = 'data-ccore-image-card';
export const VOICE_CARD_ATTR = 'data-ccore-voice-card';

const BLOCK_LEAF_TAGS = new Set([
    'P', 'BLOCKQUOTE', 'PRE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'FIGURE', 'TABLE',
]);
const BLOCK_CONTAINER_TAGS = new Set([
    'DIV', 'SECTION', 'ARTICLE', 'ASIDE', 'MAIN', 'HEADER', 'FOOTER', 'NAV', 'UL', 'OL', 'DETAILS',
]);
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'SVG']);

function isHiddenDomElement(node) {
    if (!node || node.nodeType !== 1) return false;
    if (typeof node.hasAttribute === 'function' && node.hasAttribute('hidden')) return true;
    const styleAttr = typeof node.getAttribute === 'function' ? String(node.getAttribute('style') || '') : '';
    if (/display\s*:\s*none/i.test(styleAttr)) return true;
    if (node.style && node.style.display === 'none') return true;
    return false;
}

/**
 * 折叠空白并统一换行符，用于常规文本对比
 * @param {string} text
 * @returns {string}
 */
export function normalizeQuoteText(text) {
    if (typeof text !== 'string') return '';
    return text.replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim();
}

/**
 * 模糊归一化：空白折叠 + 省略号统一 + 中英文弯引号统一
 * @param {string} text
 * @returns {string}
 */
export function normalizeFuzzyText(text) {
    return normalizeQuoteText(text)
        .replace(/\.{3,}/g, '…')
        .replace(/[“”「」『』]/g, '"')
        .replace(/[‘’]/g, "'");
}

/**
 * 去除行内 Markdown 样式符号（如包围心声/斜体的 *、_、`、~），避免渲染后匹配不上
 * @param {string} text
 * @returns {string}
 */
export function stripInlineMarkdownSymbols(text) {
    if (typeof text !== 'string') return '';
    return text.replace(/[*_`~]+/g, '');
}

/**
 * 将常见 Markdown 正文剥离为接近渲染后的纯文本（供无 DOM 时切段兜底）
 * @param {string} md
 * @returns {string}
 */
export function stripMarkdownToPlainText(md) {
    if (typeof md !== 'string') return '';
    let text = md.replace(/\r\n?/g, '\n');

    // 代码围栏行去掉 ```lang
    text = text.replace(/^[ \t]*```[^\n]*$/gm, '');
    // 图片 ![alt](url) -> alt；链接 [label](url) -> label
    text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
    text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
    // 行内 HTML 标签剥离（保留 <br> 为换行）
    text = text.replace(/<br\s*\/?>/gi, '\n');
    text = text.replace(/<\/?(?:p|div|blockquote|li|h[1-6]|section|article)[^>]*>/gi, '\n');
    text = text.replace(/<[^>]+>/g, '');
    // 块级前缀（标题、引用、无序/有序列表符号、分隔线）
    text = text.replace(/^[ \t]*#{1,6}[ \t]+/gm, '');
    text = text.replace(/^[ \t]*>[ \t]?/gm, '');
    text = text.replace(/^[ \t]*(?:[-+*]|\d+\.)[ \t]+/gm, '');
    text = text.replace(/^[ \t]*(?:[-*_]){3,}[ \t]*$/gm, '');
    // 行内强调与反引号
    text = text.replace(/`([^`]+)`/g, '$1');
    text = text.replace(/(\*\*\*|___)(.*?)\1/g, '$2');
    text = text.replace(/(\*\*|__)(.*?)\1/g, '$2');
    text = text.replace(/~~(.*?)~~/g, '$1');
    text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1$2');
    text = text.replace(/(^|[^_])_([^_\n]+)_(?!_)/g, '$1$2');

    return text;
}

/**
 * 纯文本 / Markdown 切段兜底（优先按空行分段；无空行时按单换行分段）
 * @param {string} rawText
 * @returns {Array<{ index: number, text: string, blockEl: null, insertBeforeNode: null, insertAfterNode: null }>}
 */
export function splitPlainTextToParagraphs(rawText) {
    const plain = stripMarkdownToPlainText(rawText);
    if (!plain.trim()) return [];

    const byBlank = plain
        .split(/\n[ \t]*\n+/)
        .map(s => s.replace(/\n+/g, '\n').trim())
        .filter(Boolean);

    let chunks = byBlank;
    if (byBlank.length === 1 && byBlank[0].includes('\n')) {
        const byLine = byBlank[0]
            .split(/\n+/)
            .map(s => s.trim())
            .filter(Boolean);
        if (byLine.length > 1) {
            chunks = byLine;
        }
    }

    return chunks.map((text, index) => ({
        index,
        text,
        blockEl: null,
        insertBeforeNode: null,
        insertAfterNode: null,
    }));
}

function isInjectedCardNode(node) {
    return !!(
        node
        && node.nodeType === 1
        && typeof node.hasAttribute === 'function'
        && (node.hasAttribute(IMAGE_CARD_ATTR) || node.hasAttribute(VOICE_CARD_ATTR))
    );
}

function getTagName(node) {
    return node && node.nodeType === 1 && node.nodeName ? String(node.nodeName).toUpperCase() : '';
}

function isBlockElement(node) {
    const tag = getTagName(node);
    return BLOCK_LEAF_TAGS.has(tag) || BLOCK_CONTAINER_TAGS.has(tag);
}

function hasDirectBlockChildren(el) {
    const children = el?.childNodes || [];
    for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (child.nodeType !== 1 || isInjectedCardNode(child)) continue;
        const tag = getTagName(child);
        if (SKIP_TAGS.has(tag) || isHiddenDomElement(child)) continue;
        if (isBlockElement(child) || hasDirectBlockChildren(child)) {
            return true;
        }
    }
    return false;
}

/**
 * 收集任意 DOM 节点内的纯文本（<br> 记为 \n，跳过 script/style 与自有图片卡片）
 * 优先使用原生 TreeWalker，无原生支持时退回递归遍历（便于 Node mock DOM 测试）。
 * @param {Node} root
 * @returns {string}
 */
export function collectPlainTextFromNode(root) {
    if (!root) return '';
    const doc = root.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (doc && typeof doc.createTreeWalker === 'function' && typeof NodeFilter !== 'undefined') {
        try {
            const parts = [];
            const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ALL, {
                acceptNode(node) {
                    if (node.nodeType === 1) {
                        const tag = getTagName(node);
                        if (SKIP_TAGS.has(tag) || isInjectedCardNode(node) || isHiddenDomElement(node)) {
                            return NodeFilter.FILTER_REJECT;
                        }
                        if (tag === 'BR') return NodeFilter.FILTER_ACCEPT;
                        return NodeFilter.FILTER_SKIP;
                    }
                    if (node.nodeType === 3) return NodeFilter.FILTER_ACCEPT;
                    return NodeFilter.FILTER_SKIP;
                },
            });
            while (walker.nextNode()) {
                const cur = walker.currentNode;
                if (cur.nodeType === 3) {
                    if (cur.textContent) parts.push(cur.textContent);
                } else if (getTagName(cur) === 'BR') {
                    parts.push('\n');
                }
            }
            return parts.join('');
        } catch {
            // 降级到递归遍历
        }
    }

    const parts = [];
    const walk = (node) => {
        if (!node) return;
        if (node.nodeType === 3) {
            if (node.textContent) parts.push(node.textContent);
            return;
        }
        if (node.nodeType !== 1) return;
        const tag = getTagName(node);
        if (SKIP_TAGS.has(tag) || isInjectedCardNode(node) || isHiddenDomElement(node)) return;
        if (tag === 'BR') {
            parts.push('\n');
            return;
        }
        const children = node.childNodes || [];
        for (let i = 0; i < children.length; i++) {
            walk(children[i]);
        }
    };
    walk(root);
    return parts.join('');
}

/**
 * 计算合法块级插入目标（避免把卡片插到 <ul>/<ol>/<table> 内部非合法位置或 <p> 内部）
 */
function resolveSafeBlockTarget(el, rootEl) {
    if (!el || el === rootEl) return el;
    const tag = getTagName(el);
    if (tag === 'LI') {
        // UL / OL 内部只能放 LI，卡片须挂在列表容器本身的前/后
        let cur = el.parentNode;
        while (cur && cur !== rootEl) {
            const pTag = getTagName(cur);
            if (pTag === 'UL' || pTag === 'OL') {
                return cur;
            }
            cur = cur.parentNode;
        }
    }
    return el;
}

/**
 * 从渲染后的消息容器（如 .mes_text）提取段落序列与对应合法块级插入锚点
 * @param {Element} rootEl
 * @returns {Array<{ index: number, text: string, blockEl: Element|null, insertBeforeNode: Node|null, insertAfterNode: Node|null }>}
 */
export function extractDomParagraphs(rootEl) {
    if (!rootEl) return [];
    const rawParas = [];

    const pushBlockParagraph = (el) => {
        const text = collectPlainTextFromNode(el).trim();
        if (!text) return;
        const safeTarget = resolveSafeBlockTarget(el, rootEl);
        rawParas.push({
            text,
            blockEl: safeTarget,
            insertBeforeNode: safeTarget,
            insertAfterNode: safeTarget,
        });
    };

    const flushInlineGroup = (nodes) => {
        if (!nodes.length) return;
        const text = nodes.map(n => collectPlainTextFromNode(n)).join('').trim();
        if (!text) return;
        rawParas.push({
            text,
            blockEl: null,
            insertBeforeNode: nodes[0],
            insertAfterNode: nodes[nodes.length - 1],
        });
    };

    const walkChildren = (container) => {
        let inlineNodes = [];
        const children = container.childNodes || [];
        for (let i = 0; i < children.length; i++) {
            const child = children[i];
            if (isInjectedCardNode(child)) continue;
            if (child.nodeType === 1) {
                const tag = getTagName(child);
                if (SKIP_TAGS.has(tag) || isHiddenDomElement(child)) continue;

                if (tag === 'BR') {
                    flushInlineGroup(inlineNodes);
                    inlineNodes = [];
                    continue;
                }

                if (BLOCK_LEAF_TAGS.has(tag)) {
                    flushInlineGroup(inlineNodes);
                    inlineNodes = [];
                    if (tag === 'LI' && hasDirectBlockChildren(child)) {
                        walkChildren(child);
                    } else {
                        pushBlockParagraph(child);
                    }
                    continue;
                }

                if (BLOCK_CONTAINER_TAGS.has(tag)) {
                    flushInlineGroup(inlineNodes);
                    inlineNodes = [];
                    if (hasDirectBlockChildren(child)) {
                        walkChildren(child);
                    } else {
                        pushBlockParagraph(child);
                    }
                    continue;
                }

                inlineNodes.push(child);
            } else if (child.nodeType === 3) {
                inlineNodes.push(child);
            }
        }
        flushInlineGroup(inlineNodes);
    };

    walkChildren(rootEl);

    return rawParas.map((item, index) => ({
        index,
        ...item,
    }));
}

/**
 * 在段落集合中查找所有匹配的引用位置（精确匹配优先，无命中回退模糊归一化匹配）
 * @param {Array<{ index: number, text: string }>} paragraphs
 * @param {string} quote
 * @returns {Array<{ paraIndex: number, offset: number, fuzzy: boolean }>}
 */
export function findAllQuoteMatches(paragraphs, quote) {
    const list = Array.isArray(paragraphs) ? paragraphs : [];
    const rawQuote = typeof quote === 'string' ? quote.trim() : '';
    if (!rawQuote || list.length === 0) return [];

    // Pass 1: 原文精确匹配
    const exactHits = [];
    for (let i = 0; i < list.length; i++) {
        const text = String(list[i]?.text || '');
        if (!text) continue;
        let from = 0;
        while (from < text.length) {
            const idx = text.indexOf(rawQuote, from);
            if (idx === -1) break;
            exactHits.push({ paraIndex: i, offset: idx, fuzzy: false });
            from = idx + Math.max(1, rawQuote.length);
        }
    }
    if (exactHits.length > 0) return exactHits;

    // Pass 2: 折叠空白 / 省略号 / 弯引号归一后匹配
    const normQuote = normalizeFuzzyText(rawQuote);
    if (!normQuote) return [];
    const fuzzyHits = [];
    for (let i = 0; i < list.length; i++) {
        const normText = normalizeFuzzyText(String(list[i]?.text || ''));
        if (!normText) continue;
        let from = 0;
        while (from < normText.length) {
            const idx = normText.indexOf(normQuote, from);
            if (idx === -1) break;
            fuzzyHits.push({ paraIndex: i, offset: idx, fuzzy: true });
            from = idx + Math.max(1, normQuote.length);
        }
    }
    if (fuzzyHits.length > 0) return fuzzyHits;

    // Pass 3: 剥离行内 Markdown 符号（如 ）* / *心声*）后再次归一化匹配
    const mdCleanQuote = normalizeFuzzyText(stripInlineMarkdownSymbols(rawQuote));
    if (!mdCleanQuote) return [];
    const mdHits = [];
    for (let i = 0; i < list.length; i++) {
        const mdCleanText = normalizeFuzzyText(stripInlineMarkdownSymbols(String(list[i]?.text || '')));
        if (!mdCleanText) continue;
        let from = 0;
        while (from < mdCleanText.length) {
            const idx = mdCleanText.indexOf(mdCleanQuote, from);
            if (idx === -1) break;
            mdHits.push({ paraIndex: i, offset: idx, fuzzy: true });
            from = idx + Math.max(1, mdCleanQuote.length);
        }
    }
    return mdHits;
}

/**
 * 渲染期锚点定位回退链：quote(+occurrence) -> para 索引 -> 消息末尾
 * @param {Array<{ index: number, text: string }>} paragraphs
 * @param {{ quote?: string, para?: number, occurrence?: number, at?: 'before'|'after' }} [anchor]
 * @returns {{ matchedBy: 'quote'|'para'|'end', para: number, occurrence: number, at: 'before'|'after', paragraph: Object|null }}
 */
export function locateAnchorInParagraphs(paragraphs, anchor = {}) {
    const list = Array.isArray(paragraphs) ? paragraphs : [];
    const rawAt = String(anchor?.at || '').trim().toLowerCase();
    const at = rawAt === 'before' ? 'before' : (rawAt === 'inside' ? 'inside' : 'after');
    const rawOcc = Number(anchor?.occurrence);
    const occurrence = Number.isInteger(rawOcc) && rawOcc >= 0 ? rawOcc : 0;

    // 1. quote + occurrence 精确/模糊定位
    const quote = typeof anchor?.quote === 'string' ? anchor.quote.trim() : '';
    if (quote && list.length > 0) {
        const hits = findAllQuoteMatches(list, quote);
        if (hits.length > 0) {
            const chosen = hits[Math.min(occurrence, hits.length - 1)];
            return {
                matchedBy: 'quote',
                para: chosen.paraIndex,
                occurrence,
                at,
                paragraph: list[chosen.paraIndex] || null,
            };
        }
    }

    // 2. 回退到保存期计算的 para 索引
    const rawPara = Number(anchor?.para);
    if (Number.isInteger(rawPara) && rawPara >= 0 && rawPara < list.length) {
        return {
            matchedBy: 'para',
            para: rawPara,
            occurrence,
            at,
            paragraph: list[rawPara] || null,
        };
    }

    // 3. 兜底消息末尾
    const lastIdx = list.length > 0 ? list.length - 1 : 0;
    return {
        matchedBy: 'end',
        para: lastIdx,
        occurrence: 0,
        at: 'after',
        paragraph: list.length > 0 ? list[lastIdx] : null,
    };
}

/**
 * 规划保存期计算锚点坐标（与渲染期共用同一切段与查找逻辑）
 * @param {Array<{ index: number, text: string }>} paragraphs
 * @param {string} quote
 * @param {'before'|'after'} [at='after']
 * @param {number} [preferredOccurrence]
 * @returns {{ quote: string, para: number, occurrence: number, at: 'before'|'after', matched: boolean }}
 */
export function computeAnchorForQuote(paragraphs, quote, at = 'after', preferredOccurrence = undefined) {
    const list = Array.isArray(paragraphs) ? paragraphs : [];
    const cleanQuote = typeof quote === 'string' ? quote.trim() : '';
    const rawAt = String(at || '').trim().toLowerCase();
    const safeAt = rawAt === 'before' ? 'before' : (rawAt === 'inside' ? 'inside' : 'after');
    const hasPref = Number.isInteger(preferredOccurrence) && preferredOccurrence >= 0;
    const occ = hasPref ? preferredOccurrence : 0;

    if (cleanQuote && list.length > 0) {
        const hits = findAllQuoteMatches(list, cleanQuote);
        if (hits.length > 0) {
            const chosenIdx = Math.min(occ, hits.length - 1);
            return {
                quote: cleanQuote,
                para: hits[chosenIdx].paraIndex,
                occurrence: chosenIdx,
                at: safeAt,
                matched: true,
            };
        }
    }

    return {
        quote: cleanQuote,
        para: list.length > 0 ? list.length - 1 : 0,
        occurrence: 0,
        at: safeAt,
        matched: false,
    };
}
