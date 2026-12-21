// src/shared/htmlDocument.js
// 生成内容「整页 HTML」渲染：把模型输出的完整文档放进一个独立的沙盒子 iframe（srcdoc）。
//
// 为什么不复用片段管线（shared/messageRenderer）：
//   片段管线会给每条 CSS 选择器加作用域前缀 → `:root` / `html` / `body` 变成
//   `.ccore-generator-block :root` 这种永远匹配不到的选择器；而整页作品的主题恰恰写在
//   这些选择器上（CSS 变量、body 背景），加前缀后整页配色会整体塌掉。
//   独立文档 = 它自己的 :root/html/body，CSS 按原样生效，且与外层消息、同层模块天然隔离。
//
// 脚本与安全：
//   页面自带的内联 <script>（按钮/交互）会被保留、放到 body 末尾，在沙盒子 iframe 里运行；
//   内联事件处理器（onclick/onchange 等）也一并保留（经 CCORE_DOC_SANITIZE 专用 hook 放行），
//   否则纯 onclick 驱动的交互页面按钮会全部失效。
//   沙盒仅 allow-scripts / allow-popups / allow-forms，不给 same-origin、不允许顶层导航，
//   脚本/处理器能操作自己的 DOM，但碰不到父页面、cookie、localStorage。带 src 的外链脚本丢弃。
//
// 判定规则（无配置项）：
//   1. 围栏块（``` 或 ~~~）里的内容像整页 → 取该块（模型常先写一句说明再给围栏）
//   2. 没有围栏、或围栏内容不像 → 在整个文本里找 <!DOCTYPE/<html 的起点切分
//   "像整页" = 以 <!DOCTYPE html> 开头，或含 <html>，或 <head> 与 <body> 同时出现。
//   文档前后的其它文字不会被丢弃：由 splitHtmlDocument 一并返回，调用方按顺序分别渲染。

import { DOMPurify } from '../../../../../../lib.js';
import { isExternalMediaAllowed } from '../../../../../chats.js';
import { debugLog } from '../utils/logger.js';

const LOG_TAG = '[HtmlDocument]';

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

/**
 * 把生成内容切成「前置文字 / 整页文档 / 后置文字」三段。
 * 前后文字（模型的说明、"以下是小剧场"之类）不会被吞掉，调用方按原顺序分别渲染。
 * @param {string} text 已过 filters 的原文
 * @returns {{before:string, doc:string, after:string}|null} 没有整页文档时返回 null
 */
export function splitHtmlDocument(text) {
    // 统一换行：模型输出常有 CRLF(\r\n)，围栏/行首匹配都按 \n 来，先归一
    const raw = String(text || '').replace(/\r\n?/g, '\n');
    if (!raw.trim()) return null;

    // 1) 围栏块优先：枚举「开围栏 × 闭合围栏」候选，挑最像"文档本体"的那个区间。
    //    不能只取第一个闭合围栏：页面正文里若自带 ``` 代码块，会被误当成外层闭合而截断半个文档；
    //    也不能只取第一个开围栏：前面若还有别的代码块，会把它的内容一起卷进来。
    //    取舍规则：文档起点在区间内的偏移最小（最好就是 0），同等偏移取区间最短的那个。
    const candidates = [];
    const openRe = /(?:^|\n)(?:```|~~~)[^\n]*\n/g;
    let open;
    while ((open = openRe.exec(raw)) !== null) {
        const bodyStart = open.index + open[0].length;
        const closeRe = /(?:^|\n)(?:```|~~~)[ \t]*(?=\n|$)/g;
        closeRe.lastIndex = bodyStart;
        let close;
        while ((close = closeRe.exec(raw)) !== null) {
            const body = raw.slice(bodyStart, close.index);
            if (!looksLikeHtmlDocument(body) || !isCompleteDocument(body)) continue;
            const lead = body.search(/<!doctype\s+html|<html[\s>]/i);
            candidates.push({
                openIndex: open.index,
                openLength: open[0].length,
                closeIndex: close.index,
                closeLength: close[0].length,
                body,
                lead: lead < 0 ? 0 : lead,
            });
        }
    }
    if (candidates.length > 0) {
        candidates.sort((a, b) => (a.lead - b.lead) || (a.body.length - b.body.length));
        const best = candidates[0];
        let body = raw.slice(best.openIndex + best.openLength, best.closeIndex);
        let before = raw.slice(0, best.openIndex);
        let after = raw.slice(best.closeIndex + best.closeLength);

        // 候选区间里可能混着前置的代码块/说明：把文档起点之前的内容挪回 before，
        // 把 </html> 之后的内容挪到 after，否则它们会当作文本跑进页面正文里。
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

        return {
            before: dropLoneFence(before),
            doc: body.trim(),
            after: dropLoneFence(after),
        };
    }

    // 2) 裸文档：从 <!DOCTYPE / <html 的起点切开，最后出现的 </html> 收尾
    const startMatch = /<!doctype\s+html[^>]*>|<html[\s>]/i.exec(raw);
    if (!startMatch) return null;
    const docStart = startMatch.index;
    let docEnd = raw.length;
    const endRe = /<\/html\s*>/gi;
    let endMatch;
    while ((endMatch = endRe.exec(raw)) !== null) docEnd = endMatch.index + endMatch[0].length;

    const doc = raw.slice(docStart, docEnd).trim();
    if (!looksLikeHtmlDocument(doc)) return null;
    // 没有 doctype 时要求有闭合证据，避免正文里只是"提到了 <html> 标签"就被当成整页
    if (!/^<!doctype/i.test(doc) && !/<\/html\s*>/i.test(doc)) {
        debugLog(LOG_TAG, '疑似提到 <html> 但缺少 </html> 闭合，按普通文本处理');
        return null;
    }
    return {
        before: dropLoneFence(raw.slice(0, docStart)),
        doc,
        after: dropLoneFence(raw.slice(docEnd)),
    };
}

