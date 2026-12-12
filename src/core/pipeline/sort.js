// 排序与层级压缩管线步骤
import configManager from '../../singleton/configManager.js';
import { debugLog, errorLog } from '../../utils/logger.js';
import { IdentifierParser } from '../../utils/identifierParser.js';
import { convertAlphaNumericId } from '../../utils/numberParser.js';
import { idCompletionToState } from './idCompletionStep.js';
import { compressLevelToState } from './levelCompressionStep.js';

/**
 * 判断字符串是否可以转换为数值
 * @param {string} str 要检查的字符串
 * @returns {boolean} 是否可以转换为数值
 */
export function isNumeric(str) {
    if (typeof str !== 'string') {
        return false;
    }
    return !isNaN(str) && !isNaN(parseFloat(str));
}

/**
 * 获取模块的标识符信息
 * @param {Object} module - 模块对象
 * @param {Array} modulesData - 所有模块配置数组
 * @returns {Object} 包含identifierValue、isTimeIdentifier和hasValidIdentifier的对象
 */
/**
 * 解析排序上下文：按 moduleName 预解析配置与标识符变量描述，避免在比较器里反复 find/filter/toLowerCase。
 * 返回一个带 get(moduleName) 的上下文对象；同一组内 moduleName 恒定，O(1) 命中，也兼容混合模块数组。
 */
function resolveSortContext(modulesData) {
    const configIndex = new Map();
    modulesData.forEach(config => configIndex.set(config.name, config));

    const ctxCache = new Map();
    return {
        get(moduleName) {
            if (ctxCache.has(moduleName)) return ctxCache.get(moduleName);

            const config = configIndex.get(moduleName);
            let ctx = null;
            if (config && Array.isArray(config.variables)) {
                const primary = config.variables
                    .filter(variable => variable.isMainIdentifier || variable.isIdentifier)
                    .map(variable => ({ name: variable.name, isTime: variable.name.toLowerCase().includes('time') }));
                const backup = config.variables
                    .filter(variable => variable.isBackupIdentifier)
                    .map(variable => ({ name: variable.name, isTime: variable.name.toLowerCase().includes('time') }));
                ctx = { primary, backup, priority: config.sortPriority || 'auto' };
            }

            ctxCache.set(moduleName, ctx);
            return ctx;
        },
    };
}

/**
 * 读取单个标识符变量的原始值（id 变量做字母数字转换）
 */
function readIdentifierValue(module, name) {
    let value = module.variables?.[name] || '';
    if (name.toLowerCase() === 'id' && typeof value === 'string' && value.trim()) {
        value = convertAlphaNumericId(value);
    }
    return value;
}

/**
 * 计算模块的标识符信息（纯函数，上下文由外部预解析）
 */
function computeIdentifierInfo(module, ctx) {
    let identifierValue = '';
    let isTimeIdentifier = false;
    let hasValidIdentifier = false;

    if (!ctx) {
        return { identifierValue, isTimeIdentifier, hasValidIdentifier };
    }

    const computeBackup = () => {
        if (ctx.backup.length === 0) return;
        const backupValues = ctx.backup.map(variable => {
            if (variable.isTime) isTimeIdentifier = true;
            return readIdentifierValue(module, variable.name);
        });
        if (backupValues.some(val => val)) {
            identifierValue = backupValues.join('__');
            hasValidIdentifier = true;
        }
    };

    if (ctx.primary.length > 0) {
        const primaryValues = ctx.primary.map(variable => {
            if (variable.isTime) isTimeIdentifier = true;
            return readIdentifierValue(module, variable.name);
        });

        if (primaryValues.some(val => val)) {
            identifierValue = primaryValues.join('__');
            hasValidIdentifier = true;
        } else {
            computeBackup();
        }
    } else {
        computeBackup();
    }

    return { identifierValue, isTimeIdentifier, hasValidIdentifier };
}

/**
 * 取模块的可排序时间戳（用于时间型标识符比较），无效返回 undefined
 */
