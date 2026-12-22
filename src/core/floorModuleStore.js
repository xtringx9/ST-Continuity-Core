// floorModuleStore.js
// 异步模式生成内容的楼层级存取收口（统一版本对象格式 + swipe 套 swipe）。
//
// 数据落点：chat[floor].ccore（**消息顶层独立键**，经 floorBridge；历史曾用 extra.ccore）
//   结构：
//     generators[genName][outerSwipeId] = {
//         swipe_id: innerSwipeId,                  // 当前激活的生成内容版本（内层 swipe）
//         swipes: {
//             [innerSwipeId]: {                    // 自包含版本对象（版本内容与元信息/配图同生共死）
//                 text: '生成文本内容',
//                 promptIds?: ['...'],
//                 floorAnchor?: '...',
//                 floorAnchorFloor?: 12,
//                 refs?: [ ... ],
//                 externalRefs?: [ ... ],
//                 createdAt?: 1734500000000,
//                 images?: ImagePlanBucket
//             }
//         }
//     }
//   说明：
//     - genName = 'modules'（模块）、'images'（正文配图）或 generator.name（小剧场/角色心理等普通番外）
//     - outerSwipeId = 对应正文 chat[floor].swipe_id；innerSwipeId = 同一 generator 的多版本
//     - 读取时平滑兼容旧格式（swipes[innerId] 为纯 string + 平行 meta 表），提供显式手动迁移入口
//     - 复用 floorBridge（FLOOR_NS='ccore'），不直接操作 extra。
//
// 本模块是写侧唯一入口：任何写入/删除后都应调用 notifyFloorModulesUpdated(mesId, kind)，
// eventHandler 统一监听并刷新模块缓存（机制 A，收口一处）。

import * as floorBridge from '../shared/floorBridge.js';
import { chat } from '../../../../../../script.js';
import { errorLog, debugLog } from '../utils/logger.js';
import {
    GENERATORS_KEY,
    CONTENT_KEY,
    ACTIVE_KEY,
    META_KEY,
    MODULE_GEN_NAME,
    IMAGE_GEN_NAME,
    VOICE_GEN_NAME,
    SPECIAL_GENERATOR_NAMES,
    isReservedGeneratorName,
    isSpecialGenerator,
    kindOfGenerator,
    isVersionObject,
    extractVersionText,
    extractVersionMeta,
    normalizeVersionEntry,
    writeVersionTextOnNode,
    writeVersionMetaOnNode,
    writeVersionObjectOnNode,
    appendVersionOnNode,
    deleteVersionOnNode,
    mergeGeneratorBag,
    readGeneratorTextFromMessage,
    inspectLegacyGeneratorData,
    migrateGeneratorNode,
} from './floorVersionModel.js';

export {
    GENERATORS_KEY,
    CONTENT_KEY,
    ACTIVE_KEY,
    META_KEY,
    MODULE_GEN_NAME,
    IMAGE_GEN_NAME,
    VOICE_GEN_NAME,
    SPECIAL_GENERATOR_NAMES,
    isReservedGeneratorName,
    isSpecialGenerator,
    isVersionObject,
    extractVersionText,
    extractVersionMeta,
    normalizeVersionEntry,
    writeVersionTextOnNode,
    writeVersionMetaOnNode,
    deleteVersionOnNode,
    readGeneratorTextFromMessage,
    migrateGeneratorNode,
};

/** 事件名：楼层模块数据变更 */
export const FLOOR_MODULES_UPDATED_EVENT = 'ccore-floor-modules-updated';

/**
 * 取得某楼层某 generator 的存储袋（genName → { outerSwipeId: node }）。
 * 若不存在则按需创建（create=true）。
 * @param {number} mesId
 * @param {string} genName
 * @param {{create?: boolean}} [opts]
 * @returns {object|null} gen 数据袋（可能为 null：楼层无效）
 */
