// src/features/image-studio/ImageCharacters.js
// 文生图工作台「角色库」Tab：分组角色列表 + 角色卡/聊天激活勾选 + 绑定管理与重映射 + 头像上传 + 分组字段与 defaultOverrides 编辑 + 实时预览。

import {
    IMAGE_CHARACTERS_EVENT,
    ready as storeReady,
    isImageCharacterStoreLoaded,
    getImageCharacterStoreError,
    getImageCharacterStore,
    getCurrentBindingContext,
    getActiveCharacters,
    upsertCharacter,
    deleteCharacter,
    replaceFields,
    setCardDefaultBinding,
    setChatOverrideBinding,
    listKnownHostCards,
    remapCardBinding,
    deleteCardBinding,
    reloadImageCharacterStore,
    saveImageCharacterStoreNow,
} from '../../singleton/imageCharacterStore.js';
import characterStore, { CHARACTERS_EVENT } from '../../singleton/characterStore.js';
import { resolveImageEffectivePresetId } from '../../services/image/presetResolver.js';
import { setIndexedImageAssetMeta } from '../../singleton/imageIndexStore.js';
import {
    IMAGE_OUTFITS_EVENT,
    ready as outfitStoreReady,
    isImageOutfitStoreLoaded,
    getImageOutfitStore,
    getImageOutfitStoreError,
    getActiveOutfits,
    upsertOutfit,
    saveImageOutfitStoreNow,
    getOutfitBindings,
    setOutfitCardDefaultBinding,
} from '../../singleton/imageOutfitStore.js';
import {
    createOutfitId,
    normalizeOutfitEntry,
    listOutfitGroups,
} from '../../services/image/imageOutfitModel.js';
import {
    FIELD_GROUPS,
    FIELD_GROUP_LABELS,
    DIM_OPTIONS,
    createCharacterId,
    normalizeCharacterEntry,
    resolveActiveCharacterIds,
    listCharacterGroups,
    inspectBindingsAgainstCards,
    wouldCreateInheritanceCycle,
    resolveEffectiveCharacter,
    findOrphanAvatarPaths,
} from '../../services/image/imageCharacterModel.js';
import {
    buildCharLibDirectory,
    buildCharLibEntry,
    buildOutfitLibDirectory,
    resolveCharacterEntryCore,
} from '../../services/image/characterResolverCore.js';
import {
    IMAGE_FOLDERS,
    generateImageId,
    uploadImage,
    deleteImage,
    toFetchUrl,
} from '../../shared/imageBridge.js';
import { openFieldManagerDialog } from './ImageCharacterFieldManager.js';
import { openCharacterAvatarGenerator } from './CharacterAvatarGenerator.js';
import { openCharacterAiAssistant } from './CharacterAiAssistant.js';
import { getAvatarThumbUrl } from '../../shared/characterBridge.js';
import { openSharedLightbox } from './ImageManager.js';
import { fetchChatListForCharacter } from '../../core/foreignChatData.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';
import { errorLog } from '../../utils/logger.js';
import configManager from '../../singleton/configManager.js';
import { resolveEffectiveVoiceTargetLanguage } from '../../config/voiceConfigTemplate.js';
import voiceProfileStore, { VOICE_PROFILES_EVENT } from '../../singleton/voiceProfileStore.js';
import voiceIndexStore from '../../singleton/voiceIndexStore.js';
import {
    createVoiceId,
    normalizeVoiceEntry,
    formatVoiceLibCatalog,
    resolveVoicesFromActiveCharacters,
} from '../../services/voice/voiceProfileModel.js';
import { synthesizeAndSaveVoice } from '../../services/voice/voiceProvider.js';
import { toAudioFetchUrl, deleteAudio } from '../../shared/audioBridge.js';

const AVATAR_MAX_EDGE = 512;
const AVATAR_QUALITY = 0.86;
const MAX_RAW_AVATAR_BYTES = 16 * 1024 * 1024;
const UNGROUPED_KEY = '__UNGROUPED__';
const GLOBAL_SCOPE_KEY = '__GLOBAL__';
const CARD_ASIDE_COLLAPSED_KEY = 'ccore_img_char_card_aside_collapsed';
const SUB_ASIDE_OPEN_KEY = 'ccore_img_char_sub_aside_open';
const FILTER_KIND_KEY = 'ccore_img_char_filter_kind';

function loadFilterKindPref() {
    try {
        const raw = localStorage.getItem(FILTER_KIND_KEY);
        if (raw === 'main' || raw === 'npc' || raw === 'all') return raw;
    } catch { /* ignore */ }
    return 'all';
}

function saveFilterKindPref(val) {
    try {
        const norm = (val === 'main' || val === 'npc') ? val : 'all';
        localStorage.setItem(FILTER_KIND_KEY, norm);
    } catch { /* ignore */ }
}

function hasCharacterAppearance(ch) {
    if (!ch || typeof ch !== 'object') return false;
    if (String(ch.extendsCharId || '').trim()) return true;
    const fields = ch.fields && typeof ch.fields === 'object' ? ch.fields : {};
    return Object.values(fields).some(v => String(v ?? '').trim().length > 0);
}

function hasVoiceBackendConfig(v) {
    if (!v || typeof v !== 'object') return false;
    if (String(v.fish?.referenceId || '').trim()) return true;
    if (String(v.gptsovits?.defaultRef?.refAudioPath || '').trim()) return true;
    const emoRefs = v.gptsovits?.emotionRefs;
    return Boolean(emoRefs && typeof emoRefs === 'object' && Object.keys(emoRefs).length > 0);
}

function loadBoolPref(key, fallback) {
    try {
        const raw = localStorage.getItem(key);
        if (raw === '1' || raw === 'true') return true;
        if (raw === '0' || raw === 'false') return false;
    } catch { /* ignore */ }
    return fallback;
}

function saveBoolPref(key, val) {
    try {
        localStorage.setItem(key, val ? '1' : '0');
    } catch { /* ignore */ }
}

let doc = null;
let boundDoc = null;
let windowListenersBound = false;
let searchTerm = '';
let hostSearchTerm = '';
let selectedHostScope = '';
let selectedChatFile = '';
let selectedCharId = '';
let filterMode = 'all'; // 'all' | 'active'
let filterKind = loadFilterKindPref(); // 'all' | 'main' | 'npc'
let filterGroup = ''; // '' | UNGROUPED_KEY | groupName
let cardAsideCollapsed = loadBoolPref(CARD_ASIDE_COLLAPSED_KEY, false);
let subAsideOpen = loadBoolPref(SUB_ASIDE_OPEN_KEY, true);
const collapsedGroups = new Set();
const chatListCache = new Map();
const chatListLoading = new Set();

let draftChar = null;
const draftMap = new Map();
const baselineMap = new Map();
const draftUploadedAvatarPathsById = new Map();
let activeCharDetailTab = 'appearance'; // 'appearance' | 'voice'
const voiceDraftMap = new Map();
const voiceBaselineMap = new Map();
const voicePreviewAudioByChar = new Map();
function getPreviewPath(charId) {
    return charId ? (voicePreviewAudioByChar.get(charId) || '') : '';
}
function setPreviewPath(charId, path) {
    if (!charId) return;
    if (path) voicePreviewAudioByChar.set(charId, path);
    else voicePreviewAudioByChar.delete(charId);
}
let previewDims = { view: 'front', head: 'on', upper: 'sfw', lower: 'sfw' };
let previewOutfitOverride = ''; // '' = 跟随默认 | 'none' | outfitId

/**
 * 切换角色库详情子 tab（'appearance' | 'voice'），供外部入口直达声线配置页
 * @param {'appearance'|'voice'} tab
 */
export function setImageCharacterDetailTab(tab) {
    activeCharDetailTab = tab === 'voice' ? 'voice' : 'appearance';
    if (doc && draftChar) {
        renderCharacterDetail();
    }
}

function buildVoiceDraftFromEntry(existing, charObj) {
    const base = existing && typeof existing === 'object' ? existing : {};
    return {
        id: String(base.id || '').trim(),
        charId: String(charObj?.id || base.charId || '').trim(),
        name: String(charObj?.name || base.name || '').trim(),
        nameReading: String(base.nameReading || '').trim(),
        enabled: existing ? (existing.enabled !== false && hasVoiceBackendConfig(existing)) : false,
        aliases: Array.isArray(charObj?.aliases) ? [...charObj.aliases] : (Array.isArray(base.aliases) ? [...base.aliases] : []),
        avatarPath: String(base.avatarPath || charObj?.avatarPath || '').trim(),
        hint: String(base.hint || '').trim(),
        fish: {
            referenceId: String(base.fish?.referenceId || '').trim(),
            modelOverride: String(base.fish?.modelOverride || '').trim(),
            speed: Number.isFinite(Number(base.fish?.speed)) ? Math.max(0.5, Math.min(2.0, Math.round(Number(base.fish.speed) * 100) / 100)) : 1.0,
        },
        gptsovits: {
            defaultRef: {
                refAudioPath: String(base.gptsovits?.defaultRef?.refAudioPath || '').trim(),
                promptText: String(base.gptsovits?.defaultRef?.promptText || '').trim(),
                promptLang: String(base.gptsovits?.defaultRef?.promptLang || 'zh').trim() || 'zh',
            },
            emotionRefs: base.gptsovits?.emotionRefs && typeof base.gptsovits.emotionRefs === 'object'
                ? JSON.parse(JSON.stringify(base.gptsovits.emotionRefs))
                : {},
        },
    };
}

function ensureVoiceDraftForChar(charObj) {
    if (!charObj?.id) return null;
    if (voiceDraftMap.has(charObj.id)) {
        return voiceDraftMap.get(charObj.id);
    }
    const existing = voiceProfileStore.getVoiceForCharacter(charObj);
    const draft = buildVoiceDraftFromEntry(existing, charObj);
    voiceDraftMap.set(charObj.id, draft);
    voiceBaselineMap.set(charObj.id, JSON.stringify(draft));
    return draft;
}

function isVoiceDraftDirty(charId) {
    if (!charId || !voiceDraftMap.has(charId)) return false;
    const draft = voiceDraftMap.get(charId);
    const baseline = voiceBaselineMap.get(charId);
    if (!draft || baseline === undefined) return false;
    return JSON.stringify(draft) !== baseline;
}

function isCharOnlyDirty(charId) {
    if (!charId || !draftMap.has(charId)) return false;
    const draft = draftMap.get(charId);
    const baseline = baselineMap.get(charId);
    if (!draft || !baseline) return false;
    return JSON.stringify(normalizeCharacterEntry(draft)) !== baseline;
}

function hasConfiguredVoiceRef(charObj) {
    if (!charObj?.id) return false;
    if (voiceDraftMap.has(charObj.id)) {
        return Boolean(String(voiceDraftMap.get(charObj.id)?.fish?.referenceId || '').trim());
    }
    const existing = voiceProfileStore.getVoiceForCharacter(charObj);
    return Boolean(String(existing?.fish?.referenceId || '').trim());
}

function addDraftUploadedPath(charId, path) {
    if (!charId || !path) return;
    let set = draftUploadedAvatarPathsById.get(charId);
    if (!set) {
        set = new Set();
        draftUploadedAvatarPathsById.set(charId, set);
    }
    set.add(path);
}

function getDraftUploadedPaths(charId) {
    const set = draftUploadedAvatarPathsById.get(charId);
    return set ? [...set] : [];
}

function getAllDraftUploadedPaths() {
    const out = [];
    for (const set of draftUploadedAvatarPathsById.values()) {
        out.push(...set);
    }
    return out;
}

function collectCharacterAvatarPaths(ch) {
    if (!ch || typeof ch !== 'object') return [];
    const out = [];
    if (ch.avatarPath) out.push(ch.avatarPath);
    if (Array.isArray(ch.avatarPaths)) out.push(...ch.avatarPaths);
    return out;
}

async function cleanupOrphanAvatars(candidatePaths) {
    const store = getImageCharacterStore();
    const keepChars = [...(store.characters || []), ...draftMap.values()];
    const orphans = findOrphanAvatarPaths(candidatePaths, keepChars);
    for (const orphanPath of orphans) {
        await deleteImage(orphanPath).catch((err) => {
            errorLog('[ImageCharacters] 清理孤立头像失败:', orphanPath, err);
        });
    }
}

function $(id) {
    return doc ? doc.getElementById(id) : null;
}

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatWhenBadge(when) {
    const parts = [];
    const viewMap = { front: '正', side: '侧', back: '背' };
    const headMap = { on: '入镜', off: '未入镜' };
    const stateMap = { sfw: '日常', nsfw: '隐私', none: '无' };
    if (Array.isArray(when?.view) && when.view.length > 0) {
        parts.push(`视角:${when.view.map(v => viewMap[v] || v).join('/')}`);
    }
    if (Array.isArray(when?.head) && when.head.length > 0) {
        parts.push(`头:${when.head.map(v => headMap[v] || v).join('/')}`);
    }
    if (Array.isArray(when?.upper) && when.upper.length > 0) {
        parts.push(`上:${when.upper.map(v => stateMap[v] || v).join('/')}`);
    }
    if (Array.isArray(when?.lower) && when.lower.length > 0) {
        parts.push(`下:${when.lower.map(v => stateMap[v] || v).join('/')}`);
    }
    return parts.length > 0 ? parts.join(' · ') : '通用';
}

function cloneCharDraft(ch) {
    const norm = normalizeCharacterEntry(JSON.parse(JSON.stringify(ch || {})));
    if (!hasCharacterAppearance(norm)) {
        norm.imageEnabled = false;
    }
    return norm;
}

function isItemDirty(charId) {
    return isCharOnlyDirty(charId) || isVoiceDraftDirty(charId);
}

function getDirtyIds() {
    const ids = new Set();
    for (const id of draftMap.keys()) {
        if (isCharOnlyDirty(id)) ids.add(id);
    }
    for (const id of voiceDraftMap.keys()) {
        if (isVoiceDraftDirty(id)) ids.add(id);
    }
    return [...ids];
}

function isDraftDirty() {
    return getDirtyIds().length > 0;
}

function getMergedCharacters() {
    const imgChars = getImageCharacterStore().characters || [];
    const coreReady = characterStore.isCharacterStoreLoaded() && !characterStore.getCharacterStoreError();
    const coreChars = coreReady ? characterStore.getCoreCharacters() : [];
    const coreById = new Map(coreChars.map(c => [c.id, c]));
    const merged = [];
    const seen = new Set();
    for (const ch of imgChars) {
        if (!ch?.id) continue;
        seen.add(ch.id);
        const coreMeta = coreById.get(ch.id);
        const raw = draftMap.has(ch.id)
            ? draftMap.get(ch.id)
            : (coreMeta && ch.kind !== coreMeta.kind ? { ...ch, kind: coreMeta.kind } : ch);
        merged.push(normalizeCharacterEntry(raw));
    }
    for (const coreCh of coreChars) {
        if (!coreCh?.id || seen.has(coreCh.id)) continue;
        seen.add(coreCh.id);
        const raw = draftMap.has(coreCh.id)
            ? draftMap.get(coreCh.id)
            : {
                id: coreCh.id,
                name: coreCh.name,
                aliases: coreCh.aliases,
                group: coreCh.group,
                kind: coreCh.kind || 'npc',
                avatarPath: coreCh.avatarPath || '',
                avatarPaths: coreCh.avatarPath ? [coreCh.avatarPath] : [],
                imageEnabled: false,
                fields: {},
                defaultOverrides: {},
            };
        merged.push(normalizeCharacterEntry(raw));
    }
    for (const [id, draft] of draftMap.entries()) {
        if (!seen.has(id) && draft) {
            merged.push(normalizeCharacterEntry(draft));
        }
    }
    return merged;
}

function syncActiveListItemDom() {
    if (!selectedCharId) return;
    const listEl = $('np-char-list');
    if (!listEl) return;
    const row = [...listEl.querySelectorAll('.np-char-list-item')].find(
        el => el.dataset.charId === selectedCharId,
    );
    if (!row) return;
    row.classList.toggle('is-dirty', isItemDirty(selectedCharId));
    const nameEl = row.querySelector('.module-item-name');
    if (nameEl && draftChar) {
        const nextName = draftChar.name || '未命名角色';
        if (nameEl.textContent !== nextName) nameEl.textContent = nextName;
    }
}

function updateSaveButtonState() {
    const saveBtn = $('np-char-save');
    if (saveBtn) {
        const hasErr = Boolean(getImageCharacterStoreError());
        const dirtyCount = hasErr ? 0 : getDirtyIds().length;
        const dirty = dirtyCount > 0;
        saveBtn.disabled = !dirty;
        saveBtn.classList.toggle('btn-primary', dirty);
        saveBtn.classList.toggle('btn-secondary', !dirty);
        if (saveBtn.dataset.saving !== 'true') {
            saveBtn.textContent = dirtyCount > 1 ? `保存 (${dirtyCount})` : '保存';
        }
    }
    syncActiveListItemDom();
}

function updateBindingsButtonBadge() {
    const btn = $('np-char-bindings-btn');
    if (!btn) return;
    const store = getImageCharacterStore();
    const inspected = inspectBindingsAgainstCards(store.bindings, listKnownHostCards());
    const danglingCount = inspected.filter(item => !item.exists).length;
    btn.textContent = danglingCount > 0 ? `绑定管理 (${danglingCount} 悬空)` : '绑定管理';
    btn.classList.toggle('has-dangling', danglingCount > 0);
}

function showSavedFeedback() {
    const btn = $('np-char-save');
    if (!btn || btn.dataset.saving === 'true') return;
    btn.dataset.saving = 'true';
    btn.textContent = '✔ 已保存';
    btn.classList.add('saved');
    setTimeout(() => {
        btn.dataset.saving = 'false';
        btn.classList.remove('saved');
        updateSaveButtonState();
    }, 1000);
}

