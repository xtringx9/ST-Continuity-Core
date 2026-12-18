// 提示词生成器模块
import { runModulePipeline } from "../core/pipeline/runModulePipeline.js";
import { chat } from "../../../../../../script.js";
import configManager, { extensionName } from "../singleton/configManager.js";
import { debugLog, errorLog, infoLog, isDebugLogsEnabled } from "../utils/logger.js";
import { extension_settings } from "../../../../../extensions.js";
import { replaceVariables } from "../utils/variableReplacer.js";
import { showToast } from "../shared/Toast.js";
import { getGenerationContextEndFloor, getGenerationContextMode, getGenerationContextModuleDataAnchor, isGenerationContextFormalPromptSuppressed, getGenerationContextModuleFilterNames } from "../core/generationContext.js";

/**
 * 三态提示词模式：
 *   'sync'       — 同步跟随正文（async 未开启）：全部模块
 *   'async-body' — 异步跟随正文（async 开启，正常游玩）：body 系 + embedded
 *   'async-alone'— 异步单独生成（Cc 按钮生成 after_body）：after_body + embedded
 * 推导规则（用户拍板）：async 未开启→sync；async 开启且非 Cc 生成→async-body；Cc 生成→async-alone。
 * @returns {'sync'|'async-body'|'async-alone'}
 */
export function getPromptMode() {
    const asyncEnabled = configManager.getModuleAsyncConfig().enabled;
    if (!asyncEnabled) return 'sync';
    return getGenerationContextMode() === 'async-alone' ? 'async-alone' : 'async-body';
}

/** body 系输出位置（跟随正文游玩行为） */
const BODY_POSITIONS = ['body', 'body_start', 'body_dynamic', 'body_end', 'body_surround', 'specific_position'];

/** 合法 outputPosition（{{ccore_module::data::pos::…}} 过滤用，与 moduleConfigTemplate 的 enum 一致） */
export const MODULE_OUTPUT_POSITIONS = ['body', 'body_start', 'body_dynamic', 'body_end', 'body_surround', 'after_body', 'embedded', 'specific_position', 'custom'];

/**
 * 按三态模式过滤模块。
 * embedded 三态都包含（用户强调：embedded 既跟随正文、异步单独生成也包含）。
 * @param {Array} modules
 * @param {'sync'|'async-body'|'async-alone'} mode
 * @returns {Array}
 */
export function filterModulesByMode(modules, mode) {
    if (!Array.isArray(modules)) return [];
    switch (mode) {
        case 'sync':
            return modules;
        case 'async-body':
            return modules.filter(m => m.outputPosition === 'embedded' || BODY_POSITIONS.includes(m.outputPosition));
        case 'async-alone':
            return modules.filter(m => m.outputPosition === 'embedded' || m.outputPosition === 'after_body');
        default:
            return modules;
    }
}

// 默认插入设置
const DEFAULT_INSERTION_SETTINGS = {
    depth: 1,
    role: 'system'
};

/**
 * 生成正式提示词
 * @returns {string} 生成的正式提示词
 */
/**
 * 生成正式提示词（{{CONTINUITY_PROMPT}}）
 * @param {'sync'|'async-body'|'async-alone'} [mode] 三态模式；缺省按当前上下文推导
 * @returns {string}
 */
export function generateFormalPrompt(mode) { if (isGenerationContextFormalPromptSuppressed()) { debugLog('[Macro]生成期已屏蔽 CONTINUITY_PROMPT'); return ''; }
    try {
        const modules = configManager.getModules() || [];
        const effectiveMode = mode || getPromptMode();
        // 包裹标签（三态 tag 配置，空=不输出 <tag> 包裹）
        const promptTag = getTristatePromptTag('prompt', effectiveMode);
        // 按三态模式过滤模块（embedded 三态都含）
        const enabledModules = filterModulesByMode(modules.filter(module => module.enabled !== false), effectiveMode);
        debugLog('开始生成正式提示词，模块数量:', enabledModules.length, '模式:', effectiveMode);

        if (enabledModules.length === 0) {
            infoLog('没有启用的模块，无法生成提示词');
            return '';
        }

        let prompt = promptTag ? `<${promptTag}>\n` : '';

        // 前置提示词（三态）
        prompt += getOutputRulePrompt('prompt', effectiveMode);

        prompt += '# 模块配置\n';

        // 按模块顺序生成提示词，按照新格式组织
        enabledModules.forEach((module, index) => {
            prompt += generateModulePromptText(module);
        });

        // 后置提示词（三态）
        prompt += getOutputRulePostPrompt('prompt', effectiveMode);

        if (promptTag) prompt += `</${promptTag}>\n`;

        // 替换提示词中的变量
        const replacedPrompt = replaceVariables(prompt);

        // infoLog('正式提示词生成成功');

        // 使用logger输出生成的提示词
        // debugLog('=== Continuity 生成的正式提示词 ===');
        // debugLog(replacedPrompt);
        // debugLog('===================================');

        return replacedPrompt;

    } catch (error) {
        errorLog('生成正式提示词失败:', error);
        return '生成提示词时发生错误：' + error.message;
    }
}

/**
 * 生成模块的样式文本（供AI审查/修改用）
 * 包含模块的 customStyles 及可选的 containerStyles/externalStyles，以及各变量的 customStyles
 * @param {Object} module 模块对象
 * @param {Object} options 选项
 * @param {boolean} options.includeContainer 是否包含 containerStyles/externalStyles，默认 true
 * @returns {string} 结构化的样式文本
 */
export function generateModuleStylesText(module, { includeContainer = true } = {}) {
    const moduleName = module.name;
    let result = `[模块: ${moduleName}]\n\n`;

    // 模块级样式 — customStyles 始终包含
    result += `customStyles:\n`;
    result += module.customStyles ? `${module.customStyles}\n` : `(空)\n`;
    result += '\n';

    // containerStyles/externalStyles 按需包含
    if (includeContainer) {
        result += `containerStyles:\n`;
        result += module.containerStyles ? `${module.containerStyles}\n` : `(空)\n`;
        result += '\n';
        result += `externalStyles:\n`;
        result += module.externalStyles ? `${module.externalStyles}\n` : `(空)\n`;
        result += '\n';
    }

    // 变量级样式
    if (module.variables && module.variables.length > 0) {
        const varsWithStyles = module.variables.filter(v => v.enabled !== false && v.customStyles);
        if (varsWithStyles.length > 0) {
            result += `--- 变量样式 ---\n\n`;
            varsWithStyles.forEach(v => {
                const varName = v.name;
                result += `[${varName}] customStyles:\n${v.customStyles}\n\n`;
            });
        }
    }

    return result.trimEnd();
}

/**
 * 解析样式文本并应用到模块
 * 格式与 generateModuleStylesText 输出一致
 * @param {string} text 样式文本
 * @param {Object} module 模块对象（会被就地修改）
 * @returns {{ applied: string[], skipped: string[] }} 应用结果
 */
