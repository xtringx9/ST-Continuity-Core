// nestedModuleAnchors.js
// 内容锚点匹配：解决「嵌套子模块」的增量/变化匹配难点。
//
// 背景：正文内/正文后/汇总三处嵌套注入，旧实现都是「内嵌原文全文精确匹配某个条目的 raw」。
// 增量模块（incremental）按主键合并、timeline 有多版本，父样式内嵌的 `[file|键:值|...]`
// 可能是 AI 写作时刻的任意形态（字段子集/顺序/中间态），与任何一个「版本完整 raw」都不相等 →
// 全文匹配失败 → 显示原文不发样式。
//
// 本模块改为「内容锚点」：不要求全文相等，而是解析内嵌 `[模块名|...]` 的【模块名 + 各键值段】，
// 在该模块的所有条目/版本（含增量 timeline 版本）里找「共享键且值相同的段数最多」的版本，
// 用【内嵌片段原文】替换成该版本的 customStyles。只要片段里至少一个字段与该模块某个版本一致即可命中。
// （兼容：不强制要求片段含「配置主键名」——AI 内嵌用的是该模块 schema 里的变量字段即可。）
//
// 能力：
//   buildNestedAnchorIndex(processResult)  → Map<moduleName, Array<{raw, variables, customStyles}>>
//   replaceNestedByAnchors(html, index)    → 字符串版（正文后/上下文底部/汇总弹窗）
//   replaceNestedAnchorInDom(loc, index)   → DOM 版（正文内，配合文本节点替换）
//
// 无 ST DOM 依赖，可被 iframe/父窗口复用。

import { debugLog } from '../../utils/logger.js';
import { getCombinedCustomStyles } from '../../modules/styleCombiner.js';
import { markFoldableDetails } from './smartFold.js';

/** 内嵌模块片段正则：`[模块名|...]`（含 |，不含嵌套 [ ]） */
const FRAG_RE = /\[([^\[\]]*\|[^\[\]]*)\]/g;

/**
 * 从 processResult 构建锚点索引：Map<moduleName, Array<{raw, variables, customStyles}>>
 * 覆盖每条目的 timeline 历史版本。
 * @param {Object} processResult buildStyledProcessResult 的返回（content 各模块有 data）
 * @returns {Map<string, Array<{raw:string, variables:Object, customStyles:string}>>}
 */
export function buildNestedAnchorIndex(processResult) {
    const index = new Map();
    Object.keys(processResult?.content || {}).forEach(moduleName => {
        const md = processResult.content[moduleName];
        const versions = [];
        (md?.data || []).forEach(entry => {
            if (!entry) return;
            const evs = (entry.moduleData?.timeline && entry.moduleData.timeline.length)
                ? entry.moduleData.timeline
                : [entry.moduleData || entry];
            evs.forEach(ver => {
                if (!ver) return;
                const cs = ver.customStyles || entry.customStyles;
                if (!cs) return;
                versions.push({ raw: ver.raw, variables: ver.variables || {}, customStyles: cs });
            });
        });
        if (versions.length) index.set(moduleName, versions);
    });
    return index;
}

/** 解析片段 body（不含模块名）的全部键值段：`[k, v]` 列表，值取该段首个冒号后全部。 */
function parseKvSegments(body) {
    const kv = [];
    const parts = body.split('|').slice(1); // 去掉模块名
    for (const p of parts) {
        const i = p.indexOf(':');
        if (i <= 0) continue;
        const k = p.slice(0, i).trim();
        const v = p.slice(i + 1).trim();
        if (k && v) kv.push([k, v]);
    }
    return kv;
}

/** 在该模块版本里挑「共享键且值相同的段数最多」的版本；同分取后者（最新）。无 → null。 */
function pickVersion(versions, kvSegments) {
    if (!versions || versions.length === 0 || !kvSegments || kvSegments.length === 0) return null;
    let best = null;
    let bestScore = 0;
    for (const ver of versions) {
        let score = 0;
        for (const [k, v] of kvSegments) {
            const varVal = ver.variables[k];
            if (varVal != null && String(varVal) === v) score++;
        }
        if (score > 0 && score >= bestScore) {
            bestScore = score;
            best = ver;
        }
    }
    return best;
}

/** 在该模块版本里挑「共享键且值相同的段数最多」的版本样式；同分取后者（最新）。无 → null。 */
function pickStyle(versions, kvSegments) {
    const ver = pickVersion(versions, kvSegments);
    return ver ? ver.customStyles : null;
}

