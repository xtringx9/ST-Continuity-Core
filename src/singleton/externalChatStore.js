// externalChatStore.js
// 聊天 ccore 数据外置瘦身方案 — 浏览器端单例存储引擎（S1）。
//
// 约束：
//   - 严禁导入 floorBridge.js / chatFileBridge.js / foreignChatData.js（避免循环引用）。
//   - 所有持久化均通过 ST 原生 POST /api/files/upload 与 GET /user/files/...（平铺文件名）。
//   - 写锁保护：任何非 404 读取错误都会将该分卷加入 lockedVolumes，严禁空内存覆盖磁盘文件。
//   - 孤儿数据铁律：删楼层/删 swipe 仅改 chat[floor].ccore.sids 指针，绝不删除外置 sid 记录。

import {
    chat,
    chat_metadata,
    getRequestHeaders,
    saveChatDebounced,
    getCurrentChatDetails,
} from '../../../../../../script.js';
import { getContext } from '../../../../../extensions.js';
import { debugLog, warnLog, errorLog, infoLog } from '../utils/logger.js';
import configManager from './configManager.js';
import {
    EXTERNAL_SCHEMA_VERSION,
    STORES_INDEX_FILE,
    MOD_VOLUME_KIND,
    EXT_VOLUME_KIND,
    EXTERNAL_META_POINTER_KEYS,
    INTERNAL_CHAT_SLOT_KEYS,
    DEFAULT_VOLUME_SOFT_LIMIT_BYTES,
    isReservedGeneratorName,
    isHotGenerator,
    getExternalChatPointer,
    isExternalChatMeta,
    generateShortId,
    buildModFileName,
    buildExtFileName,
    extractOuterSwipeText,
    encodeSwipePointer,
    parseSwipePointer,
    computeTextFp4,
    buildSwipeOrigin,
    alignSidsOnSwipeDeleted,
    shiftSidsOnDeleteOuter,
    shiftSidsOnInsertOuter,
    createEmptyManifest,
    normalizeManifest,
    createEmptyModVolume,
    createEmptyExtVolume,
    createEmptyStoresIndex,
    upsertStoresIndexFamily,
    estimateJsonBytes,
    pickWritablePartForSid,
    mergeModVolumeWithPatch,
    mergeExtVolumeWithPatch,
    hashNodeValue,
    composeFloorGeneratorsFromSids,
    diffFloorGeneratorsAgainstCommitted,
    analyzeChatStorageComposition,
    buildExternalMigrationPlan,
    buildInlineWriteBackPlan,
    buildChatFloorSidsCatalog,
    buildVirtualMessagesFromExternalExtras,
    removeFamilyFromStoresIndex,
} from '../services/storage/externalChatStoreCore.js';

const LOG_TAG = '[ExternalChatStore]';
const FLUSH_DEBOUNCE_MS = 350;

function hasOwn(obj, key) {
    return !!obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key);
}

function isPlainObject(val) {
    return !!val && typeof val === 'object' && !Array.isArray(val);
}

function deepClone(val) {
    if (val === undefined) return undefined;
    try {
        return JSON.parse(JSON.stringify(val));
    } catch {
        return val;
    }
}

/** UTF-8 安全转 base64（ST /api/files/upload 要求） */
function encodeBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

async function fetchUserJsonFile(fileName) {
    const response = await fetch(`/user/files/${encodeURIComponent(fileName)}`, {
        method: 'GET',
        cache: 'no-store',
    });
    if (response.status === 404) {
        return { exists: false, data: null, bytes: 0 };
    }
    if (!response.ok) {
        throw new Error(`${LOG_TAG} 读取 ${fileName} 失败: HTTP ${response.status}`);
    }
    const text = await response.text();
    if (!text.trim()) {
        return { exists: true, data: null, bytes: 0 };
    }
    const data = JSON.parse(text);
    if (!isPlainObject(data)) {
        throw new Error(`${LOG_TAG} 读取 ${fileName} 失败: JSON 根节点不是对象`);
    }
    return { exists: true, data, bytes: new TextEncoder().encode(text).length };
}

async function uploadUserJsonFile(fileName, doc) {
    const jsonText = JSON.stringify(doc);
    const bytes = new TextEncoder().encode(jsonText).length;
    const response = await fetch('/api/files/upload', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            name: fileName,
            data: encodeBase64(jsonText),
        }),
    });
    if (!response.ok) {
        throw new Error(`${LOG_TAG} 写入 ${fileName} 失败: HTTP ${response.status}`);
    }
    return bytes;
}

function getCurrentChatNames() {
    try {
        const d = getCurrentChatDetails?.();
        const ctx = getContext?.();
        const charName = String(d?.characterName || ctx?.characters?.[ctx?.characterId]?.name || '').trim();
        const chatName = String(d?.sessionName || ctx?.chatId || '').trim().replace(/\.jsonl$/i, '');
        return {
            charName,
            chatName,
            chatKey: (charName && chatName) ? `${charName}::${chatName}` : '',
        };
    } catch {
        return { charName: '', chatName: '', chatKey: '' };
    }
}

async function checkChatExistsForCharacter(charName, chatName) {
    try {
        const ctx = getContext?.();
        const charObj = (ctx?.characters || []).find(c => c && c.name === charName);
        if (!charObj?.avatar) return true; // 保守起见：找不到角色时按存在处理，触发 CoW 不覆盖他人
        const resp = await fetch('/api/characters/chats', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ avatar_url: charObj.avatar }),
        });
        if (!resp.ok) return true;
        const data = await resp.json();
        const targetBase = String(chatName || '').trim().replace(/\.jsonl$/i, '');
        return Object.values(data || {}).some(item => (
            String(item?.file_name || '').trim().replace(/\.jsonl$/i, '') === targetBase
        ));
    } catch {
        return true;
    }
}

function parseChatKey(chatKey) {
    const raw = String(chatKey || '');
    const sep = raw.indexOf('::');
    if (sep < 0) return { charName: '', chatName: raw };
    return {
        charName: raw.slice(0, sep),
        chatName: raw.slice(sep + 2),
    };
}

/** 串行写入队列：按 fid 隔离，防止同页并发读-改-写互相覆盖 */
const writeQueues = new Map();
let indexWriteQueue = Promise.resolve();

function enqueueFidWrite(fid, task) {
    const prev = writeQueues.get(fid) || Promise.resolve();
    const run = prev.then(task, task);
    writeQueues.set(fid, run.catch(() => {}));
    return run;
}

function enqueueIndexWrite(task) {
    const run = indexWriteQueue.then(task, task);
    indexWriteQueue = run.catch(() => {});
    return run;
}

/** 记录 hydrateChatData 产出的每条消息基线哈希，供 prepareHistorySave 精准计算 diff */
const hydratedBaselineMap = new WeakMap();
/** 记录 tryLoadExternalExtrasOnly 产出的虚拟消息数组对应的外置元数据（免写 .jsonl） */
const extrasOnlyMetaMap = new WeakMap();

async function deleteUserJsonFile(fileName) {
    const response = await fetch('/api/files/delete', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ path: `user/files/${fileName}` }),
    });
    if (response.status === 404) return { ok: true, notFound: true };
    if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(`${LOG_TAG} 删除 ${fileName} 失败: HTTP ${response.status}${text ? ` (${text})` : ''}`);
    }
    return { ok: true, notFound: false };
}

class ExternalChatStore {
    constructor() {
        this._loadEpoch = 0;
        this._flushTimer = null;
        this._resetState();
    }

    _resetState() {
        this._activeFid = '';
        this._activeCid = '';
        this._activeChatKey = '';
        this._activeCharName = '';
        this._activeChatName = '';
        this._loaded = false;
        this._manifest = createEmptyManifest();
        this._chats = new Map(); // cid -> slotObj
        this._swipesMod = new Map(); // sid -> { _origin?, modules? }
        this._swipesExt = new Map(); // sid -> { _origin?, [genName]: node }
        this._committedModHash = new Map(); // sid -> hash
        this._committedExtHash = new Map(); // `${sid}\0${genName}` -> hash
        this._partBytesMod = new Map(); // part -> bytes
        this._partBytesExt = new Map(); // part -> bytes
        this._floorViewCache = new Map(); // floor -> composed bag | undefined
        this._dirtyModSids = new Map(); // part -> Set<sid>
        this._dirtyExtSids = new Map(); // part -> Set<sid>
        this._dirtyCids = new Set(); // cid
        this._manifestDirty = false;
        this._indexDirty = false;
        this._lockedVolumes = new Set(); // fileName
        this._pendingCow = null; // { oldOwnerKey }
        this._deletedModKeys = new Set(); // sid
        this._deletedExtKeys = new Set(); // `${sid}\0${genName}`
    }

    /** 当前打开的聊天是否处于已加载外置模式 */
    isCurrentChatExternal() {
        const ptr = getExternalChatPointer(chat_metadata);
        return Boolean(ptr && this._loaded && this._activeFid === ptr.fid);
    }

    /** 当前状态快照（供 UI / 诊断使用） */
    getActiveInfo() {
        return {
            external: this.isCurrentChatExternal(),
            fid: this._activeFid,
            cid: this._activeCid,
            loaded: this._loaded,
            lockedVolumes: [...this._lockedVolumes],
            manifest: deepClone(this._manifest),
        };
    }

