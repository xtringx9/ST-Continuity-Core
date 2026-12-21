// 样式组合器 - 用于组合模块级和变量级的customStyles
import { infoLog, debugLog, errorLog } from "../utils/logger.js";
import { getUserAndCharNames } from "../utils/variableReplacer.js"

/**
 * 自动生成样式内容
 * @param {Object} moduleConfig 模块配置对象
 * @param {Object} moduleData 模块数据对象
 * @returns {string} 自动生成的样式字符串
 */
function generateAutoStyles(moduleConfig) {
    try {
        debugLog('[CUSTOM STYLES] 开始自动生成样式');

        if (!moduleConfig || !moduleConfig.variables || !Array.isArray(moduleConfig.variables)) {
            debugLog('[CUSTOM STYLES] 模块配置或变量数组为空，返回空样式');
            return '';
        }

        const variables = moduleConfig.variables;
        const moduleName = moduleConfig.displayName || moduleConfig.name || '模块';

        // 生成微缩样式的占位符
        let autoStyles = `<!-- ${moduleName} 模块 (自动生成样式) -->
<style>
  .auto-module-micro:empty { display: none; }
</style>
<div class="auto-module-micro" style="display: inline-flex; align-items: baseline; flex-wrap: wrap; gap: 0 0.8em; background-color: #f8f9fa; border: 1px solid #e9ecef; border-radius: 16px; padding: 4px 10px; margin: 4px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 12px; line-height: 1.5; color: #495057;">

    <!-- 模块名称 -->
    <span style="font-size: 11px; font-weight: bold; color: #ffffff; background-color: #6D6A67; padding: 1px 6px; border-radius: 8px;">${moduleName}</span>`;

        // 遍历所有变量，生成${变量名.displayName}:${变量名.value}格式的占位符
        variables.forEach((variable, index) => {
            if (variable.enabled !== false) {
                // 在变量之间添加分隔符（第一个变量前不加，最后一个变量后不加）
                if (index > 0) {
                    autoStyles += `

    <!-- 分隔符 -->
    <span style="color: #c0b8b3;">|</span>`;
                }

                autoStyles += `

    <!-- ${variable.displayName || variable.name} -->
    <span style="display: inline-flex; align-items: baseline; flex-wrap: wrap;">
        <span style="color: #6c757d; font-weight: 500; white-space: nowrap;">${variable.displayName || variable.name}:</span>
        <span style="color: #495057; margin-left: 0.3em;">\${${variable.name}.value}</span>
    </span>`;
            }
        });

        autoStyles += `

</div>`;

        debugLog('[CUSTOM STYLES] 自动生成样式完成');
        return autoStyles;
    } catch (error) {
        errorLog('[CUSTOM STYLES] 自动生成样式失败:', error);
        return '';
    }
}

/**
 * 取模块级已解析模板（customStyles 或自动生成样式 + 嵌套 ${x.customStyles} 解析）。
 *
 * 结果只依赖 moduleConfig，对同一模块的所有条目/时间线版本完全相同，
 * 所以一次刷新内只算一次，由调用方把结果传给每个条目复用。
 * 不做跨刷新缓存：配置可能被就地修改，避免出现陈旧模板。
 *
 * @param {Object} moduleConfig 模块配置对象
 * @returns {string}
 */
function resolveModuleTemplate(moduleConfig) {
    const raw = moduleConfig.customStyles || generateAutoStyles(moduleConfig);
    return raw ? resolveNestedCustomStyles(raw, moduleConfig) : raw;
}

/**
 * 判断节点（条目 / 时间线版本）是否落在目标楼层集合内。
 * @param {Object} node 含 messageIndex / messageIndexHistory 的节点
 * @param {Set<number>} onlyMesIds 目标楼层集合
 * @returns {boolean}
 */
function isIndexInScope(node, onlyMesIds) {
    if (!node) return false;
    if (onlyMesIds.has(Number(node.messageIndex))) return true;
    const history = node.messageIndexHistory;
    return Array.isArray(history) && history.some(index => onlyMesIds.has(Number(index)));
}

/**
 * 条目（含其时间线版本）是否需要在本次渲染中计算样式。
 * @param {Object} entry processResult.content[name].data 的元素
 * @param {Set<number>|null} onlyMesIds 目标楼层集合；null=不过滤
 * @returns {boolean}
 */
