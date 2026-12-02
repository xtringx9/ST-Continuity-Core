// floorModuleStore.js
// 异步模式生成内容的楼层级存取收口（F 一期 + swipe 套 swipe 二期）。
//
// 数据落点：chat[floor].ccore（**消息顶层独立键**，经 floorBridge；历史曾用 extra.ccore）
//   结构：
//     generators[genName][outerSwipeId] = {
//         swipe_id: innerSwipeId,                  // 当前激活的生成内容版本（内层 swipe）
//         swipes: { [innerSwipeId]: text }          // 该外层 swipe 下的全部版本
//     }
//   说明：
//     - genName = 'modules'（模块）或 generator.name（小剧场/角色心理等非模块生成内容）
//     - outerSwipeId = 对应正文 chat[floor].swipe_id；innerSwipeId = 同一 generator 的多版本
//     - active 指针内嵌在 swipe 节点内（方案 A：随消息/复制迁移不悬空）
//     - swipes 沿用 ST 概念（ST 正文即 chat[floor].swipes），语义对齐
//     - 复用 floorBridge（FLOOR_NS='ccore'），不直接操作 extra。
//     - 落点在顶层键而非 extra.ccore：ST 只对 extra 做 swipe 深拷/覆盖，不触碰 chat[floor].ccore，
//       使模块数据成为单一事实源，不随 swipe_info 复制、不被切 swipe 回滚。
//
// 本模块是写侧唯一入口：任何写入/删除后都应调用 notifyFloorModulesUpdated(mesId)，
// eventHandler 统一监听并刷新模块缓存（机制 A，收口一处）。

import * as floorBridge from '../shared/floorBridge.js';
import { chat } from '../../../../../../script.js';
import { errorLog, debugLog } from '../utils/logger.js';

/** floor 数据袋内生成内容存储 key */
export const GENERATORS_KEY = 'generators';

/** 版本集合 key（swipe 节点内，沿用 ST 概念：chat[floor].swipes） */
export const CONTENT_KEY = 'swipes';

/** 激活版本指针 key（swipe 节点内，沿用 ST 概念：chat[floor].swipe_id 即当前激活 swipe 索引） */
export const ACTIVE_KEY = 'swipe_id';

/** 版本元信息 key（swipe 节点内）：{ [innerSwipeId]: { promptIds: string[] } }，随节点整体搬运 */
export const META_KEY = 'meta';

/** 事件名：楼层模块数据变更 */
export const FLOOR_MODULES_UPDATED_EVENT = 'ccore-floor-modules-updated';