/** 保护 HTML 属性值（防止把 data-raw 等属性里的 [..] 当作内嵌片段替换破坏结构） */
function protectAttrs(html) {
    const placeholders = [];
    const PROTECT_RE = /([\w-]+=")([^"]*)(")/g;
    const protected_ = html.replace(PROTECT_RE, (m, pre, val, post) => {
        const token = `\u0000CCATTR${placeholders.length}\u0000`;
        placeholders.push(val);
        return pre + token + post;
    });
    return { protected_, restore: (s) => s.replace(/\u0000CCATTR(\d+)\u0000/g, (m, i) => placeholders[Number(i)] ?? '') };
}

/**
 * 字符串版锚点替换（正文后 / 上下文底部 / 汇总弹窗）：
 * 扫描 HTML 文本里所有 `[模块名|...]` 片段，按「共享键值段」匹配该模块最合适的版本样式，
 * 用【片段原文】替换成该版本 customStyles。
 * @param {string} html 注入前 HTML
 * @param {Map} index buildNestedAnchorIndex 的返回
 * @returns {string}
 */
export function replaceNestedByAnchors(html, index) {
    if (!html || !(index instanceof Map) || index.size === 0) return html;

    const { protected_, restore } = protectAttrs(html);
    let result = protected_;

    const replacements = [];
    FRAG_RE.lastIndex = 0;
    let m;
    while ((m = FRAG_RE.exec(result)) !== null) {
        const frag = m[0];
        const body = m[1];
        const sep = body.indexOf('|');
        const moduleName = body.slice(0, sep).trim();
        const versions = index.get(moduleName);
        if (!versions || versions.length === 0) continue;

        const kvSegments = parseKvSegments(body);
        const cs = pickStyle(versions, kvSegments);
        if (!cs) continue;

        replacements.push({ start: m.index, end: m.index + frag.length, frag, cs });
    }

    for (let i = replacements.length - 1; i >= 0; i--) {
        const r = replacements[i];
        result = result.slice(0, r.start) + r.cs + result.slice(r.end);
    }
    return restore(result);
}

/**
 * DOM 版锚点替换（正文内）：在根节点的文本内容里扫描 `[模块名|...]` 片段，
 * 按「共享键值段」匹配该模块最合适的版本样式，把整个片段替换成 customStyles。
 * ⚠️ 依赖调用方提供的文本收集/偏移构建能力（inlineMessageRenderer 的 collectTextSegments/
 * buildRangeForOffset），故这里通过参数注入。
 * @param {Object} loc { segments, fullText, buildRangeForOffset }
 * @param {Map} index buildNestedAnchorIndex 的返回
 * @returns {number} 替换次数
 */
export function replaceNestedAnchorInDom(loc, index) {
    if (!loc || !loc.fullText || !(index instanceof Map) || index.size === 0) return 0;
    const { segments, fullText, buildRangeForOffset } = loc;

    const matches = [];
    FRAG_RE.lastIndex = 0;
    let m;
    while ((m = FRAG_RE.exec(fullText)) !== null) {
        const frag = m[0];
        const body = m[1];
        const sep = body.indexOf('|');
        const moduleName = body.slice(0, sep).trim();
        const versions = index.get(moduleName);
        if (!versions || versions.length === 0) continue;

        const kvSegments = parseKvSegments(body);
        const cs = pickStyle(versions, kvSegments);
        if (!cs) continue;

        // 防重：同一偏移不重复入
        if (matches.some(x => x.start === m.index)) continue;
        matches.push({ start: m.index, end: m.index + frag.length, frag, cs });
    }
    if (matches.length === 0) return 0;

    // 从后往前：后部替换不改变前部偏移
    let count = 0;
    for (let i = matches.length - 1; i >= 0; i--) {
        const r = matches[i];
        const range = buildRangeForOffset(segments, r.start, r.end);
        if (!range) continue;
        try {
            const fragment = range.createContextualFragment(markFoldableDetails(r.cs));
            range.deleteContents();
            range.insertNode(fragment);
            count++;
        } catch (e) {
            debugLog('[anchor-dom] 片段替换失败:', r.frag, e);
        }
    }
    return count;
}

/* ================= 惰性嵌套替换（汇总路径） =================
 * 旧实现先给所有条目算样式、再拿全文逐个匹配；汇总必须显示全部历史状态，
 * 条目多时这一步是主要开销。惰性版只收原料（raw / variables / 条目引用），
 * 扫描到 `[..]` 片段时才为目标条目现算样式，并复用同一份结果。
 * 无嵌套数据的聊天：只有若干次正则扫描，零样式计算。
 */

