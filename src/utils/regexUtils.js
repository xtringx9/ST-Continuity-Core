// 正则工具模块 - 处理Regex扩展集成
import configManager, { CONTINUITY_CORE_IDENTIFIER } from "../singleton/configManager.js";
import { eventSource, event_types, saveSettingsDebounced, reloadCurrentChat } from "../../../../../../script.js";
import { getRegexScripts, saveScriptsByType, SCRIPT_TYPES } from "../../../../regex/engine.js";
import { uuidv4 } from "../../../../../utils.js";
import { extension_settings } from "../../../../../extensions.js";
import { debugLog, errorLog, infoLog } from "./logger.js";


// 正则相关常量定义
export const REGEX_CONSTANTS = {
    // 版本信息常量
    version: '1.0.0',
};

// 正则模式配置常量
const REGEX_PATTERNS = {
    patterns: [
        {
            scriptName: CONTINUITY_CORE_IDENTIFIER + '隐藏<module>内容_' + REGEX_CONSTANTS.version,
            findRegex: '/(?<!<details>\\s*)<(modules?|ccore|module_update)>([\\s\\S]*?)<\\/\\1>/g',
            replaceString: '',
            trimStrings: [],
            placement: [1, 2], // AI输出 (regex_placement.AI_OUTPUT = 2)
            disabled: false,
            markdownOnly: true, // 仅格式显示
            promptOnly: true, // 仅格式提示词
            runOnEdit: true, // 在编辑时运行
            substituteRegex: 0,
            minDepth: NaN,
            maxDepth: NaN,
        }
    ]
};

/**
 * 向Regex扩展注册Continuity正则模式
 */
export async function registerContinuityRegexPattern() {
    try {
        debugLog('[REGEX]开始注册Continuity正则模式');

        if (configManager.isLoaded) {
            await registerCallback();
        }
        else {
            configManager.registerLoadCallback(async () => {
                await registerCallback();
            });
        }

    } catch (error) {
        errorLog('[REGEX]注册Continuity正则模式失败:', error);
        return null;
    }
}

async function registerCallback() {
    // 确保Regex扩展设置已初始化
    if (!extension_settings.regex) {
        extension_settings.regex = [];
    }
    const scripts = extension_settings.regex;
    // let isChange = registerRegexPatterns(REGEX_PATTERNS.patterns, scripts);
    let isChange = registerConfigRegexPatterns(scripts, configManager.isModulesEnabled());
    if (isChange) {
        await saveScriptsByType(scripts, SCRIPT_TYPES.GLOBAL);
        debugLog('[REGEX]已保存 Regex 扩展脚本变更');
    }
}

/**
 * 注册正则模式到Regex扩展
 * @param {Array} patterns - 要注册的正则模式配置数组
 * @param {Array} scripts - Regex扩展的脚本数组
 * @returns {boolean} 是否有变化
 */
function registerRegexPatterns(patterns, scripts) {
    let isChange = false;

    // 遍历所有定义的正则模式并注册
    for (const patternConfig of patterns) {
        const scriptName = patternConfig.scriptName;

        // 提取脚本名称（忽略版本号）
        // scriptName结构：名称_版本号，需要忽略最后一个下划线后的版本号
        const scriptNameWithoutVersion = scriptName.replace(/_[^_]*$/, '');

        // 检查是否已经注册过，避免重复（忽略版本号进行比较）
        const existingPatternIndex = scripts.findIndex(p => {
            const existingScriptNameWithoutVersion = p.scriptName.replace(/_[^_]*$/, '');
            return existingScriptNameWithoutVersion === scriptNameWithoutVersion;
        });

        // debugLog('[REGEX]Continuity正则:', scripts);
        if (existingPatternIndex === -1) {
            // 添加新的正则模式
            const regexPattern = {
                id: uuidv4(),
                ...patternConfig
            };
            scripts.push(regexPattern);
            isChange = true;
            infoLog(`[REGEX]正则模式"${scriptName}"已成功注册到Regex扩展`);
        } else if (scripts[existingPatternIndex].scriptName !== scriptName) {
            // 更新现有的模式，保留原有的id
            const existingPattern = scripts[existingPatternIndex];
            scripts[existingPatternIndex] = {
                ...patternConfig,
                id: existingPattern.id // 保留原有的id
            };
            isChange = true;
            debugLog(`[REGEX]正则模式"${scriptName}"已更新，保留原有ID: ${existingPattern.id}`);
        }
    }

    return isChange;
}

function _isSameNumOrNaN(a, b) {
    if (Number.isNaN(a) && Number.isNaN(b)) return true;
    return a === b;
}

function _isSameArray(a, b) {
    const arrA = Array.isArray(a) ? a : [];
    const arrB = Array.isArray(b) ? b : [];
    if (arrA.length !== arrB.length) return false;
    return arrA.every((v, i) => v === arrB[i]);
}