// 旧结构兼容迁移已注释（2026-08-17）：正式结构定为 generators[genName][outerSwipe] = { swipe_id, swipes }，
// 不再迁移 modulesBySwipe / 13f9e91 纯版本表 / generatorActive 独立层。如需恢复迁移，取消下方注释。
// /** 兼容旧 key：F 一期 modulesBySwipe = { [swipeId]: raw }（最旧结构） */
// const LEGACY_MODULES_BY_SWIPE_KEY = 'modulesBySwipe';
// /** 兼容旧 key：13f9e91 独立激活层 generatorActive[genName][outerSwipe] = innerSwipe */
// const LEGACY_ACTIVE_KEY = 'generatorActive';
// function migrateLegacyStructures(mesId) {
//     const bag = floorBridge.get(mesId, GENERATORS_KEY);
//     const genBag = bag && typeof bag === 'object' ? bag : {};
//     // 1) 最旧 modulesBySwipe → generators.modules[swipe].swipes
//     const legacyModules = floorBridge.get(mesId, LEGACY_MODULES_BY_SWIPE_KEY);
//     if (legacyModules && typeof legacyModules === 'object') {
//         if (!genBag.modules || typeof genBag.modules !== 'object' || !genBag.modules[Object.keys(legacyModules)[0]]?.[CONTENT_KEY]) {
//             const modules = genBag.modules && typeof genBag.modules === 'object' ? genBag.modules : {};
//             for (const [swipeId, raw] of Object.entries(legacyModules)) {
//                 if (raw) modules[swipeId] = { swipe_id: 0, swipes: { '0': raw } };
//             }
//             genBag.modules = modules;
//         }
//         floorBridge.del(mesId, LEGACY_MODULES_BY_SWIPE_KEY);
//     }
//     // 2) 13f9e91 纯版本表 → 包一层 swipes
//     let changed = false;
//     for (const genName of Object.keys(genBag)) {
//         const gen = genBag[genName];
//         if (!gen || typeof gen !== 'object') continue;
//         for (const oKey of Object.keys(gen)) {
//             const node = gen[oKey];
//             if (!node || typeof node !== 'object') continue;
//             if (node[CONTENT_KEY] === undefined) {
//                 const isPureVersions = Object.values(node).every(v => typeof v === 'string');
//                 if (isPureVersions) {
//                     gen[oKey] = { swipe_id: undefined, swipes: { ...node } };
//                     changed = true;
//                 }
//             }
//         }
//     }
//     // 3) 独立 generatorActive 层 → 合并进节点 swipe_id
//     const legacyActive = floorBridge.get(mesId, LEGACY_ACTIVE_KEY);
//     if (legacyActive && typeof legacyActive === 'object') {
//         for (const [genName, outerMap] of Object.entries(legacyActive)) {
//             if (!outerMap || typeof outerMap !== 'object') continue;
//             const gen = genBag[genName];
//             if (!gen || typeof gen !== 'object') continue;
//             for (const [oKey, innerSwipe] of Object.entries(outerMap)) {
//                 const node = gen[oKey];
//                 if (node && typeof node === 'object') {
//                     node.swipe_id = Number(innerSwipe);
//                     changed = true;
//                 }
//             }
//         }
//         floorBridge.del(mesId, LEGACY_ACTIVE_KEY);
//     }
//     if (changed || legacyModules) {
//         floorBridge.set(mesId, GENERATORS_KEY, genBag);
//         debugLog(`[floorModuleStore] 楼层 ${mesId} 旧存储结构已迁移到节点格式（swipe_id + swipes）`);
//     }
// }

/**
 * 取得某楼层某 generator 的存储袋（genName → { outerSwipeId: node }）。
 * 若不存在则按需创建（create=true）。
 * @param {number} mesId
 * @param {string} genName
 * @param {{create?: boolean}} [opts]
 * @returns {object|null} gen 数据袋（可能为 null：楼层无效）
 */
function genBagOf(mesId, genName, { create = false } = {}) {
    const bag = floorBridge.get(mesId, GENERATORS_KEY);
    if (!bag || typeof bag !== 'object') {
        if (!create) return null;
    }
    let gen = bag?.[genName];
    if (!gen || typeof gen !== 'object') {
        if (!create) return null;
        gen = {};
        floorBridge.set(mesId, GENERATORS_KEY, { ...(bag || {}), [genName]: gen });
    }
    return gen;
}

/**
 * 取得某楼层某 generator 指定外层 swipe 下的节点（{ active, swipes }）。
 * 若节点不存在则按需创建（create=true）。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @param {{create?: boolean}} [opts]
 * @returns {object|null}
 */
function nodeOf(mesId, genName, outerSwipeId, { create = false } = {}) {
    const gen = genBagOf(mesId, genName, { create });
    if (!gen) return null;
    const oKey = String(outerSwipeId);
    let node = gen[oKey];
    if (!node || typeof node !== 'object' || node[CONTENT_KEY] === undefined) {
        if (!create) return null;
        node = { swipe_id: 0, swipes: {} };
        gen[oKey] = node;
    }
    return node;
}

/**
 * 取得某楼层某 generator 指定外层 swipe 下的版本表（swipes）。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @returns {object|null} { innerSwipeId: text }
 */
function versionsOf(mesId, genName, outerSwipeId) {
    const node = nodeOf(mesId, genName, outerSwipeId);
    if (!node) return null;
    return node[CONTENT_KEY];
}

