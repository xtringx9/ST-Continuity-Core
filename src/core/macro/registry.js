/**
 * 宏注册表 —— 扁平宏的取值实现 + 双轨注册（只管「宏名 → 处理函数」）
 *
 * 分层：
 *  - 本文件：扁平宏取值 + 注册（新引擎 ctx.macros.register / 老引擎 context.registerMacro）
 *  - namespace.js：带参命名空间宏 {{ccore_module::…}} / {{ccore_generator::…}} 的语法解析
 *  - resolvers.js：取数解析器实现（模块数据 / 生成内容 / 番外引用），注入给 variableReplacer
 *  - utils/variableReplacer.js：文本级预展开编排（expandPrompts）
 *
 * 扁平兼容层（世界书 / 预设用）：
 *   ccore_module_prompt / _order / _guide / _data / ccore_module_data_diff_recent_{1,3,5…}
 *   旧名 CONTINUITY_PROMPT / CONTINUITY_ORDER / CONTINUITY_USAGE_GUIDE /
 *   CONTINUITY_MODULE_DATA / CONTINUITY_MSG_MODULE_N 全部保留为别名。
 */

import configManager from '../../singleton/configManager.js';
import { debugLog, errorLog, infoLog } from '../../utils/logger.js';
import {
    generateSingleChatModuleData,
    generateModuleDataPrompt,
    generateModuleOrderPrompt,
    generateUsageGuide,
    generateFormalPrompt,
} from '../../modules/promptGenerator.js';
import { getContext } from '../../../../../../extensions.js';
// 命名空间宏（带参）：注册与自注册预展开解析器都在 namespace.js
import { registerNamespaceMacros } from './namespace.js';

/** 宏类别（新引擎文档/自动补全分组） */
const MACRO_CATEGORY = 'continuity';

/**
 * 获取完整的连续性提示词
 * 返回所有模块的格式化提示词内容
 * @returns {string} 完整的提示词内容
 */
export function getContinuityPrompt() {
    try {
        if (!configManager.isExtensionEnabled()) {
            debugLog("[Macro]宏管理器: 扩展未启用，返回空提示词");
            return "";
        }

        // 生成正式提示词
        const prompt = generateFormalPrompt();

        debugLog("[Macro]宏管理器: 成功生成并替换变量后的连续性提示词");
        return prompt;
    } catch (error) {
        errorLog("[Macro]宏管理器: 获取连续性提示词失败", error);
        return "";
    }
}

/**
 * 获取模块配置数据（JSON格式）
 * 返回所有模块的配置数据，便于其他插件使用
 *
 * ⚠️ 休眠实现：没有注册成宏，也没有任何调用方。原本计划给 {{CONTINUITY_CONFIG}} 用，
 *    最终没启用（注册被注释掉了）。保留备查，不要误以为它在生效。
 * @returns {string} JSON格式的模块配置数据
 */
export function getContinuityConfig() {
    try {
        if (!configManager.isExtensionEnabled()) {
            debugLog("[Macro]宏管理器: 扩展未启用，返回空提示词");
            return "";
        }
        debugLog("[Macro]宏管理器: 获取模块配置数据");

        // 获取模块数据
        const modulesData = configManager.getModules() || [];

        if (!modulesData || modulesData.length === 0) {
            debugLog("[Macro]宏管理器: 未找到模块数据，返回空配置");
            return "";
        }

        // 转换为JSON格式
        const configJson = JSON.stringify(modulesData, null, 2);

        debugLog("[Macro]宏管理器: 成功生成模块配置数据");
        return configJson;
    } catch (error) {
        errorLog("[Macro]宏管理器: 获取模块配置数据失败", error);
        return "";
    }
}

/**
 * 获取模块名称列表
 * 返回所有模块的名称，便于快速查看可用模块
 *
 * ⚠️ 休眠实现：没有注册成宏，也没有任何调用方。原本计划给 {{CONTINUITY_MODULES}} 用，
 *    最终没启用（注册被注释掉了）。保留备查，不要误以为它在生效。
 * @returns {string} 模块名称列表（逗号分隔）
 */