    /** 判断某楼层是否应走外置存储（若该楼层仍含旧内联 generators 且无 sids，则返回 false 保持双轨兼容） */
    isFloorExternal(floor) {
        if (!this.isCurrentChatExternal()) return false;
        const msg = chat?.[floor];
        if (!msg) return false;
        const ccore = msg.ccore;
        if (isPlainObject(ccore) && isPlainObject(ccore.generators) && !isPlainObject(ccore.sids)) {
            return false;
        }
        return true;
    }

    /** 加载指定 fid 的全部热卷与重卷（供 loadForCurrentChat 与 hydrateChatData 共用） */
    async _fetchFamilyVolumes(fid, { failSoftPerVolume = true } = {}) {
        const manifest = createEmptyManifest();
        const chats = new Map();
        const swipesMod = new Map();
        const swipesExt = new Map();
        const partBytesMod = new Map();
        const partBytesExt = new Map();
        const lockedVolumes = new Set();

        const mod0Name = buildModFileName(fid, 0);
        try {
            const res = await fetchUserJsonFile(mod0Name);
            if (res.exists && res.data) {
                partBytesMod.set(0, res.bytes);
                const normM = normalizeManifest(res.data.manifest);
                Object.assign(manifest, normM);
                if (isPlainObject(res.data.chats)) {
                    for (const [cid, slot] of Object.entries(res.data.chats)) {
                        if (cid && isPlainObject(slot)) chats.set(cid, slot);
                    }
                }
                if (isPlainObject(res.data.swipes)) {
                    for (const [sid, rec] of Object.entries(res.data.swipes)) {
                        if (sid && isPlainObject(rec)) swipesMod.set(sid, rec);
                    }
                }
            }
        } catch (err) {
            lockedVolumes.add(mod0Name);
            errorLog(LOG_TAG, `读取热卷失败（已锁定只读）: ${mod0Name}`, err);
            if (!failSoftPerVolume) throw err;
        }

        const extraModParts = manifest.modParts.filter(p => p > 0);
        const extParts = manifest.extParts.slice();

        await Promise.all([
            ...extraModParts.map(async (part) => {
                const fileName = buildModFileName(fid, part);
                try {
                    const res = await fetchUserJsonFile(fileName);
                    if (res.exists && res.data) {
                        partBytesMod.set(part, res.bytes);
                        if (isPlainObject(res.data.swipes)) {
                            for (const [sid, rec] of Object.entries(res.data.swipes)) {
                                if (sid && isPlainObject(rec)) swipesMod.set(sid, rec);
                            }
                        }
                    }
                } catch (err) {
                    lockedVolumes.add(fileName);
                    errorLog(LOG_TAG, `读取热卷分片失败（已锁定只读）: ${fileName}`, err);
                }
            }),
            ...extParts.map(async (part) => {
                const fileName = buildExtFileName(fid, part);
                try {
                    const res = await fetchUserJsonFile(fileName);
                    if (res.exists && res.data) {
                        partBytesExt.set(part, res.bytes);
                        if (isPlainObject(res.data.swipes)) {
                            for (const [sid, rec] of Object.entries(res.data.swipes)) {
                                if (sid && isPlainObject(rec)) swipesExt.set(sid, rec);
                            }
                        }
                    }
                } catch (err) {
                    lockedVolumes.add(fileName);
                    errorLog(LOG_TAG, `读取重卷失败（已锁定只读）: ${fileName}`, err);
                }
            }),
        ]);

        return { manifest, chats, swipesMod, swipesExt, partBytesMod, partBytesExt, lockedVolumes };
    }

    /** 切聊天加载：先刷旧聊天 dirty，再加载当前聊天的 _mod*.json 与 _p*.json */
    async loadForCurrentChat() {
        const myEpoch = ++this._loadEpoch;
        if (this._flushTimer) {
            clearTimeout(this._flushTimer);
            this._flushTimer = null;
        }
        // 切聊天前尽力刷出上一个外置聊天的未落盘改动
        if (this._loaded && this._activeFid && this._hasPendingDirty()) {
            try {
                await this.flushNow();
            } catch (err) {
                warnLog(LOG_TAG, '切聊天前 flush 旧聊天外置数据失败:', err);
            }
        }
        if (myEpoch !== this._loadEpoch) return { external: false, aborted: true };

        const ptr = getExternalChatPointer(chat_metadata);
        if (!ptr) {
            this._resetState();
            return { external: false };
        }

        const { charName, chatName, chatKey } = getCurrentChatNames();
        const loaded = await this._fetchFamilyVolumes(ptr.fid, { failSoftPerVolume: true });
        if (myEpoch !== this._loadEpoch) return { external: false, aborted: true };

        this._resetState();
        this._activeFid = ptr.fid;
        this._activeCid = ptr.cid || '';
        this._activeCharName = charName;
        this._activeChatName = chatName;
        this._activeChatKey = chatKey;
        this._manifest = loaded.manifest;
        this._chats = loaded.chats;
        this._swipesMod = loaded.swipesMod;
        this._swipesExt = loaded.swipesExt;
        this._partBytesMod = loaded.partBytesMod;
        this._partBytesExt = loaded.partBytesExt;
        this._lockedVolumes = loaded.lockedVolumes;
        this._loaded = true;

        // 建立已提交哈希快照（用于精准检测原地变更）
        for (const [sid, rec] of this._swipesMod.entries()) {
            if (isPlainObject(rec) && hasOwn(rec, 'modules') && rec.modules !== undefined) {
                this._committedModHash.set(sid, hashNodeValue(rec.modules));
            }
        }
        for (const [sid, rec] of this._swipesExt.entries()) {
            if (!isPlainObject(rec)) continue;
            for (const [genName, node] of Object.entries(rec)) {
                if (isReservedGeneratorName(genName) || isHotGenerator(genName) || node === undefined) continue;
                this._committedExtHash.set(`${sid}\0${genName}`, hashNodeValue(node));
            }
        }

        if (this._lockedVolumes.size > 0) {
            warnLog(LOG_TAG, `外置聊天 ${ptr.fid} 有 ${this._lockedVolumes.size} 个分卷读取失败，已锁定只读防止覆盖:`, [...this._lockedVolumes]);
        } else {
            debugLog(LOG_TAG, `已加载外置聊天族 ${ptr.fid}`, {
                cid: this._activeCid,
                modSids: this._swipesMod.size,
                extSids: this._swipesExt.size,
                modParts: this._manifest.modParts,
                extParts: this._manifest.extParts,
            });
        }

        return {
            external: true,
            fid: this._activeFid,
            cid: this._activeCid,
            lockedCount: this._lockedVolumes.size,
        };
    }

    _hasPendingDirty() {
        return (
            this._dirtyModSids.size > 0
            || this._dirtyExtSids.size > 0
            || this._dirtyCids.size > 0
            || this._manifestDirty
        );
    }

    _markModSidDirty(sid) {
        const part = pickWritablePartForSid(
            this._manifest,
            MOD_VOLUME_KIND,
            sid,
            this._partBytesMod,
            DEFAULT_VOLUME_SOFT_LIMIT_BYTES,
        );
        if (!this._manifest.modParts.includes(part)) {
            this._manifest.modParts = [...this._manifest.modParts, part].sort((a, b) => a - b);
            this._manifestDirty = true;
            this._indexDirty = true;
        }
        if (part > 0 && this._manifest.sidModPart[sid] !== part) {
            this._manifest.sidModPart[sid] = part;
            this._manifestDirty = true;
        }
        let set = this._dirtyModSids.get(part);
        if (!set) {
            set = new Set();
            this._dirtyModSids.set(part, set);
        }
        set.add(sid);
    }

    _markExtSidDirty(sid) {
        const part = pickWritablePartForSid(
            this._manifest,
            EXT_VOLUME_KIND,
            sid,
            this._partBytesExt,
            DEFAULT_VOLUME_SOFT_LIMIT_BYTES,
        );
        if (!this._manifest.extParts.includes(part)) {
            this._manifest.extParts = [...this._manifest.extParts, part].sort((a, b) => a - b);
            this._manifestDirty = true;
            this._indexDirty = true;
        }
        if (this._manifest.sidExtPart[sid] !== part) {
            this._manifest.sidExtPart[sid] = part;
            this._manifestDirty = true;
        }
        let set = this._dirtyExtSids.get(part);
        if (!set) {
            set = new Set();
            this._dirtyExtSids.set(part, set);
        }
        set.add(sid);
    }

    _ensureOriginForSwipe(targetMap, sid, floor, outerSwipe) {
        const msg = chat?.[floor];
        const prevRec = targetMap.get(sid);
        const text = extractOuterSwipeText(msg, outerSwipe);
        const origin = buildSwipeOrigin({
            chatName: this._activeChatName,
            floor,
            outerSwipe: Number(outerSwipe),
            sendDate: msg?.send_date || '',
            text,
            prevOrigin: prevRec?._origin || null,
        });
        if (!prevRec) {
            const nextRec = { _origin: origin };
            targetMap.set(sid, nextRec);
            return nextRec;
        }
        prevRec._origin = origin;
        return prevRec;
    }

    // ============================================================
    // 同步楼层 API（供 floorBridge / floorModuleStore 调用）
    // ============================================================