/** 持久化 gen 数据袋到 floor（写后触发 floorBridge.set） */
function persistGen(mesId, genName, gen) {
    floorBridge.set(mesId, GENERATORS_KEY, { ...(floorBridge.get(mesId, GENERATORS_KEY) || {}), [genName]: gen });
}

// ============================================================
// 版本读写
// ============================================================

/**
 * 写入某楼层某 generator 指定外层 swipe + 内层 swipe 的文本（覆盖该版本）。
 * 写后触发 FLOOR_MODULES_UPDATED_EVENT。
 * @param {number} mesId 楼层索引
 * @param {string} genName 'modules' 或 generator.name
 * @param {number|string} outerSwipeId 外层 swipe（对应正文 swipe_id）
 * @param {number|string} innerSwipeId 内层 swipe（生成内容版本）
 * @param {string} text 内容文本
 * @returns {boolean} 是否写入成功
 */
export function writeGeneratorContent(mesId, genName, outerSwipeId, innerSwipeId, text) {
    if (mesId === undefined || mesId === null) return false;
    const gen = genBagOf(mesId, genName, { create: true });
    if (!gen) {
        errorLog(`[floorModuleStore] 写入失败：楼层 ${mesId} 无效`);
        return false;
    }
    const node = nodeOf(mesId, genName, outerSwipeId, { create: true });
    node[CONTENT_KEY][String(innerSwipeId)] = text;
    persistGen(mesId, genName, gen);
    notifyFloorModulesUpdated(mesId, genName === 'modules' ? 'modules' : 'generator');
    return true;
}

/**
 * 读取某楼层某 generator 指定外层 swipe + 内层 swipe 的文本；无则返回 ''。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @param {number|string} innerSwipeId
 * @returns {string}
 */
export function readGeneratorContent(mesId, genName, outerSwipeId, innerSwipeId) {
    const versions = versionsOf(mesId, genName, outerSwipeId);
    if (!versions) return '';
    return versions[String(innerSwipeId)] || '';
}

/**
 * 列出某楼层某 generator 的版本 id（升序），用于计算「第几版」（写入引用记录时留作快照）。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @returns {number[]}
 */
export function getGeneratorVersionIds(mesId, genName, outerSwipeId) {
    const versions = versionsOf(mesId, genName, outerSwipeId);
    if (!versions) return [];
    return Object.keys(versions)
        .map(Number)
        .filter(n => Number.isFinite(n))
        .sort((a, b) => a - b);
}

/**
 * 列出某楼层某外层 swipe 下所有非模块生成内容及其版本 id（升序）。
 * 用于「引用」候选池：自动生成时随机挑一条番外、弹窗里手动选。
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @returns {Array<{generatorName:string, outerSwipeId:number, versionIds:number[]}>}
 */
export function listGeneratorsAtFloor(mesId, outerSwipeId) {
    const bag = floorBridge.get(mesId, GENERATORS_KEY);
    if (!bag || typeof bag !== 'object') return [];
    const out = [];
    for (const genName of Object.keys(bag)) {
        if (genName === 'modules') continue;
        const versions = versionsOf(mesId, genName, outerSwipeId);
        if (!versions) continue;
        const versionIds = Object.keys(versions)
            .map(Number)
            .filter(n => Number.isFinite(n))
            .sort((a, b) => a - b);
        if (versionIds.length) {
            out.push({ generatorName: genName, outerSwipeId: Number(outerSwipeId) || 0, versionIds });
        }
    }
    return out;
}

/**
 * 读取某版本的元信息（来源提示词等）；没有则返回 null。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @param {number|string} innerSwipeId
 * @returns {object|null}
 */
export function readGeneratorMeta(mesId, genName, outerSwipeId, innerSwipeId) {
    const node = nodeOf(mesId, genName, outerSwipeId);
    const metas = node?.[META_KEY];
    if (!metas || typeof metas !== 'object') return null;
    return metas[String(innerSwipeId)] || null;
}