export function getContinuityModules() {
    try {
        if (!configManager.isExtensionEnabled()) {
            debugLog("[Macro]宏管理器: 扩展未启用，返回空提示词");
            return "";
        }
        debugLog("[Macro]宏管理器: 获取模块名称列表");

        // 获取模块数据
        const modulesData = configManager.getModules() || [];

        if (!modulesData || modulesData.length === 0) {
            debugLog("[Macro]宏管理器: 未找到模块数据，返回空列表");
            return "";
        }

        // 提取模块名称
        const moduleNames = modulesData.map(module => module.name).filter(name => name);

        debugLog("[Macro]宏管理器: 成功生成模块名称列表");
        return moduleNames.join(", ");
    } catch (error) {
        errorLog("[Macro]宏管理器: 获取模块名称列表失败", error);
        return "";
    }
}

/**
 * 获取模块使用指导提示词
 * 只显示使用提示词不为空的模块，用于指导AI如何使用模块数据
 * @returns {string} 使用指导提示词内容
 */
export function getContinuityUsageGuide() {
    try {
        if (!configManager.isExtensionEnabled()) {
            debugLog("[Macro]宏管理器: 扩展未启用，返回空提示词");
            return "";
        }

        debugLog("[Macro]宏管理器: 获取模块使用指导提示词");

        const prompt = generateUsageGuide();

        debugLog("[Macro]宏管理器: 成功生成并替换变量后的模块使用指导提示词");
        return prompt;
    } catch (error) {
        errorLog("[Macro]宏管理器: 获取模块使用指导提示词失败", error);
        return "";
    }
}

/**
 * 获取连续性顺序提示词
 * 按照模块的生成位置和序号组织输出顺序
 * @returns {string} 顺序提示词内容
 */
export function getContinuityOrder() {
    try {
        if (!configManager.isExtensionEnabled()) {
            debugLog("[Macro]宏管理器: 扩展未启用，返回空提示词");
            return "";
        }

        debugLog("[Macro]宏管理器: 获取连续性顺序提示词");

        // 生成连续性顺序提示词
        const prompt = generateModuleOrderPrompt();

        debugLog("[Macro]宏管理器: 成功生成并替换变量后的连续性顺序提示词");
        return prompt;
    } catch (error) {
        errorLog("[Macro]宏管理器: 获取连续性顺序提示词失败", error);
        return "";
    }
}

export function getContinuityModuleData() {
    try {
        if (!configManager.isExtensionEnabled()) {
            debugLog("[Macro]宏管理器: 扩展未启用，返回空提示词");
            return "";
        }

        debugLog("[Macro]宏管理器: 获取连续性模块数据");

        // 生成连续性模块数据提示词
        const prompt = generateModuleDataPrompt();

        debugLog("[Macro]宏管理器: 成功生成并替换变量后的连续性模块数据提示词");
        return prompt;
    } catch (error) {
        errorLog("[Macro]宏管理器: 获取连续性模块数据失败", error);
        return "";
    }
}

export function getContinuityChatModule(index) {
    try {
        if (!configManager.isExtensionEnabled()) {
            debugLog("[Macro]宏管理器: 扩展未启用，返回空提示词");
            return "";
        }

        debugLog(`[Macro]宏管理器: 获取聊天消息 ${index} 的连续性模块数据`);

        // 生成连续性模块数据提示词
        const prompt = generateSingleChatModuleData(index);

        debugLog(`[Macro]宏管理器: 成功生成并替换变量后的聊天消息 ${index} 的连续性模块数据提示词`);
        return prompt;
    } catch (error) {
        errorLog(`[Macro]宏管理器: 获取聊天消息 ${index} 的连续性模块数据失败`, error);
        return "";
    }
}

/**
 * 倒数第 N 个回合的模块变更（新名 ccore_module_data_diff_recent_N，旧名 CONTINUITY_MSG_MODULE_N）。
 * 与 CONTINUITY_MSG_MODULE_N 完全同源，仅为命名统一提供的别名入口。
 *
 * ⚠️ 三态口径保持一致：异步跟随正文（async-body）下按设计返回空（此时模块在正文里，
 *    「正文后模块变更」没有意义）。不要在这里改成 sync — 会与正文重复注入。
 * @param {number} n 倒数序号（1 起）
 * @returns {string}
 */