function isEntryInScope(entry, onlyMesIds) {
    if (!onlyMesIds) return true;
    if (isIndexInScope(entry?.moduleData, onlyMesIds)) return true;
    const timeline = entry?.moduleData?.timeline;
    return Array.isArray(timeline) && timeline.some(version => isIndexInScope(version, onlyMesIds));
}

/**
 * 获取组合的自定义样式内容
 * @param {Object} moduleConfig 模块配置对象
 * @param {Object} moduleData 模块数据对象（可选），用于替换${id.value}等变量
 * @param {string|null} [resolvedTemplate] 已解析的模块级模板（同一模块所有条目共用，缺省时自行计算）
 * @param {Set<number>|null} [onlyMesIds] 只处理这些楼层的条目（null=全部）
 */
export function getCombinedCustomStyles(moduleConfig, moduleData, resolvedTemplate = null, onlyMesIds = null) {
    try {
        if (!moduleConfig) {
            errorLog('获取组合样式失败：模块配置为空');
            return '';
        }

        const template = resolvedTemplate !== null ? resolvedTemplate : resolveModuleTemplate(moduleConfig);

        // 模块级模板已解析嵌套引用，这里只需按条目值替换变量
        moduleData.customStyles = template;
        if (moduleData.customStyles) {
            moduleData.customStyles = replaceVariablesInStyles(moduleData.customStyles, moduleConfig, moduleData.moduleData, false, moduleData.moduleData.isIncremental);
        }

        if (moduleData.moduleData.timeline) {
            moduleData.moduleData.timeline.forEach((entry) => {
                // 只算目标楼层对应的版本，其余保持未渲染
                if (onlyMesIds && !isIndexInScope(entry, onlyMesIds)) return;
                entry.customStyles = template;
                if (entry.customStyles) {
                    entry.customStyles = replaceVariablesInStyles(entry.customStyles, moduleConfig, entry, false, moduleData.moduleData.isIncremental);
                }
            })
        }
    } catch (error) {
        errorLog('获取组合样式失败:', error);
    }
}

/**
 * 为多个模块条目生成组合样式
 * @param {Array} moduleData 结构化模块条目数组
 * @param {Object} [options]
 * @param {Set<number>|null} [options.onlyMesIds] 只处理这些楼层的条目（消息底部/正文内按需渲染）
 */
export function generateStylesForModuleEntries(moduleData, options = {}) {
    try {
        const onlyMesIds = options.onlyMesIds || null;

        moduleData.customStyles = ''; // 放合并后的所有处理后的条目样式

        const allStyles = [];
        const template = resolveModuleTemplate(moduleData.moduleConfig);

        // 为每个模块条目生成样式
        moduleData.data.forEach((entry) => {
            if (!isEntryInScope(entry, onlyMesIds)) return;
            // 汇总惰性路径：隐藏条目先不算，等嵌套替换真的引用到它时再补算
            if (options.skipHiddenStyles && entry.shouldHide) return;
            // 生成当前模块条目的样式
            getCombinedCustomStyles(moduleData.moduleConfig, entry, template, onlyMesIds);
            if (entry.customStyles && !entry.shouldHide) {
                allStyles.push(entry.customStyles);
            }
        });

        const combinedStyles = options.skipCombinedStyles ? '' : allStyles.join('\n');
        moduleData.customStyles = combinedStyles;
    } catch (error) {
        errorLog('为模块条目生成样式失败:', error);
    }
}

/**
 * 生成「渲染用」模块副本：只克隆本次会写入样式的条目/时间线版本，
 * 未命中的条目保持原引用（不会被写样式）。
 *
 * ⚠️ customStyles/containerStyles 是派生数据（模板 + 条目值），不应落进 B 层缓存。
 *    渲染时写到副本上，副本用完即回收，缓存只保留纯数据。
 * @param {Object} moduleData processResult.content[name]
 * @param {Set<number>|null} onlyMesIds 目标楼层；null=全部（汇总路径）
 * @returns {Object} 可直接写样式的副本
 */
export function createStyledModuleCopy(moduleData, onlyMesIds = null) {
    const copy = { ...moduleData };
    if (!Array.isArray(moduleData.data)) return copy;

    copy.data = moduleData.data.map(entry => {
        if (onlyMesIds && !isEntryInScope(entry, onlyMesIds)) return entry;

        const entryCopy = { ...entry };
        const rawData = entry.moduleData;
        if (rawData) {
            entryCopy.moduleData = { ...rawData };
            if (Array.isArray(rawData.timeline)) {
                entryCopy.moduleData.timeline = rawData.timeline.map(version =>
                    (!onlyMesIds || isIndexInScope(version, onlyMesIds)) ? { ...version } : version);
            }
        }
        return entryCopy;
    });
    return copy;
}