/**
 * 覆盖某版本的元信息（版本不存在则不写）。用于番外的「来源重映射」。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @param {number|string} innerSwipeId
 * @param {object} meta
 * @returns {boolean}
 */
export function writeGeneratorMeta(mesId, genName, outerSwipeId, innerSwipeId, meta) {
    if (!meta || typeof meta !== 'object') return false;
    const node = nodeOf(mesId, genName, outerSwipeId);
    if (!node) return false;
    const versions = node[CONTENT_KEY];
    if (!Object.prototype.hasOwnProperty.call(versions, String(innerSwipeId))) return false;
    if (!node[META_KEY] || typeof node[META_KEY] !== 'object') node[META_KEY] = {};
    node[META_KEY][String(innerSwipeId)] = meta;
    const gen = genBagOf(mesId, genName);
    if (!gen) return false;
    persistGen(mesId, genName, gen);
    notifyFloorModulesUpdated(mesId, genName === 'modules' ? 'modules' : 'generator');
    return true;
}

/**
 * 读取某楼层某 generator 指定外层 swipe 的全部版本。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @param {{includeEmpty?: boolean}} [opts] includeEmpty=true 时包含空文本版本（编辑区需要；默认过滤空）
 * @returns {Object<number|string, string>} { innerSwipeId: text }
 */
export function readAllGeneratorContents(mesId, genName, outerSwipeId, { includeEmpty = false } = {}) {
    const versions = versionsOf(mesId, genName, outerSwipeId);
    if (!versions) return {};
    const out = {};
    for (const [innerSwipeId, text] of Object.entries(versions)) {
        if (includeEmpty || text) out[innerSwipeId] = text;
    }
    return out;
}

/**
 * 列出某楼层已存在的生成内容名（不含 'modules'）。
 * 含已从配置删除、但仍有历史内容的名称——总览面板据此能看到"全部"生成内容。
 * @param {number} mesId
 * @returns {string[]} 生成内容名数组
 */
export function listGeneratorNames(mesId) {
    const bag = floorBridge.get(mesId, GENERATORS_KEY);
    if (!bag || typeof bag !== 'object') return [];
    return Object.keys(bag).filter(n => n !== 'modules');
}

/**
 * 合并两个 generator 数据袋：外层 swipe 缺则补；同名外层 swipe 下，
 * 内层版本接在目标已有最大 id 之后，激活指针保留目标原有值。
 * @param {Object} target
 * @param {Object} source
 * @returns {Object}
 */
function mergeGeneratorBag(target, source) {
    const out = { ...target };
    for (const [outerSwipeId, srcNode] of Object.entries(source || {})) {
        if (!srcNode || typeof srcNode !== 'object') continue;
        const dstNode = out[outerSwipeId];
        if (!dstNode || typeof dstNode !== 'object') {
            out[outerSwipeId] = srcNode;
            continue;
        }
        const dstSwipes = { ...(dstNode[CONTENT_KEY] || {}) };
        const dstMeta = { ...(dstNode[META_KEY] || {}) };
        const srcMeta = srcNode[META_KEY] && typeof srcNode[META_KEY] === 'object' ? srcNode[META_KEY] : {};
        let maxId = Object.keys(dstSwipes)
            .map(Number)
            .filter(Number.isFinite)
            .reduce((max, n) => Math.max(max, n), -1);
        for (const [oldId, text] of Object.entries(srcNode[CONTENT_KEY] || {})) {
            maxId += 1;
            dstSwipes[String(maxId)] = text;
            // 版本重编号 → 元信息跟着改 key（否则来源会对到别的版本上）
            if (srcMeta[oldId]) dstMeta[String(maxId)] = srcMeta[oldId];
        }
        out[outerSwipeId] = { ...dstNode, [CONTENT_KEY]: dstSwipes };
        if (Object.keys(dstMeta).length > 0) out[outerSwipeId][META_KEY] = dstMeta;
    }
    return out;
}