export function parseAndApplyModuleStylesText(text, module) {
    const applied = [];
    const skipped = [];
    const lines = text.split('\n');
    let i = 0;

    // 跳过 [模块: ...] 头
    while (i < lines.length && !lines[i].match(/^(customStyles|containerStyles|externalStyles):$/)) i++;

    // 解析模块级样式字段
    const moduleStyleKeys = ['customStyles', 'containerStyles', 'externalStyles'];
    while (i < lines.length) {
        const match = lines[i].match(/^(customStyles|containerStyles|externalStyles):$/);
        if (match) {
            const key = match[1];
            i++;
            // 收集内容直到下一个 section header
            const contentLines = [];
            while (i < lines.length) {
                // 遇到下一个 section header 或分隔符停止
                if (lines[i].match(/^(customStyles|containerStyles|externalStyles):$/) ||
                    lines[i].match(/^---/) ||
                    lines[i].match(/^\[.+\]\s*customStyles:$/)) break;
                contentLines.push(lines[i]);
                i++;
            }
            // 去除首尾空行，合并
            let content = contentLines.join('\n').trim();
            // (空) 视为空
            if (content === '(空)') content = '';
            module[key] = content;
            applied.push(key);
        } else if (lines[i].match(/^---/) || lines[i].match(/^\[.+\]\s*customStyles:$/)) {
            // 进入变量样式区
            break;
        } else {
            i++;
        }
    }

    // 解析变量级样式
    while (i < lines.length) {
        if (lines[i].match(/^---/)) { i++; continue; }
        const varMatch = lines[i].match(/^\[(.+?)\]\s*customStyles:$/);
        if (varMatch) {
            // 提取变量名（括号前的部分）
            let varName = varMatch[1].trim();
            const parenIdx = varName.indexOf('(');
            if (parenIdx > 0) varName = varName.substring(0, parenIdx).trim();

            i++;
            const contentLines = [];
            while (i < lines.length) {
                if (lines[i].match(/^\[.+\]\s*customStyles:$/) || lines[i].match(/^---/)) break;
                contentLines.push(lines[i]);
                i++;
            }
            let content = contentLines.join('\n').trim();
            if (content === '(空)') content = '';

            // 查找对应变量
            const targetVar = module.variables?.find(v => v.name === varName);
            if (targetVar) {
                targetVar.customStyles = content;
                applied.push(`变量 ${varName} customStyles`);
            } else {
                skipped.push(`变量 ${varName} 不存在`);
            }
        } else {
            i++;
        }
    }

    return { applied, skipped };
}

export function generateModuleFormat(module, needIdentifier = true, showDisplayName = false) {
    let result = '';
    // 模块名支持 (显示名) 后缀，与变量格式一致，便于复制后原样解析回填
    const moduleNamePart = (showDisplayName && module.displayName && module.displayName !== module.name)
        ? `${module.name}(${module.displayName})`
        : module.name;
    // 格式：生成变量描述格式
    if (module.variables && module.variables.length > 0) {
        const variableDescriptions = module.variables.map(variable => {
            const variableName = variable.name;
            const variableDesc = variable.description ? `${variable.description}` : '';
            const prefix = module.outputMode === 'full' ? '' : needIdentifier && variable.isIdentifier ? '*' : needIdentifier && variable.isBackupIdentifier ? '^' : '';
            const namePart = (showDisplayName && variable.displayName && variable.displayName !== variableName)
                ? `${variableName}(${variable.displayName})`
                : variableName;
            return `${prefix}${namePart}:${variableDesc}`;
        }).join('|');

        result = `[${moduleNamePart}|${variableDescriptions}]\n`;
    } else {
        result = `[${moduleNamePart}]\n`;
    }
    return result;
}

export function generateUsageGuide(mode) { if (isGenerationContextFormalPromptSuppressed()) { debugLog('[Macro]生成期已屏蔽 USAGE_GUIDE'); return ''; }
    try {
        // 异步单独生成（Cc 生成 after_body）完全不需要 USAGE_GUIDE——它是指导 AI 把模块数据用在正文内的
        const effectiveMode = mode || getPromptMode();
        if (effectiveMode === 'async-alone') {
            debugLog('[Macro]宏管理器: async-alone 模式不发送 USAGE_GUIDE');
            return '';
        }

        const promptTag = getTristatePromptTag('usage', effectiveMode);

        // 按「当前模块数据」筛有数据的模块（与 MODULE_DATA 同源提取）——动态控制提示词长度：
        // 只对 count>0（正文/floor 里实际存在数据）且配置了 usage 提示词的模块提供指导；
        // 例外：正文内输出且未勾选「进汇总数据」的模块不进 MODULE_DATA，无 count 可判，无条件输出；
        // sync 与 async-body 内容统一（变量级 usagePrompt 一并给出），不按三态 mode 分模块。
        const processResult = extractModuleDataForPrompt();
        const structuredModules = processResult?.content;
        const modulesData = configManager.getModules() || [];
        if (!structuredModules || typeof structuredModules !== 'object' || modulesData.length === 0) {
            debugLog("[Macro]宏管理器: 未找到模块数据，返回空提示词");
            return "";
        }

        const modulesWithUsage = modulesData.filter(module => {
            if (module.enabled === false) return false;
            if (!(module.contentPrompt?.trim() || module.variables?.some(v => v.usagePrompt?.trim()))) return false;
            // 正文内模块 + 不进汇总：数据只内联在正文里，MODULE_DATA 里没有任何条目可判，
            // 因此不做 count 判断，直接输出使用指导（否则这类模块的 usage 永远进不来）。
            const isInlinePosition = module.outputPosition === 'embedded' || BODY_POSITIONS.includes(module.outputPosition);
            if (isInlinePosition && module.includeInModuleData === false) return true;
            return structuredModules[module.name]?.moduleCount > 0;
        });

        if (modulesWithUsage.length === 0) {
            debugLog("[Macro]宏管理器: 没有「存在数据且配置使用提示词」的模块，返回空提示词");
            return "";
        }

        // 构建使用指导提示词
        let usageGuide = promptTag ? `<${promptTag}>\n` : '';

        usageGuide += getOutputRulePrompt('usage', effectiveMode);

        usageGuide += "# 模块内容使用指导\n\n";

        // sync 与 async-body 统一：模块 usage + 变量级 usagePrompt 组合（[模块|key:如何用] 形式）
        modulesWithUsage.forEach(module => {
            usageGuide += `${configManager.MODULE_TITLE_LEFT}${module.name}${module.displayName ? ` (${module.displayName})` : ""}${configManager.MODULE_TITLE_RIGHT}\n`;
            if (module.contentPrompt?.trim()) {
                usageGuide += `usage:${module.contentPrompt}\n`;
            }
            if (Array.isArray(module.variables) && module.variables.length > 0) {
                const enabledVars = module.variables.filter(v => v.enabled !== false);
                const varUsageParts = enabledVars
                    .filter(v => v.usagePrompt?.trim())
                    .map(v => `${v.name}:${v.usagePrompt.trim()}`);
                if (varUsageParts.length > 0) {
                    usageGuide += `variable usage:[${module.name}|${varUsageParts.join('|')}]\n`;
                }
            }
            usageGuide += '\n';
        });

        // 后置提示词（三态）
        usageGuide += getOutputRulePostPrompt('usage', effectiveMode);

        if (promptTag) usageGuide += `</${promptTag}>\n`;

        // 替换提示词中的变量
        const replacedUsageGuide = replaceVariables(usageGuide.trim());

        return replacedUsageGuide;
    } catch (error) {
        errorLog('生成使用指导提示词失败:', error);
        return '生成提示词时发生错误：' + error.message;
    }
}

// export function generateModuleOrderPrompt() {
//     try {
//         const globalSettings = configManager.getGlobalSettings();
//         const moduleTag = globalSettings.moduleTag || "module";
//         const promptTag = `${moduleTag}_output_rule`;
//         const contentTag = globalSettings.contentTag || "content";
//         let contentTagString = Array.isArray(contentTag) ? contentTag.join(',') : contentTag;
//         contentTagString = contentTagString + ",...";

//         // 获取模块数据
//         const modulesData = configManager.getModules() || [];

//         if (!modulesData || modulesData.length === 0) {
//             debugLog("[Macro]宏管理器: 未找到模块数据，返回空提示词");
//             return "";
//         }

//         // 过滤启用的模块
//         const enabledModules = modulesData.filter(module => module.enabled !== false);

//         if (enabledModules.length === 0) {
//             debugLog("[Macro]宏管理器: 没有启用的模块，返回空提示词");
//             return "";
//         }

//         // 按照生成位置和序号分组
//         const embeddableModules = []; // 可嵌入模块
//         const bodyModules = []; // 正文内模块
//         const specificPositionModules = []; // 正文内特定位置模块
//         const afterBodyModules = []; // 正文后模块

