// 输出构建管线步骤
import configManager from '../../singleton/configManager.js';
import { debugLog } from '../../utils/logger.js';
import { IdentifierParser } from '../../utils/identifierParser.js';
import { formatIdValue } from '../../utils/numberParser.js';
import { normalizeModules } from './normalize.js';
import { sortModulesByPromptOrder, findModuleConfigForName } from '../../config/moduleIdentityCore.js';
import { createMergeStepState, mergeStep, mergeModulesToState } from './mergeStep.js';

/**
 * HTML转义函数 - 将特殊字符转换为HTML实体，确保标签显示为文本
 * @param {string} text - 需要转义的文本
 * @returns {string} 转义后的文本
 */
export function htmlEscape(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

/**
 * 将模块按模块名和标识符分组
 * @param {Array} modules 标准化后的模块数组
 * @returns {Object} 分组后的模块对象
 */
export function groupModulesByIdentifier(modules, needSort = false) {
    const groups = {};
    const modulesData = configManager.getModules() || [];

    modules.forEach(module => {
        const moduleName = module.moduleName;
        let identifier = 'default';

        const moduleConfig = modulesData.find(config => config.name === moduleName);

        if (moduleConfig) {
            const primaryIdentifiers = moduleConfig.variables
                .filter(variable => variable.isMainIdentifier || variable.isIdentifier)
                .map(variable => variable.name);

            const backupIdentifiers = moduleConfig.variables
                .filter(variable => variable.isBackupIdentifier)
                .map(variable => variable.name);

            if (primaryIdentifiers.length > 0) {
                const identifierValues = primaryIdentifiers.map(id => {
                    const value = module.variables[id];
                    return value !== undefined ? IdentifierParser.parseMultiValues(value) : undefined;
                });

                if (identifierValues.every(values => values !== undefined && values.length > 0)) {
                    const normalizedValues = identifierValues.map(values =>
                        values.sort().join('|')
                    );
                    identifier = normalizedValues.join('__');
                } else {
                    if (backupIdentifiers.length > 0) {
                        const backupValues = backupIdentifiers.map(id => {
                            const value = module.variables[id];
                            return value !== undefined ? IdentifierParser.parseMultiValues(value) : undefined;
                        });

                        if (backupValues.every(values => values !== undefined && values.length > 0)) {
                            const normalizedValues = backupValues.map(values =>
                                values.sort().join('|')
                            );
                            identifier = normalizedValues.join('__');
                        } else {
                            const allValues = Object.values(module.variables).join('__');
                            identifier = allValues || 'default';
                        }
                    } else {
                        const allValues = Object.values(module.variables).join('__');
                        identifier = allValues || 'default';
                    }
                }
            } else if (backupIdentifiers.length > 0) {
                const backupValues = backupIdentifiers.map(id => {
                    const value = module.variables[id];
                    return value !== undefined ? IdentifierParser.parseMultiValues(value) : undefined;
                });

                if (backupValues.every(values => values !== undefined && values.length > 0)) {
                    const normalizedValues = backupValues.map(values =>
                        values.sort().join('|')
                    );
                    identifier = normalizedValues.join('__');
                } else {
                    const allValues = Object.values(module.variables).join('__');
                    identifier = allValues || 'default';
                }
            } else {
                identifier = 'default';
            }
        } else {
            identifier = 'default';
        }

        const groupKey = `__MODULE_GROUP__${moduleName}__IDENTIFIER__${identifier}__`;

        if (!groups[groupKey]) {
            groups[groupKey] = [];
        }
        groups[groupKey].push(module);
    });

    if (needSort) {
        Object.keys(groups).forEach(groupKey => {
            groups[groupKey].sort((a, b) => {
                const aIndex = a.messageIndex || 0;
                const bIndex = b.messageIndex || 0;
                return aIndex - bIndex;
            });
        });
    }

    return groups;
}

/**
 * 按顺序合并模块
 * @param {Array} modules 模块数组
 * @returns {Object} 合并后的模块数据
 */
export function mergeModulesByOrder(modules, moduleConfig) {
    if (modules.length === 0) {
        return null;
    }

    const isIncremental = moduleConfig && moduleConfig.outputMode === 'incremental';

    const lastModule = modules[modules.length - 1];
    const merged = {
        ...lastModule,
        variables: {},
        timeline: []
    };

    // 增量模块：dedup 把同值楼层合并成一条，messageIndexHistory 记录所有同值楼层，
    // 但 messageIndex 被 dedup 的 diff>2 门槛推到了最新。这里取 history 的最小值，
    // 让显示楼层回到「与最新内容相同的最早那条」。
    if (isIncremental && Array.isArray(lastModule.messageIndexHistory) && lastModule.messageIndexHistory.length > 0) {
        merged.messageIndex = Math.min(...lastModule.messageIndexHistory);
    }

    // 从空状态逐步合并（复用 mergeStep 纯函数，行为与旧逻辑逐 item 一致）
    const state = mergeModulesToState(modules, isIncremental);
    merged.variables = state.cumulativeVariables;
    merged.timeline = state.timeline;

    debugLog('[ModuleMerge] 合并后的模块数据:', merged);
    return merged;
}

/**
 * 构建模块字符串
 * @param {Object} moduleData 模块数据
 * @param {Object} moduleConfig 模块配置
 * @param {boolean} isIncremental 是否增量模式
 * @returns {string} 模块字符串
 */
export function buildModuleString(moduleData, moduleConfig, isIncremental = false) {
    let moduleStr = `[${moduleData.moduleName}`;

    if (moduleConfig && moduleConfig.variables) {
        if (isIncremental) {
            const identifierVariables = moduleConfig.variables.filter(variable => variable.isIdentifier);
            const backupIdentifierVariables = moduleConfig.variables.filter(variable => variable.isBackupIdentifier);
            const variablesToInclude = [...identifierVariables, ...backupIdentifierVariables];

            const changedKeys = moduleData.changedKeys || [];

            const includedVariables = new Set();

            variablesToInclude.forEach(variable => {
                includedVariables.add(variable.name);
            });

            // 摘要模式：完整保留变量始终包含（即使本轮未变），保持索引完整
            if (moduleConfig.summaryMode === true) {
                moduleConfig.variables.filter(v => v.keepFull === true).forEach(v => includedVariables.add(v.name));
            }

            changedKeys.forEach(key => {
                includedVariables.add(key);
            });

            moduleConfig.variables.forEach(variable => {
                if (includedVariables.has(variable.name)) {
                    let value = String(moduleData.variables[variable.name] !== undefined ? moduleData.variables[variable.name] : '') || '';
                    if (variable.name === 'id') {
                        value = formatIdValue(value);
                    }
                    moduleStr += `|${variable.name}:${value}`;
                }
            });
        } else {
            const variables = moduleConfig.variables || [];
            // 摘要模式：只输出主键/标识 + 完整保留变量（省 token，让 MODULE_DATA 自身成索引）；
            // 其余变量省略，需要完整值可用引用语法 [[模块名|主键|字段]] 召回
            const included = moduleConfig.summaryMode === true
                ? variables.filter(v => v.isIdentifier || v.isBackupIdentifier || v.keepFull === true)
                : variables;
            included.forEach(variable => {
                let value = String(moduleData.variables[variable.name] !== undefined ? moduleData.variables[variable.name] : '') || '';
                if (variable.name === 'id') {
                    value = formatIdValue(value);
                }
                moduleStr += `|${variable.name}:${value}`;
            });
        }
    } else {
        Object.keys(moduleData.variables).sort().forEach(key => {
            const value = String(moduleData.variables[key] !== undefined ? moduleData.variables[key] : '') || '';
            moduleStr += `|${key}:${value}`;
        });
    }

    moduleStr += ']';
    return moduleStr;
}

/**
 * 将结构化的模块数据转换为字符串
 * @param {Object} structuredModules 按模块名分组的结构化数据
 * @param {boolean} showModuleNames 是否显示模块名
 * @param {boolean} showProcessInfo 是否显示处理信息
 * @param {boolean} showRule 是否显示规则
 * @param {boolean} skipEmpty 跳过无数据模块（moduleCount===0，如异步跟随正文时的 MODULE_DATA）
 * @returns {string} 转换后的模块字符串
 */
export function buildModulesString(structuredModules, showModuleNames = false, showProcessInfo = false, showRule = false, skipEmpty = false) {
    let result = '';

    const allModuleConfigs = configManager.getModules() || [];
    const sortedModuleConfigs = sortModulesByPromptOrder(allModuleConfigs);

    sortedModuleConfigs.forEach(moduleConfig => {
        const moduleName = moduleConfig.name;
        const moduleData = structuredModules[moduleName];

        if (moduleData) {
            // 异步跟随正文：只显示有数据（count 非 0）的模块
            if (skipEmpty && moduleData.moduleCount === 0) return;

            const { processType, data } = moduleData;

            result += getModuleDataRuleString(moduleConfig, moduleData, processType, showModuleNames, showProcessInfo, showRule);

            if (Array.isArray(data)) {
                data.forEach(item => {
                    if (!item.shouldHide) {
                        if (showProcessInfo) {
                            result += `#${item.moduleData.messageIndex} `;
                        }
                        result += `${item.moduleString || item}\n`;
                    }
                });
                result += '\n';
            } else if (typeof data === 'string') {
                result += data + '\n\n';
            }

        } else if (!showProcessInfo && !skipEmpty) {
            result += getModuleDataRuleString(moduleConfig, moduleData, null, showModuleNames, showProcessInfo, showRule);
        }
    });

    return result.trim();
}

/**
 * 获取模块数据规则字符串（仅 showModuleNames=true 时输出内容；其余调用 showModuleNames=false 完全跳过）。
 *
 * ⚠️ showAllRules=true（用户设定，2026-08-25）：
 *   - true  → 不再跳过 body / body_surround / specific_position 三个位置的模块标题+`> stats` 头，
 *             即这些位置的模块也输出「模块标题 + stats:count/next_id」。
 *   - false → 这三个位置提前 return ""（只跳过头部，模块数据条目本身在 buildModulesString 里仍照常输出）。
 * 影响入口：仅 `{{CONTINUITY_MODULE_DATA}}` 宏（generateModuleDataPrompt，showModuleNames=true）与
 *         Toolbox 提取预览；其余（文内/消息底部/上下文底部 UI、ORDER/MSG_MODULE 宏、自动生成）不受影响。
 * 注意：这里只影响头部标题/stats，不含规则文本（规则在 `showRule` 分支，宏调用默认 false）。
 */
function getModuleDataRuleString(moduleConfig, moduleData, processType, showModuleNames, showProcessInfo, showRule) {
    let result = '';
    const showAllRules = true;
    if (showModuleNames) {
        if (!showAllRules && (moduleConfig.outputPosition === 'body' || moduleConfig.outputPosition === 'body_surround' || moduleConfig.outputPosition === 'specific_position')) {
            return result;
        }
        result += `${configManager.MODULE_TITLE_LEFT}${moduleConfig.name}${moduleConfig.displayName ? ` (${moduleConfig.displayName})` : ""}${configManager.MODULE_TITLE_RIGHT}\n`;
        result += `> stats:count=${moduleData?.moduleCount || 0}`;
        const hasIdVariable = moduleConfig.variables && moduleConfig.variables.some(variable => variable.name === 'id');
        if (moduleData && (moduleData.isIncremental && hasIdVariable && moduleData.maxId !== undefined)) {
            result += `,next_id=${moduleData.maxId + 1}`;
        }
        else if (hasIdVariable) {
            result += `,next_id=1`;
        }
        if (showProcessInfo && processType) {
            let processInfo = '';
            switch (processType) {
                case 'incremental':
                    processInfo = '(增量处理)';
                    break;
                case 'full_without_config':
                    processInfo = '(全量处理 - 无配置)';
                    break;
                default:
                    processInfo = '(全量处理)';
            }
            result += `${processInfo}`;
        }
        result += `\n`;
        if (!showProcessInfo && showRule) {
            result += `> [INSTRUCTION]\n`;
            if (moduleConfig.contentPrompt) {
                result += `> usage:${moduleConfig.contentPrompt}\n`;
            }
            if (moduleConfig.prompt) {
                result += `> requirement:${moduleConfig.prompt}\n`;
            }

            let formatPrompt = '';
            if (moduleConfig.variables && moduleConfig.variables.length > 0) {
                const variableDescriptions = moduleConfig.variables.map(variable => {
                    const variableName = variable.name;
                    const variableDesc = variable.description ? `${variable.description}` : '';
                    return `${module.outputMode === 'full' ? '' : variable.isIdentifier ? '*' : variable.isBackupIdentifier ? '^' : ''}${variableName}:${variableDesc}`;
                }).join('|');
                formatPrompt += `[${moduleConfig.name}|${variableDescriptions}]\n`;
            } else {
                formatPrompt += `[${moduleConfig.name}]\n`;
            }
            result += `> format:${formatPrompt}`;
        }
    }
    result += moduleData ? '' : '\n';
    return result;
}

/**
 * 处理原生模块提取
 */
export function processExtractModules(rawModules, selectedModuleNames, returnString) {
    const modules = rawModules;

    // 提升到过滤回调外，避免每个模块都深拷贝全部模块 + 解析绑定
    const modulesData = configManager.getRenderableModules ? configManager.getRenderableModules() : (configManager.getModules() || []);
    const filteredModules = modules.filter(module => {
        if (!selectedModuleNames || selectedModuleNames.length === 0) {
            return true;
        }

        const originalModuleName = module.raw.slice(1, module.raw.indexOf('|') > 0 ? module.raw.indexOf('|') : module.raw.length - 1);

        return selectedModuleNames.some(selectedModuleName => {
            if (selectedModuleName === originalModuleName) {
                return true;
            }

            const moduleConfig = findModuleConfigForName(modulesData, selectedModuleName);
            if (moduleConfig && moduleConfig.compatibleModuleNames) {
                return moduleConfig.compatibleModuleNames.includes(originalModuleName);
            }

            return false;
        });
    });

    let resultContent = '';
    const displayTitle = '原生模块提取结果';

    resultContent = filteredModules.map(module => module.raw).join('\n');

    return { resultContent, displayTitle };
}

/**
 * 处理标准化后的模块
 */
export function processProcessedModules(rawModules, selectedModuleNames, returnString) {
    const moduleGroups = normalizeModules(rawModules, selectedModuleNames);

    const filteredModules = Object.values(moduleGroups).flat();

    let resultContent = '';
    const displayTitle = '整理后模块结果';

    // 提升到 map 回调外，避免每个模块都解析绑定
    const modulesData = configManager.getRenderableModules ? configManager.getRenderableModules() : (configManager.getModules() || []);
    const processedModules = filteredModules.map(module => {
        const moduleConfig = findModuleConfigForName(modulesData, module.moduleName);

        if (!moduleConfig) {
            return module.raw;
        }

        let moduleString = `[${module.moduleName}`;

        moduleConfig.variables.forEach(variable => {
            let varValue = module.variables[variable.name] || '';
            moduleString += `|${variable.name}:${varValue}`;
        });

        moduleString += ']';

        return moduleString;
    });

    resultContent = processedModules.join('\n');

    return { resultContent, displayTitle };
}

/**
 * 处理增量更新模块
 */
export function processIncrementalModules(modules, moduleConfig) {
    const moduleGroups = groupModulesByIdentifier(modules, true);

    const resultItems = [];

    let maxId = 0;
    const hasIdVariable = moduleConfig.variables.some(variable => variable.name === 'id');

    const moduleGroupsArray = Object.entries(moduleGroups);

    moduleGroupsArray.sort(([keyA, modulesA], [keyB, modulesB]) => {
        const moduleA = modulesA[0];
        const moduleB = modulesB[0];

        if (hasIdVariable) {
            const idValueA = moduleA.variables.id;
            if (idValueA) {
                const idNumA = parseInt(idValueA, 10);
                if (!isNaN(idNumA) && idNumA > maxId) {
                    maxId = idNumA;
                }
            }
            const idValueB = moduleB.variables.id;
            if (idValueB) {
                const idNumB = parseInt(idValueB, 10);
                if (!isNaN(idNumB) && idNumB > maxId) {
                    maxId = idNumB;
                }
            }
        }

        // 排序键：取该 identifier 组内【最早出现楼层】（min over 组内所有模块的 messageIndexHistory）。
        // 不用 moduleA.messageIndex：dedup 的 diff>2 门槛会把同值 run 的 messageIndex 推到最新楼层，
        // 导致单值 id（如某 id 全程同值，mi 被推到最新）排序错位到末尾。取最早楼层与显示语义一致。
        const earliestA = Math.min(...modulesA.flatMap(m => m.messageIndexHistory || [m.messageIndex]));
        const earliestB = Math.min(...modulesB.flatMap(m => m.messageIndexHistory || [m.messageIndex]));
        return earliestA - earliestB;
    });

    debugLog('处理增量更新模块', moduleGroupsArray);

    // 提升到循环外，避免每组都深拷贝全部模块 + 解析绑定
    const modulesData = configManager.getRenderableModules ? configManager.getRenderableModules() : (configManager.getModules() || []);
    for (const [moduleKey, moduleList] of moduleGroupsArray) {
        const match = moduleKey.match(/^__MODULE_GROUP__(.*?)__IDENTIFIER__(.*?)__$/);
        if (!match) continue;
        const [, moduleName, identifier] = match;

        const currentModuleConfig = findModuleConfigForName(modulesData, moduleName);

        if (currentModuleConfig && currentModuleConfig.outputMode === 'incremental') {
            debugLog('处理增量更新模块', moduleName + ':' + identifier, '合并模块按顺序', moduleList);

            const mergedModule = mergeModulesByOrder(moduleList, currentModuleConfig);
            mergedModule.isIncremental = true;

            let shouldHide = false;
            for (const variable of currentModuleConfig.variables) {
                if (variable.isHideCondition) {
                    const variableValue = mergedModule.variables[variable.name];
                    if (variableValue) {
                        if (variable.hideConditionValues.some(hideValue => variableValue.includes(hideValue))) {
                            shouldHide = true;
                            break;
                        }
                    }
                }
            }

            const moduleString = buildModuleString(mergedModule, currentModuleConfig);
            mergedModule.shouldHide = shouldHide;
            mergedModule.moduleString = moduleString;

            mergedModule.timeline.forEach(module => {
                module.shouldHide = shouldHide;
                module.moduleString = buildModuleString(module, currentModuleConfig, true);
            });

            resultItems.push({
                moduleName,
                identifier,
                moduleData: mergedModule,
                moduleString,
                maxId: maxId > 0 ? maxId : 1,
                shouldHide: shouldHide,
            });
        }
    }

    return resultItems;
}

/**
 * 处理全量更新模块
 */
export function processFullModules(modules, options = {}) {
    const modulesByModuleName = {};
    modules.forEach(module => {
        const moduleName = module.moduleName;
        if (!modulesByModuleName[moduleName]) {
            modulesByModuleName[moduleName] = [];
        }
        modulesByModuleName[moduleName].push(module);
    });

    const resultItems = [];

    // 提升到循环外，避免每组都解析绑定
    const modulesData = configManager.getRenderableModules ? configManager.getRenderableModules() : (configManager.getModules() || []);
    for (const [moduleName, allModulesOfName] of Object.entries(modulesByModuleName)) {
        const moduleConfig = findModuleConfigForName(modulesData, moduleName);
        if (!moduleConfig || moduleConfig.outputMode !== 'full') continue;

        debugLog(`处理模块：${moduleName}`);

        const retainMode = moduleConfig.retainMode || 'floor';
        const retainLayers = moduleConfig.retainLayers === undefined ? -1 : parseInt(moduleConfig.retainLayers, 10);
        debugLog(`retainMode=${retainMode} retainLayers值：${retainLayers}`);

        let filteredModules = allModulesOfName;
        debugLog(`原始模块数量：${allModulesOfName.length}`);
        debugLog(`模块messageIndex列表：${allModulesOfName.map(m => m.messageIndex).join(', ')}`);
        const maxMessageIndex = Math.max(...allModulesOfName.map(m => m.messageIndex));
        debugLog(`最大messageIndex：${maxMessageIndex}`);

        if (retainMode === 'variable') {
            // 按变量保留：按 retainGroupBy 指定的单个变量值分组，各组独立保留最近 retainCount 条。
            // 变量为空的条目归入空 key 组（不丢弃）。0=全隐藏；负=全保留。
            const retainCount = moduleConfig.retainCount === undefined ? -1 : parseInt(moduleConfig.retainCount, 10);
            const retainGroupBy = (moduleConfig.retainGroupBy || '').trim();
            if (retainCount === 0) {
                filteredModules.forEach(m => { m.shouldHide = true; });
            } else if (retainCount > 0) {
                const groups = new Map();
                filteredModules.forEach(m => {
                    const key = retainGroupBy ? String(m.variables?.[retainGroupBy] ?? '') : '__all__';
                    if (!groups.has(key)) groups.set(key, []);
                    groups.get(key).push(m);
                });
                groups.forEach(list => {
                    const sorted = [...list].sort((a, b) => b.messageIndex - a.messageIndex);
                    sorted.forEach((m, i) => { m.shouldHide = i >= retainCount; });
                });
            } else {
                filteredModules.forEach(m => { m.shouldHide = false; });
            }
        } else if (retainMode === 'count') {
            // 按「去重后条目数」裁剪：按 messageIndex 降序保留最近 retainCount 条；0=全隐藏；负=全保留
            const retainCount = moduleConfig.retainCount === undefined ? -1 : parseInt(moduleConfig.retainCount, 10);
            if (retainCount === 0) {
                filteredModules.forEach(m => { m.shouldHide = true; });
            } else if (retainCount > 0) {
                const sorted = [...filteredModules].sort((a, b) => b.messageIndex - a.messageIndex);
                sorted.forEach((m, i) => { m.shouldHide = i >= retainCount; });
            } else {
                filteredModules.forEach(m => { m.shouldHide = false; });
            }
        } else {
            // 按层数裁剪：retainLayerBasis 决定「层」的锚点口径
            const retainBasis = moduleConfig.retainLayerBasis || 'chat';
            if (retainLayers === 0) {
                filteredModules.forEach(module => { module.shouldHide = true; });
            } else if (retainLayers > 0) {
                if (retainBasis === 'module-appearance') {
                    // 最近 N 个「该模块出现过的不同楼层」
                    const distinctFloors = [...new Set(filteredModules.map(m => m.messageIndex))].sort((a, b) => b - a);
                    const keptFloors = new Set(distinctFloors.slice(0, retainLayers));
                    filteredModules.forEach(module => {
                        module.shouldHide = !keptFloors.has(module.messageIndex);
                    });
                } else {
                    // chat：锚点=聊天最新楼层（缺省回退到本模块最大楼层）；module：锚点=本模块最大楼层
                    const anchor = retainBasis === 'chat' && Number.isFinite(options.chatMaxMessageIndex)
                        ? options.chatMaxMessageIndex
                        : maxMessageIndex;
                    filteredModules.forEach(module => {
                        module.shouldHide = module.messageIndex < anchor - retainLayers;
                    });
                }
            } else {
                filteredModules.forEach(module => { module.shouldHide = false; });
            }
        }

        // sortPriority=floor：跳过分组，条目按楼层真正交错输出；其余按标识符聚块。
        const moduleGroups = moduleConfig.sortPriority === 'floor'
            ? { [`__MODULE_GROUP__${moduleName}__IDENTIFIER__default__`]: filteredModules }
            : groupModulesByIdentifier(filteredModules);

        for (const [moduleKey, moduleList] of Object.entries(moduleGroups)) {
            const match = moduleKey.match(/^__MODULE_GROUP__(.*?)__IDENTIFIER__(.*?)__$/);
            if (!match) continue;
            const [, , identifier] = match;

            debugLog(`处理模块组：${moduleName}，标识符：${identifier}`);

            for (const module of moduleList) {
                let shouldHide = module.shouldHide !== undefined ? module.shouldHide : false;
                if (!shouldHide) {
                    for (const variable of moduleConfig.variables) {
                        if (variable.isHideCondition) {
                            const variableValue = module.variables[variable.name];
                            if (variableValue) {
                                if (variable.hideConditionValues.some(hideValue => variableValue.includes(hideValue))) {
                                    shouldHide = true;
                                    break;
                                }
                            }
                        }
                    }
                }

                const moduleString = buildModuleString(module, moduleConfig);
                module.shouldHide = shouldHide;
                module.moduleString = moduleString;

                resultItems.push({
                    moduleName,
                    identifier,
                    moduleData: module,
                    moduleString,
                    shouldHide: shouldHide
                });
            }
        }
    }

    return resultItems;
}

/**
 * 自动根据模块配置判断处理方式
 */
export function processAutoModules(rawModules, selectedModuleNames, options = {}) {
    debugLog('开始自动处理模块');

    const moduleGroups = normalizeModules(rawModules, selectedModuleNames);

    const structuredResult = {};

    // 提升到循环外，避免每组都解析绑定
    const modulesData = configManager.getRenderableModules ? configManager.getRenderableModules() : (configManager.getModules() || []);
    Object.keys(moduleGroups).forEach(moduleName => {
        const moduleGroup = moduleGroups[moduleName];

        const moduleConfig = findModuleConfigForName(modulesData, moduleName);

        let processType = 'full';
        let resultData;

        if (moduleConfig) {
            const outputMode = moduleConfig.outputMode || 'full';
            processType = outputMode;

            if (outputMode === 'incremental') {
                resultData = processIncrementalModules(moduleGroup, moduleConfig);
            } else {
                resultData = processFullModules(moduleGroup, options);
            }

            let maxId = null;
            debugLog(`处理模块获取maxId：`, resultData);
            if (processType === 'incremental' && Array.isArray(resultData) && resultData.length > 0) {
                const maxIds = resultData.map(item => item.maxId).filter(id => id !== null);
                if (maxIds.length > 0) {
                    maxId = Math.max(...maxIds);
                }
            }

            structuredResult[moduleName] = {
                processType: processType,
                data: resultData,
                moduleCount: Array.isArray(resultData) ? resultData.filter(item => !item.shouldHide).length : resultData.length,
                moduleConfig: moduleConfig,
                isIncremental: processType === 'incremental',
                maxId: maxId,
            };
        }

    });

    return structuredResult;
}