/**
 * 把某个生成内容的存储 key 从 oldName 重命名为 newName（当前聊天全部楼层）。
 * 用于配置里的 name 改过之后、历史数据仍挂在旧 key 上的场景。
 * 目标 key 已存在时走合并，不覆盖已有内容。
 * @param {string} oldName 存储里的旧 key
 * @param {string} newName 配置里的新 name
 * @returns {{floors:number, merged:number}} 迁移楼层数 / 发生合并的楼层数
 */
export function renameGeneratorKey(oldName, newName) {
    const from = String(oldName ?? '');
    const to = String(newName ?? '');
    if (!from || !to || from === to) return { floors: 0, merged: 0 };

    const chatArr = Array.isArray(chat) ? chat : [];
    let floors = 0;
    let merged = 0;

    for (let mesId = 0; mesId < chatArr.length; mesId++) {
        const bag = floorBridge.get(mesId, GENERATORS_KEY);
        if (!bag || typeof bag !== 'object' || !(from in bag)) continue;

        const nextBag = { ...bag };
        const source = nextBag[from];
        delete nextBag[from];

        if (!nextBag[to]) {
            nextBag[to] = source;
        } else {
            nextBag[to] = mergeGeneratorBag(nextBag[to], source);
            merged += 1;
        }

        floorBridge.set(mesId, GENERATORS_KEY, nextBag);
        notifyFloorModulesUpdated(mesId);
        floors += 1;
    }

    debugLog(`[floorModuleStore] 生成内容 key 重命名 ${from} → ${to}，迁移 ${floors} 个楼层，合并 ${merged} 个楼层`);
    return { floors, merged };
}

/**
 * 追加一个新版本（innerSwipeId = 当前最大 + 1），并设为当前激活版本。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @param {string} text
 * @param {{promptIds?: string[], floorAnchor?: string|number, floorAnchorFloor?: number, refs?: Array<{generatorName:string, mesId:number, outerSwipeId?:number, versionId:number|string, versionIndex?:number}>}|null} [meta] 版本元信息（来源提示词 / module_data 楼层锚点及其解析楼层 / 引用的番外坐标）；未传则清掉该 id 上可能残留的旧 meta
 * @returns {number} 新版本 innerSwipeId；失败返回 -1
 */
export function appendGeneratorContent(mesId, genName, outerSwipeId, text, meta = null) {
    if (mesId === undefined || mesId === null) return -1;
    const gen = genBagOf(mesId, genName, { create: true });
    if (!gen) {
        errorLog(`[floorModuleStore] 追加失败：楼层 ${mesId} 无效`);
        return -1;
    }
    const node = nodeOf(mesId, genName, outerSwipeId, { create: true });
    const versions = node[CONTENT_KEY];
    // 找出当前最大内层 id（支持数字字符串），新版本 = max + 1
    const existingIds = Object.keys(versions)
        .map(Number)
        .filter(n => Number.isFinite(n));
    const nextId = existingIds.length > 0 ? Math.max(...existingIds) + 1 : 0;
    versions[nextId] = text;
    node.swipe_id = nextId;
    // id 会被复用（删掉最大版本后再追加）→ 先清旧 meta，避免新版本顶着上一个版本的来源
    if (node[META_KEY] && typeof node[META_KEY] === 'object') delete node[META_KEY][nextId];
    if (meta && typeof meta === 'object') {
        if (!node[META_KEY] || typeof node[META_KEY] !== 'object') node[META_KEY] = {};
        node[META_KEY][nextId] = meta;
    }
    persistGen(mesId, genName, gen);
    notifyFloorModulesUpdated(mesId, genName === 'modules' ? 'modules' : 'generator');
    return nextId;
}

/**
 * 覆盖当前激活版本（若无激活版本则覆盖 0）。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @param {string} text
 * @returns {boolean}
 */
export function overwriteGeneratorContent(mesId, genName, outerSwipeId, text) {
    const active = getActiveGeneratorSwipe(mesId, genName, outerSwipeId);
    return writeGeneratorContent(mesId, genName, outerSwipeId, active, text);
}

