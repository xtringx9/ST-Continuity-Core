// src/singleton/characterStore.js
// 独立顶层核心角色库单例（user/files/ccore_characters_store.json）。
// 零跨库 import（不依赖 imageCharacterStore / voiceProfileStore）：
//   首次启动若文件不存在，直接通过 readRawDocument 读取旧 image-characters 与 voice-profiles 执行无损自动迁移，
//   完整保留既有 char_xxxx ID；声线 charId 回填项通过 consumePendingVoiceCharIdBackfills() 由启动入口执行。

import { getContext } from '../../../../../extensions.js';
import { readRawDocument, writeRawDocument } from '../shared/userFileBridge.js';
import { debugLog, errorLog, infoLog } from '../utils/logger.js';
import {
    createEmptyCoreCharacterStore,
    createCoreCharacterId,
    normalizeCoreCharacterStore,
    normalizeCoreCharacterEntry,
    normalizeCoreBindings,
    getActiveCoreCharactersFromStore,
    findCoreCharacterInStore,
    remapCoreCardBindingInBindings,
    deleteCoreCardBindingInBindings,
    migrateLegacyStoresToCoreCharacters,
} from '../services/character/coreCharacterModel.js';

export const CHARACTERS_SCOPE = 'characters';
export const CHARACTERS_EVENT = 'ccore:characters-changed';
export const CHARACTERS_SAVED_EVENT = 'ccore:characters-saved';

const LEGACY_IMAGE_CHARACTERS_SCOPE = 'image-characters';
const LEGACY_VOICE_PROFILES_SCOPE = 'voice-profiles';
const LOG_TAG = '[CharacterStore]';
const SAVE_DEBOUNCE_MS = 300;

let storeDoc = null;
let loaded = false;
let loadingPromise = null;
let loadError = null;
let dirty = false;
let saveTimer = null;
let savePromise = Promise.resolve();
let lastSaveError = null;
let pendingVoiceCharIdBackfills = [];

function emitChanged() {
    try { window.dispatchEvent(new CustomEvent(CHARACTERS_EVENT)); } catch { /* 忽略 */ }
    try { document.dispatchEvent(new CustomEvent(CHARACTERS_EVENT)); } catch { /* 忽略 */ }
}

function emitSaved() {
    try { window.dispatchEvent(new CustomEvent(CHARACTERS_SAVED_EVENT)); } catch { /* 忽略 */ }
    try { document.dispatchEvent(new CustomEvent(CHARACTERS_SAVED_EVENT)); } catch { /* 忽略 */ }
}

async function loadInternal() {
    try {
        const raw = await readRawDocument(CHARACTERS_SCOPE);
        if (raw !== null) {
            if (raw.characters !== undefined && !Array.isArray(raw.characters)) {
                throw new Error(`${LOG_TAG} 核心角色库文件结构无效（characters 非数组）`);
            }
            storeDoc = normalizeCoreCharacterStore(raw);
            loadError = null;
            debugLog(LOG_TAG, '已加载核心角色库', { characters: storeDoc.characters.length });
        } else {
            let rawImg = null;
            let rawVoice = null;
            try { rawImg = await readRawDocument(LEGACY_IMAGE_CHARACTERS_SCOPE); } catch (e) { debugLog(LOG_TAG, '迁移读取旧角色库失败', e); }
            try { rawVoice = await readRawDocument(LEGACY_VOICE_PROFILES_SCOPE); } catch (e) { debugLog(LOG_TAG, '迁移读取旧声线库失败', e); }

            if (rawImg || rawVoice) {
                const mig = migrateLegacyStoresToCoreCharacters({
                    imageCharStore: rawImg,
                    voiceProfileStore: rawVoice,
                });
                storeDoc = mig.store;
                pendingVoiceCharIdBackfills = mig.voiceCharIdBackfills;
                if (storeDoc.characters.length > 0) {
                    try {
                        await writeRawDocument(CHARACTERS_SCOPE, JSON.parse(JSON.stringify(storeDoc)));
                        infoLog(LOG_TAG, '已从旧库无损迁移核心角色库', {
                            total: storeDoc.characters.length,
                            fromImage: mig.migratedFromImage,
                            fromVoice: mig.migratedFromVoice,
                            backfills: pendingVoiceCharIdBackfills.length,
                        });
                    } catch (err) {
                        errorLog(`${LOG_TAG} 迁移落盘失败（内存已保留结果）:`, err);
                    }
                }
            } else {
                storeDoc = createEmptyCoreCharacterStore();
            }
            loadError = null;
        }
    } catch (err) {
        loadError = err;
        errorLog(`${LOG_TAG} 读取核心角色库失败（禁止保存以免覆盖已有数据）:`, err);
    } finally {
        loaded = true;
    }
    return storeDoc;
}

