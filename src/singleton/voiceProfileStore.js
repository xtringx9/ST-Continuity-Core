// src/singleton/voiceProfileStore.js
// 独立声线资产库存储（user/files/ccore_voice_profiles_store.json）。
// 与文生图角色库完全解耦（零运行期跨库依赖）。
// 模式参照 imageCharacterStore.js：内存缓存同步读 + 启动异步加载 + 读取失败禁写保护 + 防抖串行落盘。

import { getContext } from '../../../../../extensions.js';
import { readRawDocument, writeRawDocument } from '../shared/userFileBridge.js';
import { debugLog, errorLog, infoLog } from '../utils/logger.js';
import {
    createEmptyVoiceProfileStore,
    createVoiceId,
    normalizeVoiceProfileStore,
    normalizeVoiceEntry,
    getActiveVoicesFromStore,
    findVoiceInStore,
    findVoiceForCharacter,
    resolveVoicesFromActiveCharacters,
    isVoiceProfileConfigured,
} from '../services/voice/voiceProfileModel.js';

export const VOICE_PROFILES_SCOPE = 'voice-profiles';
export const VOICE_PROFILES_EVENT = 'ccore:voice-profiles-changed';
export const VOICE_PROFILES_SAVED_EVENT = 'ccore:voice-profiles-saved';

const LOG_TAG = '[VoiceProfileStore]';
const SAVE_DEBOUNCE_MS = 300;

let storeDoc = null;
let loaded = false;
let loadingPromise = null;
let loadError = null;
let dirty = false;
let saveTimer = null;
let savePromise = Promise.resolve();
let lastSaveError = null;
let activeCharacterBridgeFn = null;

/**
 * 注册角色库激活上下文桥接钩子（选项 A：复用角色库的角色卡/聊天激活勾选，保持零跨库 import）
 * @param {Function|null} fn
 */
export function registerActiveCharacterBridge(fn) {
    activeCharacterBridgeFn = typeof fn === 'function' ? fn : null;
}

/**
 * 按角色库角色对象查找对应声线条目
 * @param {{ id?: string, name?: string, aliases?: string[] }|null} character
 * @returns {Object|null}
 */
export function getVoiceForCharacter(character) {
    return findVoiceForCharacter(getVoices(), character);
}

function emitChanged() {
    try { window.dispatchEvent(new CustomEvent(VOICE_PROFILES_EVENT)); } catch { /* 忽略 */ }
    try { document.dispatchEvent(new CustomEvent(VOICE_PROFILES_EVENT)); } catch { /* 忽略 */ }
}

function emitSaved() {
    try { window.dispatchEvent(new CustomEvent(VOICE_PROFILES_SAVED_EVENT)); } catch { /* 忽略 */ }
    try { document.dispatchEvent(new CustomEvent(VOICE_PROFILES_SAVED_EVENT)); } catch { /* 忽略 */ }
}

async function loadInternal() {
    try {
        const raw = await readRawDocument(VOICE_PROFILES_SCOPE);
        if (raw !== null) {
            if (raw.voices !== undefined && !Array.isArray(raw.voices)) {
                throw new Error(`${LOG_TAG} 声线库文件结构无效（voices 非数组）`);
            }
            storeDoc = normalizeVoiceProfileStore(raw);
        } else {
            storeDoc = createEmptyVoiceProfileStore();
        }
        loadError = null;
        debugLog(LOG_TAG, '已加载声线资产库', { voices: storeDoc.voices.length });
    } catch (err) {
        loadError = err;
        errorLog(`${LOG_TAG} 读取声线库失败（禁止保存以免覆盖已有数据）:`, err);
    } finally {
        loaded = true;
    }
    return storeDoc;
}

/** 等待首次加载完成（成功或失败都 resolve；用 getVoiceProfileStoreError 判断失败） */
export function ready() {
    if (!loadingPromise) loadingPromise = loadInternal();
    return loadingPromise;
}

export function isVoiceProfileStoreLoaded() {
    return loaded;
}

export function getVoiceProfileStoreError() {
    return loadError;
}

export function isVoiceProfileStoreDirty() {
    return dirty;
}

export function getVoiceProfileStoreSaveError() {
    return lastSaveError;
}

export function getVoiceProfileStore() {
    if (!storeDoc) return createEmptyVoiceProfileStore();
    return storeDoc;
}

export function getVoices() {
    return getVoiceProfileStore().voices;
}

export function getVoiceById(id) {
    if (!id) return null;
    return getVoices().find(v => v && v.id === id) || null;
}

export function getBindings() {
    return getVoiceProfileStore().bindings;
}

function schedulePersist() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        saveTimer = null;
        saveVoiceProfileStoreNow().catch(() => { /* 错误已记录 */ });
    }, SAVE_DEBOUNCE_MS);
}

/**
 * 修改声线库（同步更新内存，防抖落盘）。
 * 读取失败 / 尚未加载时抛错，阻止覆盖已有数据。
 * @param {(doc: Object) => *} mutator
 */