function genBagOf(mesId, genName, { create = false } = {}) {
    if (create && (!Array.isArray(chat) || !chat[mesId])) return null;
    const bag = floorBridge.get(mesId, GENERATORS_KEY);
    if (!bag || typeof bag !== 'object') {
        if (!create) return null;
        return {};
    }
    const gen = bag[genName];
    if (!gen || typeof gen !== 'object') {
        if (!create) return null;
        return {};
    }
    return gen;
}

/**
 * 在指定的 gen 存储袋内取得（或创建）外层 swipe 节点，确保与 persistGen 使用同一引用。
 * @param {object} gen
 * @param {number|string} outerSwipeId
 * @returns {object}
 */
function ensureNodeInGen(gen, outerSwipeId) {
    const oKey = String(outerSwipeId);
    let node = gen[oKey];
    if (!node || typeof node !== 'object' || node[CONTENT_KEY] === undefined) {
        node = { swipe_id: 0, swipes: {} };
        gen[oKey] = node;
    }
    return node;
}

/**
 * 取得某楼层某 generator 指定外层 swipe 下的节点（{ swipe_id, swipes }）。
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
    if (create) return ensureNodeInGen(gen, outerSwipeId);
    const oKey = String(outerSwipeId);
    const node = gen[oKey];
    if (!node || typeof node !== 'object' || node[CONTENT_KEY] === undefined) {
        return null;
    }
    return node;
}

/**
 * 取得某楼层某 generator 指定外层 swipe 下的版本表（swipes）。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @returns {object|null} { innerSwipeId: versionObjOrText }
 */
function versionsOf(mesId, genName, outerSwipeId) {
    const node = nodeOf(mesId, genName, outerSwipeId);
    if (!node) return null;
    return node[CONTENT_KEY];
}

/** 持久化 gen 数据袋到 floor（写后触发 floorBridge.set） */
function persistGen(mesId, genName, gen) {
    if (!Array.isArray(chat) || !chat[mesId]) return undefined;
    return floorBridge.set(mesId, GENERATORS_KEY, { ...(floorBridge.get(mesId, GENERATORS_KEY) || {}), [genName]: gen });
}

/** Object.prototype.hasOwnProperty 简化 */
function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
}

// ============================================================
// 版本读写（文本 / 元信息 / 完整版本对象）
// ============================================================

/**
 * 写入某楼层某 generator 指定外层 swipe + 内层 swipe 的文本（带写保护：保留同级 images、createdAt 与元信息）。
 * 若原版本为旧字符串 + 平行 meta，会自动平滑升级为统一版本对象。
 * 写后触发 FLOOR_MODULES_UPDATED_EVENT。
 * @param {number} mesId 楼层索引
 * @param {string} genName 'modules'、'images' 或 generator.name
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
    const node = ensureNodeInGen(gen, outerSwipeId);
    if (!writeVersionTextOnNode(node, innerSwipeId, text)) return false;
    persistGen(mesId, genName, gen);
    notifyFloorModulesUpdated(mesId, kindOfGenerator(genName));
    return true;
}

/**
 * 读取某楼层某 generator 指定外层 swipe + 内层 swipe 的文本；无则返回 ''。
 * 兼容新格式版本对象与旧格式字符串。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @param {number|string} innerSwipeId
 * @returns {string}
 */
export function readGeneratorContent(mesId, genName, outerSwipeId, innerSwipeId) {
    const versions = versionsOf(mesId, genName, outerSwipeId);
    if (!versions) return '';
    return extractVersionText(versions[String(innerSwipeId)]);
}

/**
 * 读取某楼层某 generator 指定版本的完整版本对象（归一化后的浅拷贝，兼容旧格式）；不存在返回 null。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @param {number|string} innerSwipeId
 * @returns {object|null}
 */
