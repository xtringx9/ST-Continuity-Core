// src/builtins/modules/index.js
// 统一内置基础模块注册表骨架（零 ST 依赖）。
// Phase 7 将在此处正式注册基础模块模板并支持「内置 / 自定义」分组与一键恢复默认。

export const BUILTIN_MODULES_REGISTRY_VERSION = 1;

/** 内置模块模板注册表（Phase 7 填充） */
export const BUILTIN_MODULES = Object.freeze([]);

/**
 * 获取当前已注册的全部内置模块模板副本
 * @returns {Array<Object>}
 */
export function getBuiltinModules() {
    return BUILTIN_MODULES.map(m => ({ ...m }));
}

/**
 * 判断模块是否属于内置模块
 * @param {Object} mod
 * @returns {boolean}
 */
export function isBuiltinModule(mod) {
    if (!mod || typeof mod !== 'object') return false;
    if (typeof mod.builtinKey === 'string' && mod.builtinKey.trim()) return true;
    const modName = String(mod.name || '').trim();
    if (!modName) return false;
    return BUILTIN_MODULES.some(b => b && b.name === modName);
}

/**
 * 将模块列表按来源拆分为「内置模块」与「自定义模块」（保留原始相对顺序）
 * @param {Array<Object>} modules
 * @returns {{ builtinModules: Array<Object>, customModules: Array<Object> }}
 */
export function partitionModulesByOrigin(modules = []) {
    const builtinModules = [];
    const customModules = [];
    for (const mod of (Array.isArray(modules) ? modules : [])) {
        if (!mod || typeof mod !== 'object') continue;
        if (isBuiltinModule(mod)) builtinModules.push(mod);
        else customModules.push(mod);
    }
    return { builtinModules, customModules };
}
