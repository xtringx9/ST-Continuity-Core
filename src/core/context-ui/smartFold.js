/**
 * 模块卡片「空白点击智能折叠」公共运行时。
 *
 * 背景：模块样式模板（customStyles / containerStyles）里此前各自内联了一份折叠脚本，
 * 40+ 个模块累计 20 多份近似实现，规则已经漂移（有的缺滚动条锁、有的缺选区锁、
 * 有的只在 summary 上加触摸守卫）。折叠本质是通用交互，不应由每张卡片的模板携带。
 *
 * 统一实现要点：
 * - 事件委托：每个文档只注册一个 click 监听，靠 closest('details') 定位最近卡片，
 *   内容刷新后无需重新绑定（旧脚本每次重注入都要重跑）。
 * - 只有卡片处于展开态才折叠；若卡片自带的旧脚本已先一步收起，这里看到 open=false
 *   直接返回，因此「新旧共存」不会二次折叠（document 监听处于冒泡末端）。
 * - 防误触锁统一为：summary / 交互元素 / 卡片自定义白名单 / 手型光标 / 类名关键词 /
 *   选区落在卡片内 / 点击落在滚动条上。
 * - 作用域：iframe（消息底部、汇总弹窗）内是整个文档；主文档只处理 .mes_text 内联渲染。
 *
 * 注入方式（两侧共用同一份实现）：
 * - iframe：注入 SMART_FOLD_SCRIPT 字符串（srcdoc/document.write 里的 <script> 会执行）；
 * - 主文档：直接调用 installSmartFold(window)，因为 Range.createContextualFragment 插入的
 *   <script> 不会执行，正文内联渲染的旧折叠脚本其实是死代码。
 *
 * ⚠️ installSmartFold 必须自包含：SMART_FOLD_SCRIPT 由它的源码字符串生成，
 * 函数内不能引用模块作用域的常量/导入（只用入参 win）。
 */

import configManager from '../../singleton/configManager.js';

/**
 * 安装折叠运行时（幂等）。可在 iframe 文档内重复调用。
 * @param {Window} win 目标窗口（iframe 的 contentWindow 或主窗口）
 * @returns {{handler: Function}|null}
 */
