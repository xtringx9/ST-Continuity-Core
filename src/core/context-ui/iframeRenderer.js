import { syncStThemeToIframe } from '../../shared/iframeThemeSync.js';
import { mergeStyleTags } from './stylePool.js';
import { SMART_FOLD_SCRIPT } from './smartFold.js';
import { TAB_GROUP_SCRIPT } from './tabGroup.js';

/**
 * Renders Continuity custom HTML inside an isolated iframe.
 *
 * Iframe content runs in its own window/document. Custom HTML that needs to
 * reach the SillyTavern page should explicitly use window.parent.
 */
// 稳定的内容挂载点：首次 srcdoc 创建，后续只替换其内部 HTML，避免整文档重建
const CONTENT_ROOT_ID = 'cc-iframe-content-root';

// iframe 基础交互脚本（纯 JS，无 <script> 包裹）。
// ⚠️ ensureBaseScripts 的 run() 用 script.textContent 赋值执行，若常量带 <script> 包裹
// 会作为 JS 语法错误执行失败 → toggleVariableDisplay 永不定义 → 点击新旧值无反应。
// srcdoc 首次注入时由调用方手动包 <script> 标签。
const interactionScript = `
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

            if (typeof window.updateHeight === 'function') {
                setTimeout(window.updateHeight, 0);
            }
        };
`;

const resizeScript = `
        window.updateHeight = function() {
            const html = document.documentElement;
            const height = html.offsetHeight;
            if (window.frameElement) {
                window.frameElement.style.height = height + 'px';
            }
        };
        // 幂等 guard：增量更新可能重复执行本脚本，避免 ResizeObserver 累积泄漏
        if (!window.__ccResizeAttached) {
            window.__ccResizeAttached = true;
            const observer = new ResizeObserver(window.updateHeight);
            observer.observe(document.body);
            document.addEventListener('toggle', () => setTimeout(window.updateHeight, 50), true);
            window.addEventListener('load', window.updateHeight);
            window.addEventListener('resize', window.updateHeight);
        }
`;

/**
 * innerHTML 赋值不会自动执行其中的 <script>。模块自定义交互脚本在增量更新后需手动重跑。
 */
function rerunContentScripts(root) {
    root.querySelectorAll('script').forEach(old => {
        const neo = root.ownerDocument.createElement('script');
        // 连同属性一起复制：type="text/template" / module / src 等语义不能丢
        for (const attr of Array.from(old.attributes)) {
            neo.setAttribute(attr.name, attr.value);
        }
        neo.textContent = old.textContent;
        old.replaceWith(neo);
    });
}

/**
 * 整页生成内容的惰性挂载（方案甲：可见才挂载、不可见即销毁）。
 * 占位元素之所以能当信号：折叠（display:none / 闭合 details / content-visibility:hidden）
 * 时元素没有布局盒 → getClientRects() 为空；被渲染出来才有盒。
 * ⚠️ 不用 IntersectionObserver 的 isIntersecting 做唯一判据：模板里常有 max-height + overflow-y:auto
 *    的滚动容器，滚出视窗只是被滚动裁掉（有盒但不相交），那不是折叠，必须保持挂载，
 *    否则滚动时会反复销毁/重建文档。IO 只用来在布局变化时触发一次复核。
 */