    getFloorGenerators(floor) {
        if (!this.isFloorExternal(floor)) return undefined;
        if (this._floorViewCache.has(floor)) {
            return this._floorViewCache.get(floor);
        }
        const sidsMap = chat?.[floor]?.ccore?.sids;
        const bag = composeFloorGeneratorsFromSids(
            sidsMap,
            sid => this._swipesMod.get(sid),
            sid => this._swipesExt.get(sid),
        );
        this._floorViewCache.set(floor, bag);
        return bag;
    }

    setFloorGenerators(floor, nextBag, { save = true } = {}) {
        if (!this.isFloorExternal(floor)) return nextBag;
        const msg = chat?.[floor];
        if (!msg) return undefined;

        const currentSids = isPlainObject(msg.ccore?.sids) ? { ...msg.ccore.sids } : {};
        const lookupCommittedHash = (_outerKey, sid, genName) => {
            if (!sid) return '';
            if (isHotGenerator(genName)) return this._committedModHash.get(sid) || '';
            return this._committedExtHash.get(`${sid}\0${genName}`) || '';
        };
        const lookupExistingKeys = (_outerKey, sid) => {
            const keys = [];
            const modRec = this._swipesMod.get(sid);
            if (isPlainObject(modRec) && hasOwn(modRec, 'modules') && modRec.modules !== undefined) {
                keys.push('modules');
            }
            const extRec = this._swipesExt.get(sid);
            if (isPlainObject(extRec)) {
                for (const g of Object.keys(extRec)) {
                    if (!isReservedGeneratorName(g) && !isHotGenerator(g)) keys.push(g);
                }
            }
            return keys;
        };

        const { modPatches, extPatches, neededOuters } = diffFloorGeneratorsAgainstCommitted(
            nextBag,
            currentSids,
            lookupCommittedHash,
            lookupExistingKeys,
        );

        let pointerChanged = false;
        const ensureSidForOuter = (outerKey) => {
            const existingParsed = parseSwipePointer(currentSids[outerKey]);
            if (existingParsed) return existingParsed.sid;
            const sid = generateShortId('s');
            const fp4 = computeTextFp4(extractOuterSwipeText(msg, outerKey));
            currentSids[outerKey] = encodeSwipePointer(sid, fp4);
            pointerChanged = true;
            return sid;
        };

        for (const outerKey of neededOuters) {
            ensureSidForOuter(outerKey);
        }

        let anyExternalDirty = false;

        for (const [outerKey, patch] of modPatches.entries()) {
            const sid = ensureSidForOuter(outerKey);
            const rec = this._ensureOriginForSwipe(this._swipesMod, sid, floor, outerKey);
            if (patch.modules === undefined) {
                delete rec.modules;
                this._committedModHash.delete(sid);
                this._deletedModKeys.add(sid);
            } else {
                const cloned = deepClone(patch.modules);
                rec.modules = cloned;
                this._committedModHash.set(sid, hashNodeValue(cloned));
                this._deletedModKeys.delete(sid);
            }
            this._markModSidDirty(sid);
            anyExternalDirty = true;
        }

        for (const [outerKey, genMap] of extPatches.entries()) {
            const sid = ensureSidForOuter(outerKey);
            const rec = this._ensureOriginForSwipe(this._swipesExt, sid, floor, outerKey);
            for (const [genName, val] of genMap.entries()) {
                if (isReservedGeneratorName(genName) || isHotGenerator(genName)) continue;
                const hKey = `${sid}\0${genName}`;
                if (val === undefined) {
                    delete rec[genName];
                    this._committedExtHash.delete(hKey);
                    this._deletedExtKeys.add(hKey);
                } else {
                    const cloned = deepClone(val);
                    rec[genName] = cloned;
                    this._committedExtHash.set(hKey, hashNodeValue(cloned));
                    this._deletedExtKeys.delete(hKey);
                }
            }
            this._markExtSidDirty(sid);
            anyExternalDirty = true;
        }

        if (pointerChanged) {
            msg.ccore = { ...(isPlainObject(msg.ccore) ? msg.ccore : {}), sids: currentSids };
            delete msg.ccore.generators;
            this._syncActiveFloorSidsCatalog(floor, msg);
            if (save) saveChatDebounced();
        }

        this._floorViewCache.delete(floor);
        if (anyExternalDirty && save) {
            this.scheduleFlush();
        }
        return this.getFloorGenerators(floor);
    }

    delFloorGenerators(floor, { save = true } = {}) {
        if (!this.isFloorExternal(floor)) return;
        this.setFloorGenerators(floor, {}, { save });
    }

    shiftFloorOuterSwipeOnDelete(floor, targetOuter, { save = true } = {}) {
        if (!this.isFloorExternal(floor)) return null;
        const msg = chat?.[floor];
        if (!msg || !isPlainObject(msg.ccore?.sids)) return false;
        const res = shiftSidsOnDeleteOuter(msg.ccore.sids, targetOuter);
        if (!res.changed) return false;
        msg.ccore = { ...msg.ccore, sids: res.nextSids };
        this._floorViewCache.delete(floor);
        this._syncActiveFloorSidsCatalog(floor, msg);
        if (save) saveChatDebounced();
        debugLog(LOG_TAG, `楼层 ${floor} 外层 swipe 删除后指针平移（保留孤儿 sid=${res.orphanedSid}）`);
        return true;
    }

    shiftFloorOuterSwipeOnInsert(floor, beforeOuter, { save = true } = {}) {
        if (!this.isFloorExternal(floor)) return null;
        const msg = chat?.[floor];
        if (!msg || !isPlainObject(msg.ccore?.sids)) return false;
        const res = shiftSidsOnInsertOuter(msg.ccore.sids, beforeOuter);
        if (!res.changed) return false;
        msg.ccore = { ...msg.ccore, sids: res.nextSids };
        this._floorViewCache.delete(floor);
        this._syncActiveFloorSidsCatalog(floor, msg);
        if (save) saveChatDebounced();
        return true;
    }

    /** 正文编辑或模块转移后刷新指针 fp4 与外置 _origin 线索 */
    refreshFloorSwipeFingerprint(floor, outerSwipe = null, { savePointer = false } = {}) {
        const floorIdx = Number(floor);
        if (!Number.isInteger(floorIdx) || floorIdx < 0) return false;
        if (!this.isFloorExternal(floorIdx)) return false;
        const msg = chat?.[floorIdx];
        if (!msg || !isPlainObject(msg.ccore?.sids)) return false;

        const targetOuter = outerSwipe !== null && outerSwipe !== undefined
            ? Number(outerSwipe)
            : Number(msg.swipe_id ?? 0);
        if (!Number.isInteger(targetOuter) || targetOuter < 0) return false;
        const oKey = String(targetOuter);
        const parsed = parseSwipePointer(msg.ccore.sids[oKey]);
        if (!parsed) return false;

        const text = extractOuterSwipeText(msg, targetOuter);
        const nextFp4 = computeTextFp4(text);
        const nextPtr = encodeSwipePointer(parsed.sid, nextFp4);
        let changed = false;

        if (msg.ccore.sids[oKey] !== nextPtr) {
            msg.ccore.sids[oKey] = nextPtr;
            changed = true;
            if (savePointer) saveChatDebounced();
        }

        if (this._swipesMod.has(parsed.sid)) {
            this._ensureOriginForSwipe(this._swipesMod, parsed.sid, floorIdx, targetOuter);
            this._markModSidDirty(parsed.sid);
            changed = true;
        }
        if (this._swipesExt.has(parsed.sid)) {
            this._ensureOriginForSwipe(this._swipesExt, parsed.sid, floorIdx, targetOuter);
            this._markExtSidDirty(parsed.sid);
            changed = true;
        }

        if (changed) {
            this.scheduleFlush();
        }
        return changed;
    }

    /** ST 原生删 swipe 后基于 fp4 自动对齐 sids 映射（绝不删外置旧 sid） */
    alignFloorSidsForDeletedSwipe(floor = null) {
        if (!this.isCurrentChatExternal() || !Array.isArray(chat)) return 0;

        const checkOne = (idx) => {
            const msg = chat[idx];
            if (!msg || !isPlainObject(msg.ccore?.sids) || !Array.isArray(msg.swipes)) return false;
            const res = alignSidsOnSwipeDeleted(msg.ccore.sids, msg.swipes);
            if (!res.changed) return false;
            msg.ccore = { ...msg.ccore, sids: res.nextSids };
            this._floorViewCache.delete(idx);
            this._syncActiveFloorSidsCatalog(idx, msg);
            if (res.orphanedSids.length > 0) {
                debugLog(LOG_TAG, `楼层 ${idx} 删 swipe 自动对齐完成，保留孤儿 sid:`, res.orphanedSids);
            }
            return true;
        };

        let aligned = 0;
        const targetIdx = floor !== null && floor !== undefined && floor !== '' ? Number(floor) : NaN;
        if (Number.isInteger(targetIdx) && targetIdx >= 0 && targetIdx < chat.length) {
            if (checkOne(targetIdx)) aligned += 1;
        } else {
            for (let i = 0; i < chat.length; i++) {
                const msg = chat[i];
                if (!msg || !isPlainObject(msg.ccore?.sids) || !Array.isArray(msg.swipes)) continue;
                const keys = Object.keys(msg.ccore.sids).filter(k => /^\d+$/.test(k)).map(Number);
                if (keys.some(k => k >= msg.swipes.length)) {
                    if (checkOne(i)) aligned += 1;
                }
            }
        }
        if (aligned > 0) saveChatDebounced();
        return aligned;
    }