//         // 分类模块
//         enabledModules.forEach(module => {
//             switch (module.outputPosition) {
//                 case 'embedded':
//                     embeddableModules.push(module);
//                     break;
//                 case 'body':
//                     bodyModules.push(module);
//                     break;
//                 case 'specific_position':
//                     specificPositionModules.push(module);
//                     break;
//                 case 'after_body':
//                     afterBodyModules.push(module);
//                     break;
//                 default:
//                     // 默认归为正文后模块
//                     afterBodyModules.push(module);
//             }
//         });

//         // 构建顺序提示词
//         let orderPrompt = `<${promptTag}>\n`;
//         // orderPrompt += "模块生成顺序和配置：\n\n";

//         let formatPrompt = getOutputRulePrompt('order');
//         if (formatPrompt) {
//             orderPrompt += formatPrompt;
//             // orderPrompt += "# 格式与顺序\n";
//         }


//         // orderPrompt += "Format: [Module]|Trigger|Qty|Mode|Pos/Note*\n\n";

//         // 可嵌入模块（按序号排序）
//         if (embeddableModules.length > 0) {
//             embeddableModules.sort((a, b) => (a.order || 0) - (b.order || 0));
//             // orderPrompt += "[DURING GENERATION]\n";
//             orderPrompt += "# 可嵌入模块，不限制位置，应积极插入正文内\n";
//             embeddableModules.forEach(module => {
//                 orderPrompt += buildModulePrompt(module);
//             });
//             orderPrompt += "\n\n";
//         }

//         // 正文内模块（按序号排序）
//         if (bodyModules.length > 0) {
//             bodyModules.sort((a, b) => (a.order || 0) - (b.order || 0));
//             // orderPrompt += "[STRUCTURED IN-TEXT]\n";
//             orderPrompt += `# 正文内模块(位于<${contentTagString}></${contentTagString}>内):\n`;
//             bodyModules.forEach(module => {
//                 orderPrompt += buildModulePrompt(module);
//             });
//             orderPrompt += "\n\n";
//         }

//         // 正文内特定位置模块（使用顺序提示词）
//         if (specificPositionModules.length > 0) {
//             specificPositionModules.sort((a, b) => (a.order || 0) - (b.order || 0));
//             // orderPrompt += "[STRUCTURED IN-TEXT]\n";
//             orderPrompt += `# 正文内特定位置模块(位于\`<${contentTagString}>\`后，被<${contentTagString}></${contentTagString}>包裹):\n`;
//             orderPrompt += `<${contentTagString}>\n`;
//             specificPositionModules.forEach(module => {
//                 orderPrompt += buildModulePrompt(module, false, false, true);
//             });
//             orderPrompt += `</${contentTagString}>\n`;
//             orderPrompt += "\n\n";
//         }

//         // 正文后模块（按序号排序）
//         if (afterBodyModules.length > 0) {
//             afterBodyModules.sort((a, b) => (a.order || 0) - (b.order || 0));
//             // orderPrompt += "[AFTER TEXT GENERATION]\n";
//             orderPrompt += `# 正文后的模块(位于\`</${contentTagString}>\`后，被<${moduleTag}></${moduleTag}>包裹):\n`;
//             orderPrompt += `</${contentTagString}>\n`;
//             orderPrompt += `<${moduleTag}_update>\n`;
//             afterBodyModules.forEach(module => {
//                 orderPrompt += buildModulePrompt(module, true);
//             });
//         }
//         orderPrompt += `</${moduleTag}_update>\n\n`;
//         orderPrompt += `</${promptTag}>\n`;

//         // 替换提示词中的变量
//         const replacedOrderPrompt = replaceVariables(orderPrompt.trim());
//         return replacedOrderPrompt;
//     } catch (error) {
//         errorLog('生成模块顺序提示词失败:', error);
//         return '生成提示词时发生错误：' + error.message;
//     }
// }

export function generateModuleOrderPrompt(mode) { if (isGenerationContextFormalPromptSuppressed()) { debugLog('[Macro]生成期已屏蔽 CONTINUITY_ORDER'); return ''; }
    try {
        const globalSettings = configManager.getGlobalSettings();
        const moduleUpdateTag = globalSettings.moduleUpdateTag || "module_update";
        const contentTag = globalSettings.contentTag;
        let contentTagString = Array.isArray(contentTag) ? contentTag.join(',') : contentTag;
        if (Array.isArray(contentTag) && contentTag.length > 1) contentTagString = contentTagString + ",...";

        // 获取模块数据
        const modulesData = configManager.getModules() || [];

        if (!modulesData || modulesData.length === 0) {
            debugLog("[Macro]宏管理器: 未找到模块数据，返回空提示词");
            return "";
        }

        // 过滤启用的模块，再按三态模式过滤（embedded 三态都含）
        const effectiveMode = mode || getPromptMode();
        // 包裹标签（三态 tag 配置，空=不输出 <tag> 包裹）
        const promptTag = getTristatePromptTag('order', effectiveMode);
        const enabledModules = filterModulesByMode(modulesData.filter(module => module.enabled !== false), effectiveMode);
        debugLog(`[Macro]宏管理器: ORDER 三态模式 ${effectiveMode}，启用模块 ${enabledModules.length} 个`);

        if (enabledModules.length === 0) {
            debugLog("[Macro]宏管理器: 没有启用的模块，返回空提示词");
            return "";
        }

        // 按照生成位置和序号分组
        const embeddableModules = []; // 可嵌入模块
        const bodyModules = []; // 正文内模块
        const bodyStartModules = []; // 正文内开头模块
        const bodyDynamicModules = []; // 正文内首末与动态模块（body_dynamic，如 env）
        const bodyEndModules = []; // 正文内结尾模块
        const bodySurroundModules = []; // 正文内首末模块
        const specificPositionModules = []; // 正文内特定位置模块
        const afterBodyModules = []; // 正文后模块

        const inBodyModules = []; // 正文内模块

        // 分类模块
        enabledModules.forEach(module => {
            switch (module.outputPosition) {
                case 'embedded':
                    embeddableModules.push(module);
                    break;
                case 'body':
                    bodyModules.push(module);
                    inBodyModules.push(module);
                    break;
                case 'body_start':
                    bodyStartModules.push(module);
                    inBodyModules.push(module);
                    break;
                case 'body_dynamic':
                    bodyDynamicModules.push(module);
                    inBodyModules.push(module);
                    break;
                case 'body_end':
                    bodyEndModules.push(module);
                    inBodyModules.push(module);
                    break;
                case 'body_surround':
                    bodySurroundModules.push(module);
                    inBodyModules.push(module);
                    break;
                case 'specific_position':
                    specificPositionModules.push(module);
                    inBodyModules.push(module);
                    break;
                case 'after_body':
                    afterBodyModules.push(module);
                    break;
                default:
                    // 默认归为正文后模块
                    afterBodyModules.push(module);
            }
        });

        // 构建顺序提示词
        let orderPrompt = promptTag ? `<${promptTag}>\n` : '';
        // orderPrompt += "模块生成顺序和配置：\n\n";

        let formatPrompt = getOutputRulePrompt('order', effectiveMode);
        if (formatPrompt) {
            orderPrompt += formatPrompt;
            // orderPrompt += "# 格式与顺序\n";
        }


        // orderPrompt += "Format: [Module]|Trigger|Qty|Mode|Pos/Note*\n\n";

        // 可嵌入模块（按序号排序）——async-body 时不单独显示（合并进正文内模块的「动态插入」提示语）
        if (embeddableModules.length > 0 && effectiveMode !== 'async-body') {
            embeddableModules.sort((a, b) => (a.order || 0) - (b.order || 0));
            // orderPrompt += "[DURING GENERATION]\n";
            orderPrompt += effectiveMode === 'sync'?"# 可嵌入模块，不限制位置，应积极插入正文内\n":"# 可嵌入模块\n";
            embeddableModules.forEach(module => {
                orderPrompt += buildModulePrompt(module);
            });
            orderPrompt += "\n\n";
        }

        const contentTagPrompt = contentTagString ? `(位于<${contentTagString}></${contentTagString}>内)` : "";
        // 正文内模块（按序号排序）
        if (bodyModules.length > 0 || bodySurroundModules.length > 0 || specificPositionModules.length > 0 || bodyDynamicModules.length > 0) {
            if (bodyModules.length > 0) bodyModules.sort((a, b) => (a.order || 0) - (b.order || 0));
            if (bodySurroundModules.length > 0) bodySurroundModules.sort((a, b) => (a.order || 0) - (b.order || 0));
            if (specificPositionModules.length > 0) specificPositionModules.sort((a, b) => (a.order || 0) - (b.order || 0));
            if (bodyDynamicModules.length > 0) bodyDynamicModules.sort((a, b) => (a.order || 0) - (b.order || 0));
            orderPrompt += `# 正文内模块${contentTagPrompt}:\n`;
            if (contentTagString) { orderPrompt += `<${contentTagString}>\n`; }
            bodyStartModules.forEach(module => {
                orderPrompt += buildModulePrompt(module, false, false, true, "正文内首先输出");
            });
            bodySurroundModules.forEach(module => {
                orderPrompt += buildModulePrompt(module, false, false, true, "正文内首先输出");
            });
            bodyDynamicModules.forEach(module => {
                orderPrompt += buildModulePrompt(module, false, false, true, "正文内首先输出");
            });
            specificPositionModules.forEach(module => {
                orderPrompt += buildModulePrompt(module, false, false, true);
            });

            // 「动态插入」提示语：body_dynamic 模块（如 env）+ async-body 时的可嵌入模块，格式 [aa|...]/[xx|...] / [yy|...]
            /* 暂时注释
            const dynamicList = [];
            bodyDynamicModules.forEach(module => dynamicList.push(`[${module.name}|...]`));
            // if (effectiveMode === 'async-body') {
                const sortedEmbeddable = [...embeddableModules].sort((a, b) => (a.order || 0) - (b.order || 0));
                sortedEmbeddable.forEach(module => dynamicList.push(`[${module.name}|...]`));
            // }
            if (dynamicList.length > 0) {
                orderPrompt += `(正文内跟随叙事根据trigger插入:${dynamicList.join('/')})\n`;
            }
            */

            bodyModules.forEach(module => {
                orderPrompt += buildModulePrompt(module);
            });
            // inBodyModules.forEach(module => {
            //     orderPrompt += buildModulePrompt(module, false, false, specificPositionModules.includes(module) ? true : false);
            // });
            bodyDynamicModules.forEach(module => {
                orderPrompt += buildModulePrompt(module, false, false, true, "正文内最后输出");
            });
            bodySurroundModules.forEach(module => {
                orderPrompt += buildModulePrompt(module, false, false, true, "正文内最后输出");
            });
            bodyEndModules.forEach(module => {
                orderPrompt += buildModulePrompt(module, false, false, true, "正文内最后输出");
            });
            if (contentTagString) { orderPrompt += `</${contentTagString}>\n`; }
            orderPrompt += "\n";
        }

        const afterContentTagPrompt = contentTagString ? `位于\`</${contentTagString}>\`后，` : "";
        // 正文后模块（按序号排序）——仅在存在正文后模块时输出 <module_update> 块（避免裸闭合 tag）
        if (afterBodyModules.length > 0) {
            afterBodyModules.sort((a, b) => (a.order || 0) - (b.order || 0));
            // orderPrompt += "[AFTER TEXT GENERATION]\n";
            orderPrompt += `# 正文后的模块(${afterContentTagPrompt}被<${moduleUpdateTag}></${moduleUpdateTag}>包裹):\n`;
            // orderPrompt += `</${contentTagString}>\n`;
            orderPrompt += `<${moduleUpdateTag}>\n`;
            afterBodyModules.forEach(module => {
                orderPrompt += buildModulePrompt(module, true);
            });
            orderPrompt += `</${moduleUpdateTag}>\n\n`;
        }

        // 后置提示词（三态）
        orderPrompt += getOutputRulePostPrompt('order', effectiveMode);

        if (promptTag) orderPrompt += `</${promptTag}>\n`;

        // 替换提示词中的变量
        const replacedOrderPrompt = replaceVariables(orderPrompt.trim());
        return replacedOrderPrompt;
    } catch (error) {
        errorLog('生成模块顺序提示词失败:', error);
        return '生成提示词时发生错误：' + error.message;
    }
}