function compressAvatarFile(file) {
    return new Promise((resolve) => {
        if (!file || !file.type || !file.type.startsWith('image/')) return resolve(null);
        const reader = new FileReader();
        reader.onload = () => {
            const img = new Image();
            img.onload = () => {
                try {
                    const scale = Math.min(1, AVATAR_MAX_EDGE / Math.max(img.width, img.height));
                    const w = Math.max(1, Math.round(img.width * scale));
                    const h = Math.max(1, Math.round(img.height * scale));
                    const canvas = doc.createElement('canvas');
                    canvas.width = w;
                    canvas.height = h;
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#ffffff';
                    ctx.fillRect(0, 0, w, h);
                    ctx.drawImage(img, 0, 0, w, h);
                    canvas.toBlob((blob) => {
                        if (!blob) return resolve(null);
                        const fr = new FileReader();
                        fr.onload = () => {
                            const dataUrl = String(fr.result || '');
                            const comma = dataUrl.indexOf(',');
                            resolve(comma >= 0 ? dataUrl.slice(comma + 1) : null);
                        };
                        fr.onerror = () => resolve(null);
                        fr.readAsDataURL(blob);
                    }, 'image/jpeg', AVATAR_QUALITY);
                } catch (e) {
                    errorLog('[ImageCharacters] 头像压缩失败:', e);
                    resolve(null);
                }
            };
            img.onerror = () => resolve(null);
            img.src = String(reader.result || '');
        };
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
    });
}

function getBindingEditingState() {
    const imgStore = getImageCharacterStore();
    const useCore = characterStore.isCharacterStoreLoaded() && !characterStore.getCharacterStoreError();
    const bindingStore = useCore ? characterStore.getCharacterStore() : imgStore;
    const store = imgStore;
    const liveCtx = getCurrentBindingContext();
    const knownCards = listKnownHostCards();

    if (!selectedHostScope) {
        selectedHostScope = liveCtx.cardKey || GLOBAL_SCOPE_KEY;
        selectedChatFile = '';
    }

    const isGlobal = selectedHostScope === GLOBAL_SCOPE_KEY;
    const cardKey = isGlobal ? '' : selectedHostScope;
    const matchedCard = cardKey ? (knownCards.find(c => c.cardKey === cardKey) || null) : null;
    const cardLabel = isGlobal
        ? '全局角色库'
        : (matchedCard?.label || (cardKey === liveCtx.cardKey ? liveCtx.cardLabel : '') || cardKey);

    const chatFile = (!isGlobal && selectedChatFile) ? selectedChatFile : '';
    const chatId = (!isGlobal && chatFile) ? `${cardKey}::${chatFile}` : '';
    const chatLabel = chatFile;

    const targetCtx = isGlobal
        ? liveCtx
        : { cardKey, cardLabel, chatId, chatFile, chatLabel };
    const active = useCore
        ? characterStore.getActiveCoreCharacters(targetCtx)
        : resolveActiveCharacterIds(bindingStore, targetCtx);

    const chatOverrideExists = !isGlobal
        && Boolean(chatId)
        && Boolean(bindingStore.bindings?.chatOverrides)
        && Object.prototype.hasOwnProperty.call(bindingStore.bindings.chatOverrides, chatId);

    const editingIds = isGlobal
        ? []
        : (chatId
            ? (chatOverrideExists
                ? [...(bindingStore.bindings.chatOverrides[chatId] || [])]
                : [...active.charIds])
            : (Array.isArray(bindingStore.bindings?.cardDefaults?.[cardKey])
                ? [...bindingStore.bindings.cardDefaults[cardKey]]
                : []));

    return {
        store,
        isGlobal,
        ctx: targetCtx,
        liveCtx,
        knownCards,
        matchedCard,
        active,
        hasChat: !isGlobal && Boolean(chatId),
        hasCard: !isGlobal && Boolean(cardKey),
        chatOverrideExists,
        editingIds,
    };
}

function syncAsideLayoutState() {
    const splitEl = $('np-char-split');
    const cardToggleBtn = $('np-char-card-aside-toggle');
    const subAsideEl = $('np-char-sub-aside');
    const subToggleBtn = $('np-char-sub-aside-toggle');

    if (splitEl) {
        splitEl.classList.toggle('aside-collapsed', cardAsideCollapsed);
    }
    if (cardToggleBtn) {
        cardToggleBtn.textContent = cardAsideCollapsed ? '❯' : '❮';
        cardToggleBtn.title = cardAsideCollapsed ? '展开角色卡栏' : '收起角色卡栏';
    }
    if (subAsideEl) {
        subAsideEl.hidden = !subAsideOpen;
    }
    if (subToggleBtn) {
        subToggleBtn.textContent = '角色列表';
        subToggleBtn.classList.toggle('active', subAsideOpen);
        subToggleBtn.title = subAsideOpen ? '收起生图角色列表' : '展开生图角色列表';
    }
}

function getCardBindingStats(store, cardKey) {
    const cardDefaultCount = Array.isArray(store.bindings?.cardDefaults?.[cardKey])
        ? store.bindings.cardDefaults[cardKey].length
        : 0;
    const prefix = `${cardKey}::`;
    let overrideCount = 0;
    for (const k of Object.keys(store.bindings?.chatOverrides || {})) {
        if (k.startsWith(prefix)) overrideCount += 1;
    }
    return { cardDefaultCount, overrideCount };
}

function renderHostCardTree() {
    const listEl = $('np-char-host-list');
    if (!listEl) return;

    const { store, isGlobal, liveCtx, knownCards } = getBindingEditingState();
    const inspected = inspectBindingsAgainstCards(store.bindings, knownCards);
    const danglingList = inspected.filter(it => !it.exists);
    const kw = hostSearchTerm.trim().toLowerCase();

    listEl.innerHTML = '';

    // 1. 顶部固定特殊项：「全局」
    const globalItem = doc.createElement('div');
    globalItem.className = 'binding-tree-char';
    const globalRow = doc.createElement('div');
    globalRow.className = `binding-tree-row${isGlobal ? ' active' : ''}`;
    globalRow.title = '浏览并管理角色库中的全部生图角色（跨角色卡通用）';
    globalRow.innerHTML = `
        <span class="binding-tree-avatar">🌐</span>
        <span class="binding-tree-name">全局</span>
        <span class="np-char-host-count">${store.characters.length}</span>
    `;
    globalRow.addEventListener('click', () => {
        selectedHostScope = GLOBAL_SCOPE_KEY;
        selectedChatFile = '';
        if (filterMode === 'active') filterMode = 'all';
        doc.body.classList.add('mobile-view-detail-characters');
        renderHostCardTree();
        renderScopeHeader();
        renderFilterBar();
        renderCharacterList();
    });
    globalItem.appendChild(globalRow);
    listEl.appendChild(globalItem);

    // 2. ST 角色卡与群聊列表（当前聊天对应角色卡置顶）
    const sortedKnown = [...knownCards].sort((a, b) => {
        const aCur = a.cardKey === liveCtx.cardKey ? 0 : 1;
        const bCur = b.cardKey === liveCtx.cardKey ? 0 : 1;
        if (aCur !== bCur) return aCur - bCur;
        if (a.isGroup !== b.isGroup) return a.isGroup ? 1 : -1;
        return 0;
    });

    const filteredKnown = sortedKnown.filter((c) => {
        if (!kw) return true;
        return String(c.label || '').toLowerCase().includes(kw) || String(c.cardKey || '').toLowerCase().includes(kw);
    });

    const filteredDangling = danglingList.filter((d) => {
        if (!kw) return true;
        return String(d.label || '').toLowerCase().includes(kw) || String(d.cardKey || '').toLowerCase().includes(kw);
    });

    if (filteredKnown.length > 0) {
        const sec = doc.createElement('div');
        sec.className = 'np-char-host-section-label';
        sec.textContent = `角色卡 / 群聊 (${filteredKnown.length})`;
        listEl.appendChild(sec);
    }

    const createCardRow = (card, missing = false) => {
        const item = doc.createElement('div');
        item.className = 'binding-tree-char';
        const isActive = !isGlobal && selectedHostScope === card.cardKey;
        const row = doc.createElement('div');
        row.className = `binding-tree-row${isActive ? ' active' : ''}`;
        row.title = missing ? `${card.label}（原角色卡已改名或不存在：${card.cardKey}）` : card.label;

        const avatarEl = doc.createElement(card.avatar && !missing ? 'img' : 'span');
        avatarEl.className = 'binding-tree-avatar';
        if (card.avatar && !missing) {
            avatarEl.src = getAvatarThumbUrl(card.avatar);
            avatarEl.alt = '';
            avatarEl.addEventListener('error', () => {
                const ph = doc.createElement('span');
                ph.className = 'binding-tree-avatar';
                ph.textContent = (card.label || '?').slice(0, 1);
                avatarEl.replaceWith(ph);
            }, { once: true });
        } else {
            avatarEl.textContent = card.isGroup ? '群' : (card.label || '?').slice(0, 1);
        }

        const nameEl = doc.createElement('span');
        nameEl.className = 'binding-tree-name';
        nameEl.textContent = card.label || card.cardKey;

        row.append(avatarEl, nameEl);

        if (card.cardKey === liveCtx.cardKey) {
            const dot = doc.createElement('span');
            dot.className = 'binding-tree-current';
            dot.title = '当前正在使用的角色卡';
            dot.textContent = '●';
            row.appendChild(dot);
        }

        if (missing) {
            const miss = doc.createElement('span');
            miss.className = 'binding-tree-missing';
            miss.title = '原角色卡已失联，可在右上「绑定管理」重映射';
            miss.textContent = '!';
            row.appendChild(miss);
        }

        const stats = getCardBindingStats(store, card.cardKey);
        if (stats.cardDefaultCount > 0 || stats.overrideCount > 0) {
            const cnt = doc.createElement('span');
            cnt.className = 'np-char-host-count';
            cnt.textContent = stats.overrideCount > 0
                ? `${stats.cardDefaultCount}+${stats.overrideCount}`
                : String(stats.cardDefaultCount);
            cnt.title = `默认激活 ${stats.cardDefaultCount} 人 · 聊天覆盖 ${stats.overrideCount} 条`;
            row.appendChild(cnt);
        }

        row.addEventListener('click', () => {
            selectedHostScope = card.cardKey;
            selectedChatFile = '';
            doc.body.classList.add('mobile-view-detail-characters');
            renderHostCardTree();
            renderScopeHeader();
            renderFilterBar();
            renderCharacterList();
        });

        item.appendChild(row);
        return item;
    };

    for (const card of filteredKnown) {
        listEl.appendChild(createCardRow(card, false));
    }

    if (filteredDangling.length > 0) {
        const sec = doc.createElement('div');
        sec.className = 'np-char-host-section-label';
        sec.textContent = `已失联绑定 (${filteredDangling.length})`;
        listEl.appendChild(sec);
        for (const d of filteredDangling) {
            listEl.appendChild(createCardRow({ cardKey: d.cardKey, label: d.label, isGroup: d.isGroup, avatar: '' }, true));
        }
    }

    if (filteredKnown.length === 0 && filteredDangling.length === 0 && kw) {
        const empty = doc.createElement('div');
        empty.className = 'np-char-list-empty';
        empty.textContent = '没有匹配的角色卡';
        listEl.appendChild(empty);
    }
}

function buildKnownChatOptionsForCard(store, cardKey, liveCtx) {
    const names = [];
    const seen = new Set();
    const pushName = (name) => {
        const clean = String(name || '').trim();
        if (!clean || seen.has(clean)) return;
        seen.add(clean);
        names.push(clean);
    };

    if (liveCtx.cardKey === cardKey && liveCtx.chatFile) {
        pushName(liveCtx.chatFile);
    }
    const cached = chatListCache.get(cardKey);
    if (Array.isArray(cached)) {
        for (const item of cached) pushName(item?.name);
    }
    const prefix = `${cardKey}::`;
    for (const k of Object.keys(store.bindings?.chatOverrides || {})) {
        if (k.startsWith(prefix)) {
            pushName(k.slice(prefix.length));
        }
    }
    return names;
}

async function ensureChatsLoadedForCard(card) {
    if (!card || card.isGroup || !card.cardKey || !card.label) return;
    if (chatListCache.has(card.cardKey) || chatListLoading.has(card.cardKey)) return;
    chatListLoading.add(card.cardKey);
    try {
        const list = await fetchChatListForCharacter(card.label);
        chatListCache.set(card.cardKey, Array.isArray(list) ? list : []);
    } catch {
        chatListCache.set(card.cardKey, []);
    } finally {
        chatListLoading.delete(card.cardKey);
        if (doc && selectedHostScope === card.cardKey) {
            renderScopeHeader();
        }
    }
}

function renderScopeHeader() {
    syncAsideLayoutState();
    const labelEl = $('np-char-scope-label');
    const chatSel = $('np-char-chat-select');
    const clearBtn = $('np-char-clear-chat-override');
    const pillEl = $('np-char-active-pill');
    const langSel = $('np-char-voice-lang-select');
    if (!labelEl || !chatSel || !pillEl) return;

    const { store, isGlobal, ctx, liveCtx, matchedCard, active, chatOverrideExists, editingIds } = getBindingEditingState();

    if (isGlobal) {
        labelEl.textContent = '全局角色库';
        labelEl.title = '全局角色库';
        chatSel.hidden = true;
        if (langSel) langSel.hidden = true;
        if (clearBtn) clearBtn.hidden = true;
        pillEl.textContent = `全库 ${store.characters.length} 人`;
        return;
    }

    labelEl.textContent = ctx.cardLabel || ctx.cardKey;
    labelEl.title = `${ctx.cardLabel} (${ctx.cardKey})`;
    chatSel.hidden = false;

    const chatNames = buildKnownChatOptionsForCard(store, ctx.cardKey, liveCtx);
    const overrides = store.bindings?.chatOverrides || {};
    chatSel.innerHTML = '';

    const defaultOpt = doc.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = '角色卡默认（所有新聊天继承）';
    chatSel.appendChild(defaultOpt);

    for (const cName of chatNames) {
        const opt = doc.createElement('option');
        opt.value = cName;
        const cid = `${ctx.cardKey}::${cName}`;
        const hasOv = Object.prototype.hasOwnProperty.call(overrides, cid);
        const isLive = liveCtx.cardKey === ctx.cardKey && liveCtx.chatFile === cName;
        const tags = [];
        if (isLive) tags.push('当前');
        if (hasOv) tags.push(`已覆写 ${overrides[cid].length}人`);
        opt.textContent = tags.length > 0 ? `${cName} (${tags.join(' · ')})` : cName;
        chatSel.appendChild(opt);
    }

    if (selectedChatFile && !chatNames.includes(selectedChatFile)) {
        const ghost = doc.createElement('option');
        ghost.value = selectedChatFile;
        ghost.textContent = selectedChatFile;
        chatSel.appendChild(ghost);
    }
    chatSel.value = selectedChatFile || '';

    if (clearBtn) {
        clearBtn.hidden = !(ctx.chatId && chatOverrideExists);
    }

    if (langSel) {
        const showLang = Boolean(ctx.cardKey && configManager.isVoiceEnabled());
        langSel.hidden = !showLang;
        if (showLang) {
            const voiceCfg = configManager.getVoiceConfig();
            const cardMap = voiceCfg?.prompt?.cardTargetLanguages || {};
            const ownVal = Object.prototype.hasOwnProperty.call(cardMap, ctx.cardKey) ? cardMap[ctx.cardKey] : '';
            const globalVal = voiceCfg?.prompt?.targetLanguage || 'same';
            const langName = { same: '跟随原文', zh: '中文', ja: '日语', en: '英语' };
            langSel.innerHTML = [
                `<option value="">配音语种：跟随全局（${langName[globalVal] || globalVal}）</option>`,
                `<option value="same">配音语种：跟随原文</option>`,
                `<option value="zh">配音语种：中文 (zh)</option>`,
                `<option value="ja">配音语种：日语 (ja)</option>`,
                `<option value="en">配音语种：英语 (en)</option>`,
            ].join('');
            langSel.value = ownVal || '';
        }
    }

    if (ctx.chatId) {
        pillEl.textContent = chatOverrideExists
            ? `${active.charIds.length} 人激活 · 聊天覆写`
            : `${active.charIds.length} 人激活 · 继承卡默认`;
    } else {
        pillEl.textContent = `${editingIds.length} 人 · 卡默认`;
    }

    if (matchedCard && !matchedCard.isGroup && !chatListCache.has(matchedCard.cardKey)) {
        ensureChatsLoadedForCard(matchedCard);
    }
}

function renderStoreErrorBanner() {
    const banner = $('np-char-error-banner');
    if (!banner) return;
    const err = getImageCharacterStoreError();
    const newBtn = $('np-char-new');
    const fieldsBtn = $('np-char-fields-btn');
    const bindingsBtn = $('np-char-bindings-btn');

    if (!err) {
        banner.style.display = 'none';
        banner.innerHTML = '';
        if (newBtn) newBtn.disabled = false;
        if (fieldsBtn) fieldsBtn.disabled = false;
        if (bindingsBtn) bindingsBtn.disabled = false;
        return;
    }

    if (newBtn) newBtn.disabled = true;
    if (fieldsBtn) fieldsBtn.disabled = true;
    if (bindingsBtn) bindingsBtn.disabled = true;

    banner.style.display = 'flex';
    banner.innerHTML = `
        <span>⚠ 角色库文件读取失败，已锁定写入以防覆盖已有数据：${escapeHtml(err.message || err)}</span>
        <button type="button" class="btn-secondary" id="np-char-retry-load">重试加载</button>
    `;
    banner.querySelector('#np-char-retry-load')?.addEventListener('click', async () => {
        await reloadImageCharacterStore();
        refreshImageCharacters(doc);
    });
}

