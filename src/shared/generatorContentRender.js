// src/shared/generatorContentRender.js
// 生成内容正文渲染的共享管线（「生成内容总览」面板 + 图文阅读器「番外」视图共用）。
//
// 两边必须走同一套规则，否则同一份历史内容在两个入口会显示不一致：
//   - 过滤正则解析（兼容 /pattern/flags）
//   - HTML 感知顺序：先识别整页文档，命中则 doc 段不过滤，只过滤前后文字
//   - 整页文档 → 沙盒子 iframe（高度靠 postMessage 回传）
// 过滤只影响展示，不改落库原文。

import { splitHtmlDocuments, buildDocumentIframe } from './htmlDocument.js';
import { protectSvgBlocks, restoreSvgBlocks } from './htmlDocumentCore.js';
import { renderMarkdownToSafeHtml } from './messageRenderer.js';
import configManager from '../singleton/configManager.js';
import { debugLog, errorLog } from '../utils/logger.js';

const LOG_TAG = '[GenContentRender]';

/**
 * 构造正则，兼容酒馆写法：
 * - `/pattern/flags`（自带斜杠和 flags，如 ST 正则脚本）→ 按字面量解析，自带的 flags 优先；
 * - 纯 pattern → 使用配置里的 flags，缺省 g。
 * @param {string} pattern
 * @param {string} [flags]
 * @returns {RegExp|null}
 */
export function toRegExp(pattern, flags) {
    const raw = String(pattern ?? '').trim();
    if (!raw) return null;

    if (/^\/[\s\S]*\/[a-z]*$/i.test(raw)) {
        const m = raw.match(/(\/?)(.+)\1([a-z]*)/i);
        if (m) {
            try {
                return new RegExp(m[2], m[3]);
            } catch (e) {
                // 字面量解析失败，退回按纯 pattern 处理
                debugLog(LOG_TAG, '字面量正则解析失败，按纯 pattern 处理', raw, e);
            }
        }
    }

    // flags 去重并过滤非法字符（重复 flag 会让 RegExp 抛错）
    const merged = [...new Set(String(flags || 'g').replace(/[^dgimsuvy]/g, '').split(''))].join('') || 'g';
    return new RegExp(raw, merged);
}

/**
 * 顺序应用过滤正则（只影响展示，不改动落库原文）
 * @param {string} text
 * @param {Array} filters
 * @param {'filter'|'style'|null} [mode] 只应用指定用途的正则：filter=过滤（会用于宏取值）；style=样式美化；null=全部
 */
export function applyFilters(text, filters, mode = null) {
    let out = String(text ?? '');
    for (const f of filters || []) {
        if (!f || !f.pattern) continue;
        if (mode && (f?.mode === 'style' ? 'style' : 'filter') !== mode) continue;
        try {
            const re = toRegExp(f.pattern, f.flags);
            if (!re) continue;
            const before = out;
            out = out.replace(re, f.replacement ?? '');
            if (out !== before) debugLog(LOG_TAG, '过滤命中', f.pattern);
        } catch (e) {
            debugLog(LOG_TAG, '过滤正则无效，跳过', f.pattern, e);
        }
    }
    return out;
}

/**
 * 按存储里的 generator key 找当前配置（实时读，避免快照过期）。
 * 先精确匹配 name，再忽略大小写/首尾空格兜底。
 * @param {string} genName
 * @returns {Object|null}
 */
export function resolveGeneratorConfig(genName) {
    const name = String(genName ?? '');
    if (!name) return null;
    const all = configManager.getGenerators(true);
    return all.find(g => g.name === name)
        || all.find(g => String(g.name || '').trim().toLowerCase() === name.trim().toLowerCase())
        || null;
}

/**
 * 某条生成内容应使用的过滤列表（优先实时配置，兼容已删除的 generator）。
 * @param {string} genName
 * @param {Array} [fallback] 配置里没有同名项时使用的兜底（目录里缓存的 filters）
 * @returns {Array}
 */
export function getFiltersFor(genName, fallback = []) {
    // 单条正则可单独停用（enabled=false）：这里只返回生效的规则
    return (resolveGeneratorConfig(genName)?.filters || fallback || []).filter(f => f?.enabled !== false);
}

/**
 * 与 ST messageFormatting 一致：把引号包裹的对话包成 `<q>`。
 * ST 在渲染消息时会做这一步，所以 `.mes_text q` 的引用色样式才有效；
 * 生成内容走自己的管线，必须显式补上，否则只有普通文本。
 * 保留原引号在标签内（ST 同样如此，CSS 只清浏览器额外加的 ::before/::after）。
 */
