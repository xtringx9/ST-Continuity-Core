/**
 * Continuity chat context UI coordinator.
 *
 * This module currently coordinates three display targets:
 * 1. context-bottom: a summary block after the latest suitable message.
 * 2. message-bottom: per-message blocks inserted after each .mes_text.
 * 3. message-inline: direct replacements inside .mes_text.
 *
 * Keep rendering infrastructure, module filtering, and inline replacement as
 * separate responsibilities when refactoring this file.
 */

import { debugLog, errorLog } from '../utils/logger.js';
import { translate } from '../../../../../i18n.js';
import { getContext } from '../../../../../extensions.js';
import { groupProcessResultByMessageIndex } from './moduleProcessor.js';
import configManager from '../singleton/configManager.js';
import { getModuleDisplayOrder, findModuleConfigForName } from '../config/moduleIdentityCore.js';
import moduleCacheManager from '../singleton/moduleCacheManager.js';
import { clearOccurrenceCache } from './occurrenceCache.js';
import { clearSnapshots, resetSnapshotDirty } from './snapshotStore.js';
import { clearBuildCache } from './rebuildProcessor.js';
import { resetModuleStylePool } from './context-ui/stylePool.js';
import { readAllGeneratorContents } from './floorModuleStore.js';
import {
    CONTEXT_BOTTOM_CONTAINER_ID,
    CONTEXT_MSG_CONTAINER_ID,
    createContextContainer,
    findSuitableMessageContainer,
    getCurrentMessageContainer,
    removeContextUIContainers,
} from './context-ui/containerManager.js';
import { injectHtmlToIframe } from './context-ui/iframeRenderer.js';
import { SMART_FOLD_SCRIPT, markFoldableDetails } from './context-ui/smartFold.js';
import { TAB_GROUP_SCRIPT } from './context-ui/tabGroup.js';
import { buildModuleExternalStyles } from '../modules/styleCombiner.js';
import {
    getContextBottomUIFilteredModuleConfigs,
    getMsgUIFilteredModuleConfigs,
} from './context-ui/moduleFilters.js';
import { buildStyledProcessResult, buildStyledProcessResultAsync } from './context-ui/processResultBuilder.js';
import { buildNestedAnchorIndex, replaceNestedByAnchors, buildLazyNestedIndex, replaceNestedLazy, replaceNestedInDomLazy } from './context-ui/nestedModuleAnchors.js';
import { renderCurrentMessageContext } from './context-ui/inlineMessageRenderer.js';
import { IframeModal } from '../shared/IframeModal.js';
import { withProgress, setProgressLabel } from '../shared/progressOverlay.js';
import { yieldToMain } from './heavyTaskQueue.js';
import { renderMarkdownToSafeHtml } from '../shared/messageRenderer.js';
import { splitHtmlDocuments, buildDocumentFrame } from '../shared/htmlDocument.js';
import { initModuleSummary, refreshModuleSummary, syncModuleSummaryTheme, cancelModuleSummary } from '../features/module-summary/ModuleSummary.js';
// context-bottom-ui.css 路径（与原底部汇总一致，复用同一套样式）
const contextBottomCssUrl = new URL('../../assets/css/context-bottom-ui.css', import.meta.url).href;

// 汇总弹窗单例
let summaryModal = null;
let summaryIframe = null;

// ---- Q1+Q2 调度器：合并 burst 事件 + 精准/后缀刷新 ----
// 数据层（moduleProcessor）始终全量提取，优化只发生在样式注入：只把 iframe 重注入脏消息集合。
const REFRESH_DEBOUNCE_MS = 80;
let scheduled = false;            // 单飞 + 防抖标记
let fullRefreshRequested = false;
let refreshFromIndex = null;      // number | null：suffix 起点（含）
const dirtyMesIds = new Set();    // 单条精准刷新集合

function recordRefreshRequest(kind, mesid) {
    if (kind === 'full') {
        fullRefreshRequested = true;
    } else if (kind === 'suffix') {
        const x = Number(mesid);
        if (!Number.isNaN(x)) {
            refreshFromIndex = (refreshFromIndex === null) ? x : Math.min(refreshFromIndex, x);
        } else {
            fullRefreshRequested = true; // 无 mesid 兜底全量
        }
    } else { // single
        if (mesid != null && mesid !== 'undefined') {
            dirtyMesIds.add(String(mesid));
        } else {
            fullRefreshRequested = true;
        }
    }
}

function collectTargetMesIds() {
    const wantFull = fullRefreshRequested;
    const fromIdx = refreshFromIndex;
    const singles = [...dirtyMesIds];
    // 取出即清空，使 flush 期间的迟达事件能累计进下一轮
    fullRefreshRequested = false;
    refreshFromIndex = null;
    dirtyMesIds.clear();

    if (wantFull) return null; // null = 全量

    const ids = new Set(singles);
    if (fromIdx !== null) {
        document.querySelectorAll('#chat .mes').forEach(el => {
            const id = Number(el.getAttribute('mesid'));
            if (!Number.isNaN(id) && id >= fromIdx) ids.add(String(id));
        });
    }
    return ids.size > 0 ? [...ids] : null; // 空集合兜底全量
}

async function flushMsgBottom() {
    const targetMesIds = collectTargetMesIds();
    await withProgress(() => updateUItoMsgBottom(targetMesIds), translate('ccore_progress_step_msg_bottom'));
    // trailing：flush 期间又有事件累计则再排一轮，否则释放单飞标记
    if (fullRefreshRequested || refreshFromIndex !== null || dirtyMesIds.size > 0) {
        setTimeout(flushMsgBottom, REFRESH_DEBOUNCE_MS);
    } else {
        scheduled = false;
    }
}

/**
 * 事件入口：合并 burst 事件，并按事件类型决定刷新范围。
 * @param {'full'|'suffix'|'single'} kind
 * @param {string|number} [mesid] 带 mesid 的事件（RENDERED/SWIPED/EDITED）传入
 */
export function scheduleMsgBottom(kind, mesid) {
    if (!configManager.isLoaded) return;
    if (!configManager.isModulesEnabled()) {
        removeUIfromContextBottom();
        return;
    }
    if (!isInChatPage()) {
        debugLog('[PAGE_CHECK] 当前不在聊天页面，不插入UI');
        return;
    }
    recordRefreshRequest(kind, mesid);
    if (scheduled) return;
    scheduled = true;
    setTimeout(flushMsgBottom, REFRESH_DEBOUNCE_MS);
}