const lazyMountScript = `
    // 沙盒子 iframe 的高度回传桥：沙盒无 allow-same-origin，文档内拿不到 frameElement，
    // 由文档脚本 postMessage({__ccore:'ccDocHeight', id, h})，这里据 data-doc-id 匹配并设高。
    if (!window.__ccDocHeightBound) {
        window.__ccDocHeightBound = true;
        window.addEventListener('message', function (e) {
            var d = e.data;
            if (!d || d.__ccore !== 'ccDocHeight') return;
            var id = String(d.id || '');
            var h = Number(d.h);
            if (!/^[A-Za-z0-9_-]+$/.test(id) || !isFinite(h) || h <= 0) return;
            var f = document.querySelector('.ccore-gen-doc[data-doc-id="' + id + '"]');
            if (f && Math.abs(parseFloat(f.style.height || '0') - h) > 1) {
                f.style.minHeight = '0px';
                f.style.height = h + 'px';
            }
        });
    }

    window.ccoreLazyMountAll = function (root) {
        if (!root || !root.querySelectorAll) return;
        var nodes = root.querySelectorAll('.ccore-gen-lazy');
        for (var i = 0; i < nodes.length; i++) {
            (function (el) {
                if (el.__ccLazy) { el.__ccLazy.refresh(); return; }
                var frame = null;
                function isRendered() {
                    return el.getClientRects().length > 0;
                }
                function unmount() {
                    if (frame) { frame.remove(); frame = null; }
                }
                function mount() {
                    if (frame || !el.isConnected) return;
                    var doc = el.getAttribute('data-ccore-doc');
                    if (!doc) return;
                    frame = document.createElement('iframe');
                    frame.className = 'ccore-gen-doc';
                    frame.setAttribute('frameborder', '0');
                    // 沙盒隔离：允许脚本/弹窗/表单，但不给 same-origin、不允许导航顶层。
                    // 页面自带的按钮/交互脚本能跑，但拿不到父页面、cookie、localStorage，也跳不动整个聊天页。
                    frame.setAttribute('sandbox', 'allow-scripts allow-popups allow-forms');
                    var id = el.getAttribute('data-doc-id');
                    if (id) frame.setAttribute('data-doc-id', id);
                    frame.setAttribute('srcdoc', doc);
                    el.appendChild(frame);
                }
                function refresh() {
                    if (!el.isConnected) return;
                    if (isRendered()) mount(); else unmount();
                }
                el.__ccLazy = { refresh: refresh };
                if (window.IntersectionObserver) {
                    var io = new window.IntersectionObserver(function () { refresh(); }, { threshold: 0 });
                    io.observe(el);
                    el.__ccLazy.io = io;
                }
                refresh();
            })(nodes[i]);
        }
    };
    window.ccoreLazyMountAll(document.getElementById('${CONTENT_ROOT_ID}'));
`;

/**
 * 确保 iframe 基础交互脚本就位（增量更新不会重跑 body 脚本，这里补齐）。
 * interactionScript 幂等赋函数；resizeScript 自带 observer guard，重复执行不泄漏。
 */
function ensureBaseScripts(iframe) {
    const win = iframe.contentWindow;
    if (!win || win.__ccBaseReady) return;
    const doc = iframe.contentDocument;
    if (!doc || !doc.body) return;
    if (typeof win.toggleVariableDisplay === 'function'
        && typeof win.updateHeight === 'function'
        && typeof win.ccoreLazyMountAll === 'function'
        && win.__ccSmartFold
        && win.__ccTabs) {
        win.__ccBaseReady = true;
        return;
    }
    const run = (code) => {
        const s = doc.createElement('script');
        s.textContent = code;
        doc.body.appendChild(s);
    };
    run(interactionScript);
    run(resizeScript);
    run(lazyMountScript);
    // 智能折叠运行时：内容模板不再自带折叠脚本，统一由这里注入（幂等）
    run(SMART_FOLD_SCRIPT);
    // 页签运行时：带 data-cc-tabs 的模块容器由它接管（模板不再自带页签脚本）
    run(TAB_GROUP_SCRIPT);
    win.__ccBaseReady = true;
}

/**
 * 轻量内容签名（长度 + FNV-1a 32 位），用于跳过内容未变的重复写入。
 * 只做 O(n) 字符扫描，远低于 innerHTML 重建（解析 + 节点创建 + 样式重算 + 扩展扫描）的成本。
 * @param {string} str
 * @returns {string}
 */
function computeHtmlSignature(str) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
        hash ^= str.charCodeAt(i);
        hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
    }
    return `${str.length}:${hash.toString(36)}`;
}

