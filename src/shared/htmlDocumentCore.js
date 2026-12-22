// src/shared/htmlDocumentCore.js
// 整页 HTML 多文档切分、SVG 占位保护与纯文本提取（纯核心，零 ST 依赖）。

/** 整页文档判定（也用于围栏块内容） */
export function looksLikeHtmlDocument(text) {
    const t = String(text || '').trim();
    if (!t) return false;
    if (/^<!doctype\s+html/i.test(t)) return true;
    if (/<html[\s>]/i.test(t)) return true;
    return /<head[\s>]/i.test(t) && /<body[\s>]/i.test(t);
}

/** 文档完整性：有 </html>，或 <body> 与 </body> 成对。用来识别"被 ``` 提前截断"的半个文档 */
function isCompleteDocument(text) {
    const t = String(text || '');
    return /<\/html\s*>/i.test(t) || (/<body[\s>]/i.test(t) && /<\/body\s*>/i.test(t));
}

/** 只丢掉"孤零零一行围栏标记"（围栏没配对时残留在前后文里的 ```），不碰真正的代码块 */
function dropLoneFence(text) {
    const t = String(text || '').trim();
    return /^(?:```|~~~)[^\n]*$/.test(t) ? '' : t;
}

/** 查找剩余文本中最早出现的围栏整页文档候选 */
function findEarliestFencedDoc(raw) {
    const openRe = /(?:^|\n)(?:```|~~~)[^\n]*\n/g;
    let open;
    let best = null;
    while ((open = openRe.exec(raw)) !== null) {
        const bodyStart = open.index + open[0].length;
        const closeRe = /(?:^|\n)(?:```|~~~)[ \t]*(?=\n|$)/g;
        closeRe.lastIndex = bodyStart;
        let close;
        let bestForOpen = null;
        while ((close = closeRe.exec(raw)) !== null) {
            const body = raw.slice(bodyStart, close.index);
            if (!looksLikeHtmlDocument(body) || !isCompleteDocument(body)) continue;
            const lead = body.search(/<!doctype\s+html|<html[\s>]/i);
            const cand = {
                kind: 'fenced',
                start: open.index,
                openLength: open[0].length,
                end: close.index + close[0].length,
                bodyEnd: close.index,
                body,
                lead: lead < 0 ? 0 : lead,
            };
            if (
                !bestForOpen
                || cand.lead < bestForOpen.lead
                || (cand.lead === bestForOpen.lead && cand.body.length < bestForOpen.body.length)
            ) {
                bestForOpen = cand;
            }
        }
        if (bestForOpen) {
            best = bestForOpen;
            break; // 按从左到右顺序命中最早的合法围栏文档
        }
    }
    return best;
}

/** 查找剩余文本中最早出现的裸整页文档候选（匹配到第一个 </html>，避免吞掉后续第二个文档） */
function findEarliestBareDoc(raw) {
    const startRe = /<!doctype\s+html[^>]*>|<html[\s>]/gi;
    let startMatch;
    while ((startMatch = startRe.exec(raw)) !== null) {
        const docStart = startMatch.index;
        const afterStart = raw.slice(docStart);
        const endMatch = /<\/html\s*>/i.exec(afterStart);
        let docEnd = raw.length;
        let hasCloseHtml = false;
        if (endMatch) {
            docEnd = docStart + endMatch.index + endMatch[0].length;
            hasCloseHtml = true;
        }
        const doc = raw.slice(docStart, docEnd).trim();
        if (!looksLikeHtmlDocument(doc)) continue;
        // 没有 doctype 时要求有闭合证据，避免正文里只是"提到了 <html> 标签"就被当成整页
        if (!/^<!doctype/i.test(doc) && !hasCloseHtml) continue;
        return {
            kind: 'bare',
            start: docStart,
            end: docEnd,
            doc,
        };
    }
    return null;
}

/**
 * 把生成内容按顺序切分为多段 `{ type: 'text'|'doc', content }`。
 * 支持同一条番外内出现多个围栏或裸 HTML 整页文档与 Markdown 交替混排。
 * @param {string} text
 * @returns {Array<{ type: 'text'|'doc', content: string }>|null} 没有整页文档时返回 null
 */
export function splitHtmlDocuments(text, { maxDocs = 32 } = {}) {
    const raw0 = String(text || '').replace(/\r\n?/g, '\n');
    if (!raw0.trim()) return null;

    const segments = [];
    let rest = raw0;
    let docCount = 0;

    const pushText = (t) => {
        const cleaned = dropLoneFence(t);
        if (!cleaned) return;
        const last = segments[segments.length - 1];
        if (last && last.type === 'text') {
            last.content += `\n${cleaned}`;
        } else {
            segments.push({ type: 'text', content: cleaned });
        }
    };

    while (rest && docCount < maxDocs) {
        const fenced = findEarliestFencedDoc(rest);
        const bare = findEarliestBareDoc(rest);
        if (!fenced && !bare) break;

        let pick;
        if (fenced && bare) {
            // 若裸文档起点落在围栏文档内部，优先选围栏文档；否则谁更靠前选谁
            pick = (fenced.start <= bare.start) ? fenced : bare;
        } else {
            pick = fenced || bare;
        }

        if (pick.kind === 'fenced') {
            let body = pick.body;
            let before = rest.slice(0, pick.start);
            let after = rest.slice(pick.end);

            const docStartInBody = body.search(/<!doctype\s+html|<html[\s>]/i);
            if (docStartInBody > 0) {
                before += (before ? '\n' : '') + body.slice(0, docStartInBody);
                body = body.slice(docStartInBody);
            }
            const htmlEnd = /<\/html\s*>/i.exec(body);
            if (htmlEnd) {
                const end = htmlEnd.index + htmlEnd[0].length;
                if (end < body.length) {
                    after = body.slice(end) + (after ? '\n' : '') + after;
                    body = body.slice(0, end);
                }
            }
            pushText(before);
            segments.push({ type: 'doc', content: body.trim() });
            rest = after;
        } else {
            pushText(rest.slice(0, pick.start));
            segments.push({ type: 'doc', content: pick.doc.trim() });
            rest = rest.slice(pick.end);
        }
        docCount += 1;
    }

    if (docCount === 0) return null;
    pushText(rest);
    return segments;
}

/**
 * 兼容旧接口：把生成内容切成「前置文字 / 首个整页文档 / 后置文字」三段。
 * @param {string} text
 * @returns {{before:string, doc:string, after:string}|null}
 */
export function splitHtmlDocument(text) {
    const segs = splitHtmlDocuments(text);
    if (!segs) return null;
    const firstDocIdx = segs.findIndex(s => s.type === 'doc');
    if (firstDocIdx < 0) return null;
    const before = segs.slice(0, firstDocIdx).map(s => s.content).filter(Boolean).join('\n');
    const doc = segs[firstDocIdx].content;
    const after = segs.slice(firstDocIdx + 1).map(s => s.content).filter(Boolean).join('\n');
    return { before, doc, after };
}

/** 从 HTML/srcdoc 字符串提取折叠空白后的纯文本（供多 iframe 配图锚点路由） */
export function extractPlainTextFromHtml(html) {
    return String(html || '')
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&amp;/gi, '&')
        .replace(/\s+/g, ' ')
        .trim();
}

const SVG_TAG_RE = /<svg\b[^>]*>|<\/svg\s*>/gi;
const FENCED_SVG_RE = /(?:^|\n)(?:```|~~~)(?:svg|xml)?[ \t]*\n([\s\S]*?)\n(?:```|~~~)[ \t]*(?=\n|$)/gi;

/**
 * 在 Markdown 转换（showdown）前保护 <svg>...</svg> 块（同时解包 ```svg/```xml/``` 围栏，并支持嵌套 <svg> 配对），
 * 避免 showdown 把 SVG 变成 <pre><code> 或插 <br>/<p> 破坏矢量结构。
 * @param {string} text
 * @returns {{ text: string, blocks: string[] }}
 */
export function protectSvgBlocks(text) {
    let src = String(text ?? '');
    if (!/<svg\b/i.test(src)) return { text: src, blocks: [] };
    const blocks = [];

    // 1) 先解包独立围栏里的完整 <svg>...</svg>（保留围栏外的前后换行）
    src = src.replace(/\r\n?/g, '\n').replace(FENCED_SVG_RE, (full, body) => {
        const trimmed = String(body || '').trim();
        if (!/^<svg\b/i.test(trimmed) || !/<\/svg\s*>$/i.test(trimmed)) return full;
        const idx = blocks.length;
        blocks.push(trimmed);
        return `\n\nCCORE_SVG_BLOCK_${idx}_TOKEN\n\n`;
    });

    // 2) 再配对提取裸 <svg>...</svg>（支持嵌套与自闭合）
    let out = '';
    let cursor = 0;
    let depth = 0;
    let blockStart = -1;

    SVG_TAG_RE.lastIndex = 0;
    let m;
    while ((m = SVG_TAG_RE.exec(src)) !== null) {
        const tag = m[0];
        const isClose = /^<\s*\//i.test(tag);
        if (!isClose) {
            if (depth === 0) blockStart = m.index;
            // 忽略自闭合 <svg ... />
            if (!/\/\s*>$/.test(tag)) {
                depth += 1;
            } else if (depth === 0) {
                const idx = blocks.length;
                blocks.push(tag);
                out += src.slice(cursor, blockStart) + `\n\nCCORE_SVG_BLOCK_${idx}_TOKEN\n\n`;
                cursor = m.index + tag.length;
                blockStart = -1;
            }
        } else if (depth > 0) {
            depth -= 1;
            if (depth === 0 && blockStart >= 0) {
                const end = m.index + tag.length;
                const idx = blocks.length;
                blocks.push(src.slice(blockStart, end));
                out += src.slice(cursor, blockStart) + `\n\nCCORE_SVG_BLOCK_${idx}_TOKEN\n\n`;
                cursor = end;
                blockStart = -1;
            }
        }
    }

    if (blocks.length === 0) return { text: src, blocks: [] };
    out += src.slice(cursor);
    return { text: out, blocks };
}

/**
 * 还原被 protectSvgBlocks 替换的 <svg> 块，同时剥掉 showdown 可能包裹在占位符外层的 <p>...</p>。
 * @param {string} html
 * @param {string[]} blocks
 * @returns {string}
 */
export function restoreSvgBlocks(html, blocks) {
    let out = String(html ?? '');
    if (!Array.isArray(blocks) || blocks.length === 0) return out;
    out = out.replace(/<p>\s*CCORE_SVG_BLOCK_(\d+)_TOKEN\s*<\/p>/g, (full, idxStr) => {
        const idx = Number(idxStr);
        return blocks[idx] !== undefined ? blocks[idx] : full;
    });
    out = out.replace(/CCORE_SVG_BLOCK_(\d+)_TOKEN/g, (full, idxStr) => {
        const idx = Number(idxStr);
        return blocks[idx] !== undefined ? blocks[idx] : full;
    });
    return out;
}