    // ============================================================
    // 同步聊天级元数据 API（供 chatFileBridge 调用）
    // ============================================================

    _ensureChatSlot({ create = false } = {}) {
        if (!this._activeCid) {
            if (!create) return null;
            this._activeCid = generateShortId('c');
            if (chat_metadata?.ccore && isPlainObject(chat_metadata.ccore)) {
                chat_metadata.ccore.cid = this._activeCid;
                try { getContext?.()?.saveMetadata?.(); } catch { /* 忽略 */ }
            }
        }
        let slot = this._chats.get(this._activeCid);
        if (!slot && create) {
            slot = { ownerChatKey: this._activeChatKey || '' };
            this._chats.set(this._activeCid, slot);
        }
        return slot || null;
    }

    _markChatSlotDirty(slot) {
        if (!slot) return;
        const curKey = getCurrentChatNames().chatKey || this._activeChatKey;
        if (curKey) this._activeChatKey = curKey;
        if (slot.ownerChatKey && curKey && slot.ownerChatKey !== curKey && !this._pendingCow) {
            this._pendingCow = { oldOwnerKey: slot.ownerChatKey };
        } else if (!slot.ownerChatKey && curKey) {
            slot.ownerChatKey = curKey;
        }
        this._dirtyCids.add(this._activeCid);
        this._indexDirty = true;
    }

    getChatMetaKey(key) {
        if (!this.isCurrentChatExternal() || EXTERNAL_META_POINTER_KEYS.has(key)) return undefined;
        const slot = this._ensureChatSlot({ create: false });
        return slot ? slot[key] : undefined;
    }

    hasChatMetaKey(key) {
        if (!this.isCurrentChatExternal() || EXTERNAL_META_POINTER_KEYS.has(key)) return false;
        const slot = this._ensureChatSlot({ create: false });
        return Boolean(slot && hasOwn(slot, key));
    }

    getAllChatMetaKeys() {
        if (!this.isCurrentChatExternal()) return {};
        const slot = this._ensureChatSlot({ create: false });
        if (!slot) return {};
        const out = {};
        for (const [k, v] of Object.entries(slot)) {
            if (INTERNAL_CHAT_SLOT_KEYS.has(k) || EXTERNAL_META_POINTER_KEYS.has(k)) continue;
            out[k] = v;
        }
        return out;
    }

    setChatMetaKey(key, value, { save = true } = {}) {
        if (!this.isCurrentChatExternal() || EXTERNAL_META_POINTER_KEYS.has(key)) return value;
        const slot = this._ensureChatSlot({ create: true });
        slot[key] = value;
        this._markChatSlotDirty(slot);
        if (save) this.scheduleFlush();
        return value;
    }

    setChatMetaKeys(entries, { save = true } = {}) {
        if (!this.isCurrentChatExternal() || !isPlainObject(entries)) return;
        const slot = this._ensureChatSlot({ create: true });
        let changed = false;
        for (const [k, v] of Object.entries(entries)) {
            if (EXTERNAL_META_POINTER_KEYS.has(k)) continue;
            slot[k] = v;
            changed = true;
        }
        if (!changed) return;
        this._markChatSlotDirty(slot);
        if (save) this.scheduleFlush();
    }

    delChatMetaKey(key, { save = true } = {}) {
        if (!this.isCurrentChatExternal() || EXTERNAL_META_POINTER_KEYS.has(key)) return;
        const slot = this._ensureChatSlot({ create: false });
        if (!slot || !hasOwn(slot, key)) return;
        delete slot[key];
        this._markChatSlotDirty(slot);
        if (save) this.scheduleFlush();
    }

    // ============================================================
    // 增量合并写队列与索引维护
    // ============================================================

    scheduleFlush() {
        if (!this._loaded || !this._activeFid) return;
        if (this._flushTimer) clearTimeout(this._flushTimer);
        this._flushTimer = setTimeout(() => {
            this._flushTimer = null;
            void this.flushNow();
        }, FLUSH_DEBOUNCE_MS);
    }

    async flushNow() {
        if (this._flushTimer) {
            clearTimeout(this._flushTimer);
            this._flushTimer = null;
        }
        if (!this._loaded || !this._activeFid) return;
        if (!this._hasPendingDirty()) return;

        const fid = this._activeFid;
        const charName = this._activeCharName;
        const chatName = this._activeChatName;
        const chatHash = String(chat_metadata?.chat_id_hash || '').trim();

        // Fork CoW 判定（在写 _mod.json 前异步校验旧聊天是否仍存在）
        if (this._pendingCow) {
            const { oldOwnerKey } = this._pendingCow;
            this._pendingCow = null;
            const curKey = getCurrentChatNames().chatKey || this._activeChatKey;
            const oldInfo = parseChatKey(oldOwnerKey);
            const oldExists = oldInfo.charName
                ? await checkChatExistsForCharacter(oldInfo.charName, oldInfo.chatName)
                : true;
            const curSlot = this._chats.get(this._activeCid);
            if (curSlot && fid === this._activeFid) {
                if (oldExists) {
                    const oldCid = this._activeCid;
                    const newCid = generateShortId('c');
                    const cloned = deepClone(curSlot) || {};
                    cloned.ownerChatKey = curKey;
                    this._chats.set(newCid, cloned);
                    this._dirtyCids.delete(oldCid);
                    this._dirtyCids.add(newCid);
                    this._activeCid = newCid;
                    if (chat_metadata?.ccore && isPlainObject(chat_metadata.ccore)) {
                        chat_metadata.ccore.cid = newCid;
                        try { getContext?.()?.saveMetadata?.(); } catch { /* 忽略 */ }
                    }
                    debugLog(LOG_TAG, `检测到 Fork 分支，聊天级数据已 CoW 复制: ${oldCid} -> ${newCid}`);
                } else {
                    curSlot.ownerChatKey = curKey;
                    debugLog(LOG_TAG, `检测到聊天重命名，原地更新 ownerChatKey: ${oldOwnerKey} -> ${curKey}`);
                }
            }
        }

        // 快照并清空待写脏集合
        const extEntries = [...this._dirtyExtSids.entries()].map(([part, set]) => [part, [...set]]);
        const modEntries = [...this._dirtyModSids.entries()].map(([part, set]) => [part, [...set]]);
        const cidsToWrite = [...this._dirtyCids];
        const needManifest = this._manifestDirty;
        const needIndex = this._indexDirty;

        this._dirtyExtSids.clear();
        this._dirtyModSids.clear();
        this._dirtyCids.clear();
        this._manifestDirty = false;
        this._indexDirty = false;

        const manifestPatch = {
            modParts: [...this._manifest.modParts],
            extParts: [...this._manifest.extParts],
            sidExtPart: { ...this._manifest.sidExtPart },
            sidModPart: { ...this._manifest.sidModPart },
        };

        await enqueueFidWrite(fid, async () => {
            const now = Date.now();
            let wroteAny = false;

            // 1. 写重卷
            for (const [part, sids] of extEntries) {
                const fileName = buildExtFileName(fid, part);
                if (this._lockedVolumes.has(fileName)) {
                    errorLog(LOG_TAG, `分卷处于只读锁定态，拒绝写入: ${fileName}`);
                    this._restoreDirtyExt(part, sids);
                    continue;
                }
                const dirtySwipes = {};
                for (const sid of sids) {
                    const rec = this._swipesExt.get(sid);
                    const patch = {};
                    if (rec?._origin) patch._origin = rec._origin;
                    if (isPlainObject(rec)) {
                        for (const [g, v] of Object.entries(rec)) {
                            if (isReservedGeneratorName(g) || isHotGenerator(g)) continue;
                            patch[g] = v;
                        }
                    }
                    // 显式删除标记
                    for (const dKey of [...this._deletedExtKeys]) {
                        if (dKey.startsWith(`${sid}\0`)) {
                            const gName = dKey.slice(sid.length + 1);
                            patch[gName] = undefined;
                            this._deletedExtKeys.delete(dKey);
                        }
                    }
                    dirtySwipes[sid] = patch;
                }

                try {
                    const remote = await fetchUserJsonFile(fileName);
                    const merged = mergeExtVolumeWithPatch(remote.data, { fid, part, dirtySwipes, now });
                    const bytes = await uploadUserJsonFile(fileName, merged);
                    if (fid === this._activeFid) this._partBytesExt.set(part, bytes);
                    wroteAny = true;
                } catch (err) {
                    this._lockedVolumes.add(fileName);
                    this._restoreDirtyExt(part, sids);
                    errorLog(LOG_TAG, `写入重卷失败（已锁定只读）: ${fileName}`, err);
                }
            }

            // 2. 写热卷（优先写分片，最后写 part 0 保证 manifest 一致）
            const modPartsToWrite = new Map(modEntries);
            if ((cidsToWrite.length > 0 || needManifest) && !modPartsToWrite.has(0)) {
                modPartsToWrite.set(0, []);
            }
            const sortedModParts = [...modPartsToWrite.keys()].sort((a, b) => b - a); // >0 先写，0 最后写

            for (const part of sortedModParts) {
                const sids = modPartsToWrite.get(part) || [];
                const fileName = buildModFileName(fid, part);
                if (this._lockedVolumes.has(fileName)) {
                    errorLog(LOG_TAG, `热卷处于只读锁定态，拒绝写入: ${fileName}`);
                    if (sids.length) this._restoreDirtyMod(part, sids);
                    if (part === 0) {
                        for (const cid of cidsToWrite) this._dirtyCids.add(cid);
                        if (needManifest) this._manifestDirty = true;
                    }
                    continue;
                }

                const dirtySwipes = {};
                for (const sid of sids) {
                    const rec = this._swipesMod.get(sid);
                    const patch = {};
                    if (rec?._origin) patch._origin = rec._origin;
                    if (isPlainObject(rec) && hasOwn(rec, 'modules') && rec.modules !== undefined) {
                        patch.modules = rec.modules;
                    } else if (this._deletedModKeys.has(sid)) {
                        patch.modules = undefined;
                        this._deletedModKeys.delete(sid);
                    }
                    dirtySwipes[sid] = patch;
                }

                const dirtyChats = {};
                if (part === 0) {
                    for (const cid of cidsToWrite) {
                        const slot = this._chats.get(cid);
                        if (slot) dirtyChats[cid] = deepClone(slot);
                    }
                }

                try {
                    const remote = await fetchUserJsonFile(fileName);
                    const merged = mergeModVolumeWithPatch(remote.data, {
                        fid,
                        part,
                        dirtySwipes,
                        dirtyChats,
                        manifestPatch: part === 0 ? manifestPatch : null,
                        now,
                    });
                    const bytes = await uploadUserJsonFile(fileName, merged);
                    if (fid === this._activeFid) {
                        this._partBytesMod.set(part, bytes);
                        if (part === 0 && merged.manifest) {
                            this._manifest = normalizeManifest(merged.manifest);
                        }
                    }
                    wroteAny = true;
                } catch (err) {
                    this._lockedVolumes.add(fileName);
                    if (sids.length) this._restoreDirtyMod(part, sids);
                    if (part === 0) {
                        for (const cid of cidsToWrite) this._dirtyCids.add(cid);
                        if (needManifest) this._manifestDirty = true;
                    }
                    errorLog(LOG_TAG, `写入热卷失败（已锁定只读）: ${fileName}`, err);
                }
            }

            if (wroteAny && (needIndex || needManifest)) {
                await this._upsertGlobalIndex({
                    fid,
                    charName,
                    chatName,
                    chatHash,
                    modParts: manifestPatch.modParts,
                    extParts: manifestPatch.extParts,
                    updatedAt: now,
                });
            }
        });
    }