export function injectHtmlToIframe(container, htmlString) {
    const domNode = container.jquery ? container[0] : container;

    let iframe = domNode.querySelector('iframe');
    if (!iframe) {
        domNode.innerHTML = '';
        iframe = document.createElement('iframe');
        Object.assign(iframe.style, {
            width: '100%',
            border: 'none',
            overflow: 'hidden',
            display: 'block',
            backgroundColor: 'transparent',
        });
        iframe.setAttribute('frameborder', '0');
        iframe.setAttribute('scrolling', 'no');

        domNode.appendChild(iframe);
    }

    const doc = iframe.contentDocument;
    const contentRoot = doc && doc.getElementById(CONTENT_ROOT_ID);
    // 同一文档内多个模块的 <style> 合并成一个（相同内容只保留一份），减少 stylesheet 数量
    const mergedHtml = mergeStyleTags(htmlString);
    const signature = computeHtmlSignature(mergedHtml);

    // 已加载过（挂载点存在）：仅替换内部 HTML，保留 head CSS link + 已注册的 ResizeObserver/脚本。
    // 这样每次刷新不再重拉 CSS、不重建 window/observer，消除 O(刷新次数) 的文档重建开销。
    // 注意：innerHTML 不执行 <script>，故重跑内容脚本并补齐基础脚本。
    if (contentRoot) {
        // 内容与上次完全一致：直接跳过，避免无谓的节点重建、样式重算与第三方扩展全树扫描
        if (iframe.__ccoreHtmlSig === signature) return;
        iframe.__ccoreHtmlSig = signature;

        contentRoot.innerHTML = mergedHtml;
        rerunContentScripts(contentRoot);
        ensureBaseScripts(iframe);
        // 新内容里的页签容器需要重新登记（运行时已安装时不会重复注入脚本）
        try {
            iframe.contentWindow?.ccoreTabsScan?.(contentRoot);
        } catch (e) {
            // 跨域等异常忽略：页签保持未初始化，不影响其它内容
        }
        // 新注入的整页占位要重新登记（折叠态只登记观察、不挂载）
        try {
            iframe.contentWindow?.ccoreLazyMountAll?.(contentRoot);
        } catch (e) {
            // 跨域等异常一律忽略：占位保持未挂载，不影响其它内容
        }
        // ⚠️ 2026-08-25 自愈：swipe/瞬态窄宽把 iframe 压成窄条后，仅替换内层内容不会重置宽度。
        //   这里每次更新都重设 width:100%，配合容器 CSS(min-width/flex:0 0 100%)强制撑满，
        //   让窄状态在后续任何内容变化时恢复正常全宽。
        iframe.style.width = '100%';
        // 主题同步（已加载文档上幂等且廉价，保证换肤即时生效）
        syncStThemeToIframe(iframe, { inheritBackground: false });
        return;
    }

    // 首次：完整 srcdoc（含 CSS link + 内容挂载点 + 交互/尺寸脚本）。
    // 内容直接写入挂载点；onload 后同步主题。后续调用走上方增量分支。
    const fullHtml = `
<!DOCTYPE html>
<html>
<head><link rel="stylesheet" href="./scripts/extensions/third-party/ST-Continuity-Core/assets/css/context-bottom-ui.css"></head>
<body style="margin:0;padding:0;background:transparent;"><div id="${CONTENT_ROOT_ID}">${mergedHtml}</div><script>${interactionScript}</script><script>${resizeScript}</script><script>${lazyMountScript}</script><script>${SMART_FOLD_SCRIPT}</script><script>${TAB_GROUP_SCRIPT}</script></body>
</html>`;

    iframe.__ccoreHtmlSig = signature;

    // ⚠️ 不用 srcdoc：srcdoc 会把整份 HTML 字符串作为属性长期留在 iframe 元素上（每个可到几百 KB）。
    //    改用 document.write 构建文档，属性上不留副本；内容与脚本行为一致。
    if (doc) {
        doc.open();
        doc.write(fullHtml);
        doc.close();
        syncStThemeToIframe(iframe, { inheritBackground: false });
    } else {
        // 极端兜底：拿不到文档时才退回 srcdoc
        iframe.onload = () => syncStThemeToIframe(iframe, { inheritBackground: false });
        iframe.srcdoc = fullHtml;
    }
}

