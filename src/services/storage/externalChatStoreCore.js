// externalChatStoreCore.js
// 聊天 ccore 数据外置瘦身方案 — 零 ST / DOM 依赖的纯核心算法与数据结构工具。
// 供浏览器端 singleton/externalChatStore.js 与 Node.js 单元测试脚本共用。

export const EXTERNAL_SCHEMA_VERSION = 2;
export const VOLUME_VERSION = 1;
export const STORES_INDEX_VERSION = 1;
export const STORES_INDEX_FILE = 'ccore_chat_stores_index.json';
export const MOD_VOLUME_KIND = 'mod';
export const EXT_VOLUME_KIND = 'ext';
export const HOT_GENERATOR_NAMES = new Set(['modules']);
export const RESERVED_GENERATOR_NAMES = new Set(['_origin', '__proto__', 'constructor', 'prototype']);
export const EXTERNAL_META_POINTER_KEYS = new Set(['schema', 'fid', 'cid']);
export const INTERNAL_CHAT_SLOT_KEYS = new Set(['ownerChatKey', 'floorSids']);
export const DEFAULT_VOLUME_SOFT_LIMIT_BYTES = 7 * 1024 * 1024;

const SHORT_ID_CHARS = '0123456789abcdefghijklmnopqrstuvwxyz';

function hasOwn(obj, key) {
    return !!obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key);
}

function isPlainObject(val) {
    return !!val && typeof val === 'object' && !Array.isArray(val);
}

function toNonNegInt(val) {
    const n = Number(val);
    return Number.isInteger(n) && n >= 0 ? n : null;
}

function sanitizeIdPart(raw) {
    return String(raw || '').toLowerCase().replace(/[^a-z0-9_]/g, '');
}

/** 判断 generator 名称是否为系统保留字段或原型污染键 */
export function isReservedGeneratorName(name) {
    return typeof name !== 'string' || !name || RESERVED_GENERATOR_NAMES.has(name);
}

/** 判断 generator 是否归入热卷（modules） */
export function isHotGenerator(genName) {
    return typeof genName === 'string' && HOT_GENERATOR_NAMES.has(genName);
}

/** 提取 chat_metadata.ccore 的外置指针；非外置返回 null */
export function getExternalChatPointer(chatMetadata) {
    const ccore = chatMetadata?.ccore;
    if (!isPlainObject(ccore)) return null;
    if (Number(ccore.schema) !== EXTERNAL_SCHEMA_VERSION) return null;
    const fid = typeof ccore.fid === 'string' ? ccore.fid.trim() : '';
    if (!fid) return null;
    const cid = typeof ccore.cid === 'string' ? ccore.cid.trim() : '';
    return { schema: EXTERNAL_SCHEMA_VERSION, fid, cid };
}

/** 判断 chat_metadata 是否启用外置存储 */
export function isExternalChatMeta(chatMetadata) {
    return Boolean(getExternalChatPointer(chatMetadata));
}

/** 判断楼层 ccore 对象是否为纯外置指针形态（含 sids 且无内联 generators） */
export function isExternalFloorCcore(ccore) {
    return isPlainObject(ccore) && isPlainObject(ccore.sids) && !hasOwn(ccore, 'generators');
}

/** 生成 ASCII 安全的短 ID */
export function generateShortId(prefix = 's') {
    const p = sanitizeIdPart(prefix) || 's';
    const timePart = Date.now().toString(36);
    let randPart = '';
    for (let i = 0; i < 6; i++) {
        randPart += SHORT_ID_CHARS[Math.floor(Math.random() * SHORT_ID_CHARS.length)];
    }
    return `${p}_${timePart}${randPart}`;
}

/** 构造热卷文件名 */
export function buildModFileName(fid, part = 0) {
    const cleanFid = String(fid || '').trim();
    const p = toNonNegInt(part) ?? 0;
    return p === 0 ? `ccore_chat_${cleanFid}_mod.json` : `ccore_chat_${cleanFid}_mod_p${p}.json`;
}

/** 构造重卷文件名 */
export function buildExtFileName(fid, part = 0) {
    const cleanFid = String(fid || '').trim();
    const p = toNonNegInt(part) ?? 0;
    return `ccore_chat_${cleanFid}_p${p}.json`;
}

/** 提取某楼层指定外层 swipe 的正文文本 */
export function extractOuterSwipeText(msg, outerSwipe) {
    if (!msg || typeof msg !== 'object') return '';
    const outerIdx = toNonNegInt(outerSwipe);
    if (outerIdx === null) return '';
    if (Array.isArray(msg.swipes) && typeof msg.swipes[outerIdx] === 'string') {
        return msg.swipes[outerIdx];
    }
    const activeIdx = toNonNegInt(msg.swipe_id) ?? 0;
    if (outerIdx === activeIdx) {
        return String(msg.mes ?? msg.content ?? '');
    }
    return '';
}

/** 编码外层 swipe 指针：sid[:fp4]（不再强绑 part@） */
export function encodeSwipePointer(sid, fp4 = '') {
    const cleanSid = String(sid || '').trim();
    if (!cleanSid) return '';
    const cleanFp4 = String(fp4 || '').trim().toLowerCase().slice(0, 4);
    return cleanFp4 ? `${cleanSid}:${cleanFp4}` : cleanSid;
}

/** 解析外层 swipe 指针（兼容 sid[:fp4] 与旧式 [part@]sid[:fp4]） */
export function parseSwipePointer(raw) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;

    let partHint = null;
    let body = trimmed;
    const atIdx = trimmed.indexOf('@');
    if (atIdx >= 0) {
        const partStr = trimmed.slice(0, atIdx);
        body = trimmed.slice(atIdx + 1);
        if (!/^\d+$/.test(partStr)) return null;
        partHint = Number(partStr);
    }

    const colonIdx = body.indexOf(':');
    let sid = body;
    let fp4 = '';
    if (colonIdx >= 0) {
        sid = body.slice(0, colonIdx).trim();
        fp4 = body.slice(colonIdx + 1).trim().toLowerCase();
        if (body.indexOf(':', colonIdx + 1) >= 0) return null;
    } else {
        sid = body.trim();
    }

    if (!sid || !/^[A-Za-z0-9_-]+$/.test(sid)) return null;
    if (fp4 && !/^[0-9a-f]{1,4}$/.test(fp4)) return null;

    return { sid, fp4, partHint };
}

/** 计算确定性 8 位小写十六进制 hash（FNV-1a 32-bit） */
export function computeTextHash(text) {
    const str = String(text ?? '');
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
}

/** 计算快速 4 位小写十六进制正文短指纹（长度 + 头/中/尾采样 hash） */
export function computeTextFp4(text) {
    const str = String(text ?? '');
    const len = str.length;
    let h = (0x811c9dc5 ^ len) >>> 0;
    const mix = (code) => {
        h ^= code;
        h = Math.imul(h, 0x01000193) >>> 0;
    };

    const sampleLen = 64;
    if (len <= sampleLen * 3) {
        for (let i = 0; i < len; i++) mix(str.charCodeAt(i));
    } else {
        for (let i = 0; i < sampleLen; i++) mix(str.charCodeAt(i));
        const midStart = Math.floor((len - sampleLen) / 2);
        for (let i = 0; i < sampleLen; i++) mix(str.charCodeAt(midStart + i));
        const tailStart = len - sampleLen;
        for (let i = 0; i < sampleLen; i++) mix(str.charCodeAt(tailStart + i));
    }

    mix(len & 0xffff);
    mix((len >>> 16) & 0xffff);
    const folded = ((h >>> 16) ^ (h & 0xffff)) & 0xffff;
    return folded.toString(16).padStart(4, '0');
}

function collapseSnippet(text, maxLen = 80) {
    const collapsed = String(text ?? '').replace(/\s+/g, ' ').trim();
    return collapsed.length > maxLen ? collapsed.slice(0, maxLen) : collapsed;
}

/** 构造外置 swipe 的 _origin 自描述线索 */
export function buildSwipeOrigin({
    chatName,
    floor,
    outerSwipe,
    sendDate,
    text = '',
    now = Date.now(),
    prevOrigin = null,
} = {}) {
    const str = String(text ?? '');
    const prevCreated = Number.isFinite(prevOrigin?.createdAt) ? prevOrigin.createdAt : now;
    const resolvedFloor = floor !== undefined && floor !== null && Number.isFinite(Number(floor))
        ? Number(floor)
        : (Number.isFinite(Number(prevOrigin?.floor)) ? Number(prevOrigin.floor) : 0);
    const resolvedOuter = outerSwipe !== undefined && outerSwipe !== null && Number.isFinite(Number(outerSwipe))
        ? Number(outerSwipe)
        : (Number.isFinite(Number(prevOrigin?.outerSwipe)) ? Number(prevOrigin.outerSwipe) : 0);
    return {
        chatName: String(chatName !== undefined && chatName !== '' ? chatName : (prevOrigin?.chatName || '')),
        floor: resolvedFloor,
        outerSwipe: resolvedOuter,
        sendDate: String(sendDate !== undefined && sendDate !== '' ? sendDate : (prevOrigin?.sendDate || '')),
        snippet: collapseSnippet(str, 80),
        textLen: str.length,
        textHash: computeTextHash(str),
        createdAt: prevCreated,
        updatedAt: now,
    };
}

/** 评估 _origin 与某候选楼层 swipe 的匹配度（供 S3 灾难反向重绑使用） */
export function scoreOriginMatch(origin, msg, floor, outerSwipe) {
    if (!isPlainObject(origin) || !isPlainObject(msg)) {
        return { score: 0, matchedHash: false, matchedDate: false, matchedFloor: false, matchedSnippet: false };
    }
    const text = extractOuterSwipeText(msg, outerSwipe);
    const hash = computeTextHash(text);
    const snippet = collapseSnippet(text, 80);

    const matchedHash = Boolean(origin.textHash && hash === origin.textHash);
    const matchedDate = Boolean(origin.sendDate && msg.send_date && String(origin.sendDate) === String(msg.send_date));
    const matchedFloor = Number.isFinite(Number(origin.floor)) && Number(origin.floor) === Number(floor);
    const matchedSnippet = Boolean(
        origin.snippet && snippet && (origin.snippet === snippet || text.includes(origin.snippet.slice(0, Math.min(24, origin.snippet.length))))
    );

    let score = 0;
    if (matchedHash) score += 100;
    if (matchedDate) score += 30;
    if (matchedFloor) score += 15;
    if (matchedSnippet && !matchedHash) score += 20;
    if (Number.isFinite(origin.textLen) && origin.textLen === text.length) score += 5;

    return { score, matchedHash, matchedDate, matchedFloor, matchedSnippet };
}

/**
 * ST 原生删 swipe 时基于 fp4 保序对齐 sids 映射（DP LCS）。
 * 绝不删除外置记录，仅将未匹配上的旧 sid 放入 orphanedSids 返回。
 */