    _restoreDirtyExt(part, sids) {
        let set = this._dirtyExtSids.get(part);
        if (!set) {
            set = new Set();
            this._dirtyExtSids.set(part, set);
        }
        for (const sid of sids) set.add(sid);
    }

    _restoreDirtyMod(part, sids) {
        let set = this._dirtyModSids.get(part);
        if (!set) {
            set = new Set();
            this._dirtyModSids.set(part, set);
        }
        for (const sid of sids) set.add(sid);
    }

    async _upsertGlobalIndex(info) {
        return enqueueIndexWrite(async () => {
            try {
                const remote = await fetchUserJsonFile(STORES_INDEX_FILE);
                const nextDoc = upsertStoresIndexFamily(remote.data || createEmptyStoresIndex(), info);
                await uploadUserJsonFile(STORES_INDEX_FILE, nextDoc);
            } catch (err) {
                warnLog(LOG_TAG, '更新全局索引 ccore_chat_stores_index.json 失败:', err);
            }
        });
    }

    // ============================================================
    // 当前聊天虚拟 Hydrate 投影 & 外来/历史聊天 Hydrate 与安全保存
    // ============================================================

    /** 同步返回当前聊天的虚拟 hydrate 投影（只读扫描/引用计数使用，不修改原 chat） */
    getHydratedCurrentChatMessages() {
        if (!Array.isArray(chat)) return [];
        if (!this.isCurrentChatExternal()) return chat;
        return chat.map((msg, floor) => {
            if (!msg || typeof msg !== 'object') return msg;
            if (!this.isFloorExternal(floor)) return msg;
            const gens = this.getFloorGenerators(floor);
            if (!gens) return msg;
            return {
                ...msg,
                ccore: {
                    ...(isPlainObject(msg.ccore) ? msg.ccore : {}),
                    generators: gens,
                },
            };
        });
    }

    /** 同步返回当前聊天的虚拟 hydrate chat_metadata 投影 */
    getHydratedCurrentChatMetadata() {
        if (!this.isCurrentChatExternal()) return chat_metadata || {};
        return {
            ...(chat_metadata || {}),
            ccore: {
                ...(isPlainObject(chat_metadata?.ccore) ? chat_metadata.ccore : {}),
                ...this.getAllChatMetaKeys(),
            },
        };
    }

    /** 异步 hydrate 任意（当前或外来/历史）聊天的消息数组与元数据 */
    async hydrateChatData(messages, chatMetadata) {
        const list = Array.isArray(messages) ? messages : [];
        const ptr = getExternalChatPointer(chatMetadata);
        if (!ptr) {
            return { messages: list, chatMetadata: chatMetadata || {}, external: false, fid: '', cid: '' };
        }

        const isActive = this._loaded && this._activeFid === ptr.fid;
        const family = isActive
            ? {
                manifest: this._manifest,
                chats: this._chats,
                swipesMod: this._swipesMod,
                swipesExt: this._swipesExt,
            }
            : await this._fetchFamilyVolumes(ptr.fid, { failSoftPerVolume: true });

        const slot = ptr.cid ? family.chats.get(ptr.cid) : null;
        const hydratedMeta = {
            ...(chatMetadata || {}),
            ccore: {
                ...(isPlainObject(chatMetadata?.ccore) ? chatMetadata.ccore : {}),
                ...(slot ? Object.fromEntries(Object.entries(slot).filter(([k]) => !INTERNAL_CHAT_SLOT_KEYS.has(k) && !EXTERNAL_META_POINTER_KEYS.has(k))) : {}),
            },
        };

        const hydratedMessages = list.map((msg) => {
            if (!msg || typeof msg !== 'object') return msg;
            const sidsMap = msg.ccore?.sids;
            if (!isPlainObject(sidsMap) || (isPlainObject(msg.ccore?.generators) && Object.keys(msg.ccore.generators).length > 0)) {
                return msg;
            }
            const composed = composeFloorGeneratorsFromSids(
                sidsMap,
                sid => family.swipesMod.get(sid),
                sid => family.swipesExt.get(sid),
            );
            const clonedGens = composed ? deepClone(composed) : undefined;
            const wrapped = {
                ...msg,
                ccore: {
                    ...msg.ccore,
                    ...(clonedGens ? { generators: clonedGens } : {}),
                },
            };
            // 记录每条消息的基线哈希（供 prepareHistorySave 检测改动）
            const baseline = new Map();
            if (clonedGens) {
                for (const [genName, genMap] of Object.entries(clonedGens)) {
                    if (isReservedGeneratorName(genName) || !isPlainObject(genMap)) continue;
                    for (const [outerKey, node] of Object.entries(genMap)) {
                        const sid = parseSwipePointer(sidsMap[outerKey])?.sid || '';
                        baseline.set(`${outerKey}\0${genName}`, { sid, hash: hashNodeValue(node) });
                    }
                }
            }
            hydratedBaselineMap.set(wrapped, baseline);
            return wrapped;
        });

        return {
            messages: hydratedMessages,
            chatMetadata: hydratedMeta,
            external: true,
            fid: ptr.fid,
            cid: ptr.cid,
        };
    }

    /** 将对当前聊天克隆投影的 generators 批量修改提交回外置存储 */
    async commitHydratedCurrentChatDiff(mutatedMessages, { save = true } = {}) {
        if (!this.isCurrentChatExternal() || !Array.isArray(mutatedMessages)) return 0;
        let changedFloors = 0;
        const len = Math.min(chat.length, mutatedMessages.length);
        for (let i = 0; i < len; i++) {
            const mutated = mutatedMessages[i];
            if (!mutated || !this.isFloorExternal(i)) continue;
            const nextBag = mutated.ccore?.generators;
            const prevBag = this.getFloorGenerators(i);
            const prevHash = hashNodeValue(prevBag);
            const nextHash = hashNodeValue(nextBag);
            if (prevHash === nextHash) continue;
            this.setFloorGenerators(i, nextBag || {}, { save: false });
            changedFloors += 1;
        }
        if (changedFloors > 0 && save) {
            await this.flushNow();
        }
        return changedFloors;
    }

