import { debugLog, errorLog } from '../../utils/logger.js';
import { insertCombinedStylesToDetails, createStyledModuleCopy } from '../../modules/styleCombiner.js';
import { runModulePipeline } from '../pipeline/runModulePipeline.js';

/**
 * Builds module process results and enriches each module with combined styles.
 *
 * The returned object is the runModulePipeline result after mutation by
 * insertCombinedStylesToDetails(), so this is intentionally not a pure getter.
 */
export function buildStyledProcessResult(container, extractParams) {
    try {
        debugLog('[CUSTOM STYLES] 开始更新模块数据和样式', container);

        const selectedModuleNames = extractParams.moduleFilters.map(config => config.name);
        const processResult = runModulePipeline({
            range: { start: extractParams.startIndex, end: extractParams.endIndex },
            modules: extractParams.moduleFilters,
            processType: 'auto',
            selectedModuleNames,
            // UI 只用 content 做样式合成，不需要全量拼接后的 contentString
            buildString: false,
        });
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

        // 渲染用浅拷贝：样式写到副本上，B 层缓存只保留纯数据（customStyles 是派生数据，不应缓存）
        const styledResult = { ...processResult, content: { ...processResult.content } };

        Object.keys(processResult.content).forEach(moduleName => {
            const moduleData = processResult.content[moduleName];
            const moduleConfig = moduleData.moduleConfig;
            if (!moduleConfig) {
                debugLog(`[CUSTOM STYLES] 模块 ${moduleName} 没有配置`);
                return;
            }

            styledResult.content[moduleName] = createStyledModuleCopy(moduleData, styleOptions.onlyMesIds);
            insertCombinedStylesToDetails(styledResult.content[moduleName], styleOptions);
        });
        return styledResult;
    } catch (error) {
        errorLog('插入/更新模块数据和样式到模块内容容器失败:', error);
        return null;
    }
}

export const getProcessResult = buildStyledProcessResult;