function _isSameRegexPattern(existing, next) {
    if (!existing || !next) return false;
    return existing.scriptName === next.scriptName
        && existing.findRegex === next.findRegex
        && existing.replaceString === next.replaceString
        && Boolean(existing.disabled) === Boolean(next.disabled)
        && Boolean(existing.markdownOnly) === Boolean(next.markdownOnly)
        && Boolean(existing.promptOnly) === Boolean(next.promptOnly)
        && Boolean(existing.runOnEdit) === Boolean(next.runOnEdit)
        && existing.substituteRegex === next.substituteRegex
        && _isSameNumOrNaN(existing.minDepth, next.minDepth)
        && _isSameNumOrNaN(existing.maxDepth, next.maxDepth)
        && _isSameArray(existing.placement, next.placement)
        && _isSameArray(existing.trimStrings, next.trimStrings);
}

/**
 * 注册正则模式到Regex扩展
 * @param {Array} scripts - Regex扩展的脚本数组
 * @returns {boolean} 是否有变化
 */
export function registerConfigRegexPatterns(scripts, isEnabled = true) {
    const globalSettings = configManager.getGlobalSettings();
    const entryCount = globalSettings.contentRemainLayers;
    // const moduleTag = globalSettings.moduleTag;
    const moduleUpdateTag = globalSettings.moduleUpdateTag;
    const compatibleModuleTags = globalSettings.compatibleModuleTags.join('|');
    const sumModuleEnabled = configManager.getModuleByName('sum')?.enabled ?? false;
    let patterns = [
        {
            scriptName: CONTINUITY_CORE_IDENTIFIER + '隐藏正文后模块数据_' + REGEX_CONSTANTS.version,
            findRegex: '/(?<!<details>\\s*)<(modules?|module_update|' + moduleUpdateTag + '|' + compatibleModuleTags + ')>([\\s\\S]*?)<\\/\\1>/g',
            replaceString: '',
            trimStrings: [],
            placement: [1, 2], // AI输出 (regex_placement.AI_OUTPUT = 2)
            disabled: false,
            markdownOnly: true, // 仅格式显示
            promptOnly: true, // 仅格式提示词
            runOnEdit: true, // 在编辑时运行
            substituteRegex: 0,
            minDepth: NaN,
            maxDepth: NaN,
        },
        {
            scriptName: CONTINUITY_CORE_IDENTIFIER + '不发送保留层数前任何内容_' + REGEX_CONSTANTS.version,
            findRegex: '[\\s\\S]*',
            replaceString: '',
            trimStrings: [],
            placement: [1, 2], // AI输出 (regex_placement.AI_OUTPUT = 2)
            disabled: !sumModuleEnabled,
            markdownOnly: false, // 仅格式显示
            promptOnly: true, // 仅格式提示词
            runOnEdit: true, // 在编辑时运行
            substituteRegex: 0,
            minDepth: entryCount,
            maxDepth: NaN,
        }
    ];
    const configPatternScriptName = CONTINUITY_CORE_IDENTIFIER + '不发送保留层数前任何内容_' + REGEX_CONSTANTS.version;

    let isChange = false;

    // 遍历所有定义的正则模式并注册
    for (const patternConfig of patterns) {
        const scriptName = patternConfig.scriptName;

        // 提取脚本名称（忽略版本号）
        // scriptName结构：名称_版本号，需要忽略最后一个下划线后的版本号
        const scriptNameWithoutVersion = scriptName.replace(/_[^_]*$/, '');

        // 检查是否已经注册过，避免重复（忽略版本号进行比较）
        const existingPatternIndex = scripts.findIndex(p => {
            const existingScriptNameWithoutVersion = p.scriptName.replace(/_[^_]*$/, '');
            return existingScriptNameWithoutVersion === scriptNameWithoutVersion;
        });

        if (isEnabled) {
            // debugLog('[REGEX]Continuity正则:', scripts);
            if (existingPatternIndex === -1) {
                // 添加新的正则模式
                const regexPattern = {
                    id: uuidv4(),
                    ...patternConfig
                };
                scripts.push(regexPattern);
                isChange = true;
                infoLog(`[REGEX]配置正则模式"${scriptName}"已成功注册到Regex扩展`);
            } else {
                // 更新现有的模式，保留原有的id（无实际差异则不标记变更，避免无谓写盘）
                const existingPattern = scripts[existingPatternIndex];
                if (!_isSameRegexPattern(existingPattern, patternConfig)) {
                    scripts[existingPatternIndex] = {
                        ...patternConfig,
                        id: existingPattern.id // 保留原有的id
                    };
                    isChange = true;
                    debugLog(`[REGEX]配置正则模式"${scriptName}"已更新，保留原有ID: ${existingPattern.id}`);
                }
            }
        }
        else if (existingPatternIndex !== -1 && scriptName === configPatternScriptName) {
            if (scripts[existingPatternIndex].disabled !== true) {
                scripts[existingPatternIndex].disabled = true;
                isChange = true;
            }
        }
    }

    return isChange;
}
