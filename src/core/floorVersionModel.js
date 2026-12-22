// floorVersionModel.js
// 楼层生成内容统一版本对象的纯模型与纯函数（零外部依赖，供 floorModuleStore / 配置校验 / 阅读器共用）。
//
// 新格式：
//   generators[genName][outerSwipeId] = {
//       swipe_id: 0,
//       swipes: {
//           '0': {
//               text: '生成文本内容',
//               promptIds?: ['...'],
//               floorAnchor?: '...',
//               floorAnchorFloor?: 12,
//               refs?: [ ... ],
//               externalRefs?: [ ... ],
//               createdAt?: 1734500000000,
//               images?: ImagePlanBucket,
//               // 或在 generators.images 下直接存 ImagePlan 字段（source, slots 等）
//           }
//       }
//   }
//
// 兼容旧格式：
//   swipes[innerId] 为纯 string，且同级可能存在平行 meta[innerId] 对象。

/** floor 数据袋内生成内容存储 key */
export const GENERATORS_KEY = 'generators';

/** 版本集合 key（swipe 节点内，沿用 ST 概念：chat[floor].swipes） */
export const CONTENT_KEY = 'swipes';

/** 激活版本指针 key（swipe 节点内，沿用 ST 概念：chat[floor].swipe_id 即当前激活 swipe 索引） */
export const ACTIVE_KEY = 'swipe_id';

/**
 * 版本元信息 key（swipe 节点内）
 * @deprecated 仅用于兼容读取与迁移旧格式（平行 meta 表）；新写入统一内联到版本对象。
 */
export const META_KEY = 'meta';

/** 特殊 generator：楼层模块数据 */
export const MODULE_GEN_NAME = 'modules';

/** 特殊 generator：正文配图方案 */
export const IMAGE_GEN_NAME = 'images';

/** 特殊 generator：正文配音方案 */
export const VOICE_GEN_NAME = 'voices';

/** 特殊 generator 名称集合（不进普通番外列表、引用候选池、生成内容配置与总览） */
export const SPECIAL_GENERATOR_NAMES = new Set([MODULE_GEN_NAME, IMAGE_GEN_NAME, VOICE_GEN_NAME]);

/** 系统保留/原型污染禁止名称（防止与外置存储 _origin 元数据冲突） */
export const RESERVED_GENERATOR_NAMES = new Set(['_origin', '__proto__', 'constructor', 'prototype']);

/** 判断 generator 名称是否为系统保留/原型污染名称 */
export function isReservedGeneratorName(name) {
    return typeof name !== 'string' || !name || RESERVED_GENERATOR_NAMES.has(name);
}

/** 版本对象上不属于 meta 的保留键 */
export const NON_META_VERSION_KEYS = new Set(['text', 'createdAt', 'images', 'voices', 'source', 'slots']);