/**
 * 构建惰性索引：不做任何样式计算。
 * @param {Object} processResult buildStyledProcessResultAsync 的返回（条目为渲染副本）
 * @returns {{versionsByModule: Map<string, Array<Object>>, exact: Map<string, Object>, hasNested: boolean}}
 */
export function buildLazyNestedIndex(processResult, { withChangeHighlight = false } = {}) {
    const versionsByModule = new Map();
    const exact = new Map();
    let hasNested = false;

    Object.keys(processResult?.content || {}).forEach(moduleName => {
        const md = processResult.content[moduleName];
        const moduleConfig = md?.moduleConfig;
        const data = md?.data;
        if (!moduleConfig || !Array.isArray(data)) return;

        const versions = [];
        data.forEach(entry => {
            if (!entry) return;
            const nestedInfo = entry.moduleData?.nestedInfo;
            if (nestedInfo && (nestedInfo.isNested || (Array.isArray(nestedInfo.nestedVariables) && nestedInfo.nestedVariables.length > 0))) {
                hasNested = true;
            }
            const evs = (entry.moduleData?.timeline && entry.moduleData.timeline.length)
                ? entry.moduleData.timeline
                : [entry.moduleData || entry];
            evs.forEach(ver => {
                if (!ver) return;
                const raw = ver.raw;
                if (typeof raw !== 'string' || !raw) return;
                // 兜底判定：raw 自身在首字符之后还出现 `[`，说明值里内嵌了别的模块。
                // 不依赖 nestedInfo（历史缓存/新数据源可能没有该字段），成本仅一次 indexOf。
                if (!hasNested && raw.indexOf('[', 1) !== -1) hasNested = true;
                const ref = { entry, ver, moduleConfig, variables: ver.variables || {} };
                versions.push(ref);
                // 精确匹配：同一 raw 后出现的覆盖先出现的（与旧的顺序替换一致）
                exact.set(raw, ref);
            });
        });
        if (versions.length) versionsByModule.set(moduleName, versions);
    });

    return { versionsByModule, exact, hasNested, withChangeHighlight };
}

/**
 * 按需为一条/一个版本算样式；已算过直接返回。
 * ⚠️ 未算过的条目可能是 B 层缓存对象（消息底部按楼层渲染时，范围外条目是原引用），
 *    因此这里在浅拷贝上计算，绝不把 customStyles 写回缓存。
 */
function ensureRefStyle(ref, index) {
    if (ref._style !== undefined) return ref._style;
    const { entry, ver, moduleConfig } = ref;
    if (!moduleConfig) {
        ref._style = '';
        return '';
    }

    // 是否带增量高亮由索引决定：
    // - 消息底部：withChangeHighlight=true，与按楼层渲染的独立卡一致（新旧值 + 点击切换）
    // - 汇总：false，汇总展示的是合并后的当前状态，独立卡本身也没有 changedKeys 高亮
    // 只在浅拷贝上计算，绝不把 customStyles 写回缓存对象。
    const keepIncremental = index?.withChangeHighlight === true;
    const tempEntry = { ...entry };
    const srcData = entry.moduleData;
    if (srcData) {
        tempEntry.moduleData = keepIncremental
            ? { ...srcData }
            : { ...srcData, isIncremental: false };
        if (Array.isArray(srcData.timeline)) {
            tempEntry.moduleData.timeline = srcData.timeline.map(v => ({ ...v }));
        }
    }
    // 该函数会为条目及其 timeline 版本写 customStyles（只写在临时副本上）
    getCombinedCustomStyles(moduleConfig, tempEntry, null, null);

    const timeline = srcData?.timeline;
    if (Array.isArray(timeline)) {
        const idx = timeline.indexOf(ver);
        if (idx >= 0) {
            const styledVer = tempEntry.moduleData.timeline[idx];
            if (styledVer?.customStyles) {
                ref._style = styledVer.customStyles;
                return ref._style;
            }
        }
    }
    ref._style = tempEntry.customStyles || '';
    return ref._style;
}

/** 扫描任意 `[..]` 片段（精确匹配含无竖线形态；锚点匹配仍要求有竖线）。 */
const FRAG_ALL_RE = /\[[^\[\]]*\]/g;