function renderBindingBar() {
    renderScopeHeader();
}

function renderFilterBar() {
    const bar = $('np-char-filter-bar');
    if (!bar) return;
    const { isGlobal } = getBindingEditingState();
    const chars = getMergedCharacters();
    const groups = listCharacterGroups(chars);
    const hasUngrouped = chars.some(c => !String(c?.group || '').trim());

    if (isGlobal && filterMode === 'active') {
        filterMode = 'all';
    }

    if (filterGroup && filterGroup !== UNGROUPED_KEY && !groups.includes(filterGroup)) {
        filterGroup = '';
    }
    if (filterGroup === UNGROUPED_KEY && !hasUngrouped) {
        filterGroup = '';
    }

    const groupOpts = ['<option value="">全部分组</option>'];
    for (const g of groups) {
        groupOpts.push(`<option value="${escapeHtml(g)}"${filterGroup === g ? ' selected' : ''}>${escapeHtml(g)}</option>`);
    }
    if (hasUngrouped) {
        groupOpts.push(`<option value="${UNGROUPED_KEY}"${filterGroup === UNGROUPED_KEY ? ' selected' : ''}>未分组</option>`);
    }

    bar.innerHTML = `
        ${isGlobal ? `<span style="font-size:11px;color:var(--text-muted,#6b7280);">全部 (${chars.length})</span>` : `
            <div class="np-char-filter-tabs">
                <button type="button" class="np-char-filter-btn${filterMode === 'all' ? ' active' : ''}" data-filter="all">全部 (${chars.length})</button>
                <button type="button" class="np-char-filter-btn${filterMode === 'active' ? ' active' : ''}" data-filter="active">仅已激活</button>
            </div>
        `}
        <select class="np-char-group-filter" data-el="kind-filter" title="按角色类型筛选">
            <option value="all"${filterKind === 'all' ? ' selected' : ''}>全部类型</option>
            <option value="main"${filterKind === 'main' ? ' selected' : ''}>主要角色</option>
            <option value="npc"${filterKind === 'npc' ? ' selected' : ''}>NPC</option>
        </select>
        <select class="np-char-group-filter" data-el="group-filter" title="按角色分组筛选">
            ${groupOpts.join('')}
        </select>
    `;

    bar.querySelectorAll('[data-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
            filterMode = btn.getAttribute('data-filter') || 'all';
            renderFilterBar();
            renderCharacterList();
        });
    });

    bar.querySelector('[data-el="kind-filter"]')?.addEventListener('change', (e) => {
        filterKind = e.target.value || 'all';
        saveFilterKindPref(filterKind);
        renderCharacterList();
    });

    bar.querySelector('[data-el="group-filter"]')?.addEventListener('change', (e) => {
        filterGroup = e.target.value || '';
        renderCharacterList();
    });
}

function applyBindingIds(nextIds) {
    const { isGlobal, ctx, hasChat, hasCard } = getBindingEditingState();
    if (isGlobal) return;
    const useCore = characterStore.isCharacterStoreLoaded() && !characterStore.getCharacterStoreError();
    if (hasChat) {
        if (useCore) {
            characterStore.setCoreChatOverrideBinding(ctx.chatId, nextIds);
            characterStore.saveCharacterStoreNow().catch(() => {});
        }
        setChatOverrideBinding(ctx.chatId, nextIds, { skipCoreSync: useCore });
    } else if (hasCard) {
        if (useCore) {
            characterStore.setCoreCardDefaultBinding(ctx.cardKey, nextIds);
            characterStore.saveCharacterStoreNow().catch(() => {});
        }
        setCardDefaultBinding(ctx.cardKey, nextIds, { skipCoreSync: useCore });
    } else {
        return;
    }
    saveImageCharacterStoreNow().catch(() => {});
    renderHostCardTree();
    renderScopeHeader();
    renderCharacterList();
    updateBindingsButtonBadge();
}

function renderCharacterList() {
    const listEl = $('np-char-list');
    if (!listEl) return;

    const { isGlobal, active, hasChat, hasCard, editingIds } = getBindingEditingState();
    const chars = getMergedCharacters();
    const checkedSet = new Set(editingIds);
    const activeSet = new Set(active.charIds || []);
    const hasErr = Boolean(getImageCharacterStoreError());
    const showCheckboxes = !isGlobal;
    const canToggleBinding = !isGlobal && !hasErr && (hasChat || hasCard);

    const kw = searchTerm.trim().toLowerCase();
    const filtered = chars.filter((ch) => {
        if (!isGlobal && filterMode === 'active' && !activeSet.has(ch.id)) return false;
        const chKind = ch.kind === 'npc' ? 'npc' : 'main';
        if (filterKind !== 'all' && chKind !== filterKind) return false;
        const chGroup = String(ch.group || '').trim();
        if (filterGroup === UNGROUPED_KEY && chGroup) return false;
        if (filterGroup && filterGroup !== UNGROUPED_KEY && chGroup !== filterGroup) return false;

        if (!kw) return true;
        if (String(ch.name || '').toLowerCase().includes(kw)) return true;
        if (chGroup.toLowerCase().includes(kw)) return true;
        return Array.isArray(ch.aliases) && ch.aliases.some(a => String(a || '').toLowerCase().includes(kw));
    });

    listEl.innerHTML = '';
    if (filtered.length === 0) {
        const empty = doc.createElement('div');
        empty.className = 'np-char-list-empty';
        empty.textContent = chars.length === 0
            ? '角色库暂无角色，点击上方「+」新建角色。'
            : '当前筛选下没有匹配的角色。';
        listEl.appendChild(empty);
        return;
    }

    // 按分组归类（非空分组按拼音排序，「未分组」排末尾）
    const groupMap = new Map();
    for (const ch of filtered) {
        const gKey = String(ch.group || '').trim() || UNGROUPED_KEY;
        if (!groupMap.has(gKey)) groupMap.set(gKey, []);
        groupMap.get(gKey).push(ch);
    }
    const sortedGroupKeys = [...groupMap.keys()].sort((a, b) => {
        if (a === UNGROUPED_KEY) return 1;
        if (b === UNGROUPED_KEY) return -1;
        return a.localeCompare(b, 'zh-CN');
    });

    const charNameById = new Map(chars.map(c => [c.id, c.name]));

    for (const gKey of sortedGroupKeys) {
        const groupChars = groupMap.get(gKey);
        const groupLabel = gKey === UNGROUPED_KEY ? '未分组' : gKey;
        const checkedInGroup = groupChars.filter(c => checkedSet.has(c.id)).length;
        const isCollapsed = collapsedGroups.has(gKey) && !kw;

        const groupBox = doc.createElement('div');
        groupBox.className = `np-char-group-box${isCollapsed ? ' collapsed' : ''}`;

        const groupHead = doc.createElement('div');
        groupHead.className = 'np-char-group-head';
        groupHead.innerHTML = `
            <span class="np-char-group-toggle" title="折叠或展开分组">
                <span class="np-char-group-caret">${isCollapsed ? '▸' : '▾'}</span>
                <span class="np-char-group-name">${escapeHtml(groupLabel)}</span>
                <span class="np-char-group-count">(${showCheckboxes ? `${checkedInGroup}/${groupChars.length}` : groupChars.length})</span>
            </span>
            ${canToggleBinding ? `
                <span class="np-char-group-actions">
                    <button type="button" data-grp-act="all" title="激活本组全部角色">全选</button>
                    <button type="button" data-grp-act="none" title="取消激活本组角色">清空</button>
                </span>
            ` : ''}
        `;

        groupHead.querySelector('.np-char-group-toggle')?.addEventListener('click', () => {
            if (collapsedGroups.has(gKey)) collapsedGroups.delete(gKey);
            else collapsedGroups.add(gKey);
            groupBox.classList.toggle('collapsed', collapsedGroups.has(gKey));
            const caret = groupHead.querySelector('.np-char-group-caret');
            if (caret) caret.textContent = collapsedGroups.has(gKey) ? '▸' : '▾';
        });

        groupHead.querySelector('[data-grp-act="all"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            try {
                const nextSet = new Set(checkedSet);
                for (const c of groupChars) nextSet.add(c.id);
                applyBindingIds([...nextSet]);
            } catch (err) {
                showToast(doc, err?.message || '更新激活状态失败', 'error');
            }
        });

        groupHead.querySelector('[data-grp-act="none"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            try {
                const nextSet = new Set(checkedSet);
                for (const c of groupChars) nextSet.delete(c.id);
                applyBindingIds([...nextSet]);
            } catch (err) {
                showToast(doc, err?.message || '更新激活状态失败', 'error');
            }
        });

        const groupItems = doc.createElement('div');
        groupItems.className = 'np-char-group-items';

        for (const ch of groupChars) {
            const item = doc.createElement('div');
            const isDirty = isItemDirty(ch.id);
            item.className = `module-list-item np-char-list-item${ch.id === selectedCharId ? ' active' : ''}${isDirty ? ' is-dirty' : ''}`;
            item.dataset.charId = ch.id;
            const effChar = resolveEffectiveCharacter(ch, chars);
            const filledCount = Object.values(ch.fields || {}).filter(v => String(v || '').trim()).length;
            const effectiveAvatarPath = ch.avatarPath || effChar.character?.avatarPath || '';
            const avatarUrl = effectiveAvatarPath ? toFetchUrl(effectiveAvatarPath) : '';
            const avatarHtml = avatarUrl
                ? `<img class="np-char-mini-avatar" src="${escapeHtml(avatarUrl)}" alt="" />`
                : `<span class="np-char-mini-avatar np-char-mini-placeholder">${escapeHtml((ch.name || '?').slice(0, 1))}</span>`;
            const baseTagText = ch.extendsCharId
                ? (charNameById.has(ch.extendsCharId) ? `↳ ${charNameById.get(ch.extendsCharId)}` : '↳ 基底缺失')
                : '';

            const isChecked = checkedSet.has(ch.id);
            const showVoiceBadge = configManager.isVoiceEnabled() && hasConfiguredVoiceRef(ch);
            item.innerHTML = `
                ${showCheckboxes ? `
                    <label class="np-char-check-wrap" title="${canToggleBinding ? '勾选以在当前范围激活该角色' : '当前只读'}">
                        <input type="checkbox" data-char-check="${escapeHtml(ch.id)}" ${isChecked ? 'checked' : ''} ${canToggleBinding ? '' : 'disabled'} />
                    </label>
                ` : ''}
                ${avatarHtml}
                <div class="module-item-content">
                    <div class="module-item-header">
                        <div class="np-char-item-title-row">
                            <span class="module-item-name">${escapeHtml(ch.name)}</span>
                            ${ch.kind === 'npc' ? '<span class="np-bind-badge" style="font-size:10px;padding:0 4px;" title="NPC">NPC</span>' : ''}
                            ${showVoiceBadge ? '<span class="np-char-voice-badge" title="已配置声线">🔊</span>' : ''}
                            <span class="np-char-dirty-dot" title="有未保存修改"></span>
                        </div>
                        <small class="np-char-item-sub">${
                            baseTagText ? `${escapeHtml(baseTagText)} · ` : ''
                        }${
                            ch.aliases?.length ? `${escapeHtml(ch.aliases.slice(0, 2).join(', '))} · ` : ''
                        }${(ch.imageEnabled === false && filledCount === 0) ? '仅配音' : `${filledCount} 字段`}</small>
                    </div>
                </div>
            `;

            const cb = item.querySelector('input[type="checkbox"]');
            if (cb) {
                cb.addEventListener('click', (e) => e.stopPropagation());
                cb.addEventListener('change', () => {
                    try {
                        const nextSet = new Set(checkedSet);
                        if (cb.checked) nextSet.add(ch.id);
                        else nextSet.delete(ch.id);
                        applyBindingIds([...nextSet]);
                    } catch (err) {
                        showToast(doc, err?.message || '更新激活状态失败', 'error');
                    }
                });
            }

            item.addEventListener('click', () => {
                if (ch.id === selectedCharId) {
                    if (doc.body && window.matchMedia?.('(max-width: 768px)')?.matches && subAsideOpen) {
                        subAsideOpen = false;
                        saveBoolPref(SUB_ASIDE_OPEN_KEY, subAsideOpen);
                        syncAsideLayoutState();
                    }
                    return;
                }
                selectCharacter(ch.id);
                if (doc.body && window.matchMedia?.('(max-width: 768px)')?.matches && subAsideOpen) {
                    subAsideOpen = false;
                    saveBoolPref(SUB_ASIDE_OPEN_KEY, subAsideOpen);
                    syncAsideLayoutState();
                }
            });

            groupItems.appendChild(item);
        }

        groupBox.append(groupHead, groupItems);
        listEl.appendChild(groupBox);
    }
}

function renderCharacterDetailPreview(container) {
    const previewPre = container.querySelector('[data-el="char-preview-pre"]');
    const libPre = container.querySelector('[data-el="char-lib-pre"]');
    if (!previewPre || !draftChar) return;

    const store = getImageCharacterStore();
    const outfitStore = getImageOutfitStore();
    const normChar = normalizeCharacterEntry(draftChar);
    const allCharsWithDraft = getMergedCharacters();
    const resolved = resolveCharacterEntryCore(
        {
            ref: {
                charId: normChar.id,
                name: normChar.name,
                outfit: previewOutfitOverride,
                view: previewDims.view,
                head: previewDims.head,
                upper: previewDims.upper,
                lower: previewDims.lower,
                add: [],
                drop: [],
            },
            pos: '',
            tags: '',
            uc: '',
        },
        { fields: store.fields, characters: allCharsWithDraft },
        outfitStore,
    );

    const activeCount = (resolved.fieldStates || []).filter(s => s.active).length;
    const outfitLine = resolved.matchedOutfitName
        ? `当前服装: ${resolved.matchedOutfitName} (${resolved.outfitMode === 'default' ? '默认' : '试穿'})`
        : (resolved.outfitMode === 'none' ? '当前服装: 无' : `当前服装: 未找到`);
    previewPre.textContent = [
        `命中字段: ${activeCount} / ${(resolved.fieldStates || []).length} 个非空字段 · ${outfitLine}`,
        ...(resolved.warning ? [`提示: ${resolved.warning}`] : []),
        `正向词 (Character Prompt): ${resolved.prompt || '(空)'}`,
        `角色负面 (Character UC): ${resolved.uc || '(空)'}`,
    ].join('\n');

    if (libPre) {
        const { isGlobal: inGlobalView, ctx: previewCtx } = getBindingEditingState();
        const libOpts = inGlobalView
            ? null
            : { allowedOutfitIds: new Set(getActiveOutfits({ cardKey: previewCtx.cardKey, chatId: previewCtx.chatId }).outfitIds) };
        libPre.textContent = buildCharLibEntry(normChar, store.fields, allCharsWithDraft, outfitStore, libOpts) || '(空)';
    }
}

function openAvatarGalleryLightbox(paths, startIndex, titleName, charId = '', presetMap = null) {
    if (!Array.isArray(paths) || paths.length === 0) return;
    const map = (presetMap && typeof presetMap === 'object') ? presetMap : {};
    const items = paths.map((p) => ({
        source: 'ccore',
        ccoreItem: {
            cat: 'ccore_char',
            charId: charId || '',
            charName: titleName || '',
            path: p,
            presetId: resolveImageEffectivePresetId({ path: p, assetPresetMap: map }),
        },
        key: `ccore:${p}`,
        title: titleName || '角色头像预览',
        path: p,
        isCurrent: false,
        meta: null,
    }));
    openSharedLightbox(items, Math.max(0, Math.min(startIndex || 0, paths.length - 1)), { noDelete: true });
}