export function mutateVoiceProfileStore(mutator) {
    if (loadError) throw loadError;
    if (!loaded || !storeDoc) throw new Error(`${LOG_TAG} 声线库尚未加载完成`);
    const result = mutator(storeDoc);
    storeDoc.updatedAt = Date.now();
    dirty = true;
    schedulePersist();
    emitChanged();
    return result;
}

/** 立即落盘（串行化写入） */
export function saveVoiceProfileStoreNow() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    if (loadError) return Promise.reject(loadError);
    if (!loaded || !storeDoc) return Promise.reject(new Error(`${LOG_TAG} 声线库尚未加载完成`));
    const snapshot = JSON.parse(JSON.stringify(storeDoc));
    dirty = false;
    const task = savePromise.then(async () => {
        try {
            await writeRawDocument(VOICE_PROFILES_SCOPE, snapshot);
            lastSaveError = null;
            infoLog(LOG_TAG, '声线库已保存', { voices: snapshot.voices.length });
            emitSaved();
        } catch (err) {
            lastSaveError = err;
            dirty = true;
            throw err;
        }
    });
    savePromise = task.catch(() => {});
    return task;
}

/** 显式提交整份文档并落盘 */
export async function commitVoiceProfileStoreDocument(doc) {
    if (loadError) throw loadError;
    if (!loaded) await ready();
    if (loadError) throw loadError;
    if (!storeDoc) throw new Error(`${LOG_TAG} 声线库尚未加载完成`);
    const normalized = normalizeVoiceProfileStore(doc);
    normalized.updatedAt = Date.now();
    const snapshot = JSON.parse(JSON.stringify(normalized));
    await writeRawDocument(VOICE_PROFILES_SCOPE, snapshot);
    storeDoc = snapshot;
    dirty = false;
    lastSaveError = null;
    infoLog(LOG_TAG, '声线库已提交保存', { voices: snapshot.voices.length });
    emitSaved();
    emitChanged();
    return JSON.parse(JSON.stringify(snapshot));
}

export function reloadVoiceProfileStore() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    storeDoc = null;
    loaded = false;
    loadingPromise = null;
    loadError = null;
    dirty = false;
    lastSaveError = null;
    return ready();
}

/** 新增或更新单个声线条目 */
export function upsertVoice(voiceDraft) {
    return mutateVoiceProfileStore((doc) => {
        const draftId = typeof voiceDraft?.id === 'string' ? voiceDraft.id.trim() : '';
        const normalized = normalizeVoiceEntry({
            ...(voiceDraft || {}),
            id: draftId || createVoiceId(),
        });
        const idx = doc.voices.findIndex(v => v && v.id === normalized.id);
        if (idx >= 0) {
            doc.voices[idx] = normalized;
        } else {
            doc.voices.push(normalized);
        }
        return JSON.parse(JSON.stringify(normalized));
    });
}

/** 删除单个声线条目并清理所有绑定中的该 ID */
export function deleteVoice(voiceId) {
    if (!voiceId) return false;
    return mutateVoiceProfileStore((doc) => {
        const before = doc.voices.length;
        doc.voices = doc.voices.filter(v => v && v.id !== voiceId);
        if (doc.voices.length === before) return false;

        const cardDefaults = doc.bindings?.cardDefaults || {};
        for (const [k, arr] of Object.entries(cardDefaults)) {
            if (!Array.isArray(arr)) continue;
            const filtered = arr.filter(id => id !== voiceId);
            if (filtered.length > 0) cardDefaults[k] = filtered;
            else delete cardDefaults[k];
        }

        const chatOverrides = doc.bindings?.chatOverrides || {};
        for (const [k, arr] of Object.entries(chatOverrides)) {
            if (!Array.isArray(arr)) continue;
            chatOverrides[k] = arr.filter(id => id !== voiceId);
        }
        return true;
    });
}

export function setCardDefaultBinding(cardKey, voiceIds) {
    const key = String(cardKey || '').trim();
    if (!key) return [];
    return mutateVoiceProfileStore((doc) => {
        const validIds = new Set(doc.voices.map(v => v.id));
        const clean = [...new Set((Array.isArray(voiceIds) ? voiceIds : []).filter(id => validIds.has(id)))];
        doc.bindings ||= { cardDefaults: {}, chatOverrides: {} };
        doc.bindings.cardDefaults ||= {};
        if (clean.length > 0) {
            doc.bindings.cardDefaults[key] = clean;
        } else {
            delete doc.bindings.cardDefaults[key];
        }
        return [...clean];
    });
}

export function setChatOverrideBinding(chatId, voiceIdsOrNull) {
    const key = String(chatId || '').trim();
    if (!key) return null;
    return mutateVoiceProfileStore((doc) => {
        doc.bindings ||= { cardDefaults: {}, chatOverrides: {} };
        doc.bindings.chatOverrides ||= {};
        if (voiceIdsOrNull === null || voiceIdsOrNull === undefined) {
            delete doc.bindings.chatOverrides[key];
            return null;
        }
        const validIds = new Set(doc.voices.map(v => v.id));
        const clean = [...new Set((Array.isArray(voiceIdsOrNull) ? voiceIdsOrNull : []).filter(id => validIds.has(id)))];
        doc.bindings.chatOverrides[key] = clean;
        return [...clean];
    });
}