    /**
     * 安全保存历史分体式聊天前的预处理：
     *   1) 对比基线（或远端）提取发生变动的 (outer, genName) 写入外置分卷；
     *   2) 剥离所有楼层内联 generators（仅保留 { sids } 指针）及元数据非指针键，杜绝反内联 76MB 写回 .jsonl。
     */
    async prepareHistorySave(meta, messages, { charName = '', chatName = '' } = {}) {
        const list = Array.isArray(messages) ? messages : [];
        const ptr = getExternalChatPointer(meta?.chat_metadata);
        if (!ptr) {
            return { external: false, meta, messagesToSave: list, pointersChanged: false, savedSids: 0 };
        }

        const fid = ptr.fid;
        const loaded = await this._fetchFamilyVolumes(fid, { failSoftPerVolume: true });
        const manifest = loaded.manifest;
        const partBytesMod = loaded.partBytesMod;
        const partBytesExt = loaded.partBytesExt;

        const dirtyModByPart = new Map(); // part -> Map<sid, patch>
        const dirtyExtByPart = new Map(); // part -> Map<sid, patch>
        const affectedActiveFloors = new Set();
        let manifestDirty = false;
        let pointersChanged = false;
        let savedSids = 0;

        const getOrCreatePatch = (byPart, kind, sid) => {
            const part = pickWritablePartForSid(manifest, kind, sid, kind === MOD_VOLUME_KIND ? partBytesMod : partBytesExt, DEFAULT_VOLUME_SOFT_LIMIT_BYTES);
            if (kind === MOD_VOLUME_KIND) {
                if (!manifest.modParts.includes(part)) { manifest.modParts = [...manifest.modParts, part].sort((a, b) => a - b); manifestDirty = true; }
                if (part > 0 && manifest.sidModPart[sid] !== part) { manifest.sidModPart[sid] = part; manifestDirty = true; }
            } else {
                if (!manifest.extParts.includes(part)) { manifest.extParts = [...manifest.extParts, part].sort((a, b) => a - b); manifestDirty = true; }
                if (manifest.sidExtPart[sid] !== part) { manifest.sidExtPart[sid] = part; manifestDirty = true; }
            }
            let partMap = byPart.get(part);
            if (!partMap) {
                partMap = new Map();
                byPart.set(part, partMap);
            }
            let patch = partMap.get(sid);
            if (!patch) {
                patch = {};
                partMap.set(sid, patch);
            }
            return patch;
        };

        const strippedMessages = list.map((msg, floor) => {
            if (!msg || typeof msg !== 'object') return msg;
            const ccore = msg.ccore;
            if (!isPlainObject(ccore)) return msg;
            const nextSids = isPlainObject(ccore.sids) ? { ...ccore.sids } : {};
            const gens = isPlainObject(ccore.generators) ? ccore.generators : null;

            if (gens) {
                const baseline = hydratedBaselineMap.get(msg) || null;
                const touchedKeys = new Set();
                for (const [genName, genMap] of Object.entries(gens)) {
                    if (isReservedGeneratorName(genName) || !isPlainObject(genMap)) continue;
                    for (const outerKey of Object.keys(genMap)) {
                        touchedKeys.add(`${outerKey}\0${genName}`);
                    }
                }
                if (baseline) {
                    for (const key of baseline.keys()) touchedKeys.add(key);
                }

                for (const pairKey of touchedKeys) {
                    const sep = pairKey.indexOf('\0');
                    const outerKey = pairKey.slice(0, sep);
                    const genName = pairKey.slice(sep + 1);
                    const genMap = gens[genName];
                    const nextVal = (isPlainObject(genMap) && hasOwn(genMap, outerKey)) ? genMap[outerKey] : undefined;
                    const nextHash = hashNodeValue(nextVal);

                    let prevHash = '';
                    if (baseline) {
                        prevHash = baseline.get(pairKey)?.hash || '';
                    } else {
                        const existingSid = parseSwipePointer(nextSids[outerKey])?.sid || '';
                        if (existingSid) {
                            const prevNode = isHotGenerator(genName)
                                ? loaded.swipesMod.get(existingSid)?.modules
                                : loaded.swipesExt.get(existingSid)?.[genName];
                            prevHash = hashNodeValue(prevNode);
                        }
                    }

                    if (prevHash === nextHash) continue;

                    let sid = parseSwipePointer(nextSids[outerKey])?.sid || '';
                    if (!sid) {
                        if (nextVal === undefined) continue;
                        sid = generateShortId('s');
                        const fp4 = computeTextFp4(extractOuterSwipeText(msg, outerKey));
                        nextSids[outerKey] = encodeSwipePointer(sid, fp4);
                        pointersChanged = true;
                    }

                    const origin = buildSwipeOrigin({
                        chatName,
                        floor,
                        outerSwipe: Number(outerKey),
                        sendDate: msg.send_date || '',
                        text: extractOuterSwipeText(msg, outerKey),
                        prevOrigin: (isHotGenerator(genName) ? loaded.swipesMod.get(sid)?._origin : loaded.swipesExt.get(sid)?._origin) || null,
                    });

                    if (isHotGenerator(genName)) {
                        const patch = getOrCreatePatch(dirtyModByPart, MOD_VOLUME_KIND, sid);
                        patch._origin = origin;
                        patch.modules = nextVal === undefined ? undefined : deepClone(nextVal);
                        // 同步本函数内存快照，以便随后若同族已激活可同步更新
                        const rec = loaded.swipesMod.get(sid) || {};
                        rec._origin = origin;
                        if (nextVal === undefined) delete rec.modules;
                        else rec.modules = patch.modules;
                        loaded.swipesMod.set(sid, rec);
                    } else {
                        const patch = getOrCreatePatch(dirtyExtByPart, EXT_VOLUME_KIND, sid);
                        patch._origin = origin;
                        patch[genName] = nextVal === undefined ? undefined : deepClone(nextVal);
                        const rec = loaded.swipesExt.get(sid) || {};
                        rec._origin = origin;
                        if (nextVal === undefined) delete rec[genName];
                        else rec[genName] = patch[genName];
                        loaded.swipesExt.set(sid, rec);
                    }

                    savedSids += 1;
                    affectedActiveFloors.add(floor);
                }
            }

            if (!gens && !Object.keys(nextSids).length) return msg;
            const stripped = { ...msg };
            if (Object.keys(nextSids).length > 0) {
                stripped.ccore = { sids: nextSids };
            } else {
                delete stripped.ccore;
            }
            return stripped;
        });

        if (savedSids > 0 || manifestDirty) {
            const manifestPatch = {
                modParts: [...manifest.modParts],
                extParts: [...manifest.extParts],
                sidExtPart: { ...manifest.sidExtPart },
                sidModPart: { ...manifest.sidModPart },
            };

            await enqueueFidWrite(fid, async () => {
                const now = Date.now();
                for (const [part, partMap] of dirtyExtByPart.entries()) {
                    const fileName = buildExtFileName(fid, part);
                    const remote = await fetchUserJsonFile(fileName);
                    const dirtySwipes = Object.fromEntries(partMap.entries());
                    const merged = mergeExtVolumeWithPatch(remote.data, { fid, part, dirtySwipes, now });
                    await uploadUserJsonFile(fileName, merged);
                }

                const modParts = new Set(dirtyModByPart.keys());
                if (manifestDirty) modParts.add(0);
                for (const part of [...modParts].sort((a, b) => b - a)) {
                    const fileName = buildModFileName(fid, part);
                    const remote = await fetchUserJsonFile(fileName);
                    const dirtySwipes = dirtyModByPart.has(part) ? Object.fromEntries(dirtyModByPart.get(part).entries()) : {};
                    const merged = mergeModVolumeWithPatch(remote.data, {
                        fid,
                        part,
                        dirtySwipes,
                        manifestPatch: part === 0 ? manifestPatch : null,
                        now,
                    });
                    await uploadUserJsonFile(fileName, merged);
                }

                if (manifestDirty) {
                    await this._upsertGlobalIndex({
                        fid,
                        charName,
                        chatName,
                        chatHash: String(meta?.chat_metadata?.chat_id_hash || ''),
                        modParts: manifestPatch.modParts,
                        extParts: manifestPatch.extParts,
                        updatedAt: now,
                    });
                }
            });

            // 若目标聊天族正是当前打开聊天的族（如分支共享），刷新当前内存缓存
            if (this._loaded && this._activeFid === fid) {
                for (const partMap of dirtyModByPart.values()) {
                    for (const sid of partMap.keys()) {
                        const updated = loaded.swipesMod.get(sid);
                        if (updated) {
                            this._swipesMod.set(sid, updated);
                            if (updated.modules !== undefined) this._committedModHash.set(sid, hashNodeValue(updated.modules));
                            else this._committedModHash.delete(sid);
                        }
                    }
                }
                for (const partMap of dirtyExtByPart.values()) {
                    for (const sid of partMap.keys()) {
                        const updated = loaded.swipesExt.get(sid);
                        if (updated) {
                            this._swipesExt.set(sid, updated);
                            for (const [g, v] of Object.entries(updated)) {
                                if (isReservedGeneratorName(g) || isHotGenerator(g)) continue;
                                this._committedExtHash.set(`${sid}\0${g}`, hashNodeValue(v));
                            }
                        }
                    }
                }
                this._manifest = normalizeManifest({ ...this._manifest, ...manifestPatch });
                this._floorViewCache.clear();
            }
        }

        const strippedMeta = meta && isPlainObject(meta)
            ? {
                ...meta,
                chat_metadata: {
                    ...(isPlainObject(meta.chat_metadata) ? meta.chat_metadata : {}),
                    ccore: {
                        schema: EXTERNAL_SCHEMA_VERSION,
                        fid: ptr.fid,
                        cid: ptr.cid,
                    },
                },
            }
            : meta;

        return {
            external: true,
            meta: strippedMeta,
            messagesToSave: strippedMessages,
            pointersChanged,
            savedSids,
        };
    }

    // ============================================================
    // S2：新聊天默认外置自动初始化、全局索引读取、迁移与内联回写执行器
    // ============================================================