/* ================= 普通 generator 内容的消息底部展示 ================= */
// 与模块共用 iframe 注入基建；generator 存储纯文本在 floor（readAllGeneratorContents），
// 渲染时按 generate 配置：单版本套 customStyles、多版本装进 multiContainerStyles、filters 组合时清洗（不改原文）。

function genEscapeHtml(text) {
    if (text == null) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

/** markdown 片段渲染（整页模式的前后文字也走这里）；失败回退为转义纯文本 */
function renderMarkdownFragment(text) {
    try {
        return renderMarkdownToSafeHtml(text, { stylePrefix: '.ccore-generator-block ' });
    } catch (e) {
        errorLog('[GeneratorRender] markdown 渲染失败，回退纯文本', e);
        return genEscapeHtml(text);
    }
}

/**
 * 生成内容正文渲染。
 * 两条路径：
 *   ① 含整页 HTML（模型给了 <!DOCTYPE>/<html>，或用 ``` 围栏包着整页）→ 独立 srcdoc 子 iframe：
 *      它有自己的 :root/html/body，文档自带的主题变量、body 背景、媒体查询全按原样生效，
 *      且不会污染外层消息与同层模块（shared/htmlDocument）。
 *      文档前后的其它文字不会被丢弃：前置/后置文字各自走 markdown，再按原顺序拼接。
 *   ② 其余 → 与 ST 正文同源的 markdown + 消毒管线（shared/messageRenderer）：
 *      文本自带的 <style> 会保留，但选择器统一加 `.ccore-generator-block ` 前缀避免串味。
 * 两条路径都失败时回退为转义纯文本（保证不把原文当 HTML 注入）。
 * @param {string} text 已过 filters 的原文
 * @returns {string} 可安全 innerHTML 的 HTML
 */
function renderGeneratorText(text) {
    const segments = splitHtmlDocuments(text);
    if (segments) {
        try {
            const parts = [];
            for (const seg of segments) {
                if (seg.type === 'doc') parts.push(buildDocumentFrame(seg.content));
                else if (seg.content) parts.push(renderMarkdownFragment(seg.content));
            }
            return parts.join('');
        } catch (e) {
            errorLog('[GeneratorRender] 整页 HTML 渲染失败，整段回退 markdown', e);
        }
    }
    return renderMarkdownFragment(text);
}

/** 顺序应用生成内容的过滤正则（只影响展示文本，不改动落库原文）。 */
function applyGeneratorFilters(text, filters) {
    let out = text;
    for (const f of filters || []) {
        if (!f || !f.pattern || f.enabled === false) continue;
        try {
            out = out.replace(new RegExp(f.pattern, f.flags || 'g'), f.replacement ?? '');
        } catch (e) {
            debugLog('[GeneratorRender] 过滤正则无效，跳过', f.pattern, e);
        }
    }
    return out;
}

/** 把内容塞进样式模板（模板内用 ${content} 标记生成内容插入位置；无模板则回退普通 div）。 */
function wrapGeneratorTemplate(template, content) {
    if (!template || typeof template !== 'string' || !template.trim()) {
        return `<div class="ccore-gen-plain">${content}</div>`;
    }
    return template.replace(/\$\{content\}/g, content);
}

/**
 * 把多个单版本（已各自套好 customStyles）装进多版本外壳。
 * 外壳内用 ${customStyles} 标记「多个单版本样式」的插入位置，一次性注入所有单版本 HTML。
 * @param {string} template 多版本外壳模板
 * @param {string[]} styledSingles 已套好单版本样式的 HTML 数组
 * @returns {string}
 */
function placeSinglesInMultiTemplate(template, styledSingles) {
    const joined = styledSingles.join('');
    if (!template || typeof template !== 'string' || !template.trim()) {
        return joined;
    }
    if (/\$\{customStyles\}/.test(template)) {
        return template.replace(/\$\{customStyles\}/g, joined);
    }
    return template + joined;
}

/**
 * 组装某消息的普通 generator 展示 HTML（不含 modules，由调用方拼进同一 iframe）。
 * 语义：每个版本内容各自套 customStyles（${content} 为正文插入位）；
 * 多版本时把这些已套样式的单版本整体装进 multiContainerStyles（外壳内 ${customStyles} 为注入位）。
 * @param {number} mesId 楼层索引
 * @returns {string} 生成内容 HTML；无内容返回 ''
 */
function buildGeneratorMessageHtml(mesId) {
    try {
        const ctx = getContext();
        const msg = ctx?.chat?.[mesId];
        if (!msg) return '';
        const swipeId = msg.swipe_id ?? 0;
        const generators = configManager.getGenerators(); // 仅启用的
        const blocks = [];
        for (const gen of generators) {
            const versions = readAllGeneratorContents(mesId, gen.name, swipeId);
            const singles = [];
            for (const text of Object.values(versions)) {
                const filtered = applyGeneratorFilters(text, gen.filters);
                if (!filtered.trim()) continue;
                singles.push(wrapGeneratorTemplate(gen.customStyles, renderGeneratorText(filtered)));
            }
            if (singles.length === 0) continue;
            const hasMulti = gen.multiContainerStyles && gen.multiContainerStyles.trim();
            const groupHtml = (singles.length > 1 || hasMulti)
                ? placeSinglesInMultiTemplate(hasMulti ? gen.multiContainerStyles : '', singles)
                : singles[0];
            blocks.push(`<div class="ccore-generator-block" data-gen="${genEscapeHtml(gen.name)}">${groupHtml}</div>`);
        }
        return blocks.join('');
    } catch (e) {
        errorLog('[GeneratorRender] 组装生成内容失败', e);
        return '';
    }
}

/**
 * 脚本驱动的模块（file/msg 等）把内嵌原文写回文本节点后，按 DOM 兜底替换。
 * 首次创建 iframe 时内容可能尚未就绪（srcdoc 兜底 / 文档未 ready），
 * 所以立即尝试一次，并在 iframe load 后再试一次；索引挂在 iframe 上供 load 回调读取。
 * @param {Element|jQuery} container 消息底部容器（内部含 iframe）
 * @param {Object} index buildLazyNestedIndex 的返回
 */
function scheduleNestedDomReplace(container, index) {
    const host = container?.jquery ? container[0] : container;
    const iframe = host?.querySelector?.('iframe');
    if (!iframe) return;
    iframe.__ccoreNestedIndex = index;
    const run = () => {
        const body = iframe.contentDocument?.body;
        const idx = iframe.__ccoreNestedIndex;
        if (!body || !idx) return;
        const count = replaceNestedInDomLazy(body, idx);
        debugLog('[NestedDOM] 文本节点嵌套替换:', count);
    };
    run();
    if (!iframe.__ccoreNestedBound) {
        iframe.__ccoreNestedBound = true;
        iframe.addEventListener('load', run);
    }
}

/**
 * 将UI插入到mes_text下方。
 * @param {string[]|null} targetMesIds 需要重注入样式的 mesid 集合；null = 全部消息。
 * 数据层始终全量提取（moduleProcessor 不支持部分刷新），优化点在样式注入范围。
 */
export async function updateUItoMsgBottom(targetMesIds = null) {
    try {
        // 检查jQuery是否可用
        if (typeof jQuery === 'undefined' || typeof $ === 'undefined') {
            errorLog('jQuery未加载，无法使用选择器');
            return false;
        }

        // 全量刷新也只在「当前 DOM 中的消息块」上算样式：14,416 个历史条目里绝大多数楼层并不在页面上
        let effectiveTargetMesIds = targetMesIds;
        if (effectiveTargetMesIds === null) {
            effectiveTargetMesIds = [...document.querySelectorAll('#chat .mes[mesid]')]
                .map(el => Number(el.getAttribute('mesid')))
                .filter(n => !Number.isNaN(n));
        }

        // 提取全部聊天记录的所有模块数据（一次性获取）
        const extractParams = {
            startIndex: 0,
            endIndex: null, // null表示提取到最新楼层
            moduleFilters: getMsgUIFilteredModuleConfigs(), // 只提取符合条件的模块
            // 只重注入指定楼层时，样式也只算这些楼层（null=全量）
            targetMesIds: effectiveTargetMesIds,
            // 消息底部只读条目样式，容器样式由全局设置当场拼（不读模块级 containerStyles）
            skipContainerStyles: true,
        };

        const processResult = buildStyledProcessResult(null, extractParams);
        if (!processResult) {
            errorLog('更新上下文底部UI失败');
            return false;
        }

        // debugLog('按messageIndex分组前的模块数据:', processResult);
        // 按messageIndex分组处理模块数据
        const groupedByMessageIndex = groupProcessResultByMessageIndex(processResult, false, false);
        // 惰性嵌套索引：只收原料，不算样式；片段真的出现时才为目标条目补算（不改缓存对象）
        // 消息底部按楼层渲染的是 timeline 版本（有 changedKeys），嵌套卡也保留增量高亮保持一致
        const nestedIndex = buildLazyNestedIndex(processResult, { withChangeHighlight: true });
        debugLog('[CUSTOM STYLES]按messageIndex分组前后的模块数据:', processResult, groupedByMessageIndex);

        // 仅选取需要重注入样式的消息容器（Q1：精准/后缀刷新，避免对全部消息重建 iframe）
        let containers;
        if (targetMesIds === null) {
            containers = getCurrentMessageContainer();
        } else {
            containers = targetMesIds
                .map(id => document.querySelector(`#chat .mes[mesid="${CSS.escape(String(id))}"]`))
                .filter(Boolean);
        }

        for (let i = containers.length - 1; i >= 0; i--) {
            const message = $(containers[i]);
            // const isUser = message.attr('is_user') === 'true';
            // if (isUser) {
            //     continue;
            // }

            const messageText = message.find('.mes_text');
            // 从分组数据中获取当前消息的模块数据
            const messageIndex = message.attr('mesid');
            const modulesForThisMessage = groupedByMessageIndex[messageIndex] || [];

            // 不在此处清空 container — 让 iframeRenderer 复用现有 iframe,避免每次重建导致的内存泄漏
            // （容器按需创建，见下方 finalString 判空）

            // const contentContainer = container?.querySelector('.modules-content-container');
            // const externalContainer = container?.querySelector('#continuity-context-bottom-external-container');

            // // 为内容容器设置最大高度
            // if (contentContainer) {
            //     contentContainer.style.maxHeight = '500px';
            // }

            // // 清空容器内的所有内容
            // if (contentContainer) {
            //     contentContainer.innerHTML = '';
            //     externalContainer.innerHTML = '';
            //     debugLog('[CUSTOM STYLES] 已清空模块内容容器');
            // }

            debugLog(messageIndex, `当前消息的模块数据:`, modulesForThisMessage);

            const { externalString, internalString } = renderSingleMessageContextBottomUI(modulesForThisMessage);
            let finalString = '';
            // todo 因为externalStyles和containerStyles有默认值${customStyles}所以永远不会走右边的样式，后面需要思考是否要优化
            if (externalString) {
                let externalStyles = configManager.getGlobalSettings().externalStyles || '<div id="continuity-context-bottom-external-container">\n                ${customStyles}\n            </div>';
                finalString += externalStyles.replace('${customStyles}', externalString);
            }
            if (internalString) {
                let containerStyles = configManager.getGlobalSettings().containerStyles || '<!-- 上下文底部UI模板 - 竖向按钮版本 -->\n            <div id="continuity-context-bottom-container" class="context-bottom-wrapper">\n                <details class="bottom-summary">\n                    <summary class="summary-title">Modules</summary>\n                    <div class="modules-content-container" style="max-height: 500px;">${customStyles}</div>\n                </details>\n            </div>';
                finalString += containerStyles.replace('${customStyles}', internalString);
            }
            finalString = finalString.replace('${mesid}', messageIndex);
            // 嵌套子模块二次替换：父模块 customStyles 内嵌的 [file|...] 原文 → 子模块样式
            // （精确优先，锚点兜底；只在真的出现片段时才计算子条目样式）
            finalString = replaceNestedLazy(finalString, nestedIndex);
            // 折叠标记：模块部分（含容器模板）打标记；随后追加的生成内容不标记 → 不参与折叠
            finalString = markFoldableDetails(finalString);
            // 追加普通 generator 内容（无则空串，不影响模块注入）。
            // 开关：globalSettings.showGeneratorInMessages 默认关闭，关闭时不内联展示，
            // 生成内容改由「生成内容总览」面板集中查看（模块展示不受影响）。
            if (configManager.getGlobalSettings().showGeneratorInMessages === true) {
                finalString += buildGeneratorMessageHtml(Number(messageIndex));
            }

            // 内容为空 → 不建容器/iframe：空文档的 iframe 解析、CSS 加载、Observer 与布局全是白开销。
            // 已有容器说明旧内容已失效（配置改动 / swipe 切换 / 数据清空），移除以免残留旧 iframe。
            if (!finalString.trim()) {
                message.find(`#${CONTEXT_MSG_CONTAINER_ID}`).remove();
                continue;
            }

            let container = message.find(`#${CONTEXT_MSG_CONTAINER_ID}`)[0];
            if (!container) {
                container = await createContextContainer(CONTEXT_MSG_CONTAINER_ID, message);
                messageText.after(container);
            }
            injectHtmlToIframe(container, finalString);
            // 脚本驱动的模块（file/msg 等）把内嵌原文写在文本节点里，注入后按文本兜底
            if (nestedIndex.hasNested) scheduleNestedDomReplace(container, nestedIndex);
        }

        return true;
    } catch (error) {
        errorLog('插入UI到mes_text下方失败:', error);
        return false;
    }
}

function renderSingleMessageContextBottomUI(messages) {
    try {
        // 检查参数有效性
        if (!messages) {
            debugLog('renderSingleMessageContext: 参数无效，跳过渲染');
            return { externalString: '', internalString: '' };
        }
        let externalString = '';
        let internalString = '';
        // 模块级 externalStyles：同一模块在本层的多条条目共用一个外部容器（按模块聚合）。
        // externalSequence 保持条目在消息内的原始出现顺序；未配 externalStyles 的模块仍裸拼接。
        const internalEntries = [];
        const externalGroups = [];
        const externalGroupIndex = new Map();

        if (messages.length > 0) {
            const effectiveModules = configManager.getRenderableModules
                ? configManager.getRenderableModules()
                : (configManager.getModules() || []);
            const orderHintMap = new Map(effectiveModules.map((m, idx) => [m.name, idx]));
            messages.forEach((entry, entryIdx) => {

                const config = findModuleConfigForName(effectiveModules, entry.moduleName);

                let isExternal = (config && config.isExternalDisplay) ?? false;

                // 检查是否有moduleData.raw内容用于匹配（无效则整条跳过，与旧行为一致）
                if (!entry.moduleData || !entry.moduleData.raw || typeof entry.moduleData.raw !== 'string' || entry.moduleData.raw.trim() === '') {
                    debugLog('renderSingleMessageContext: entry.moduleData.raw为空或无效，无法匹配原文');
                    return;
                }

                // 检查是否有customStyles内容用于替换
                const hasCustomStyles = entry.customStyles && typeof entry.customStyles === 'string' && entry.customStyles.trim() !== '';
                const html = hasCustomStyles ? entry.customStyles : `<div>${entry.moduleData.raw}</div>`;
                const displayOrder = getModuleDisplayOrder(config, orderHintMap.get(entry.moduleName) ?? (10000 + entryIdx));

                if (!isExternal) {
                    internalEntries.push({ displayOrder, entryIdx, html });
                    return;
                }

                // 模块级 externalStyles 为空 → 裸拼接，交给全局 externalStyles 包裹（旧行为）
                const externalTemplate = config?.externalStyles;
                if (!externalTemplate || typeof externalTemplate !== 'string' || externalTemplate.trim() === '') {
                    externalGroups.push({ type: 'raw', displayOrder, firstIdx: entryIdx, html });
                    return;
                }

                const groupKey = entry.moduleName || '';
                if (!externalGroupIndex.has(groupKey)) {
                    externalGroupIndex.set(groupKey, externalGroups.length);
                    externalGroups.push({ type: 'module', displayOrder, firstIdx: entryIdx, config, entries: [], htmls: [] });
                }
                const node = externalGroups[externalGroupIndex.get(groupKey)];
                node.entries.push(entry);
                node.htmls.push(html);
            });
        }

        internalEntries.sort((a, b) => (a.displayOrder - b.displayOrder) || (a.entryIdx - b.entryIdx));
        internalString = internalEntries.map(it => it.html).join('');

        externalGroups.sort((a, b) => (a.displayOrder - b.displayOrder) || (a.firstIdx - b.firstIdx));
        for (const node of externalGroups) {
            if (node.type === 'raw') {
                externalString += node.html;
            } else {
                externalString += buildModuleExternalStyles(node.config, node.entries, node.htmls) || node.htmls.join('\n');
            }
        }
        return { externalString: externalString, internalString: internalString };
    } catch (error) {
        errorLog('renderSingleMessageContext: 渲染单个消息上下文失败:', error);
        return { externalString: '', internalString: '' };
    }
}

/**
 * 消息底部区块的嵌套子模块二次替换。
 * 背景：消息底部区块只把各条目的 customStyles 拼接输出（renderSingleMessageContextBottomUI），
 * 不处理嵌套——父模块（如 msg）的 customStyles 模板里内嵌的 `[file|...]` 原文不会被替换成
 * file 的样式（用户看到的还是原文）。这里在注入 iframe 前，对该层全部条目的
 * 「raw → customStyles」做字符串替换：父样式内部的子模块原文 → 子模块样式。
 *
 * ⚠️ 父模块自己的 raw 通常已不在 finalString（父样式已注入，raw 被 consume），
 * 找不到的 raw 不替换，安全。子模块 raw 在父样式内部，会被命中。
 * @param {string} html 注入前的 HTML
 * @param {Array} messages 该层的模块条目（含 raw + customStyles）
 * @returns {string}
 */
function replaceNestedRawWithStyles(html, messages) {
    if (!html || !Array.isArray(messages) || messages.length === 0) return html;

    // ⚠️ 只替换「文本位置」的原文，跳过 HTML 属性值（如 data-raw="..."）。
    // 否则属性值里的 [file|...] 会被替换成含双引号的样式 HTML，破坏整个结构（爆样式代码）。
    // 实现：先把所有属性值用占位 token 保护起来 → 做文本替换 → 还原属性值。
    const attrPlaceholders = [];
    const PROTECT_RE = /([\w-]+=")([^"]*)(")/g;
    const protect = (str) => str.replace(PROTECT_RE, (m, pre, val, post) => {
        const token = `\u0000CCATTR${attrPlaceholders.length}\u0000`;
        attrPlaceholders.push(val);
        return pre + token + post;
    });
    const restore = (str) => str.replace(/\u0000CCATTR(\d+)\u0000/g, (m, i) => attrPlaceholders[Number(i)] ?? '');

    // 第一遍：把 HTML 里的属性值保护起来
    let result = protect(html);

    for (const entry of messages) {
        if (!entry?.moduleData?.raw || typeof entry.moduleData.raw !== 'string' || entry.moduleData.raw.trim() === '') continue;
        if (!entry.customStyles || typeof entry.customStyles !== 'string' || entry.customStyles.trim() === '') continue;
        const raw = entry.moduleData.raw;
        if (result.includes(raw)) {
            result = result.split(raw).join(entry.customStyles);
        } else {
            // 兜底：ST 可能把 ... 渲染为 …
            const normalized = raw.replace(/\.\.\./g, '…');
            if (normalized !== raw && result.includes(normalized)) {
                result = result.split(normalized).join(entry.customStyles);
            }
        }
    }

    // 还原属性值（注意：还原在替换之后，样式 HTML 里自身的属性不会被误伤）
    return restore(result);
}

/**
 * 汇总（上下文底部 / 弹窗）的嵌套子模块二次替换准备：
 * 把 processResult 全部内容模块的 data 条目收集成 { moduleData:{raw}, customStyles } 列表，
 * 与消息底部区块 replaceNestedRawWithStyles 的用法一致（父样式内嵌的子模块原文 → 子模块样式）。
 */
function collectStyledEntriesForNestedReplace(processResult) {
    const entries = [];
    Object.keys(processResult?.content || {}).forEach(moduleName => {
        const md = processResult.content[moduleName];
        const data = md?.data;
        if (!Array.isArray(data)) return;
        data.forEach(item => {
            if (!item?.customStyles) return;
            const raw = item.moduleData?.raw ?? item.raw;
            if (typeof raw === 'string' && raw.trim()) {
                entries.push({ moduleData: { raw }, customStyles: item.customStyles });
            }
        });
    });
    return entries;
}

// 防止重复插入的标记
let isUpdatingContextBottomUI = false;

/**
 * 将UI插入到上下文底部
 * 修改为插入到mes_text下方，确保折叠功能正常工作
 */
export async function updateUItoContextBottom() {
    try {
        // 检查jQuery是否可用
        if (typeof jQuery === 'undefined' || typeof $ === 'undefined') {
            errorLog('jQuery未加载，无法使用选择器');
            return false;
        }

        // 检查UI是否已经存在且位置正确
        let container = document.getElementById(CONTEXT_BOTTOM_CONTAINER_ID);
        const chatContainer = $('#chat');
        const lastMessageContainer = findSuitableMessageContainer();
        if (!lastMessageContainer) {
            return false;
        }

        // 提取全部聊天记录的所有模块数据（一次性获取）
        const extractParams = {
            startIndex: 0,
            endIndex: null, // null表示提取到最新楼层
            moduleFilters: getContextBottomUIFilteredModuleConfigs() // 只提取符合条件的模块
        };

        if (!container) {
            container = await createContextContainer(CONTEXT_BOTTOM_CONTAINER_ID);
            lastMessageContainer.after(container);
        }

        if (container) {
            // 检查UI是否在正确的容器中
            if (chatContainer) {
                const currentParent = $(container).parent();
                if (currentParent.is(chatContainer)) {
                    // 进一步检查是否在lastMessageContainer后面
                    const isAfterLastMessage = $(container).prev().is(lastMessageContainer);
                    if (isAfterLastMessage) {
                        debugLog('UI已在正确的chat容器中且在last mes后面，无需移动');
                    } else {
                        debugLog('UI在chat容器中但不在last mes后面，移动到last mes后面');
                        lastMessageContainer.after(container);
                        debugLog('UI已成功移动到last mes后面');
                    }
                } else {
                    debugLog('UI在错误的容器中，移动到新的chat容器中的last mes后面');
                    lastMessageContainer.after(container);
                    debugLog('UI已成功移动到last mes后面');
                }
            }
        }

        const processResult = buildStyledProcessResult(container, extractParams);
        if (!processResult) {
            errorLog('更新上下文底部UI失败');
            return false;
        }

        if (container) {
            container.innerHTML = '';
            debugLog('[CUSTOM STYLES] 已清空模块内容容器');
        }

        const resultString = getModulesDataAndStyles(processResult);
        let finalString = configManager.getGlobalSettings().bottomStyles || '<!-- 上下文底部UI模板 - 竖向按钮版本 -->\n            <div id="continuity-context-bottom-container" class="context-bottom-wrapper">\n                <details class="bottom-summary">\n                    <summary class="summary-title">Modules</summary>\n                    <div class="modules-content-container">${customStyles}</div>\n                </details>\n            </div>';
        finalString = finalString.replace('${customStyles}', resultString);
        // 嵌套子模块二次替换：汇总只拼接 containerStyles，不处理嵌套——父样式内嵌的子模块原文 → 子模块样式
        finalString = replaceNestedRawWithStyles(finalString, collectStyledEntriesForNestedReplace(processResult));
        // 内容锚点兜底：全文匹配失败时按「模块名+主键」解析内嵌片段替换（增量 file 变化也能命中）
        finalString = replaceNestedByAnchors(finalString, buildNestedAnchorIndex(processResult));
        // 折叠标记：只标记注入的模块样式，运行时不会接管其它界面/生成内容的 <details>
        finalString = markFoldableDetails(finalString);
        // container.innerHTML = finalString;
        injectHtmlToIframe(container, finalString);

        return true;

    } catch (error) {
        errorLog('更新上下文底部UI失败:', error);
        return false;
    }
}

/** 单个模块的汇总 HTML（containerStyles 优先，缺省回退为数据详情块）。 */
export function buildModuleSummaryHtml(moduleData) {
    const moduleConfig = moduleData?.moduleConfig;
    if (!moduleConfig) return '';
    if (moduleData.containerStyles) {
        return moduleData.containerStyles;
    }
    const moduleStrings = moduleData?.data?.map(item => item.moduleString || JSON.stringify(item)).join('\n') || '';
    return `<div class="module-data-container"><details class="module-data"><summary>${moduleConfig.displayName || moduleConfig.name} (${moduleData.moduleCount})</summary><div class="module-data-content" style="white-space: pre-wrap;max-height: 200px;">${moduleStrings}</div></details></div>`;
}

function getModulesDataAndStyles(data) {
    let resultString = '';
    const orderedKeys = Object.keys(data.content)
        .map((moduleName, index) => ({
            moduleName,
            index,
            order: getModuleDisplayOrder(data.content[moduleName]?.moduleConfig, index),
        }))
        .sort((a, b) => (a.order - b.order) || (a.index - b.index))
        .map(entry => entry.moduleName);
    orderedKeys.forEach(moduleName => {
        const html = buildModuleSummaryHtml(data.content[moduleName]);
        if (!html) {
            debugLog(`[CUSTOM STYLES] 模块 ${moduleName} 没有配置`);
            return;
        }
        resultString += html;
    });
    return resultString;
}

/**
 * 从上下文底部移除UI
 */
export function removeUIfromContextBottom() {
    try {
        removeContextUIContainers();
    } catch (error) {
        errorLog('从上下文底部移除UI失败:', error);
    }
}

/**
 * 检查是否在聊天页面
 *
 * 优先用上下文数据判断（比 DOM 检查更可靠）：
 * - characterId = this_chid，非聊天页时 undefined
 * - groupId = selected_group，群组聊天时有值
 * 两者均为 undefined 即非聊天页。再用 #chat 容器存在/可见做兜底。
 */
export function isInChatPage() {
    try {
        const ctx = getContext();
        const hasCharacter = ctx.characterId !== undefined && ctx.characterId !== null && ctx.characterId !== '';
        const hasGroup = Boolean(ctx.groupId);
        if (!hasCharacter && !hasGroup) {
            return false;
        }
        // if ($('.mes.fade').length > 0) return false; 这个是可能有用但不确定可靠性的条件检查
        // 兜底：检查聊天容器是否存在且可见
        const chatContainer = $('#chat');
        if (!chatContainer.length || chatContainer.css('display') === 'none') {
            return false;
        }

        return true;
    } catch (error) {
        errorLog('检查聊天页面状态失败:', error);
        return false;
    }
}

/**
 * 检查是否有有效的消息容器
 */
export function hasValidMessageContainer(needMesText = false) {
    try {
        // 查找合适的消息容器
        const lastMessageContainer = $('.mes');
        if (lastMessageContainer.length === 0) {
            return false;
        }

        if (needMesText) {
            // 检查消息容器是否有内容
            const messageText = lastMessageContainer.find('.mes_text');
            if (messageText.length === 0 || messageText.text().trim() === '') {
                return false;
            }
        }

        return true;
    } catch (error) {
        errorLog('检查消息容器状态失败:', error);
        return false;
    }
}

/**
 * 检查是否有有效的消息容器
 */
export function hasValidLastMessageContainer(needMesText = false) {
    try {
        // 查找合适的消息容器
        const lastMessageContainer = $('.last_mes');
        if (lastMessageContainer.length === 0) {
            return false;
        }

        if (needMesText) {
            // 检查消息容器是否有内容
            const messageText = lastMessageContainer.find('.mes_text');
            if (messageText.length === 0 || messageText.text().trim() === '') {
                return false;
            }
        }

        return true;
    } catch (error) {
        errorLog('检查消息容器状态失败:', error);
        return false;
    }
}

// /**
//  * 检测页面状态并插入UI
//  * 确保只有在合适的页面状态下才插入UI
//  */
// export function checkPageStateAndUpdateUI() {
//     try {
//         // 检查是否在聊天页面
//         if (!isInChatPage()) {
//             debugLog('[PAGE_CHECK] 当前不在聊天页面，不插入UI');
//             return false;
//         }

//         if (!isUpdatingContextBottomUI) {
//             isUpdatingContextBottomUI = true;
//             // 处理底部UI（统合的模块内容）
//             (async () => {
//                 await updateUItoContextBottom();
//             })();
//         }
//         else {
//             debugLog('上下文底部UI插入操作正在进行中，跳过重复调用');
//         }

//         if (!isUpdatingMsgUI) {
//             isUpdatingMsgUI = true;
//             (async () => {
//                 // 处理消息中UI（每层的模块内容）
//                 await updateUItoMsgBottom();
//             })();
//         }


//         if (!isUpdatingRenderUI) {
//             isUpdatingRenderUI = true;
//             // 渲染消息内UI（每层的模块内容）- 延迟执行
//             setTimeout(() => {
//                 (async () => {
//                     await renderCurrentMessageContext();
//                 })();
//             }, 100); // 延迟100毫秒执行
//         }
//         else {
//             debugLog('渲染消息内部UI操作正在进行中，跳过重复调用');
//         }

//     } catch (error) {
//         errorLog('[PAGE_CHECK] 检测页面状态并插入UI失败:', error);
//     }
// }

let isUpdatingRenderUI = false;

// export function UpdateUI() {
//     infoLog('UpdateUI: 开始更新上下文底部UI');
//     if (configManager.isExtensionEnabled()) {
//         debugLog("[UI EVENTS][CHAT_CHANGED]检测到聊天变更，检查页面状态并插入UI");
//         checkPageStateAndUpdateUI();
//     } else {
//         debugLog("[UI EVENTS][CHAT_CHANGED]插件已禁用，移除UI");
//         removeUIfromContextBottom();
//     }
// }

export function checkUItoContextBottom() {
    if (!configManager.isLoaded) return false;
    debugLog('[UI EVENTS]UpdateUI: 开始更新上下文底部UI');
    if (configManager.isModulesEnabled()) {
        if (!isInChatPage()) {
            debugLog('[PAGE_CHECK] 当前不在聊天页面，不插入UI');
            return false;
        }

        if (!isUpdatingContextBottomUI) {
            isUpdatingContextBottomUI = true;
            (async () => {
                try {
                    await updateUItoContextBottom();
                } finally {
                    isUpdatingContextBottomUI = false;
                }
            })();
        }
        else {
            debugLog('上下文底部UI插入操作正在进行中，跳过重复调用');
        }
    } else {
        debugLog("[UI EVENTS][CHAT_CHANGED]插件已禁用，移除UI");
        removeUIfromContextBottom();
    }
}


/**
 * 兼容旧调用 / 手动全量刷新入口（设置保存、强制刷新等场景）。
 * 事件驱动的刷新统一走 scheduleMsgBottom。
 */
export function checkUItoMsgBottom() {
    scheduleMsgBottom('full');
}

/**
 * 模块配置变化统一刷新（全局 / 角色级 / 聊天级覆盖共用入口）。
 * 模块配置（outputPosition/outputMode/retainLayers/enabled/样式等）变化会影响
 * moduleKey → dedup/压缩/累积结果，故清全部数据缓存 + 全量刷新渲染。
 * ⚠️ 配置变化低频、保存时难以低成本区分改了什么字段 → 统一清缓存（成本可接受）。
 * 纯样式字段本可只刷渲染，但统一清缓存更稳妥。
 */
export function refreshOnModuleConfigChange() {
    moduleCacheManager.clearAllCache();   // B 层整段缓存
    clearOccurrenceCache();               // occurrence 每层提取缓存
    clearSnapshots();                     // 快照 checkpoint
    resetSnapshotDirty();                 // 快照 dirty 会话
    clearBuildCache();                    // build 增量缓存
    resetModuleStylePool();               // 主文档模块样式池（样式可能已改）
    scheduleMsgBottom('full');            // 消息底部全量刷新（内部重新提取重建缓存）
    checkRenderCurrentMessageContext(null); // 正文内全量刷新
}

/** 增量渲染延迟定时器（等待缓存 debounce 刷新完成，见 checkRenderCurrentMessageContext） */
let _renderDebounceTimer = null;

export function checkRenderCurrentMessageContext(mesid, force = false) {
    if (!configManager.isLoaded) return false;
    // ⚠️ 权宜之计（2026-08-20 排查 JS-Slash-Runner 渲染冲突）：正文内刷新暂不使用 force。
    //   根因：force 分支用 messageText.html(messageFormatting(...)) 整体重建 `.mes_text`，会把
    //   JS-Slash-Runner 已挂载在 `.mes_text` 内的 <pre>/<div.TH-render>/<iframe> 一并清掉，
    //   且 JS-Slash 在 MESSAGE_UPDATED 只移除旧 runtime 不主动重挂 → 只剩 HTML 源码不渲染。
    //   先统一强制 single（non-force，走 Range 精确替换，不触碰 .mes_text 内其它节点）。
    //
    //   ⚠️ 权衡：这牺牲了「已渲染层原文已被替换时 force 的强制刷新能力」（该场景下 non-force
    //   因 DOM 中已找不到原文会跳过）。后续若要根治，应改为：给 inject 的样式节点加 data-cc-inline
    //   标记，force 时只移除这些节点、保留 JS-Slash 的 iframe，而不是整体 messageText.html() 覆盖。
    //   下方 renderCurrentMessageContext 的 force 逻辑出于排查需要暂未删除。
    force = false;
    debugLog('[UI EVENTS]RenderUI: 开始渲染当前消息上下文', mesid, force ? '(force)' : '');
    if (configManager.isModulesEnabled()) {
        if (!isInChatPage()) {
            debugLog('[PAGE_CHECK] 当前不在聊天页面，不渲染UI');
            return false;
        }

        // mesid 支持三种形态：
        //   - 数组 [a,b] → 渲染这些层（条目后缀刷新等）
        //   - 单个数字 '5' → 只渲染该层（MESSAGE_SWIPED/RENDERED/UPDATED 等）
        //   - undefined/null/'' → 全量渲染（CHAT_CHANGED / MORE_MESSAGES_LOADED 等）
        let mesIds;
        if (Array.isArray(mesid)) {
            mesIds = mesid.map(Number).filter(n => Number.isFinite(n));
            if (mesIds.length === 0) mesIds = null;
        } else {
            const target = (mesid !== undefined && mesid !== null && mesid !== '') ? Number(mesid) : null;
            mesIds = Number.isNaN(target) || target === null ? null : [target];
        }

        const doRender = async () => {
            if (isUpdatingRenderUI) {
                debugLog('渲染当前消息上下文操作正在进行中，跳过重复调用');
                return;
            }
            isUpdatingRenderUI = true;
            try {
                await withProgress(() => renderCurrentMessageContext(mesIds, force), translate('ccore_progress_step_inline'));
            } finally {
                isUpdatingRenderUI = false;
            }
        };

        if (mesIds === null) {
            // 全量渲染（CHAT_CHANGED 等）：立即执行；返回 Promise 供重活队列串行等待
            return doRender();
        } else {
            // ⚠️ 增量渲染（swipe 等）：moduleCacheManager 缓存 key 不含 swipe_id，
            // 切 swipe 后旧缓存仍命中 → 立即渲染会读到旧 swipe 内容，DOM 已是新内容
            // → 匹配失败不渲染。MESSAGE_SWIPED 事件已排队 80ms debounce 缓存刷新
            // （其 handler 在 initializeModuleCache 先注册，timer 先排队），
            // 这里把渲染延迟到 120ms（>80ms）之后执行，缓存已刷新 → 渲染读新内容。
            // 不主动跑全量，零额外开销；连续事件（swipe+render 等）被 clearTimeout 合并。
            clearTimeout(_renderDebounceTimer);
            _renderDebounceTimer = setTimeout(doRender, 120);
        }
    } else {
        // debugLog("[UI EVENTS][CHAT_CHANGED]插件已禁用，移除UI");
        // removeUIfromContextBottom();
    }
}



// 汇总弹窗分片渲染令牌：重新打开 / 关闭后旧任务自动失效
let summaryRenderToken = 0;
const SUMMARY_HOLDER_ID = 'ccore-summary-holder';

/** 汇总弹窗 HTML 外壳（head + body + 交互脚本）。 */
function buildSummaryShell(bodyContent) {
    // interactionScript：toggle 变量显示功能（与 injectHtmlToIframe 一致）
    const interactionScript = `
    <script>
        window.toggleVariableDisplay = function(el) {
            const container = (typeof el === 'string') ? document.getElementById(el) : el;
            if (!container) return;
            const currentSpan = container.querySelector('.cc-variable-change-current');
            const lastSpan = container.querySelector('.cc-variable-change-last');
            if (!currentSpan || !lastSpan) return;
            if (currentSpan.style.display !== 'none') {
                currentSpan.style.display = 'none';
                lastSpan.style.display = 'inline';
                container.title = '点击显示旧值：' + lastSpan.textContent;
            } else {
                currentSpan.style.display = 'inline';
                lastSpan.style.display = 'none';
                container.title = '点击显示新值：' + currentSpan.textContent;
            }
        };
    </script>`;

    // 智能折叠运行时：汇总卡片同样不再自带折叠脚本（内容分片插入靠事件委托生效）
    const smartFoldScript = `<script>${SMART_FOLD_SCRIPT}</script>`;
    // 页签运行时：汇总里若出现 data-cc-tabs 容器同样交给它处理
    const tabGroupScript = `<script>${TAB_GROUP_SCRIPT}</script>`;

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<link rel="stylesheet" href="${contextBottomCssUrl}">
<style>
body { margin: 0; padding: 8px; background: transparent; }
</style>
</head>
<body>
${bodyContent}
${interactionScript}
${smartFoldScript}
${tabGroupScript}
</body>
</html>`;
}

/** 等待 iframe 文档就绪（srcdoc 是异步导航，load 未必已触发）。 */
function waitIframeReady(iframe) {
    return new Promise(resolve => {
        const ready = () => iframe.contentDocument?.getElementById(SUMMARY_HOLDER_ID);
        if (ready()) return resolve(true);
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            resolve(!!ready());
        };
        iframe.addEventListener('load', finish, { once: true });
        setTimeout(finish, 2000);
    });
}

/**
 * 把一块汇总 HTML 插到占位容器前，并激活其中的 <script>。
 * insertAdjacentHTML 插入的内联脚本不会执行，而部分模块（file/msg 等）
 * 的可见内容完全由脚本从数据舱渲染，必须重建 script 节点才会运行。
 */
export function insertSummaryChunk(holderEl, html) {
    const doc = holderEl.ownerDocument;
    const template = doc.createElement('template');
    // 折叠标记：汇总块全部是模块样式，运行时据此接管（不标记则不会折叠）
    template.innerHTML = markFoldableDetails(html);
    const scripts = Array.from(template.content.querySelectorAll('script'));
    holderEl.parentNode.insertBefore(template.content, holderEl);
    // 逐个重建并按原顺序执行；document.currentScript 在重建后的节点上可用
    for (const oldScript of scripts) {
        const script = doc.createElement('script');
        for (const attr of Array.from(oldScript.attributes)) {
            script.setAttribute(attr.name, attr.value);
        }
        script.textContent = oldScript.textContent;
        oldScript.replaceWith(script);
    }
    // 分片是运行时安装之后才插入的：补一次扫描，containerStyles 里带 data-cc-tabs 的模块才会建页签
    try {
        doc.defaultView?.ccoreTabsScan?.(holderEl.parentNode || doc.body);
    } catch (e) {
        // 运行时未注入或跨域时忽略
    }
}

/** 取消模块汇总抽屉内进行中的渲染（关闭 / 切换抽屉时调用，防止隐藏后后台继续占用主线程）。 */
function cancelSummaryRender() {
    const doc = summaryIframe?.contentDocument;
    if (doc) cancelModuleSummary(doc);
}

/** 关闭模块汇总抽屉并取消进行中的分片渲染。 */
export function closeContextBottomModal() {
    summaryRenderToken++;
    cancelSummaryRender();
    summaryModal?.close();
}

/**
 * 以抽屉式标签页 iframe 打开模块汇总（对齐编辑器/图文阅读器/文生图工作台）
 * 支持「模块总览 / 按楼层浏览 / 原始数据」三页签，keepAlive 保留状态，重开自动刷新。
 */
export function openContextBottomAsModal() {
    if (!configManager.isLoaded) return;
    if (!configManager.isModulesEnabled()) return;

    if (!summaryModal) {
        summaryModal = new IframeModal();
    }
    const pageUrl = new URL('../features/module-summary/index.html', import.meta.url).href;
    summaryModal.open(pageUrl, '模块汇总', {
        variant: 'drawer-left',
        keepAlive: true,
        onClose: cancelSummaryRender,
        onLoad: (iframe) => {
            summaryIframe = iframe;
            const doc = iframe.contentDocument;
            if (!doc) return;
            initModuleSummary(doc, {
                onClose: () => summaryModal?.close(),
                buildModuleSummaryHtml,
                insertSummaryChunk,
            });
            // 加载完成前抽屉已被关闭：不启动渲染，等重开时再刷新
            if (!summaryModal?.isOpen?.()) return;
            refreshModuleSummary(doc);
        },
    });
    const reopenDoc = summaryIframe?.contentDocument;
    if (reopenDoc && summaryModal?.isOpen?.()) {
        syncModuleSummaryTheme(reopenDoc);
        refreshModuleSummary(reopenDoc);
    }
}

/**
 * 分片渲染汇总：先开骨架，再逐模块合成样式、逐模块写入 iframe。
 * 汇总必须显示全部模块与历史状态（不能减量），只能靠分片把长任务摊开。
 */
async function renderSummaryModal(token) {
    // 实时渲染：提取全部聊天记录模块数据
    const extractParams = {
        startIndex: 0,
        endIndex: null,
        moduleFilters: getContextBottomUIFilteredModuleConfigs(),
    };

    // 1) 先开骨架：模板的 ${customStyles} 位置放占位容器，模块块随后插到它前面
    const template = configManager.getGlobalSettings().bottomStyles ||
        '<div id="continuity-context-bottom-container" class="context-bottom-wrapper"><details class="bottom-summary"><summary class="summary-title">Modules</summary><div class="modules-content-container">${customStyles}</div></details></div>';
    const holder = `<div id="${SUMMARY_HOLDER_ID}"></div>`;
    const skeletonBody = template.includes('${customStyles}')
        ? template.replace('${customStyles}', holder)
        : template + holder;

    // 单实例：同时只开一个。已开着则先销毁（close 有 300ms 动画延迟，无法立即重开）
    if (!summaryModal) {
        summaryModal = new IframeModal();
    } else {
        summaryModal.destroy();
    }
    summaryModal.open(null, '模块汇总', { srcdoc: buildSummaryShell(skeletonBody), variant: 'center' });

    // 汇总内容自带样式（context-bottom-ui.css），container 设透明避免深色背景透出
    const container = summaryModal.backdrop?.querySelector('.st-continuity-iframe-container');
    if (container) container.style.backgroundColor = 'transparent';

    const iframe = summaryModal.backdrop?.querySelector('iframe');
    if (!iframe || !(await waitIframeReady(iframe))) {
        errorLog('汇总弹窗渲染失败：iframe 未就绪');
        return;
    }
    const holderEl = iframe.contentDocument.getElementById(SUMMARY_HOLDER_ID);
    if (!holderEl) {
        errorLog('汇总弹窗渲染失败：占位容器缺失');
        return;
    }

    // 2) 逐模块合成样式（每模块让出主线程，可取消）
    const shouldCancel = () => token !== summaryRenderToken || !summaryModal?.backdrop;
    const processResult = await buildStyledProcessResultAsync(extractParams, {
        onModule: (name, index, total) =>
            setProgressLabel(`${translate('ccore_progress_step_msg_bottom')} ${index + 1}/${total}`),
        shouldCancel,
    });
    if (!processResult || shouldCancel()) return;

    // 3) 惰性嵌套索引：只收原料（raw/variables/条目引用），不做样式计算；
    //    只有块里真的出现 `[..]` 片段时，才为命中的条目补算样式
    const nestedIndex = buildLazyNestedIndex(processResult);

    // 4) 逐模块写入 iframe（每块后让出主线程，浏览器分批解析）
    const moduleNames = Object.keys(processResult.content);
    for (let i = 0; i < moduleNames.length; i++) {
        if (shouldCancel()) return;
        let chunk = buildModuleSummaryHtml(processResult.content[moduleNames[i]]);
        if (chunk) {
            // 嵌套子模块二次替换：父样式内嵌的子模块原文 → 子模块样式（精确优先，锚点兜底）
            chunk = replaceNestedLazy(chunk, nestedIndex);
            insertSummaryChunk(holderEl, chunk);
        }
        setProgressLabel(`${translate('ccore_progress_step_msg_bottom')} ${i + 1}/${moduleNames.length}`);
        await yieldToMain();
    }
    holderEl.remove();

    // 5) 脚本驱动的模块（file/msg 等）把内嵌原文写在文本节点里，字符串阶段看不到；
    //    脚本执行后按文本节点再兜底一次（仅当确有嵌套标记时执行，避免无谓遍历）
    const iframeBody = iframe.contentDocument?.body;
    if (iframeBody) replaceNestedInDomLazy(iframeBody, nestedIndex);
}