function hasOwn(obj, key) {
    return !!obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * 判断 generator 名称是否为系统保留的特殊 generator（如 'modules'、'images'）。
 * @param {string} name
 * @returns {boolean}
 */
export function isSpecialGenerator(name) {
    return typeof name === 'string' && SPECIAL_GENERATOR_NAMES.has(name);
}

/**
 * 根据 generator 名称返回变更事件 kind。
 * @param {string} genName
 * @returns {'modules'|'images'|'voices'|'generator'}
 */
export function kindOfGenerator(genName) {
    if (genName === MODULE_GEN_NAME) return 'modules';
    if (genName === IMAGE_GEN_NAME) return 'images';
    if (genName === VOICE_GEN_NAME) return 'voices';
    return 'generator';
}

/**
 * 判断一个版本条目是否为新格式版本对象。
 * @param {*} entry
 * @returns {boolean}
 */
export function isVersionObject(entry) {
    return !!entry && typeof entry === 'object' && !Array.isArray(entry);
}

/**
 * 从版本条目（新对象或旧字符串）提取文本。
 * @param {*} entry
 * @returns {string}
 */
export function extractVersionText(entry) {
    if (typeof entry === 'string') return entry;
    if (isVersionObject(entry) && typeof entry.text === 'string') return entry.text;
    return '';
}

/**
 * 从节点中提取某版本的 meta 对象（兼容旧平行 node.meta 与新版本对象内联字段）。
 * 新版本对象内联字段优先覆盖同名旧键；无任何 meta 字段时返回 null。
 * @param {object|null|undefined} node
 * @param {number|string} innerSwipeId
 * @returns {object|null}
 */
export function extractVersionMeta(node, innerSwipeId) {
    if (!node || typeof node !== 'object') return null;
    const key = String(innerSwipeId);
    const legacyMeta = isVersionObject(node[META_KEY]?.[key]) ? node[META_KEY][key] : null;
    const entry = node[CONTENT_KEY]?.[key];
    const obj = isVersionObject(entry) ? entry : null;

    if (!legacyMeta && !obj) return null;

    const out = {};
    if (legacyMeta) {
        for (const [k, v] of Object.entries(legacyMeta)) {
            if (!NON_META_VERSION_KEYS.has(k) && v !== undefined) {
                out[k] = v;
            }
        }
    }
    if (obj) {
        for (const [k, v] of Object.entries(obj)) {
            if (!NON_META_VERSION_KEYS.has(k) && v !== undefined) {
                out[k] = v;
            }
        }
    }
    return Object.keys(out).length > 0 ? out : null;
}

/**
 * 将版本条目（旧 string 或新对象）与可选旧 meta 合并归一化为全新的自包含版本对象。
 * 注意：原对象已有 createdAt 时保留，不伪造未知的 createdAt。
 * @param {*} entry
 * @param {object|null} [legacyMeta=null]
 * @returns {object}
 */
export function normalizeVersionEntry(entry, legacyMeta = null) {
    const out = {};
    if (isVersionObject(legacyMeta)) {
        for (const [k, v] of Object.entries(legacyMeta)) {
            if (!NON_META_VERSION_KEYS.has(k) && v !== undefined) {
                out[k] = v;
            }
        }
    }
    if (isVersionObject(entry)) {
        for (const [k, v] of Object.entries(entry)) {
            if (v !== undefined) {
                out[k] = v;
            }
        }
        out.text = typeof entry.text === 'string' ? entry.text : '';
    } else {
        out.text = typeof entry === 'string' ? entry : String(entry ?? '');
    }
    return out;
}

/** 清理节点顶层旧 meta 中的指定 key；若 meta 变空则一并删除 meta 键 */
function cleanupLegacyMetaKey(node, key) {
    if (!node || typeof node !== 'object') return;
    const metas = node[META_KEY];
    if (!metas || typeof metas !== 'object') return;
    if (hasOwn(metas, key)) {
        delete metas[key];
    }
    if (Object.keys(metas).length === 0) {
        delete node[META_KEY];
    }
}

/**
 * 在节点上覆写指定版本文本（带写保护：保留同级 images、createdAt、内联 meta 等字段）。
 * 若版本原本为旧字符串 + 平行 meta，会自动平滑升级为统一版本对象并清理该 id 的旧 meta。
 * @param {object} node
 * @param {number|string} innerSwipeId
 * @param {string} text
 * @returns {boolean}
 */
export function writeVersionTextOnNode(node, innerSwipeId, text) {
    if (!node || typeof node !== 'object') return false;
    if (!node[CONTENT_KEY] || typeof node[CONTENT_KEY] !== 'object') {
        node[CONTENT_KEY] = {};
    }
    const versions = node[CONTENT_KEY];
    const key = String(innerSwipeId);
    const nextText = typeof text === 'string' ? text : String(text ?? '');
    const legacyMeta = isVersionObject(node[META_KEY]?.[key]) ? node[META_KEY][key] : null;

    if (hasOwn(versions, key)) {
        const existing = versions[key];
        const nextObj = normalizeVersionEntry(existing, legacyMeta);
        nextObj.text = nextText;
        if (!isVersionObject(existing) && nextObj.createdAt === undefined) {
            nextObj.createdAt = Date.now();
        }
        versions[key] = nextObj;
    } else {
        versions[key] = {
            text: nextText,
            createdAt: Date.now(),
        };
    }

    cleanupLegacyMetaKey(node, key);
    return true;
}

/**
 * 在节点上替换指定版本的 meta 字段（带写保护：完整保留 text/createdAt/images/source/slots 等保留键）。
 * 语义与旧版 node.meta[key] = meta 一致：未出现在新 meta 中的旧 meta 字段会被移除。
 * 版本不存在或 meta 非对象时返回 false。
 * @param {object} node
 * @param {number|string} innerSwipeId
 * @param {object} meta
 * @returns {boolean}
 */
export function writeVersionMetaOnNode(node, innerSwipeId, meta) {
    if (!node || typeof node !== 'object' || !isVersionObject(meta)) return false;
    const versions = node[CONTENT_KEY];
    if (!versions || typeof versions !== 'object') return false;
    const key = String(innerSwipeId);
    if (!hasOwn(versions, key)) return false;

    const existing = normalizeVersionEntry(versions[key], null);
    const nextObj = {};
    for (const reservedKey of NON_META_VERSION_KEYS) {
        if (existing[reservedKey] !== undefined) {
            nextObj[reservedKey] = existing[reservedKey];
        }
    }
    if (typeof nextObj.text !== 'string') nextObj.text = '';

    for (const [k, v] of Object.entries(meta)) {
        if (!NON_META_VERSION_KEYS.has(k) && v !== undefined) {
            nextObj[k] = v;
        }
    }

    versions[key] = nextObj;
    cleanupLegacyMetaKey(node, key);
    return true;
}

/**
 * 在节点上直接写入完整版本对象（供 ImagePlan / 番外版本对象写入）。
 * @param {object} node
 * @param {number|string} innerSwipeId
 * @param {object} versionObj
 * @returns {boolean}
 */
export function writeVersionObjectOnNode(node, innerSwipeId, versionObj) {
    if (!node || typeof node !== 'object' || !isVersionObject(versionObj)) return false;
    if (!node[CONTENT_KEY] || typeof node[CONTENT_KEY] !== 'object') {
        node[CONTENT_KEY] = {};
    }
    const versions = node[CONTENT_KEY];
    const key = String(innerSwipeId);
    const existed = hasOwn(versions, key);

    const nextObj = {
        ...versionObj,
        text: typeof versionObj.text === 'string' ? versionObj.text : '',
    };
    if (!existed && nextObj.createdAt === undefined) {
        nextObj.createdAt = Date.now();
    }
    versions[key] = nextObj;
    cleanupLegacyMetaKey(node, key);
    return true;
}

/**
 * 在节点上追加一个新版本（nextId = max + 1，或从 0 开始），并设 node.swipe_id = nextId。
 * @param {object} node
 * @param {string|object} textOrObj 文本字符串或完整版本对象
 * @param {object|null} [meta=null] 可选版本元信息
 * @returns {number} 新版本 innerSwipeId；失败返回 -1
 */
export function appendVersionOnNode(node, textOrObj, meta = null) {
    if (!node || typeof node !== 'object') return -1;
    if (!node[CONTENT_KEY] || typeof node[CONTENT_KEY] !== 'object') {
        node[CONTENT_KEY] = {};
    }
    const versions = node[CONTENT_KEY];
    const existingIds = Object.keys(versions)
        .map(Number)
        .filter(n => Number.isFinite(n));
    const nextId = existingIds.length > 0 ? Math.max(...existingIds) + 1 : 0;
    const key = String(nextId);

    let versionObj;
    if (isVersionObject(textOrObj)) {
        versionObj = {
            ...textOrObj,
            text: typeof textOrObj.text === 'string' ? textOrObj.text : '',
        };
        if (versionObj.createdAt === undefined) {
            versionObj.createdAt = Date.now();
        }
    } else {
        versionObj = {
            text: typeof textOrObj === 'string' ? textOrObj : String(textOrObj ?? ''),
            createdAt: Date.now(),
        };
    }

    if (isVersionObject(meta)) {
        for (const [k, v] of Object.entries(meta)) {
            if (!NON_META_VERSION_KEYS.has(k) && v !== undefined) {
                versionObj[k] = v;
            }
        }
    }

    versions[key] = versionObj;
    node[ACTIVE_KEY] = nextId;
    cleanupLegacyMetaKey(node, key);
    return nextId;
}

/**
 * 删除节点上的指定版本（连带内联 meta、images 与旧 meta[key]），若删除激活版本则回退指针。
 * @param {object} node
 * @param {number|string} innerSwipeId
 * @returns {boolean}
 */
export function deleteVersionOnNode(node, innerSwipeId) {
    if (!node || typeof node !== 'object') return false;
    const versions = node[CONTENT_KEY];
    if (!versions || typeof versions !== 'object') return false;
    const key = String(innerSwipeId);
    if (!hasOwn(versions, key)) return false;

    delete versions[key];
    cleanupLegacyMetaKey(node, key);

    if (String(node[ACTIVE_KEY]) === key) {
        const remaining = Object.keys(versions).map(Number).filter(n => Number.isFinite(n));
        node[ACTIVE_KEY] = remaining.length > 0 ? Math.max(...remaining) : 0;
    }
    return true;
}

/**
 * 合并两个 generator 数据袋：外层 swipe 缺则补；同名外层 swipe 下，
 * 将源版本规范化为统一版本对象后接在目标已有最大 id 之后（连带 images 与 meta），
 * 激活指针保留目标原有值，且不留顶层 meta。
 * @param {object} target
 * @param {object} source
 * @returns {object}
 */
export function mergeGeneratorBag(target, source) {
    const out = { ...(target || {}) };
    for (const [outerSwipeId, srcNode] of Object.entries(source || {})) {
        if (!srcNode || typeof srcNode !== 'object') continue;
        const dstNode = out[outerSwipeId];
        if (!dstNode || typeof dstNode !== 'object') {
            out[outerSwipeId] = { ...srcNode };
            continue;
        }

        const dstRawSwipes = dstNode[CONTENT_KEY] && typeof dstNode[CONTENT_KEY] === 'object' ? dstNode[CONTENT_KEY] : {};
        const dstLegacyMeta = isVersionObject(dstNode[META_KEY]) ? dstNode[META_KEY] : {};
        const dstSwipes = {};
        for (const [id, entry] of Object.entries(dstRawSwipes)) {
            dstSwipes[id] = normalizeVersionEntry(entry, dstLegacyMeta[id] || null);
        }

        const srcRawSwipes = srcNode[CONTENT_KEY] && typeof srcNode[CONTENT_KEY] === 'object' ? srcNode[CONTENT_KEY] : {};
        const srcLegacyMeta = isVersionObject(srcNode[META_KEY]) ? srcNode[META_KEY] : {};
        let maxId = Object.keys(dstSwipes)
            .map(Number)
            .filter(Number.isFinite)
            .reduce((max, n) => Math.max(max, n), -1);

        for (const [oldId, entry] of Object.entries(srcRawSwipes)) {
            maxId += 1;
            dstSwipes[String(maxId)] = normalizeVersionEntry(entry, srcLegacyMeta[oldId] || null);
        }

        const mergedNode = { ...dstNode, [CONTENT_KEY]: dstSwipes };
        delete mergedNode[META_KEY];
        out[outerSwipeId] = mergedNode;
    }
    return out;
}

/**
 * 从消息对象读取指定 generator 的当前激活文本（兼容新版本对象与旧字符串，兼容 extra.ccore）。
 * @param {object|null|undefined} message
 * @param {string} [genName=MODULE_GEN_NAME]
 * @param {{outerSwipeId?: number|string, fallbackOuterZero?: boolean}} [opts]
 * @returns {string}
 */
export function readGeneratorTextFromMessage(message, genName = MODULE_GEN_NAME, { outerSwipeId, fallbackOuterZero = false } = {}) {
    if (isReservedGeneratorName(genName)) return '';
    const generators = message?.ccore?.[GENERATORS_KEY] ?? message?.extra?.ccore?.[GENERATORS_KEY];
    if (!generators || typeof generators !== 'object') return '';
    const gen = generators?.[genName];
    if (!gen || typeof gen !== 'object') return '';

    const outerKey = String(outerSwipeId ?? message?.swipe_id ?? 0);
    const node = fallbackOuterZero ? (gen[outerKey] ?? gen[0]) : gen[outerKey];
    if (!node || typeof node !== 'object' || !node[CONTENT_KEY] || typeof node[CONTENT_KEY] !== 'object') {
        return '';
    }

    const versions = node[CONTENT_KEY];
    let inner = node[ACTIVE_KEY];
    if (inner === undefined || inner === null || !hasOwn(versions, String(inner))) {
        const ids = Object.keys(versions).map(Number).filter(Number.isFinite);
        inner = ids.length ? Math.max(...ids) : 0;
    }
    return extractVersionText(versions[String(inner)]);
}

/**
 * 只读检查单个节点是否含旧格式数据（旧字符串版本或顶层平行 meta）。
 * @param {object|null|undefined} node
 * @returns {{isLegacy: boolean, legacyVersions: number, hasMeta: boolean}}
 */
export function inspectLegacyGeneratorNode(node) {
    if (!node || typeof node !== 'object') {
        return { isLegacy: false, legacyVersions: 0, hasMeta: false };
    }
    const hasMeta = hasOwn(node, META_KEY);
    const versions = node[CONTENT_KEY];
    let legacyVersions = 0;
    if (versions && typeof versions === 'object') {
        for (const entry of Object.values(versions)) {
            if (!isVersionObject(entry)) {
                legacyVersions += 1;
            }
        }
    }
    return {
        isLegacy: hasMeta || legacyVersions > 0,
        legacyVersions,
        hasMeta,
    };
}

/**
 * 只读扫描消息数组，统计待迁移的旧格式楼层/节点/版本数量（不修改原对象）。
 * @param {Array} messages
 * @returns {{totalFloors: number, legacyFloors: number, legacyNodes: number, legacyVersions: number, legacyMetaNodes: number}}
 */
export function inspectLegacyGeneratorData(messages) {
    const list = Array.isArray(messages) ? messages : [];
    const stats = {
        totalFloors: list.length,
        legacyFloors: 0,
        legacyNodes: 0,
        legacyVersions: 0,
        legacyMetaNodes: 0,
    };

    for (const msg of list) {
        const bag = msg?.ccore?.[GENERATORS_KEY] ?? msg?.extra?.ccore?.[GENERATORS_KEY];
        if (!bag || typeof bag !== 'object') continue;

        let floorHasLegacy = false;
        for (const [genName, gen] of Object.entries(bag)) {
            if (isReservedGeneratorName(genName) || !gen || typeof gen !== 'object') continue;
            for (const node of Object.values(gen)) {
                const info = inspectLegacyGeneratorNode(node);
                if (!info.isLegacy) continue;
                floorHasLegacy = true;
                stats.legacyNodes += 1;
                stats.legacyVersions += info.legacyVersions;
                if (info.hasMeta) stats.legacyMetaNodes += 1;
            }
        }
        if (floorHasLegacy) stats.legacyFloors += 1;
    }

    return stats;
}

/**
 * 将单个旧格式节点迁移为统一版本对象格式，合并 swipes + meta 并移除顶层 meta（幂等）。
 * @param {object} node
 * @returns {{node: object, changed: boolean, convertedVersions: number, removedMeta: boolean}}
 */
export function migrateGeneratorNode(node) {
    if (!node || typeof node !== 'object' || !node[CONTENT_KEY] || typeof node[CONTENT_KEY] !== 'object') {
        return { node, changed: false, convertedVersions: 0, removedMeta: false };
    }
    const info = inspectLegacyGeneratorNode(node);
    if (!info.isLegacy) {
        return { node, changed: false, convertedVersions: 0, removedMeta: false };
    }

    const legacyMeta = isVersionObject(node[META_KEY]) ? node[META_KEY] : {};
    const nextSwipes = {};
    let convertedVersions = 0;

    for (const [id, entry] of Object.entries(node[CONTENT_KEY])) {
        if (!isVersionObject(entry)) convertedVersions += 1;
        nextSwipes[id] = normalizeVersionEntry(entry, legacyMeta[id] || null);
    }

    const nextNode = { ...node, [CONTENT_KEY]: nextSwipes };
    const removedMeta = hasOwn(nextNode, META_KEY);
    if (removedMeta) {
        delete nextNode[META_KEY];
    }

    return {
        node: nextNode,
        changed: true,
        convertedVersions,
        removedMeta,
    };
}
