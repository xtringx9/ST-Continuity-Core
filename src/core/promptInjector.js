/**
 * 提示词注入器（setExtensionPrompt 通道）
 *
 * 与「世界书 + 宏」是两条并行通道，逐宏二选一（extension_config.module.macroInject）：
 *  - mode='macro'     ：不在这里做任何事，交给世界书/预设里的 {{ccore_module_*}} 展开（默认）；
 *  - mode='extension' ：把同样的宏文本作为值写进 ST 的 extension_prompts，
 *                       由 ST 在组装提示词时展开（getExtensionPrompt 内部会走 substituteParams）。
 *
 * 值写的是「宏文本」而不是现算好的内容 → 不需要跟着聊天/楼层刷新，只在配置变更时同步一次；
 * 展开时机与位置由 ST 决定，天然与聊天记录同步。
 *
 * ⚠️ ST 1.18 的 setExtensionPrompt(key, value, position, depth, scan, role, filter) 没有 order 参数：
 *    extension_prompts 在取用时按 key 字母序排序（Object.keys().sort()），因此 order 只能编码进 key。
 *    本模块统一用 `ccore_mi_{order 零填充4位}_{条目名}[_{楼层}]` 作为 key。
 */

import { getContext } from '../../../../../extensions.js';
import configManager, { DEFAULT_MACRO_INJECT_ENTRIES } from '../singleton/configManager.js';
import { debugLog, errorLog, infoLog } from '../utils/logger.js';
import { applyWorldBookDetach } from '../utils/worldBookUtils.js';
import { getRegisteredRecentFloors } from './macro/registry.js';

/** 注入点 key 前缀（只用于识别/清理本扩展写入的项） */
const KEY_PREFIX = 'ccore_mi_';

/** 配置变更事件（configManager.setMacroInjectConfig 广播） */
const CHANGE_EVENT = 'ccore-macro-inject-changed';

/**
 * 每个条目对应的宏名。
 * perFloor 会展开成多个注入点（每个出现在偶数/奇数楼层族的倒数楼层各一条），depth 由楼层索引决定。
 */
const ENTRY_MACROS = {
    prompt: () => [{ macro: '{{ccore_module_prompt}}' }],
    order: () => [{ macro: '{{ccore_module_order}}' }],
    guide: () => [{ macro: '{{ccore_module_guide}}' }],
    data: () => [{ macro: '{{ccore_module_data}}' }],
    perFloor: () => {
        // 只按本次启动实际注册过的编号生成，避免指向不存在的宏（宏原文会漏进提示词）
        return getRegisteredRecentFloors()
            .map(i => ({ macro: `{{ccore_module_data_diff_recent_${i}}}`, depth: i }));
    },
};

/** 清掉本扩展上次写入的所有注入点 */
function clearInjection(context) {
    const prompts = context?.extensionPrompts;
    if (!prompts) return;
    for (const key of Object.keys(prompts)) {
        if (key.startsWith(KEY_PREFIX)) delete prompts[key];
    }
}

/**
 * 按当前配置同步注入点（幂等：先清自己的 key 再按需重建）。
 * @returns {number} 实际写入的注入点数量
 */
export function syncMacroInjection() {
    try {
        const context = getContext();
        if (!context?.extensionPrompts || typeof context.setExtensionPrompt !== 'function') {
            debugLog('提示词注入器: 当前 ST 版本不提供 setExtensionPrompt，跳过');
            return 0;
        }

        clearInjection(context);

        if (!configManager.isExtensionEnabled()) {
            debugLog('提示词注入器: 扩展未启用，已清空注入点');
            return 0;
        }

        const cfg = configManager.getMacroInjectConfig();
        // 总开关：只有「自动注入」模式才写注入点，否则保持世界书宏行为（一个都不写）
        if (cfg.injectMode !== 'extension') {
            debugLog('提示词注入器: 当前为世界书宏模式，不写注入点');
            return 0;
        }

        let count = 0;
        for (const name of Object.keys(DEFAULT_MACRO_INJECT_ENTRIES)) {
            const entry = cfg.entries?.[name];
            if (!entry?.enabled) continue;

            for (const item of ENTRY_MACROS[name]()) {
                const depth = item.depth !== undefined ? item.depth : entry.depth;
                const key = `${KEY_PREFIX}${String(entry.order).padStart(4, '0')}_${name}`
                    + (item.depth !== undefined ? `_${item.depth}` : '');
                context.setExtensionPrompt(key, item.macro, entry.position, depth, entry.scan, entry.role);
                count++;
            }
        }

        infoLog(`提示词注入器: 已同步 ${count} 个注入点`);
        return count;
    } catch (error) {
        errorLog('提示词注入器: 同步注入点失败', error);
        return 0;
    }
}

/**
 * 应用整份宏注入配置：注入点同步 + 世界书摘除（摘除行为跟随总开关）。
 * @returns {number} 实际写入的注入点数量
 */
export function applyMacroInjectConfig() {
    const count = syncMacroInjection();
    try {
        // 切到自动注入才摘除 [CCore]；切回世界书宏自动加回
        applyWorldBookDetach(configManager.getMacroInjectConfig().injectMode === 'extension');
    } catch (error) {
        errorLog('提示词注入器: 应用世界书摘除开关失败', error);
    }
    return count;
}

/**
 * 初始化注入器：启动时只同步注入点 + 监听配置变更。
 * ⚠️ 启动时不碰世界书：摘除/加回只由用户切换「注入方式」时触发，
 *    否则每次刷新都会去动全局世界书列表。
 */
export function initPromptInjector() {
    try {
        document.addEventListener(CHANGE_EVENT, () => applyMacroInjectConfig());
        syncMacroInjection();
        debugLog('提示词注入器: 初始化完成');
    } catch (error) {
        errorLog('提示词注入器: 初始化失败', error);
    }
}