export function installSmartFold(win) {
    if (!win || win.__ccSmartFold) return win && win.__ccSmartFold;

    var doc = win.document;
    var INTERACTIVE = 'button,a,input,textarea,select,label,option,summary,video,audio,iframe,'
        + '[contenteditable]:not([contenteditable="false"]),[role="button"],[onclick],.flex-btn';
    var CLASS_KEYWORD = /btn|toggle|click|option|select/i;

    /** 跟随父窗口的开关状态（消息底部/汇总弹窗 iframe 与主文档同源；跨域时按开启处理）。 */
    function foldEnabled() {
        try {
            if (typeof win.ccoreSmartFoldEnabled === 'boolean') return win.ccoreSmartFoldEnabled;
            var p = win.parent;
            if (p && p !== win && typeof p.ccoreSmartFoldEnabled === 'boolean') {
                return p.ccoreSmartFoldEnabled;
            }
        } catch (e) {
            // 跨域读不到父窗口，按开启处理
        }
        return true;
    }

    /** 点击落在可滚动祖先的滚动条区域（内容盒之外）时不折叠。 */
    function hitsScrollbar(target, details, ev) {
        var el = target;
        while (el && el !== details) {
            if (el.nodeType === 1) {
                var canY = el.scrollHeight > el.clientHeight + 1;
                var canX = el.scrollWidth > el.clientWidth + 1;
                if (canY || canX) {
                    var r = el.getBoundingClientRect();
                    if (canY && ev.clientX > r.left + el.clientLeft + el.clientWidth) return true;
                    if (canX && ev.clientY > r.top + el.clientTop + el.clientHeight) return true;
                }
            }
            el = el.parentElement;
        }
        return false;
    }

    /** 用户正在划选且选区落在该卡片内时，点击是「结束选择」而不是折叠。 */
    function selectionInside(details) {
        try {
            var sel = win.getSelection ? win.getSelection() : null;
            if (!sel || !sel.rangeCount || sel.isCollapsed) return false;
            return details.contains(sel.anchorNode) || details.contains(sel.focusNode);
        } catch (e) {
            return false;
        }
    }

    /** 取「本运行时接管的卡片」的 summary（用于顶部触发条的触摸/双击防误触）。 */
    function summaryOf(target) {
        if (!target || target.nodeType !== 1 || typeof target.closest !== 'function') return null;
        var summary = target.closest('summary');
        if (!summary) return null;
        var d = summary.closest('details');
        if (!d) return null;
        var scope = win.__ccSmartFoldScope;
        if (scope && !summary.closest(scope)) return null;
        var attr = d.getAttribute('data-cc-fold');
        if (attr === 'off') return null;
        var allowAll = false;
        try {
            allowAll = win.__ccSmartFoldAllDetails === true;
        } catch (e) {
            // 读不到标记时按「仅模块卡片」处理
        }
        if (!attr && !allowAll) return null;
        return summary;
    }

    // 顶部触发条防误触：触摸滑动后不切换、300ms 内双击只切换一次。
    // 原先每张卡片各自绑定一份，这里统一为文档级代理，卡模板不再需要脚本。
    function onTouchStart(ev) {
        if (!foldEnabled()) return;
        var summary = summaryOf(ev.target);
        var t = ev.touches && ev.touches[0];
        if (!summary || !t) return;
        win.__ccFoldTouch = { summary: summary, x: t.clientX, y: t.clientY, scrolling: false };
    }

    function onTouchMove(ev) {
        var st = win.__ccFoldTouch;
        var t = ev.touches && ev.touches[0];
        if (!st || !t) return;
        if (Math.abs(t.clientX - st.x) > 10 || Math.abs(t.clientY - st.y) > 10) st.scrolling = true;
    }

    function onMouseDown(ev) {
        var st = win.__ccFoldTouch;
        if (st) st.scrolling = false;
    }

    function onSummaryClickCapture(ev) {
        if (!foldEnabled()) return;
        var summary = summaryOf(ev.target);
        if (!summary) return;
        var st = win.__ccFoldTouch;
        var now = Date.now();
        var last = summary.__ccFoldLastToggle || 0;
        if ((st && st.scrolling && st.summary === summary) || (now - last < 300)) {
            ev.preventDefault();
            ev.stopPropagation();
            return;
        }
        summary.__ccFoldLastToggle = now;
    }

    function onDocumentClick(ev) {
        if (ev.defaultPrevented) return;
        if (typeof ev.button === 'number' && ev.button !== 0) return;
        if (!foldEnabled()) return;

        var target = ev.target;
        if (!target || target.nodeType !== 1 || typeof target.closest !== 'function') return;

        var details = target.closest('details');
        if (!details || !details.open) return;
        // 无 summary 的 <details> 是纯容器，不作为折叠卡处理
        if (!details.querySelector('summary')) return;

        // 主文档只接管正文内联渲染的模块样式，避免影响酒馆其它 <details>
        var scope = win.__ccSmartFoldScope;
        if (scope && !target.closest(scope)) return;

        // 模板/卡片可显式退出（保留自己的交互）；只有带 data-cc-fold 标记的卡片才由本运行时接管，
        // 避免影响正文内（.mes_text）或生成内容 iframe 里其它 <details>。
        // 开启「也影响正文内其它折叠」后，未标记的 <details> 同样接管。
        var foldAttr = details.getAttribute('data-cc-fold');
        if (foldAttr === 'off') return;
        var allowAll = false;
        try {
            allowAll = win.__ccSmartFoldAllDetails === true;
        } catch (e) {
            // 读不到标记时按「仅模块卡片」处理
        }
        if (!foldAttr && !allowAll) return;
        var optOut = target.closest('[data-cc-fold="off"]');
        if (optOut && details.contains(optOut)) return;

        // summary 与原生交互元素交给浏览器或卡片自己的脚本
        var interactive = target.closest(INTERACTIVE);
        if (interactive && details.contains(interactive)) return;

        // 卡片自定义追加白名单：<details data-cc-fold-lock=".some-btn">
        var lock = details.getAttribute('data-cc-fold-lock');
        if (lock) {
            try {
                if (target.closest(lock)) return;
            } catch (e) {
                // 选择器非法时忽略该锁
            }
        }

        // 手型光标 / 类名疑似交互：沿用旧脚本规则，避免误触
        var el = target;
        while (el && el !== details) {
            if (el.nodeType === 1) {
                var cls = el.className;
                if (typeof cls === 'string' && CLASS_KEYWORD.test(cls)) return;
                try {
                    if (win.getComputedStyle(el).cursor === 'pointer') return;
                } catch (e) {
                    // 取不到样式时忽略该锁
                }
            }
            el = el.parentElement;
        }

        if (selectionInside(details)) return;
        if (hitsScrollbar(target, details, ev)) return;

        details.open = false;
        try {
            // iframe 内 collapse 会触发 toggle 事件；这里再补一次高度回传，主文档无该函数
            if (typeof win.updateHeight === 'function') win.setTimeout(win.updateHeight, 0);
        } catch (e) {
            // 高度回传失败不影响折叠
        }
    }

    doc.addEventListener('touchstart', onTouchStart, { passive: true });
    doc.addEventListener('touchmove', onTouchMove, { passive: true });
    doc.addEventListener('mousedown', onMouseDown, true);
    // 捕获阶段先于原生 toggle 生效：滑动/双击时不切换 summary
    doc.addEventListener('click', onSummaryClickCapture, true);
    doc.addEventListener('click', onDocumentClick, false);
    win.__ccSmartFold = { handler: onDocumentClick };
    return win.__ccSmartFold;
}

