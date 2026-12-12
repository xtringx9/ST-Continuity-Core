/**
 * 模块卡片页签（tab group）公共运行时。
 *
 * 背景：state / selfqa / item 等模块的 externalStyles 里各自内联了一份完整的页签脚本
 * （17k～25k 字符），负责「建页签栏 / 切换卡片 / 收展整栏 / 溢出箭头 / 拖拽滚动」。
 * 这些机制是通用的，只有分组与命名是模块特有的。这里收口为一份运行时：
 * 模板只保留 HTML/CSS，并给外层容器加 `data-cc-tabs`；运行时按现有类名前缀生成同名 DOM，
 * 因此原有 CSS 不需要改动。
 *
 * 约定：
 * - 只有带 `data-cc-tabs` 的容器会被接管；没有标记的模板完全不受影响（旧脚本可继续跑）。
 * - 前缀取自 `data-cc-tabs-prefix`，否则从 `xxx-tabs-wrapper` 类名推断；生成
 *   `${prefix}-tabs-bar` / `${prefix}-tab-btn` / `${prefix}-tabs-nav` 等同名结构。
 * - 卡片选择器：`data-cc-tab-card`（默认 `details`）。
 * - 页签名选择器：`data-cc-tabs-name`（默认：stat 前缀用角色名选择器，其余用 summary 文本）。
 * - 分组/命名可被子模块脚本覆盖：
 *     wrapper.__ccTabsHooks = { groupBy(cards) => [{label, cards}], labelOf(card, i) }
 *   未提供时默认「一张卡片 = 一个页签」。
 * - 点卡片空白：`data-cc-tabs-blank="panel|none"`，默认 `panel`（收整个页签栏，
 *   与 state 原行为一致；新模块可设为 none，交给 smartFold 收最近一层卡片）。
 * - 逃生口：需要完全自管的模板不要加 `data-cc-tabs` 即可。
 *
 * 注入方式与 smartFold 相同：iframe 内注入源码字符串；内容更新后调用
 * `contentWindow.ccoreTabsScan(root)` 重新收集页面容器。
 */

import configManager from '../../singleton/configManager.js';

/**
 * 安装页签运行时（幂等）。可在 iframe 文档内重复调用。
 * @param {Window} win
 * @returns {Object|null}
 */
