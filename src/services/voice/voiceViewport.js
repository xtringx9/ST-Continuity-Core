// src/services/voice/voiceViewport.js
// 配音连播的「视口门控」探针：以句末内联胶囊与滚动容器 rect 相交判定可见性。
// 与渲染器同源使用 data-ccore-voice-card="slot" + data-slot-id 定位胶囊（每次现查，不缓存节点）。

import { VOICE_CARD_ATTR } from '../image/paragraphAnchor.js';

/**
 * 判定元素 rect 是否与视口 rect 在垂直方向相交（至少 1px 进入视口即视为可见）。
 * @param {{top:number,bottom:number,width:number,height:number}|null} r 元素 rect
 * @param {{top:number,bottom:number,width:number,height:number}|null} c 视口 rect
 * @returns {boolean}
 */
export function rectsIntersectY(r, c) {
    return Boolean(
        r && c
        && Number(c.width) > 0 && Number(c.height) > 0
        && Number(r.width) >= 0 && Number(r.height) >= 0
        && Number(r.bottom) > Number(c.top)
        && Number(r.top) < Number(c.bottom),
    );
}

/**
 * 通用视口探针。
 * @param {Object} opts
 * @param {() => Element|null} opts.containerElProvider 滚动容器（视口）
 * @param {(slotId: string) => Element|null} opts.slotElementProvider 槽位胶囊元素
 * @param {string[]} opts.slotIds 按阅读顺序排列的槽位 id
 * @param {(cb: Function) => Function} [opts.onChange] 订阅滚动/尺寸变化，返回取消订阅
 */
export function createViewportProbe({ containerElProvider, slotElementProvider, slotIds = [], onChange }) {
    const ids = Array.isArray(slotIds) ? slotIds : [];

    function containerRect() {
        const c = containerElProvider?.();
        return c ? c.getBoundingClientRect() : null;
    }

    return {
        /** 视口探针是否可用：容器可见且至少一个槽位胶囊已渲染 */
        canProbe() {
            const c = containerRect();
            if (!c || Number(c.width) <= 0 || Number(c.height) <= 0) return false;
            return ids.some(id => slotElementProvider?.(id));
        },
        /** 返回 [fromIndex, end) 范围内第一个可见槽位下标；无则 -1 */
        findFirstVisibleIndex(fromIndex = 0) {
            const c = containerRect();
            if (!c || Number(c.width) <= 0 || Number(c.height) <= 0) return -1;
            const start = Math.max(0, Number(fromIndex) || 0);
            for (let i = start; i < ids.length; i++) {
                const el = slotElementProvider?.(ids[i]);
                if (!el) continue;
                if (rectsIntersectY(el.getBoundingClientRect(), c)) return i;
            }
            return -1;
        },
        /** 指定下标槽位胶囊是否在视口内可见 */
        isVisible(index = 0) {
            const c = containerRect();
            if (!c || Number(c.width) <= 0 || Number(c.height) <= 0) return false;
            const i = Math.max(0, Number(index) || 0);
            if (i >= ids.length) return false;
            const el = slotElementProvider?.(ids[i]);
            if (!el) return false;
            return rectsIntersectY(el.getBoundingClientRect(), c);
        },
        onChange: typeof onChange === 'function' ? onChange : () => () => {},
    };
}

/**
 * 订阅滚动容器变化（scroll + resize + 尺寸变化），rAF 节流，返回取消订阅。
 * @param {Element|null} container
 * @param {Window|null} win
 * @param {Function} cb
 * @returns {Function}
 */
function subscribeContainerChanges(container, win, cb) {
    if (!container || !win) return () => {};
    let rafId = null;
    const tick = () => {
        if (rafId !== null) return;
        rafId = win.requestAnimationFrame(() => {
            rafId = null;
            cb();
        });
    };
    const ro = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(tick) : null;
    container.addEventListener('scroll', tick, { passive: true });
    win.addEventListener('resize', tick);
    if (ro) ro.observe(container);
    return () => {
        container.removeEventListener('scroll', tick);
        win.removeEventListener('resize', tick);
        if (ro) ro.disconnect();
    };
}

/**
 * 正文（主聊天 #chat）视口探针。
 * @param {Object} opts
 * @param {number} opts.mesId
 * @param {string[]} [opts.slotIds]
 */
export function createMainFloorViewportProbe({ mesId, slotIds = [] }) {
    const chatEl = () => (typeof document !== 'undefined' ? document.getElementById('chat') : null);
    const slotEl = (slotId) => {
        if (typeof document === 'undefined') return null;
        const rootSel = `#chat .mes[mesid="${CSS.escape(String(mesId))}"]`;
        return document.querySelector(`${rootSel} [${VOICE_CARD_ATTR}="slot"][data-slot-id="${CSS.escape(String(slotId))}"]`);
    };
    const onChange = (cb) => {
        const c = chatEl();
        const win = c?.ownerDocument?.defaultView || (typeof window !== 'undefined' ? window : null);
        return subscribeContainerChanges(c, win, cb);
    };
    return createViewportProbe({ containerElProvider: chatEl, slotElementProvider: slotEl, slotIds, onChange });
}

/**
 * 番外（图文阅读器 iframe）视口探针。
 * @param {Object} opts
 * @param {Document} [opts.targetDoc] iframe 文档
 * @param {Element} [opts.containerEl] 番外滚动容器（#extras-reader-body）
 * @param {string[]} [opts.slotIds]
 */
export function createExtraViewportProbe({ targetDoc = null, containerEl = null, slotIds = [] }) {
    const container = () => containerEl || null;
    const slotEl = (slotId) => {
        const root = containerEl;
        return root
            ? root.querySelector(`[${VOICE_CARD_ATTR}="slot"][data-slot-id="${CSS.escape(String(slotId))}"]`)
            : null;
    };
    const onChange = (cb) => {
        const c = container();
        const win = c?.ownerDocument?.defaultView || targetDoc?.defaultView || null;
        return subscribeContainerChanges(c, win, cb);
    };
    return createViewportProbe({ containerElProvider: container, slotElementProvider: slotEl, slotIds, onChange });
}