export function getContinuityModuleDataDiffRecent(n) {
    return getContinuityChatModule(n);
}

/** 已注册的逐层宏编号（启动时按 contentRemainLayers 决定；供注入器按同一范围生成注入点） */
let registeredRecentFloors = [];

/**
 * 取本次启动实际注册的「倒数楼层」编号列表（1,3,5…）。
 * @returns {number[]}
 */
export function getRegisteredRecentFloors() {
    return registeredRecentFloors.slice();
}

/**
 * 扁平兼容层宏定义表。
 * @returns {Array<{name:string, alias?:string, handler:Function, desc:string}>}
 */
function getFlatMacroDefinitions() {
    const defs = [
        { name: 'ccore_module_prompt', alias: 'CONTINUITY_PROMPT', handler: getContinuityPrompt, desc: '模块生成规则提示词' },
        { name: 'ccore_module_order', alias: 'CONTINUITY_ORDER', handler: getContinuityOrder, desc: '模块输出顺序提示词' },
        { name: 'ccore_module_guide', alias: 'CONTINUITY_USAGE_GUIDE', handler: getContinuityUsageGuide, desc: '模块使用说明提示词' },
        { name: 'ccore_module_data', alias: 'CONTINUITY_MODULE_DATA', handler: getContinuityModuleData, desc: '模块数据汇总' },
    ];

    const entryCount = configManager.getGlobalSettings().contentRemainLayers || 9;
    const floors = [];
    for (let i = 0; i < entryCount; i++) {
        // 模块数据只在奇数楼层族出现，与旧 CONTINUITY_MSG_MODULE_N 注册范围保持一致
        if (i % 2 === 1) {
            floors.push(i);
            defs.push({
                name: `ccore_module_data_diff_recent_${i}`,
                alias: `CONTINUITY_MSG_MODULE_${i}`,
                handler: () => getContinuityModuleDataDiffRecent(i),
                desc: `倒数第 ${i} 个回合的模块变更`,
            });
        }
    }
    registeredRecentFloors = floors;
    return defs;
}

/**
 * 注册所有宏到 SillyTavern。
 * 新宏引擎：支持别名（ctx.macros.register）；
 * 老宏引擎：registerMacro 逐个注册扁平名 + 旧名。
 * 带参命名空间宏由 namespace.js 自行注册/预展开，不在这里处理。
 * @returns {boolean} 是否注册成功
 */
export function registerMacros() {
    try {
        debugLog("[Macro]宏管理器: 开始注册宏");

        const context = getContext();
        if (!context) {
            errorLog("[Macro]宏管理器: 无法获取有效的上下文");
            return false;
        }

        const engineOn = !!context.powerUserSettings?.experimental_macro_engine
            && typeof context.macros?.register === 'function';
        const defs = getFlatMacroDefinitions();

        if (engineOn) {
            for (const def of defs) {
                context.macros.register(def.name, {
                    category: MACRO_CATEGORY,
                    description: def.desc,
                    aliases: def.alias ? [{ alias: def.alias }] : undefined,
                    handler: () => def.handler(),
                });
            }
            const namespaces = registerNamespaceMacros(context);
            infoLog(`[Macro]宏管理器: 新宏引擎下注册 ${defs.length} 个扁平宏${namespaces ? ' + 2 个命名空间宏' : ''}`);
            return true;
        }

        if (typeof context.registerMacro !== 'function') {
            errorLog("[Macro]宏管理器: 无法获取有效的上下文或registerMacro方法");
            return false;
        }
        for (const def of defs) {
            context.registerMacro(def.name, def.handler);
            if (def.alias) context.registerMacro(def.alias, def.handler);
        }
        infoLog(`[Macro]宏管理器: 老宏引擎下注册 ${defs.length} 个扁平宏（含旧名别名）`);
        return true;
    } catch (error) {
        errorLog("[Macro]宏管理器: 注册宏失败", error);
        return false;
    }
}

/**
 * 检查宏是否已注册
 * @returns {boolean} 宏是否已成功注册
 */
export function areMacrosRegistered() {
    try {
        const context = getContext();
        // 检查registerMacro方法是否存在
        return !!context && typeof context.registerMacro === 'function';
    } catch (error) {
        return false;
    }
}