export function readGeneratorVersion(mesId, genName, outerSwipeId, innerSwipeId) {
    const node = nodeOf(mesId, genName, outerSwipeId);
    const versions = node?.[CONTENT_KEY];
    const key = String(innerSwipeId);
    if (!versions || !hasOwn(versions, key)) return null;
    const legacyMeta = isVersionObject(node?.[META_KEY]?.[key]) ? node[META_KEY][key] : null;
    return normalizeVersionEntry(versions[key], legacyMeta);
}

/**
 * 写入某楼层某 generator 指定版本的完整版本对象（供 ImagePlan / 番外内嵌配图写入）。
 * 写后触发 FLOOR_MODULES_UPDATED_EVENT。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @param {number|string} innerSwipeId
 * @param {object} versionObj
 * @returns {boolean}
 */
export function writeGeneratorVersion(mesId, genName, outerSwipeId, innerSwipeId, versionObj) {
    if (mesId === undefined || mesId === null || !isVersionObject(versionObj)) return false;
    const gen = genBagOf(mesId, genName, { create: true });
    if (!gen) {
        errorLog(`[floorModuleStore] 写入版本对象失败：楼层 ${mesId} 无效`);
        return false;
    }
    const node = ensureNodeInGen(gen, outerSwipeId);
    if (!writeVersionObjectOnNode(node, innerSwipeId, versionObj)) return false;
    persistGen(mesId, genName, gen);
    notifyFloorModulesUpdated(mesId, kindOfGenerator(genName));
    return true;
}

/**
 * 追加一个完整版本对象（innerSwipeId = 当前最大 + 1），并设为当前激活版本。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @param {object} versionObj
 * @returns {number} 新版本 innerSwipeId；失败返回 -1
 */
