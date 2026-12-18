// src/services/image/imagePipelineWindowCore.js
// 零 ST 依赖的 Pipeline 可见楼层窗口计算（供文生图等按最近 N 层裁剪上下文使用）。

/**
 * 计算 pipeline 组装时仅保留最近 N 层正文后的隐藏索引集合
 * @param {Array<Object>} messages chat 消息数组
 * @param {number} truncateToMesId 目标楼层索引
 * @param {number} recentFloors 保留楼层数（<=0 表示不裁剪，按原有逻辑处理；>=1 保留目标层及前 N-1 个非隐藏楼层）
 * @returns {{
 *   bounded: boolean,
 *   keepIndices: number[],
 *   hideBeforeIndices: number[],
 *   hideAfterStart: number|null,
 *   lastUserSearchUpper: number,
 *   forceFallbackPush: boolean,
 * }}
 */
export function computePipelineVisibleFloorWindow(messages, truncateToMesId, recentFloors = 0) {
    const rawLimit = Number(recentFloors);
    if (!Number.isFinite(rawLimit) || rawLimit <= 0) {
        return {
            bounded: false,
            keepIndices: [],
            hideBeforeIndices: [],
            hideAfterStart: null,
            lastUserSearchUpper: typeof truncateToMesId === 'number' && Number.isFinite(truncateToMesId) ? truncateToMesId : -1,
            forceFallbackPush: false,
        };
    }

    if (!Array.isArray(messages) || messages.length === 0) {
        return {
            bounded: false,
            keepIndices: [],
            hideBeforeIndices: [],
            hideAfterStart: null,
            lastUserSearchUpper: -1,
            forceFallbackPush: false,
        };
    }

    const rawTarget = Number(truncateToMesId);
    if (!Number.isFinite(rawTarget) || rawTarget < 0) {
        return {
            bounded: false,
            keepIndices: [],
            hideBeforeIndices: [],
            hideAfterStart: null,
            lastUserSearchUpper: -1,
            forceFallbackPush: false,
        };
    }

    const count = Math.max(1, Math.trunc(rawLimit));
    const clampedTarget = Math.max(0, Math.min(Math.trunc(rawTarget), messages.length - 1));
    const keepSet = new Set();

    if (messages[clampedTarget]) {
        keepSet.add(clampedTarget);
    }

    for (let i = clampedTarget - 1; i >= 0 && keepSet.size < count; i--) {
        const msg = messages[i];
        if (!msg || msg.is_system) continue;
        keepSet.add(i);
    }

    const hideBeforeIndices = [];
    for (let i = 0; i < clampedTarget; i++) {
        if (!messages[i]) continue;
        if (!keepSet.has(i)) {
            hideBeforeIndices.push(i);
        }
    }

    const keepIndices = [...keepSet].sort((a, b) => a - b);
    const targetMsg = messages[clampedTarget];
    const targetIsUser = targetMsg ? (Boolean(targetMsg.is_user) || targetMsg.role === 'user') : false;

    return {
        bounded: true,
        keepIndices,
        hideBeforeIndices,
        hideAfterStart: clampedTarget + 1,
        lastUserSearchUpper: clampedTarget,
        // 非 user 目标层：绝不把 truncateToMesId+1 放入窗口，也绝不替换窗口中更早的 user 楼层
        forceFallbackPush: !targetIsUser,
    };
}
