// 模块处理进度提示
//
// 复用 shared/Toast 的常驻进度 toast（不自动消失、不响应点击）。
// 设计约束：模块管线 runModulePipeline 全同步，主线程阻塞期间无法更新 DOM。
// 因此只在任务开始前让出 1~2 帧把 toast 画出来，之后完全依赖 CSS 合成层动画
// （不确定进度条 transform 动画，主线程冻结时照常推进）。
// 全程无 onProgress 回调、无分片，除首帧外零额外计算。
// 并发调用用计数器合并；全部结束立即关闭，不做 linger、不宣称具体阶段。

import { showProgressToast } from './Toast.js';
import { translate } from '../../../../../i18n.js';

let activeCount = 0;
/** @type {null | (() => void)} */
let closeToast = null;
/** @type {null | ((text: string) => void)} */
let labelUpdater = null;

/**
 * 等待一次真实绘制（双 rAF）。后台标签页 rAF 暂停，用 timeout 兜底。
 * @returns {Promise<void>}
 */
export function nextPaint() {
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
 * 更新当前进度 toast 的文案（无 toast 时忽略）。
 * @param {string} label
 */
export function setProgressLabel(label) {
    if (labelUpdater && label) labelUpdater(label);
}

/**
 * 包住一段同步重活：先画出进度 toast，再执行。
 * @param {Function} fn 同步或异步任务
 * @param {string} [label] 初始文案；不传时用默认「CCore处理中」
 * @returns {Promise<*>} fn 的返回值
 */
export async function withProgress(fn, label) {
    if (activeCount === 0) {
        closeToast = showProgressToast(label || translate('ccore_progress_processing'));
        labelUpdater = typeof closeToast.update === 'function' ? closeToast.update : null;
    } else if (label) {
        setProgressLabel(label);
    }
    activeCount++;
    try {
        await nextPaint();
        return await fn();
    } finally {
        activeCount = Math.max(0, activeCount - 1);
        if (activeCount === 0 && closeToast) {
            closeToast();
            closeToast = null;
            labelUpdater = null;
        }
    }
}