function renderCharacterDetail() {
    const detailEl = $('np-char-detail');
    if (!detailEl) return;

    if (!draftChar) {
        detailEl.innerHTML = `
            <div class="np-char-empty-detail">
                <p>请在左侧选择或新建一个角色。</p>
                <p style="font-size:12px;opacity:0.75;">角色资产全局存储，可通过「分组」整理不同世界观/作品，并按角色卡或当前聊天独立勾选激活。</p>
            </div>
        `;
        updateSaveButtonState();
        return;
    }

    const store = getImageCharacterStore();
    const fields = Array.isArray(store.fields) ? store.fields : [];
    const allChars = getMergedCharacters();
    const existingGroups = listCharacterGroups(allChars);
    const normDraftForEff = normalizeCharacterEntry(draftChar);
    const effInfo = resolveEffectiveCharacter(normDraftForEff, allChars);
    const ownPaths = Array.isArray(normDraftForEff.avatarPaths) ? normDraftForEff.avatarPaths : [];
    const effPaths = Array.isArray(effInfo.character?.avatarPaths) ? effInfo.character.avatarPaths : ownPaths;
    const effectiveAvatarPath = normDraftForEff.avatarPath || effInfo.character?.avatarPath || effPaths[0] || '';
    const avatarUrl = effectiveAvatarPath ? toFetchUrl(effectiveAvatarPath) : '';
    const ownAvatarPresent = ownPaths.length > 0;
    const activeOwnIdx = Math.max(0, ownPaths.indexOf(normDraftForEff.avatarPath));

    const renderFieldRow = (f) => {
        const val = String(draftChar.fields?.[f.id] ?? '');
        const effVal = String(effInfo.character?.fields?.[f.id] ?? '');
        const isInherited = effInfo.inheritedFieldIds.has(f.id);
        const isOverridden = effInfo.overriddenFieldIds.has(f.id);
        const ov = draftChar.defaultOverrides?.[f.id] || '';
        const baseOv = effInfo.baseChain.reduce((acc, anc) => (
            anc?.defaultOverrides?.[f.id] === 'on' || anc?.defaultOverrides?.[f.id] === 'off'
                ? anc.defaultOverrides[f.id]
                : acc
        ), null);
        const effectiveBaseDefault = baseOv || (f.default === 'off' ? 'off' : 'on');
        const followLabel = baseOv
            ? `跟随基底 (默认${effectiveBaseDefault === 'off' ? '关' : '开'})`
            : `跟随全局 (默认${effectiveBaseDefault === 'off' ? '关' : '开'})`;
        const sourceBadge = isInherited && effInfo.directBase
            ? `<span class="np-char-inherit-badge is-inherited" title="当前留空，自动继承自基底角色">继承自「${escapeHtml(effInfo.directBase.name)}」</span>`
            : (isOverridden && effInfo.directBase
                ? `<span class="np-char-inherit-badge is-override" title="已填写，覆盖基底「${escapeHtml(effInfo.directBase.name)}」的原值">已覆盖</span>`
                : '');
        const placeholderText = isInherited && effVal
            ? `继承自基底：${effVal}`
            : (f.llmHint || `填写 ${f.key} 英文 tag（留空则不占目录）`);

        return `
            <div class="np-char-field-row${isInherited ? ' is-inherited' : ''}" data-field-id="${escapeHtml(f.id)}">
                <div class="np-char-field-head">
                    <div class="np-char-field-meta">
                        <span class="np-char-field-label">${escapeHtml(f.label)}</span>
                        <code class="np-char-field-key">${escapeHtml(f.key)}</code>
                        <span class="np-char-field-when" title="${escapeHtml(f.llmHint || '')}">${escapeHtml(formatWhenBadge(f.when))}</span>
                        ${sourceBadge}
                    </div>
                    <select class="np-char-override-sel" data-override-for="${escapeHtml(f.id)}" title="单角色覆写默认开关（屏蔽基底字段时可设默认关）">
                        <option value=""${ov === '' ? ' selected' : ''}>${followLabel}</option>
                        <option value="on"${ov === 'on' ? ' selected' : ''}>本角色默认开 (on)</option>
                        <option value="off"${ov === 'off' ? ' selected' : ''}>本角色默认关 (off)</option>
                    </select>
                </div>
                <textarea rows="2" class="np-char-field-input" data-val-for="${escapeHtml(f.id)}" placeholder="${escapeHtml(placeholderText)}">${escapeHtml(val)}</textarea>
            </div>
        `;
    };

    const renderGroupSection = (groupKey) => {
        const groupFields = fields.filter(f => f.group === groupKey);
        if (groupFields.length === 0) return '';
        const groupTitle = FIELD_GROUP_LABELS[groupKey] || groupKey;

        if (groupKey === 'torso') {
            const sfwFields = groupFields.filter(f => !String(f.id || '').startsWith('nsfw_') && !String(f.key || '').startsWith('nsfw_'));
            const nsfwFields = groupFields.filter(f => String(f.id || '').startsWith('nsfw_') || String(f.key || '').startsWith('nsfw_'));
            const sfwHtml = sfwFields.map(renderFieldRow).join('');
            const nsfwHtml = nsfwFields.map(renderFieldRow).join('');
            const hasNsfwFilled = nsfwFields.some(f => String(effInfo.character?.fields?.[f.id] ?? '').trim());
            return `
                <div class="cc-form-section">
                    <div class="form-section-title">${escapeHtml(groupTitle)}</div>
                    ${sfwHtml ? `<div class="np-char-field-list">${sfwHtml}</div>` : ''}
                    ${nsfwHtml ? `
                        <details class="np-char-torso-nsfw"${hasNsfwFilled ? ' open' : ''} style="margin-top:${sfwHtml ? '10px' : '0'};">
                            <summary class="np-char-torso-nsfw-summary">隐私细节 (${nsfwFields.length})</summary>
                            <div class="np-char-field-list" style="margin-top:8px;">${nsfwHtml}</div>
                        </details>
                    ` : ''}
                </div>
            `;
        }

        const rowsHtml = groupFields.map(renderFieldRow).join('');
        return `
            <div class="cc-form-section">
                <div class="form-section-title">${escapeHtml(groupTitle)}</div>
                <div class="np-char-field-list">${rowsHtml}</div>
            </div>
        `;
    };

    const dimControlsHtml = ['view', 'head', 'upper', 'lower'].map((dim) => {
        const titles = { view: '视角', head: '头部', upper: '上身', lower: '下身' };
        const labels = {
            front: '正面', side: '侧面', back: '背面',
            on: '入镜', off: '未入镜',
            sfw: '日常', nsfw: '隐私', none: '未入镜',
        };
        const btns = DIM_OPTIONS[dim].map(val => (
            `<button type="button" class="np-when-chip${previewDims[dim] === val ? ' active' : ''}" data-preview-dim="${dim}" data-preview-val="${val}">${labels[val] || val}</button>`
        )).join('');
        return `
            <div class="np-char-preview-dim">
                <span>${titles[dim]}</span>
                <div class="np-when-chips">${btns}</div>
            </div>
        `;
    }).join('');

    const curGroup = String(draftChar.group || '').trim();
    const groupSelectOptions = [
        `<option value=""${curGroup === '' ? ' selected' : ''}>未分组</option>`,
        ...existingGroups.map(g => `<option value="${escapeHtml(g)}"${curGroup === g ? ' selected' : ''}>${escapeHtml(g)}</option>`),
        ...(curGroup && !existingGroups.includes(curGroup)
            ? [`<option value="${escapeHtml(curGroup)}" selected>${escapeHtml(curGroup)}（新分组）</option>`]
            : []),
        '<option value="__NEW__">+ 新建分组…</option>',
    ].join('');

    const curExtends = String(draftChar.extendsCharId || '').trim();
    const baseCandidates = allChars.filter(c => c && c.id !== draftChar.id && !wouldCreateInheritanceCycle(draftChar.id, c.id, allChars));
    const extendsOptions = [
        `<option value=""${curExtends === '' ? ' selected' : ''}>独立角色（不继承基底）</option>`,
        ...(curExtends && effInfo.missingBase
            ? [`<option value="${escapeHtml(curExtends)}" selected>${escapeHtml(curExtends)}（基底已删除，请重选或清除）</option>`]
            : []),
        ...baseCandidates.map(c => {
            const gPrefix = c.group ? `[${c.group}] ` : '';
            return `<option value="${escapeHtml(c.id)}"${curExtends === c.id ? ' selected' : ''}>${escapeHtml(gPrefix + c.name)}</option>`;
        }),
    ].join('');

    const allOutfits = getImageOutfitStore().outfits || [];
    const ownOutfitIds = Array.isArray(normDraftForEff.outfitIds) ? normDraftForEff.outfitIds : [];
    const ownDefaultOutfitId = normDraftForEff.defaultOutfitId || '';
    const effDefaultOutfitId = effInfo.character?.defaultOutfitId || '';
    const effDefaultOutfitObj = allOutfits.find(o => o.id === effDefaultOutfitId) || null;
    const outfitInheritHint = effInfo.inheritedOutfits && effInfo.directBase
        ? `<span class="np-char-inherit-badge is-inherited">继承自「${escapeHtml(effInfo.directBase.name)}」</span>`
        : '';
    const defaultOutfitOptions = [
        `<option value=""${ownDefaultOutfitId === '' ? ' selected' : ''}>${effInfo.inheritedOutfits && effDefaultOutfitObj ? `跟随基底（${escapeHtml(effDefaultOutfitObj.name)}）` : '不设默认服装'}</option>`,
        ...allOutfits.map(o => `<option value="${escapeHtml(o.id)}"${ownDefaultOutfitId === o.id ? ' selected' : ''}>${escapeHtml(o.group ? `[${o.group}] ` : '')}${escapeHtml(o.name)}</option>`),
    ].join('');
    const previewOutfitOptions = [
        `<option value=""${previewOutfitOverride === '' ? ' selected' : ''}>${effDefaultOutfitObj ? `跟随默认（${escapeHtml(effDefaultOutfitObj.name)}）` : '跟随默认（无）'}</option>`,
        `<option value="none"${previewOutfitOverride === 'none' ? ' selected' : ''}>不穿服装</option>`,
        ...allOutfits.map(o => `<option value="${escapeHtml(o.id)}"${previewOutfitOverride === o.id ? ' selected' : ''}>${escapeHtml(o.name)}</option>`),
    ].join('');
    const linkedOutfitsHtml = allOutfits.length > 0
        ? allOutfits.map(o => {
            const checked = ownOutfitIds.includes(o.id) || ownDefaultOutfitId === o.id;
            const isInheritedChecked = effInfo.inheritedOutfits && (effInfo.character?.outfitIds || []).includes(o.id);
            return `
                <button type="button" class="np-when-chip${checked ? ' active' : (isInheritedChecked ? ' is-inherited-outfit' : '')}" data-toggle-outfit="${escapeHtml(o.id)}" title="${escapeHtml(o.group || '未分组')}${isInheritedChecked ? '（继承自基底，点击可设为自有）' : ''}">
                    ${o.id === ownDefaultOutfitId ? '★ ' : ''}${escapeHtml(o.name)}
                </button>
            `;
        }).join('')
        : '<span style="font-size:12px;opacity:0.7;">暂无服装</span>';

    const showVoiceTab = configManager.isVoiceEnabled();
    const activeTab = (showVoiceTab && activeCharDetailTab === 'voice') ? 'voice' : 'appearance';
    const voiceDraft = ensureVoiceDraftForChar(draftChar);
    const { isGlobal: isGlobalScope, ctx: scopeCtx } = getBindingEditingState();
    const targetLang = resolveEffectiveVoiceTargetLanguage(
        configManager.getVoiceConfig(),
        !isGlobalScope ? scopeCtx.cardKey : '',
    );
    const buildDefaultVoicePreviewText = (charName, lang) => {
        const n = String(charName || '').trim();
        if (lang === 'ja') return `[sigh] ${n || '私'}だよ。ようやく会えたね。`;
        if (lang === 'en') return `[sigh] Hello, I'm ${n || 'here'}. Glad you finally made it.`;
        return `[sigh] 你好，我是${n || '角色'}。`;
    };

    detailEl.innerHTML = `
        <div class="detail-tabs np-char-detail-tabs">
            <div class="sticky-title-group">
                <span class="sticky-module-name">${escapeHtml(draftChar.name || '未命名角色')}</span>
            </div>
            <div class="detail-tab-item${activeTab === 'appearance' ? ' active' : ''}" data-char-tab="appearance">配图</div>
            ${showVoiceTab ? `<div class="detail-tab-item${activeTab === 'voice' ? ' active' : ''}" data-char-tab="voice">配音</div>` : ''}
        </div>
        <div class="np-char-detail-inner">
            <div class="detail-tab-panel${activeTab === 'appearance' ? ' active' : ''}" data-char-panel="appearance">
            <div class="cc-form-section">
                <div class="form-section-title cc-section-head">
                    <span>基础信息</span>
                    <div class="cc-section-head-actions">
                        <select data-base="kind" style="height:24px;font-size:12px;padding:0 6px;" title="角色类型：NPC 默认不参与生图目录">
                            <option value="main"${draftChar.kind !== 'npc' ? ' selected' : ''}>主要角色</option>
                            <option value="npc"${draftChar.kind === 'npc' ? ' selected' : ''}>NPC</option>
                        </select>
                        <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:normal;margin:0;cursor:pointer;white-space:nowrap;" title="关闭后此角色不会出现在 [charlib] 配图目录中">
                            <input type="checkbox" data-base="image-enabled" ${draftChar.imageEnabled !== false ? 'checked' : ''} style="margin:0;width:auto;" />
                            参与配图
                        </label>
                        <button type="button" class="btn-secondary" data-act="create-variant" title="以当前角色为基底创建变体（仅填需要覆盖的字段）">创建变体</button>
                        <button type="button" class="btn-secondary" data-act="duplicate-char">复制角色</button>
                        <button type="button" class="btn-danger" data-act="delete-char" style="padding:2px 8px;font-size:12px;">删除角色</button>
                    </div>
                </div>
                <div class="np-char-base-grid">
                    <div class="np-char-avatar-box">
                        <div class="np-char-avatar-drop" data-act="avatar-drop" title="${avatarUrl ? '点击查看大图 / 拖拽图片追加到头像库' : '点击或拖拽上传角色头像'}">
                            ${avatarUrl
                                ? `<img src="${escapeHtml(avatarUrl)}" alt="头像" />`
                                : `<span>点击/拖图<br/>上传头像</span>`}
                        </div>
                        ${ownPaths.length >= 2 ? `
                            <div class="np-char-avatar-nav">
                                <button type="button" class="btn-secondary" data-act="avatar-prev" title="上一张">‹</button>
                                <span>${activeOwnIdx + 1} / ${ownPaths.length}</span>
                                <button type="button" class="btn-secondary" data-act="avatar-next" title="下一张">›</button>
                            </div>
                        ` : ''}
                        ${ownPaths.length >= 2 ? `
                            <div class="np-char-avatar-thumbs">
                                ${ownPaths.map((p, idx) => (
                                    `<button type="button" class="np-char-avatar-thumb${p === normDraftForEff.avatarPath ? ' active' : ''}" data-avatar-idx="${idx}" title="切换为第 ${idx + 1} 张头像"><img src="${escapeHtml(toFetchUrl(p))}" alt="" /></button>`
                                )).join('')}
                            </div>
                        ` : ''}
                        ${effInfo.inheritedAvatar ? `<span class="np-char-avatar-hint">继承基底头像${effPaths.length > 1 ? ` (${effPaths.length}张)` : ''}</span>` : ''}
                        <input type="file" accept="image/*" data-el="avatar-file" style="display:none;" />
                        <div class="np-char-avatar-actions">
                            <button type="button" class="btn-secondary" data-act="avatar-generate" title="用该角色词生成头像并加入头像库">🎨 生成</button>
                            <button type="button" class="btn-secondary" data-act="avatar-pick">上传</button>
                            ${ownAvatarPresent ? '<button type="button" class="btn-secondary" data-act="avatar-remove-current" title="从头像库移除当前选中的头像">移除</button>' : ''}
                        </div>
                    </div>
                    <div class="np-char-base-inputs">
                        <div class="np-char-base-row-2">
                            <div class="form-group form-stacked">
                                <label title="供 [char|ref:名称] 匹配">角色名称</label>
                                <input type="text" data-base="name" value="${escapeHtml(draftChar.name)}" placeholder="例如 角色A / Alice" />
                            </div>
                            <div class="form-group form-stacked">
                                <label title="可选，用于左侧折叠归类">分组 / 世界观</label>
                                <select data-base="group-select">${groupSelectOptions}</select>
                                <input type="text" data-base="group-custom" value="" placeholder="输入新分组/世界观名称…" style="display:none;margin-top:4px;" />
                            </div>
                        </div>
                        <div class="np-char-base-row-2">
                            <div class="form-group form-stacked">
                                <label title="英文逗号分隔，如 别称1, 别称2">别称 / 别名</label>
                                <input type="text" data-base="aliases" value="${escapeHtml((draftChar.aliases || []).join(', '))}" placeholder="可选：别名1, 别名2" />
                            </div>
                            <div class="form-group form-stacked">
                                <label title="留空字段自动继承，可单设开关屏蔽">继承基底角色</label>
                                <select data-base="extends">${extendsOptions}</select>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            ${FIELD_GROUPS.map(renderGroupSection).join('')}

            <div class="cc-form-section">
                <div class="form-section-title cc-section-head">
                    <span>关联服装 ${outfitInheritHint}</span>
                    <div class="cc-section-head-actions">
                        <label style="font-size:12px;font-weight:400;opacity:0.85;">默认服装：</label>
                        <select data-base="default-outfit" style="font-size:12px;max-width:220px;">${defaultOutfitOptions}</select>
                        <button type="button" class="btn-secondary" data-act="quick-new-outfit" style="font-size:11px;padding:2px 8px;white-space:nowrap;">+ 新建并关联</button>
                    </div>
                </div>
                <div class="np-when-chips" style="flex-wrap:wrap;gap:6px;">${linkedOutfitsHtml}</div>
            </div>

            <details class="cc-form-section np-char-preview-card" open>
                <summary class="form-section-title" style="cursor:pointer;">四维度展开 & 目录预览</summary>
                <div class="np-char-preview-dims">
                    ${dimControlsHtml}
                    <div class="np-char-preview-dim">
                        <span>服装</span>
                        <select data-el="preview-outfit" style="font-size:12px;">${previewOutfitOptions}</select>
                    </div>
                </div>
                <pre class="np-char-preview-pre" data-el="char-preview-pre"></pre>
                <div class="np-char-lib-row">
                    <span>规划 AI 极简目录：</span>
                    <code data-el="char-lib-pre"></code>
                </div>
            </details>
            </div>

            ${showVoiceTab && voiceDraft ? `
            <div class="detail-tab-panel${activeTab === 'voice' ? ' active' : ''}" data-char-panel="voice">
                <div class="form-grid cc-form-section">
                    <div class="form-section-title cc-section-head form-full-width">
                        <span>声线配置</span>
                        <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:normal;margin:0;cursor:pointer;white-space:nowrap;" title="关闭后此角色不会出现在 [voicelib] 目录中，也不允许调用 TTS">
                            <input type="checkbox" data-voice="enabled" ${voiceDraft.enabled !== false ? 'checked' : ''} style="margin:0;width:auto;" />
                            参与配音
                        </label>
                    </div>
                    <div class="form-group form-full-width">
                        <label>声线提示词</label>
                        <input type="text" data-voice="hint" value="${escapeHtml(voiceDraft.hint || '')}" placeholder="清冷女声，语速偏慢" />
                    </div>
                    <div class="form-group form-full-width">
                        <label>名称读音（可选）</label>
                        <input type="text" data-voice="name-reading" value="${escapeHtml(voiceDraft.nameReading || '')}" placeholder="如平假名或 <|phoneme_start|>...<|phoneme_end|>，非空时自动写入 voicelib 供规划 AI 参考" />
                    </div>
                    <div class="form-group form-full-width">
                        <label>Fish reference_id</label>
                        <input type="text" data-voice="fish-ref" value="${escapeHtml(voiceDraft.fish?.referenceId || '')}" placeholder="留空回退全局默认" />
                    </div>
                    <div class="form-group">
                        <label>模型覆写</label>
                        <input type="text" data-voice="fish-model" value="${escapeHtml(voiceDraft.fish?.modelOverride || '')}" placeholder="留空跟随全局" />
                    </div>
                    <div class="form-group">
                        <label>默认语速 (0.5 ~ 2.0)</label>
                        <input type="number" data-voice="fish-speed" min="0.5" max="2.0" step="0.05" value="${escapeHtml(String(voiceDraft.fish?.speed ?? 1.0))}" />
                    </div>
                </div>

                <div class="form-grid cc-form-section">
                    <div class="form-section-title">声线试听</div>
                    <div class="form-group form-stacked form-full-width">
                        <label>试听台词</label>
                        <input type="text" data-voice="preview-text" value="${escapeHtml(buildDefaultVoicePreviewText(draftChar.name, targetLang))}" />
                    </div>
                    <div class="form-group form-full-width" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <button type="button" class="btn-secondary" data-act="voice-preview" style="width:auto;">试听此声线</button>
                        <a class="btn-secondary" data-voice="preview-download" style="display:none;width:auto;text-decoration:none;" download>下载</a>
                        <button type="button" class="btn-secondary" data-act="voice-preview-delete" style="display:none;width:auto;">删除测试音频</button>
                        <span class="prompts-hint" data-voice="preview-status" style="margin:0;"></span>
                    </div>
                    <div class="form-group form-full-width">
                        <audio data-voice="preview-audio" controls preload="metadata" style="width:100%;height:34px;display:none;"></audio>
                    </div>
                </div>

                <details class="cc-form-section">
                    <summary class="form-section-title" style="cursor:pointer;">GPT-SoVITS 配置</summary>
                    <div class="form-grid" style="margin-top:8px;">
                        <div class="form-group form-full-width">
                            <label>默认参考音频路径</label>
                            <input type="text" data-voice="gpt-ref-path" value="${escapeHtml(voiceDraft.gptsovits?.defaultRef?.refAudioPath || '')}" placeholder="本地 GPT-SoVITS 可访问的音频路径" />
                        </div>
                        <div class="form-group">
                            <label>参考文本</label>
                            <input type="text" data-voice="gpt-ref-text" value="${escapeHtml(voiceDraft.gptsovits?.defaultRef?.promptText || '')}" />
                        </div>
                        <div class="form-group">
                            <label>参考语种</label>
                            <input type="text" data-voice="gpt-ref-lang" value="${escapeHtml(voiceDraft.gptsovits?.defaultRef?.promptLang || 'zh')}" placeholder="zh / ja / en" />
                        </div>
                        <div class="form-group form-full-width" style="margin-top:4px;">
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
                                <label style="margin:0;font-weight:600;">情绪参考音频映射表（emotionRefs）</label>
                                <button type="button" class="btn-secondary" data-act="gpt-emo-add" style="padding:2px 8px;font-size:11px;width:auto;">+ 添加情绪参考</button>
                            </div>
                            <div data-voice="gpt-emo-list" style="display:flex;flex-direction:column;gap:6px;"></div>
                        </div>
                    </div>
                </details>
            </div>
            ` : ''}
        </div>
    `;

    // 子 tab 切换（配图 <-> 配音，不丢未保存草稿）
    detailEl.querySelectorAll('[data-char-tab]').forEach((tabBtn) => {
        tabBtn.addEventListener('click', () => {
            const nextTab = tabBtn.getAttribute('data-char-tab') === 'voice' ? 'voice' : 'appearance';
            activeCharDetailTab = nextTab;
            detailEl.querySelectorAll('[data-char-tab]').forEach(el => {
                el.classList.toggle('active', el.getAttribute('data-char-tab') === nextTab);
            });
            detailEl.querySelectorAll('[data-char-panel]').forEach(panel => {
                panel.classList.toggle('active', panel.getAttribute('data-char-panel') === nextTab);
            });
        });
    });

    // 声线输入绑定
    if (showVoiceTab && voiceDraft) {
        detailEl.querySelector('[data-voice="enabled"]')?.addEventListener('change', (e) => {
            voiceDraft.enabled = Boolean(e.target.checked);
            updateSaveButtonState();
        });
        detailEl.querySelector('[data-voice="hint"]')?.addEventListener('input', (e) => {
            voiceDraft.hint = e.target.value;
            updateSaveButtonState();
        });
        detailEl.querySelector('[data-voice="name-reading"]')?.addEventListener('input', (e) => {
            voiceDraft.nameReading = e.target.value.trim();
            updateSaveButtonState();
        });
        const syncVoiceAutoEnabled = (hadVoice) => {
            const nowHasVoice = hasVoiceBackendConfig(voiceDraft);
            if (!hadVoice && nowHasVoice) {
                voiceDraft.enabled = true;
                const cb = detailEl.querySelector('[data-voice="enabled"]');
                if (cb) cb.checked = true;
            } else if (hadVoice && !nowHasVoice) {
                voiceDraft.enabled = false;
                const cb = detailEl.querySelector('[data-voice="enabled"]');
                if (cb) cb.checked = false;
            }
        };
        detailEl.querySelector('[data-voice="fish-ref"]')?.addEventListener('input', (e) => {
            const hadVoice = hasVoiceBackendConfig(voiceDraft);
            voiceDraft.fish.referenceId = e.target.value.trim();
            syncVoiceAutoEnabled(hadVoice);
            updateSaveButtonState();
        });
        detailEl.querySelector('[data-voice="fish-model"]')?.addEventListener('input', (e) => {
            voiceDraft.fish.modelOverride = e.target.value.trim();
            updateSaveButtonState();
        });
        detailEl.querySelector('[data-voice="fish-speed"]')?.addEventListener('input', (e) => {
            const raw = String(e.target.value ?? '').trim();
            voiceDraft.fish.speed = raw === '' ? 1.0 : Math.max(0.5, Math.min(2.0, Number(raw)));
            updateSaveButtonState();
        });
        detailEl.querySelector('[data-voice="gpt-ref-path"]')?.addEventListener('input', (e) => {
            const hadVoice = hasVoiceBackendConfig(voiceDraft);
            voiceDraft.gptsovits.defaultRef.refAudioPath = e.target.value.trim();
            syncVoiceAutoEnabled(hadVoice);
            updateSaveButtonState();
        });
        detailEl.querySelector('[data-voice="gpt-ref-text"]')?.addEventListener('input', (e) => {
            voiceDraft.gptsovits.defaultRef.promptText = e.target.value;
            updateSaveButtonState();
        });
        detailEl.querySelector('[data-voice="gpt-ref-lang"]')?.addEventListener('input', (e) => {
            voiceDraft.gptsovits.defaultRef.promptLang = e.target.value.trim() || 'zh';
            updateSaveButtonState();
        });

        const emoListEl = detailEl.querySelector('[data-voice="gpt-emo-list"]');
        const renderEmotionRefs = () => {
            if (!emoListEl) return;
            const map = voiceDraft.gptsovits?.emotionRefs && typeof voiceDraft.gptsovits.emotionRefs === 'object'
                ? voiceDraft.gptsovits.emotionRefs
                : {};
            const keys = Object.keys(map);
            if (keys.length === 0) {
                emoListEl.innerHTML = '<div style="font-size:12px;opacity:0.65;">暂无情绪映射，合成时默认回退上方 defaultRef。</div>';
                return;
            }
            emoListEl.innerHTML = keys.map((emoKey) => {
                const entry = map[emoKey] || {};
                return `
                    <div data-emo-row="${escapeHtml(emoKey)}" style="display:grid;grid-template-columns:90px 1.2fr 1.2fr 64px auto;gap:6px;align-items:center;">
                        <input type="text" data-emo-field="key" value="${escapeHtml(emoKey)}" placeholder="sad" title="情绪名（小写）" />
                        <input type="text" data-emo-field="refAudioPath" value="${escapeHtml(entry.refAudioPath || '')}" placeholder="参考音频路径" />
                        <input type="text" data-emo-field="promptText" value="${escapeHtml(entry.promptText || '')}" placeholder="参考文本" />
                        <input type="text" data-emo-field="promptLang" value="${escapeHtml(entry.promptLang || 'zh')}" placeholder="zh" title="参考语种" />
                        <button type="button" class="btn-danger" data-emo-del="${escapeHtml(emoKey)}" style="padding:2px 6px;font-size:11px;">删</button>
                    </div>
                `;
            }).join('');

            emoListEl.querySelectorAll('[data-emo-row]').forEach((row) => {
                let currentKey = row.getAttribute('data-emo-row') || '';
                const keyInp = row.querySelector('[data-emo-field="key"]');
                const pathInp = row.querySelector('[data-emo-field="refAudioPath"]');
                const textInp = row.querySelector('[data-emo-field="promptText"]');
                const langInp = row.querySelector('[data-emo-field="promptLang"]');
                const delBtn = row.querySelector('[data-emo-del]');

                keyInp?.addEventListener('change', () => {
                    const nextKey = keyInp.value.trim().toLowerCase();
                    if (!nextKey || nextKey === currentKey) {
                        keyInp.value = currentKey;
                        return;
                    }
                    const oldVal = voiceDraft.gptsovits.emotionRefs[currentKey] || { refAudioPath: '', promptText: '', promptLang: 'zh' };
                    delete voiceDraft.gptsovits.emotionRefs[currentKey];
                    voiceDraft.gptsovits.emotionRefs[nextKey] = oldVal;
                    currentKey = nextKey;
                    row.setAttribute('data-emo-row', nextKey);
                    if (delBtn) delBtn.setAttribute('data-emo-del', nextKey);
                    updateSaveButtonState();
                });
                pathInp?.addEventListener('input', () => {
                    if (voiceDraft.gptsovits.emotionRefs[currentKey]) {
                        voiceDraft.gptsovits.emotionRefs[currentKey].refAudioPath = pathInp.value.trim();
                        updateSaveButtonState();
                    }
                });
                textInp?.addEventListener('input', () => {
                    if (voiceDraft.gptsovits.emotionRefs[currentKey]) {
                        voiceDraft.gptsovits.emotionRefs[currentKey].promptText = textInp.value;
                        updateSaveButtonState();
                    }
                });
                langInp?.addEventListener('input', () => {
                    if (voiceDraft.gptsovits.emotionRefs[currentKey]) {
                        voiceDraft.gptsovits.emotionRefs[currentKey].promptLang = langInp.value.trim() || 'zh';
                        updateSaveButtonState();
                    }
                });
                delBtn?.addEventListener('click', () => {
                    const hadVoice = hasVoiceBackendConfig(voiceDraft);
                    delete voiceDraft.gptsovits.emotionRefs[currentKey];
                    syncVoiceAutoEnabled(hadVoice);
                    updateSaveButtonState();
                    renderEmotionRefs();
                });
            });
        };
        renderEmotionRefs();
        detailEl.querySelector('[data-act="gpt-emo-add"]')?.addEventListener('click', () => {
            const hadVoice = hasVoiceBackendConfig(voiceDraft);
            voiceDraft.gptsovits.emotionRefs ||= {};
            const candidates = ['happy', 'sad', 'angry', 'excited', 'whisper', 'calm', 'nervous', 'shy'];
            let pick = candidates.find(k => !Object.prototype.hasOwnProperty.call(voiceDraft.gptsovits.emotionRefs, k));
            if (!pick) {
                let n = 1;
                while (Object.prototype.hasOwnProperty.call(voiceDraft.gptsovits.emotionRefs, `emo_${n}`)) n += 1;
                pick = `emo_${n}`;
            }
            voiceDraft.gptsovits.emotionRefs[pick] = { refAudioPath: '', promptText: '', promptLang: voiceDraft.gptsovits.defaultRef.promptLang || 'zh' };
            syncVoiceAutoEnabled(hadVoice);
            updateSaveButtonState();
            renderEmotionRefs();
        });

        detailEl.querySelector('[data-act="voice-preview"]')?.addEventListener('click', async (ev) => {
            const btn = ev.currentTarget;
            const statusEl = detailEl.querySelector('[data-voice="preview-status"]');
            const audioEl = detailEl.querySelector('[data-voice="preview-audio"]');
            const dlLink = detailEl.querySelector('[data-voice="preview-download"]');
            const delBtn = detailEl.querySelector('[data-act="voice-preview-delete"]');
            const cfg = configManager.getVoiceConfig();
            if (!cfg?.fish?.apiKey) {
                showToast(doc, '请先在「生成任务 → 配音 → 引擎」填写 Fish Audio API Key', 'warning');
                return;
            }
            const text = String(detailEl.querySelector('[data-voice="preview-text"]')?.value || '').trim();
            if (!text) {
                showToast(doc, '请先输入试听台词', 'warning');
                return;
            }
            const targetCharId = String(draftChar?.id || '').trim();
            btn.disabled = true;
            if (statusEl) statusEl.textContent = '正在合成试听音频…';
            try {
                const prevPreviewPath = getPreviewPath(targetCharId);
                if (prevPreviewPath) {
                    const otherRefs = voiceIndexStore.countOtherVoiceRefs(prevPreviewPath);
                    if (otherRefs === 0) {
                        await deleteAudio(prevPreviewPath).catch(() => {});
                        await voiceIndexStore.deleteIndexEntry(prevPreviewPath).catch(() => {});
                    }
                    setPreviewPath(targetCharId, '');
                }
                const saved = await synthesizeAndSaveVoice(
                    {
                        text,
                        referenceId: voiceDraft.fish?.referenceId || '',
                        model: voiceDraft.fish?.modelOverride || '',
                        speed: voiceDraft.fish?.speed ?? 1.0,
                        provider: 'fish',
                    },
                    {
                        voiceConfig: cfg,
                        recordMeta: { sourceLabel: `角色库试听 · ${draftChar.name || '角色'}` },
                    },
                );
                setPreviewPath(targetCharId, saved.path);
                await voiceIndexStore.recordOrphanVoice({
                    path: saved.path,
                    audioId: saved.audioId,
                    format: saved.format,
                    durationMs: saved.durationMs,
                    provider: saved.provider,
                    voiceName: draftChar.name || '',
                    charId: draftChar.id || '',
                    referenceId: String(saved.referenceId || '').trim(),
                    model: String(saved.model || '').trim(),
                    voiceId: String(voiceDraft?.id || '').trim(),
                    textPreview: text,
                    createdAt: saved.createdAt,
                }).catch(() => {});
                const fetchUrl = toAudioFetchUrl(saved.path);
                if (dlLink) {
                    dlLink.href = fetchUrl;
                    dlLink.download = saved.path.split('/').pop() || `ccore_preview.${saved.format || 'mp3'}`;
                    dlLink.style.display = '';
                }
                if (delBtn) delBtn.style.display = '';
                let playNotice = '';
                if (audioEl) {
                    audioEl.style.display = '';
                    audioEl.muted = false;
                    const rawVol = Number(cfg.playback?.volume ?? 1.0);
                    audioEl.volume = Number.isFinite(rawVol) ? Math.max(0, Math.min(1, rawVol)) : 1.0;
                    audioEl.src = fetchUrl;
                    audioEl.load();
                    try {
                        await audioEl.play();
                    } catch (playErr) {
                        playNotice = playErr?.name === 'NotAllowedError'
                            ? '（浏览器拦截了延迟自动播放，请点 ▶ 试听）'
                            : `（自动播放失败：${playErr?.message || playErr}）`;
                    }
                }
                const durStr = saved.durationMs > 0 ? `${(saved.durationMs / 1000).toFixed(2)}s` : '未知';
                const sizeKb = ((saved.bytesLength || 0) / 1024).toFixed(1);
                if (statusEl) statusEl.textContent = `完成 · ${durStr} · ${sizeKb} KB · ${saved.model}${playNotice}`;
            } catch (err) {
                if (statusEl) statusEl.textContent = `失败：${err?.message || err}`;
                showToast(doc, `试听失败：${err?.message || err}`, 'error');
            } finally {
                btn.disabled = false;
            }
        });

        detailEl.querySelector('[data-act="voice-preview-delete"]')?.addEventListener('click', async () => {
            const delBtn = detailEl.querySelector('[data-act="voice-preview-delete"]');
            const statusEl = detailEl.querySelector('[data-voice="preview-status"]');
            const audioEl = detailEl.querySelector('[data-voice="preview-audio"]');
            const dlLink = detailEl.querySelector('[data-voice="preview-download"]');
            const targetCharId = String(draftChar?.id || '').trim();
            const path = getPreviewPath(targetCharId);
            if (!path) {
                showToast(doc, '当前没有可删除的测试音频', 'info');
                return;
            }
            try {
                if (audioEl) {
                    audioEl.pause();
                    audioEl.removeAttribute('src');
                    audioEl.load();
                    audioEl.style.display = 'none';
                }
                const otherRefs = voiceIndexStore.countOtherVoiceRefs(path);
                if (otherRefs > 0) {
                    setPreviewPath(targetCharId, '');
                    if (dlLink) {
                        dlLink.removeAttribute('href');
                        dlLink.style.display = 'none';
                    }
                    if (delBtn) delBtn.style.display = 'none';
                    const msg = `该试听音频已被 ${otherRefs} 处聊天槽位引用，已保留磁盘文件`;
                    if (statusEl) statusEl.textContent = msg;
                    showToast(doc, msg, 'info');
                    return;
                }
                await deleteAudio(path);
                await voiceIndexStore.deleteIndexEntry(path).catch(() => {});
                setPreviewPath(targetCharId, '');
                if (dlLink) {
                    dlLink.removeAttribute('href');
                    dlLink.style.display = 'none';
                }
                if (delBtn) delBtn.style.display = 'none';
                if (statusEl) statusEl.textContent = '已删除测试音频';
                showToast(doc, '已删除测试音频', 'success');
            } catch (err) {
                showToast(doc, `删除失败：${err?.message || err}`, 'error');
            }
        });
    }

    // 基础输入绑定
    detailEl.querySelector('[data-base="kind"]')?.addEventListener('change', (e) => {
        const nextKind = e.target.value === 'npc' ? 'npc' : 'main';
        draftChar.kind = nextKind;
        const hasFields = draftChar.fields && Object.values(draftChar.fields).some(v => String(v ?? '').trim().length > 0);
        if (nextKind === 'npc' && !hasFields) {
            draftChar.imageEnabled = false;
            const imgCb = detailEl.querySelector('[data-base="image-enabled"]');
            if (imgCb) imgCb.checked = false;
        }
        updateSaveButtonState();
    });
    detailEl.querySelector('[data-base="image-enabled"]')?.addEventListener('change', (e) => {
        draftChar.imageEnabled = Boolean(e.target.checked);
        updateSaveButtonState();
    });
    detailEl.querySelector('[data-base="name"]')?.addEventListener('input', (e) => {
        draftChar.name = e.target.value;
        const stickyName = detailEl.querySelector('.sticky-module-name');
        if (stickyName) stickyName.textContent = draftChar.name || '未命名角色';
        updateSaveButtonState();
        renderCharacterDetailPreview(detailEl);
    });
    const groupSel = detailEl.querySelector('[data-base="group-select"]');
    const groupCustomInput = detailEl.querySelector('[data-base="group-custom"]');
    groupSel?.addEventListener('change', (e) => {
        const val = e.target.value;
        if (val === '__NEW__') {
            if (groupCustomInput) {
                groupCustomInput.style.display = '';
                groupCustomInput.value = '';
                groupCustomInput.focus();
            }
            draftChar.group = '';
            updateSaveButtonState();
        } else {
            if (groupCustomInput) groupCustomInput.style.display = 'none';
            draftChar.group = val;
            updateSaveButtonState();
        }
    });
    groupCustomInput?.addEventListener('input', (e) => {
        draftChar.group = e.target.value.trim();
        updateSaveButtonState();
    });
    detailEl.querySelector('[data-base="aliases"]')?.addEventListener('input', (e) => {
        draftChar.aliases = e.target.value.split(/[,，\n]/).map(s => s.trim()).filter(Boolean);
        updateSaveButtonState();
        renderCharacterDetailPreview(detailEl);
    });
    detailEl.querySelector('[data-base="extends"]')?.addEventListener('change', (e) => {
        const hadApp = hasCharacterAppearance(draftChar);
        draftChar.extendsCharId = e.target.value || '';
        const nowHasApp = hasCharacterAppearance(draftChar);
        if (!hadApp && nowHasApp) draftChar.imageEnabled = true;
        else if (hadApp && !nowHasApp) draftChar.imageEnabled = false;
        renderCharacterDetail();
    });
    detailEl.querySelector('[data-act="quick-new-outfit"]')?.addEventListener('click', () => {
        openQuickNewOutfitDialog();
    });
    detailEl.querySelector('[data-base="default-outfit"]')?.addEventListener('change', (e) => {
        const oid = e.target.value || '';
        draftChar.defaultOutfitId = oid;
        if (oid) {
            const set = new Set(Array.isArray(draftChar.outfitIds) ? draftChar.outfitIds : []);
            set.add(oid);
            draftChar.outfitIds = [...set];
        }
        renderCharacterDetail();
        updateSaveButtonState();
    });
    detailEl.querySelectorAll('[data-toggle-outfit]').forEach(btn => {
        btn.addEventListener('click', () => {
            const oid = btn.getAttribute('data-toggle-outfit');
            if (!oid) return;
            const list = Array.isArray(draftChar.outfitIds) ? [...draftChar.outfitIds] : [];
            const idx = list.indexOf(oid);
            if (idx >= 0) {
                list.splice(idx, 1);
                if (draftChar.defaultOutfitId === oid) draftChar.defaultOutfitId = '';
            } else {
                list.push(oid);
            }
            draftChar.outfitIds = list;
            renderCharacterDetail();
            updateSaveButtonState();
        });
    });
    detailEl.querySelector('[data-el="preview-outfit"]')?.addEventListener('change', (e) => {
        previewOutfitOverride = e.target.value || '';
        renderCharacterDetailPreview(detailEl);
    });

    // 头像库上传 / 拖拽 / 切换 / 生成 / 移除
    const fileInput = detailEl.querySelector('[data-el="avatar-file"]');
    const dropBox = detailEl.querySelector('[data-act="avatar-drop"]');

    const addAvatarToDraft = async (newPath, setAsActive = true, presetId = '') => {
        if (!newPath || !draftChar) return;
        const wasThisItemDirty = isItemDirty(draftChar.id);
        const curStore = getImageCharacterStore();
        const existsInStore = curStore.characters.some(c => c && c.id === draftChar.id);

        const nextPaths = Array.isArray(draftChar.avatarPaths) ? [...draftChar.avatarPaths] : [];
        if (draftChar.avatarPath && !nextPaths.includes(draftChar.avatarPath)) {
            nextPaths.unshift(draftChar.avatarPath);
        }
        if (!nextPaths.includes(newPath)) {
            nextPaths.push(newPath);
        }
        draftChar.avatarPaths = nextPaths;
        const cleanPresetRef = String(presetId || '').trim();
        if (cleanPresetRef) {
            draftChar.avatarPresetMap = {
                ...(draftChar.avatarPresetMap && typeof draftChar.avatarPresetMap === 'object' ? draftChar.avatarPresetMap : {}),
                [newPath]: cleanPresetRef,
            };
            setIndexedImageAssetMeta(newPath, { presetId: cleanPresetRef });
        }
        if (setAsActive || !draftChar.avatarPath) {
            draftChar.avatarPath = newPath;
        }

        if (!wasThisItemDirty && existsInStore && !getImageCharacterStoreError()) {
            try {
                const saved = upsertCharacter(normalizeCharacterEntry(draftChar));
                await saveImageCharacterStoreNow();
                const savedClone = cloneCharDraft(saved);
                draftMap.set(saved.id, savedClone);
                baselineMap.set(saved.id, JSON.stringify(savedClone));
                draftChar = savedClone;
                renderCharacterList();
                renderCharacterDetail();
                showToast(doc, `已存入角色头像库（共 ${saved.avatarPaths.length} 张）`, 'success');
                return;
            } catch (err) {
                errorLog('[ImageCharacters] 自动保存头像失败:', err);
            }
        }

        addDraftUploadedPath(draftChar.id, newPath);
        renderCharacterList();
        renderCharacterDetail();
        updateSaveButtonState();
        showToast(doc, '已加入角色头像库，请点击顶栏「保存」生效', 'info');
    };

    const handleAvatarFile = async (file) => {
        if (!file || !file.type?.startsWith('image/')) {
            showToast(doc, '请选择有效的图片文件', 'warning');
            return;
        }
        if (file.size > MAX_RAW_AVATAR_BYTES) {
            showToast(doc, '图片文件过大（上限 16MB）', 'error');
            return;
        }
        try {
            const b64 = await compressAvatarFile(file);
            if (!b64) {
                showToast(doc, '头像压缩失败', 'error');
                return;
            }
            const uploaded = await uploadImage({
                image: b64,
                format: 'jpeg',
                imageId: generateImageId('char_avatar'),
                folder: IMAGE_FOLDERS.images,
            });
            await addAvatarToDraft(uploaded.path, true);
        } catch (err) {
            showToast(doc, `上传头像失败：${err?.message || err}`, 'error');
        }
    };

    detailEl.querySelector('[data-act="avatar-pick"]')?.addEventListener('click', () => fileInput?.click());
    dropBox?.addEventListener('click', () => {
        if (effPaths.length > 0 && avatarUrl) {
            const startIdx = Math.max(0, effPaths.indexOf(effectiveAvatarPath));
            openAvatarGalleryLightbox(effPaths, startIdx, draftChar.name, draftChar.id, draftChar.avatarPresetMap);
        } else {
            fileInput?.click();
        }
    });
    dropBox?.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropBox.classList.add('dragover');
    });
    dropBox?.addEventListener('dragleave', () => dropBox.classList.remove('dragover'));
    dropBox?.addEventListener('drop', (e) => {
        e.preventDefault();
        dropBox.classList.remove('dragover');
        const file = e.dataTransfer?.files?.[0];
        if (file) handleAvatarFile(file);
    });
    fileInput?.addEventListener('change', () => {
        const file = fileInput.files?.[0];
        if (file) handleAvatarFile(file);
        fileInput.value = '';
    });

    detailEl.querySelector('[data-act="avatar-prev"]')?.addEventListener('click', () => {
        if (ownPaths.length < 2) return;
        const nextIdx = (activeOwnIdx - 1 + ownPaths.length) % ownPaths.length;
        draftChar.avatarPath = ownPaths[nextIdx];
        draftChar.avatarPaths = [...ownPaths];
        renderCharacterDetail();
        updateSaveButtonState();
    });
    detailEl.querySelector('[data-act="avatar-next"]')?.addEventListener('click', () => {
        if (ownPaths.length < 2) return;
        const nextIdx = (activeOwnIdx + 1) % ownPaths.length;
        draftChar.avatarPath = ownPaths[nextIdx];
        draftChar.avatarPaths = [...ownPaths];
        renderCharacterDetail();
        updateSaveButtonState();
    });
    detailEl.querySelectorAll('[data-avatar-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const idx = Number(btn.getAttribute('data-avatar-idx'));
            if (!Number.isInteger(idx) || idx < 0 || idx >= ownPaths.length) return;
            draftChar.avatarPath = ownPaths[idx];
            draftChar.avatarPaths = [...ownPaths];
            renderCharacterDetail();
            updateSaveButtonState();
        });
    });

    detailEl.querySelector('[data-act="avatar-generate"]')?.addEventListener('click', () => {
        const curStore = getImageCharacterStore();
        const normDraft = normalizeCharacterEntry(draftChar);
        const allWithDraft = curStore.characters.some(c => c && c.id === normDraft.id)
            ? curStore.characters.map(c => (c && c.id === normDraft.id ? normDraft : c))
            : [...curStore.characters, normDraft];
        openCharacterAvatarGenerator(doc, {
            character: normDraft,
            fields: curStore.fields,
            allCharacters: allWithDraft,
            onSaveAvatar: async ({ path, setAsActive, presetId }) => {
                await addAvatarToDraft(path, setAsActive, presetId);
            },
        });
    });

    detailEl.querySelector('[data-act="avatar-remove-current"]')?.addEventListener('click', () => {
        if (ownPaths.length === 0) return;
        const removeIdx = Math.max(0, ownPaths.indexOf(normDraftForEff.avatarPath));
        const nextPaths = ownPaths.filter((_, i) => i !== removeIdx);
        draftChar.avatarPaths = nextPaths;
        draftChar.avatarPath = nextPaths[Math.min(removeIdx, Math.max(0, nextPaths.length - 1))] || '';
        renderCharacterDetail();
        updateSaveButtonState();
    });

    // 创建变体 / 复制 / 删除角色
    detailEl.querySelector('[data-act="create-variant"]')?.addEventListener('click', async () => {
        if (getImageCharacterStoreError()) return;
        if (isItemDirty(draftChar.id)) {
            const ok = await confirmWithDialog(doc, {
                title: '当前角色有未保存修改',
                message: `「${draftChar?.name || ''}」有未保存改动，是否先保存后再创建变体？`,
                confirmText: '保存并创建变体',
                cancelText: '取消',
            });
            if (!ok) return;
            await handleSaveCharacter();
        }
        const existingNames = new Set(getImageCharacterStore().characters.map(c => c.name));
        const baseName = String(draftChar?.name || '角色').trim() || '角色';
        let variantName = `${baseName}（变体）`;
        let suffix = 2;
        while (existingNames.has(variantName)) {
            variantName = `${baseName}（变体 ${suffix++}）`;
        }
        const variant = upsertCharacter({
            id: createCharacterId(),
            name: variantName,
            group: '',
            extendsCharId: draftChar.id,
            aliases: [],
            avatarPath: '',
            avatarPaths: [],
            fields: {},
            defaultOverrides: {},
        });
        await saveImageCharacterStoreNow().catch(() => {});
        selectCharacter(variant.id);
        renderHostCardTree();
        renderBindingBar();
        showToast(doc, `已基于「${baseName}」创建变体，可按需覆盖字段并选择分组`, 'success');
    });

    detailEl.querySelector('[data-act="duplicate-char"]')?.addEventListener('click', async () => {
        if (getImageCharacterStoreError()) return;
        const copy = cloneCharDraft({
            ...draftChar,
            id: createCharacterId(),
            name: `${draftChar.name || '角色'} (副本)`,
        });
        upsertCharacter(copy);
        await saveImageCharacterStoreNow().catch(() => {});
        selectCharacter(copy.id);
        renderHostCardTree();
        renderBindingBar();
        renderFilterBar();
        renderCharacterList();
        showToast(doc, `已复制角色「${copy.name}」`, 'success');
    });

    detailEl.querySelector('[data-act="delete-char"]')?.addEventListener('click', async () => {
        if (getImageCharacterStoreError()) return;
        const dependents = getImageCharacterStore().characters.filter(c => c && c.extendsCharId === draftChar.id);
        const baseHint = '将同时移除该角色在角色卡默认与聊天覆盖中的激活绑定。';
        const depHint = dependents.length > 0
            ? `\n注意：有 ${dependents.length} 个变体角色（${dependents.slice(0, 3).map(v => v.name).join('、')}${dependents.length > 3 ? '…' : ''}）正继承此角色，删除后这些变体将提示“基底缺失”。`
            : '';
        const ok = await confirmWithDialog(doc, {
            title: '删除角色',
            message: `确定永久删除角色「${draftChar.name}」吗？`,
            hint: baseHint + depHint,
            confirmText: '删除角色',
        });
        if (!ok) return;
        const targetId = draftChar.id;
        const prevSaved = getImageCharacterStore().characters.find(c => c && c.id === targetId);
        const cleanupCandidates = [
            ...collectCharacterAvatarPaths(prevSaved),
            ...collectCharacterAvatarPaths(draftChar),
            ...getDraftUploadedPaths(targetId),
        ];
        draftMap.delete(targetId);
        baselineMap.delete(targetId);
        voiceDraftMap.delete(targetId);
        voiceBaselineMap.delete(targetId);
        draftUploadedAvatarPathsById.delete(targetId);
        deleteCharacter(targetId, { skipCoreSync: true });
        await saveImageCharacterStoreNow().catch(() => {});
        if (characterStore.isCharacterStoreLoaded() && !characterStore.getCharacterStoreError()) {
            characterStore.deleteCoreCharacter(targetId);
            await characterStore.saveCharacterStoreNow().catch(() => {});
        }
        const linkedVoice = voiceProfileStore.getVoiceForCharacter(prevSaved || draftChar);
        if (linkedVoice && (linkedVoice.charId === targetId || linkedVoice.name === (prevSaved?.name || draftChar?.name))) {
            try {
                voiceProfileStore.deleteVoice(linkedVoice.id);
                await voiceProfileStore.saveVoiceProfileStoreNow().catch(() => {});
            } catch { /* 忽略 */ }
        }
        await cleanupOrphanAvatars(cleanupCandidates);
        selectedCharId = '';
        draftChar = null;
        const remaining = getImageCharacterStore().characters;
        if (remaining.length > 0) {
            selectCharacter(remaining[0].id);
        } else {
            renderCharacterDetail();
        }
        renderHostCardTree();
        renderBindingBar();
        renderFilterBar();
        renderCharacterList();
        updateBindingsButtonBadge();
        showToast(doc, '已删除角色', 'success');
    });

    // 字段输入与单角色 override 绑定
    detailEl.querySelectorAll('[data-val-for]').forEach((ta) => {
        ta.addEventListener('input', () => {
            const hadApp = hasCharacterAppearance(draftChar);
            const fid = ta.getAttribute('data-val-for');
            draftChar.fields ||= {};
            const val = ta.value;
            if (val.trim()) draftChar.fields[fid] = val;
            else delete draftChar.fields[fid];
            const nowHasApp = hasCharacterAppearance(draftChar);
            if (!hadApp && nowHasApp) {
                draftChar.imageEnabled = true;
                const imgCb = detailEl.querySelector('[data-base="image-enabled"]');
                if (imgCb) imgCb.checked = true;
            } else if (hadApp && !nowHasApp) {
                draftChar.imageEnabled = false;
                const imgCb = detailEl.querySelector('[data-base="image-enabled"]');
                if (imgCb) imgCb.checked = false;
            }
            updateSaveButtonState();
            renderCharacterDetailPreview(detailEl);
        });
    });

    detailEl.querySelectorAll('[data-override-for]').forEach((sel) => {
        sel.addEventListener('change', () => {
            const fid = sel.getAttribute('data-override-for');
            draftChar.defaultOverrides ||= {};
            if (sel.value === 'on' || sel.value === 'off') {
                draftChar.defaultOverrides[fid] = sel.value;
            } else {
                delete draftChar.defaultOverrides[fid];
            }
            updateSaveButtonState();
            renderCharacterDetailPreview(detailEl);
        });
    });

    // 预览三维度切换
    detailEl.querySelectorAll('[data-preview-dim]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const dim = btn.getAttribute('data-preview-dim');
            const val = btn.getAttribute('data-preview-val');
            previewDims[dim] = val;
            detailEl.querySelectorAll(`[data-preview-dim="${dim}"]`).forEach(b => {
                b.classList.toggle('active', b === btn);
            });
            renderCharacterDetailPreview(detailEl);
        });
    });

    renderCharacterDetailPreview(detailEl);
    updateSaveButtonState();
}