export function appendGeneratorVersion(mesId, genName, outerSwipeId, versionObj) {
    if (mesId === undefined || mesId === null || !isVersionObject(versionObj)) return -1;
    const gen = genBagOf(mesId, genName, { create: true });
    if (!gen) {
        errorLog(`[floorModuleStore] 追加版本对象失败：楼层 ${mesId} 无效`);
        return -1;
    }
    const node = ensureNodeInGen(gen, outerSwipeId);
    const nextId = appendVersionOnNode(node, versionObj);
    if (nextId < 0) return -1;
    persistGen(mesId, genName, gen);
    notifyFloorModulesUpdated(mesId, kindOfGenerator(genName));
    return nextId;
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
 * 列出某楼层某外层 swipe 下所有普通生成内容及其版本 id（升序），自动过滤特殊 generator（modules / images）。
 * 用于「引用」候选池：弹窗里手动选来源与版本。
 * @param {number} mesId
 * @param {number|string} outerSwipeId
 * @returns {Array<{generatorName:string, outerSwipeId:number, versionIds:number[]}>}
 */
export function listGeneratorsAtFloor(mesId, outerSwipeId) {
    const bag = floorBridge.get(mesId, GENERATORS_KEY);
    if (!bag || typeof bag !== 'object') return [];
    const out = [];
    for (const genName of Object.keys(bag)) {
        if (isSpecialGenerator(genName) || isReservedGeneratorName(genName)) continue;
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
 * 兼容新格式版本对象内联字段与旧格式平行 node.meta。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @param {number|string} innerSwipeId
 * @returns {object|null}
 */
export function readGeneratorMeta(mesId, genName, outerSwipeId, innerSwipeId) {
    const node = nodeOf(mesId, genName, outerSwipeId);
    return extractVersionMeta(node, innerSwipeId);
}

/**
 * 覆盖某版本的元信息（版本不存在则不写），保留版本对象上的 text/createdAt/images 等同级字段。
 * 用于番外的「来源重映射」与楼层/指向补录。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @param {number|string} innerSwipeId
 * @param {object} meta
 * @returns {boolean}
 */
export function writeGeneratorMeta(mesId, genName, outerSwipeId, innerSwipeId, meta) {
    if (!meta || typeof meta !== 'object') return false;
    const gen = genBagOf(mesId, genName);
    if (!gen) return false;
    const node = gen[String(outerSwipeId)];
    if (!node || typeof node !== 'object' || node[CONTENT_KEY] === undefined) return false;
    if (!writeVersionMetaOnNode(node, innerSwipeId, meta)) return false;
    persistGen(mesId, genName, gen);
    notifyFloorModulesUpdated(mesId, kindOfGenerator(genName));
    return true;
}

/**
 * 读取某楼层某 generator 指定外层 swipe 的全部版本文本。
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
    for (const [innerSwipeId, entry] of Object.entries(versions)) {
        const text = extractVersionText(entry);
        if (includeEmpty || text) out[innerSwipeId] = text;
    }
    return out;
}

/**
 * 列出某楼层已存在的普通生成内容名（不含特殊 generator：'modules' / 'images'）。
 * 含已从配置删除、但仍有历史内容的名称——总览面板据此能看到"全部"生成内容。
 * @param {number} mesId
 * @returns {string[]} 生成内容名数组
 */
export function listGeneratorNames(mesId) {
    const bag = floorBridge.get(mesId, GENERATORS_KEY);
    if (!bag || typeof bag !== 'object') return [];
    return Object.keys(bag).filter(n => !isSpecialGenerator(n) && !isReservedGeneratorName(n));
}

/**
 * 把某个生成内容的存储 key 从 oldName 重命名为 newName（当前聊天全部楼层）。
 * 用于配置里的 name 改过之后、历史数据仍挂在旧 key 上的场景。
 * 目标 key 已存在时走合并，不覆盖已有内容；特殊 generator 名称禁止重命名。
 * @param {string} oldName 存储里的旧 key
 * @param {string} newName 配置里的新 name
 * @returns {{floors:number, merged:number}} 迁移楼层数 / 发生合并的楼层数
 */
export function renameGeneratorKey(oldName, newName) {
    const from = String(oldName ?? '');
    const to = String(newName ?? '');
    if (!from || !to || from === to || isSpecialGenerator(from) || isSpecialGenerator(to) || isReservedGeneratorName(from) || isReservedGeneratorName(to)) {
        return { floors: 0, merged: 0 };
    }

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
        notifyFloorModulesUpdated(mesId, 'generator');
        floors += 1;
    }

    debugLog(`[floorModuleStore] 生成内容 key 重命名 ${from} → ${to}，迁移 ${floors} 个楼层，合并 ${merged} 个楼层`);
    return { floors, merged };
}

/**
 * 追加一个新版本（innerSwipeId = 当前最大 + 1），并设为当前激活版本。
 * 存储为统一版本对象格式，不再写平行 node.meta。
 * @param {number} mesId
 * @param {string} genName
 * @param {number|string} outerSwipeId
 * @param {string} text
 * @param {{promptIds?: string[], floorAnchor?: string|number, floorAnchorFloor?: number, refs?: Array<{generatorName:string, mesId:number, outerSwipeId?:number, versionId:number|string, versionIndex?:number}>, externalRefs?: Array}|null} [meta] 版本元信息
 * @returns {number} 新版本 innerSwipeId；失败返回 -1
 */
export function appendGeneratorContent(mesId, genName, outerSwipeId, text, meta = null) {
    if (mesId === undefined || mesId === null) return -1;
    const gen = genBagOf(mesId, genName, { create: true });
    if (!gen) {
        errorLog(`[floorModuleStore] 追加失败：楼层 ${mesId} 无效`);
        return -1;
    }
    const node = ensureNodeInGen(gen, outerSwipeId);
    const nextId = appendVersionOnNode(node, text, meta);
    if (nextId < 0) return -1;
    persistGen(mesId, genName, gen);
    notifyFloorModulesUpdated(mesId, kindOfGenerator(genName));
    return nextId;
}

/**
 * 覆盖当前激活版本（若无激活版本则覆盖 0），保留同级 images / meta / createdAt。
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
 * 删除某楼层某 generator 指定外层 swipe + 内层 swipe 的版本（连带内联元信息与 images）。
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
    if (!deleteVersionOnNode(node, innerSwipeId)) return false;
    persistGen(mesId, genName, gen);
    notifyFloorModulesUpdated(mesId, kindOfGenerator(genName));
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
    const node = ensureNodeInGen(gen, outerSwipeId);
    const n = Number(innerSwipeId);
    node[ACTIVE_KEY] = Number.isFinite(n) ? n : innerSwipeId;
    persistGen(mesId, genName, gen);
    if (notify) notifyFloorModulesUpdated(mesId, kindOfGenerator(genName));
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
    const active = getActiveGeneratorSwipe(mesId, MODULE_GEN_NAME, swipeId);
    return readGeneratorContent(mesId, MODULE_GEN_NAME, swipeId, active);
}

/**
 * 写入某楼层指定 swipe 的模块数据（覆盖当前激活版本，等效旧 writeFloorModules）。
 * @param {number} mesId
 * @param {number|string} swipeId
 * @param {string} rawText
 * @returns {boolean}
 */
export function writeFloorModules(mesId, swipeId, rawText) {
    const active = getActiveGeneratorSwipe(mesId, MODULE_GEN_NAME, swipeId);
    return writeGeneratorContent(mesId, MODULE_GEN_NAME, swipeId, active, rawText);
}

/**
 * 读取某楼层全部 swipe 的模块数据（当前激活版本，只含非空项）。
 * @param {number} mesId
 * @returns {Object<number|string, string>}
 */
export function readAllFloorModules(mesId) {
    const bag = floorBridge.get(mesId, GENERATORS_KEY);
    const modules = bag?.[MODULE_GEN_NAME];
    if (!modules || typeof modules !== 'object') return {};
    const out = {};
    for (const [outerSwipeId, node] of Object.entries(modules)) {
        if (!node || typeof node !== 'object' || node[CONTENT_KEY] === undefined) continue;
        const text = readGeneratorContent(mesId, MODULE_GEN_NAME, outerSwipeId, getActiveGeneratorSwipe(mesId, MODULE_GEN_NAME, outerSwipeId));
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
    const active = getActiveGeneratorSwipe(mesId, MODULE_GEN_NAME, swipeId);
    deleteGeneratorContent(mesId, MODULE_GEN_NAME, swipeId, active);
}

// ============================================================
// 外层 swipe 节点同步操作
// ============================================================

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
    const extResult = floorBridge.shiftOuterSwipeOnDelete?.(mesId, targetOuterSwipeId, { save: true });
    if (extResult !== null && extResult !== undefined) {
        if (extResult && notify) notifyFloorModulesUpdated(mesId);
        return Boolean(extResult);
    }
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
    const extResult = floorBridge.shiftOuterSwipeOnInsert?.(mesId, beforeOuterSwipeId, { save: true });
    if (extResult !== null && extResult !== undefined) {
        if (extResult && notify) notifyFloorModulesUpdated(mesId);
        return Boolean(extResult);
    }
    const bag = floorBridge.get(mesId, GENERATORS_KEY);
    if (!bag || typeof bag !== 'object') {
        // 无 generators 袋：创建一个仅含空节点的袋
        const newBag = {};
        const emptyNode = { swipe_id: 0, swipes: {} };
        newBag[MODULE_GEN_NAME] = { [String(beforeOuterSwipeId)]: emptyNode };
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

// ============================================================
// 显式旧格式迁移（swipes + 平行 meta → 统一版本对象）
// ============================================================

/**
 * 检查聊天消息数组中待迁移的旧格式楼层数据统计（只读，不修改数据）。
 * @param {Array} [messages=chat]
 * @returns {{totalFloors: number, legacyFloors: number, legacyNodes: number, legacyVersions: number, legacyMetaNodes: number}}
 */
export function inspectLegacyChatGenerators(messages = chat) {
    return inspectLegacyGeneratorData(messages);
}

/**
 * 显式迁移单个楼层的 generators 为统一版本对象格式并移除顶层 meta（幂等）。
 * @param {number} mesId
 * @param {{save?: boolean, notify?: boolean}} [opts]
 * @returns {{changed: boolean, nodes: number, versions: number, metaNodes: number}}
 */
export function migrateFloorGenerators(mesId, { save = true, notify = true } = {}) {
    const bag = floorBridge.get(mesId, GENERATORS_KEY);
    if (!bag || typeof bag !== 'object') {
        return { changed: false, nodes: 0, versions: 0, metaNodes: 0 };
    }

    let changed = false;
    let nodes = 0;
    let versions = 0;
    let metaNodes = 0;
    const nextBag = { ...bag };

    for (const [genName, gen] of Object.entries(bag)) {
        if (!gen || typeof gen !== 'object') continue;
        let genChanged = false;
        const nextGen = { ...gen };
        for (const [outerKey, node] of Object.entries(gen)) {
            const res = migrateGeneratorNode(node);
            if (!res.changed) continue;
            nextGen[outerKey] = res.node;
            genChanged = true;
            changed = true;
            nodes += 1;
            versions += res.convertedVersions;
            if (res.removedMeta) metaNodes += 1;
        }
        if (genChanged) {
            nextBag[genName] = nextGen;
        }
    }

    if (!changed) {
        return { changed: false, nodes: 0, versions: 0, metaNodes: 0 };
    }

    floorBridge.set(mesId, GENERATORS_KEY, nextBag, { save });
    if (notify) notifyFloorModulesUpdated(mesId, 'generator');
    return { changed: true, nodes, versions, metaNodes };
}

/**
 * 显式迁移当前聊天全部楼层的旧格式 generators 为统一版本对象格式（幂等）。
 * 批量写回后触发一次防抖保存（调用方可再 await floorBridge.saveNow() 立即落盘）。
 * @param {{notify?: boolean}} [opts]
 * @returns {{floors: number, nodes: number, versions: number, metaNodes: number}}
 */
export function migrateAllChatGenerators({ notify = true } = {}) {
    const chatArr = Array.isArray(chat) ? chat : [];
    const summary = { floors: 0, nodes: 0, versions: 0, metaNodes: 0 };

    for (let mesId = 0; mesId < chatArr.length; mesId++) {
        const ccore = chatArr[mesId]?.ccore;
        if (ccore?.sids && !ccore?.generators) continue;
        const res = migrateFloorGenerators(mesId, { save: false, notify: false });
        if (!res.changed) continue;
        summary.floors += 1;
        summary.nodes += res.nodes;
        summary.versions += res.versions;
        summary.metaNodes += res.metaNodes;
    }

    if (summary.floors > 0) {
        floorBridge.save();
        if (notify) notifyFloorModulesUpdated(undefined, 'generator');
    }

    debugLog(`[floorModuleStore] 显式迁移完成：${summary.floors} 个楼层、${summary.nodes} 个节点（${summary.versions} 条旧版本，${summary.metaNodes} 处旧 meta）`);
    return summary;
}

/**
 * 通知缓存层「某楼层模块数据已变更」（机制 A 收口）。
 * 将来若换机制（如直接调 moduleCacheManager），只改此函数。
 * @param {number|undefined} mesId
 * @param {'modules'|'images'|'generator'} [kind='modules']
 */
export function notifyFloorModulesUpdated(mesId, kind = MODULE_GEN_NAME) {
    try {
        window.dispatchEvent(new CustomEvent(FLOOR_MODULES_UPDATED_EVENT, {
            detail: { mesId, kind },
        }));
    } catch (err) {
        console.warn('[floorModuleStore] 通知模块数据变更失败:', err);
    }
}