/**
 * 读取某类型的「三态×前置/后置/tag」提示词配置。
 * @param {'prompt'|'order'|'usage'|'moduleData'} type
 * @param {'sync'|'async-body'|'async-alone'} [mode] 缺省按当前上下文推导
 * @returns {{pre:string, post:string, tag:string}}
 */
function getTristatePromptConfig(type, mode) {
    const globalSettings = configManager.getGlobalSettings();
    const effectiveMode = mode || getPromptMode();
    const keyMap = { prompt: 'prompt', order: 'orderPrompt', usage: 'usagePrompt', moduleData: 'moduleDataPrompt' };
    const raw = globalSettings?.[keyMap[type]];
    // 兼容旧字符串（作为 sync.pre）
    if (typeof raw === 'string') {
        return effectiveMode === 'sync' ? { pre: raw, post: '', tag: '' } : { pre: '', post: '', tag: '' };
    }
    if (raw && typeof raw === 'object') {
        const part = raw[effectiveMode];
        if (typeof part === 'string') return { pre: part, post: '', tag: '' };
        if (part && typeof part === 'object') {
            return {
                pre: typeof part.pre === 'string' ? part.pre : '',
                post: typeof part.post === 'string' ? part.post : '',
                tag: typeof part.tag === 'string' ? part.tag : '',
            };
        }
    }
    return { pre: '', post: '', tag: '' };
}

/**
 * 读取某类型三态提示词的「包裹标签」（tag）。
 * tag 为空 → 生成时忽略 promptTag，不输出 <tag> 包裹。
 * @param {'prompt'|'order'|'usage'|'moduleData'} type
 * @param {'sync'|'async-body'|'async-alone'} [mode]
 * @returns {string}
 */
function getTristatePromptTag(type, mode) {
    return getTristatePromptConfig(type, mode).tag || '';
}

/**
 * 获取前置提示词（原 getOutputRulePrompt 语义，返回前置段）。
 * @param {'prompt'|'order'|'usage'|'moduleData'} type
 * @param {'sync'|'async-body'|'async-alone'} [mode]
 * @returns {string}
 */
function getOutputRulePrompt(type, mode) {
    const pre = getTristatePromptConfig(type, mode).pre;
    return pre ? `\n${pre}\n\n` : '';
}

/**
 * 获取后置提示词。
 * @param {'prompt'|'order'|'usage'|'moduleData'} type
 * @param {'sync'|'async-body'|'async-alone'} [mode]
 * @returns {string}
 */
function getOutputRulePostPrompt(type, mode) {
    const post = getTristatePromptConfig(type, mode).post;
    return post ? `\n${post}\n\n` : '';
}

/**
 * 构建模块提示词字符串
 * @param {Object} module 模块对象
 * @param {boolean} includePosition 是否包含位置提示词
 * @returns {string} 模块提示词字符串
 */
function buildModulePrompt(module, needTitle = false, needRules = false, includePosition = false, positionPrompt = "") {
    let prompt = needTitle ? `${configManager.MODULE_TITLE_LEFT}${module.name}${configManager.MODULE_TITLE_RIGHT}\n` : '';
    if (needRules) {
        prompt += `> ` + getModuleRules(module, includePosition, true);
    }
    if ((!needTitle || !needRules) && includePosition) {
        prompt += `[${module.name}|...](${positionPrompt || getModulePositionPrompt(module, includePosition)})\n`;
    }
    else {
        prompt += `[${module.name}|...]\n`;
    }
    if (module.outputPosition !== 'embedded' && module.outputPosition !== 'body' && module.outputPosition !== 'body_surround' && !(module.rangeMode === 'specified' || module.itemMax == 1)) {
        prompt += '...\n';
        prompt += `[${module.name}|...]\n`;
    }
    return prompt;
}