/**
 * 删除某楼层某 generator 指定外层 swipe + 内层 swipe 的版本。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @param {number|string} innerSwipeId
 * @returns {boolean} 是否删除了某版本
 */
export function deleteGeneratorContent(mesId, genName, outerSwipeId, innerSwipeId) {
    const gen = genBagOf(mesId, genName);
    if (!gen) return false;
    const oKey = String(outerSwipeId);
    const node = gen[oKey];
    if (!node || typeof node !== 'object' || node[CONTENT_KEY] === undefined) return false;
    const versions = node[CONTENT_KEY];
    if (!Object.prototype.hasOwnProperty.call(versions, String(innerSwipeId))) return false;
    delete versions[String(innerSwipeId)];
    // 元信息与版本同生共死（否则 id 复用时会读到上一个版本的来源）
    if (node[META_KEY] && typeof node[META_KEY] === 'object') delete node[META_KEY][String(innerSwipeId)];
    // 若删除的是激活版本，回退到剩余最大版本
    if (String(node.swipe_id) === String(innerSwipeId)) {
        const remaining = Object.keys(versions).map(Number).filter(n => Number.isFinite(n));
        node.swipe_id = remaining.length > 0 ? Math.max(...remaining) : 0;
    }
    persistGen(mesId, genName, gen);
    notifyFloorModulesUpdated(mesId, genName === 'modules' ? 'modules' : 'generator');
    return true;
}

// ============================================================
// 激活版本指针（内嵌在 swipe 节点内）
// ============================================================

/**
 * 读取某楼层某 generator 指定外层 swipe 的当前激活版本 id。
 * 无激活指针时回退到该外层 swipe 下最大版本；无任何版本时返回 0。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @returns {number}
 */
export function getActiveGeneratorSwipe(mesId, genName, outerSwipeId) {
    const node = nodeOf(mesId, genName, outerSwipeId);
    if (node && node.swipe_id !== undefined && node.swipe_id !== null) {
        const n = Number(node.swipe_id);
        if (Number.isFinite(n)) return n;
    }
    // 无指针 → 回退到该外层 swipe 下最大版本
    const versions = versionsOf(mesId, genName, outerSwipeId);
    if (versions) {
        const ids = Object.keys(versions).map(Number).filter(n => Number.isFinite(n));
        if (ids.length > 0) return Math.max(...ids);
    }
    return 0;
}

/**
 * 设置某楼层某 generator 指定外层 swipe 的激活版本。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @param {number|string} innerSwipeId
 * @param {{notify?: boolean}} [opts] notify=false 跳过事件（批量写时避免重复）
 * @returns {boolean}
 */
export function setActiveGeneratorSwipe(mesId, genName, outerSwipeId, innerSwipeId, { notify = true } = {}) {
    if (mesId === undefined || mesId === null) return false;
    const gen = genBagOf(mesId, genName, { create: true });
    if (!gen) return false;
    const node = nodeOf(mesId, genName, outerSwipeId, { create: true });
    node.swipe_id = String(innerSwipeId);
    persistGen(mesId, genName, gen);
    if (notify) notifyFloorModulesUpdated(mesId, genName === 'modules' ? 'modules' : 'generator');
    return true;
}

// ============================================================
// 便捷别名（'modules' 专用，兼容旧调用方 + 简化模块读写）
// ============================================================

/**
 * 读取某楼层指定 swipe 的模块数据（当前激活版本）。
 * @param {number} mesId
 * @param {number|string} swipeId 外层 swipe（对应正文 swipe_id）
 * @returns {string}
 */
export function readFloorModules(mesId, swipeId) {
    const active = getActiveGeneratorSwipe(mesId, 'modules', swipeId);
    return readGeneratorContent(mesId, 'modules', swipeId, active);
}

/**
 * 写入某楼层指定 swipe 的模块数据（覆盖当前激活版本，等效旧 writeFloorModules）。
 * @param {number} mesId
 * @param {number|string} swipeId
 * @param {string} rawText
 * @returns {boolean}
 */