function selectCharacter(charId) {
    if (selectedCharId && selectedCharId !== charId && !isItemDirty(selectedCharId)) {
        draftMap.delete(selectedCharId);
        baselineMap.delete(selectedCharId);
        voiceDraftMap.delete(selectedCharId);
        voiceBaselineMap.delete(selectedCharId);
    }

    if (!charId) {
        selectedCharId = '';
        draftChar = null;
    } else if (draftMap.has(charId)) {
        selectedCharId = charId;
        draftChar = draftMap.get(charId);
    } else {
        const imgHit = (getImageCharacterStore().characters || []).find(c => c && c.id === charId) || null;
        const coreHit = (!imgHit && characterStore.isCharacterStoreLoaded() && !characterStore.getCharacterStoreError())
            ? characterStore.getCoreCharacterById(charId)
            : null;
        const hit = imgHit || (coreHit ? {
            id: coreHit.id,
            name: coreHit.name,
            aliases: coreHit.aliases,
            group: coreHit.group,
            kind: coreHit.kind || 'npc',
            avatarPath: coreHit.avatarPath || '',
            avatarPaths: coreHit.avatarPath ? [coreHit.avatarPath] : [],
            imageEnabled: false,
            fields: {},
            defaultOverrides: {},
        } : null);
        if (!hit) {
            selectedCharId = '';
            draftChar = null;
        } else {
            const clone = cloneCharDraft(hit);
            draftMap.set(hit.id, clone);
            baselineMap.set(hit.id, JSON.stringify(clone));
            selectedCharId = hit.id;
            draftChar = clone;
        }
    }
    renderFilterBar();
    renderCharacterList();
    renderCharacterDetail();
}