export function ready() {
    if (!loadingPromise) loadingPromise = loadInternal();
    return loadingPromise;
}

export function isCharacterStoreLoaded() {
    return loaded;
}

export function getCharacterStoreError() {
    return loadError;
}

export function getCharacterStore() {
    return storeDoc || createEmptyCoreCharacterStore();
}

export function getCoreCharacters() {
    return getCharacterStore().characters;
}

export function getCoreCharacterById(id) {
    if (!id) return null;
    return getCoreCharacters().find(c => c && c.id === id) || null;
}

export function findCoreCharacter(query, options = {}) {
    return findCoreCharacterInStore(getCharacterStore(), query, options);
}

export function getCoreBindings() {
    return getCharacterStore().bindings;
}

export function consumePendingVoiceCharIdBackfills() {
    const out = pendingVoiceCharIdBackfills;
    pendingVoiceCharIdBackfills = [];
    return out;
}

function schedulePersist() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        saveTimer = null;
        saveCharacterStoreNow().catch(() => { /* 错误已记录 */ });
    }, SAVE_DEBOUNCE_MS);
}

export function mutateCharacterStore(mutator) {
    if (loadError) throw loadError;
    if (!loaded || !storeDoc) throw new Error(`${LOG_TAG} 核心角色库尚未加载完成`);
    const result = mutator(storeDoc);
    storeDoc.updatedAt = Date.now();
    dirty = true;
    schedulePersist();
    emitChanged();
    return result;
}