export function writeFloorModules(mesId, swipeId, rawText) {
    const active = getActiveGeneratorSwipe(mesId, 'modules', swipeId);
    return writeGeneratorContent(mesId, 'modules', swipeId, active, rawText);
}

/**
 * 读取某楼层全部 swipe 的模块数据（当前激活版本，只含非空项）。
 * @param {number} mesId
 * @returns {Object<number|string, string>}
 */
export function readAllFloorModules(mesId) {
    const bag = floorBridge.get(mesId, GENERATORS_KEY);
    const modules = bag?.modules;
    if (!modules || typeof modules !== 'object') return {};
    const out = {};
    for (const [outerSwipeId, node] of Object.entries(modules)) {
        if (!node || typeof node !== 'object' || node[CONTENT_KEY] === undefined) continue;
        const text = readGeneratorContent(mesId, 'modules', outerSwipeId, getActiveGeneratorSwipe(mesId, 'modules', outerSwipeId));
        if (text) out[outerSwipeId] = text;
    }
    return out;
}

/**
 * 删除某楼层指定 swipe 的模块数据（当前激活版本；删后回退剩余最大版本）。
 * @param {number} mesId
 * @param {number|string} swipeId
 */
export function deleteFloorModules(mesId, swipeId) {
    const active = getActiveGeneratorSwipe(mesId, 'modules', swipeId);
    deleteGeneratorContent(mesId, 'modules', swipeId, active);
}

/**
 * 删除某楼层某一「外层 swipe 索引（whole outer swipe）」在所有 generator 下的节点，并把后续外层节点 **key 前移**上来。
 * 用途：正文删除了某个 swipe 后，floor 里对应的 outerSwipeId 节点成为孤儿（不止 modules，整个 generators 袋都受影响），
 * 手动清理该索引节点，并把原 index>target 的节点 key 减 1 对齐（deletedIdx 后续补位）。
 * 只作用于 floor 内部（各 gen 的 node 整体移动），不触碰正文 swipes。
 * @param {number} mesId
 * @param {number|string} targetOuterSwipeId 要删除的外层 swipe 索引
 * @param {{notify?: boolean}} [opts]
 * @returns {boolean} 是否至少删除了一个节点
 */
export function deleteOuterSwipeNode(mesId, targetOuterSwipeId, { notify = true } = {}) {
    const bag = floorBridge.get(mesId, GENERATORS_KEY);
    if (!bag || typeof bag !== 'object') { debugLog(`[deleteOuterSwipeNode] 楼层 ${mesId} 无 generators 袋`); return false; }
    const tIdx = Number(targetOuterSwipeId);
    let removed = false;
    const newBag = {};
    debugLog(`[deleteOuterSwipeNode] 楼层 ${mesId} 目标外层 ${tIdx}，删除前 bag keys:`, Object.keys(bag));
    // 遍历所有 generator：各自删除目标索引节点 + 后续 key 前移
    for (const [genName, gen] of Object.entries(bag)) {
        if (!gen || typeof gen !== 'object') { newBag[genName] = gen; continue; }
        const outerKeys = Object.keys(gen)
            .map(Number).filter(n => Number.isFinite(n) && hasOwn(gen, String(n)))
            .sort((a, b) => a - b);
        debugLog(`[deleteOuterSwipeNode] ${genName} outer keys:`, outerKeys);
        if (!outerKeys.includes(tIdx)) { newBag[genName] = gen; continue; } // 该 gen 无此节点，保持
        removed = true;
        const newGen = {};
        for (const ok of outerKeys) {
            if (ok === tIdx) continue; // 删除目标
            const newKey = ok > tIdx ? ok - 1 : ok;
            newGen[String(newKey)] = gen[String(ok)];
        }
        debugLog(`[deleteOuterSwipeNode] ${genName} 删除 ${tIdx} 后 keys:`, Object.keys(newGen));
        newBag[genName] = newGen;
    }
    if (!removed) { debugLog(`[deleteOuterSwipeNode] 无 generator 含目标外层 ${tIdx}，未删除`); return false; }
    floorBridge.set(mesId, GENERATORS_KEY, newBag);
    debugLog(`[deleteOuterSwipeNode] 写回后 bag keys:`, Object.keys(newBag));
    if (notify) notifyFloorModulesUpdated(mesId);
    return true;
}