const QUOTE_WRAP_RE = /<svg\b[\s\S]*?<\/svg>|<style\b[^>]*>[\s\S]*?<\/style>|```[\s\S]*?```|~~~[\s\S]*?~~~|``[\s\S]*?``|`[\s\S]*?`|(".*?")|(\u201C.*?\u201D)|(\u00AB.*?\u00BB)|(\u300C.*?\u300D)|(\u300E.*?\u300F)|(\uFF02.*?\uFF02)/gim;

export function wrapQuotesInQ(text) {
    const raw = String(text ?? '');
    if (!raw) return raw;
    // 先把 <svg>...</svg> 整块摘出占位，彻底杜绝属性/注释（如 `<!-- a -> b -->`）和 <text> 内日文引号被误改
    const { text: protectedText, blocks: svgBlocks } = protectSvgBlocks(raw);
    let src = protectedText;
    // 与 ST 相同：先把标签属性里的引号换成占位符，避免把 class="x" 当成对话
    src = src.replace(/<([^>]+)>/g, (_, contents) => '<' + contents.replace(/"/g, '\uFFFE') + '>');
    src = src.replace(QUOTE_WRAP_RE, (match, p1, p2, p3, p4, p5, p6) => {
        if (p1) return `<q>"${p1.slice(1, -1)}"</q>`;
        if (p2) return `<q>“${p2.slice(1, -1)}”</q>`;
        if (p3) return `<q>«${p3.slice(1, -1)}»</q>`;
        if (p4) return `<q>「${p4.slice(1, -1)}」</q>`;
        if (p5) return `<q>『${p5.slice(1, -1)}』</q>`;
        if (p6) return `<q>＂${p6.slice(1, -1)}＂</q>`;
        return match;
    });
    src = src.replace(/\uFFFE/g, '"');
    return svgBlocks.length > 0 ? restoreSvgBlocks(src, svgBlocks) : src;
}

/**
 * 正文渲染：先识别整页 HTML，再决定过滤范围。
 * - 命中整页：doc 段原文不动（避免正则改坏标签/样式/脚本），只对前后文字跑 filters；
 * - 未命中：整段跑 filters 后走 markdown。
 * @param {string} text 落库原文
 * @param {Array} filters generator 的过滤正则
 * @returns {string} HTML
 */
export function renderContent(text, filters) {
    const segments = splitHtmlDocuments(text);
    if (segments) {
        try {
            const parts = [];
            for (const seg of segments) {
                if (seg.type === 'doc') {
                    parts.push(buildDocumentIframe(seg.content));
                } else if (seg.content) {
                    parts.push(renderMarkdownToSafeHtml(wrapQuotesInQ(applyFilters(seg.content, filters)), { stylePrefix: '.ccore-article ' }));
                }
            }
            return parts.join('');
        } catch (e) {
            errorLog(LOG_TAG, '整页渲染失败，回退 markdown', e);
        }
    }
    const filtered = applyFilters(text, filters);
    try {
        return renderMarkdownToSafeHtml(wrapQuotesInQ(filtered), { stylePrefix: '.ccore-article ' });
    } catch (e) {
        errorLog(LOG_TAG, 'markdown 渲染失败，回退纯文本', e);
        return String(filtered ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }
}

/**
 * 整页生成内容子 iframe（沙盒，无 same-origin）的高度回传桥：
 * 文档内拿不到 frameElement，用 postMessage 回传高度，这里按 data-doc-id 匹配并设高。
 * 幂等：同一 window 只注册一次。
 * @param {Window} win 承载 iframe 的窗口（面板 / 阅读器 iframe 的 contentWindow）
 */
export function installDocHeightBridge(win) {
    const w = win || (typeof window !== 'undefined' ? window : null);
    if (!w || w.__ccoreDocHeightBridge) return;
    w.__ccoreDocHeightBridge = true;
    w.addEventListener('message', (e) => {
        const d = e.data;
        if (!d || d.__ccore !== 'ccDocHeight' || !d.id) return;
        const id = String(d.id || '');
        const h = Number(d.h);
        if (!/^[A-Za-z0-9_-]+$/.test(id) || !isFinite(h) || h <= 0) return;
        const f = w.document.querySelector(`.ccore-gen-doc[data-doc-id="${id}"]`);
        // 依赖 vh 的页面高度由 CSS 固定：它量出来的高度恒等于自身高度，回填没有意义
        if (f && !f.hasAttribute('data-doc-vh') && Math.abs(parseFloat(f.style.height || '0') - h) > 1) {
            f.style.minHeight = '0px';
            f.style.height = `${h}px`;
        }
    });
}