/** 片段消毒配置：
 *  - MESSAGE_SANITIZE:false 关闭 ST 的 class → custom-* 改名（整页 CSS 用原类名）
 *  - CCORE_DOC_SANITIZE:true 是自定义标记，配合下方 hook 放行内联事件处理器（onclick 等） */
const DOC_SANITIZE_CONFIG = {
    RETURN_DOM: false,
    RETURN_DOM_FRAGMENT: false,
    RETURN_TRUSTED_TYPE: false,
    MESSAGE_SANITIZE: false,
    CCORE_DOC_SANITIZE: true,
};

// 放行整页文档里的内联事件处理器（onclick/onchange…）。
// 安全依据：文档运行在无 same-origin 的沙盒子 iframe 里，这些处理器只能作用于文档自己的 DOM，
// 碰不到父页面/聊天数据；若不保留，纯 onclick 驱动的交互页面按钮会全部失效。
let docAttrHookInstalled = false;
function ensureDocAttrHook() {
    if (docAttrHookInstalled) return;
    docAttrHookInstalled = true;
    DOMPurify.addHook('uponSanitizeAttribute', (node, data, config) => {
        if (!config || !config.CCORE_DOC_SANITIZE) return;
        if (data.attrName && /^on/i.test(data.attrName)) {
            data.forceKeepAttr = true;
        }
    });
}

/** 明确的危险标签先物理摘掉（DOMPurify 是主防线，这里是保险）。
 *  ⚠️ <script> 不在这里删：内联脚本会先在 extractInlineScripts 里取出、消毒后再放回 body 末尾，
 *     让页面自带的按钮/交互脚本能在沙盒子 iframe 里运行；带 src 的外链脚本一律丢弃。 */
function stripDangerousTags(html) {
    return html
        .replace(/<iframe\b[\s\S]*?<\/iframe>/gi, '')
        .replace(/<(link|base|meta|object|embed)\b[^>]*>/gi, '');
}

/**
 * 提取内联 <script>（供沙盒内运行）：
 * - 带 src 的外链脚本直接丢弃（不加载远程代码）
 * - 正文里又出现 </script> 的视为畸形，丢弃
 * 返回去掉脚本的 HTML + 脚本正文数组（消毒后再拼回 body 末尾）。
 */
function extractInlineScripts(html) {
    const scripts = [];
    const out = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi, (match, attrs, content) => {
        if (/\bsrc\s*=/i.test(attrs)) return '';
        if (/<\/script/i.test(content)) return '';
        scripts.push(content);
        return '';
    });
    return { html: out, scripts };
}