function getModuleRules(module, includePosition = false, oneline = false) {
    const positionPrompt = getModulePositionPrompt(module, includePosition);
    const timingPrompt = getModuleTimingPrompt(module);
    const rangePrompt = getRangePrompt(module);
    const outputModePrompt = getOutputModePrompt(module);

    // 构建提示词，如果内容不为空则添加分号分隔
    const parts = [];
    if (timingPrompt) parts.push(timingPrompt);
    if (rangePrompt) parts.push(rangePrompt);
    if (outputModePrompt) parts.push(outputModePrompt);
    if (positionPrompt) parts.push(positionPrompt);

    let prompt = '';
    if (oneline) {
        prompt = parts.length > 0 ? parts.join('; ') + '\n' : '';
    }
    else {
        prompt = parts.length > 0 ? parts.join('\n') + '\n' : '';
    }
    return prompt;
}

function getModulePositionPrompt(module, includePosition = false) {
    return includePosition && module.positionPrompt ? `position:${module.positionPrompt}` : "";
}

function getModuleTimingPrompt(module) {
    return module.timingPrompt ? `trigger:${module.timingPrompt}` : "";
}

/**
 * 获取模块生成数量限制的提示词
 * @param {Object} module 模块对象
 * @returns {string} 数量限制提示词
 */
function getRangePrompt(module) {
    const rangeMode = module.rangeMode || 'specified';

    switch (rangeMode) {
        case 'unlimited':
            return "quantity:∞";
        case 'specified': {
            const maxCount = module.itemMax || 1;
            return `quantity:${maxCount}`;
        }
        case 'range': {
            const minCount = module.itemMin || 0;
            const maxCount = module.itemMax || 1;
            if (minCount === maxCount) {
                return `quantity:${minCount}`;
            } else {
                return `quantity:${minCount}-${maxCount}`;
            }
        }
        default:
            return "";
    }
}

/**
 * 获取模块输出模式的提示词
 * @param {Object} module 模块对象
 * @returns {string} 输出模式提示词
 */
function getOutputModePrompt(module) {
    const outputMode = module.outputMode || 'full';

    switch (outputMode) {
        case 'full':
            return "output mode:全量";
        case 'incremental':
            return "output mode:增量";
        default:
            return "";
    }
}


/**
 * 提取当前上下文的模块数据（{{CONTINUITY_MODULE_DATA}} 与 {{USAGE_GUIDE}} 同源提取）。
 * 提取参数：getContextBottomFilteredModuleConfigs + 生成期楼层截断（genEndFloor）。
 * @param {boolean} [skipEmpty] 构建 contentString 时跳过无数据模块（moduleCount===0）
 * @param {number|null} [anchorFloor] 显式楼层锚点（带参宏预展开用）；非空时直接取该层，不受生成期截断影响
 * @param {{positions?:string[], names?:string[]}|null} [filters] 宏显式筛选（pos:: / only::）；null=默认过滤
 * @returns {Object|null} runModulePipeline 结果；chat 为空时返回 null
 */
function extractModuleDataForPrompt(skipEmpty = false, anchorFloor = null, filters = null) {
    if (!chat || chat.length < 1) return null;
    let endIndex;
    const contextAnchor = getGenerationContextModuleDataAnchor();
    const genEndFloor = getGenerationContextEndFloor();
    if (typeof anchorFloor === 'number' && Number.isFinite(anchorFloor)) {
        // 显式锚点（带参宏）：只夹到聊天范围内，不做任何生成期截断
        endIndex = Math.max(0, Math.min(Math.trunc(anchorFloor), chat.length - 1));
        debugLog(`[生成上下文] moduleData 宏按显式锚点取楼层 ${endIndex}`);
    } else if (contextAnchor === 'latest' || contextAnchor === 'current'
        || (typeof contextAnchor === 'number' && Number.isFinite(contextAnchor))) {
        // 生成期锚点（弹窗/提示词选择）：latest=最新楼层；current=含当前楼层（目标层自身）；数字=指定楼层
        const resolved = contextAnchor === 'latest'
            ? chat.length - 1
            : contextAnchor === 'current'
                ? (typeof genEndFloor === 'number' && genEndFloor >= 0 ? genEndFloor + 1 : chat.length - 1)
                : Math.trunc(contextAnchor);
        endIndex = Math.max(0, Math.min(resolved, chat.length - 1));
        debugLog(`[生成上下文] moduleData 宏按生成期锚点(${contextAnchor}) 取楼层 ${endIndex}`);
    } else {
        const lastMsg = chat[chat.length - 1];
        const isUserMessage = lastMsg.is_user || lastMsg.role === 'user';
        endIndex = chat.length - 1 - (isUserMessage ? 0 : 1);
        // 生成期上下文截断：重新生成模块时，宏只读到「目标层前一楼」的数据（目标层模块正要生成）
        if (typeof genEndFloor === 'number' && genEndFloor >= 0 && genEndFloor < endIndex) {
            endIndex = genEndFloor;
            debugLog(`[生成上下文] moduleData 宏截断到楼层 ${endIndex}`);
        }
        // ⚠️ 临时诊断（定位 module_data 偶发包含末条）：单条 toast 分行显示，实际 endIndex 最醒目
        if (isDebugLogsEnabled()) {
            showToast(
                `[MODULE_DATA诊断]\nchat.length=${chat.length} | 末条idx=${chat.length - 1} | is_user=${lastMsg.is_user} | role=${lastMsg.role} | isUserMessage=${isUserMessage} | genEndFloor=${genEndFloor}\n【实际 endIndex = ${endIndex}】`,
                'info',
                'auto',
            );
        }
    }
    // 提取全部聊天记录的所有模块数据（一次性获取）
    let effectiveFilters = filters;
    if (!effectiveFilters) {
        const ctxModuleNames = getGenerationContextModuleFilterNames();
        if (Array.isArray(ctxModuleNames)) {
            if (ctxModuleNames.length === 0) {
                debugLog('[生成上下文] moduleData 宏按生成配置已屏蔽注入');
                return null;
            }
            effectiveFilters = { names: ctxModuleNames };
        }
    }
    const moduleFilters = getContextBottomFilteredModuleConfigs(effectiveFilters); // 只提取符合条件的模块
    const selectedModuleNames = moduleFilters.map(config => config.name);

    // 一次性获取所有模块数据
    return runModulePipeline({
        range: { start: 0, end: endIndex },
        modules: moduleFilters,
        processType: 'auto',
        selectedModuleNames,
        showModuleNames: true,
        skipEmpty,
    });
}

export function generateModuleDataPrompt(mode, filters = null) {
    return buildModuleDataPrompt(mode, null, filters);
}

/**
 * 按指定楼层锚点生成模块数据提示词（供 {{CONTINUITY_MODULE_DATA::楼层}} 预展开使用）。
 * 输出格式与 generateModuleDataPrompt 完全一致，仅取数楼层由锚点决定。
 * @param {number|'latest'} anchorFloor 楼层号或 'latest'（当前聊天末层）
 * @param {string} [mode] 三态模式；缺省按 getPromptMode 推导
 * @returns {string}
 */
export function generateModuleDataPromptAt(anchorFloor, mode, filters = null) {
    let anchor = null;
    if (anchorFloor === 'latest') {
        anchor = chat && chat.length > 0 ? chat.length - 1 : null;
    } else if (typeof anchorFloor === 'number' && Number.isFinite(anchorFloor)) {
        anchor = anchorFloor;
    }
    return buildModuleDataPrompt(mode, anchor, filters);
}

/**
 * 倒数层定位：与 CONTINUITY_MSG_MODULE_N 完全同口径（N 从 1 起，1 = 最近一个完整回合）。
 * @param {number} n 倒数序号（1 起）
 * @returns {number|null} 绝对楼层；越界返回 null
 */
