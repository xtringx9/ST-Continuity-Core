// src/features/chat-reader/progress.js
// 顶栏底部极简进度条：加载聊天列表 / 聊天文件时显示。
// 两种模式：
//   - 手动：progressSet(0~1) 表示真实进度（聊天文件按 Content-Length 流式统计字节）
//   - 自动：progressStart({ auto: true }) 用于得不到总进度的接口（聊天列表），
//     按时间缓慢逼近 90%，结束时由 progressDone 补满。
// 用计数支持并发：所有任务结束才收起。

let root = null;
let bar = null;
let pending = 0;
let ratio = 0;
let showTimer = null;
let hideTimer = null;
let autoTimer = null;

function applyWidth() {
    if (bar) bar.style.width = `${Math.round(ratio * 1000) / 10}%`;
}

function activate() {
    showTimer = null;
    root?.classList.add('active');
}

function stopAuto() {
    if (autoTimer) {
        clearInterval(autoTimer);
        autoTimer = null;
    }
}

function startAuto() {
    if (autoTimer) return;
    autoTimer = setInterval(() => {
        if (ratio < 0.9) {
            ratio = Math.min(0.9, ratio + (0.9 - ratio) * 0.08 + 0.005);
            applyWidth();
        }
    }, 200);
}

/**
 * 绑定进度条 DOM（initChatReader 调用一次）。
 * @param {Document} doc
 */
export function initProgressBar(doc) {
    root = doc?.getElementById('app-progress') || null;
    bar = doc?.getElementById('app-progress-bar') || null;
}

/**
 * 开始一个加载任务（可并发调用）。
 * @param {{ delay?: number, auto?: boolean }} [options]
 *   delay：延迟出现的毫秒数（默认 120，快速操作不闪；传 0 立即显示）
 *   auto：无真实进度时自动缓慢推进
 */
export function progressStart(options = {}) {
    if (!root) return;
    const { delay = 120, auto = false } = options;
    pending += 1;
    clearTimeout(hideTimer);
    clearTimeout(showTimer);
    if (pending === 1) {
        ratio = 0;
        applyWidth();
    }
    if (auto) startAuto();
    if (root.classList.contains('active')) return;
    if (delay <= 0) {
        activate();
    } else {
        showTimer = setTimeout(activate, delay);
    }
}

/**
 * 设置真实进度（0~1）。只增不减，最大到 95%，剩余 5% 由 progressDone 补满。
 * @param {number} value
 */
export function progressSet(value) {
    if (!root || !Number.isFinite(value)) return;
    const next = Math.max(0, Math.min(0.95, value));
    if (next <= ratio) return;
    ratio = next;
    applyWidth();
}

/**
 * 拿不到真实总量时（如响应被 gzip 压缩、无 Content-Length），
 * 让当前任务的进度条按时间缓慢推进，避免停在 0 看起来像没反应。
 */
export function progressAuto() {
    if (!root || pending === 0) return;
    startAuto();
}

/** 结束一个加载任务（与 progressStart 成对调用）。 */
export function progressDone() {
    pending = Math.max(0, pending - 1);
    if (!root || pending > 0) return;
    clearTimeout(showTimer);
    showTimer = null;
    stopAuto();
    if (!root.classList.contains('active')) {
        // 没来得及显示（比 delay 还快）：直接复位，不闪现
        ratio = 0;
        applyWidth();
        return;
    }
    ratio = 1;
    applyWidth();
    hideTimer = setTimeout(() => {
        root.classList.remove('active');
        ratio = 0;
        applyWidth();
    }, 260);
}
