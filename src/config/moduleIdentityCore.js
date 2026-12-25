// src/config/moduleIdentityCore.js
// 模块稳定 ID、归档状态（archived）与双轨排序（promptOrder / displayOrder）纯核心（零 ST 依赖）。

/**
 * 生成唯一模块 ID
 * @param {string} [prefix='mod']
 * @returns {string}
 */
export function createModuleId(prefix = 'mod') {
    const p = String(prefix || 'mod').trim() || 'mod';
    return `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 为模块数组原地补齐唯一稳定 id（幂等：已有唯一 id 原样保留；有 builtinKey 优先生成确定性 id）
 * @param {Array<Object>} [modules=[]]
 * @returns {{ changed: boolean, modules: Array<Object> }}
 */
export function ensureModuleIds(modules = []) {
    const list = Array.isArray(modules) ? modules : [];
    const usedIds = new Set();
    let changed = false;

    for (const mod of list) {
        if (!mod || typeof mod !== 'object') continue;
        const existingId = typeof mod.id === 'string' ? mod.id.trim() : '';
        if (existingId && !usedIds.has(existingId)) {
            if (mod.id !== existingId) {
                mod.id = existingId;
                changed = true;
            }
            usedIds.add(existingId);
            continue;
        }

        const bKey = typeof mod.builtinKey === 'string' ? mod.builtinKey.trim() : '';
        const builtinCandidate = bKey ? `mod_builtin_${bKey}` : '';
        let nextId = (builtinCandidate && !usedIds.has(builtinCandidate)) ? builtinCandidate : createModuleId();
        while (usedIds.has(nextId)) {
            nextId = createModuleId();
        }
        mod.id = nextId;
        usedIds.add(nextId);
        changed = true;
    }

    return { changed, modules: list };
}

/**
 * 判断模块是否已归档
 * @param {Object} mod
 * @returns {boolean}
 */
export function isModuleArchived(mod) {
    return Boolean(mod && mod.archived === true);
}

function parseOptionalOrder(value) {
    if (value === undefined || value === null || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

/**
 * 获取模块提示词顺序值（promptOrder → order → fallbackIndex）
 * @param {Object} mod
 * @param {number} [fallbackIndex=0]
 * @returns {number}
 */
export function getModulePromptOrder(mod, fallbackIndex = 0) {
    const p = parseOptionalOrder(mod?.promptOrder);
    if (p !== null) return p;
    const o = parseOptionalOrder(mod?.order);
    if (o !== null) return o;
    return fallbackIndex;
}

/**
 * 获取模块样式显示顺序值（displayOrder → order → fallbackIndex）
 * @param {Object} mod
 * @param {number} [fallbackIndex=0]
 * @returns {number}
 */
export function getModuleDisplayOrder(mod, fallbackIndex = 0) {
    const d = parseOptionalOrder(mod?.displayOrder);
    if (d !== null) return d;
    const o = parseOptionalOrder(mod?.order);
    if (o !== null) return o;
    return fallbackIndex;
}

/**
 * 按提示词顺序（promptOrder）稳定排序（不修改原数组）
 * @param {Array<Object>} [modules=[]]
 * @returns {Array<Object>}
 */
export function sortModulesByPromptOrder(modules = []) {
    const list = Array.isArray(modules) ? modules : [];
    return list
        .map((mod, index) => ({ mod, index, key: getModulePromptOrder(mod, index) }))
        .sort((a, b) => (a.key - b.key) || (a.index - b.index))
        .map(entry => entry.mod);
}

/**
 * 按样式显示顺序（displayOrder）稳定排序（不修改原数组）
 * @param {Array<Object>} [modules=[]]
 * @returns {Array<Object>}
 */
export function sortModulesByDisplayOrder(modules = []) {
    const list = Array.isArray(modules) ? modules : [];
    return list
        .map((mod, index) => ({ mod, index, key: getModuleDisplayOrder(mod, index) }))
        .sort((a, b) => (a.key - b.key) || (a.index - b.index))
        .map(entry => entry.mod);
}

/**
 * 按名称查找非归档活跃模块
 * @param {Array<Object>} [modules=[]]
 * @param {string} name
 * @returns {Object|null}
 */
export function resolveActiveModuleByName(modules = [], name) {
    const target = String(name || '').trim();
    if (!target || !Array.isArray(modules)) return null;
    return modules.find(m => m && !isModuleArchived(m) && m.name === target) || null;
}

function matchesCompatibleName(mod, candidates) {
    const compat = mod?.compatibleModuleNames;
    if (!compat) return false;
    if (Array.isArray(compat)) {
        return candidates.some(c => c && compat.includes(c));
    }
    if (typeof compat === 'string') {
        const list = compat.split(',').map(s => s.trim()).filter(Boolean);
        return candidates.some(c => c && list.includes(c));
    }
    return false;
}

/**
 * 活跃优先查找模块配置（支持同名活跃模块覆盖归档模块）：
 *   1. 非归档精确 name 匹配
 *   2. 非归档 compatibleModuleNames 匹配
 *   3. 归档精确 name 匹配
 *   4. 归档 compatibleModuleNames 匹配
 * @param {Array<Object>} [modules=[]]
 * @param {string} name
 * @param {string} [originalName='']
 * @returns {Object|null}
 */
export function findModuleConfigForName(modules = [], name, originalName = '') {
    const list = Array.isArray(modules) ? modules : [];
    const n = String(name || '').trim();
    const o = String(originalName || '').trim();
    if (!n && !o) return null;
    const candidates = o && o !== n ? [o, n] : [n || o];

    const active = list.filter(m => m && !isModuleArchived(m));
    const archived = list.filter(m => m && isModuleArchived(m));

    return active.find(m => m.name === n)
        || active.find(m => matchesCompatibleName(m, candidates))
        || archived.find(m => m.name === n)
        || archived.find(m => matchesCompatibleName(m, candidates))
        || null;
}

/**
 * 构建用于 UI 样式渲染的模块列表：
 * - 活跃有效模块优先（同名时活跃模块绝对优先于已归档模块）
 * - 没有同名活跃替代的已归档模块仍保留其历史样式（仅过滤禁用变量）
 * @param {Array<Object>} [allModules=[]]
 * @param {Array<Object>|null} [effectiveActiveModules=null]
 * @returns {Array<Object>}
 */
export function resolveRenderableModules(allModules = [], effectiveActiveModules = null) {
    const all = Array.isArray(allModules) ? allModules : [];
    const activeList = Array.isArray(effectiveActiveModules)
        ? effectiveActiveModules.filter(m => m && !isModuleArchived(m))
        : all
            .filter(m => m && !isModuleArchived(m) && m.enabled !== false)
            .map(m => (Array.isArray(m.variables)
                ? { ...m, variables: m.variables.filter(v => v && v.enabled !== false) }
                : m));

    const result = [...activeList];
    const seenNames = new Set(activeList.map(m => m.name).filter(Boolean));

    for (const mod of all) {
        if (!mod || !isModuleArchived(mod)) continue;
        if (!mod.name || seenNames.has(mod.name)) continue;
        seenNames.add(mod.name);
        result.push(Array.isArray(mod.variables)
            ? { ...mod, variables: mod.variables.filter(v => v && v.enabled !== false) }
            : mod);
    }

    return result;
}

/**
 * 计算新建模块的下一组 promptOrder 与 displayOrder
 * @param {Array<Object>} [existingModules=[]]
 * @returns {{ promptOrder: number, displayOrder: number }}
 */
export function getNextOrdersForNewModule(existingModules = []) {
    const list = Array.isArray(existingModules) ? existingModules : [];
    if (list.length === 0) return { promptOrder: 0, displayOrder: 0 };
    let maxPrompt = -1;
    let maxDisplay = -1;
    list.forEach((mod, idx) => {
        if (!mod || typeof mod !== 'object') return;
        const p = getModulePromptOrder(mod, idx);
        const d = getModuleDisplayOrder(mod, idx);
        if (p > maxPrompt) maxPrompt = p;
        if (d > maxDisplay) maxDisplay = d;
    });
    return {
        promptOrder: maxPrompt + 1,
        displayOrder: maxDisplay + 1,
    };
}
