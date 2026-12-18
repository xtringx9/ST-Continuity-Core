// 异步配置解析器：统一「全局默认值 + 各 scope 覆写」的读取入口。
// scope：'modules'（模块域）或 generator.name（生成内容）。
// 生成内容没有独立异步开关（是否出现沿用 generator.enabled）；模块开关取 module_config.async.enabled。

import configManager from '../singleton/configManager.js';
import { IMAGE_GEN_NAME } from '../core/floorModuleStore.js';
import { resolveDefaultPromptGroup as resolveDefaultPromptGroupFromLibrary } from './promptLibraryService.js';

/** followGlobal=false 时可被 scope 覆写的字段（raw 两段与 snapshotInterval 始终跟随全局） */
const OVERRIDE_FIELDS = [
    'generationMode',
    'useIndependentApi',
    'showDebug',
    'pushUserMessageAsLast',
    'askPromptBeforeGenerate',
    'presetName',
];

/**
 * 取 scope 自己的异步配置块（未合并）
 * @param {string} [scope]
 * @returns {Object|null}
 */
export function getScopeAsyncBlock(scope) {
    if (!scope || scope === 'modules') return configManager.getModuleAsyncConfig();
    if (scope === IMAGE_GEN_NAME) return configManager.getImageConfig()?.async || null;
    const gen = configManager.getGeneratorByName(scope);
    return gen?.async || null;
}

/**
 * 解析 scope 生效的异步配置（global 打底 + scope 覆写）
 * @param {string} [scope] 'modules' 或 generator.name
 * @returns {Object}
 */
export function resolveAsyncConfig(scope) {
    const globalCfg = configManager.getGlobalAsyncConfig();
    const scopeCfg = getScopeAsyncBlock(scope);
    const resolved = { ...globalCfg };

    if (scopeCfg && scopeCfg.followGlobal === false) {
        for (const key of OVERRIDE_FIELDS) resolved[key] = scopeCfg[key];
        resolved.customApi = scopeCfg.customApi;
    }

    // 模块开关始终取模块自己的值，不受跟随全局影响
    if (!scope || scope === 'modules') {
        resolved.enabled = scopeCfg?.enabled === true;
        resolved.autoGenerateOnMessageEnd = scopeCfg?.autoGenerateOnMessageEnd !== false;
        resolved.autoGenerateTrigger = scopeCfg?.autoGenerateTrigger || 'always';
    }

    return resolved;
}

/**
 * 兼容旧调用：把 scope 可用提示词按组拍平成 [{ id, name, role, prompt, isDefault }]。
 * 新代码请直接用 promptLibraryService 的 getGeneratorPopupGroups / getModulePopupGroups。
 * @param {string} [scope]
 * @returns {Array}
 */
export function resolvePromptGroups(scope) {
    // 延迟 import 避免顶层循环依赖
    const globalGroups = configManager.getGlobalAsyncConfig().promptGroups || [];
    if (!scope || scope === 'modules') {
        const localGroups = getScopeAsyncBlock(scope)?.promptGroups || [];
        return [...localGroups, ...globalGroups];
    }
    const localGroups = getScopeAsyncBlock(scope)?.promptGroups || [];
    return [...localGroups, ...globalGroups];
}

/**
 * 取 scope 的默认提示词（模块：defaultPromptId 优先，其次旧 isDefault 组；
 * 生成内容：fixedPromptId 优先，其次旧 activePromptId）。
 * @param {string} [scope]
 * @returns {{id:string,name:string,role:string,prompt:string,isDefault:boolean,candidate?:Object}|null}
 */
export function resolveDefaultPromptGroup(scope) {
    return resolveDefaultPromptGroupFromLibrary(scope);
}

/**
 * 模块异步开关是否开启
 * @returns {boolean}
 */
export function isModuleAsyncEnabled() {
    return configManager.getModuleAsyncConfig().enabled === true;
}

/**
 * 小 Cc 是否应有任何可用 scope（模块开关开 或 存在启用的生成内容）
 * @returns {boolean}
 */
export function isAnyAsyncScopeAvailable() {
    return isModuleAsyncEnabled() || configManager.getGenerators().length > 0;
}
