// 异步配置解析器：统一「全局默认值 + 各 scope 覆写」的读取入口。
// scope：'modules'（模块域）或 generator.name（生成内容）。
// 生成内容没有独立异步开关（是否出现沿用 generator.enabled）；模块开关取 module_config.async.enabled。

import configManager from '../singleton/configManager.js';
import { IMAGE_GEN_NAME, VOICE_GEN_NAME } from '../core/floorModuleStore.js';
import { resolveScopeAsyncConfigCore } from '../config/asyncConfigTemplate.js';
import { resolveDefaultPromptGroup as resolveDefaultPromptGroupFromLibrary } from './promptLibraryService.js';

/**
 * 取 scope 自己的异步配置块（未合并；兼容旧调用）
 * @param {string} [scope]
 * @returns {Object|null}
 */
export function getScopeAsyncBlock(scope) {
    if (!scope || scope === 'modules') return configManager.getModuleAsyncConfig();
    if (scope === IMAGE_GEN_NAME) return configManager.getImageConfig()?.async || null;
    if (scope === VOICE_GEN_NAME) return configManager.getVoiceConfig()?.async || null;
    const gen = configManager.getGeneratorByName(scope);
    return gen?.async || null;
}

/**
 * 解析 scope 生效的异步配置（集中式 async_config.global + async_config.scopes[scope] 按项覆写 + 领域开关）
 * @param {string} [scope] 'modules' / 'images' / generator.name
 * @returns {Object}
 */
export function resolveAsyncConfig(scope) {
    const scopeName = String(scope || 'modules').trim() || 'modules';
    const globalCfg = configManager.getGlobalAsyncConfig();
    return resolveScopeAsyncConfigCore(globalCfg, scopeName, {
        moduleAsync: scopeName === 'modules' ? configManager.getModuleAsyncConfig() : null,
        imageConfig: scopeName === IMAGE_GEN_NAME ? configManager.getImageConfig() : null,
        voiceConfig: scopeName === VOICE_GEN_NAME ? configManager.getVoiceConfig() : null,
    });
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
    return configManager.isModulesEnabled() && configManager.getModuleAsyncConfig().enabled === true;
}

/**
 * 小 Cc 是否应有任何可用 scope（模块异步开 或 配图开 或 存在启用的生成内容）
 * @returns {boolean}
 */
export function isAnyAsyncScopeAvailable() {
    if (!configManager.isExtensionEnabled()) return false;
    return isModuleAsyncEnabled()
        || configManager.isImageGenerationEnabled()
        || configManager.isVoiceEnabled()
        || configManager.getGenerators().length > 0;
}