function getRecentFloor(n) {
    if (!chat || chat.length < 1) return null;
    const idx = Math.trunc(Number(n));
    if (!Number.isFinite(idx) || idx < 1) return null;
    const isUserMessage = chat[chat.length - 1].is_user || chat[chat.length - 1].role === 'user';
    const curIndex = chat.length - 1 - (isUserMessage ? idx : idx + 1);
    return curIndex >= 0 ? curIndex : null;
}

/**
 * {{ccore_module::data::recent::N}}：倒数第 N 个完整回合的「累积模块数据」。
 * 输出格式与 generateModuleDataPrompt 一致，仅取数楼层换成倒数锚点。
 * @param {number} n 倒数序号（1 起）
 * @param {string} [mode] 三态模式；缺省按 getPromptMode 推导
 * @returns {string}
 */
export function generateModuleDataPromptRecent(n, mode, filters = null) {
    const anchorFloor = getRecentFloor(n);
    if (anchorFloor === null) return '';
    return buildModuleDataPrompt(mode, anchorFloor, filters);
}

/** 生成期三态口径（与无参宏在 dryRun 组装时一致）：异步开启=async-alone，否则 sync */
function _generationPromptMode() {
    return configManager.getModuleAsyncConfig().enabled ? 'async-alone' : 'sync';
}

/**
 * {{CONTINUITY_MODULE_DATA::current}}：含当前楼层（目标层自身）的模块数据。
 * @param {number} [mesId] 本次生成的目标楼层
 * @returns {string}
 */
export function generateModuleDataPromptAtCurrent(mesId, filters = null) {
    const anchor = typeof mesId === 'number' && Number.isFinite(mesId) ? Math.max(0, Math.trunc(mesId)) : null;
    return buildModuleDataPrompt(_generationPromptMode(), anchor, filters);
}

/**
 * {{CONTINUITY_MODULE_DATA::default}}：与无参宏原有逻辑一致（目标层前一楼，目标层为 0 时退回默认推导）。
 * 不读取弹窗「楼层记忆」锚点，保证显式写法行为固定。
 * @param {number} [mesId] 本次生成的目标楼层
 * @returns {string}
 */
export function generateModuleDataPromptAtDefault(mesId, filters = null) {
    const anchor = typeof mesId === 'number' && mesId - 1 >= 0 ? mesId - 1 : null;
    return buildModuleDataPrompt(_generationPromptMode(), anchor, filters);
}

/**
 * 把管线结果拼成 module_data 提示词文本（包裹标签 / 前后置规则 / 标题 / replaceVariables）。
 * @param {Object|null} processResult runModulePipeline 结果
 * @param {string} effectiveMode 三态模式
 * @returns {string}
 */
function composeModuleDataPrompt(processResult, effectiveMode) {
    // 包裹标签（三态 tag 配置，空=不输出 <tag> 包裹）
    const promptTag = getTristatePromptTag('moduleData', effectiveMode);
    if (!processResult) return promptTag ? `<${promptTag}>\n</${promptTag}>` : '';
    let moduleDataPrompt = promptTag ? `<${promptTag}>\n` : '';
    moduleDataPrompt += getOutputRulePrompt('moduleData', effectiveMode);
    moduleDataPrompt += `# 最新模块数据\n\n${processResult.contentString}\n`;
    moduleDataPrompt += getOutputRulePostPrompt('moduleData', effectiveMode);
    if (promptTag) moduleDataPrompt += `</${promptTag}>\n`;
    // 替换提示词中的变量
    return replaceVariables(moduleDataPrompt.trim());
}

function buildModuleDataPrompt(mode, anchorFloor, filters = null) {
    try {
        const effectiveMode = mode || getPromptMode();
        // 异步跟随正文（async-body）：只显示 count 非 0 的模块（正文内模块本就在正文里，数据量小）；
        // 同步跟随正文与异步单独生成保持全量输出。
        const processResult = extractModuleDataForPrompt(effectiveMode === 'async-body', anchorFloor, filters);
        return composeModuleDataPrompt(processResult, effectiveMode);
    } catch (error) {
        errorLog('生成模块数据提示词失败:', error);
        return '生成提示词时发生错误：' + error.message;
    }
}

/**
 * 从「外来聊天」（已加载的消息数组 + 该聊天的 chat_metadata）生成 module_data 提示词。
 * 输出格式与 generateModuleDataPrompt 一致；三源（正文 / 楼层 floor / 聊天级条目）与当前聊天一致，
 * 角色/聊天绑定的模块/变量开关按目标聊天解析；只读传入数据，不读写当前聊天缓存，不影响当前打开的聊天。
 * @param {Array} messages 聊天消息数组（不含首行元数据）
 * @param {object} [chatMetadata] 该聊天的 chat_metadata（含 ccore.chatModuleEntries）
 * @param {{charName?:string, chatFile?:string, mode?:string}} [options] 目标聊天的绑定作用域（charName/chatFile）与三态模式
 * @returns {string}
 */
export function generateModuleDataPromptFromChat(messages, chatMetadata, { charName = '', chatFile = '', mode } = {}) {
    try {
        const effectiveMode = mode || getPromptMode();
        if (!Array.isArray(messages) || messages.length < 1) {
            return composeModuleDataPrompt(null, effectiveMode);
        }
        const run = () => {
            const processResult = runModuleDataPipelineForChat(messages, chatMetadata, {
                charName,
                chatFile,
                skipEmpty: effectiveMode === 'async-body',
            });
            return composeModuleDataPrompt(processResult, effectiveMode);
        };
        // 按目标角色 + 聊天文件套用绑定（模块/变量开关），不沿用当前打开聊天的绑定上下文
        return charName ? configManager.withBindingScope({ charName, chatFile }, run) : run();
    } catch (error) {
        errorLog('从聊天生成模块数据提示词失败:', error);
        return '生成提示词时发生错误：' + error.message;
    }
}

/**
 * 只取「数据正文」（contentString，不带标题/标签/输出规则），供 generator 引用注入。
 * @param {Array} messages 聊天消息数组（不含首行元数据）
 * @param {object} [chatMetadata] 该聊天的 chat_metadata（含 ccore.chatModuleEntries）
 * @param {{charName?:string, chatFile?:string, mode?:string}} [options]
 * @returns {string}
 */
export function generateModuleDataBodyFromChat(messages, chatMetadata, { charName = '', chatFile = '', mode } = {}) {
    try {
        const effectiveMode = mode || getPromptMode();
        if (!Array.isArray(messages) || messages.length < 1) return '';
        const run = () => {
            const processResult = runModuleDataPipelineForChat(messages, chatMetadata, {
                charName,
                chatFile,
                skipEmpty: effectiveMode === 'async-body',
            });
            const content = processResult?.contentString || '';
            return content.trim() ? content : '';
        };
        return charName ? configManager.withBindingScope({ charName, chatFile }, run) : run();
    } catch (error) {
        errorLog('从聊天生成模块数据正文失败:', error);
        return '';
    }
}

/**
 * 在目标聊天（消息数组 + chat_metadata）上跑一次 module_data 管线；绑定按 charName/chatFile 作用域解析。
 * 调用方需自行包 withBindingScope（或使用上面的两个导出函数）。
 */
function runModuleDataPipelineForChat(messages, chatMetadata, { charName = '', chatFile = '', skipEmpty = false } = {}) {
    const moduleFilters = getContextBottomFilteredModuleConfigs();
    const selectedModuleNames = moduleFilters.map(config => config.name);
    const endIndex = messages.length - 1;
    return runModulePipeline({
        range: { start: 0, end: endIndex },
        modules: moduleFilters,
        processType: 'auto',
        selectedModuleNames,
        showModuleNames: true,
        skipEmpty,
        cache: 'none',
        chatContext: { messages, chatMetadata },
    });
}
/**
 * 显式筛选（宏 `::pos::…` / `::only::…`）：绕开默认的「位置 + 数据语义」条件。
 * - `positions`：按 outputPosition 命中，保留数据语义条件（全量要求 retainLayers!==0，增量照常）。
 * - `names`：只按模块名命中（大小写不敏感），指名即取，不再套 outputPosition/outputMode/retainLayers。
 *   过滤源是有效启用集 → 被禁用/被绑定关闭的模块取不到（结果自然为空，不做强制启用）。
 * - 两者同时给时取交集；只要给了 names，就不再套数据语义条件。
 * @param {{positions?:string[], names?:string[]}|null} filters
 * @returns {Array<{name:string, compatibleModuleNames:string[]}>|null} null=没有显式筛选
 */