function getTimeSortValue(module) {
    const timeData = module.timeData;
    if (!timeData || !timeData.isValid) return undefined;
    const usable = (timeData.isComplete || (!timeData.isComplete && timeData.startTime?.hasDate))
        && timeData.startTime?.timestamp !== undefined;
    if (!usable) return undefined;

    if (timeData.isRange && timeData.endTime?.timestamp !== undefined) {
        return (timeData.startTime.timestamp + timeData.endTime.timestamp) / 2;
    }
    return timeData.startTime.timestamp;
}

/**
 * 计算单个模块的排序键（decorate）。重活只做一次，比较器只读字段。
 */
function computeSortKey(module, ctx) {
    const info = computeIdentifierInfo(module, ctx);
    const key = {
        moduleName: module.moduleName,
        messageIndex: module.messageIndex,
        hasValidIdentifier: info.hasValidIdentifier,
        isTimeIdentifier: info.isTimeIdentifier,
        identifierValue: info.identifierValue,
        numericValue: undefined,
        timeValue: undefined,
        priority: ctx?.priority || 'auto',
    };

    if (key.hasValidIdentifier && !key.isTimeIdentifier) {
        const range = parseIdRange(key.identifierValue);
        if (range) {
            key.numericValue = (parseFloat(range.start) + parseFloat(range.end)) / 2;
        } else if (isNumeric(key.identifierValue)) {
            key.numericValue = parseFloat(key.identifierValue);
        }
    }

    if (key.isTimeIdentifier) {
        key.timeValue = getTimeSortValue(module);
    }

    return key;
}

/**
 * 纯比较器：只读排序键，不访问配置。
 * priority：auto=现状混合逻辑；identifier=强制主/副键优先；floor=强制按楼层。
 */
function compareSortKeys(a, b) {
    // 按层优先：直接楼层序
    if (a.priority === 'floor' || b.priority === 'floor') {
        return a.messageIndex - b.messageIndex;
    }

    // 主/副键优先：有标识符的在前，再按 时间 > 数值 > 字符串 比较，楼层兜底
    if (a.priority === 'identifier' || b.priority === 'identifier') {
        if (a.hasValidIdentifier && !b.hasValidIdentifier) return -1;
        if (!a.hasValidIdentifier && b.hasValidIdentifier) return 1;
        if (!a.hasValidIdentifier && !b.hasValidIdentifier) return a.messageIndex - b.messageIndex;

        if (a.isTimeIdentifier && b.isTimeIdentifier && a.timeValue !== undefined && b.timeValue !== undefined) {
            const timeDiff = a.timeValue - b.timeValue;
            if (timeDiff !== 0) return timeDiff;
            return a.messageIndex - b.messageIndex;
        }
        if (a.numericValue !== undefined && b.numericValue !== undefined) {
            const numDiff = a.numericValue - b.numericValue;
            if (numDiff !== 0) return numDiff;
            return a.messageIndex - b.messageIndex;
        }
        const compareResult = a.identifierValue.localeCompare(b.identifierValue);
        return compareResult !== 0 ? compareResult : a.messageIndex - b.messageIndex;
    }

    // auto：保持原有混合语义
    if (a.hasValidIdentifier && b.hasValidIdentifier &&
        !a.isTimeIdentifier && !b.isTimeIdentifier &&
        !isNumeric(a.identifierValue) && !isNumeric(b.identifierValue)) {
        return a.messageIndex - b.messageIndex;
    }

    if (a.isTimeIdentifier && b.isTimeIdentifier && a.moduleName === b.moduleName) {
        if (a.timeValue !== undefined && b.timeValue !== undefined) {
            const timeDiff = a.timeValue - b.timeValue;
            return timeDiff !== 0 ? timeDiff : a.messageIndex - b.messageIndex;
        }
    }

    if (a.hasValidIdentifier && b.hasValidIdentifier &&
        !a.isTimeIdentifier && !b.isTimeIdentifier) {
        if (a.numericValue !== undefined && b.numericValue !== undefined) {
            const numDiff = a.numericValue - b.numericValue;
            return numDiff !== 0 ? numDiff : a.messageIndex - b.messageIndex;
        }
    }

    if (a.hasValidIdentifier && b.hasValidIdentifier) {
        const compareResult = a.identifierValue.localeCompare(b.identifierValue);
        return compareResult !== 0 ? compareResult : a.messageIndex - b.messageIndex;
    }

    if (a.hasValidIdentifier && !b.hasValidIdentifier) {
        return -1;
    }
    if (!a.hasValidIdentifier && b.hasValidIdentifier) {
        return 1;
    }

    return a.messageIndex - b.messageIndex;
}

