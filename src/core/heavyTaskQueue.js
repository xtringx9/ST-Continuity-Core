// heavyTaskQueue.js
// 聊天加载后的重活串行调度器。
//
// 背景：CHAT_CHANGED 里「缓存预热 / 消息底部渲染 / 正文内渲染」都是一次性同步长任务，
// 手机端连续三个长任务容易被浏览器判定卡死。这里把它们排成串行队列：
//   - 每步之间 yield 主线程，避免连续长任务
//   - 每步开始前先让标签画出来（nextPaint），toast 上能看到当前步骤
//   - 切聊天（epoch 变化）后，未开始的步骤直接丢弃；正在跑的同步步骤跑完即停
//
// 注意：正在执行的同步函数无法真正中断，epoch 只在步骤边界生效。

import { withProgress, setProgressLabel, nextPaint } from '../shared/progressOverlay.js';
import { debugLog, errorLog } from '../utils/logger.js';

/** 当前聊天加载批次；CHAT_CHANGED 时自增，使旧队列失效 */
let chatEpoch = 0;

/** 待执行的队列（同一时刻只保留最新批次） */
let pendingJob = null;
/** 是否正在跑队列 */
let running = false;

/** 让出主线程一轮。MessageChannel 比 setTimeout(0) 更及时，且不受嵌套定时器钳制。 */
export function yieldToMain() {
    return new Promise(resolve => {
        if (typeof MessageChannel === 'function') {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => {
                channel.port1.close?.();
                resolve();
            };
            channel.port2.postMessage(0);
        } else {
            setTimeout(resolve, 0);
        }
    });
}

/**
 * 开启新聊天批次：旧队列的未执行步骤全部作废。
 */
export function beginChatEpoch() {
    chatEpoch++;
}

/**
 * 排入一组重活（串行执行，后到的批次会替换掉尚未开始执行的旧批次）。
 * @param {{label?: string, run: Function}[]} steps
 */
export function runChatLoadTasks(steps) {
    const validSteps = (steps || []).filter(step => step && typeof step.run === 'function');
    if (validSteps.length === 0) return;
    pendingJob = { epoch: chatEpoch, steps: validSteps };
    if (running) {
        debugLog('[HeavyTask] 已有队列在跑，新批次排队等待');
        return;
    }
    void drain();
}

async function drain() {
    running = true;
    try {
        while (pendingJob) {
            const job = pendingJob;
            pendingJob = null;
            if (job.epoch !== chatEpoch) {
                debugLog('[HeavyTask] 批次已过期，跳过');
                continue;
            }

            await withProgress(async () => {
                const steps = job.steps.slice();
                while (steps.length > 0) {
                    if (job.epoch !== chatEpoch) {
                        debugLog('[HeavyTask] 聊天已切换，中止剩余步骤');
                        return;
                    }
                    const step = steps.shift();
                    if (step.label) setProgressLabel(step.label);
                    // 让标签真正画出来，再开始同步重活
                    await nextPaint();
                    if (job.epoch !== chatEpoch) return;
                    try {
                        await step.run();
                    } catch (e) {
                        errorLog('[HeavyTask] 步骤执行失败:', step.label || '', e);
                    }
                    if (steps.length > 0) await yieldToMain();
                }
            }, job.steps[0]?.label);
        }
    } finally {
        running = false;
    }
}