/**
 * 处理容器样式并注入模块条目样式
 * @param {Object} containerConfig 容器配置对象
 * @param {Array} moduleEntries 结构化模块条目数组
 * @param {Object} [options] 透传给 generateStylesForModuleEntries
 */
export function processContainerStyles(moduleData, options = {}) {
    try {
        debugLog('[CUSTOM STYLES] 进入容器样式处理', moduleData);

        const monduleConfig = moduleData.moduleConfig;

        generateStylesForModuleEntries(moduleData, options); // 生成模块样式，存放到了moduleData中

        moduleData.containerStyles = monduleConfig.containerStyles || '';

        // 处理容器样式中的变量替换
        if (moduleData.containerStyles) {
            // 先处理嵌套的customStyles引用（如${cond.customStyles}），将${var.xxx}转换为${varName.xxx}
            moduleData.containerStyles = resolveNestedCustomStyles(moduleData.containerStyles, monduleConfig);

            // 再处理其他变量替换（包括${count}/${length}/${varName.value}等）
            // 传递isProcessingContainer=true，保留${customStyles}占位符
            moduleData.containerStyles = replaceVariablesInStyles(moduleData.containerStyles, monduleConfig, moduleData, true);
        }

        let finalStyles = '';

        if (moduleData.containerStyles.includes('${customStyles}')) {
            // 如果containerStyles内部有${customStyles}，则注入处理后的样式
            finalStyles = moduleData.containerStyles.replace('${customStyles}', moduleData.customStyles);
        } else {
            // 否则将处理后的样式添加到containerStyles下方
            finalStyles = moduleData.containerStyles;
            if (moduleData.customStyles) {
                finalStyles += '\n' + moduleData.customStyles;
            }
        }
        moduleData.containerStyles = finalStyles;
    } catch (error) {
        errorLog('处理容器样式失败:', error);
    }
}

/**
 * 构建「每层消息底部」的模块级外部容器样式（moduleConfig.externalStyles）。
 *
 * 语义分工：
 * - containerStyles → 汇总/弹窗的整模块容器（整模块聚合，见 processContainerStyles）
 * - externalStyles  → 消息底部该模块「本层」的容器（只包裹本层条目，不跨层聚合）
 *
 * 变量替换与 containerStyles 一致：先解析 ${var.customStyles} 嵌套引用，再替换
 * ${count}/${displayName}/${var.value} 等，保留 ${customStyles} 占位符后注入条目 HTML。
 * 差异：${count} 取本层条目数，而不是整模块条目数。
 *
 * @param {Object} moduleConfig 模块配置对象
 * @param {Array<Object>} entries 本层消息中该模块的条目（含 moduleData/customStyles）
 * @param {string[]} [entryHtmls] 已渲染好的条目 HTML（缺省用 entry.customStyles）
 * @returns {string} 包裹后的 HTML；externalStyles 为空返回 ''（调用方回退裸拼接）
 */
export function buildModuleExternalStyles(moduleConfig, entries, entryHtmls = null) {
    try {
        const template = moduleConfig?.externalStyles;
        if (!template || typeof template !== 'string' || template.trim() === '') return '';

        const list = Array.isArray(entries) ? entries : [];
        const htmls = Array.isArray(entryHtmls)
            ? entryHtmls
            : list.map(entry => entry?.customStyles || '');
        const joined = htmls.filter(html => html && html.trim()).join('\n');

        let styles = resolveNestedCustomStyles(template, moduleConfig);
        styles = replaceVariablesInStyles(styles, moduleConfig, {
            data: list,
            moduleCount: list.length,
            messageIndex: list[0]?.moduleData?.messageIndex,
        }, true);

        if (styles.includes('${customStyles}')) {
            // 用函数替换，避免条目 HTML 里的 `$&`/`$'` 被 String.replace 当作替换模式展开
            return styles.replace('${customStyles}', () => joined);
        }
        return joined ? `${styles}\n${joined}` : styles;
    } catch (error) {
        errorLog('[CUSTOM STYLES] 处理外部容器样式失败:', error);
        return '';
    }
}