async function handleSaveCharacter() {
    if (getImageCharacterStoreError()) return;
    const dirtyIds = getDirtyIds();
    if (dirtyIds.length === 0) return;

    for (const id of dirtyIds) {
        const draft = draftMap.get(id);
        if (!String(draft?.name || '').trim()) {
            selectCharacter(id);
            showToast(doc, '请填写角色名称', 'warning');
            return;
        }
    }

    try {
        const storeChars = getImageCharacterStore().characters || [];
        const cleanupCandidates = [...getAllDraftUploadedPaths()];
        const useCore = characterStore.isCharacterStoreLoaded() && !characterStore.getCharacterStoreError();
        let anyCharSaved = false;
        let anyCoreSaved = false;
        let anyVoiceSaved = false;

        for (const id of dirtyIds) {
            const charDirty = isCharOnlyDirty(id);
            const voiceDirty = isVoiceDraftDirty(id);
            const prevSaved = storeChars.find(c => c && c.id === id);
            const charDraft = draftMap.get(id) || prevSaved;
            if (!charDraft) continue;

            const hasImageFields = charDraft.fields && Object.values(charDraft.fields).some(v => String(v ?? '').trim().length > 0);
            const needsImageStore = Boolean(prevSaved)
                || charDraft.imageEnabled !== false
                || hasImageFields
                || (Array.isArray(charDraft.avatarPaths) && charDraft.avatarPaths.length > 0)
                || (Array.isArray(charDraft.outfitIds) && charDraft.outfitIds.length > 0)
                || Boolean(charDraft.extendsCharId);

            if (charDirty && useCore) {
                characterStore.upsertCoreCharacter({
                    id,
                    name: charDraft.name,
                    aliases: Array.isArray(charDraft.aliases) ? charDraft.aliases : [],
                    group: charDraft.group || '',
                    kind: charDraft.kind === 'npc' ? 'npc' : 'main',
                    avatarPath: charDraft.avatarPath || '',
                });
                anyCoreSaved = true;
            }

            if (charDirty && needsImageStore) {
                cleanupCandidates.push(...collectCharacterAvatarPaths(prevSaved));
                upsertCharacter(normalizeCharacterEntry(charDraft), { skipCoreSync: useCore });
                anyCharSaved = true;
            }

            const existingVoice = voiceProfileStore.getVoiceForCharacter(charDraft) || voiceProfileStore.getVoiceForCharacter(prevSaved);
            if (voiceDirty || (charDirty && existingVoice)) {
                const vDraft = voiceDraftMap.get(id) || buildVoiceDraftFromEntry(existingVoice, charDraft);
                const nextVoice = normalizeVoiceEntry({
                    ...vDraft,
                    id: vDraft.id || existingVoice?.id || createVoiceId(),
                    charId: id,
                    name: charDraft.name,
                    aliases: Array.isArray(charDraft.aliases) ? charDraft.aliases : [],
                    avatarPath: String(vDraft.avatarPath || charDraft.avatarPath || '').trim(),
                });
                voiceProfileStore.upsertVoice(nextVoice);
                anyVoiceSaved = true;
            }
        }

        if (anyCoreSaved) {
            await characterStore.saveCharacterStoreNow();
        }
        if (anyCharSaved) {
            await saveImageCharacterStoreNow();
        }
        if (anyVoiceSaved) {
            await voiceProfileStore.saveVoiceProfileStoreNow();
        }
        draftMap.clear();
        baselineMap.clear();
        voiceDraftMap.clear();
        voiceBaselineMap.clear();
        draftUploadedAvatarPathsById.clear();
        if (anyCharSaved) {
            await cleanupOrphanAvatars(cleanupCandidates);
        }

        if (selectedCharId) {
            const fresh = (getImageCharacterStore().characters || []).find(c => c && c.id === selectedCharId);
            if (fresh) {
                const freshClone = cloneCharDraft(fresh);
                draftMap.set(fresh.id, freshClone);
                baselineMap.set(fresh.id, JSON.stringify(freshClone));
                draftChar = freshClone;
            } else {
                selectedCharId = '';
                draftChar = null;
            }
        } else {
            draftChar = null;
        }

        renderHostCardTree();
        renderBindingBar();
        renderFilterBar();
        renderCharacterList();
        renderCharacterDetail();
        showSavedFeedback();
        if (dirtyIds.length > 1) {
            showToast(doc, `已保存 ${dirtyIds.length} 个角色`, 'success');
        }
    } catch (err) {
        showToast(doc, `保存角色失败：${err?.message || err}`, 'error');
    }
}