/**
 * iframe 注入用源码字符串：由 installSmartFold 本体生成，保证两侧实现完全一致。
 * 末尾带换行，避免与相邻脚本拼接时出现语法边界问题。
 */
export const SMART_FOLD_SCRIPT = `(${installSmartFold.toString()})(window);\n`;

/**
 * 给模块 HTML 里的 `<details>` 打折叠标记（已有 data-cc-fold 的保持原值）。
 * 渲染入口在注入前调用，因此「只影响注入的模块样式」不需要模板自己写标记；
 * 生成内容 / 其它界面不会被标记，运行时不会接管。
 * @param {string} html
 * @returns {string}
 */
export function markFoldableDetails(html) {
    if (typeof html !== 'string' || html.indexOf('<details') === -1) return html;
    return html.replace(/<details\b([^>]*)>/gi, (match, attrs) => {
        if (/\bdata-cc-fold\s*=/i.test(attrs)) return match;
        return `<details data-cc-fold="auto"${attrs}>`;
    });
}

/**
 * 是否接管未标记的 <details>（仅主文档 .mes_text 生效；iframe 始终只处理模块卡片）。
 * @param {boolean} enabled
 */
export function setSmartFoldAllDetails(enabled) {
    if (typeof window === 'undefined') return;
    window.__ccSmartFoldAllDetails = Boolean(enabled);
}

/**
 * 切换开关：主文档与同源 iframe 读取同一个布尔值（iframe 由 foldEnabled 回溯父窗口）。
 * @param {boolean} enabled
 */
export function setSmartFoldEnabled(enabled) {
    if (typeof window === 'undefined') return;
    window.ccoreSmartFoldEnabled = Boolean(enabled);
}

/**
 * 主文档安装入口：设置正文作用域后注册一次监听（后续刷新靠委托，无需重装）。
 */
export function initSmartFold() {
    if (typeof window === 'undefined') return;
    setSmartFoldEnabled(configManager.isSmartFoldEnabled());
    setSmartFoldAllDetails(configManager.isSmartFoldOtherDetailsEnabled());
    window.__ccSmartFoldScope = '.mes_text';
    installSmartFold(window);
}
