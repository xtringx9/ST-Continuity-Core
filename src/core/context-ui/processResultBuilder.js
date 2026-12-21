import { debugLog, errorLog } from '../../utils/logger.js';
import { insertCombinedStylesToDetails, insertCombinedStylesToDetailsAsync, createStyledModuleCopy } from '../../modules/styleCombiner.js';
import { runModulePipeline } from '../pipeline/runModulePipeline.js';
import { yieldToMain } from '../heavyTaskQueue.js';

/** 统一入口：跑一次管线（UI 只用 content，不构建 contentString）。 */
function runStyledPipeline(extractParams) {
    const selectedModuleNames = extractParams.moduleFilters.map(config => config.name);
    return runModulePipeline({
        range: { start: extractParams.startIndex, end: extractParams.endIndex },
        modules: extractParams.moduleFilters,
        processType: 'auto',
        selectedModuleNames,
        // UI 只用 content 做样式合成，不需要全量拼接后的 contentString
        buildString: false,
    });
}

/** 样式写到浅拷贝上，B 层缓存只保留纯数据（customStyles 是派生数据，不应缓存）。 */
function createStyledShell(processResult) {
    return { ...processResult, content: { ...processResult.content } };
}

function styleOneModule(processResult, styledResult, moduleName, styleOptions) {
    const moduleData = processResult.content[moduleName];
    const moduleConfig = moduleData.moduleConfig;
    if (!moduleConfig) {
        debugLog(`[CUSTOM STYLES] 模块 ${moduleName} 没有配置`);
        return;
    }
    styledResult.content[moduleName] = createStyledModuleCopy(moduleData, styleOptions.onlyMesIds);
    insertCombinedStylesToDetails(styledResult.content[moduleName], styleOptions);
}

/** 异步分片版：模块内按条目批次合成样式并让出主线程/响应取消。取得模块副本写入 styledResult。 */
async function styleOneModuleAsync(processResult, styledResult, moduleName, styleOptions, hooks) {
    const moduleData = processResult.content[moduleName];
    const moduleConfig = moduleData?.moduleConfig;
    if (!moduleConfig) {
        debugLog(`[CUSTOM STYLES] 模块 ${moduleName} 没有配置`);
        return true;
    }
    const styledCopy = createStyledModuleCopy(moduleData, styleOptions.onlyMesIds);
    styledResult.content[moduleName] = styledCopy;
    const styled = await insertCombinedStylesToDetailsAsync(styledCopy, styleOptions, hooks);
    return styled !== null;
}

/**
 * Builds module process results and enriches each module with combined styles.
 *
 * The returned object is the runModulePipeline result after mutation by
 * insertCombinedStylesToDetails(), so this is intentionally not a pure getter.
 */
export function buildStyledProcessResult(container, extractParams) {
    try {
        debugLog('[CUSTOM STYLES] 开始更新模块数据和样式', container);

        const processResult = runStyledPipeline(extractParams);
        debugLog('[CUSTOM STYLES] 提取结果:', processResult);

        // 按需出样式：只渲染某几层时（消息底部/正文内），只算这些楼层的条目，
        // 且不需要整模块 containerStyles（那是汇总/弹窗才用的）。
        const targetMesIds = Array.isArray(extractParams.targetMesIds)
            ? new Set(extractParams.targetMesIds.map(Number).filter(n => !Number.isNaN(n)))
            : null;
        const styleOptions = {
            onlyMesIds: targetMesIds && targetMesIds.size > 0 ? targetMesIds : null,
            // 消息底部/正文内只读条目样式；显式传入 skipContainerStyles 时即使是全量刷新也跳过
            skipContainerStyles: extractParams.skipContainerStyles === true || !!(targetMesIds && targetMesIds.size > 0),
        };

        const styledResult = createStyledShell(processResult);
        Object.keys(processResult.content).forEach(moduleName => {
            styleOneModule(processResult, styledResult, moduleName, styleOptions);
        });
        return styledResult;
    } catch (error) {
        errorLog('插入/更新模块数据和样式到模块内容容器失败:', error);
        return null;
    }
}

/**
 * 汇总弹窗专用：与 buildStyledProcessResult 等价（全量、含 containerStyles），
 * 但模块样式逐个合成，每算完一个模块让出主线程，避免整段同步重活卡死。
 * 汇总必须显示全部模块与历史状态，无法靠减少条目降负载，只能分片。
 *
 * @param {Object} extractParams 同 buildStyledProcessResult
 * @param {Object} [options]
 * @param {(moduleName: string, index: number, total: number) => void} [options.onModule] 每模块完成回调（更新进度文案）
 * @param {() => boolean} [options.shouldCancel] 返回 true 时中止并返回 null
 * @returns {Promise<Object|null>}
 */
export async function buildStyledProcessResultAsync(extractParams, { onModule, shouldCancel } = {}) {
    try {
        const processResult = runStyledPipeline(extractParams);
        const styledResult = createStyledShell(processResult);
        const moduleNames = Object.keys(processResult.content);
        // 汇总惰性路径：隐藏条目先不算样式（嵌套替换真的引用到它时再补算）
        const styleOptions = { onlyMesIds: null, skipContainerStyles: false, skipHiddenStyles: true };

        for (let i = 0; i < moduleNames.length; i++) {
            if (shouldCancel?.()) return null;
            const styled = await styleOneModuleAsync(processResult, styledResult, moduleNames[i], styleOptions, {
                shouldCancel,
                yieldFn: yieldToMain,
            });
            if (!styled) return null;
            onModule?.(moduleNames[i], i, moduleNames.length);
            await yieldToMain();
        }
        return styledResult;
    } catch (error) {
        errorLog('分片合成模块样式失败:', error);
        return null;
    }
}

export const getProcessResult = buildStyledProcessResult;