export function getCurrentBindingContext() {
    try {
        const ctx = getContext();
        const isGroup = Boolean(ctx?.groupId);
        let cardKey = '';
        let cardLabel = '';
        if (isGroup) {
            cardKey = `group:${ctx.groupId}`;
            const grp = Array.isArray(ctx?.groups)
                ? ctx.groups.find(g => String(g?.id ?? '') === String(ctx.groupId))
                : null;
            cardLabel = grp?.name || `群聊 (${ctx.groupId})`;
        } else {
            const card = ctx?.characters?.[ctx?.characterId];
            cardKey = String(card?.avatar || card?.name || '').trim();
            cardLabel = String(card?.name || cardKey || '').trim();
        }
        const chatFile = ctx?.chatId ? String(ctx.chatId).trim() : '';
        const chatId = (cardKey && chatFile) ? `${cardKey}::${chatFile}` : chatFile;
        return {
            cardKey,
            cardLabel,
            chatId,
            chatFile,
            chatLabel: chatFile,
            isGroup,
        };
    } catch {
        return {
            cardKey: '',
            cardLabel: '',
            chatId: '',
            chatFile: '',
            chatLabel: '',
            isGroup: false,
        };
    }
}

export function getActiveVoices(contextOverride = null) {
    const context = contextOverride || getCurrentBindingContext();
    if (typeof activeCharacterBridgeFn === 'function') {
        try {
            const bridgeRes = activeCharacterBridgeFn(contextOverride || null);
            const mapped = resolveVoicesFromActiveCharacters(getVoiceProfileStore(), bridgeRes);
            if (mapped) {
                return { ...mapped, context };
            }
        } catch {
            // 桥接异常时安全回退声线库自身绑定
        }
    }
    const res = getActiveVoicesFromStore(getVoiceProfileStore(), context);
    return { ...res, context };
}

/**
 * 按 voiceId / 名称 / 别名解析声线（优先匹配当前聊天/角色卡激活声线，再回退全库）
 * @param {string|{voiceId?: string, name?: string}} query
 * @returns {Object|null}
 */
export function resolveVoiceRef(query) {
    if (!query) return null;
    const active = getActiveVoices();
    return findVoiceInStore(getVoiceProfileStore(), query, { activeVoices: active.voices });
}

/**
 * 严格解析已配置可调用 TTS 的真实声线条目（不返回空壳或默认回退）。
 * 匹配顺序：
 *   1) voiceId 精确匹配真实声线 id 或 charId
 *   2) 当前激活角色对应的真实声线名称/别名
 *   3) 全库真实声线名称/别名
 * 若命中但未配置指定后端所需音色（如 Fish referenceId），返回 null。
 * @param {string|{voiceId?: string, name?: string}} speakerRef
 * @param {string} [provider='fish']
 * @returns {Object|null}
 */
export function resolveConfiguredVoiceForRef(speakerRef, provider = 'fish') {
    if (!speakerRef) return null;
    const store = getVoiceProfileStore();
    const allVoices = Array.isArray(store?.voices) ? store.voices : [];
    if (allVoices.length === 0) return null;

    let hit = null;
    const qId = typeof speakerRef === 'object'
        ? String(speakerRef.voiceId || speakerRef.id || '').trim()
        : '';

    if (qId) {
        hit = allVoices.find(v => v && (v.id === qId || String(v.charId || '').trim() === qId)) || null;
    }

    if (!hit) {
        const active = getActiveVoices();
        const activeIds = new Set(Array.isArray(active?.voices) ? active.voices.map(v => v?.id).filter(Boolean) : []);
        const realActiveVoices = allVoices.filter(v => v && activeIds.has(v.id));
        hit = findVoiceInStore(store, speakerRef, { activeVoices: realActiveVoices });
    }

    if (!hit || !isVoiceProfileConfigured(hit, provider)) {
        return null;
    }
    return hit;
}

// 模块加载即预取（不阻塞调用方；失败由 getVoiceProfileStoreError 暴露）
ready().catch(() => { /* 忽略 */ });

export default {
    ready,
    isVoiceProfileStoreLoaded,
    getVoiceProfileStoreError,
    isVoiceProfileStoreDirty,
    getVoiceProfileStoreSaveError,
    getVoiceProfileStore,
    getVoices,
    getVoiceById,
    getVoiceForCharacter,
    getBindings,
    registerActiveCharacterBridge,
    mutateVoiceProfileStore,
    saveVoiceProfileStoreNow,
    commitVoiceProfileStoreDocument,
    reloadVoiceProfileStore,
    upsertVoice,
    deleteVoice,
    setCardDefaultBinding,
    setChatOverrideBinding,
    getCurrentBindingContext,
    getActiveVoices,
    resolveVoiceRef,
    resolveConfiguredVoiceForRef,
};