async function handleCreateCharacter() {
    if (getImageCharacterStoreError()) return;

    const existingNames = new Set(getMergedCharacters().map(c => c.name));
    let idx = getImageCharacterStore().characters.length + 1;
    let name = `新角色 ${idx}`;
    while (existingNames.has(name)) {
        idx += 1;
        name = `新角色 ${idx}`;
    }

    const initialGroup = (filterGroup && filterGroup !== UNGROUPED_KEY) ? filterGroup : '';
    const isNpcFilter = filterKind === 'npc';
    const newId = createCharacterId();
    const useCore = characterStore.isCharacterStoreLoaded() && !characterStore.getCharacterStoreError();
    let created;
    if (isNpcFilter && useCore) {
        created = characterStore.upsertCoreCharacter({
            id: newId,
            name,
            group: initialGroup,
            kind: 'npc',
            aliases: [],
            avatarPath: '',
        });
        const editState = getBindingEditingState();
        if (!editState.isGlobal && (editState.hasChat || editState.hasCard)) {
            const nextIds = [...new Set([...editState.editingIds, created.id])];
            if (editState.hasChat) characterStore.setCoreChatOverrideBinding(editState.ctx.chatId, nextIds);
            else if (editState.hasCard) characterStore.setCoreCardDefaultBinding(editState.ctx.cardKey, nextIds);
        }
        await characterStore.saveCharacterStoreNow().catch(() => {});
    } else {
        created = upsertCharacter({
            id: newId,
            name,
            group: initialGroup,
            kind: 'main',
            imageEnabled: false,
            aliases: [],
            avatarPath: '',
            avatarPaths: [],
            fields: {},
            defaultOverrides: {},
        });

        // 若当前选中了某个角色卡/聊天（非全局），顺便为其激活新建的角色
        const editState = getBindingEditingState();
        if (!editState.isGlobal && (editState.hasChat || editState.hasCard)) {
            const nextIds = [...new Set([...editState.editingIds, created.id])];
            if (useCore) {
                if (editState.hasChat) characterStore.setCoreChatOverrideBinding(editState.ctx.chatId, nextIds);
                else if (editState.hasCard) characterStore.setCoreCardDefaultBinding(editState.ctx.cardKey, nextIds);
                characterStore.saveCharacterStoreNow().catch(() => {});
            }
            if (editState.hasChat) setChatOverrideBinding(editState.ctx.chatId, nextIds, { skipCoreSync: useCore });
            else if (editState.hasCard) setCardDefaultBinding(editState.ctx.cardKey, nextIds, { skipCoreSync: useCore });
        }

        await saveImageCharacterStoreNow().catch(() => {});
    }

    selectCharacter(created.id);
    renderHostCardTree();
    renderBindingBar();
    updateBindingsButtonBadge();
    showToast(doc, `已创建角色「${created.name}」`, 'success');
}

function openCharLibPreviewDialog() {
    if (!doc || !doc.body) return;
    doc.querySelector('dialog.np-charlib-dialog')?.remove();

    const { store, isGlobal, ctx: scopeCtx, active: scopeActive } = getBindingEditingState();
    let characters;
    let sourceText;
    if (isGlobal) {
        const live = getActiveCharacters();
        characters = live.characters;
        sourceText = live.source === 'chat'
            ? `当前聊天独立覆盖 (${live.context.chatLabel || live.context.chatId})`
            : (live.source === 'card' ? `当前角色卡默认 (${live.context.cardLabel || live.context.cardKey})` : '当前聊天未激活任何角色');
    } else {
        const charMap = new Map(store.characters.map(c => [c.id, c]));
        characters = (scopeActive.charIds || []).map(id => charMap.get(id)).filter(Boolean);
        sourceText = scopeActive.source === 'chat'
            ? `聊天独立覆盖 (${scopeCtx.cardLabel} · ${scopeCtx.chatFile})`
            : (scopeActive.source === 'card' ? `角色卡默认 (${scopeCtx.cardLabel})` : `${scopeCtx.cardLabel} 未激活任何角色`);
    }
    const outfitLive = isGlobal
        ? getActiveOutfits()
        : getActiveOutfits({ cardKey: scopeCtx.cardKey, chatId: scopeCtx.chatId });
    const charDir = buildCharLibDirectory(
        characters,
        store.fields,
        store.characters,
        getImageOutfitStore(),
        { allowedOutfitIds: new Set(outfitLive.outfitIds) },
    );
    const outfitDir = buildOutfitLibDirectory(outfitLive.outfits);
    const dirText = [charDir, outfitDir].filter(Boolean).join('\n');
    const showVoicePreview = configManager.isVoiceEnabled();
    const voiceMapped = showVoicePreview
        ? resolveVoicesFromActiveCharacters(voiceProfileStore.getVoiceProfileStore(), {
            characters,
            source: (isGlobal ? 'card' : (scopeActive.source === 'chat' ? 'chat' : 'card')),
        })
        : null;
    const voiceDirText = voiceMapped?.voices?.length ? formatVoiceLibCatalog(voiceMapped.voices) : '';

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-charlib-dialog';

    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>规划 AI 角色目录预览 (<code>{{ccore_image::charlib}}</code>${showVoicePreview ? ` / <code>{{ccore_voice::voicelib}}</code>` : ''})</h3>
                <div class="np-field-dialog-sub">当前生效来源：${escapeHtml(sourceText)} · 激活角色 ${characters.length} 人 · 激活服装 ${outfitLive.outfits.length} 套</div>
            </div>
            <button type="button" class="header-close-btn" data-act="close">✕</button>
        </div>
        <div class="np-field-dialog-body">
            <pre class="np-charlib-preview-pre">${escapeHtml(dirText || '（当前上下文未激活任何角色，规划提示词中 {{ccore_image::charlib}} 为空）')}</pre>
            ${showVoicePreview ? `
                <div style="margin-top:12px;">
                    <div class="np-field-dialog-sub" style="margin-bottom:4px;">配音目录 (<code>{{ccore_voice::voicelib}}</code>)</div>
                    <pre class="np-charlib-preview-pre">${escapeHtml(voiceDirText || '（当前上下文未激活任何角色，将回退全库或默认音色）')}</pre>
                </div>
            ` : ''}
        </div>
        <div class="np-field-dialog-foot">
            <div class="np-field-dialog-foot-left">
                <button type="button" class="btn-secondary" data-act="copy" ${dirText ? '' : 'disabled'}>复制目录文本</button>
            </div>
            <div class="np-field-dialog-foot-right">
                <button type="button" class="btn-primary" data-act="close">关闭</button>
            </div>
        </div>
    `;

    const close = () => {
        try { if (dialog.open) dialog.close(); } catch { /* 忽略 */ }
        dialog.remove();
    };
    dialog.querySelectorAll('[data-act="close"]').forEach(b => b.addEventListener('click', close));
    dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });
    dialog.querySelector('[data-act="copy"]')?.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(dirText);
            showToast(doc, '已复制角色目录文本', 'success');
        } catch {
            showToast(doc, '复制失败，请手动选择复制', 'warning');
        }
    });

    doc.body.appendChild(dialog);
    dialog.showModal();
}

function openBindingsManagerDialog() {
    if (!doc || !doc.body || getImageCharacterStoreError()) return;
    doc.querySelector('dialog.np-bind-dialog')?.remove();

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-bind-dialog';

    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>角色卡 / 聊天绑定管理与重映射</h3>
                <div class="np-field-dialog-sub">角色卡资产全局独立保存。若原角色卡在酒馆改名、重导或更换头像文件名导致旧绑定悬空，可在此一键迁移默认激活与全部聊天覆盖到新角色卡。</div>
            </div>
            <button type="button" class="header-close-btn" data-act="close">✕</button>
        </div>
        <div class="np-field-dialog-body" data-el="bind-list"></div>
        <div class="np-field-dialog-foot">
            <div class="np-field-dialog-foot-left">
                <span style="font-size:11.5px;opacity:0.75;" data-el="bind-summary"></span>
            </div>
            <div class="np-field-dialog-foot-right">
                <button type="button" class="btn-primary" data-act="close">关闭</button>
            </div>
        </div>
    `;

    const listEl = dialog.querySelector('[data-el="bind-list"]');
    const summaryEl = dialog.querySelector('[data-el="bind-summary"]');

    const renderRows = () => {
        const store = getImageCharacterStore();
        const knownCards = listKnownHostCards();
        const inspected = inspectBindingsAgainstCards(store.bindings, knownCards);
        const charNameMap = new Map(store.characters.map(c => [c.id, c.name]));
        const danglingTotal = inspected.filter(i => !i.exists).length;

        if (summaryEl) {
            summaryEl.textContent = `共 ${inspected.length} 条角色卡绑定记录（${danglingTotal} 条悬空）`;
        }

        listEl.innerHTML = '';
        if (inspected.length === 0) {
            const empty = doc.createElement('div');
            empty.className = 'np-field-empty';
            empty.textContent = '当前尚未配置任何角色卡默认绑定或聊天独立覆盖。';
            listEl.appendChild(empty);
            return;
        }

        for (const item of inspected) {
            const row = doc.createElement('div');
            row.className = `np-bind-row${item.exists ? '' : ' is-dangling'}`;
            const defaultNames = item.defaultCharIds.map(id => charNameMap.get(id) || id);
            const targetOptions = knownCards
                .filter(c => c.cardKey !== item.cardKey)
                .map(c => `<option value="${escapeHtml(c.cardKey)}">${c.isGroup ? '[群聊] ' : ''}${escapeHtml(c.label)} (${escapeHtml(c.cardKey)})</option>`)
                .join('');

            row.innerHTML = `
                <div class="np-bind-row-head">
                    <div class="np-bind-title-wrap">
                        <strong>${escapeHtml(item.label)}</strong>
                        <span class="np-bind-badge${item.exists ? '' : ' is-dangling'}">${item.exists ? (item.isGroup ? '群聊 · 正常' : '角色卡 · 正常') : '⚠ 原角色卡已改名或不存在（悬空）'}</span>
                    </div>
                    <button type="button" class="btn-secondary np-field-del-btn" data-act="del-binding">清理绑定</button>
                </div>
                <div class="np-bind-meta-line">
                    键名：<code>${escapeHtml(item.cardKey)}</code><br/>
                    默认激活 (${defaultNames.length})：${escapeHtml(defaultNames.join('、') || '无')} · 聊天独立覆盖：${item.chatOverrideCount} 条
                </div>
                <div class="np-bind-actions">
                    <select data-el="target-card">
                        <option value="">— 选择目标角色卡/群聊以迁移绑定 —</option>
                        ${targetOptions}
                    </select>
                    <button type="button" class="btn-secondary" data-act="remap-binding" ${targetOptions ? '' : 'disabled'}>重映射到此卡</button>
                </div>
            `;

            row.querySelector('[data-act="remap-binding"]')?.addEventListener('click', async () => {
                const targetKey = row.querySelector('[data-el="target-card"]')?.value || '';
                if (!targetKey) {
                    showToast(doc, '请先选择目标角色卡', 'warning');
                    return;
                }
                const targetCard = knownCards.find(c => c.cardKey === targetKey);
                const res = remapCardBinding(item.cardKey, targetKey, { merge: true });
                await saveImageCharacterStoreNow().catch(() => {});
                renderRows();
                renderHostCardTree();
                renderBindingBar();
                renderCharacterList();
                updateBindingsButtonBadge();
                showToast(
                    doc,
                    `已迁移至「${targetCard?.label || targetKey}」（默认:${res.movedCardDefault ? '已迁' : '无'}，聊天覆盖:${res.movedChatOverrides} 条）`,
                    'success',
                );
            });

            row.querySelector('[data-act="del-binding"]')?.addEventListener('click', async () => {
                const ok = await confirmWithDialog(doc, {
                    title: '清理绑定记录',
                    message: `确定删除「${item.label}」下的全部激活绑定记录吗？`,
                    hint: '仅删除角色卡默认与聊天覆盖绑定关系，不会删除角色库里的角色本体。',
                    confirmText: '确认清理',
                });
                if (!ok) return;
                deleteCardBinding(item.cardKey);
                await saveImageCharacterStoreNow().catch(() => {});
                renderRows();
                renderHostCardTree();
                renderBindingBar();
                renderCharacterList();
                updateBindingsButtonBadge();
                showToast(doc, '已清理该绑定记录', 'info');
            });

            listEl.appendChild(row);
        }
    };

    const close = () => {
        try { if (dialog.open) dialog.close(); } catch { /* 忽略 */ }
        dialog.remove();
    };
    dialog.querySelectorAll('[data-act="close"]').forEach(b => b.addEventListener('click', close));
    dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });

    renderRows();
    doc.body.appendChild(dialog);
    dialog.showModal();
}