export function alignSidsOnSwipeDeleted(sidsMap, currentSwipesArray) {
    if (!isPlainObject(sidsMap)) {
        return { changed: false, nextSids: {}, orphanedSids: [], matchedCount: 0 };
    }
    const keys = Object.keys(sidsMap)
        .filter(k => /^\d+$/.test(k))
        .map(Number)
        .sort((a, b) => a - b);

    if (!Array.isArray(currentSwipesArray) || keys.length === 0) {
        return { changed: false, nextSids: { ...sidsMap }, orphanedSids: [], matchedCount: 0 };
    }

    const oldItems = [];
    for (const k of keys) {
        const raw = sidsMap[String(k)];
        const parsed = parseSwipePointer(raw);
        if (!parsed) continue;
        oldItems.push({ oldIdx: k, raw, sid: parsed.sid, fp4: parsed.fp4 });
    }
    if (oldItems.length === 0) {
        return { changed: false, nextSids: { ...sidsMap }, orphanedSids: [], matchedCount: 0 };
    }

    const newFp4s = currentSwipesArray.map(s => computeTextFp4(typeof s === 'string' ? s : ''));
    const n = oldItems.length;
    const m = newFp4s.length;

    // 快速判断：长度未缩短且现存下标全部命中或未越界时，不随意重排（普通编辑不改 swipes.length）
    const maxOldIdx = oldItems[n - 1].oldIdx;
    const allInBounds = maxOldIdx < m;
    if (allInBounds && oldItems.every(it => !it.fp4 || newFp4s[it.oldIdx] === it.fp4)) {
        return { changed: false, nextSids: { ...sidsMap }, orphanedSids: [], matchedCount: n };
    }

    // 最大权重保序匹配：优先匹配数最大，其次总位移惩罚最小
    const dpCount = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    const dpDisp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
    const choice = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1)); // 1=match, 2=skipOld, 3=skipNew

    const isBetter = (c1, d1, c2, d2) => (c1 > c2) || (c1 === c2 && d1 < d2);

    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            // option 2: skip old[i]
            let bestC = dpCount[i + 1][j];
            let bestD = dpDisp[i + 1][j];
            let bestCh = 2;

            // option 3: skip new[j]
            if (isBetter(dpCount[i][j + 1], dpDisp[i][j + 1], bestC, bestD)) {
                bestC = dpCount[i][j + 1];
                bestD = dpDisp[i][j + 1];
                bestCh = 3;
            }

            // option 1: match old[i] with new[j]
            if (oldItems[i].fp4 && oldItems[i].fp4 === newFp4s[j]) {
                const mc = 1 + dpCount[i + 1][j + 1];
                const md = dpDisp[i + 1][j + 1] + Math.abs(oldItems[i].oldIdx - j);
                if (isBetter(mc, md, bestC, bestD)) {
                    bestC = mc;
                    bestD = md;
                    bestCh = 1;
                }
            }

            dpCount[i][j] = bestC;
            dpDisp[i][j] = bestD;
            choice[i][j] = bestCh;
        }
    }

    const nextSids = {};
    const matchedOld = new Set();
    let i = 0;
    let j = 0;
    let matchedCount = 0;
    while (i < n && j < m) {
        const ch = choice[i][j];
        if (ch === 1) {
            nextSids[String(j)] = encodeSwipePointer(oldItems[i].sid, newFp4s[j]);
            matchedOld.add(i);
            matchedCount += 1;
            i += 1;
            j += 1;
        } else if (ch === 2) {
            i += 1;
        } else {
            j += 1;
        }
    }

    const orphanedSids = [];
    for (let k = 0; k < n; k++) {
        if (!matchedOld.has(k)) orphanedSids.push(oldItems[k].sid);
    }

    // 检查是否有实质变化
    const prevKeys = Object.keys(sidsMap);
    const nextKeys = Object.keys(nextSids);
    let changed = prevKeys.length !== nextKeys.length;
    if (!changed) {
        for (const k of nextKeys) {
            if (sidsMap[k] !== nextSids[k]) {
                changed = true;
                break;
            }
        }
    }

    return { changed, nextSids, orphanedSids, matchedCount };
}

/** 手动删除外层 swipe 节点时的 sids 指针平移（不删除外置数据，返回 orphanedSid） */
export function shiftSidsOnDeleteOuter(sidsMap, targetOuter) {
    if (!isPlainObject(sidsMap)) {
        return { changed: false, nextSids: {}, orphanedSid: null };
    }
    const tIdx = toNonNegInt(targetOuter);
    if (tIdx === null) {
        return { changed: false, nextSids: { ...sidsMap }, orphanedSid: null };
    }
    const keys = Object.keys(sidsMap).filter(k => /^\d+$/.test(k)).map(Number).sort((a, b) => a - b);
    if (!keys.includes(tIdx)) {
        return { changed: false, nextSids: { ...sidsMap }, orphanedSid: null };
    }
    const parsedTarget = parseSwipePointer(sidsMap[String(tIdx)]);
    const nextSids = {};
    for (const k of keys) {
        if (k === tIdx) continue;
        const newKey = k > tIdx ? k - 1 : k;
        nextSids[String(newKey)] = sidsMap[String(k)];
    }
    return { changed: true, nextSids, orphanedSid: parsedTarget?.sid || null };
}

/** 手动在 beforeOuter 前插入空外层 swipe 节点时的 sids 指针后移 */
export function shiftSidsOnInsertOuter(sidsMap, beforeOuter) {
    if (!isPlainObject(sidsMap)) {
        return { changed: false, nextSids: {} };
    }
    const bIdx = toNonNegInt(beforeOuter);
    if (bIdx === null) {
        return { changed: false, nextSids: { ...sidsMap } };
    }
    const keys = Object.keys(sidsMap).filter(k => /^\d+$/.test(k)).map(Number).sort((a, b) => a - b);
    const nextSids = {};
    let changed = false;
    for (const k of keys) {
        const newKey = k >= bIdx ? k + 1 : k;
        if (newKey !== k) changed = true;
        nextSids[String(newKey)] = sidsMap[String(k)];
    }
    return { changed, nextSids };
}

function normalizePartList(arr, ensureZero = false) {
    const set = new Set();
    if (ensureZero) set.add(0);
    if (Array.isArray(arr)) {
        for (const item of arr) {
            const p = toNonNegInt(item);
            if (p !== null) set.add(p);
        }
    }
    return [...set].sort((a, b) => a - b);
}

function normalizePartMap(obj, omitZero = false) {
    const out = {};
    if (!isPlainObject(obj)) return out;
    for (const [k, v] of Object.entries(obj)) {
        const p = toNonNegInt(v);
        if (!k || p === null) continue;
        if (omitZero && p === 0) continue;
        out[k] = p;
    }
    return out;
}

/** 创建空 manifest */
export function createEmptyManifest() {
    return {
        modParts: [0],
        extParts: [],
        sidExtPart: {},
        sidModPart: {},
    };
}

/** 归一化 manifest（确保 modParts 含 0，排序去重） */
export function normalizeManifest(raw) {
    if (!isPlainObject(raw)) return createEmptyManifest();
    return {
        modParts: normalizePartList(raw.modParts, true),
        extParts: normalizePartList(raw.extParts, false),
        sidExtPart: normalizePartMap(raw.sidExtPart, false),
        sidModPart: normalizePartMap(raw.sidModPart, true),
    };
}

/** 创建空热卷 */
export function createEmptyModVolume(fid, part = 0, now = Date.now()) {
    const p = toNonNegInt(part) ?? 0;
    const base = {
        version: VOLUME_VERSION,
        fid: String(fid || ''),
        kind: MOD_VOLUME_KIND,
        part: p,
        updatedAt: now,
    };
    if (p === 0) {
        base.manifest = createEmptyManifest();
        base.chats = {};
    }
    base.swipes = {};
    return base;
}

/** 创建空重卷 */
export function createEmptyExtVolume(fid, part = 0, now = Date.now()) {
    const p = toNonNegInt(part) ?? 0;
    return {
        version: VOLUME_VERSION,
        fid: String(fid || ''),
        kind: EXT_VOLUME_KIND,
        part: p,
        updatedAt: now,
        swipes: {},
    };
}

/** 创建空全局索引 */
export function createEmptyStoresIndex() {
    return {
        version: STORES_INDEX_VERSION,
        updatedAt: 0,
        families: {},
        byChatHash: {},
        byChatKey: {},
    };
}

/** 归一化全局索引 */
export function normalizeStoresIndex(raw) {
    if (!isPlainObject(raw)) return createEmptyStoresIndex();
    return {
        version: Number.isFinite(raw.version) ? raw.version : STORES_INDEX_VERSION,
        updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
        families: isPlainObject(raw.families) ? { ...raw.families } : {},
        byChatHash: isPlainObject(raw.byChatHash) ? { ...raw.byChatHash } : {},
        byChatKey: isPlainObject(raw.byChatKey) ? { ...raw.byChatKey } : {},
    };
}

/** 更新全局索引中的聊天族信息与反向索引 */
export function upsertStoresIndexFamily(indexDoc, {
    fid,
    charName = '',
    chatName = '',
    chatHash = '',
    modParts = [0],
    extParts = [],
    updatedAt = Date.now(),
} = {}) {
    const next = normalizeStoresIndex(indexDoc);
    const cleanFid = String(fid || '').trim();
    if (!cleanFid) return next;

    const prev = isPlainObject(next.families[cleanFid]) ? next.families[cleanFid] : {};
    const chatSet = new Set(Array.isArray(prev.chats) ? prev.chats.filter(Boolean) : []);
    const cleanChat = String(chatName || '').trim();
    const cleanChar = String(charName || prev.charName || '').trim();
    if (cleanChat) chatSet.add(cleanChat);

    const mergedModParts = normalizePartList([...(prev.modParts || []), ...(modParts || [])], true);
    const mergedExtParts = normalizePartList([...(prev.extParts || []), ...(extParts || [])], false);

    next.families[cleanFid] = {
        charName: cleanChar,
        chats: [...chatSet],
        modParts: mergedModParts,
        extParts: mergedExtParts,
        updatedAt,
    };

    if (cleanChar && cleanChat) {
        next.byChatKey[`${cleanChar}::${cleanChat}`] = cleanFid;
    }
    const cleanHash = String(chatHash || '').trim();
    if (cleanHash) {
        next.byChatHash[cleanHash] = cleanFid;
    }
    next.updatedAt = Math.max(next.updatedAt || 0, updatedAt);
    return next;
}