/**
 * 解析嵌套的customStyles引用
 *
 * 单遍替换：一次 `replace(回调)` 扫完整个字符串，不再「替换一处 → lastIndex 归零 → 从头重扫」。
 * 后者在有 k 个引用、长度 L 的模板上是 O(k²·L) 的扫描 + k 次整串重建（GC 主因）。
 * seen 集合串到递归里，兼容原来的「同一变量不重复展开」语义，并顺带防住 a→b→a 的循环引用。
 *
 * @param {string} styles 样式字符串
 * @param {Object} moduleConfig 模块配置对象
 * @param {Set<string>} [seen] 已展开过的变量名
 * @param {number} [depth] 当前嵌套层数（上限 5，与旧实现一致）
 * @returns {string} 解析后的样式字符串
 */
function resolveNestedCustomStyles(styles, moduleConfig, seen = new Set(), depth = 0) {
    if (typeof styles !== 'string' || !styles) return styles || '';
    // 快速短路：没有嵌套引用就不进正则
    if (!styles.includes('.customStyles}')) return styles;
    if (depth >= 5) return styles;

    const customStylesRegex = /\$\{([^.}]+)\.customStyles\}/g;
    const variables = moduleConfig?.variables || [];

    return styles.replace(customStylesRegex, (match, varName) => {
        // 已展开过的变量保持原样，避免无限循环/重复展开
        if (seen.has(varName)) return match;

        const targetVariable = variables.find(v => v.name === varName);

        // 变量不存在 → HTML 注释占位符
        if (!targetVariable) return `<!-- ${varName} (not found) -->`;
        // 禁用变量不渲染 customStyles → HTML 注释占位符
        if (targetVariable.enabled === false) return `<!-- ${varName} (disabled) -->`;
        // 变量存在但没有 customStyles → 替换为空
        if (!targetVariable.customStyles) return '';

        const nextSeen = new Set(seen);
        nextSeen.add(varName);

        // 递归解析嵌套引用，再把 ${var.xxx} / ${variable.xxx} 相对引用改写成当前变量名
        const nestedStyles = resolveNestedCustomStyles(targetVariable.customStyles, moduleConfig, nextSeen, depth + 1);
        return replaceRelativeVariables(nestedStyles, varName);
    });
}

/**
 * 替换相对变量引用（${var.xxx}和${variable.xxx}）
 * @param {string} styles 样式字符串
 * @param {string} currentVarName 当前变量名
 * @returns {string} 替换后的样式字符串
 */
function replaceRelativeVariables(styles, currentVarName) {
    if (!styles || typeof styles !== 'string') {
        return styles || '';
    }

    // 查找${var.xxx}和${variable.xxx}格式的引用
    const relativeVarRegex = /\$\{(var|variable)\.([^}]+)\}/g;

    return styles.replace(relativeVarRegex, (match, varType, propName) => {
        // 将var/variable替换为当前变量名
        return `\${${currentVarName}.${propName}}`;
    });
}

/**
 * 替换样式字符串中的变量
 * @param {string} styles 样式字符串
 * @param {Object} moduleConfig 模块配置对象
 * @param {Object} moduleData 模块数据对象
 * @returns {string} 替换后的样式字符串
 */