export function saveCharacterStoreNow() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    if (loadError) return Promise.reject(loadError);
    if (!loaded || !storeDoc) return Promise.reject(new Error(`${LOG_TAG} 核心角色库尚未加载完成`));
    const snapshot = JSON.parse(JSON.stringify(storeDoc));
    dirty = false;
    const task = savePromise.then(async () => {
        try {
            await writeRawDocument(CHARACTERS_SCOPE, snapshot);
            lastSaveError = null;
            infoLog(LOG_TAG, '核心角色库已保存', { characters: snapshot.characters.length });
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

export function reloadCharacterStore() {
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

export function upsertCoreCharacter(charDraft) {
    return mutateCharacterStore((doc) => {
        const draftId = typeof charDraft?.id === 'string' ? charDraft.id.trim() : '';
        const prev = draftId ? (doc.characters.find(c => c && c.id === draftId) || null) : null;
        const mergedDraft = {
            ...(prev || {}),
            ...(charDraft || {}),
            id: draftId || createCoreCharacterId(),
            updatedAt: Date.now(),
        };
        const normalized = normalizeCoreCharacterEntry(mergedDraft);
        const idx = doc.characters.findIndex(c => c && c.id === normalized.id);
        if (idx >= 0) doc.characters[idx] = normalized;
        else doc.characters.push(normalized);
        return JSON.parse(JSON.stringify(normalized));
    });
}

export function deleteCoreCharacter(charId) {
    if (!charId) return false;
    return mutateCharacterStore((doc) => {
        const before = doc.characters.length;
        doc.characters = doc.characters.filter(c => c && c.id !== charId);
        if (doc.characters.length === before) return false;

        const cardDefaults = doc.bindings?.cardDefaults || {};
        for (const [k, arr] of Object.entries(cardDefaults)) {
            if (!Array.isArray(arr)) continue;
            const filtered = arr.filter(id => id !== charId);
            if (filtered.length > 0) cardDefaults[k] = filtered;
            else delete cardDefaults[k];
        }

        const chatOverrides = doc.bindings?.chatOverrides || {};
        for (const [k, arr] of Object.entries(chatOverrides)) {
            if (!Array.isArray(arr)) continue;
            chatOverrides[k] = arr.filter(id => id !== charId);
        }
        return true;
    });
}

export function setCoreCardDefaultBinding(cardKey, charIds) {
    const key = String(cardKey || '').trim();
    if (!key) return [];
    return mutateCharacterStore((doc) => {
        const validIds = new Set(doc.characters.map(c => c.id));
        const clean = [...new Set((Array.isArray(charIds) ? charIds : []).filter(id => validIds.has(id)))];
        doc.bindings ||= { cardDefaults: {}, chatOverrides: {} };
        doc.bindings.cardDefaults ||= {};
        if (clean.length > 0) doc.bindings.cardDefaults[key] = clean;
        else delete doc.bindings.cardDefaults[key];
        return [...clean];
    });
}

export function setCoreChatOverrideBinding(chatId, charIdsOrNull) {
    const key = String(chatId || '').trim();
    if (!key) return null;
    return mutateCharacterStore((doc) => {
        doc.bindings ||= { cardDefaults: {}, chatOverrides: {} };
        doc.bindings.chatOverrides ||= {};
        if (charIdsOrNull === null || charIdsOrNull === undefined) {
            delete doc.bindings.chatOverrides[key];
            return null;
        }
        const validIds = new Set(doc.characters.map(c => c.id));
        const clean = [...new Set((Array.isArray(charIdsOrNull) ? charIdsOrNull : []).filter(id => validIds.has(id)))];
        doc.bindings.chatOverrides[key] = clean;
        return [...clean];
    });
}

export function remapCoreCardBinding(oldCardKey, newCardKey, options = {}) {
    return mutateCharacterStore((doc) => {
        const res = remapCoreCardBindingInBindings(doc.bindings, oldCardKey, newCardKey, options);
        doc.bindings = res.bindings;
        return {
            movedCardDefault: res.movedCardDefault,
            movedChatOverrides: res.movedChatOverrides,
        };
    });
}

export function deleteCoreCardBinding(cardKey) {
    return mutateCharacterStore((doc) => {
        const res = deleteCoreCardBindingInBindings(doc.bindings, cardKey);
        doc.bindings = res.bindings;
        return {
            removedCardDefault: res.removedCardDefault,
            removedChatOverrides: res.removedChatOverrides,
        };
    });
}

/**
 * 单向镜像来自 imageCharacterStore 的角色身份变更（保留已有 npc kind）
 */
export function syncFromImageCharacter(imgChar) {
    if (!imgChar?.id || loadError || !loaded || !storeDoc) return null;
    const prev = getCoreCharacterById(imgChar.id);
    const kind = imgChar.kind === 'npc' ? 'npc' : (prev?.kind === 'npc' && imgChar.kind !== 'main' ? 'npc' : 'main');
    return upsertCoreCharacter({
        id: imgChar.id,
        name: imgChar.name,
        aliases: imgChar.aliases,
        group: imgChar.group,
        kind,
        avatarPath: imgChar.avatarPath || (Array.isArray(imgChar.avatarPaths) ? imgChar.avatarPaths[0] : ''),
    });
}

/**
 * 单向镜像来自 imageCharacterStore.commitImageCharacterStoreDocument 的整份文档（保留核心独有 NPC 角色）
 */
export function syncFromImageCharacterStoreDocument(imgStoreDoc) {
    if (!imgStoreDoc || loadError || !loaded || !storeDoc) return;
    mutateCharacterStore((doc) => {
        const imgChars = Array.isArray(imgStoreDoc.characters) ? imgStoreDoc.characters : [];
        const imgIdSet = new Set();
        for (const ch of imgChars) {
            if (!ch?.id) continue;
            imgIdSet.add(ch.id);
            const idx = doc.characters.findIndex(c => c && c.id === ch.id);
            const prev = idx >= 0 ? doc.characters[idx] : null;
            const norm = normalizeCoreCharacterEntry({
                id: ch.id,
                name: ch.name,
                aliases: ch.aliases,
                group: ch.group,
                kind: ch.kind === 'npc' ? 'npc' : (prev?.kind === 'npc' && ch.kind !== 'main' ? 'npc' : 'main'),
                avatarPath: ch.avatarPath || (Array.isArray(ch.avatarPaths) ? ch.avatarPaths[0] : ''),
                updatedAt: Date.now(),
            });
            if (idx >= 0) doc.characters[idx] = norm;
            else doc.characters.push(norm);
        }
        const validIds = new Set(doc.characters.map(c => c.id));
        const nextImgBindings = normalizeCoreBindings(imgStoreDoc.bindings, validIds);
        for (const [k, ids] of Object.entries(nextImgBindings.cardDefaults)) {
            const keepNpc = (doc.bindings?.cardDefaults?.[k] || []).filter(id => !imgIdSet.has(id) && validIds.has(id));
            doc.bindings.cardDefaults[k] = [...new Set([...ids, ...keepNpc])];
        }
        for (const [k, ids] of Object.entries(nextImgBindings.chatOverrides)) {
            const keepNpc = (doc.bindings?.chatOverrides?.[k] || []).filter(id => !imgIdSet.has(id) && validIds.has(id));
            doc.bindings.chatOverrides[k] = [...new Set([...ids, ...keepNpc])];
        }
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

export function getActiveCoreCharacters(contextOverride = null) {
    const context = contextOverride || getCurrentBindingContext();
    const res = getActiveCoreCharactersFromStore(getCharacterStore(), context);
    return {
        ...res,
        context,
    };
}

export function listKnownHostCards() {
    const out = [];
    const seen = new Set();
    try {
        const ctx = getContext();
        const chars = Array.isArray(ctx?.characters) ? ctx.characters : [];
        chars.forEach((c, idx) => {
            if (!c) return;
            const avatar = String(c.avatar || '').trim();
            const cardKey = String(avatar || c.name || '').trim();
            if (!cardKey || seen.has(cardKey)) return;
            seen.add(cardKey);
            out.push({
                cardKey,
                label: String(c.name || cardKey).trim(),
                avatar,
                charIndex: idx,
                isGroup: false,
            });
        });
        const groups = Array.isArray(ctx?.groups) ? ctx.groups : [];
        for (const g of groups) {
            if (!g || g.id === undefined || g.id === null) continue;
            const cardKey = `group:${g.id}`;
            if (seen.has(cardKey)) continue;
            seen.add(cardKey);
            out.push({
                cardKey,
                label: String(g.name || `群聊 (${g.id})`).trim(),
                avatar: '',
                charIndex: -1,
                isGroup: true,
            });
        }
    } catch {
        // 忽略上下文不可用
    }
    return out;
}

// 预加载
ready().catch(() => { /* 忽略 */ });

export default {
    ready,
    isCharacterStoreLoaded,
    getCharacterStoreError,
    getCharacterStore,
    getCoreCharacters,
    getCoreCharacterById,
    findCoreCharacter,
    getCoreBindings,
    getCurrentBindingContext,
    getActiveCoreCharacters,
    listKnownHostCards,
    mutateCharacterStore,
    saveCharacterStoreNow,
    reloadCharacterStore,
    upsertCoreCharacter,
    deleteCoreCharacter,
    setCoreCardDefaultBinding,
    setCoreChatOverrideBinding,
    remapCoreCardBinding,
    deleteCoreCardBinding,
    syncFromImageCharacter,
    syncFromImageCharacterStoreDocument,
    consumePendingVoiceCharIdBackfills,
};
