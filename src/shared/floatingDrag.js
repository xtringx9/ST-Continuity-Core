// floatingDrag.js
// 悬浮按钮通用拖拽 + 页边锚定定位。
//
// 位置以「离最近两条页边的距离」存储，而不是绝对 left/top：
//   { ax: 'left'|'right', dx: 90, ay: 'top'|'bottom', dy: 40 }
// 这样缩放窗口/横竖屏切换时，按钮仍然保持贴边距离，而不是钉在旧像素坐标上。
//
// 用法：
//   const restored = restoreFloatingPosition(el, 'memo-ball'); // 有保存位置就恢复（并清掉 right/bottom）
//   if (!restored) 采用默认定位（right/bottom 等）
//   makeDraggable(el, 'memo-ball');
//   窗口 resize 时再调用 restoreFloatingPosition(el, key) 重新按锚点计算。
//
// 说明：
// - 拖拽结束后浏览器仍会派发一次 click，这里用 window 捕获阶段 once 吞掉，避免误触菜单/面板；
// - 元素需自行设置 touch-action: none，否则触摸拖拽会先触发页面滚动。

const KEY_PREFIX = 'ccore_float_pos::';
const DRAG_THRESHOLD = 3; // 超过该像素位移才算拖拽，不算点击

function readPosition(key) {
    try {
        const raw = localStorage.getItem(KEY_PREFIX + key);
        const parsed = raw ? JSON.parse(raw) : null;
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

function writePosition(key, pos) {
    try {
        localStorage.setItem(KEY_PREFIX + key, JSON.stringify(pos));
    } catch {
        // localStorage 不可用时仅丢失位置记忆
    }
}

/**
 * 把坐标夹在视口内（留 2px 边距，避免贴边后被裁掉一半）
 * @param {HTMLElement} el
 * @param {number} left
 * @param {number} top
 * @returns {{ left: number, top: number }}
 */
export function clampFloatingPosition(el, left, top) {
    const w = el?.offsetWidth || 30;
    const h = el?.offsetHeight || 30;
    const maxLeft = Math.max(2, window.innerWidth - w - 2);
    const maxTop = Math.max(2, window.innerHeight - h - 2);
    return {
        left: Math.min(Math.max(2, left), maxLeft),
        top: Math.min(Math.max(2, top), maxTop),
    };
}

/** 根据元素当前几何位置生成页边锚点 */
function anchorFromRect(rect) {
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const ax = centerX < window.innerWidth / 2 ? 'left' : 'right';
    const ay = centerY < window.innerHeight / 2 ? 'top' : 'bottom';
    return {
        ax,
        dx: ax === 'left' ? rect.left : window.innerWidth - rect.right,
        ay,
        dy: ay === 'top' ? rect.top : window.innerHeight - rect.bottom,
    };
}

/** 把锚点换算成实际 left/top（并夹在视口内） */
function resolveAnchor(el, pos) {
    const w = el?.offsetWidth || 30;
    const h = el?.offsetHeight || 30;
    const ax = pos.ax === 'left' || pos.ax === 'right' ? pos.ax : null;
    const ay = pos.ay === 'top' || pos.ay === 'bottom' ? pos.ay : null;

    // 兼容旧格式 { left, top }
    if (!ax && !ay) {
        const left = Number(pos.left);
        const top = Number(pos.top);
        if (!Number.isFinite(left) || !Number.isFinite(top)) return null;
        return clampFloatingPosition(el, left, top);
    }

    const dx = Number(pos.dx) || 0;
    const dy = Number(pos.dy) || 0;
    const left = ax === 'right' ? window.innerWidth - w - dx : dx;
    const top = ay === 'bottom' ? window.innerHeight - h - dy : dy;
    return clampFloatingPosition(el, left, top);
}

/**
 * 按保存的锚点重新摆放元素（窗口缩放/旋转时调用同样有效）。
 * @param {HTMLElement} el
 * @param {string} key
 * @returns {boolean} 是否有可用的保存位置
 */
export function applyFloatingPosition(el, key) {
    const pos = readPosition(key);
    if (!pos) return false;
    const resolved = resolveAnchor(el, pos);
    if (!resolved) return false;
    el.style.left = `${resolved.left}px`;
    el.style.top = `${resolved.top}px`;
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    return true;
}

/**
 * 把元素当前几何位置换算成页边锚点并保存（默认定位后也可调用，让 resize 走锚点逻辑）。
 * @param {HTMLElement} el
 * @param {string} key
 */
export function rememberFloatingPosition(el, key) {
    const rect = el?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    writePosition(key, anchorFromRect(rect));
}

/**
 * 保持在 body 最后一个子节点：同 z-index 时按 DOM 顺序决定层级，
 * 别的脚本/面板往 body 末尾追加元素后会盖住悬浮按钮，这里在下一帧挪回末尾。
 * @param {HTMLElement} el
 */
export function keepFloatingOnTop(el) {
    if (!el || el.dataset.ccoreKeepTop === '1') return;
    el.dataset.ccoreKeepTop = '1';
    let raf = 0;
    const schedule = () => {
        if (raf) return;
        raf = requestAnimationFrame(() => {
            raf = 0;
            if (!el.isConnected || el.__ccoreDragging) return;
            if (el.parentNode !== document.body || document.body.lastElementChild !== el) {
                document.body.appendChild(el);
            }
        });
    };
    new MutationObserver(schedule).observe(document.body, { childList: true });
    schedule();
}

/**
 * 让元素可拖拽，松手后按「离最近页边距离」记住位置。
 * @param {HTMLElement} el
 * @param {string} key 位置存储键（同一键在不同聊天/页面共享）
 * @param {{ onDrag?: (el: HTMLElement) => void }} [options] onDrag：拖动过程中回调（用于联动菜单等）
 */
export function makeDraggable(el, key, { onDrag } = {}) {
    if (!el || el.dataset.ccoreDraggable === '1') return;
    el.dataset.ccoreDraggable = '1';
    // 按钮含文本（如 "Cc"）时，拖动会变成选择文字：禁用选中
    el.style.userSelect = 'none';
    el.style.webkitUserSelect = 'none';

    el.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return; // 仅左键/触摸
        const rect = el.getBoundingClientRect();
        const startX = event.clientX;
        const startY = event.clientY;
        let moved = false;

        const onMove = (e) => {
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
            moved = true;
            el.__ccoreDragging = true; // 拖动中不被 keepFloatingOnTop 挪动
            e.preventDefault(); // 阻止浏览器在同一次拖动中起选
            const pos = clampFloatingPosition(el, rect.left + dx, rect.top + dy);
            el.style.left = `${pos.left}px`;
            el.style.top = `${pos.top}px`;
            el.style.right = 'auto';
            el.style.bottom = 'auto';
            try {
                onDrag?.(el);
            } catch {
                // 联动失败不影响拖拽本身
            }
        };

        const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            el.__ccoreDragging = false;
            if (!moved) return;
            writePosition(key, anchorFromRect(el.getBoundingClientRect()));
            // 吞掉拖拽结束后紧随其后的 click（捕获阶段先于元素自身的 click 监听器）
            const swallow = (ev) => {
                ev.stopPropagation();
                ev.preventDefault();
            };
            window.addEventListener('click', swallow, { capture: true, once: true });
            setTimeout(() => window.removeEventListener('click', swallow, true), 300);
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
    });
}