/**
 * 兼容导出：计算模块的标识符信息（内部已改用预解析上下文）
 */
export function getModuleIdentifierInfo(module, modulesData) {
    const ctx = resolveSortContext(modulesData).get(module.moduleName);
    return computeIdentifierInfo(module, ctx);
}

/**
 * 解析ID范围
 * 支持格式如：001~004, 001-004
 * @param {string} idValue ID值
 * @returns {Object|null} 包含start和end的范围对象
 */
function parseIdRange(idValue) {
    if (typeof idValue !== 'string') return null;

    const rangeMatch = idValue.match(/^(.+)[~-](.+)$/);
    if (!rangeMatch || rangeMatch.length !== 3) return null;

    const start = convertAlphaNumericId(rangeMatch[1].trim());
    const end = convertAlphaNumericId(rangeMatch[2].trim());
    return { start, end };
}

/**
 * 通用模块排序方法
 * @param {Array} modules 模块数组
 * @returns {Array} 排序后的模块数组
 */
export function sortModules(modules) {
    if (!Array.isArray(modules) || modules.length <= 1) {
        return modules;
    }

    // 排序上下文与每项排序键只在调用内计算一次（decorate），比较器退化为读字段。
    // ⚠️ 不跨调用缓存：completeIdVariables 会在排序后就地改 variables.id，缓存会过期。
    const modulesData = configManager.getModules() || [];
    const ctx = resolveSortContext(modulesData);

    const decorated = modules.map(module => ({
        module,
        key: computeSortKey(module, ctx.get(module.moduleName)),
    }));

    decorated.sort((a, b) => compareSortKeys(a.key, b.key));

    // 保持「就地排序并返回原数组」的既有语义
    for (let i = 0; i < decorated.length; i++) {
        modules[i] = decorated[i].module;
    }
    return modules;
}

/**
 * 处理level变量，管理压缩层级和可见性
 * @param {Array} modules 排序后的模块数组
 * @param {Array} modulesData 模块配置数据
 * @returns {Array} 处理后的可见模块数组
 */
export function processLevelVariables(modules, modulesData) {
    debugLog('[Level Processor] 开始处理level变量，模块:', modules);
    // ⚠️ 可组合性改造（快照阶段 0）：核心逻辑已抽到 levelCompressionStep.js
    //（无 ST 依赖纯函数，sortFn 注入）。本函数作为薄封装，行为不变。
    const visibleModules = compressLevelToState(modules, modulesData, sortModules);
    debugLog('[Level Processor] 可见模块:', visibleModules);
    return visibleModules;
}

/**
 * 智能补全id变量
 * 对于有id变量但值为空的模块条目，根据备用标识符智能补全id
 * @param {Array} modules 排序后的模块数组
 */
export function completeIdVariables(modules) {
    debugLog('[IdCompletion] 开始智能补全id变量，模块数量:', modules.length);

    // ⚠️ 可组合性改造（快照阶段 0）：核心逻辑已抽到 idCompletionStep.js，
    // 本函数作为「从空状态跑全段」的薄封装，行为不变。
    const modulesData = configManager.getModules() || [];
    idCompletionToState(modules, modulesData);

    debugLog('[IdCompletion] 智能补全id变量完成');
}