/** Object.prototype.hasOwnProperty 简化 */
function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * 在某楼层某一「外层 swipe 索引」（whole outer swipe）之前插入一个**空白节点**，并把该索引及后续外层节点 **key 后移**一位。
 * 用途：正文删除了某个 swipe 后，floor 里对应索引的节点缺失；手动补一个空白占位节点，
 * 使原 index>=target 的节点 key 全部 +1 对齐（空位补到 target）。
 * 空白节点 = { swipe_id:0, swipes:{} }（无生成内容，用户后续再生成/编辑填充）。
 * 只作用于 floor 内部（各 gen 的 node 整体移动），不触碰正文 swipes。
 * @param {number} mesId
 * @param {number|string} beforeOuterSwipeId 在哪个外层索引之前插入（即插入后新节点的 key = 该索引）
 * @param {{notify?: boolean}} [opts]
 * @returns {boolean} 是否插入成功
 */
export function insertOuterSwipeNode(mesId, beforeOuterSwipeId, { notify = true } = {}) {
    const bag = floorBridge.get(mesId, GENERATORS_KEY);
    if (!bag || typeof bag !== 'object') {
        // 无 generators 袋：创建一个仅含空节点的袋
        const newBag = {};
        const genName = 'modules'; // 至少为模块建一个空外层节点占位
        const emptyNode = { swipe_id: 0, swipes: {} };
        newBag[genName] = { [String(beforeOuterSwipeId)]: emptyNode };
        floorBridge.set(mesId, GENERATORS_KEY, newBag);
        if (notify) notifyFloorModulesUpdated(mesId);
        return true;
    }
    const bIdx = Number(beforeOuterSwipeId);
    let inserted = false;
    const newBag = {};
    for (const [genName, gen] of Object.entries(bag)) {
        if (!gen || typeof gen !== 'object') { newBag[genName] = gen; continue; }
        const outerKeys = Object.keys(gen)
            .map(Number).filter(n => Number.isFinite(n) && hasOwn(gen, String(n)))
            .sort((a, b) => a - b);
        const newGen = {};
        // 在 bIdx 之前插入空节点；原 key>=bIdx 的节点 key 全部 +1 后移
        let insertedHere = false;
        for (const ok of outerKeys) {
            if (ok >= bIdx && !insertedHere) {
                newGen[String(bIdx)] = { swipe_id: 0, swipes: {} };
                insertedHere = true;
            }
            const newKey = ok >= bIdx ? ok + 1 : ok;
            newGen[String(newKey)] = gen[String(ok)];
        }
        if (!insertedHere) {
            // 该 gen 所有 key < bIdx（等 bIdx 无节点）→ 空节点插在 bIdx（等价末尾若 bIdx 最大）
            newGen[String(bIdx)] = { swipe_id: 0, swipes: {} };
            insertedHere = true;
        }
        if (insertedHere) inserted = true;
        newBag[genName] = newGen;
    }
    if (!inserted) return false;
    floorBridge.set(mesId, GENERATORS_KEY, newBag);
    if (notify) notifyFloorModulesUpdated(mesId);
    return true;
}

/**
 * 通知缓存层「某楼层模块数据已变更」（机制 A 收口）。
 * 将来若换机制（如直接调 moduleCacheManager），只改此函数。
 * @param {number} mesId
 */
export function notifyFloorModulesUpdated(mesId, kind = 'modules') {
    try {
        window.dispatchEvent(new CustomEvent(FLOOR_MODULES_UPDATED_EVENT, {
            detail: { mesId, kind },
        }));
    } catch (err) {
        console.warn('[floorModuleStore] 通知模块数据变更失败:', err);
    }
}