/** 解析单个片段对应的样式（精确优先，锚点兜底）；无匹配返回 null。 */
function resolveFragmentStyle(frag, index) {
    // ① 精确匹配（含 ST 把 ... 渲染为 … 的兜底）
    let ref = index.exact.get(frag);
    if (!ref && frag.includes('…')) {
        ref = index.exact.get(frag.replace(/…/g, '...'));
    }
    if (ref) return ensureRefStyle(ref, index) || null;

    // ② 内容锚点：按「模块名 + 键值段重合度」找最像的版本
    const body = frag.slice(1, -1);
    const sep = body.indexOf('|');
    if (sep <= 0) return null;
    const moduleName = body.slice(0, sep).trim();
    const versions = index.versionsByModule.get(moduleName);
    if (!versions || versions.length === 0) return null;
    const picked = pickVersion(versions, parseKvSegments(body));
    return picked ? (ensureRefStyle(picked, index) || null) : null;
}

/**
 * 惰性嵌套替换（字符串版）：精确匹配优先，未命中再走内容锚点；命中后才算样式。
 * @param {string} html 单个模块块的 HTML
 * @param {{versionsByModule: Map, exact: Map}} index buildLazyNestedIndex 的返回
 * @returns {string}
 */
export function replaceNestedLazy(html, index) {
    if (!html || !index) return html;
    if (index.exact.size === 0 && index.versionsByModule.size === 0) return html;
    // 索引判定没有任何嵌套数据时直接跳过：属性保护正则会扫描整段 HTML，超大汇总块下开销很高
    if (index.hasNested === false) return html;

    const { protected_, restore } = protectAttrs(html);
    let result = protected_;
    const replacements = [];

    FRAG_ALL_RE.lastIndex = 0;
    let m;
    while ((m = FRAG_ALL_RE.exec(result)) !== null) {
        const style = resolveFragmentStyle(m[0], index);
        if (!style) continue;
        replacements.push({ start: m.index, end: m.index + m[0].length, style });
    }

    if (replacements.length === 0) return restore(result);
    for (let i = replacements.length - 1; i >= 0; i--) {
        const r = replacements[i];
        result = result.slice(0, r.start) + r.style + result.slice(r.end);
    }
    return restore(result);
}

const DOM_SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'NOSCRIPT']);

/**
 * DOM 版惰性替换：脚本驱动的模块（file/msg 等）把 data-raw 写成文本节点，
 * 字符串阶段看不到，只能在脚本执行后按文本节点兜底。
 * 仅当索引判定确有嵌套（hasNested：nestedInfo 或 raw 内嵌标记）时遍历，避免普通聊天做全树扫描。
 * @param {Node} root iframe 的内容根（body）
 * @param {{versionsByModule: Map, exact: Map, hasNested: boolean}} index
 * @returns {number} 替换的文本节点数
 */
export function replaceNestedInDomLazy(root, index) {
    if (!root || !index || !index.hasNested) return 0;
    const doc = root.ownerDocument;
    if (!doc) return 0;

    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            if (!node.nodeValue || node.nodeValue.indexOf('[') === -1) return NodeFilter.FILTER_REJECT;
            const parent = node.parentElement;
            if (parent && DOM_SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
            return NodeFilter.FILTER_ACCEPT;
        },
    });

    const targets = [];
    let node;
    while ((node = walker.nextNode())) targets.push(node);

    let count = 0;
    for (const textNode of targets) {
        if (!textNode.isConnected) continue;
        const text = textNode.nodeValue;
        const matches = [];
        FRAG_ALL_RE.lastIndex = 0;
        let m;
        while ((m = FRAG_ALL_RE.exec(text)) !== null) {
            const style = resolveFragmentStyle(m[0], index);
            if (style) matches.push({ start: m.index, end: m.index + m[0].length, style });
        }
        if (matches.length === 0) continue;

        // 逐段构建：普通文本保持文本节点，命中片段插入解析后的 DOM（不改写周围文本）
        const frag = doc.createDocumentFragment();
        let cursor = 0;
        const insertedScripts = [];
        for (const r of matches) {
            if (r.start > cursor) frag.appendChild(doc.createTextNode(text.slice(cursor, r.start)));
            const holder = doc.createElement('div');
            holder.innerHTML = markFoldableDetails(r.style);
            insertedScripts.push(...Array.from(holder.querySelectorAll('script')));
            while (holder.firstChild) frag.appendChild(holder.firstChild);
            cursor = r.end;
        }
        if (cursor < text.length) frag.appendChild(doc.createTextNode(text.slice(cursor)));

        textNode.replaceWith(frag);
        // 片段里若自带脚本（如 file/msg），重建以触发执行
        for (const oldScript of insertedScripts) {
            if (!oldScript.isConnected) continue;
            const script = doc.createElement('script');
            for (const attr of Array.from(oldScript.attributes)) {
                script.setAttribute(attr.name, attr.value);
            }
            script.textContent = oldScript.textContent;
            oldScript.replaceWith(script);
        }
        count++;
    }
    return count;
}