    /**
     * 仅当全局开关「新聊天默认使用外置分体存储」开启，且当前聊天完全无任何既有内联 ccore 数据时，
     * 自动为新聊天初始化外置指针（schema:2, fid, cid）。绝不自动改写老聊天。
     * @returns {boolean} 是否成功初始化为外置模式
     */
    maybeAutoInitForNewChat() {
        if (!configManager.isExternalStorageDefaultForNewChats?.()) return false;
        if (this.isCurrentChatExternal()) return true;
        if (isExternalChatMeta(chat_metadata)) return false;
        if (!chat_metadata || !Array.isArray(chat) || chat.length === 0) return false;

        // 安全守卫：聊天元数据已存在任意非指针键 → 视为既有内联聊天，拒绝自动转换
        if (isPlainObject(chat_metadata.ccore)) {
            const hasInlineMeta = Object.keys(chat_metadata.ccore).some(k => !EXTERNAL_META_POINTER_KEYS.has(k));
            if (hasInlineMeta) return false;
        }
        // 安全守卫：任一楼层已存在内联 generators → 视为既有内联聊天，拒绝自动转换
        for (const msg of chat) {
            if (!msg || typeof msg !== 'object') continue;
            if (isPlainObject(msg.ccore?.generators) || isPlainObject(msg.extra?.ccore?.generators)) {
                return false;
            }
        }

        const fid = generateShortId('f');
        const cid = generateShortId('c');
        const { charName, chatName, chatKey } = getCurrentChatNames();

        this._resetState();
        this._activeFid = fid;
        this._activeCid = cid;
        this._activeCharName = charName;
        this._activeChatName = chatName;
        this._activeChatKey = chatKey;
        this._loaded = true;
        this._manifest = createEmptyManifest();
        this._chats.set(cid, { ownerChatKey: chatKey });
        this._dirtyCids.add(cid);
        this._manifestDirty = true;
        this._indexDirty = true;

        chat_metadata.ccore = {
            schema: EXTERNAL_SCHEMA_VERSION,
            fid,
            cid,
        };
        try { getContext?.()?.saveMetadata?.(); } catch { /* 忽略 */ }
        this.scheduleFlush();
        infoLog(LOG_TAG, `新聊天已自动启用外置分体存储: fid=${fid}, cid=${cid}`);
        return true;
    }

    /** 读取全局外置聊天族索引（404 返回空索引） */
    async fetchStoresIndex() {
        const res = await fetchUserJsonFile(STORES_INDEX_FILE);
        return res.data || createEmptyStoresIndex();
    }

    /**
     * 执行单聊天或多分支外置迁移：仅上传外置分卷与更新全局索引，返回待落盘的剥离后聊天数据。
     * 注意：若目标分卷在磁盘上已存在，则走 merge 合并保留未触碰的 sid/chats，绝不覆盖。
     */
    async executeExternalMigration({
        fid = '',
        baseChat,
        branchChats = [],
        confirmedEditKeys = new Set(),
        softLimitBytes = DEFAULT_VOLUME_SOFT_LIMIT_BYTES,
        onProgress = null,
    } = {}) {
        const existingBasePtr = getExternalChatPointer(baseChat?.meta?.chat_metadata);
        const existingFid = String(fid || existingBasePtr?.fid || '').trim();
        let existingFamily = null;
        if (existingFid) {
            onProgress?.({ stage: 'load', done: 0, total: 1, label: `正在读取已有外置族 ${existingFid}…` });
            existingFamily = await this._fetchFamilyVolumes(existingFid, { failSoftPerVolume: false });
            if (existingFamily.lockedVolumes.size > 0) {
                throw new Error(`已有外置分卷读取失败，已中止归并：${[...existingFamily.lockedVolumes].join(', ')}`);
            }
        }

        const plan = buildExternalMigrationPlan({
            fid: existingFid,
            baseChat,
            branchChats,
            confirmedEditKeys,
            existingFamily,
            softLimitBytes,
            now: Date.now(),
        });

        const totalUploads = plan.extVolumes.length + plan.modVolumes.length;
        let doneUploads = 0;

        await enqueueFidWrite(plan.fid, async () => {
            const now = Date.now();

            // 1. 先传重卷
            for (const vol of plan.extVolumes) {
                onProgress?.({ stage: 'upload', done: doneUploads, total: totalUploads, label: `上传重卷 ${vol.fileName}…` });
                const remote = await fetchUserJsonFile(vol.fileName);
                const merged = remote.exists && remote.data
                    ? mergeExtVolumeWithPatch(remote.data, {
                        fid: plan.fid,
                        part: vol.part,
                        dirtySwipes: vol.doc.swipes,
                        now,
                    })
                    : vol.doc;
                await uploadUserJsonFile(vol.fileName, merged);
                doneUploads += 1;
            }

            // 2. 后传热卷（分片先写，part 0 最后写保证 manifest 原子就绪）
            const modOrdered = [...plan.modVolumes].sort((a, b) => b.part - a.part);
            for (const vol of modOrdered) {
                onProgress?.({ stage: 'upload', done: doneUploads, total: totalUploads, label: `上传热卷 ${vol.fileName}…` });
                const remote = await fetchUserJsonFile(vol.fileName);
                const merged = remote.exists && remote.data
                    ? mergeModVolumeWithPatch(remote.data, {
                        fid: plan.fid,
                        part: vol.part,
                        dirtySwipes: vol.doc.swipes,
                        dirtyChats: vol.part === 0 ? vol.doc.chats : {},
                        manifestPatch: vol.part === 0 ? vol.doc.manifest : null,
                        now,
                    })
                    : vol.doc;
                await uploadUserJsonFile(vol.fileName, merged);
                doneUploads += 1;
            }

            // 3. 更新全局反向索引
            onProgress?.({ stage: 'index', done: totalUploads, total: totalUploads, label: '更新全局外置索引…' });
            await enqueueIndexWrite(async () => {
                const remoteIdx = await fetchUserJsonFile(STORES_INDEX_FILE);
                let nextIdx = remoteIdx.data || createEmptyStoresIndex();
                for (const mc of plan.migratedChats) {
                    nextIdx = upsertStoresIndexFamily(nextIdx, {
                        fid: plan.fid,
                        charName: mc.charName,
                        chatName: mc.chatName,
                        chatHash: mc.chatHash,
                        modParts: plan.manifest.modParts,
                        extParts: plan.manifest.extParts,
                        updatedAt: now,
                    });
                }
                await uploadUserJsonFile(STORES_INDEX_FILE, nextIdx);
            });
        });

        onProgress?.({ stage: 'done', done: totalUploads, total: totalUploads, label: '外置分卷写入完成' });
        return plan;
    }

    /**
     * 执行「一键内联回写」前的读取与拼装（任一分卷读取失败立即报错中止，防止残缺回写）。
     * 绝不删除磁盘上的外置分卷，以免影响同族 fork 分支或备份。
     */
    async executeInlineWriteBack({ meta, messages } = {}) {
        const ptr = getExternalChatPointer(meta?.chat_metadata);
        if (!ptr) {
            throw new Error('该聊天未启用外置分体存储');
        }
        const family = await this._fetchFamilyVolumes(ptr.fid, { failSoftPerVolume: false });
        if (family.lockedVolumes.size > 0) {
            throw new Error(`以下外置分卷读取失败，已中止内联回写以防数据丢失：${[...family.lockedVolumes].join(', ')}`);
        }
        return buildInlineWriteBackPlan({ meta, messages, family });
    }

    // ============================================================
    // S3 & 番外免读 .jsonl 极速直读
    // ============================================================

    /** 同步更新 chats[cid].floorSids 中指定楼层的轻量指针目录 */
    _syncActiveFloorSidsCatalog(floor, msg) {
        if (!this.isCurrentChatExternal()) return;
        const slot = this._ensureChatSlot({ create: true });
        if (!slot) return;
        if (!isPlainObject(slot.floorSids)) {
            slot.floorSids = buildChatFloorSidsCatalog(chat);
            this._markChatSlotDirty(slot);
            return;
        }
        const fKey = String(floor);
        const sids = msg?.ccore?.sids;
        const cleanMap = {};
        let hasAny = false;
        if (isPlainObject(sids)) {
            for (const [ok, rawPtr] of Object.entries(sids)) {
                const parsed = parseSwipePointer(rawPtr);
                if (!parsed) continue;
                cleanMap[ok] = parsed.sid;
                hasAny = true;
            }
        }
        if (hasAny) {
            slot.floorSids[fKey] = {
                o: Number.isInteger(Number(msg?.swipe_id)) && Number(msg.swipe_id) >= 0 ? Number(msg.swipe_id) : 0,
                s: cleanMap,
            };
        } else {
            delete slot.floorSids[fKey];
        }
        this._markChatSlotDirty(slot);
    }