function replaceVariablesInStyles(styles, moduleConfig, moduleData, isProcessingContainer = false, isTimeline = false) {
    // 查找${variablePath}格式的变量引用
    const variableRegex = /\$\{([^}]+)\}/g;

    return styles.replace(variableRegex, (match, variablePath) => {
        // 特殊处理${customStyles}
        if (variablePath === 'customStyles') {
            // 如果是处理容器样式，保留${customStyles}占位符，供后续注入所有模块条目样式
            if (isProcessingContainer) {
                return match; // 保留${customStyles}占位符
            } else {
                // 递归处理模块级样式中的变量
                return replaceVariablesInStyles(moduleData.customStyles, moduleConfig, moduleData);
            }
        }

        // 处理${count}和${length}变量
        if (variablePath === 'count' || variablePath === 'length') {
            return String(moduleData.moduleCount !== undefined ? moduleData.moduleCount : 0);
        }

        if (variablePath === 'user' || variablePath === 'char') {
            const { userName, charName } = getUserAndCharNames();
            return variablePath === 'user' ? userName : charName;
        }

        if (variablePath === 'mesid') {
            return moduleData.messageIndex !== undefined ? String(moduleData.messageIndex) : '';
        }

        // 处理模块级别的简单变量，如${name}
        if (!variablePath.includes('.') && moduleConfig[variablePath] !== undefined) {
            return String(moduleConfig[variablePath]);
        }

        // 处理带路径的变量，如${id.name}或${id.value}
        const [varName, propName] = variablePath.split('.');
        if (varName && propName) {
            const variables = moduleConfig.variables || [];
            const targetVariable = variables.find(v => v.name === varName);

            if (targetVariable) {
                // 禁用变量不渲染，输出HTML注释占位符
                if (targetVariable.enabled === false) {
                    return `<!-- ${varName} (disabled) -->`;
                }

                // 【核心修改】特殊处理 ${id.value} 和 ${id.rawValue}，从模块数据中获取值
                if ((propName === 'value' || propName === 'rawValue'|| propName === 'raw') && moduleData) {
                    // 处理moduleData是数组的情况（如从processContainerStyles传递的moduleEntries）
                    if (moduleData.data !== undefined && Array.isArray(moduleData.data)) {
                        // 容器样式中使用变量时，优先从最后一条条目数据获取实际值
                        const lastEntry = moduleData.data[moduleData.data.length - 1];
                        if (lastEntry?.moduleData?.variables && lastEntry.moduleData.variables[varName] !== undefined) {
                            return String(lastEntry.moduleData.variables[varName]);
                        }
                        // 回退到默认值
                        return String(targetVariable.defaultValue || '');
                    }
                    // 首先尝试从moduleData.variables获取（支持标准模块数据结构）
                    else if (moduleData.variables && moduleData.variables[varName] !== undefined) {
                        let resultString = String(moduleData.variables[varName]);

                        // 【核心修改】仅在请求属性为 'value' 且处于时间线模式时，应用新旧变动样式；'rawValue' 会直接跳过此段，保留纯文本
                        if (propName === 'value' && isTimeline) {
                            if (moduleData.changedKeys != undefined && moduleData.changedKeys.includes(varName)) {
                                let lastString = moduleData.lastVariables && moduleData.lastVariables[varName] !== undefined ? String(moduleData.lastVariables[varName]) : '';
                                resultString = generateVariableChangeHTML(lastString, resultString);
                            }
                        }
                        return resultString;
                    }
                    // else return `暂无${targetVariable.displayName || varName}`;
                    else return `<!-- ${targetVariable.displayName || varName} (null) -->`;
                }
                // 处理${varName.customStyles}，需要递归解析内部的${var.xxx}和值
                else if (propName === 'customStyles' && targetVariable.customStyles) {
                    // 先替换相对变量引用，再递归替换值
                    let resolvedStyles = replaceRelativeVariables(targetVariable.customStyles, varName);
                    resolvedStyles = replaceVariablesInStyles(resolvedStyles, moduleConfig, moduleData, isProcessingContainer, isTimeline);
                    return resolvedStyles;
                }
                // 处理其他属性，如${id.name}
                else if (targetVariable[propName] !== undefined) {
                    return String(targetVariable[propName]);
                }
            }
            else {
                debugLog(`[CUSTOM STYLES] 变量${varName}在配置中不存在，替换为HTML注释占位符`);
                return `<!-- ${varName} (not found) -->`;
            }
        }

        // 如果未找到匹配的变量，保留原始格式
        return match;
    });
}

/**
 * HTML 文本转义（用于直接插入标签内部文本的内容，避免内容中的 < > & 破坏结构）
 */