/** CSS 清洗：去 @import；不允许外链媒体时把外链 url() 去掉（与 ST 消息渲染同策略） */
function sanitizeCss(css) {
    let out = String(css || '').replace(/@import[^;]*;?/gi, '');
    let externalAllowed = true;
    try {
        externalAllowed = isExternalMediaAllowed();
    } catch (e) {
        externalAllowed = false;
    }
    if (!externalAllowed) {
        out = out.replace(/url\(\s*(['"]?)https?:\/\/[^)]*\)/gi, 'none');
    }
    return out;
}

/**
 * 固定高度页面（依赖 vh）的 flex 收缩修复。
 * 生成页常见写法：外层 .shell{overflow:hidden;height:100vh} + 内部 .main{flex:1;flex-direction:column}
 * + 滚动区 {flex:1;overflow-y:auto}。flex 子项默认 min-height:auto，滚动区会被内容撑高、
 * 越过外壳被裁掉 —— 结果既看不到底部，也没有滚动条。给"父级是 flex 且自身可滚动"的元素补 min-height:0。
 */
function makeFlexShrinkScript() {
    return `
(function () {
    function fix() {
        try {
            var nodes = document.querySelectorAll('*');
            for (var i = 0; i < nodes.length; i++) {
                var el = nodes[i];
                var cs = getComputedStyle(el);
                if (cs.overflowY !== 'auto' && cs.overflowY !== 'scroll') continue;
                // 滚动区自身允许被压缩
                el.style.minHeight = '0';
                // 只看父级不够：中间可能还夹着几层 flex 容器（如 .shell > .main > .messages），
                // 它们的 min-height:auto 会把整条链路撑高，滚动区随之被顶出外壳、裁切。
                // 一路向上直到最近的滚动祖先（或 body），把经过的 flex 项都放开收缩。
                var p = el.parentElement;
                var guard = 0;
                while (p && p !== document.body && guard++ < 20) {
                    var pcs = getComputedStyle(p);
                    if (pcs.display && pcs.display.indexOf('flex') === 0) p.style.minHeight = '0';
                    if (pcs.overflowY === 'auto' || pcs.overflowY === 'scroll') break;
                    p = p.parentElement;
                }
            }
        } catch (e) { /* 忽略：结构异常时保持原样 */ }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fix);
    else fix();
    window.addEventListener('load', fix);
})();
`;
}

/** 子 iframe 高度自适应：沙盒（无 allow-same-origin）下拿不到 frameElement，改用 postMessage 回传高度 */
function makeResizeScript(docId) {
    const idLiteral = JSON.stringify(docId);
    return `
(function () {
    if (window.__ccDocResize) return;
    window.__ccDocResize = true;
    function notify() {
        try {
            var doc = document.documentElement;
            var body = document.body;
            var h = Math.max(doc ? doc.scrollHeight : 0, body ? body.scrollHeight : 0);
            if (h > 0 && window.parent && window.parent.postMessage) {
                window.parent.postMessage({ __ccore: 'ccDocHeight', id: ${idLiteral}, h: h }, '*');
            }
        } catch (e) { /* 跨域等异常一律忽略，保持初始高度 */ }
    }
    window.__ccDocNotifyHeight = notify;
    if (window.ResizeObserver) new ResizeObserver(notify).observe(document.documentElement);
    window.addEventListener('load', notify);
    window.addEventListener('resize', notify);
    notify();
})();
`;
}

// 占位 id 计数器（唯一标识，供 postMessage 高度回传时匹配到对应 iframe）
let docSeq = 0;
function nextDocId() {
    docSeq += 1;
    return 'ccdoc-' + docSeq + '-' + Date.now().toString(36);
}

/** 沙盒子 iframe 内行内配图挂载桥：按段落锚点插卡、监听动态 DOM 渲染、回传按钮动作与高度 */
function makeExtraImageBridgeScript(docId) {
    const idLiteral = JSON.stringify(docId);
    return `
(function () {
    if (window.__ccExtraImgBridge) return;
    window.__ccExtraImgBridge = true;
    var DOC_ID = ${idLiteral};
    var CARD_ATTR = 'data-ccore-extra-img-card';
    var BLOCK_LEAF = { P:1, BLOCKQUOTE:1, PRE:1, H1:1, H2:1, H3:1, H4:1, H5:1, H6:1, LI:1, FIGURE:1, TABLE:1 };
    var BLOCK_CONT = { DIV:1, SECTION:1, ARTICLE:1, ASIDE:1, MAIN:1, HEADER:1, FOOTER:1, NAV:1, UL:1, OL:1, DETAILS:1 };
    var SKIP_TAGS = { SCRIPT:1, STYLE:1, NOSCRIPT:1, TEMPLATE:1 };
    var lastSlots = [];
    var lastDisplay = null;
    var dataUrlMap = {};
    var requestedDataUrl = {};
    var remountTimer = null;
    var isMounting = false;

    function norm(s) {
        return String(s || '').replace(/\\r\\n?/g, '\\n').replace(/\\s+/g, ' ').trim();
    }
    function fuzzy(s) {
        return norm(s).replace(/\\.{3,}/g, '…').replace(/[“”「」『』]/g, '"').replace(/[‘’]/g, "'");
    }
    function isCard(node) {
        return node && node.nodeType === 1 && node.hasAttribute && node.hasAttribute(CARD_ATTR);
    }
    function hasBlockKids(el) {
        var ch = el && el.childNodes ? el.childNodes : [];
        for (var i = 0; i < ch.length; i++) {
            var c = ch[i];
            if (c.nodeType !== 1 || isCard(c)) continue;
            var tag = String(c.nodeName || '').toUpperCase();
            if (SKIP_TAGS[tag]) continue;
            if (BLOCK_LEAF[tag] || BLOCK_CONT[tag] || hasBlockKids(c)) return true;
        }
        return false;
    }
    function collectText(node) {
        if (!node) return '';
        if (node.nodeType === 3) return node.nodeValue || '';
        if (node.nodeType !== 1 || isCard(node)) return '';
        var tag = String(node.nodeName || '').toUpperCase();
        if (SKIP_TAGS[tag]) return '';
        if (tag === 'BR') return '\\n';
        var out = '';
        var ch = node.childNodes || [];
        for (var i = 0; i < ch.length; i++) out += collectText(ch[i]);
        return out;
    }
    function extractParas(root) {
        var list = [];
        function walk(el) {
            var ch = el && el.childNodes ? el.childNodes : [];
            for (var i = 0; i < ch.length; i++) {
                var c = ch[i];
                if (c.nodeType !== 1 || isCard(c)) continue;
                var tag = String(c.nodeName || '').toUpperCase();
                if (SKIP_TAGS[tag]) continue;
                if (BLOCK_LEAF[tag]) {
                    var t1 = norm(collectText(c));
                    if (t1) list.push({ index: list.length, text: t1, el: c });
                } else if (BLOCK_CONT[tag]) {
                    if (hasBlockKids(c)) {
                        walk(c);
                    } else {
                        var t2 = norm(collectText(c));
                        if (t2) list.push({ index: list.length, text: t2, el: c });
                    }
                }
            }
        }
        walk(root);
        return list;
    }
    function locate(paras, anchor) {
        var a = anchor || {};
        var q = norm(a.quote || '');
        var occ = Number.isInteger(a.occurrence) && a.occurrence >= 0 ? a.occurrence : 0;
        var at = a.at === 'before' ? 'before' : 'after';
        if (q) {
            var hits = [];
            for (var i = 0; i < paras.length; i++) {
                if (paras[i].text.indexOf(q) >= 0) hits.push(paras[i]);
            }
            if (!hits.length) {
                var fq = fuzzy(q);
                for (var j = 0; j < paras.length; j++) {
                    if (fuzzy(paras[j].text).indexOf(fq) >= 0) hits.push(paras[j]);
                }
            }
            if (hits.length) {
                return { para: hits[Math.min(occ, hits.length - 1)], at: at, matched: 'quote' };
            }
        }
        var pIdx = Number.isInteger(a.para) && a.para >= 0 ? a.para : -1;
        if (pIdx >= 0 && pIdx < paras.length) {
            return { para: paras[pIdx], at: at, matched: 'para' };
        }
        return { para: null, at: at, matched: 'end' };
    }
    function ensureStyle() {
        var st = document.getElementById('ccore-extra-bridge-style');
        if (!st) {
            st = document.createElement('style');
            st.id = 'ccore-extra-bridge-style';
            st.textContent =
                '.ccore-xb-pill,.ccore-xb-wrap{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;margin:10px auto;}' +
                '.ccore-xb-pill{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:center;padding:6px 10px;border:1px dashed rgba(128,128,128,.45);border-radius:999px;width:fit-content;max-width:100%;background:rgba(128,128,128,.08);}' +
                '.ccore-xb-btn{display:inline-flex;align-items:center;gap:4px;padding:4px 9px;border:1px solid rgba(128,128,128,.35);border-radius:999px;background:rgba(24,24,28,.72);color:#f3f4f6;font-size:12px;line-height:1.2;cursor:pointer;}' +
                '.ccore-xb-btn:hover{background:rgba(38,38,46,.9);}' +
                '.ccore-xb-btn.danger{color:#fca5a5;border-color:rgba(239,68,68,.45);}' +
                '.ccore-xb-btn.fav-on{color:#fb7185;}' +
                '.ccore-xb-wrap{position:relative;width:fit-content;max-width:100%;border-radius:10px;overflow:hidden;border:1px solid rgba(128,128,128,.28);background:rgba(0,0,0,.06);text-align:center;}' +
                '.ccore-xb-img{display:block;max-width:100%;max-height:var(--ccore-img-max-height,520px);height:auto;cursor:pointer;margin:0 auto;}' +
                '[data-ccore-img-size-mode="percent"] .ccore-xb-wrap{width:var(--ccore-img-width-percent,60%);}' +
                '[data-ccore-img-size-mode="percent"] .ccore-xb-img{width:100%;max-height:none;}' +
                '.ccore-xb-top,.ccore-xb-bottom{position:absolute;left:0;right:0;display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;opacity:0;pointer-events:none;transition:opacity .15s ease;}' +
                '.ccore-xb-top{top:0;justify-content:flex-end;background:linear-gradient(to bottom,rgba(0,0,0,.45),transparent);}' +
                '.ccore-xb-bottom{bottom:0;background:linear-gradient(to top,rgba(0,0,0,.55),transparent);}' +
                '.ccore-xb-wrap:hover .ccore-xb-top,.ccore-xb-wrap:hover .ccore-xb-bottom,.ccore-xb-wrap.open .ccore-xb-top,.ccore-xb-wrap.open .ccore-xb-bottom,.ccore-xb-wrap.gen .ccore-xb-bottom,.ccore-xb-wrap.err .ccore-xb-bottom{opacity:1;pointer-events:auto;}' +
                '.ccore-xb-grp{display:flex;align-items:center;gap:4px;}' +
                '.ccore-xb-cnt{color:#e5e7eb;font-size:12px;padding:0 4px;}';
            (document.head || document.documentElement).appendChild(st);
        }
        if (lastDisplay) {
            var mode = lastDisplay.sizeMode === 'percent' ? 'percent' : 'maxHeight';
            document.documentElement.setAttribute('data-ccore-img-size-mode', mode);
            document.documentElement.style.setProperty('--ccore-img-max-height', (Number(lastDisplay.maxHeight) || 520) + 'px');
            document.documentElement.style.setProperty('--ccore-img-width-percent', (Number(lastDisplay.widthPercent) || 60) + '%');
        }
    }
    function post(msg) {
        try {
            if (window.parent && window.parent.postMessage) {
                msg.__ccore = msg.__ccore || 'ccExtraImgAction';
                msg.id = DOC_ID;
                window.parent.postMessage(msg, '*');
            }
        } catch (e) {}
    }
    function mkBtn(label, title, cls, onClick) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'ccore-xb-btn' + (cls ? ' ' + cls : '');
        b.textContent = label;
        if (title) b.title = title;
        b.addEventListener('click', function (ev) { ev.stopPropagation(); onClick(); });
        return b;
    }
    function renderAll() {
        if (!document.body) return;
        isMounting = true;
        try {
            ensureStyle();
            var old = document.body.querySelectorAll('[' + CARD_ATTR + '="1"]');
            for (var o = 0; o < old.length; o++) old[o].remove();
            if (!lastSlots || !lastSlots.length) return;
            var paras = extractParas(document.body);
            var afterCursors = {};
            for (var i = 0; i < lastSlots.length; i++) {
                var s = lastSlots[i];
                var loc = locate(paras, s.anchor);
                var el;
                if (!s.activeImage) {
                    if (s.readOnly) continue;
                    el = document.createElement('div');
                    el.className = 'ccore-xb-pill';
                    if (s.status === 'generating') {
                        el.appendChild(mkBtn(s.progressText || '生成中…', '点击中止', '', function (slotId) { return function () { post({ action: 'abort', slotId: slotId }); }; }(s.slotId)));
                    } else if (s.status === 'error') {
                        el.appendChild(mkBtn('⚠ 重试', s.error || '生图失败', 'danger', function (slotId) { return function () { post({ action: 'generate', slotId: slotId }); }; }(s.slotId)));
                    } else {
                        el.appendChild(mkBtn('🖼 生成', '生成配图：' + (s.desc || s.slotId), '', function (slotId) { return function () { post({ action: 'generate', slotId: slotId }); }; }(s.slotId)));
                    }
                    el.appendChild(mkBtn('✎ 编辑', '编辑配图槽位', '', function (slotId) { return function () { post({ action: 'edit', slotId: slotId }); }; }(s.slotId)));
                } else {
                    var imgInfo = s.activeImage;
                    el = document.createElement('div');
                    el.className = 'ccore-xb-wrap' + (s.status === 'generating' ? ' gen' : '') + (s.status === 'error' ? ' err' : '');
                    var img = document.createElement('img');
                    img.className = 'ccore-xb-img';
                    img.decoding = 'async';
                    img.alt = s.desc || s.slotId;
                    var imgKey = s.slotId + ':' + imgInfo.imageId;
                    img.src = dataUrlMap[imgKey] || imgInfo.url;
                    img.addEventListener('error', (function (slotId, imageId, key) {
                        return function () {
                            if (requestedDataUrl[key]) return;
                            requestedDataUrl[key] = true;
                            post({ __ccore: 'ccExtraImgNeedDataUrl', slotId: slotId, imageId: imageId });
                        };
                    })(s.slotId, imgInfo.imageId, imgKey));
                    img.addEventListener('click', (function (w) { return function () { w.classList.toggle('open'); }; })(el));
                    el.appendChild(img);

                    var top = document.createElement('div');
                    top.className = 'ccore-xb-top';
                    top.appendChild(mkBtn('⤢', '查看大图', '', (function (slotId, imageId) { return function () { post({ action: 'zoom', slotId: slotId, imageId: imageId }); }; })(s.slotId, imgInfo.imageId)));
                    el.appendChild(top);

                    var bot = document.createElement('div');
                    bot.className = 'ccore-xb-bottom';
                    var gL = document.createElement('div'); gL.className = 'ccore-xb-grp';
                    var favBtn = mkBtn(s.favorited ? '♥' : '♡', s.favorited ? '取消收藏' : '收藏', s.favorited ? 'fav-on' : '', (function (slotId, imageId) { return function () { post({ action: 'fav', slotId: slotId, imageId: imageId }); }; })(s.slotId, imgInfo.imageId));
                    favBtn.setAttribute('data-act', 'fav');
                    gL.appendChild(favBtn);
                    bot.appendChild(gL);

                    var gM = document.createElement('div'); gM.className = 'ccore-xb-grp';
                    if (s.totalImages > 1) {
                        gM.appendChild(mkBtn('‹', '上一张', '', (function (slotId) { return function () { post({ action: 'prev', slotId: slotId }); }; })(s.slotId)));
                        var cnt = document.createElement('span'); cnt.className = 'ccore-xb-cnt';
                        cnt.setAttribute('data-act', 'cnt');
                        cnt.textContent = (s.activeIndex + 1) + '/' + s.totalImages;
                        gM.appendChild(cnt);
                        gM.appendChild(mkBtn('›', '下一张', '', (function (slotId) { return function () { post({ action: 'next', slotId: slotId }); }; })(s.slotId)));
                    }
                    bot.appendChild(gM);

                    var gR = document.createElement('div'); gR.className = 'ccore-xb-grp';
                    if (!s.readOnly) {
                        if (s.status === 'generating') {
                            gR.appendChild(mkBtn('…', '点击中止', '', (function (slotId) { return function () { post({ action: 'abort', slotId: slotId }); }; })(s.slotId)));
                        } else {
                            gR.appendChild(mkBtn(s.status === 'error' ? '⚠' : '▶', s.status === 'error' ? (s.error || '重试') : '再生成1张', s.status === 'error' ? 'danger' : '', (function (slotId) { return function () { post({ action: 'generate', slotId: slotId }); }; })(s.slotId)));
                        }
                        gR.appendChild(mkBtn('✎', '编辑槽位', '', (function (slotId) { return function () { post({ action: 'edit', slotId: slotId }); }; })(s.slotId)));
                        gR.appendChild(mkBtn('🗑', '删除当前图片', 'danger', (function (slotId, imageId) { return function () { post({ action: 'delete', slotId: slotId, imageId: imageId }); }; })(s.slotId, imgInfo.imageId)));
                    }
                    bot.appendChild(gR);
                    el.appendChild(bot);
                }
                el.setAttribute(CARD_ATTR, '1');
                el.setAttribute('data-slot-id', s.slotId);
                if (loc.para && loc.para.el && loc.para.el.parentNode) {
                    if (loc.at === 'before') {
                        loc.para.el.parentNode.insertBefore(el, loc.para.el);
                    } else {
                        var ck = loc.para.index + ':after';
                        var ref = afterCursors[ck] && document.body.contains(afterCursors[ck]) ? afterCursors[ck] : loc.para.el;
                        ref.parentNode.insertBefore(el, ref.nextSibling);
                        afterCursors[ck] = el;
                    }
                } else {
                    document.body.appendChild(el);
                }
            }
            if (typeof window.__ccDocNotifyHeight === 'function') {
                setTimeout(window.__ccDocNotifyHeight, 20);
            }
        } finally {
            isMounting = false;
        }
    }
    // 切图：原地换图（先加载目标图，解码完成后再替换 src），避免整卡重建导致闪动/高度跳动
    var switchToken = 0;
    function switchInPlace(d) {
        var wrap = document.querySelector('[' + CARD_ATTR + '="1"][data-slot-id="' + d.slotId + '"]');
        var img = wrap && wrap.querySelector('img.ccore-xb-img');
        if (!img) { scheduleRender(); return; }
        var key = d.slotId + ':' + d.imageId;
        var url = dataUrlMap[key] || d.url;
        var cnt = wrap.querySelector('[data-act="cnt"]');
        if (cnt && typeof d.activeIndex === 'number' && d.totalImages) {
            cnt.textContent = (d.activeIndex + 1) + '/' + d.totalImages;
        }
        var favBtn = wrap.querySelector('[data-act="fav"]');
        if (favBtn) {
            favBtn.textContent = d.favorited ? '♥' : '♡';
            favBtn.title = d.favorited ? '取消收藏' : '收藏';
            if (d.favorited) favBtn.classList.add('fav-on');
            else favBtn.classList.remove('fav-on');
        }
        var token = ++switchToken;
        var loader = new Image();
        loader.src = url;
        var apply = function () {
            if (token !== switchToken) return;
            img.src = url;
        };
        if (typeof loader.decode === 'function') {
            loader.decode().then(apply).catch(function () {
                if (loader.complete && loader.naturalWidth > 0) apply();
                else { loader.onload = apply; loader.onerror = apply; }
            });
        } else {
            loader.onload = apply;
            loader.onerror = apply;
        }
    }
    function scheduleRender() {
        if (isMounting || !lastSlots || !lastSlots.length) return;
        if (remountTimer) clearTimeout(remountTimer);
        remountTimer = setTimeout(renderAll, 120);
    }
    window.addEventListener('message', function (ev) {
        var d = ev && ev.data;
        if (!d || d.id !== DOC_ID) return;
        if (d.__ccore === 'ccExtraImgRender') {
            lastSlots = Array.isArray(d.slots) ? d.slots : [];
            lastDisplay = d.display || null;
            renderAll();
        } else if (d.__ccore === 'ccExtraImgDataUrl' && d.slotId && d.imageId && d.dataUrl) {
            var k = d.slotId + ':' + d.imageId;
            dataUrlMap[k] = d.dataUrl;
            var imgs = document.querySelectorAll('[' + CARD_ATTR + '="1"][data-slot-id="' + d.slotId + '"] img.ccore-xb-img');
            for (var i = 0; i < imgs.length; i++) imgs[i].src = d.dataUrl;
        } else if (d.__ccore === 'ccExtraImgSwitch' && d.slotId && d.imageId) {
            switchInPlace(d);
        }
    });
    if (window.MutationObserver && document.body) {
        new MutationObserver(function (muts) {
            if (isMounting || !lastSlots || !lastSlots.length) return;
            for (var i = 0; i < muts.length; i++) {
                var t = muts[i].target;
                if (t && t.closest && t.closest('[' + CARD_ATTR + '="1"]')) continue;
                var nodes = [].concat(Array.prototype.slice.call(muts[i].addedNodes || []), Array.prototype.slice.call(muts[i].removedNodes || []));
                var real = false;
                for (var j = 0; j < nodes.length; j++) {
                    if (!isCard(nodes[j])) { real = true; break; }
                }
                if (real) { scheduleRender(); break; }
            }
        }).observe(document.body, { childList: true, subtree: true });
    }
    function ready() { post({ __ccore: 'ccDocReady' }); }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready);
    else ready();
    window.addEventListener('load', ready);
})();
`;
}

/**
 * 整页 HTML → 完整文档串的核心管线（提取样式/脚本、剥壳、消毒、重组）。
 * @param {string} rawHtml 整页 HTML
 * @param {{ viewportFix?: boolean }} [options] viewportFix=false 时不做 vh 页面的滚动条/flex 修正
 *        （消息底部的惰性渲染路径保持原样，不受影响）
 * @returns {{ srcdoc: string, docId: string, usesViewportHeight: boolean }}
 */
function assembleDocument(rawHtml, options = {}) {
    const viewportFix = options.viewportFix !== false;
    let html = String(rawHtml || '').replace(/\r\n?/g, '\n');

    // 1) 把 <style> 全部提出来（可能在 head 里，混在正文里也一并提取）
    const cssList = [];
    html = html.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, css) => {
        if (String(css).trim()) cssList.push(sanitizeCss(css));
        return '';
    });

    // 2) 去掉文档外壳（我们重建 head/body）
    html = html
        .replace(/<!DOCTYPE[^>]*>/gi, '')
        .replace(/<\/?html\b[^>]*>/gi, '')
        .replace(/<head\b[^>]*>/gi, '')
        .replace(/<\/head\s*>/gi, '')
        .replace(/<\/?body\b[^>]*>/gi, '')
        .replace(/<title\b[^>]*>[\s\S]*?<\/title\s*>/gi, '');

    // 3) 先取出内联脚本（消毒后再放回 body 末尾），其余危险标签摘掉
    const extracted = extractInlineScripts(html);
    html = stripDangerousTags(extracted.html);

    // 4) 片段消毒（关闭 class 改名；放行内联 onclick，脚本/事件属性其余规则由 DOMPurify 兜底）
    ensureDocAttrHook();
    let bodyHtml = '';
    try {
        bodyHtml = DOMPurify.sanitize(html, DOC_SANITIZE_CONFIG);
    } catch (e) {
        debugLog(LOG_TAG, '整页正文消毒失败，退回空正文', e);
        bodyHtml = '';
    }

    // 5) 重组文档：head 放样式；正文 = 消毒后的片段 + 页面自带脚本（沙盒内运行）+ 高度脚本
    const styleBlock = cssList.length ? `<style>${cssList.join('\n')}</style>` : '';
    const userScripts = extracted.scripts.length
        ? extracted.scripts.map(s => `<script>${s}</script>`).join('\n')
        : '';
    const docId = nextDocId();

    // 6) 是否依赖视口高度（100vh / 100dvh 等）。
    //    这类页面在"按内容自适应高度"的 iframe 里会形成死循环：vh = iframe 高度，
    //    内容量出来的高度又等于 iframe 高度，于是一直停在被测量时的初始高度（看起来变矮）。
    //    标记出来后由调用方改用固定高度（页面本来就是按视口设计的，固定高度才是它的原意）。
    const usesViewportHeight = viewportFix && /[\d.]+(?:d|s|l)?vh\b/i.test(cssList.join('\n') + '\n' + bodyHtml);

    // 固定高度下这类页面普遍有内部滚动区：部分环境（overlay scrollbar）看不到滚动条，
    // 注入一套细滚动条样式（放在用户样式前，可被覆盖）
    const scrollbarShim = usesViewportHeight
        ? '<style>:root{scrollbar-width:thin;scrollbar-color:rgba(128,128,128,.55) transparent}'
          + '*::-webkit-scrollbar{width:8px;height:8px}'
          + '*::-webkit-scrollbar-thumb{background:rgba(128,128,128,.5);border-radius:4px}'
          + '*::-webkit-scrollbar-track{background:transparent}</style>'
        : '';
    const flexFixScript = usesViewportHeight ? `<script>${makeFlexShrinkScript()}</script>` : '';

    const documentHtml = '<!DOCTYPE html><html><head><meta charset="utf-8">'
        + '<style>html,body{margin:0;padding:0;}</style>'
        + scrollbarShim
        + styleBlock
        + `</head><body>${bodyHtml}${userScripts}${flexFixScript}<script>${makeResizeScript(docId)}</script><script>${makeExtraImageBridgeScript(docId)}</script></body></html>`;

    // 7) srcdoc 属性转义（& 先转，再转引号；属性用双引号包裹）
    const srcdoc = documentHtml.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    return { srcdoc, docId, usesViewportHeight };
}

/** 沙盒令牌：脚本/交互能跑，但无 same-origin、不能导航顶层 */
const DOC_SANDBOX_TOKEN = 'allow-scripts allow-popups allow-forms';

/**
 * 整页 HTML → 惰性占位（消息底部用）：折叠时零解析、可见才由 iframeRenderer 挂载、不可见即销毁。
 * @param {string} rawHtml 整页 HTML（splitHtmlDocument 返回的 doc）
 * @returns {string} `<div class="ccore-gen-lazy" data-doc-id="..." data-ccore-doc="..."></div>`
 */
export function buildDocumentFrame(rawHtml) {
    // 消息底部固定高度由 iframeRenderer 惰性挂载 + postMessage 回传，保持原有行为（不做 vh 修正）
    const { srcdoc, docId } = assembleDocument(rawHtml, { viewportFix: false });
    // 文档串先存在属性里，是纯字符串、不触发解析，展开那一刻才会建文档。
    return `<div class="ccore-gen-lazy" data-doc-id="${docId}" data-ccore-doc="${srcdoc}"></div>`;
}

/**
 * 整页 HTML → 直接产出带沙盒的子 iframe（总览面板用：不需要惰性，随分页一次性渲染）。
 * @param {string} rawHtml 整页 HTML（splitHtmlDocument 返回的 doc）
 * @returns {string} `<iframe class="ccore-gen-doc" sandbox="..." data-doc-id="..." srcdoc="...">`
 */
export function buildDocumentIframe(rawHtml) {
    const { srcdoc, docId, usesViewportHeight } = assembleDocument(rawHtml);
    // vh 页面：高度交给宿主容器（阅读区/面板内容区都撑满），页面内 100vh 即等于 iframe 高度，
    // 固定成某个 vh 值反而会多出一点外层滚动条
    const vhAttr = usesViewportHeight ? ' data-doc-vh="1"' : '';
    const vhStyle = usesViewportHeight ? ' style="height:100%"' : '';
    return `<iframe class="ccore-gen-doc" sandbox="${DOC_SANDBOX_TOKEN}" frameborder="0" data-doc-id="${docId}"${vhAttr}${vhStyle} srcdoc="${srcdoc}"></iframe>`;
}
