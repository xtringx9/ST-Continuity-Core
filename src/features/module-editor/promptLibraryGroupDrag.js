// 提示词组列表拖拽排序的位置换算（纯数组操作，便于复用/测试）
/**
 * @param {Array} groups 原数组（就地修改）
 * @param {number} srcIdx 被拖拽项下标
 * @param {number} targetIdx 目标项下标
 * @param {boolean} after 是否放在目标项之后
 */
export function arrangeGroupOrder(groups, srcIdx, targetIdx, after) {
    if (!Array.isArray(groups)) return;
    if (srcIdx < 0 || srcIdx >= groups.length || targetIdx < 0 || targetIdx >= groups.length) return;
    if (srcIdx === targetIdx) return;
    const [moved] = groups.splice(srcIdx, 1);
    let insertAt = after ? targetIdx + 1 : targetIdx;
    if (srcIdx < insertAt) insertAt--;
    insertAt = Math.max(0, Math.min(insertAt, groups.length));
    groups.splice(insertAt, 0, moved);
}