function getExplicitFilteredModuleConfigs(filters) {
    if (!filters || typeof filters !== 'object') return null;
    const positions = Array.isArray(filters.positions) ? filters.positions : [];
    const names = Array.isArray(filters.names)
        ? filters.names.map(n => String(n).trim().toLowerCase()).filter(Boolean)
        : [];
    if (positions.length === 0 && names.length === 0) return null;

    const wantedPositions = new Set(positions);
    const wantedNames = new Set(names);
    let list = configManager.getModules() || [];
    if (wantedPositions.size > 0) {
        list = list.filter(config => wantedPositions.has(config.outputPosition || 'after_body'));
    }
    if (wantedNames.size > 0) {
        list = list.filter(config => wantedNames.has(String(config.name || '').toLowerCase()));
    }
    // 仅按位置筛选时保留数据语义条件；指名时以名字为准
    if (wantedNames.size === 0) {
        list = list.filter(config => config.outputMode === 'incremental' || config.retainLayers !== 0);
    }
    return list.map(config => ({
        name: config.name,
        compatibleModuleNames: config.compatibleModuleNames || [],
    }));
}

function getContextBottomFilteredModuleConfigs(filters = null) {
    // 显式筛选：宏里写了 pos:: / only::，就不再看 after_body/includeInModuleData
    const explicit = getExplicitFilteredModuleConfigs(filters);
    if (explicit) return explicit;
    // 获取所有模块配置
    const allModuleConfigs = configManager.getModules();
    // 过滤出符合条件的模块：after_body 且 outputMode 为 full 且 retainLayers!==0 的模块，
    // 或 includeInModuleData=true 的全量模块（任意 outputPosition），或所有 outputMode 为 incremental 的模块
    const filteredModuleConfigs = allModuleConfigs.filter(config => {
        const result = (((config.outputPosition === 'after_body' || config.includeInModuleData) && config.outputMode === 'full' && config.retainLayers !== 0) ||
            config.outputMode === 'incremental');
        return result;
    });
    // debugLog(`[CUSTOM STYLES] 总模块数: ${allModuleConfigs.length}, 过滤后模块数: ${filteredModuleConfigs.length}`);
    // debugLog(`[CUSTOM STYLES] 过滤后的模块列表: ${filteredModuleConfigs.map(config => config.name).join(', ')}`);
    // 构建模块过滤条件数组
    const moduleFilters = filteredModuleConfigs.map(config => ({
        name: config.name,
        compatibleModuleNames: config.compatibleModuleNames || []
    }));
    return moduleFilters;
}

/**
 * 运行一次「正文模块现算」管线，返回管线结果与构建所需信息。
 * 供 {{CONTINUITY_MSG_MODULE_X}}（倒序 index）与 {{ccore_msg_module}}（直接楼层 mesId）共用。
 * @param {number} endIndex 管线 range 截止楼层
 * @param {string} mode 三态模式（不传则按 getPromptMode 推导）
 * @param {{positions?:string[], names?:string[]}|null} [filters] 宏显式筛选（only:: / pos::）；
 *        给了就**替换**默认的「正文过滤 + 三态过滤」候选集（指名/按位置即取），与累积数据路径同语义。
 */
function runChatModulePipeline(endIndex, mode, filters = null) {
    const moduleUpdateTag = configManager.getGlobalSettings().moduleUpdateTag || "module_update";
    const effectiveMode = mode || getPromptMode();
    /** 全量有效启用集：既用于三态过滤，也随结果返回给 buildChatModuleString 查 retainLayers */
    const modulesData = configManager.getModules() || [];
    const explicitFilters = getExplicitFilteredModuleConfigs(filters);
    let moduleFilters;
    if (explicitFilters) {
        moduleFilters = explicitFilters;
    } else {
        // 三态：按 mode 过滤 getChatFilteredModuleConfigs 的结果（embedded 三态都含）
        const baseFilters = getChatFilteredModuleConfigs();
        const modeFilteredNames = new Set(filterModulesByMode(modulesData, effectiveMode).map(m => m.name));
        moduleFilters = baseFilters.filter(f => modeFilteredNames.has(f.name));
    }
    const selectedModuleNames = moduleFilters.map(config => config.name);
    // 一次性获取所有模块数据
    const processResult = runModulePipeline({
        range: { start: 0, end: endIndex },
        modules: moduleFilters,
        processType: 'auto',
        selectedModuleNames,
        groupByMessage: true,
    });
    return { processResult, modulesData, moduleUpdateTag };
}

/**
 * 从管线结果按楼层分组中挑出 targetIndex 层，构建带 <module_update> 包裹的字符串。
 * @param {Object} processResult runModulePipeline 结果（含 byMessage 分组）
 * @param {number} targetIndex 目标楼层
 * @param {Array} modulesData 全部模块配置
 * @param {string} moduleUpdateTag 包裹标签名
 */
function buildChatModuleString(processResult, targetIndex, modulesData, moduleUpdateTag) {
    const groupedByMessageIndex = processResult.byMessage || {};
    const modulesForThisMessage = groupedByMessageIndex[targetIndex] || [];
    let resultString = '';
    if (modulesForThisMessage.length > 0) {
        let lastModuleName = '';
        modulesForThisMessage.forEach((entry, index) => {
            // 判断模块名是否连续一致
            if (index === 0 || entry.moduleName !== lastModuleName) {
                if (lastModuleName !== '') {
                    resultString += '\n';
                }
                // 第一条或模块名不同时，输出模块名标题
                resultString += `${configManager.MODULE_TITLE_LEFT}${entry.moduleName}${configManager.MODULE_TITLE_RIGHT}\n`;
            }
            // 获取当前entry的模块配置
            const moduleConfig = modulesData.find(module => module.name === entry.moduleName);
            let shouldFilter = false;
            let retainLayers = moduleConfig.retainLayers * 2;
            if (retainLayers >= 0) {
                if (index > retainLayers) {
                    shouldFilter = true;
                }
            }
            if (!shouldFilter) {
                resultString += entry.moduleString + '\n';
            }
            lastModuleName = entry.moduleName;
        });
    }
    return `<${moduleUpdateTag}>\n${resultString}\n</${moduleUpdateTag}>`;
}

export function generateSingleChatModuleData(index, mode, filters = null) {
    try {
        debugLog('[MACRO] 模块内容索引:', index);

        const moduleUpdateTag = configManager.getGlobalSettings().moduleUpdateTag || "module_update";
        if (!chat || chat.length < 1) return `<${moduleUpdateTag}>\n</${moduleUpdateTag}>`;

        // 异步跟随正文：MSG_MODULE_X 输出的是正文后模块（<module_update>），async-body 场景用不上 → 完全空
        const effectiveMode = mode || getPromptMode();
        if (effectiveMode === 'async-body') {
            debugLog('[MACRO] async-body 模式不输出 MSG_MODULE_X（正文后模块不在此宏）');
            return '';
        }

        const isUserMessage = chat[chat.length - 1].is_user || chat[chat.length - 1].role === 'user';
        const endIndex = chat.length - 1 - (isUserMessage ? 0 : 1);

        const { processResult, modulesData } = runChatModulePipeline(endIndex, effectiveMode, filters);

        const curIndex = chat.length - 1 - (isUserMessage ? index : index + 1);
        const prompt = buildChatModuleString(processResult, curIndex, modulesData, moduleUpdateTag);
        // 替换提示词中的变量
        return replaceVariables(prompt.trim());

    } catch (error) {
        errorLog(`生成聊天消息 ${index} 的模块数据提示词失败:`, error);
        return "";
    }
}