function openQuickNewOutfitDialog() {
    if (!doc?.body || !draftChar) return;
    if (getImageOutfitStoreError()) {
        showToast(doc, '服装库读取失败，当前处于防误覆盖保护态。', 'error');
        return;
    }

    doc.querySelector('dialog.np-quick-outfit-dialog')?.remove();

    const existingGroups = listOutfitGroups(getImageOutfitStore().outfits || []);
    const defaultGroup = String(draftChar.group || '').trim();
    const groupOpts = [
        `<option value=""${!defaultGroup ? ' selected' : ''}>未分组</option>`,
        ...existingGroups.map(g => `<option value="${escapeHtml(g)}"${g === defaultGroup ? ' selected' : ''}>${escapeHtml(g)}</option>`),
        ...(defaultGroup && !existingGroups.includes(defaultGroup) ? [`<option value="${escapeHtml(defaultGroup)}" selected>${escapeHtml(defaultGroup)}</option>`] : []),
        '<option value="__NEW__">+ 新建分组…</option>',
    ].join('');

    const dlg = doc.createElement('dialog');
    dlg.className = 'np-field-dialog np-quick-outfit-dialog';
    dlg.style.width = 'min(520px, 92vw)';
    dlg.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>新建并关联服装</h3>
                <div class="np-field-dialog-sub">快速创建服装条目并自动关联到当前角色「${escapeHtml(draftChar.name || '未命名')}」。</div>
            </div>
            <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="np-field-dialog-body" style="display:flex;flex-direction:column;gap:8px;">
            <div class="form-group form-stacked">
                <label>服装名称 *</label>
                <input type="text" data-q="name" placeholder="例如：学院制服 / 休闲卫衣" />
            </div>
            <div class="form-group form-stacked">
                <label>分组</label>
                <select data-q="group-sel">${groupOpts}</select>
                <input type="text" data-q="group-custom" placeholder="输入新分组名…" style="display:none;margin-top:4px;" />
            </div>
            <div class="form-group form-stacked">
                <label>原作/同人服装 Tag (canon，可选)</label>
                <input type="text" data-q="canon" placeholder="知名作品制服/专属服装专有 Tag，日常留空" />
            </div>
            <div class="form-group form-stacked">
                <label>上装 (upper，可选)</label>
                <input type="text" data-q="upper" placeholder="white shirt, blazer, ribbon" />
            </div>
            <div class="form-group form-stacked">
                <label>下装 (lower，可选)</label>
                <input type="text" data-q="lower" placeholder="pleated skirt, knee highs, loafers" />
            </div>
            <div class="form-group form-stacked">
                <label>头饰 (headwear，可选)</label>
                <input type="text" data-q="headwear" placeholder="hair ribbon, beret" />
            </div>
            <div class="form-group form-stacked">
                <label>配饰 (accessories，可选)</label>
                <input type="text" data-q="accessories" placeholder="scarf, bag" />
            </div>
            <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;margin-top:4px;">
                <input type="checkbox" data-q="set-default" checked />
                <span>设为该角色默认服装</span>
            </label>
        </div>
        <div class="np-field-dialog-foot">
            <div class="np-field-dialog-foot-left"></div>
            <div class="np-field-dialog-foot-right">
                <button type="button" class="btn-secondary" data-act="cancel">取消</button>
                <button type="button" class="btn-primary" data-act="create">创建并关联</button>
            </div>
        </div>
    `;

    const groupSel = dlg.querySelector('[data-q="group-sel"]');
    const groupCustom = dlg.querySelector('[data-q="group-custom"]');
    groupSel?.addEventListener('change', () => {
        const isNew = groupSel.value === '__NEW__';
        if (groupCustom) groupCustom.style.display = isNew ? '' : 'none';
        if (isNew) groupCustom?.focus();
    });

    const close = () => {
        try { if (dlg.open) dlg.close(); } catch { /* 忽略 */ }
        dlg.remove();
    };

    dlg.querySelector('[data-act="create"]')?.addEventListener('click', async () => {
        const name = String(dlg.querySelector('[data-q="name"]')?.value || '').trim();
        if (!name) {
            showToast(doc, '请输入服装名称', 'warning');
            dlg.querySelector('[data-q="name"]')?.focus();
            return;
        }
        const group = groupSel?.value === '__NEW__'
            ? String(groupCustom?.value || '').trim()
            : String(groupSel?.value || '').trim();
        const fields = {};
        for (const fid of ['canon', 'upper', 'lower', 'headwear', 'accessories']) {
            const val = String(dlg.querySelector(`[data-q="${fid}"]`)?.value || '').trim();
            if (val) fields[fid] = val;
        }
        const setDefault = Boolean(dlg.querySelector('[data-q="set-default"]')?.checked);

        try {
            await outfitStoreReady().catch(() => {});
            const savedOutfit = upsertOutfit(normalizeOutfitEntry({
                id: createOutfitId(),
                name,
                group,
                fields,
            }));
            await saveImageOutfitStoreNow();

            const activeCardKey = (selectedHostScope && selectedHostScope !== GLOBAL_SCOPE_KEY) ? selectedHostScope : '';
            if (activeCardKey) {
                const binds = getOutfitBindings();
                const prevIds = Array.isArray(binds?.cardDefaults?.[activeCardKey])
                    ? binds.cardDefaults[activeCardKey]
                    : [];
                if (!prevIds.includes(savedOutfit.id)) {
                    setOutfitCardDefaultBinding(activeCardKey, [...prevIds, savedOutfit.id]);
                    await saveImageOutfitStoreNow();
                }
            }

            const ids = Array.isArray(draftChar.outfitIds) ? [...draftChar.outfitIds] : [];
            if (!ids.includes(savedOutfit.id)) ids.push(savedOutfit.id);
            draftChar.outfitIds = ids;
            if (setDefault) draftChar.defaultOutfitId = savedOutfit.id;

            renderCharacterDetail();
            updateSaveButtonState();
            showToast(doc, `已创建并关联服装「${savedOutfit.name}」`, 'success');
            close();
        } catch (err) {
            showToast(doc, `创建服装失败：${err?.message || err}`, 'error');
        }
    });

    dlg.querySelectorAll('[data-act="close"], [data-act="cancel"]').forEach(b => b.addEventListener('click', close));
    dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });

    doc.body.appendChild(dlg);
    dlg.showModal();
    dlg.querySelector('[data-q="name"]')?.focus();
}

function openAiAssistantForCharacters(preferredMode = null) {
    if (getImageCharacterStoreError()) return;
    const defaultGroup = (filterGroup && filterGroup !== UNGROUPED_KEY) ? filterGroup : '';
    const activeCardKey = (selectedHostScope && selectedHostScope !== GLOBAL_SCOPE_KEY) ? selectedHostScope : '';
    openCharacterAiAssistant(doc, {
        mode: preferredMode,
        character: draftChar ? normalizeCharacterEntry(draftChar) : null,
        defaultGroup,
        activeCardKey,
        onApplied: (savedChar) => {
            if (!savedChar?.id) return;
            const savedClone = cloneCharDraft(savedChar);
            draftMap.set(savedChar.id, savedClone);
            baselineMap.set(savedChar.id, JSON.stringify(savedClone));
            draftUploadedAvatarPathsById.delete(savedChar.id);
            selectedCharId = savedChar.id;
            draftChar = savedClone;
            renderHostCardTree();
            renderBindingBar();
            renderFilterBar();
            renderCharacterList();
            renderCharacterDetail();
        },
    });
}

function bindEventsOnce() {
    if (!doc) return;
    if (boundDoc !== doc) {
        boundDoc = doc;

    $('np-char-host-search')?.addEventListener('input', (e) => {
        hostSearchTerm = e.target.value || '';
        renderHostCardTree();
    });

    $('np-char-card-aside-toggle')?.addEventListener('click', () => {
        cardAsideCollapsed = !cardAsideCollapsed;
        saveBoolPref(CARD_ASIDE_COLLAPSED_KEY, cardAsideCollapsed);
        syncAsideLayoutState();
    });

    $('np-char-mobile-back')?.addEventListener('click', () => {
        doc.body.classList.remove('mobile-view-detail-characters');
    });

    $('np-char-sub-aside-toggle')?.addEventListener('click', () => {
        subAsideOpen = !subAsideOpen;
        saveBoolPref(SUB_ASIDE_OPEN_KEY, subAsideOpen);
        syncAsideLayoutState();
    });

    $('np-char-chat-select')?.addEventListener('change', (e) => {
        selectedChatFile = e.target.value || '';
        renderScopeHeader();
        renderFilterBar();
        renderCharacterList();
    });

    $('np-char-voice-lang-select')?.addEventListener('change', async (e) => {
        const { isGlobal, ctx } = getBindingEditingState();
        if (isGlobal || !ctx.cardKey) return;
        const val = String(e.target.value || '').trim();
        const voiceCfg = configManager.getVoiceConfig();
        const nextMap = { ...(voiceCfg?.prompt?.cardTargetLanguages || {}) };
        if (val) {
            nextMap[ctx.cardKey] = val;
        } else {
            delete nextMap[ctx.cardKey];
        }
        const nextCfg = {
            ...voiceCfg,
            prompt: {
                ...(voiceCfg?.prompt || {}),
                cardTargetLanguages: nextMap,
            },
        };
        await configManager.setVoiceConfig(nextCfg);
        window.dispatchEvent(new CustomEvent('ccore-voice-config-changed'));
        if (draftChar && activeCharDetailTab === 'voice') {
            renderCharacterDetail();
        }
        const desc = val ? `已将当前角色卡配音语种设为 ${val}` : '已恢复当前角色卡配音语种跟随全局';
        showToast(doc, desc, 'success');
    });

    $('np-char-clear-chat-override')?.addEventListener('click', () => {
        const { isGlobal, ctx } = getBindingEditingState();
        if (isGlobal || !ctx.chatId) return;
        const useCore = characterStore.isCharacterStoreLoaded() && !characterStore.getCharacterStoreError();
        if (useCore) {
            characterStore.setCoreChatOverrideBinding(ctx.chatId, null);
            characterStore.saveCharacterStoreNow().catch(() => {});
        }
        setChatOverrideBinding(ctx.chatId, null, { skipCoreSync: useCore });
        saveImageCharacterStoreNow().catch(() => {});
        renderHostCardTree();
        renderScopeHeader();
        renderFilterBar();
        renderCharacterList();
        updateBindingsButtonBadge();
        showToast(doc, '已恢复当前聊天跟随角色卡默认激活', 'info');
    });

    $('np-char-search')?.addEventListener('input', (e) => {
        searchTerm = e.target.value || '';
        renderCharacterList();
    });

    $('np-char-new')?.addEventListener('click', handleCreateCharacter);
    $('np-char-save')?.addEventListener('click', handleSaveCharacter);
    $('np-char-preview-lib')?.addEventListener('click', openCharLibPreviewDialog);
    $('np-char-bindings-btn')?.addEventListener('click', openBindingsManagerDialog);
    $('np-char-ai-btn')?.addEventListener('click', () => {
        openAiAssistantForCharacters();
    });

    $('np-char-fields-btn')?.addEventListener('click', () => {
        if (getImageCharacterStoreError()) return;
        const store = getImageCharacterStore();
        openFieldManagerDialog(doc, {
            fields: store.fields,
            characters: store.characters,
            onSave: async (nextFields) => {
                try {
                    replaceFields(nextFields);
                    await saveImageCharacterStoreNow();
                    renderCharacterDetail();
                    showToast(doc, `已保存 ${nextFields.length} 个字段定义`, 'success');
                    return true;
                } catch (err) {
                    showToast(doc, `保存字段失败：${err?.message || err}`, 'error');
                    return false;
                }
            },
        });
    });
    }

    if (windowListenersBound) return;
    windowListenersBound = true;

    window.addEventListener(IMAGE_OUTFITS_EVENT, () => {
        if (!doc) return;
        const active = doc.querySelector('.content-area .view-section.active');
        if (active?.id === 'view-characters' && draftChar) {
            renderCharacterDetail();
        }
    });

    window.addEventListener(VOICE_PROFILES_EVENT, () => {
        if (!doc) return;
        for (const id of [...voiceDraftMap.keys()]) {
            if (!isVoiceDraftDirty(id)) {
                voiceDraftMap.delete(id);
                voiceBaselineMap.delete(id);
            }
        }
        const active = doc.querySelector('.content-area .view-section.active');
        if (active?.id === 'view-characters') {
            renderCharacterList();
            if (draftChar && !isVoiceDraftDirty(draftChar.id)) {
                renderCharacterDetail();
            }
        }
    });

    window.addEventListener('ccore-voice-config-changed', () => {
        if (!doc) return;
        const active = doc.querySelector('.content-area .view-section.active');
        if (active?.id === 'view-characters') {
            renderCharacterList();
            if (draftChar) renderCharacterDetail();
        }
    });

    window.addEventListener(CHARACTERS_EVENT, () => {
        if (!doc) return;
        const active = doc.querySelector('.content-area .view-section.active');
        if (active?.id === 'view-characters') {
            renderHostCardTree();
            renderBindingBar();
            renderFilterBar();
            renderCharacterList();
            updateBindingsButtonBadge();
        }
    });

    window.addEventListener(IMAGE_CHARACTERS_EVENT, () => {
        if (!doc) return;
        const chars = getImageCharacterStore().characters || [];
        const charById = new Map(chars.map(c => [c.id, c]));
        for (const id of [...draftMap.keys()]) {
            if (!charById.has(id)) {
                draftMap.delete(id);
                baselineMap.delete(id);
                draftUploadedAvatarPathsById.delete(id);
            } else if (!isItemDirty(id)) {
                const freshClone = cloneCharDraft(charById.get(id));
                draftMap.set(id, freshClone);
                baselineMap.set(id, JSON.stringify(freshClone));
            }
        }
        if (selectedCharId && draftMap.has(selectedCharId)) {
            draftChar = draftMap.get(selectedCharId);
        } else if (selectedCharId && !charById.has(selectedCharId)) {
            selectedCharId = '';
            draftChar = null;
        }
        renderStoreErrorBanner();
        renderHostCardTree();
        renderBindingBar();
        renderFilterBar();
        renderCharacterList();
        updateBindingsButtonBadge();
        if (selectedCharId && !isItemDirty(selectedCharId)) {
            renderCharacterDetail();
        }
    });
}

/**
 * 刷新「角色库」Tab 视图（切到 tab 或重新打开抽屉时调用）
 * @param {Document} [iframeDocument]
 */
export async function refreshImageCharacters(iframeDocument) {
    if (iframeDocument) doc = iframeDocument;
    if (!doc) return;

    if (!isImageCharacterStoreLoaded()) {
        await storeReady();
    }
    if (!isImageOutfitStoreLoaded()) {
        await outfitStoreReady().catch(() => {});
    }
    await characterStore.ready().catch(() => {});
    await voiceProfileStore.ready().catch(() => {});

    renderStoreErrorBanner();
    renderHostCardTree();
    renderBindingBar();
    updateBindingsButtonBadge();

    const chars = getImageCharacterStore().characters || [];
    const charById = new Map(chars.map(c => [c.id, c]));
    for (const id of [...draftMap.keys()]) {
        if (!charById.has(id)) {
            draftMap.delete(id);
            baselineMap.delete(id);
            draftUploadedAvatarPathsById.delete(id);
        } else if (!isItemDirty(id)) {
            const freshClone = cloneCharDraft(charById.get(id));
            draftMap.set(id, freshClone);
            baselineMap.set(id, JSON.stringify(freshClone));
        }
    }

    if (!selectedCharId && chars.length > 0) {
        selectedCharId = chars[0].id;
    } else if (selectedCharId && !charById.has(selectedCharId)) {
        selectedCharId = chars[0]?.id || '';
    }

    if (selectedCharId) {
        if (draftMap.has(selectedCharId)) {
            draftChar = draftMap.get(selectedCharId);
        } else if (charById.has(selectedCharId)) {
            const freshClone = cloneCharDraft(charById.get(selectedCharId));
            draftMap.set(selectedCharId, freshClone);
            baselineMap.set(selectedCharId, JSON.stringify(freshClone));
            draftChar = freshClone;
        } else {
            draftChar = null;
        }
    } else {
        draftChar = null;
    }

    renderFilterBar();
    renderCharacterList();
    renderCharacterDetail();
}

/**
 * 初始化「角色库」Tab
 * @param {Document} iframeDocument
 */
export function initImageCharacters(iframeDocument) {
    if (!iframeDocument) return;
    doc = iframeDocument;
    bindEventsOnce();
    refreshImageCharacters(doc);
}