function escapeHtmlText(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

/**
 * 切换变量显示状态
 * @param {HTMLElement|string} el 点击的容器元素（onclick 传 this）或 id（旧格式兼容）
 * ⚠️ 用元素而非 getElementById：嵌套嵌入的样式可能 id 重复（同一份 customStyles 模板
 * 在 data-cabin / render-target 等多处使用），getElementById 只取第一个（隐藏舱），
 * 点击可见节点时切换的是隐藏节点 → 视觉无反应。传 this 直接操作点击的节点。
 */
function toggleVariableDisplay(el) {
    const container = (typeof el === 'string') ? document.getElementById(el) : el;
    if (!container) return;

    const currentSpan = container.querySelector('.cc-variable-change-current');
    const lastSpan = container.querySelector('.cc-variable-change-last');
    if (!currentSpan || !lastSpan) return;

    if (currentSpan.style.display !== 'none') {
        // 当前显示新值 → 切换显示旧值，tip 提示将要显示的内容
        currentSpan.style.display = 'none';
        lastSpan.style.display = 'inline';
        container.title = '点击显示旧值：' + lastSpan.textContent;
    } else {
        // 当前显示旧值 → 切换回显示新值
        currentSpan.style.display = 'inline';
        lastSpan.style.display = 'none';
        container.title = '点击显示新值：' + currentSpan.textContent;
    }
}

// 将函数挂载到全局作用域，供HTML onclick事件调用
if (typeof window !== 'undefined') {
    window.toggleVariableDisplay = toggleVariableDisplay;
}

/**
 * 生成变量变化的HTML显示
 * @param {string} lastString 旧值
 * @param {string} currentString 新值
 * @returns {string} HTML字符串
 */
function generateVariableChangeHTML(lastString, currentString) {
    let resultString = currentString;
    // 为时间线中发生变化的变量添加优化样式
    if (lastString) {
        // 生成唯一ID避免冲突
        const uniqueId = 'var-change-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9);

        // 关键修复：不再把可能含换行/引号的内容塞进 onclick 的 JS 字符串字面量
        // （换行会直接让 onclick 属性里的 JS 语法错误、点击失效）。
        // 改用 class 定位子节点做切换；显示文本统一转义，并用 white-space: pre-wrap 保留换行。
        // 颜色跟随 ST 主题变量：新值用引用色 --SmartThemeQuoteColor（亮眼琥珀），旧值用正文色 --SmartThemeBodyColor。
        // 初始 tip 直接展示旧值内容（初始显示的是新值，悬停提示将切换到的旧值）。
        const attrEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        resultString = `<span id="${uniqueId}" class="cc-variable-change" style="display: inline-flex; align-items: flex-start; gap: 4px; cursor: pointer; user-select: none;" onclick="toggleVariableDisplay(this)" title="点击显示旧值：${attrEsc(lastString)}"><span class="cc-variable-change-current" style="color: var(--SmartThemeQuoteColor); font-weight: 600; white-space: pre-wrap; display: inline;">${escapeHtmlText(currentString)}</span><span class="cc-variable-change-last" style="color: var(--SmartThemeBodyColor); text-decoration: line-through; opacity: 0.7; font-weight: 500; white-space: pre-wrap; display: none;">${escapeHtmlText(lastString)}</span></span>`;
    } else {
        resultString = `<span class="cc-variable-change-current" style="
                                        color: var(--SmartThemeQuoteColor);
                                        font-weight: 600;
                                    ">${escapeHtmlText(resultString)}</span>`;
    }
    return resultString;
}

/**
 * 初始化变量变化样式（只需要调用一次）
 */
function initVariableChangeStyles() {
    if (!document.querySelector('#variable-change-styles')) {
        const style = document.createElement('style');
        style.id = 'variable-change-styles';
        style.textContent = `
            .variable-change-container:hover .current-value {
                opacity: 0;
            }
            .variable-change-container:hover .last-value {
                opacity: 1;
            }
        `;
        document.head.appendChild(style);
    }
}

/**
 * 将组合后的自定义样式插入到指定的模块内容容器中
 * @param {Object} moduleData 模块数据对象（可选），用于替换样式中的变量
 * @param {Object} [options]
 * @param {Set<number>|null} [options.onlyMesIds] 只算这些楼层的条目样式
 * @param {boolean} [options.skipContainerStyles] 跳过整模块容器样式（消息底部/正文内只读条目样式）
 */
export function insertCombinedStylesToDetails(moduleData, options = {}) {
    try {
        debugLog(`[CUSTOM STYLES] 开始获取插入${moduleData.moduleConfig.name}模块的总样式：`, moduleData);

        if (moduleData?.data?.length === 0) {
            debugLog('[CUSTOM STYLES] 没有模块条目，返回空样式');
            return '';
        }

        const moduleConfig = moduleData.moduleConfig;

        if (!moduleConfig) {
            errorLog(`[CUSTOM STYLES]插入组合样式失败：模块${moduleData.moduleConfig.name}配置为空`);
            return '';
        }

        // 消息底部 / 正文内只需要条目级 customStyles，不读 containerStyles（那是汇总路径才用的），
        // 跳过可省掉整模块容器模板解析与全量条目聚合；模块级 join 字符串同样不读，避免与条目样式重复占内存。
        if (options.skipContainerStyles) {
            generateStylesForModuleEntries(moduleData, { ...options, skipCombinedStyles: true });
            return;
        }

        // 统一处理：无论是否有模块条目，都调用processContainerStyles
        processContainerStyles(moduleData, options);

        debugLog(`[CUSTOM STYLES] 处理后的包含最终样式的${moduleData.moduleConfig.name}模块数据:`, moduleData);
    } catch (error) {
        errorLog(`模块${moduleData.moduleConfig.name}插入组合样式失败:`, error);
    }
}

/**
 * 汇总弹窗专用：异步分片版 {@link insertCombinedStylesToDetails}。
 *
 * 与同步版产出等价，但按条目批次让出主线程（汇总条目多时单个模块的全量变量替换也会卡住主线程），
 * 并在批次间响应取消。额外把「尚未注入 customStyles 的容器壳」记到 moduleData.containerShell，
 * 供汇总渲染按条目分片解析插入 DOM，避免一次性解析整模块巨型 HTML。
 *
 * @param {Object} moduleData 模块数据副本（createStyledModuleCopy 的返回）
 * @param {Object} [options] 同 insertCombinedStylesToDetails
 * @param {Object} [hooks]
 * @param {() => boolean} [hooks.shouldCancel] 返回 true 时中止并返回 null
 * @param {() => Promise<void>|void} [hooks.yieldFn] 让出主线程
 * @param {number} [hooks.batchSize] 每批条目数
 * @returns {Promise<Object|null>} 成功返回 moduleData，取消返回 null
 */
export async function insertCombinedStylesToDetailsAsync(moduleData, options = {}, hooks = {}) {
    const { shouldCancel, yieldFn, batchSize = 12 } = hooks;
    try {
        if (!moduleData?.moduleConfig) {
            errorLog('[CUSTOM STYLES]异步插入组合样式失败：模块配置为空');
            return moduleData;
        }
        // 与同步版一致：无条目模块不生成容器样式（汇总走默认兜底卡片）
        if (moduleData.data?.length === 0) return moduleData;
        if (options.skipContainerStyles) {
            // 汇总路径不用此分支；保留等价语义（不分片）
            generateStylesForModuleEntries(moduleData, { ...options, skipCombinedStyles: true });
            return moduleData;
        }

        const moduleConfig = moduleData.moduleConfig;
        const onlyMesIds = options.onlyMesIds || null;
        const template = resolveModuleTemplate(moduleConfig);
        const data = Array.isArray(moduleData.data) ? moduleData.data : [];
        const allStyles = [];
        moduleData.customStyles = '';

        for (let i = 0; i < data.length; i += batchSize) {
            if (shouldCancel?.()) return null;
            const end = Math.min(data.length, i + batchSize);
            for (let j = i; j < end; j++) {
                const entry = data[j];
                if (!isEntryInScope(entry, onlyMesIds)) continue;
                if (options.skipHiddenStyles && entry.shouldHide) continue;
                getCombinedCustomStyles(moduleConfig, entry, template, onlyMesIds);
                if (entry.customStyles && !entry.shouldHide) allStyles.push(entry.customStyles);
            }
            if (yieldFn) await yieldFn();
        }
        if (shouldCancel?.()) return null;

        moduleData.customStyles = allStyles.join('\n');
        moduleData.containerStyles = moduleConfig.containerStyles || '';
        if (moduleData.containerStyles) {
            moduleData.containerStyles = resolveNestedCustomStyles(moduleData.containerStyles, moduleConfig);
            moduleData.containerStyles = replaceVariablesInStyles(moduleData.containerStyles, moduleConfig, moduleData, true);
        }
        // 保留未注入条目 HTML 的容器壳（含 ${customStyles} 占位），供汇总分片渲染复用
        moduleData.containerShell = moduleData.containerStyles;

        let finalStyles = '';
        if (moduleData.containerStyles.includes('${customStyles}')) {
            finalStyles = moduleData.containerStyles.replace('${customStyles}', () => moduleData.customStyles);
        } else {
            finalStyles = moduleData.containerStyles;
            if (moduleData.customStyles) finalStyles += '\n' + moduleData.customStyles;
        }
        moduleData.containerStyles = finalStyles;
        return moduleData;
    } catch (error) {
        errorLog('[CUSTOM STYLES]异步插入组合样式失败:', error);
        return moduleData;
    }
}