/** 零分配估算字符串的 UTF-8 字节长度（大聊天体检/分卷避免反复分配 Uint8Array） */
function utf8ByteLength(str) {
    let bytes = 0;
    for (let i = 0; i < str.length; i++) {
        const code = str.charCodeAt(i);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
            const next = str.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                bytes += 4;
                i += 1;
            } else {
                bytes += 3;
            }
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

/** 估算 JSON 对象的 UTF-8 序列化字节长度 */
export function estimateJsonBytes(obj) {
    const str = typeof obj === 'string' ? obj : JSON.stringify(obj ?? {});
    return utf8ByteLength(str);
}

/** 判断分卷是否达到滚动切分软上限 */
export function shouldRolloverVolume(vol, softLimitBytes = DEFAULT_VOLUME_SOFT_LIMIT_BYTES) {
    return estimateJsonBytes(vol) >= softLimitBytes;
}

function getPartBytes(partBytesMap, part) {
    if (!partBytesMap) return 0;
    if (typeof partBytesMap.get === 'function') return Number(partBytesMap.get(part) || 0);
    return Number(partBytesMap[part] || 0);
}

/**
 * 为指定 sid 选择可写分卷号。
 * 已有归属的 sid 始终留在原分卷；新 sid 在当前最大卷达到软上限时自动滚动到下一卷。
 */
export function pickWritablePartForSid(
    manifest,
    kind,
    sid,
    partBytesMap,
    softLimitBytes = DEFAULT_VOLUME_SOFT_LIMIT_BYTES,
) {
    const m = normalizeManifest(manifest);
    const isMod = kind === MOD_VOLUME_KIND;
    if (isMod) {
        if (hasOwn(m.sidModPart, sid)) return m.sidModPart[sid];
        const parts = m.modParts.length ? m.modParts : [0];
        const lastPart = parts[parts.length - 1];
        if (lastPart === 0 && getPartBytes(partBytesMap, 0) >= softLimitBytes) {
            return 1;
        }
        if (lastPart > 0 && getPartBytes(partBytesMap, lastPart) >= softLimitBytes) {
            return lastPart + 1;
        }
        return lastPart;
    }
    if (hasOwn(m.sidExtPart, sid)) return m.sidExtPart[sid];
    if (m.extParts.length === 0) return 0;
    const lastPart = m.extParts[m.extParts.length - 1];
    if (getPartBytes(partBytesMap, lastPart) >= softLimitBytes) {
        return lastPart + 1;
    }
    return lastPart;
}

function unionManifest(baseManifest, patchManifest) {
    const base = normalizeManifest(baseManifest);
    if (!isPlainObject(patchManifest)) return base;
    return {
        modParts: normalizePartList([...base.modParts, ...(patchManifest.modParts || [])], true),
        extParts: normalizePartList([...base.extParts, ...(patchManifest.extParts || [])], false),
        sidExtPart: {
            ...base.sidExtPart,
            ...normalizePartMap(patchManifest.sidExtPart, false),
        },
        sidModPart: {
            ...base.sidModPart,
            ...normalizePartMap(patchManifest.sidModPart, true),
        },
    };
}

/** 合并热卷 dirty 补丁（保留远端未触碰的 sid 与 chats） */
export function mergeModVolumeWithPatch(remoteVol, {
    fid,
    part = 0,
    dirtySwipes = {},
    dirtyChats = {},
    manifestPatch = null,
    now = Date.now(),
} = {}) {
    const p = toNonNegInt(part) ?? 0;
    const base = isPlainObject(remoteVol) ? remoteVol : createEmptyModVolume(fid, p, now);
    const swipes = isPlainObject(base.swipes) ? { ...base.swipes } : {};

    for (const [sid, patch] of Object.entries(dirtySwipes || {})) {
        if (!sid || !isPlainObject(patch)) continue;
        const prevRec = isPlainObject(swipes[sid]) ? swipes[sid] : {};
        const nextRec = { ...prevRec };
        if (hasOwn(patch, '_origin') && isPlainObject(patch._origin)) {
            nextRec._origin = { ...patch._origin };
        }
        if (hasOwn(patch, 'modules')) {
            if (patch.modules === undefined) {
                delete nextRec.modules;
            } else {
                nextRec.modules = patch.modules;
            }
        }
        swipes[sid] = nextRec;
    }

    const out = {
        version: Number.isFinite(base.version) ? base.version : VOLUME_VERSION,
        fid: String(fid || base.fid || ''),
        kind: MOD_VOLUME_KIND,
        part: p,
        updatedAt: Math.max(Number(base.updatedAt || 0), now),
    };

    if (p === 0) {
        out.manifest = unionManifest(base.manifest, manifestPatch);
        const chats = isPlainObject(base.chats) ? { ...base.chats } : {};
        for (const [cid, slotObj] of Object.entries(dirtyChats || {})) {
            if (!cid || !isPlainObject(slotObj)) continue;
            chats[cid] = slotObj;
        }
        out.chats = chats;
    }

    out.swipes = swipes;
    return out;
}

/** 合并重卷 dirty 补丁（保留远端未触碰的 sid 与 generator 键） */
export function mergeExtVolumeWithPatch(remoteVol, {
    fid,
    part = 0,
    dirtySwipes = {},
    now = Date.now(),
} = {}) {
    const p = toNonNegInt(part) ?? 0;
    const base = isPlainObject(remoteVol) ? remoteVol : createEmptyExtVolume(fid, p, now);
    const swipes = isPlainObject(base.swipes) ? { ...base.swipes } : {};

    for (const [sid, patch] of Object.entries(dirtySwipes || {})) {
        if (!sid || !isPlainObject(patch)) continue;
        const prevRec = isPlainObject(swipes[sid]) ? swipes[sid] : {};
        const nextRec = { ...prevRec };
        if (hasOwn(patch, '_origin') && isPlainObject(patch._origin)) {
            nextRec._origin = { ...patch._origin };
        }
        for (const [genName, val] of Object.entries(patch)) {
            if (isReservedGeneratorName(genName) || isHotGenerator(genName)) continue;
            if (val === undefined) {
                delete nextRec[genName];
            } else {
                nextRec[genName] = val;
            }
        }
        swipes[sid] = nextRec;
    }

    return {
        version: Number.isFinite(base.version) ? base.version : VOLUME_VERSION,
        fid: String(fid || base.fid || ''),
        kind: EXT_VOLUME_KIND,
        part: p,
        updatedAt: Math.max(Number(base.updatedAt || 0), now),
        swipes,
    };
}

/** 计算单个 generator 节点哈希（对原地变更敏感） */
export function hashNodeValue(val) {
    if (val === undefined) return '';
    return computeTextHash(JSON.stringify(val));
}

/**
 * 将外置 swipe-first 结构转置为上层需要的 generator-first 视图。
 * 忽略 _origin 及原型污染键。
 */
export function composeFloorGeneratorsFromSids(sidsMap, getModSwipeFn, getExtSwipeFn) {
    if (!isPlainObject(sidsMap)) return undefined;
    const bag = {};
    let hasAny = false;

    for (const [outerKey, rawPtr] of Object.entries(sidsMap)) {
        const parsed = parseSwipePointer(rawPtr);
        if (!parsed) continue;
        const { sid } = parsed;

        const modRec = typeof getModSwipeFn === 'function' ? getModSwipeFn(sid) : null;
        if (isPlainObject(modRec) && hasOwn(modRec, 'modules') && modRec.modules !== undefined) {
            if (!bag.modules) bag.modules = {};
            bag.modules[outerKey] = modRec.modules;
            hasAny = true;
        }

        const extRec = typeof getExtSwipeFn === 'function' ? getExtSwipeFn(sid) : null;
        if (isPlainObject(extRec)) {
            for (const [genName, node] of Object.entries(extRec)) {
                if (isReservedGeneratorName(genName) || isHotGenerator(genName)) continue;
                if (node === undefined) continue;
                if (!bag[genName]) bag[genName] = {};
                bag[genName][outerKey] = node;
                hasAny = true;
            }
        }
    }

    return hasAny ? bag : undefined;
}

/**
 * 基于已提交哈希对比 nextBag 与当前楼层 sids，产出精准的 mod/ext 脏补丁。
 * 即使调用方原地修改了 composeFloorGeneratorsFromSids 返回的节点对象，哈希对比仍可准确感知。
 *
 * @param {object|null|undefined} nextBag generator-first 新袋
 * @param {object|null|undefined} sidsMap 当前楼层 sids 指针表
 * @param {(outerKey:string, sid:string|null, genName:string)=>string} committedHashLookupFn
 * @param {(outerKey:string, sid:string)=>string[]} [existingKeysLookupFn] 返回该 sid 已存在的 generator 名列表（用于检测被删键）
 */
export function diffFloorGeneratorsAgainstCommitted(
    nextBag,
    sidsMap,
    committedHashLookupFn,
    existingKeysLookupFn = null,
) {
    const modPatches = new Map(); // outerKey -> { modules: node|undefined }
    const extPatches = new Map(); // outerKey -> Map<genName, node|undefined>
    const neededOuters = new Set();

    const safeNext = isPlainObject(nextBag) ? nextBag : {};
    const safeSids = isPlainObject(sidsMap) ? sidsMap : {};

    const outerToSid = new Map();
    for (const [outerKey, rawPtr] of Object.entries(safeSids)) {
        const parsed = parseSwipePointer(rawPtr);
        if (parsed) outerToSid.set(outerKey, parsed.sid);
    }

    const touchedPairs = new Map(); // outerKey -> Set<genName>
    const track = (outerKey, genName) => {
        if (isReservedGeneratorName(genName)) return;
        let set = touchedPairs.get(outerKey);
        if (!set) {
            set = new Set();
            touchedPairs.set(outerKey, set);
        }
        set.add(genName);
    };

    // 1. nextBag 中出现的所有 (outerKey, genName)
    for (const [genName, genMap] of Object.entries(safeNext)) {
        if (isReservedGeneratorName(genName) || !isPlainObject(genMap)) continue;
        for (const outerKey of Object.keys(genMap)) {
            track(outerKey, genName);
        }
    }

    // 2. 现有 sid 已记录但可能从 nextBag 中被移除的 (outerKey, genName)
    if (typeof existingKeysLookupFn === 'function') {
        for (const [outerKey, sid] of outerToSid.entries()) {
            const keys = existingKeysLookupFn(outerKey, sid) || [];
            for (const genName of keys) track(outerKey, genName);
        }
    }

    for (const [outerKey, genSet] of touchedPairs.entries()) {
        const sid = outerToSid.get(outerKey) || null;
        for (const genName of genSet) {
            const genMap = safeNext[genName];
            const nextVal = (isPlainObject(genMap) && hasOwn(genMap, outerKey)) ? genMap[outerKey] : undefined;
            const prevHash = typeof committedHashLookupFn === 'function'
                ? String(committedHashLookupFn(outerKey, sid, genName) || '')
                : '';
            const nextHash = hashNodeValue(nextVal);
            if (prevHash === nextHash) continue;

            if (!sid && nextVal === undefined) continue;
            if (!sid) neededOuters.add(outerKey);

            if (isHotGenerator(genName)) {
                modPatches.set(outerKey, { modules: nextVal });
            } else {
                let extMap = extPatches.get(outerKey);
                if (!extMap) {
                    extMap = new Map();
                    extPatches.set(outerKey, extMap);
                }
                extMap.set(genName, nextVal);
            }
        }
    }

    return { modPatches, extPatches, neededOuters };
}

/** 计算聊天各楼层的链式指纹（Git 式 chainHash） */
export function computeChatChainHashes(messages) {
    const list = Array.isArray(messages) ? messages : [];
    const results = [];
    let prevChain = '00000000';

    for (let floor = 0; floor < list.length; floor++) {
        const msg = list[floor];
        const roleTag = msg?.is_user ? 'U' : 'A';
        const activeOuter = toNonNegInt(msg?.swipe_id) ?? 0;
        const swipes = Array.isArray(msg?.swipes) && msg.swipes.length > 0
            ? msg.swipes
            : [String(msg?.mes ?? msg?.content ?? '')];

        const swipeHashes = {};
        let activeChainHash = '';
        for (let outer = 0; outer < swipes.length; outer++) {
            const text = typeof swipes[outer] === 'string'
                ? swipes[outer]
                : (outer === activeOuter ? String(msg?.mes ?? msg?.content ?? '') : '');
            const chainHash = computeTextHash(`${prevChain}|${roleTag}|${text}`);
            swipeHashes[String(outer)] = { chainHash, text };
            if (outer === activeOuter) activeChainHash = chainHash;
        }
        if (!activeChainHash) {
            const fallbackText = String(msg?.mes ?? msg?.content ?? '');
            activeChainHash = computeTextHash(`${prevChain}|${roleTag}|${fallbackText}`);
            swipeHashes[String(activeOuter)] = { chainHash: activeChainHash, text: fallbackText };
        }
        results.push({ floor, activeOuter, activeChainHash, swipeHashes });
        prevChain = activeChainHash;
    }
    return results;
}

/**
 * 匹配两个旧聊天分支的公共楼层（两层匹配）：
 *   1) exactMatches: 同楼层链式指纹完全一致（免疫短回复跨楼层误合并）
 *   2) editCandidates: 同楼层正文精确匹配且长度 >= minEditTextLen（供人工确认）
 *   3) branchOnly: 仅分支独有
 */
export function matchForkBranchesByChainHash(baseMessages, branchMessages, { minEditTextLen = 20 } = {}) {
    const baseChain = computeChatChainHashes(baseMessages);
    const branchChain = computeChatChainHashes(branchMessages);

    const exactMatches = [];
    const editCandidates = [];
    const branchOnly = [];

    const maxFloor = Math.min(baseChain.length, branchChain.length);
    for (let floor = 0; floor < maxFloor; floor++) {
        const b = baseChain[floor];
        const r = branchChain[floor];

        const baseByChain = new Map();
        const baseByText = new Map();
        for (const [bOuter, info] of Object.entries(b.swipeHashes)) {
            if (!baseByChain.has(info.chainHash)) baseByChain.set(info.chainHash, Number(bOuter));
            if (info.text.length >= minEditTextLen && !baseByText.has(info.text)) {
                baseByText.set(info.text, Number(bOuter));
            }
        }

        for (const [rOuterStr, info] of Object.entries(r.swipeHashes)) {
            const rOuter = Number(rOuterStr);
            if (baseByChain.has(info.chainHash)) {
                exactMatches.push({
                    floor,
                    baseOuter: baseByChain.get(info.chainHash),
                    branchOuter: rOuter,
                    chainHash: info.chainHash,
                });
            } else if (info.text.length >= minEditTextLen && baseByText.has(info.text)) {
                editCandidates.push({
                    floor,
                    baseOuter: baseByText.get(info.text),
                    branchOuter: rOuter,
                    textLen: info.text.length,
                });
            } else {
                branchOnly.push({ floor, branchOuter: rOuter });
            }
        }
    }

    for (let floor = maxFloor; floor < branchChain.length; floor++) {
        for (const rOuterStr of Object.keys(branchChain[floor].swipeHashes)) {
            branchOnly.push({ floor, branchOuter: Number(rOuterStr) });
        }
    }

    return { exactMatches, editCandidates, branchOnly };
}

function versionContentFingerprint(entry) {
    if (entry === null || entry === undefined) return '';
    if (typeof entry === 'string') return computeTextHash(`S:${entry}`);
    if (isPlainObject(entry)) {
        const clone = { ...entry };
        delete clone.createdAt;
        return computeTextHash(`O:${JSON.stringify(clone)}`);
    }
    return computeTextHash(`V:${String(entry)}`);
}

/** 合并两条同 sid 外置记录（各 generator 按版本内容去重合并，保留两边独有版本） */
export function mergeExternalSwipeRecords(targetRec, sourceRec) {
    const t = isPlainObject(targetRec) ? targetRec : {};
    const s = isPlainObject(sourceRec) ? sourceRec : {};
    const out = {};

    if (isPlainObject(t._origin) || isPlainObject(s._origin)) {
        const tTime = Number(t._origin?.updatedAt || 0);
        const sTime = Number(s._origin?.updatedAt || 0);
        out._origin = sTime > tTime ? { ...t._origin, ...s._origin } : { ...s._origin, ...t._origin };
        if (Number.isFinite(t._origin?.createdAt) || Number.isFinite(s._origin?.createdAt)) {
            const c1 = Number.isFinite(t._origin?.createdAt) ? t._origin.createdAt : Infinity;
            const c2 = Number.isFinite(s._origin?.createdAt) ? s._origin.createdAt : Infinity;
            out._origin.createdAt = Math.min(c1, c2);
        }
    }

    const genNames = new Set([...Object.keys(t), ...Object.keys(s)]);
    for (const genName of genNames) {
        if (isReservedGeneratorName(genName)) continue;
        const tNode = t[genName];
        const sNode = s[genName];
        if (!isPlainObject(tNode) && !isPlainObject(sNode)) continue;
        if (!isPlainObject(tNode)) {
            out[genName] = JSON.parse(JSON.stringify(sNode));
            continue;
        }
        if (!isPlainObject(sNode)) {
            out[genName] = JSON.parse(JSON.stringify(tNode));
            continue;
        }

        const tSwipes = isPlainObject(tNode.swipes) ? tNode.swipes : {};
        const sSwipes = isPlainObject(sNode.swipes) ? sNode.swipes : {};
        const mergedSwipes = {};
        const seen = new Set();
        let maxId = -1;

        for (const id of Object.keys(tSwipes).sort((a, b) => Number(a) - Number(b))) {
            const entry = tSwipes[id];
            mergedSwipes[id] = JSON.parse(JSON.stringify(entry));
            seen.add(versionContentFingerprint(entry));
            const num = Number(id);
            if (Number.isFinite(num) && num > maxId) maxId = num;
        }

        for (const id of Object.keys(sSwipes).sort((a, b) => Number(a) - Number(b))) {
            const entry = sSwipes[id];
            const fp = versionContentFingerprint(entry);
            if (seen.has(fp)) continue;
            seen.add(fp);
            maxId += 1;
            mergedSwipes[String(maxId)] = JSON.parse(JSON.stringify(entry));
        }

        out[genName] = {
            ...JSON.parse(JSON.stringify(tNode)),
            swipes: mergedSwipes,
        };
    }

    return out;
}

// ============================================================
// S2：体积成分体检、单/多分支外置迁移规划、一键内联回写规划
// ============================================================

function deepCloneJson(val) {
    if (val === undefined) return undefined;
    try {
        return JSON.parse(JSON.stringify(val));
    } catch {
        return val;
    }
}

function buildChatKeyStr(charName, chatName) {
    const c = String(charName || '').trim();
    const n = String(chatName || '').trim().replace(/\.jsonl$/i, '');
    return (c && n) ? `${c}::${n}` : '';
}

function extractInlineFloorGenerators(msg) {
    const top = isPlainObject(msg?.ccore?.generators) ? msg.ccore.generators : null;
    const legacy = isPlainObject(msg?.extra?.ccore?.generators) ? msg.extra.ccore.generators : null;
    if (top && legacy && top !== legacy) {
        return { ...legacy, ...top };
    }
    return top || legacy || null;
}

function extractChatMetaBusinessKeys(chatMetadata) {
    const out = {};
    const ccore = chatMetadata?.ccore;
    if (!isPlainObject(ccore)) return out;
    for (const [k, v] of Object.entries(ccore)) {
        if (INTERNAL_CHAT_SLOT_KEYS.has(k) || EXTERNAL_META_POINTER_KEYS.has(k)) continue;
        out[k] = deepCloneJson(v);
    }
    return out;
}

/**
 * 分析单个聊天的体积成分（纯函数，不修改原数据）。
 * @param {Array} messages
 * @param {object} [chatMetadata={}]
 */
export function analyzeChatStorageComposition(messages, chatMetadata = {}) {
    const list = Array.isArray(messages) ? messages : [];
    const pointer = getExternalChatPointer(chatMetadata);
    const isExternal = Boolean(pointer);

    let ccoreFloorBytes = 0;
    let swipesBytes = 0;
    let mesBytes = 0;
    let swipeInfoBytes = 0;
    let totalBytes = 0;
    let modulesBytes = 0;
    let imagesBytes = 0;
    let voicesBytes = 0;
    let extrasBytes = 0;
    let inlineCcoreFloors = 0;
    let externalPointerFloors = 0;
    let totalInlineSids = 0;

    const ccoreMetaBytes = chatMetadata?.ccore !== undefined ? estimateJsonBytes(chatMetadata.ccore) : 0;
    totalBytes += estimateJsonBytes(chatMetadata || {});

    for (const msg of list) {
        if (!msg || typeof msg !== 'object') continue;

        const mBytes = msg.mes !== undefined ? estimateJsonBytes(msg.mes) : 0;
        const sBytes = msg.swipes !== undefined ? estimateJsonBytes(msg.swipes) : 0;
        const siBytes = msg.swipe_info !== undefined ? estimateJsonBytes(msg.swipe_info) : 0;
        mesBytes += mBytes;
        swipesBytes += sBytes;
        swipeInfoBytes += siBytes;

        if (isExternalFloorCcore(msg.ccore)) {
            externalPointerFloors += 1;
        }

        const gens = extractInlineFloorGenerators(msg);
        let floorCcoreBytes = 0;
        let knownTopBytes = mBytes + sBytes + siBytes;
        if (gens) {
            inlineCcoreFloors += 1;
            const sidOuters = new Set();
            for (const [genName, genMap] of Object.entries(gens)) {
                if (isReservedGeneratorName(genName) || !isPlainObject(genMap)) continue;
                const gBytes = estimateJsonBytes(genMap) + utf8ByteLength(genName) + 4;
                floorCcoreBytes += gBytes;
                if (genName === 'modules') modulesBytes += gBytes;
                else if (genName === 'images') imagesBytes += gBytes;
                else if (genName === 'voices') voicesBytes += gBytes;
                else extrasBytes += gBytes;
                for (const ok of Object.keys(genMap)) sidOuters.add(ok);
            }
            totalInlineSids += sidOuters.size;
            ccoreFloorBytes += floorCcoreBytes;
            knownTopBytes += floorCcoreBytes;
            // 仅计算轻量其余字段，避免把数十 MB 的 ccore 再序列化第 2/3 遍
            let restBytes = 2;
            for (const [k, v] of Object.entries(msg)) {
                if (k === 'mes' || k === 'swipes' || k === 'swipe_info' || k === 'ccore') continue;
                if (k === 'extra' && isPlainObject(v) && hasOwn(v, 'ccore')) {
                    const extraClone = { ...v };
                    delete extraClone.ccore;
                    restBytes += utf8ByteLength(k) + estimateJsonBytes(extraClone) + 4;
                } else {
                    restBytes += utf8ByteLength(k) + estimateJsonBytes(v) + 4;
                }
            }
            totalBytes += knownTopBytes + restBytes;
        } else {
            if (msg.ccore !== undefined) {
                floorCcoreBytes = estimateJsonBytes(msg.ccore);
            } else if (msg.extra?.ccore !== undefined) {
                floorCcoreBytes = estimateJsonBytes(msg.extra.ccore);
            }
            ccoreFloorBytes += floorCcoreBytes;
            totalBytes += estimateJsonBytes(msg);
        }
    }

    const otherBytes = Math.max(0, totalBytes - ccoreFloorBytes - ccoreMetaBytes - swipesBytes - mesBytes - swipeInfoBytes);
    const estimatedAfterBytes = isExternal
        ? totalBytes
        : Math.max(0, totalBytes - ccoreFloorBytes - ccoreMetaBytes + totalInlineSids * 48 + 70);

    return {
        floorCount: list.length,
        isExternal,
        pointer,
        inlineCcoreFloors,
        externalPointerFloors,
        totalBytes,
        ccoreFloorBytes,
        ccoreMetaBytes,
        swipesBytes,
        mesBytes,
        swipeInfoBytes,
        otherBytes,
        modulesBytes,
        imagesBytes,
        voicesBytes,
        extrasBytes,
        totalInlineSids,
        estimatedAfterBytes,
    };
}

function packSwipesIntoVolumes({
    fid,
    kind,
    swipesMap,
    chatsObj = {},
    existingManifest = null,
    existingPartBytes = null,
    softLimitBytes = DEFAULT_VOLUME_SOFT_LIMIT_BYTES,
    now = Date.now(),
}) {
    const isMod = kind === MOD_VOLUME_KIND;
    const baseManifest = existingManifest ? normalizeManifest(existingManifest) : null;
    const existingSidMap = baseManifest ? (isMod ? baseManifest.sidModPart : baseManifest.sidExtPart) : {};
    const existingParts = baseManifest ? (isMod ? baseManifest.modParts : baseManifest.extParts) : [];

    const volByPart = new Map();
    const bytesByPart = new Map();
    const sidToPart = { ...(isMod ? (baseManifest?.sidModPart || {}) : (baseManifest?.sidExtPart || {})) };

    const getOrCreateVol = (part) => {
        let vol = volByPart.get(part);
        if (!vol) {
            vol = isMod
                ? { ...createEmptyModVolume(fid, part, now), ...(part === 0 ? { chats: chatsObj } : {}) }
                : createEmptyExtVolume(fid, part, now);
            volByPart.set(part, vol);
            const seedBytes = existingPartBytes ? Number(getPartBytes(existingPartBytes, part) || 0) : 0;
            bytesByPart.set(part, Math.max(seedBytes, estimateJsonBytes(vol)));
        }
        return vol;
    };

    // 确保 mod part 0 始终存在（承载 chats 与 manifest）
    if (isMod) {
        getOrCreateVol(0);
    }

    let appendPart = existingParts.length > 0 ? existingParts[existingParts.length - 1] : 0;
    if (swipesMap.size === 0 && isMod && existingParts.length === 0) {
        return {
            volumes: [{ part: 0, fileName: buildModFileName(fid, 0), doc: getOrCreateVol(0) }],
            partNumbers: [0],
            sidToPart,
        };
    }

    for (const [sid, rec] of swipesMap.entries()) {
        const entryBytes = estimateJsonBytes(rec) + sid.length + 12;
        let targetPart = null;

        // 若该 sid 已在既有分卷中存在，固定写回原分卷以就地合并、避免重复跨卷
        if (hasOwn(existingSidMap, sid)) {
            targetPart = existingSidMap[sid];
        } else if (isMod && baseManifest && hasOwn(rec, '__existingModPart0')) {
            targetPart = 0;
        }

        if (targetPart === null) {
            let curVol = getOrCreateVol(appendPart);
            let curBytes = bytesByPart.get(appendPart) || 0;
            if (curBytes > 0 && curBytes + entryBytes > softLimitBytes && (Object.keys(curVol.swipes).length > 0 || (existingPartBytes && getPartBytes(existingPartBytes, appendPart) > 0))) {
                appendPart += 1;
                curVol = getOrCreateVol(appendPart);
                curBytes = bytesByPart.get(appendPart) || 0;
            }
            targetPart = appendPart;
        }

        const vol = getOrCreateVol(targetPart);
        const cleanRec = { ...rec };
        delete cleanRec.__existingModPart0;
        vol.swipes[sid] = cleanRec;
        bytesByPart.set(targetPart, (bytesByPart.get(targetPart) || 0) + entryBytes);
        if (!isMod || targetPart > 0) {
            sidToPart[sid] = targetPart;
        }
    }

    const partSet = new Set(existingParts);
    if (isMod) partSet.add(0);
    for (const p of volByPart.keys()) partSet.add(p);
    const partNumbers = [...partSet].sort((a, b) => a - b);

    const volumes = [...volByPart.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([part, doc]) => ({
            part,
            fileName: isMod ? buildModFileName(fid, part) : buildExtFileName(fid, part),
            doc,
        }));

    return {
        volumes,
        partNumbers,
        sidToPart,
    };
}

/**
 * 构建单聊天或多 fork 旧分支归并的外置迁移方案（纯函数，不执行网络 I/O）。
 *
 * @param {object} opts
 * @param {string} [opts.fid=''] 指定族 ID（留空自动生成或复用 baseChat 现有 fid）
 * @param {{charName:string, chatName:string, chatHash?:string, meta:object|null, messages:Array}} opts.baseChat
 * @param {Array<{charName:string, chatName:string, chatHash?:string, meta:object|null, messages:Array}>} [opts.branchChats=[]]
 * @param {Set<string>} [opts.confirmedEditKeys=new Set()] 已人工确认共享的二层匹配 key（`${branchIdx}:${floor}:${branchOuter}`）
 * @param {number} [opts.softLimitBytes=DEFAULT_VOLUME_SOFT_LIMIT_BYTES]
 * @param {number} [opts.now=Date.now()]
 */
export function buildExternalMigrationPlan({
    fid = '',
    baseChat,
    branchChats = [],
    confirmedEditKeys = new Set(),
    existingFamily = null,
    softLimitBytes = DEFAULT_VOLUME_SOFT_LIMIT_BYTES,
    now = Date.now(),
} = {}) {
    if (!baseChat || !Array.isArray(baseChat.messages)) {
        throw new Error('buildExternalMigrationPlan: 缺少有效的 baseChat');
    }

    const basePtr = getExternalChatPointer(baseChat.meta?.chat_metadata);
    const resolvedFid = String(fid || basePtr?.fid || generateShortId('f')).trim();
    const confirmSet = confirmedEditKeys instanceof Set
        ? confirmedEditKeys
        : new Set(Array.isArray(confirmedEditKeys) ? confirmedEditKeys : []);

    const chatsObj = {};
    const usedCids = new Set();
    if (existingFamily?.chats && typeof existingFamily.chats.entries === 'function') {
        for (const [cid, slot] of existingFamily.chats.entries()) {
            if (!cid || !isPlainObject(slot)) continue;
            chatsObj[cid] = deepCloneJson(slot);
            usedCids.add(cid);
        }
    }
    const existingManifest = existingFamily?.manifest ? normalizeManifest(existingFamily.manifest) : null;
    const modSwipes = new Map();
    const extSwipes = new Map();
    const baseSidByFloorOuter = new Map();

    let sharedSids = 0;
    let uniqueSids = 0;
    let mergedConflicts = 0;

    const allocCid = (preferred = '') => {
        if (preferred) {
            usedCids.add(preferred);
            return preferred;
        }
        let cid = generateShortId('c');
        while (usedCids.has(cid)) cid = generateShortId('c');
        usedCids.add(cid);
        return cid;
    };

    const addSwipeDataToMaps = (sid, genName, node, origin) => {
        if (isReservedGeneratorName(genName) || !isPlainObject(node)) return;
        const isMod = isHotGenerator(genName);
        const targetMap = isMod ? modSwipes : extSwipes;
        let prev = targetMap.get(sid);
        let fromExistingPart0 = false;
        if (!prev && existingFamily) {
            const diskMap = isMod ? existingFamily.swipesMod : existingFamily.swipesExt;
            const diskRec = diskMap?.get?.(sid);
            if (isPlainObject(diskRec)) {
                prev = deepCloneJson(diskRec);
                if (isMod && !(existingManifest && hasOwn(existingManifest.sidModPart, sid))) {
                    fromExistingPart0 = true;
                }
            }
        }
        if (!prev) {
            targetMap.set(sid, {
                _origin: origin,
                [genName]: deepCloneJson(node),
            });
            return;
        }
        if (hasOwn(prev, genName)) {
            mergedConflicts += 1;
        }
        const merged = mergeExternalSwipeRecords(prev, {
            _origin: origin,
            [genName]: deepCloneJson(node),
        });
        if (fromExistingPart0) merged.__existingModPart0 = true;
        targetMap.set(sid, merged);
    };

    const buildStrippedMessage = (msg, nextSids) => {
        const cloned = { ...msg };
        if (Object.keys(nextSids).length > 0) {
            cloned.ccore = { sids: nextSids };
        } else {
            delete cloned.ccore;
        }
        if (isPlainObject(msg.extra) && hasOwn(msg.extra, 'ccore')) {
            const nextExtra = { ...msg.extra };
            delete nextExtra.ccore;
            cloned.extra = nextExtra;
        }
        return cloned;
    };

    const buildStrippedMeta = (meta, cid) => {
        const baseMeta = isPlainObject(meta) ? { ...meta } : {};
        baseMeta.chat_metadata = {
            ...(isPlainObject(baseMeta.chat_metadata) ? baseMeta.chat_metadata : {}),
            ccore: {
                schema: EXTERNAL_SCHEMA_VERSION,
                fid: resolvedFid,
                cid,
            },
        };
        return baseMeta;
    };

    // 1. 处理基准主线聊天
    const baseCid = allocCid(basePtr?.cid || '');
    const baseChatKey = buildChatKeyStr(baseChat.charName, baseChat.chatName);
    chatsObj[baseCid] = {
        ...(isPlainObject(chatsObj[baseCid]) ? chatsObj[baseCid] : {}),
        ownerChatKey: baseChatKey,
        ...extractChatMetaBusinessKeys(baseChat.meta?.chat_metadata),
    };

    const baseStrippedMessages = baseChat.messages.map((msg, floor) => {
        if (!msg || typeof msg !== 'object') return msg;
        const existingSids = isPlainObject(msg.ccore?.sids) ? msg.ccore.sids : {};
        const gens = extractInlineFloorGenerators(msg);
        const outerKeys = new Set(Object.keys(existingSids));
        if (gens) {
            for (const [genName, genMap] of Object.entries(gens)) {
                if (isReservedGeneratorName(genName) || !isPlainObject(genMap)) continue;
                for (const ok of Object.keys(genMap)) outerKeys.add(ok);
            }
        }

        const nextSids = {};
        for (const ok of outerKeys) {
            const parsed = parseSwipePointer(existingSids[ok]);
            const sid = parsed?.sid || generateShortId('s');
            const text = extractOuterSwipeText(msg, ok);
            const fp4 = computeTextFp4(text);
            nextSids[ok] = encodeSwipePointer(sid, fp4);
            baseSidByFloorOuter.set(`${floor}:${ok}`, sid);
            uniqueSids += 1;

            if (gens) {
                const origin = buildSwipeOrigin({
                    chatName: baseChat.chatName,
                    floor,
                    outerSwipe: Number(ok),
                    sendDate: msg.send_date || '',
                    text,
                    now,
                });
                for (const [genName, genMap] of Object.entries(gens)) {
                    if (isReservedGeneratorName(genName) || !isPlainObject(genMap)) continue;
                    if (hasOwn(genMap, ok)) {
                        addSwipeDataToMaps(sid, genName, genMap[ok], origin);
                    }
                }
            }
        }

        return buildStrippedMessage(msg, nextSids);
    });

    const migratedChats = [{
        isBase: true,
        branchIdx: -1,
        charName: baseChat.charName,
        chatName: baseChat.chatName,
        chatHash: String(baseChat.meta?.chat_metadata?.chat_id_hash || baseChat.chatHash || ''),
        cid: baseCid,
        strippedMeta: buildStrippedMeta(baseChat.meta, baseCid),
        strippedMessages: baseStrippedMessages,
        beforeStats: analyzeChatStorageComposition(baseChat.messages, baseChat.meta?.chat_metadata || {}),
    }];

    // 2. 处理各个 fork 分支聊天
    const branches = Array.isArray(branchChats) ? branchChats : [];
    for (let branchIdx = 0; branchIdx < branches.length; branchIdx++) {
        const br = branches[branchIdx];
        if (!br || !Array.isArray(br.messages)) continue;

        const matchRes = matchForkBranchesByChainHash(baseChat.messages, br.messages);
        const branchToBaseMatch = new Map();
        for (const m of matchRes.exactMatches) {
            branchToBaseMatch.set(`${m.floor}:${m.branchOuter}`, { baseOuter: m.baseOuter, kind: 'exact' });
        }
        for (const c of matchRes.editCandidates) {
            const key = `${branchIdx}:${c.floor}:${c.branchOuter}`;
            if (confirmSet.has(key)) {
                branchToBaseMatch.set(`${c.floor}:${c.branchOuter}`, { baseOuter: c.baseOuter, kind: 'edit' });
            }
        }

        const brPtr = getExternalChatPointer(br.meta?.chat_metadata);
        const brCid = allocCid(brPtr?.cid && brPtr.cid !== baseCid ? brPtr.cid : '');
        const brChatKey = buildChatKeyStr(br.charName, br.chatName);
        chatsObj[brCid] = {
            ...(isPlainObject(chatsObj[brCid]) ? chatsObj[brCid] : {}),
            ownerChatKey: brChatKey,
            ...extractChatMetaBusinessKeys(br.meta?.chat_metadata),
        };

        const brStrippedMessages = br.messages.map((msg, floor) => {
            if (!msg || typeof msg !== 'object') return msg;
            const existingSids = isPlainObject(msg.ccore?.sids) ? msg.ccore.sids : {};
            const gens = extractInlineFloorGenerators(msg);
            const outerKeys = new Set(Object.keys(existingSids));
            if (gens) {
                for (const [genName, genMap] of Object.entries(gens)) {
                    if (isReservedGeneratorName(genName) || !isPlainObject(genMap)) continue;
                    for (const ok of Object.keys(genMap)) outerKeys.add(ok);
                }
            }

            // 对已匹配上基准主线且主线已存在 sid 的公共楼层，自动补挂共享指针
            const maxSwipes = Math.max(Array.isArray(msg.swipes) ? msg.swipes.length : 1, 1);
            for (let outer = 0; outer < maxSwipes; outer++) {
                const matchInfo = branchToBaseMatch.get(`${floor}:${outer}`);
                if (matchInfo && baseSidByFloorOuter.has(`${floor}:${matchInfo.baseOuter}`)) {
                    outerKeys.add(String(outer));
                }
            }

            const nextSids = {};
            for (const ok of outerKeys) {
                const matchInfo = branchToBaseMatch.get(`${floor}:${ok}`);
                const text = extractOuterSwipeText(msg, ok);
                const fp4 = computeTextFp4(text);
                let sid = '';

                if (matchInfo) {
                    const baseKey = `${floor}:${matchInfo.baseOuter}`;
                    if (baseSidByFloorOuter.has(baseKey)) {
                        sid = baseSidByFloorOuter.get(baseKey);
                        sharedSids += 1;
                    } else {
                        const existingParsed = parseSwipePointer(existingSids[ok]);
                        sid = existingParsed?.sid || generateShortId('s');
                        baseSidByFloorOuter.set(baseKey, sid);
                        // 反向补挂到主线 strippedMessages，保证双向共享同一 sid
                        const baseMsg = baseStrippedMessages[floor];
                        if (baseMsg) {
                            const bSids = isPlainObject(baseMsg.ccore?.sids) ? { ...baseMsg.ccore.sids } : {};
                            const bFp4 = computeTextFp4(extractOuterSwipeText(baseChat.messages[floor], matchInfo.baseOuter));
                            bSids[String(matchInfo.baseOuter)] = encodeSwipePointer(sid, bFp4);
                            baseMsg.ccore = { sids: bSids };
                        }
                        sharedSids += 1;
                    }
                } else {
                    const existingParsed = parseSwipePointer(existingSids[ok]);
                    sid = existingParsed?.sid || generateShortId('s');
                    uniqueSids += 1;
                }

                nextSids[ok] = encodeSwipePointer(sid, fp4);

                if (gens) {
                    const origin = buildSwipeOrigin({
                        chatName: br.chatName,
                        floor,
                        outerSwipe: Number(ok),
                        sendDate: msg.send_date || '',
                        text,
                        now,
                    });
                    for (const [genName, genMap] of Object.entries(gens)) {
                        if (isReservedGeneratorName(genName) || !isPlainObject(genMap)) continue;
                        if (hasOwn(genMap, ok)) {
                            addSwipeDataToMaps(sid, genName, genMap[ok], origin);
                        }
                    }
                }
            }

            return buildStrippedMessage(msg, nextSids);
        });

        migratedChats.push({
            isBase: false,
            branchIdx,
            charName: br.charName,
            chatName: br.chatName,
            chatHash: String(br.meta?.chat_metadata?.chat_id_hash || br.chatHash || ''),
            cid: brCid,
            strippedMeta: buildStrippedMeta(br.meta, brCid),
            strippedMessages: brStrippedMessages,
            beforeStats: analyzeChatStorageComposition(br.messages, br.meta?.chat_metadata || {}),
        });
    }

    // 将轻量 floorSids 目录写入各聊天的 chats[cid]，供番外页免读 .jsonl 极速直读
    for (const mc of migratedChats) {
        if (chatsObj[mc.cid]) {
            chatsObj[mc.cid].floorSids = buildChatFloorSidsCatalog(mc.strippedMessages);
        }
    }

    // 3. 打包热卷与重卷并生成自包含 manifest
    const packedMod = packSwipesIntoVolumes({
        fid: resolvedFid,
        kind: MOD_VOLUME_KIND,
        swipesMap: modSwipes,
        chatsObj,
        existingManifest,
        existingPartBytes: existingFamily?.partBytesMod || null,
        softLimitBytes,
        now,
    });
    const packedExt = packSwipesIntoVolumes({
        fid: resolvedFid,
        kind: EXT_VOLUME_KIND,
        swipesMap: extSwipes,
        existingManifest,
        existingPartBytes: existingFamily?.partBytesExt || null,
        softLimitBytes,
        now,
    });

    const manifest = {
        modParts: packedMod.partNumbers,
        extParts: packedExt.partNumbers,
        sidExtPart: packedExt.sidToPart,
        sidModPart: packedMod.sidToPart,
    };

    if (packedMod.volumes.length > 0) {
        packedMod.volumes[0].doc.manifest = manifest;
    }

    let totalBeforeBytes = 0;
    let totalAfterBytes = 0;
    for (const mc of migratedChats) {
        const afterStats = analyzeChatStorageComposition(mc.strippedMessages, mc.strippedMeta?.chat_metadata || {});
        mc.afterStats = afterStats;
        totalBeforeBytes += mc.beforeStats.totalBytes;
        totalAfterBytes += afterStats.totalBytes;
    }

    return {
        fid: resolvedFid,
        manifest,
        modVolumes: packedMod.volumes,
        extVolumes: packedExt.volumes,
        migratedChats,
        summary: {
            chatCount: migratedChats.length,
            modVolumeCount: packedMod.volumes.length,
            extVolumeCount: packedExt.volumes.length,
            modSidCount: modSwipes.size,
            extSidCount: extSwipes.size,
            sharedSids,
            uniqueSids,
            mergedConflicts,
            totalBeforeBytes,
            totalAfterBytes,
        },
    };
}

/**
 * 构建「一键内联回写」方案（纯函数，不删除外置卷）。
 * @param {object} opts
 * @param {object|null} opts.meta
 * @param {Array} opts.messages
 * @param {{chats:Map, swipesMod:Map, swipesExt:Map}} opts.family
 */
export function buildInlineWriteBackPlan({ meta, messages, family } = {}) {
    const list = Array.isArray(messages) ? messages : [];
    const ptr = getExternalChatPointer(meta?.chat_metadata);
    if (!ptr) {
        return {
            changed: false,
            inlineMeta: meta,
            inlineMessages: list,
            stats: { restoredFloors: 0, restoredGenerators: 0, beforeBytes: 0, afterBytes: 0 },
        };
    }

    const beforeBytes = estimateJsonBytes(meta?.chat_metadata || {}) + list.reduce((s, m) => s + estimateJsonBytes(m || {}), 0);

    const slot = family?.chats?.get?.(ptr.cid) || null;
    const restoredMetaKeys = {};
    if (isPlainObject(slot)) {
        for (const [k, v] of Object.entries(slot)) {
            if (INTERNAL_CHAT_SLOT_KEYS.has(k) || EXTERNAL_META_POINTER_KEYS.has(k)) continue;
            restoredMetaKeys[k] = deepCloneJson(v);
        }
    }

    const inlineMeta = isPlainObject(meta) ? { ...meta } : {};
    const nextChatMeta = isPlainObject(inlineMeta.chat_metadata) ? { ...inlineMeta.chat_metadata } : {};
    if (Object.keys(restoredMetaKeys).length > 0) {
        nextChatMeta.ccore = restoredMetaKeys;
    } else {
        delete nextChatMeta.ccore;
    }
    inlineMeta.chat_metadata = nextChatMeta;

    let restoredFloors = 0;
    let restoredGenerators = 0;
    const inlineMessages = list.map((msg) => {
        if (!msg || typeof msg !== 'object') return msg;
        const sids = msg.ccore?.sids;
        if (!isPlainObject(sids)) return msg;

        const composed = composeFloorGeneratorsFromSids(
            sids,
            sid => family?.swipesMod?.get?.(sid),
            sid => family?.swipesExt?.get?.(sid),
        );
        const clonedMsg = { ...msg };
        if (composed) {
            clonedMsg.ccore = { generators: deepCloneJson(composed) };
            restoredFloors += 1;
            restoredGenerators += Object.keys(composed).length;
        } else {
            delete clonedMsg.ccore;
        }
        return clonedMsg;
    });

    const afterBytes = estimateJsonBytes(inlineMeta.chat_metadata || {}) + inlineMessages.reduce((s, m) => s + estimateJsonBytes(m || {}), 0);

    return {
        changed: true,
        inlineMeta,
        inlineMessages,
        stats: {
            restoredFloors,
            restoredGenerators,
            beforeBytes,
            afterBytes,
        },
    };
}

// ============================================================
// S3 & 番外免读 .jsonl 极速直读：floorSids 目录、断链反向重绑、孤儿查看、索引清理
// ============================================================

/**
 * 构建轻量楼层 → { o: 激活外层 swipe, s: { [outerKey]: sid } } 目录（存入 chats[cid].floorSids）。
 * 1,640 楼约 15-25 KB，供番外阅读器免加载 .jsonl 本体极速直读外置分卷。
 */
export function buildChatFloorSidsCatalog(messages) {
    const list = Array.isArray(messages) ? messages : [];
    const catalog = {};
    for (let floor = 0; floor < list.length; floor++) {
        const msg = list[floor];
        const sids = msg?.ccore?.sids;
        if (!isPlainObject(sids)) continue;
        const cleanMap = {};
        let hasAny = false;
        for (const [ok, rawPtr] of Object.entries(sids)) {
            const parsed = parseSwipePointer(rawPtr);
            if (!parsed) continue;
            cleanMap[ok] = parsed.sid;
            hasAny = true;
        }
        if (!hasAny) continue;
        catalog[String(floor)] = {
            o: toNonNegInt(msg.swipe_id) ?? 0,
            s: cleanMap,
        };
    }
    return catalog;
}

function pickExtraGeneratorsFromExtRec(extRec) {
    if (!isPlainObject(extRec)) return null;
    const out = {};
    let count = 0;
    for (const [genName, node] of Object.entries(extRec)) {
        if (isReservedGeneratorName(genName) || isHotGenerator(genName) || genName === 'images' || genName === 'voices') continue;
        if (!isPlainObject(node)) continue;
        out[genName] = node;
        count += 1;
    }
    return count > 0 ? out : null;
}

/**
 * 仅从外置分卷（_mod 的 chats[cid].floorSids + _p* 的 swipesExt）构建番外阅读器所需的虚拟消息数组。
 * - Case A: chats[cid].floorSids 存在 → 100% 精确按本分支楼层与激活 swipe 构建；
 * - Case B: 单聊天族且无 floorSids → 兼容早期迁移聊天，按 _origin.floor / _origin.outerSwipe 重建；
 * - Case C: 多聊天族且无 floorSids → 返回 null（调用方回退读取 .jsonl）。
 */
export function buildVirtualMessagesFromExternalExtras({
    family,
    cid = '',
    chatName = '',
    totalFamilyChats = 1,
} = {}) {
    if (!family || !(family.swipesExt instanceof Map)) return null;
    const slot = cid ? family.chats?.get?.(cid) : null;
    const catalog = isPlainObject(slot?.floorSids) && Object.keys(slot.floorSids).length > 0
        ? slot.floorSids
        : null;

    if (catalog) {
        let maxFloor = -1;
        let extraSidCount = 0;
        const floorEntries = [];
        for (const [floorKey, entry] of Object.entries(catalog)) {
            const floor = toNonNegInt(floorKey);
            if (floor === null || !isPlainObject(entry) || !isPlainObject(entry.s)) continue;
            if (floor > maxFloor) maxFloor = floor;
            floorEntries.push({ floor, activeOuter: toNonNegInt(entry.o) ?? 0, sidMap: entry.s });
        }
        const messages = Array.from({ length: maxFloor + 1 }, () => ({}));
        for (const { floor, activeOuter, sidMap } of floorEntries) {
            const sids = {};
            const generators = {};
            let hasExtra = false;
            for (const [ok, rawSid] of Object.entries(sidMap)) {
                const sid = parseSwipePointer(rawSid)?.sid || String(rawSid || '');
                if (!sid) continue;
                sids[ok] = encodeSwipePointer(sid);
                const extRec = family.swipesExt.get(sid);
                const extras = pickExtraGeneratorsFromExtRec(extRec);
                if (!extras) continue;
                hasExtra = true;
                extraSidCount += 1;
                for (const [genName, node] of Object.entries(extras)) {
                    if (!generators[genName]) generators[genName] = {};
                    generators[genName][ok] = deepCloneJson(node);
                }
            }
            messages[floor] = {
                swipe_id: activeOuter,
                ccore: {
                    sids,
                    ...(hasExtra ? { generators } : {}),
                },
            };
        }
        return { messages, maxFloor, extraSidCount, usedCatalog: true };
    }

    if (totalFamilyChats > 1) return null;

    // Case B: 单聊天族向后兼容（根据 _origin.floor / _origin.outerSwipe 还原番外楼层）
    let maxFloor = -1;
    let extraSidCount = 0;
    const byFloor = new Map();
    for (const [sid, extRec] of family.swipesExt.entries()) {
        const extras = pickExtraGeneratorsFromExtRec(extRec);
        if (!extras) continue;
        const origin = extRec?._origin;
        const floor = toNonNegInt(origin?.floor);
        if (floor === null) continue;
        if (chatName && origin?.chatName && String(origin.chatName) !== String(chatName) && totalFamilyChats > 1) continue;
        const outer = String(toNonNegInt(origin?.outerSwipe) ?? 0);
        if (floor > maxFloor) maxFloor = floor;
        let bucket = byFloor.get(floor);
        if (!bucket) {
            bucket = { activeOuter: toNonNegInt(origin?.outerSwipe) ?? 0, sids: {}, generators: {} };
            byFloor.set(floor, bucket);
        }
        bucket.sids[outer] = encodeSwipePointer(sid);
        for (const [genName, node] of Object.entries(extras)) {
            if (!bucket.generators[genName]) bucket.generators[genName] = {};
            bucket.generators[genName][outer] = deepCloneJson(node);
        }
        extraSidCount += 1;
    }
    const messages = Array.from({ length: Math.max(0, maxFloor + 1) }, () => ({}));
    for (const [floor, bucket] of byFloor.entries()) {
        messages[floor] = {
            swipe_id: bucket.activeOuter,
            ccore: {
                sids: bucket.sids,
                generators: bucket.generators,
            },
        };
    }
    return { messages, maxFloor, extraSidCount, usedCatalog: false };
}

/**
 * 基于 _origin 线索为断链聊天生成反向重绑（Re-link）候选方案（O(N+M) 哈希桶加速）。
 */
export function planOriginRelink(messages, family, { minScore = 90 } = {}) {
    const list = Array.isArray(messages) ? messages : [];
    const alreadyLinkedSids = new Set();
    const occupiedFloorOuters = new Set();
    const byHash = new Map();

    for (let floor = 0; floor < list.length; floor++) {
        const msg = list[floor];
        if (!msg || typeof msg !== 'object') continue;
        const sids = msg.ccore?.sids;
        if (isPlainObject(sids)) {
            for (const [ok, rawPtr] of Object.entries(sids)) {
                const parsed = parseSwipePointer(rawPtr);
                if (parsed) {
                    alreadyLinkedSids.add(parsed.sid);
                    occupiedFloorOuters.add(`${floor}:${ok}`);
                }
            }
        }
        const swCount = Array.isArray(msg.swipes) && msg.swipes.length > 0 ? msg.swipes.length : 1;
        for (let outer = 0; outer < swCount; outer++) {
            const text = extractOuterSwipeText(msg, outer);
            if (!text) continue;
            const h = computeTextHash(text);
            let bucket = byHash.get(h);
            if (!bucket) {
                bucket = [];
                byHash.set(h, bucket);
            }
            bucket.push({ floor, outerSwipe: outer, msg });
        }
    }

    const allSids = new Set([
        ...(family?.swipesMod instanceof Map ? family.swipesMod.keys() : []),
        ...(family?.swipesExt instanceof Map ? family.swipesExt.keys() : []),
    ]);

    const candidates = [];
    const unmatchedSids = [];
    const claimedFloorOuters = new Set(occupiedFloorOuters);

    for (const sid of allSids) {
        if (alreadyLinkedSids.has(sid)) continue;
        const modRec = family?.swipesMod?.get?.(sid) || null;
        const extRec = family?.swipesExt?.get?.(sid) || null;
        const origin = modRec?._origin || extRec?._origin || null;
        const gens = new Set();
        if (isPlainObject(modRec) && hasOwn(modRec, 'modules')) gens.add('modules');
        if (isPlainObject(extRec)) {
            for (const k of Object.keys(extRec)) {
                if (!isReservedGeneratorName(k)) gens.add(k);
            }
        }
        if (!isPlainObject(origin)) {
            unmatchedSids.push(sid);
            continue;
        }

        const pool = [];
        const seenPos = new Set();
        const addPos = (floor, outerSwipe, msg) => {
            const pk = `${floor}:${outerSwipe}`;
            if (seenPos.has(pk) || claimedFloorOuters.has(pk)) return;
            seenPos.add(pk);
            pool.push({ floor, outerSwipe, msg });
        };

        if (origin.textHash && byHash.has(origin.textHash)) {
            for (const hit of byHash.get(origin.textHash)) addPos(hit.floor, hit.outerSwipe, hit.msg);
        }
        const origFloor = toNonNegInt(origin.floor);
        if (origFloor !== null) {
            for (let f = Math.max(0, origFloor - 2); f <= Math.min(list.length - 1, origFloor + 2); f++) {
                const msg = list[f];
                if (!msg || typeof msg !== 'object') continue;
                const swCount = Array.isArray(msg.swipes) && msg.swipes.length > 0 ? msg.swipes.length : 1;
                for (let outer = 0; outer < swCount; outer++) addPos(f, outer, msg);
            }
        }

        let best = null;
        for (const pos of pool) {
            const m = scoreOriginMatch(origin, pos.msg, pos.floor, pos.outerSwipe);
            if (m.score < minScore) continue;
            if (!best || m.score > best.score || (m.score === best.score && Math.abs(pos.floor - (origFloor ?? 0)) < Math.abs(best.floor - (origFloor ?? 0)))) {
                best = { ...pos, ...m };
            }
        }

        if (best) {
            claimedFloorOuters.add(`${best.floor}:${best.outerSwipe}`);
            candidates.push({
                sid,
                floor: best.floor,
                outerSwipe: best.outerSwipe,
                score: best.score,
                matchedHash: best.matchedHash,
                matchedDate: best.matchedDate,
                matchedFloor: best.matchedFloor,
                snippet: origin.snippet || '',
                generators: [...gens],
            });
        } else {
            unmatchedSids.push(sid);
        }
    }

    candidates.sort((a, b) => a.floor - b.floor || a.outerSwipe - b.outerSwipe);
    return { candidates, unmatchedSids };
}

/** 将用户确认的 Re-link 候选指针写回聊天消息与元数据 */
export function applyOriginRelinkToMessages(
    messages,
    chatMetadata,
    { fid, cid = '', acceptedCandidates = [] } = {},
) {
    const cleanFid = String(fid || '').trim();
    if (!cleanFid) throw new Error('applyOriginRelinkToMessages: 缺少 fid');

    const prevPtr = getExternalChatPointer(chatMetadata);
    const resolvedCid = String(cid || prevPtr?.cid || generateShortId('c')).trim();
    const relinkedMeta = {
        ...(isPlainObject(chatMetadata) ? chatMetadata : {}),
        ccore: {
            schema: EXTERNAL_SCHEMA_VERSION,
            fid: cleanFid,
            cid: resolvedCid,
        },
    };

    const list = Array.isArray(messages) ? messages.map(m => (m && typeof m === 'object' ? { ...m } : m)) : [];
    let linkedCount = 0;

    for (const c of (Array.isArray(acceptedCandidates) ? acceptedCandidates : [])) {
        const floor = toNonNegInt(c?.floor);
        const outerSwipe = toNonNegInt(c?.outerSwipe);
        const sid = String(c?.sid || '').trim();
        if (floor === null || outerSwipe === null || !sid || !list[floor]) continue;

        const msg = list[floor];
        const prevCcore = isPlainObject(msg.ccore) ? { ...msg.ccore } : {};
        const prevSids = isPlainObject(prevCcore.sids) ? { ...prevCcore.sids } : {};
        const oKey = String(outerSwipe);
        if (hasOwn(prevSids, oKey)) continue;

        const fp4 = computeTextFp4(extractOuterSwipeText(msg, outerSwipe));
        prevSids[oKey] = encodeSwipePointer(sid, fp4);
        prevCcore.sids = prevSids;
        delete prevCcore.generators;
        msg.ccore = prevCcore;
        linkedCount += 1;
    }

    return { relinkedMeta, relinkedMessages: list, linkedCount };
}

/** 扫描外置族内所有未被引用集合覆盖的孤儿 sid 记录（只读） */
export function inspectOrphanRecords({ family, referencedSids = new Set() } = {}) {
    const refSet = referencedSids instanceof Set ? referencedSids : new Set(referencedSids || []);
    const allSids = new Set([
        ...(family?.swipesMod instanceof Map ? family.swipesMod.keys() : []),
        ...(family?.swipesExt instanceof Map ? family.swipesExt.keys() : []),
    ]);

    const orphans = [];
    let totalOrphanBytes = 0;

    for (const sid of allSids) {
        if (refSet.has(sid)) continue;
        const modRecord = family?.swipesMod?.get?.(sid) || null;
        const extRecord = family?.swipesExt?.get?.(sid) || null;
        const origin = modRecord?._origin || extRecord?._origin || null;
        const gens = new Set();
        if (isPlainObject(modRecord) && hasOwn(modRecord, 'modules')) gens.add('modules');
        if (isPlainObject(extRecord)) {
            for (const k of Object.keys(extRecord)) {
                if (!isReservedGeneratorName(k)) gens.add(k);
            }
        }
        const estimatedBytes = (modRecord ? estimateJsonBytes(modRecord) : 0) + (extRecord ? estimateJsonBytes(extRecord) : 0);
        totalOrphanBytes += estimatedBytes;
        orphans.push({
            sid,
            origin,
            generators: [...gens],
            hasMod: Boolean(modRecord),
            hasExt: Boolean(extRecord),
            estimatedBytes,
            modRecord,
            extRecord,
        });
    }

    orphans.sort((a, b) => (Number(b.origin?.updatedAt || 0) - Number(a.origin?.updatedAt || 0)) || ((a.origin?.floor ?? 0) - (b.origin?.floor ?? 0)));
    return {
        orphans,
        totalOrphanBytes,
        totalSids: allSids.size,
    };
}

/** 从全局索引中移除指定 fid 及其全部反向映射条目 */
export function removeFamilyFromStoresIndex(indexDoc, fid) {
    const next = normalizeStoresIndex(indexDoc);
    const cleanFid = String(fid || '').trim();
    if (!cleanFid) return next;

    delete next.families[cleanFid];
    for (const [k, v] of Object.entries(next.byChatHash)) {
        if (v === cleanFid) delete next.byChatHash[k];
    }
    for (const [k, v] of Object.entries(next.byChatKey)) {
        if (v === cleanFid) delete next.byChatKey[k];
    }
    next.updatedAt = Date.now();
    return next;
}

/**
 * 创建增量 O(N) 流式解析器，用于从 JSON 数组前缀（例如 ST `/api/chats/get`）
 * 逐块提取第 0 个 JSON 对象。每块只扫描新到达的字符，大文件头（数 MB）也不会退化为 O(N²)。
 */
export function createFirstJsonObjectStreamParser() {
    let stage = 'before_arr'; // 'before_arr' | 'before_obj' | 'in_obj' | 'done'
    let depth = 0;
    let inString = false;
    let escaped = false;
    let chunks = [];
    let result = { done: false, obj: null };

    return {
        /**
         * 推入一段新解码的 UTF-8 字符串，返回当前是否已完成第 0 个对象的提取。
         * @param {string} chunkStr
         * @returns {{ done: boolean, obj: object|null, invalid?: boolean }}
         */
        push(chunkStr) {
            if (stage === 'done') return result;
            if (typeof chunkStr !== 'string' || chunkStr.length === 0) return result;

            const len = chunkStr.length;
            let i = 0;

            while (i < len && stage !== 'done') {
                if (stage === 'before_arr') {
                    while (i < len && /\s/.test(chunkStr[i])) i += 1;
                    if (i >= len) break;
                    if (chunkStr[i] !== '[') {
                        stage = 'done';
                        result = { done: true, obj: null, invalid: true };
                        return result;
                    }
                    i += 1;
                    stage = 'before_obj';
                    continue;
                }

                if (stage === 'before_obj') {
                    while (i < len && /\s/.test(chunkStr[i])) i += 1;
                    if (i >= len) break;
                    const ch = chunkStr[i];
                    if (ch === ']') {
                        stage = 'done';
                        result = { done: true, obj: null };
                        return result;
                    }
                    if (ch !== '{') {
                        stage = 'done';
                        result = { done: true, obj: null, invalid: true };
                        return result;
                    }
                    stage = 'in_obj';
                    depth = 1;
                    inString = false;
                    escaped = false;
                    chunks = [];
                    const objStart = i;
                    i += 1;
                    // 继续在 in_obj 分支中处理本块剩余字符，但切片起点为 objStart
                    let closed = false;
                    for (; i < len; i += 1) {
                        const c = chunkStr[i];
                        if (inString) {
                            if (escaped) escaped = false;
                            else if (c === '\\') escaped = true;
                            else if (c === '"') inString = false;
                            continue;
                        }
                        if (c === '"') {
                            inString = true;
                        } else if (c === '{') {
                            depth += 1;
                        } else if (c === '}') {
                            depth -= 1;
                            if (depth === 0) {
                                chunks.push(chunkStr.slice(objStart, i + 1));
                                closed = true;
                                break;
                            }
                        }
                    }
                    if (closed) {
                        stage = 'done';
                        const raw = chunks.join('');
                        chunks = [];
                        try {
                            result = { done: true, obj: JSON.parse(raw) };
                        } catch {
                            result = { done: true, obj: null, invalid: true };
                        }
                        return result;
                    }
                    chunks.push(chunkStr.slice(objStart));
                    break;
                }

                if (stage === 'in_obj') {
                    const segStart = i;
                    let closed = false;
                    for (; i < len; i += 1) {
                        const c = chunkStr[i];
                        if (inString) {
                            if (escaped) escaped = false;
                            else if (c === '\\') escaped = true;
                            else if (c === '"') inString = false;
                            continue;
                        }
                        if (c === '"') {
                            inString = true;
                        } else if (c === '{') {
                            depth += 1;
                        } else if (c === '}') {
                            depth -= 1;
                            if (depth === 0) {
                                chunks.push(chunkStr.slice(segStart, i + 1));
                                closed = true;
                                break;
                            }
                        }
                    }
                    if (closed) {
                        stage = 'done';
                        const raw = chunks.join('');
                        chunks = [];
                        try {
                            result = { done: true, obj: JSON.parse(raw) };
                        } catch {
                            result = { done: true, obj: null, invalid: true };
                        }
                        return result;
                    }
                    chunks.push(chunkStr.slice(segStart));
                    break;
                }
            }

            return result;
        },
    };
}

/**
 * 从流式 JSON 数组前缀文本中提取第 0 个 JSON 对象（例如 ST `/api/chats/get` 返回的元数据头）。
 * 只要第 0 个对象闭合即可立即返回，无需等待后续数十/数百 MB 消息正文下载完。
 * @param {string} text
 * @returns {{ done: boolean, obj: object|null, invalid?: boolean }}
 */
export function extractFirstJsonObjectFromArrayPrefix(text) {
    if (typeof text !== 'string') return { done: false, obj: null };
    return createFirstJsonObjectStreamParser().push(text);
}