    /**
     * 番外页免读 .jsonl 极速直读：仅拉取轻量 _mod.json + _p*.json 构建虚拟消息数组。
     * 索引不存在、非外置聊天、或多分支缺 floorSids 时返回 null（由调用方回退 /api/chats/get）。
     */
    async tryLoadExternalExtrasOnly(charName, chatName) {
        const cleanChar = String(charName || '').trim();
        const cleanChat = String(chatName || '').trim().replace(/\.jsonl$/i, '');
        if (!cleanChar || !cleanChat) return null;

        const indexDoc = await this.fetchStoresIndex();
        const chatKey = `${cleanChar}::${cleanChat}`;
        const fid = indexDoc?.byChatKey?.[chatKey] || '';
        if (!fid) return null;

        const isActive = this._loaded && this._activeFid === fid;
        const family = isActive
            ? {
                manifest: this._manifest,
                chats: this._chats,
                swipesMod: this._swipesMod,
                swipesExt: this._swipesExt,
            }
            : await this._fetchFamilyVolumes(fid, { failSoftPerVolume: true });

        let cid = '';
        for (const [candCid, slot] of family.chats.entries()) {
            if (slot?.ownerChatKey === chatKey) {
                cid = candCid;
                break;
            }
        }
        const totalFamilyChats = Math.max(
            family.chats.size,
            Array.isArray(indexDoc?.families?.[fid]?.chats) ? indexDoc.families[fid].chats.length : 0,
        );
        if (!cid && totalFamilyChats <= 1 && family.chats.size > 0) {
            cid = family.chats.keys().next().value;
        }

        const virtual = buildVirtualMessagesFromExternalExtras({
            family,
            cid,
            chatName: cleanChat,
            totalFamilyChats,
        });
        if (!virtual) return null;

        // 建立每条虚拟消息的基线哈希（供 trySaveExternalExtrasOnly 增量回写）
        for (const msg of virtual.messages) {
            if (!msg?.ccore?.generators || !isPlainObject(msg.ccore?.sids)) continue;
            const baseline = new Map();
            for (const [genName, genMap] of Object.entries(msg.ccore.generators)) {
                if (isReservedGeneratorName(genName) || !isPlainObject(genMap)) continue;
                for (const [outerKey, node] of Object.entries(genMap)) {
                    const sid = parseSwipePointer(msg.ccore.sids[outerKey])?.sid || '';
                    baseline.set(`${outerKey}\0${genName}`, { sid, hash: hashNodeValue(node) });
                }
            }
            hydratedBaselineMap.set(msg, baseline);
        }

        extrasOnlyMetaMap.set(virtual.messages, {
            fid,
            cid,
            charName: cleanChar,
            chatName: cleanChat,
            meta: { chat_metadata: { ccore: { schema: EXTERNAL_SCHEMA_VERSION, fid, cid } } },
        });
        return virtual.messages;
    }

    /** 若消息数组来自 tryLoadExternalExtrasOnly，直接将改动写回外置重卷（零 /api/chats/save） */
    async trySaveExternalExtrasOnly(messages) {
        const info = messages ? extrasOnlyMetaMap.get(messages) : null;
        if (!info) return false;
        await this.prepareHistorySave(info.meta, messages, {
            charName: info.charName,
            chatName: info.chatName,
        });
        // 刷新基线哈希，确保同一次阅读会话内连续多次编辑均准确 diff
        for (const msg of messages) {
            if (!msg?.ccore?.generators || !isPlainObject(msg.ccore?.sids)) continue;
            const baseline = new Map();
            for (const [genName, genMap] of Object.entries(msg.ccore.generators)) {
                if (isReservedGeneratorName(genName) || !isPlainObject(genMap)) continue;
                for (const [outerKey, node] of Object.entries(genMap)) {
                    const sid = parseSwipePointer(msg.ccore.sids[outerKey])?.sid || '';
                    baseline.set(`${outerKey}\0${genName}`, { sid, hash: hashNodeValue(node) });
                }
            }
            hydratedBaselineMap.set(msg, baseline);
        }
        return true;
    }

    /** 列出全局索引中全部外置聊天族 */
    async listAllExternalFamilies() {
        const indexDoc = await this.fetchStoresIndex();
        const families = isPlainObject(indexDoc?.families) ? indexDoc.families : {};
        return Object.entries(families)
            .map(([fid, info]) => ({
                fid,
                charName: String(info?.charName || ''),
                chats: Array.isArray(info?.chats) ? info.chats.slice() : [],
                modParts: Array.isArray(info?.modParts) ? info.modParts.slice() : [0],
                extParts: Array.isArray(info?.extParts) ? info.extParts.slice() : [],
                updatedAt: Number(info?.updatedAt || 0),
            }))
            .sort((a, b) => b.updatedAt - a.updatedAt);
    }

    /** 只读加载指定外置族全部分卷（供 Re-link / 孤儿查看器 / 导出使用） */
    async loadFamilyForInspection(fid) {
        return await this._fetchFamilyVolumes(String(fid || '').trim(), { failSoftPerVolume: true });
    }

    /** 显式手动清理整个外置聊天族的所有磁盘分卷并移除索引（仅在用户二次确认后调用） */
    async deleteExternalFamilyFiles(fid) {
        const cleanFid = String(fid || '').trim();
        if (!cleanFid) throw new Error('缺少 fid');

        const indexDoc = await this.fetchStoresIndex();
        const idxInfo = indexDoc?.families?.[cleanFid] || null;
        const modPartsSet = new Set([0, ...(Array.isArray(idxInfo?.modParts) ? idxInfo.modParts : [])]);
        const extPartsSet = new Set(Array.isArray(idxInfo?.extParts) ? idxInfo.extParts : []);

        try {
            const mod0 = await fetchUserJsonFile(buildModFileName(cleanFid, 0));
            if (mod0.exists && mod0.data?.manifest) {
                const m = normalizeManifest(mod0.data.manifest);
                for (const p of m.modParts) modPartsSet.add(p);
                for (const p of m.extParts) extPartsSet.add(p);
            }
        } catch { /* 即使 mod0 损坏仍按索引尝试清理 */ }

        const fileNames = [
            ...[...modPartsSet].sort((a, b) => a - b).map(p => buildModFileName(cleanFid, p)),
            ...[...extPartsSet].sort((a, b) => a - b).map(p => buildExtFileName(cleanFid, p)),
        ];

        const deletedFiles = [];
        const failedFiles = [];
        for (const name of fileNames) {
            try {
                await deleteUserJsonFile(name);
                deletedFiles.push(name);
            } catch (err) {
                failedFiles.push({ name, error: String(err?.message || err) });
            }
        }

        if (failedFiles.length === 0) {
            await enqueueIndexWrite(async () => {
                const remoteIdx = await fetchUserJsonFile(STORES_INDEX_FILE);
                const nextIdx = removeFamilyFromStoresIndex(remoteIdx.data || createEmptyStoresIndex(), cleanFid);
                await uploadUserJsonFile(STORES_INDEX_FILE, nextIdx);
            });
            if (this._activeFid === cleanFid) {
                this._resetState();
            }
        }

        return { deletedFiles, failedFiles };
    }

    /** 显式手动从外置族删除用户勾选确认的孤儿 sid（绝不自动调用） */
    async purgeOrphanSidsFromFamily(fid, sidsToDelete = []) {
        const cleanFid = String(fid || '').trim();
        const delSet = new Set((Array.isArray(sidsToDelete) ? sidsToDelete : []).map(s => String(s || '').trim()).filter(Boolean));
        if (!cleanFid || delSet.size === 0) return { removedCount: 0, updatedFiles: [] };

        let removedCount = 0;
        const updatedFiles = [];

        await enqueueFidWrite(cleanFid, async () => {
            const loaded = await this._fetchFamilyVolumes(cleanFid, { failSoftPerVolume: false });
            if (loaded.lockedVolumes.size > 0) {
                throw new Error(`分卷读取失败，中止清理：${[...loaded.lockedVolumes].join(', ')}`);
            }
            const manifest = normalizeManifest(loaded.manifest);
            const now = Date.now();
            let manifestChanged = false;

            for (const part of manifest.extParts) {
                const fileName = buildExtFileName(cleanFid, part);
                const remote = await fetchUserJsonFile(fileName);
                if (!remote.exists || !remote.data?.swipes) continue;
                let changed = false;
                for (const sid of delSet) {
                    if (hasOwn(remote.data.swipes, sid)) {
                        delete remote.data.swipes[sid];
                        delete manifest.sidExtPart[sid];
                        removedCount += 1;
                        changed = true;
                        manifestChanged = true;
                    }
                }
                if (changed) {
                    remote.data.updatedAt = now;
                    await uploadUserJsonFile(fileName, remote.data);
                    updatedFiles.push(fileName);
                }
            }

            const modPartsDesc = [...manifest.modParts].sort((a, b) => b - a);
            for (const part of modPartsDesc) {
                const fileName = buildModFileName(cleanFid, part);
                const remote = await fetchUserJsonFile(fileName);
                if (!remote.exists || !remote.data) continue;
                let changed = false;
                if (isPlainObject(remote.data.swipes)) {
                    for (const sid of delSet) {
                        if (hasOwn(remote.data.swipes, sid)) {
                            delete remote.data.swipes[sid];
                            delete manifest.sidModPart[sid];
                            removedCount += 1;
                            changed = true;
                            manifestChanged = true;
                        }
                    }
                }
                if (part === 0 && manifestChanged) {
                    remote.data.manifest = manifest;
                    changed = true;
                }
                if (changed) {
                    remote.data.updatedAt = now;
                    await uploadUserJsonFile(fileName, remote.data);
                    updatedFiles.push(fileName);
                }
            }

            if (this._loaded && this._activeFid === cleanFid) {
                for (const sid of delSet) {
                    this._swipesMod.delete(sid);
                    this._swipesExt.delete(sid);
                    this._committedModHash.delete(sid);
                }
                for (const key of [...this._committedExtHash.keys()]) {
                    const sid = key.slice(0, key.indexOf('\0'));
                    if (delSet.has(sid)) this._committedExtHash.delete(key);
                }
                this._manifest = manifest;
                this._floorViewCache.clear();
            }
        });

        return { removedCount, updatedFiles };
    }
}

export const externalChatStore = new ExternalChatStore();
export default externalChatStore;