export function installTabGroup(win) {
    if (!win || win.__ccTabs) return win.__ccTabs;

    var doc = win.document;
    var wrappers = [];

    /** 跟随父窗口的开关（iframe 与主文档同源；跨域时按开启处理）。 */
    function enabled() {
        try {
            if (typeof win.ccoreTabGroupEnabled === 'boolean') return win.ccoreTabGroupEnabled;
            var p = win.parent;
            if (p && p !== win && typeof p.ccoreTabGroupEnabled === 'boolean') return p.ccoreTabGroupEnabled;
        } catch (e) {
            // 跨域读不到按开启处理
        }
        return true;
    }

    function attrBool(el, name, fallback) {
        var v = el.getAttribute(name);
        if (v === null) return fallback;
        v = String(v).toLowerCase();
        return !(v === 'false' || v === '0' || v === 'off' || v === 'no');
    }

    function prefixOf(wrapper) {
        var p = wrapper.getAttribute('data-cc-tabs-prefix');
        if (p) return p;
        var cls = String(wrapper.className || '').split(/\s+/);
        for (var i = 0; i < cls.length; i++) {
            var m = /^(.+)-tabs-wrapper$/.exec(cls[i]);
            if (m) return m[1];
        }
        return 'cc';
    }

    function textOf(el) {
        return el ? (el.getAttribute('data-raw') || el.textContent || '') : '';
    }

    function normalizeText(t) {
        return String(t || '').replace(/\s+/g, ' ').trim();
    }

    function initWrapper(wrapper) {
        if (!wrapper || wrapper.__ccTabs) return wrapper && wrapper.__ccTabs;

        var prefix = prefixOf(wrapper);
        var content = wrapper.querySelector('[data-cc-tabcontent]')
            || wrapper.querySelector('.' + prefix + '-tabs-content');
        if (!content) return null;

        var cardSel = wrapper.getAttribute('data-cc-tab-card') || 'details';
        var nameSel = wrapper.getAttribute('data-cc-tabs-name')
            || (prefix === 'stat' ? '.selfqa-summary-char, .selfqa-char-raw, .stat-char' : 'summary');
        var title = wrapper.getAttribute('data-cc-tabs-title') || '';
        var maxName = parseInt(wrapper.getAttribute('data-cc-tabs-maxname') || '10', 10) || 10;
        var blankMode = wrapper.getAttribute('data-cc-tabs-blank') || 'panel';
        var clickActive = (wrapper.getAttribute('data-cc-tabs-click-active') || 'toggle') !== 'switch';
        var openCards = attrBool(wrapper, 'data-cc-tabs-open-cards', true);
        var showCount = attrBool(wrapper, 'data-cc-tabs-count', true);
        var defaultExpanded = attrBool(wrapper, 'data-cc-tabs-expanded', false);
        var openTitle = wrapper.getAttribute('data-cc-tabs-open-title') || '展开卡片';
        var closeTitle = wrapper.getAttribute('data-cc-tabs-close-title') || '收起卡片';

        var bar = null, navBox = null, nav = null, leftArrow = null, rightArrow = null, toggleBtn = null;
        var buttons = [];
        var groups = [];
        var activeIdx = 0;
        var activeKey = null;
        var isExpanded = defaultExpanded;
        var settleTimer = null;
        var observer = null;

        function cardsOf() {
            try {
                return Array.prototype.slice.call(content.querySelectorAll(cardSel));
            } catch (e) {
                return [];
            }
        }

        function labelOf(card, index) {
            var hooks = wrapper.__ccTabsHooks;
            if (hooks && typeof hooks.labelOf === 'function') {
                try {
                    var custom = hooks.labelOf(card, index);
                    if (custom) return normalizeText(custom).slice(0, maxName);
                } catch (e) {
                    // 钩子异常时回退默认命名
                }
            }
            var el = nameSel ? card.querySelector(nameSel) : null;
            var t = normalizeText(textOf(el));
            if (!t) {
                var summary = card.querySelector('summary');
                t = normalizeText(textOf(summary));
            }
            if (!t) t = '条目 ' + (index + 1);
            return t.length > maxName ? t.slice(0, maxName) + '…' : t;
        }

        /** 统一在最前面加一个「全部」页签（默认选中）；可用 data-cc-tabs-all="false" 关闭 */
        function withAllGroup(list, cards) {
            var allAttr = wrapper.getAttribute('data-cc-tabs-all');
            if (allAttr === 'false' || allAttr === '0' || allAttr === 'off') return list;
            for (var i = 0; i < list.length; i++) {
                if (String(list[i].key || '').indexOf('__all') === 0) return list;
            }
            var label = wrapper.getAttribute('data-cc-tabs-all-label') || '全部';
            if (label.length > maxName) label = label.slice(0, maxName) + '…';
            return [{ key: '__all__', label: label, count: cards.length, cards: cards.slice() }].concat(list);
        }

        function groupsOf(cards) {
            var hooks = wrapper.__ccTabsHooks;
            if (hooks && typeof hooks.groupBy === 'function') {
                try {
                    var custom = hooks.groupBy(cards.slice());
                    if (Array.isArray(custom) && custom.length) {
                        return withAllGroup(custom.map(function (g, i) {
                            var list = Array.isArray(g.cards) ? g.cards : [];
                            var label = normalizeText(g.label) || '分组 ' + (i + 1);
                            if (label.length > maxName) label = label.slice(0, maxName) + '…';
                            return {
                                key: g.key || ('group:' + i),
                                label: label,
                                count: typeof g.count === 'number' ? g.count : list.length,
                                cards: list,
                            };
                        }), cards);
                    }
                } catch (e) {
                    // 钩子异常时按单卡分组
                }
            }
            return withAllGroup(cards.map(function (card, i) {
                return { key: 'card:' + i, label: labelOf(card, i), count: 1, cards: [card] };
            }), cards);
        }

        function prepareCards(cards) {
            for (var i = 0; i < cards.length; i++) {
                if (openCards) cards[i].setAttribute('open', '');
                else cards[i].removeAttribute('open');
            }
        }

        function maxScroll() {
            return nav ? Math.max(0, nav.scrollWidth - nav.clientWidth) : 0;
        }

        function updateArrows() {
            if (!navBox || !nav) return;
            var max = maxScroll();
            var overflow = max > 2;
            navBox.classList.toggle('has-overflow', overflow);
            if (leftArrow) leftArrow.disabled = !overflow || nav.scrollLeft <= 1;
            if (rightArrow) rightArrow.disabled = !overflow || nav.scrollLeft >= max - 1;
        }

        function setExpanded(expand) {
            isExpanded = !!expand;
            wrapper.classList.toggle('is-collapsed', !isExpanded);
            if (toggleBtn) {
                toggleBtn.setAttribute('title', isExpanded ? closeTitle : openTitle);
                toggleBtn.setAttribute('aria-label', isExpanded ? closeTitle : openTitle);
            }
        }

        function createArrow(side, isLeft, label) {
            var b = doc.createElement('button');
            b.type = 'button';
            b.className = prefix + '-tabs-arrow ' + side;
            b.setAttribute('aria-label', label);
            b.innerHTML = isLeft
                ? '<svg viewBox="0 0 24 24" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>'
                : '<svg viewBox="0 0 24 24" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>';
            b.addEventListener('click', function (e) {
                e.preventDefault();
                e.stopPropagation();
                var step = Math.max(80, nav.clientWidth * 0.7);
                var target = isLeft ? nav.scrollLeft - step : nav.scrollLeft + step;
                target = Math.max(0, Math.min(maxScroll(), target));
                if (nav.scrollTo) nav.scrollTo({ left: target, behavior: 'smooth' });
                else nav.scrollLeft = target;
            });
            return b;
        }

        function ensureBar() {
            if (bar) return;
            bar = doc.createElement('div');
            bar.className = prefix + '-tabs-bar';

            var titleWrap = doc.createElement('div');
            titleWrap.className = prefix + '-tabs-header-title';
            titleWrap.setAttribute('title', '点击展开/收起');
            var nameEl = doc.createElement('span');
            nameEl.className = prefix + '-tabs-name';
            nameEl.textContent = title;
            var countEl = doc.createElement('span');
            countEl.className = prefix + '-tabs-count';
            titleWrap.appendChild(nameEl);
            titleWrap.appendChild(countEl);
            titleWrap.addEventListener('click', function (e) {
                e.preventDefault();
                e.stopPropagation();
                setExpanded(!isExpanded);
            });
            bar.appendChild(titleWrap);

            var divider = doc.createElement('div');
            divider.className = prefix + '-tabs-divider';
            bar.appendChild(divider);

            navBox = doc.createElement('div');
            navBox.className = prefix + '-tabs-nav-box';
            nav = doc.createElement('div');
            nav.className = prefix + '-tabs-nav';
            leftArrow = createArrow('left', true, '向左滑动');
            rightArrow = createArrow('right', false, '向右滑动');
            navBox.appendChild(nav);
            navBox.appendChild(leftArrow);
            navBox.appendChild(rightArrow);
            bar.appendChild(navBox);

            toggleBtn = doc.createElement('button');
            toggleBtn.type = 'button';
            toggleBtn.className = prefix + '-tabs-toggle';
            toggleBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>';
            toggleBtn.addEventListener('click', function (e) {
                e.preventDefault();
                e.stopPropagation();
                setExpanded(!isExpanded);
            });
            bar.appendChild(toggleBtn);

            content.parentNode.insertBefore(bar, content);
            bindNav();
        }

        function destroyBar() {
            if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
            bar = navBox = nav = leftArrow = rightArrow = toggleBtn = null;
            buttons = [];
        }

        var drag = { active: false, startX: 0, startLeft: 0, moved: false };
        var suppressClick = false;

        function onWindowMove(e) {
            if (!drag.active || !drag.moved) return;
            if (e.cancelable) e.preventDefault();
            nav.scrollLeft = drag.startLeft - (e.clientX - drag.startX);
        }

        function endDrag() {
            win.removeEventListener('pointermove', onWindowMove, true);
            win.removeEventListener('pointerup', endDrag, true);
            win.removeEventListener('pointercancel', endDrag, true);
            if (!drag.active) return;
            drag.active = false;
            if (nav) nav.classList.remove('dragging');
            if (drag.moved) {
                suppressClick = true;
                win.setTimeout(function () { suppressClick = false; }, 200);
            }
            drag.moved = false;
            updateArrows();
        }

        function bindNav() {
            nav.addEventListener('scroll', updateArrows, { passive: true });

            nav.addEventListener('pointerdown', function (e) {
                if (e.pointerType !== 'mouse' || e.button !== 0) return;
                if (maxScroll() <= 0) return;
                drag.active = true;
                drag.moved = false;
                drag.startX = e.clientX;
                drag.startLeft = nav.scrollLeft;
            });

            nav.addEventListener('pointermove', function (e) {
                if (!drag.active) return;
                var dx = e.clientX - drag.startX;
                if (!drag.moved) {
                    if (Math.abs(dx) <= 5) return;
                    drag.moved = true;
                    nav.classList.add('dragging');
                    win.addEventListener('pointermove', onWindowMove, true);
                    win.addEventListener('pointerup', endDrag, true);
                    win.addEventListener('pointercancel', endDrag, true);
                }
                if (e.cancelable) e.preventDefault();
                nav.scrollLeft = drag.startLeft - dx;
            });

            nav.addEventListener('pointerup', function () {
                if (drag.moved) return;
                if (!drag.active) return;
                drag.active = false;
                updateArrows();
            });

            nav.addEventListener('pointercancel', function () {
                if (drag.moved) return;
                if (!drag.active) return;
                drag.active = false;
                nav.classList.remove('dragging');
                updateArrows();
            });

            nav.addEventListener('click', function (e) {
                if (!suppressClick) return;
                e.preventDefault();
                e.stopPropagation();
                suppressClick = false;
            }, true);

            nav.addEventListener('wheel', function (e) {
                if (maxScroll() <= 0) return;
                if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
                e.preventDefault();
                nav.scrollLeft += (e.deltaY || e.deltaX);
            }, { passive: false });
        }

        function apply(idx, list) {
            var gs = list || groups;
            if (!gs.length) return;
            if (idx >= gs.length) idx = gs.length - 1;
            if (idx < 0) idx = 0;
            activeIdx = idx;
            if (gs[idx]) activeKey = gs[idx].key;

            var visible = new Set(gs[idx].cards);
            var all = cardsOf();
            for (var i = 0; i < all.length; i++) {
                all[i].style.display = visible.has(all[i]) ? '' : 'none';
            }
            for (var j = 0; j < buttons.length; j++) {
                buttons[j].classList.toggle('active', j === idx);
            }
            updateArrows();
        }

        function renderButtons(list) {
            var gs = list || groups;
            if (!bar || !nav) return;
            while (buttons.length > gs.length) {
                var dead = buttons.pop();
                if (dead && dead.parentNode) dead.parentNode.removeChild(dead);
            }
            for (var i = 0; i < gs.length; i++) {
                if (!buttons[i]) {
                    (function (index) {
                        var btn = doc.createElement('button');
                        btn.type = 'button';
                        btn.className = prefix + '-tab-btn';
                        btn.addEventListener('click', function (e) {
                            e.preventDefault();
                            e.stopPropagation();
                            if (suppressClick) return;
                            if (clickActive && index === activeIdx) {
                                setExpanded(!isExpanded);
                            } else {
                                apply(index);
                                setExpanded(true);
                            }
                        });
                        buttons[index] = btn;
                        nav.appendChild(btn);
                    })(i);
                }
                buttons[i].textContent = gs[i].label;
                if (attrBool(wrapper, 'data-cc-tabs-tab-count', true)) {
                    var cnt = doc.createElement('span');
                    cnt.className = prefix + '-tab-btn-cnt';
                    cnt.textContent = String(gs[i].count == null ? gs[i].cards.length : gs[i].count);
                    buttons[i].appendChild(cnt);
                }
            }
            if (buttons.length > gs.length) {
                buttons.splice(gs.length).forEach(function (b) {
                    if (b && b.parentNode) b.parentNode.removeChild(b);
                });
            }
        }

        function stopObserve() {
            if (observer) {
                observer.disconnect();
                observer = null;
            }
            if (settleTimer) {
                win.clearTimeout(settleTimer);
                settleTimer = null;
            }
        }

        function build() {
            var cards = cardsOf();

            if (!enabled()) {
                stopObserve();
                destroyBar();
                wrapper.classList.remove('is-collapsed');
                for (var c = 0; c < cards.length; c++) cards[c].style.display = '';
                return true;
            }

            prepareCards(cards);
            ensureBar();

            groups = groupsOf(cards);
            renderButtons(groups);
            var cntEl = bar.querySelector('.' + prefix + '-tabs-count');
            if (cntEl) cntEl.textContent = showCount ? '(' + cards.length + ')' : '';

            var target = 0;
            if (activeKey) {
                for (var gi = 0; gi < groups.length; gi++) {
                    if (groups[gi].key === activeKey) { target = gi; break; }
                }
            }
            apply(target, groups);
            setExpanded(isExpanded);

            if (groups.length === 0) {
                observeEmpty();
                return false;
            }
            stopObserve();
            return true;
        }

        function observeEmpty() {
            if (observer || typeof win.MutationObserver !== 'function') return;
            observer = new win.MutationObserver(function () {
                if (settleTimer) win.clearTimeout(settleTimer);
                settleTimer = win.setTimeout(function () {
                    settleTimer = null;
                    if (build()) stopObserve();
                }, 100);
            });
            observer.observe(content, { childList: true, subtree: true });
            win.setTimeout(stopObserve, 8000);
        }

        /* 捕获阶段：点卡片内容空白处收起整栏（data-cc-tabs-blank 可关） */
        function onContentClickCapture(e) {
            if (blankMode !== 'panel') return;
            if (!enabled()) return;
            if (win.getSelection && win.getSelection().toString().trim() !== '') return;
            var el = e.target;
            var isInteractive = false;
            while (el && el !== content) {
                var tag = (el.tagName || '').toLowerCase();
                var cls = el.className || '';
                var isPointer = false;
                try { isPointer = win.getComputedStyle(el).cursor === 'pointer'; } catch (err) {}
                if (
                    ['button', 'a', 'input', 'textarea', 'summary', 'select', 'option'].indexOf(tag) !== -1 ||
                    el.getAttribute('onclick') ||
                    el.getAttribute('role') === 'button' ||
                    /btn|toggle|click|option|select/i.test(typeof cls === 'string' ? cls : '') ||
                    isPointer
                ) {
                    isInteractive = true;
                    break;
                }
                el = el.parentNode;
            }
            if (!isInteractive) {
                e.stopPropagation();
                setExpanded(false);
            }
        }

        content.addEventListener('click', onContentClickCapture, true);

        /* 整条页签栏空白/非交互处点击：双向收展；卡片内容区内的交互点击不在这里切面板 */
        wrapper.addEventListener('click', function (e) {
            if (!enabled()) return;
            if (win.getSelection && win.getSelection().toString().trim() !== '') return;
            if (content.contains(e.target)) return;

            var el = e.target;
            while (el && el !== wrapper) {
                var tag = (el.tagName || '').toLowerCase();
                var cls = el.className || '';
                if (
                    ['button', 'a', 'input', 'textarea'].indexOf(tag) !== -1 ||
                    el.getAttribute('role') === 'button' ||
                    new RegExp(prefix + '-tab-btn|' + prefix + '-tabs-arrow|' + prefix + '-tabs-toggle').test(typeof cls === 'string' ? cls : '')
                ) {
                    return;
                }
                el = el.parentNode;
            }
            e.preventDefault();
            setExpanded(!isExpanded);
        });

        var api = {
            refresh: function () { build(); updateArrows(); },
            applyEnabled: function () { build(); },
            setActive: function (idx) { apply(idx); setExpanded(true); },
            getActive: function () { return activeIdx; },
            updateArrows: updateArrows,
            destroy: function () {
                stopObserve();
                destroyBar();
            },
        };
        wrapper.__ccTabs = api;
        build();
        return api;
    }

    function scan(root) {
        var host = root || doc;
        if (!host || !host.querySelectorAll) return;
        var list = host.querySelectorAll('[data-cc-tabs]');
        for (var i = 0; i < list.length; i++) {
            if (!list[i].__ccTabs) {
                wrappers.push(list[i]);
                initWrapper(list[i]);
            }
        }
    }

    function applyAll() {
        for (var i = wrappers.length - 1; i >= 0; i--) {
            if (!wrappers[i].isConnected) { wrappers.splice(i, 1); continue; }
            if (wrappers[i].__ccTabs) wrappers[i].__ccTabs.applyEnabled();
        }
    }

    win.ccoreTabsScan = scan;
    win.ccoreTabsApplyAll = applyAll;
    win.__ccTabs = { scan: scan, applyAll: applyAll, wrappers: wrappers };

    if (!win.__ccTabsResizeBound) {
        win.__ccTabsResizeBound = true;
        win.addEventListener('resize', function () {
            for (var i = 0; i < wrappers.length; i++) {
                if (wrappers[i].__ccTabs) wrappers[i].__ccTabs.updateArrows();
            }
        });
    }

    scan(doc);
    return win.__ccTabs;
}

/**
 * iframe 注入用源码字符串（与折叠运行时同一套注入方式）。
 */
export const TAB_GROUP_SCRIPT = `(${installTabGroup.toString()})(window);\n`;

/**
 * 全局开关：主文档设置布尔值，同源 iframe 由 enabled() 回溯父窗口即时生效。
 * @param {boolean} enabled
 */
export function setTabGroupEnabled(enabled) {
    if (typeof window === 'undefined') return;
    window.ccoreTabGroupEnabled = Boolean(enabled);
    try {
        document.querySelectorAll('iframe').forEach((iframe) => {
            try {
                iframe.contentWindow?.ccoreTabsApplyAll?.();
            } catch (e) {
                // 跨域 iframe 忽略
            }
        });
    } catch (e) {
        // 忽略遍历异常
    }
}

/**
 * 启动入口：写入开关初值并在主文档安装（主文档没有页签容器时为空操作）。
 */
export function initTabGroup() {
    if (typeof window === 'undefined') return;
    window.ccoreTabGroupEnabled = configManager.isTabGroupEnabled();
    installTabGroup(window);
}