/**
 * 生成指定楼层 msId 的模块数据提示词（{{ccore_msg_module}} 自有宏，生成期专用）。
 * 逻辑与 generateSingleChatModuleData 完全同源（runModulePipeline 正文现算 + <module_update> 包裹），
 * 差异仅在定位：CONTINUITY_MSG_MODULE_X 按「从最新倒序」index 定位；本函数直接按 mesId 楼层定位。
 * 由 moduleAiGenerator 通过 setMsgModuleResolver 注入到 variableReplacer，避免循环依赖。
 * @param {number} mesId 目标楼层
 * @param {string} [mode] 三态模式（不传按 getPromptMode）
 * @returns {string}
 */
export function generateChatModuleDataForFloor(mesId, mode, filters = null) {
    try {
        const moduleUpdateTag = configManager.getGlobalSettings().moduleUpdateTag || "module_update";
        if (!chat || chat.length < 1) return `<${moduleUpdateTag}>\n</${moduleUpdateTag}>`;

        const effectiveMode = mode || getPromptMode();
        if (effectiveMode === 'async-body') {
            debugLog('[MACRO] async-body 模式不输出 ccore_msg_module（正文后模块不在此宏）');
            return '';
        }

        // 管线截止到 mesId 层，取 mesId 层分组（反映该层正文已提交的模块数据）
        const endIndex = Math.max(0, Math.min(mesId, chat.length - 1));
        const { processResult, modulesData } = runChatModulePipeline(endIndex, effectiveMode, filters);
        const prompt = buildChatModuleString(processResult, endIndex, modulesData, moduleUpdateTag);
        return replaceVariables(prompt.trim());

    } catch (error) {
        errorLog(`生成楼层 ${mesId} 的模块数据提示词失败:`, error);
        return "";
    }
}
function getChatFilteredModuleConfigs() {
    // 获取所有模块配置
    const allModuleConfigs = configManager.getModules();
    // 过滤出符合条件的模块：after_body 且 outputMode 为 full 的模块，
    // 或 includeInModuleData=true 的全量模块（任意 outputPosition），或所有 outputMode 为 incremental 的模块
    const filteredModuleConfigs = allModuleConfigs.filter(config => {
        const result = (((config.outputPosition === 'after_body' || config.includeInModuleData) && config.outputMode === 'full') ||
            config.outputMode === 'incremental');
        return result;
    });
    // debugLog(`[CUSTOM STYLES] 总模块数: ${allModuleConfigs.length}, 过滤后模块数: ${filteredModuleConfigs.length}`);
    // debugLog(`[CUSTOM STYLES] 过滤后的模块列表: ${filteredModuleConfigs.map(config => config.name).join(', ')}`);
    // 构建模块过滤条件数组
    const moduleFilters = filteredModuleConfigs.map(config => ({
        name: config.name,
        compatibleModuleNames: config.compatibleModuleNames || []
    }));
    return moduleFilters;
}

/**
 * 生成模块组织后的提示词（不包含结构化信息）
 * @returns {string} 模块组织后的提示词
 */
export function generateModulePrompt() {
    try {
        return generateFormalPrompt();
    } catch (error) {
        errorLog('生成模块提示词失败:', error);
        return '生成提示词时发生错误：' + error.message;
    }
}

/**
 * 生成单个模块的提示词文本（供 {{CONTINUITY_PROMPT}} 单模块片段复制等复用）
 * 与 generateFormalPrompt 的逐模块片段保持一致；不含 <prompt> 包裹与 "# 模块配置" 头。
 * 保留 ${变量} 原样（不做变量替换），便于复制后复用/给 AI 审查。
 * @param {Object} module 模块对象
 * @returns {string} 单模块提示词文本
 */
export function generateModulePromptText(module) {
    let prompt = '';
    prompt += `${configManager.MODULE_TITLE_LEFT}${module.name}${module.displayName ? ` (${module.displayName})` : ""}${configManager.MODULE_TITLE_RIGHT}\n`;
    prompt += getModuleRules(module, module.outputPosition === 'specific_position');
    if (module.prompt) {
        prompt += `requirement:${module.prompt}\n`;
    }
    prompt += 'format:' + generateModuleFormat(module);
    prompt += '\n';
    return prompt;
}

/**
 * 生成带有插入设置的提示词
 * @param {Object} insertionSettings 插入设置
 * @param {number} insertionSettings.depth 插入深度
 * @param {string} insertionSettings.role 插入角色
 * @returns {string} 带有插入设置的提示词
 */
export function generatePromptWithInsertion(insertionSettings = DEFAULT_INSERTION_SETTINGS) {
    try {
        const { depth, role } = insertionSettings;
        const prompt = generateFormalPrompt();

        // 生成扩展提示词
        const extensionPrompt = `{
    "depth": ${depth},
    "role": "${role}",
    "content": "${prompt.replace(/"/g, '\\"').replace(/\n/g, '\\n')}"
}`;

        debugLog(`生成带有插入设置的提示词: 深度=${depth}, 角色=${role}`);

        // 使用logger输出生成的扩展提示词
        debugLog('=== Continuity 生成的扩展提示词（带插入设置） ===');
        debugLog(extensionPrompt);
        debugLog('================================================');

        return extensionPrompt;

    } catch (error) {
        errorLog('生成带有插入设置的提示词失败:', error);
        return '生成提示词时发生错误：' + error.message;
    }
}

/**
 * 生成模块结构预览HTML
 * @returns {string} 模块结构预览HTML
 */
export function generateStructurePreview() {
    try {
        const modules = configManager.getModules() || [];
        debugLog('生成模块结构预览，模块数量:', modules.length);

        // 过滤掉未启用的模块
        const enabledModules = modules.filter(module => module.enabled !== false);

        if (enabledModules.length === 0) {
            return '<div class="structure-item">暂无启用的模块配置</div>';
        }

        let structureHTML = '';

        enabledModules.forEach((module, index) => {
            const moduleNumber = index + 1;

            structureHTML += `<div class="structure-item">
                <div class="structure-module-name">${moduleNumber}. ${module.name}</div>`;

            if (module.variables && module.variables.length > 0) {
                structureHTML += '<div class="structure-variables">';
                module.variables.forEach(variable => {
                    const description = variable.description ? ` - ${variable.description}` : '';
                    structureHTML += `<div class="structure-variable">• ${variable.name}${description}</div>`;
                });
                structureHTML += '</div>';
            }

            // 添加模块格式预览
            const variablesPreview = module.variables && module.variables.length > 0
                ? module.variables.map(v => `${v.name}:值`).join('|')
                : '';

            const moduleFormat = variablesPreview
                ? `[${module.name}|${variablesPreview}]`
                : `[${module.name}]`;

            structureHTML += `<div style="margin-top: 5px; font-size: 11px; color: rgba(255,255,255,0.6);">格式：${moduleFormat}</div>`;

            structureHTML += '</div>';
        });

        infoLog('模块结构预览生成成功');
        return structureHTML;

    } catch (error) {
        errorLog('生成模块结构预览失败:', error);
        return '<div class="structure-item">生成预览时发生错误</div>';
    }
}

/**
 * 复制提示词到剪贴板
 * @param {string} text 要复制的文本
 */
export function copyToClipboard(text, info) {
    try {
        navigator.clipboard.writeText(text).then(() => {
            infoLog(info);
            toastr.success(info);
        }).catch(err => {
            errorLog('复制到剪贴板失败:', err);
            toastr.error('复制失败，请手动复制');
        });
    } catch (error) {
        errorLog('复制到剪贴板失败:', error);
        // 备用方法：使用textarea方式复制
        const textarea = document.createElement('textarea');
        textarea.value = text;
        document.body.appendChild(textarea);
        textarea.select();
        try {
            document.execCommand('copy');
            infoLog(info + '（备用方法）');
            toastr.success(info);
        } catch (err) {
            errorLog('备用复制方法也失败:', err);
            toastr.error('复制失败，请手动复制');
        }
        document.body.removeChild(textarea);
    }
}
