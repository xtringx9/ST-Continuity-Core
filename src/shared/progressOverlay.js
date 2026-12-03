// 模块处理进度提示（A0+ 粗阶段）
//
// 复用 shared/Toast 的常驻进度 toast（不自动消失、不响应点击）。
// 设计约束：模块管线 runModulePipeline 全同步，主线程阻塞期间无法更新 DOM。
// 因此只在任务开始前让出 1~2 帧把 toast 画出来，之后完全依赖 CSS 合成层动画：
//   - 旋转图标 / 不确定进度条：transform 动画（合成线程执行，主线程冻结时照常推进）
//   - 粗阶段文字：CSS animation-delay 按时间轴切换「提取中 → 处理中 → 渲染中」
// 全程无 onProgress 回调、无分片，除首帧外零额外计算。
// 后台标签页 rAF 不触发 → 用 timeout 兜底，避免任务被无限挂起。

import { showProgressToast } from './Toast.js';
import { translate } from '../../../../../i18n.js';

let activeCount = 0;
/** @type {null | { close: () => void, reset: () => void }} */
let toastHandle = null;
let lingerTimer = null;

/** 一段任务结束后 toast 的保留时间（ms）：同一 burst 的连续任务合并到一个 toast，避免闪烁 */
const LINGER_MS = 400;

function openToast() {
    return showProgressToast([
        translate('ccore_progress_stage_extract'),
        translate('ccore_progress_stage_process'),
        translate('ccore_progress_stage_render'),
    ]);
}

/**
 * 等待一次真实绘制（双 rAF）。后台标签页 rAF 暂停，用 timeout 兜底。
 * @returns {Promise<void>}
 */
function nextPaint() {
    return new Promise(resolve => {
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            resolve();
        };
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => requestAnimationFrame(finish));
        }
        setTimeout(finish, 120);
    });
}

/**
 * 包住一段同步重活：先画出进度 toast，再执行。
 * 并发调用用计数器合并，全部结束后才关闭 toast。
 * @param {Function} fn 同步或异步任务
 * @returns {Promise<*>} fn 的返回值
 */
export async function withProgress(fn) {
    if (lingerTimer !== null) {
        clearTimeout(lingerTimer);
        lingerTimer = null;
    }
    if (!toastHandle) {
        toastHandle = openToast();
    } else {
        // 同一 burst 的后续任务：阶段文案重置回「提取中」，但 toast 不重建、不重新淡入
        toastHandle.reset();
    }
    activeCount++;
    try {
        await nextPaint();
        return await fn();
    } finally {
        activeCount = Math.max(0, activeCount - 1);
        if (activeCount === 0 && toastHandle) {
            lingerTimer = setTimeout(() => {
                lingerTimer = null;
                if (activeCount === 0 && toastHandle) {
                    toastHandle.close();
                    toastHandle = null;
                }
            }, LINGER_MS);
        }
    }
}
