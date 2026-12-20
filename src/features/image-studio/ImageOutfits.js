// src/features/image-studio/ImageOutfits.js
// 文生图工作台「服装库」Tab：
// 三栏可折叠（与角色库完全一致）：ST 角色卡/群聊树（顶部固定「全局」） + 服装列表（支持激活勾选/筛选/分组） + 详情编辑（多图预览图库/7 字段分维度/试穿展开）。

import {
    IMAGE_OUTFITS_EVENT,
    ready as outfitStoreReady,
    isImageOutfitStoreLoaded,
    getImageOutfitStoreError,
    getImageOutfitStore,
    upsertOutfit,
    deleteOutfit,
    setOutfitCardDefaultBinding,
    setOutfitChatOverrideBinding,
    getActiveOutfits,
    remapOutfitCardBinding,
    deleteOutfitCardBinding,
    reloadImageOutfitStore,
    saveImageOutfitStoreNow,
} from '../../singleton/imageOutfitStore.js';
import {
    getImageCharacterStore,
    getCurrentBindingContext,
    listKnownHostCards,
    upsertCharacter,
    removeOutfitFromAllCharacters,
    saveImageCharacterStoreNow,
} from '../../singleton/imageCharacterStore.js';
import {
    OUTFIT_GROUPS,
    OUTFIT_GROUP_LABELS,
    OUTFIT_FIELDS,
    createOutfitId,
    normalizeOutfitEntry,
    setOutfitPreviewCharLink,
    listOutfitGroups,
    resolveActiveOutfitIds,
    inspectBindingsAgainstCards,
    findOrphanOutfitPreviewPaths,
    computeOutfitFieldStates,
} from '../../services/image/imageOutfitModel.js';
import { DIM_OPTIONS } from '../../services/image/imageCharacterModel.js';
import {
    resolveCharacterEntryCore,
    buildOutfitLibDirectory,
} from '../../services/image/characterResolverCore.js';
import {
    IMAGE_FOLDERS,
    generateImageId,
    uploadImage,
    deleteImage,
    toFetchUrl,
} from '../../shared/imageBridge.js';
import { getAvatarThumbUrl } from '../../shared/characterBridge.js';
import { fetchChatListForCharacter } from '../../core/foreignChatData.js';
import { openOutfitPreviewGenerator } from './OutfitPreviewGenerator.js';
import { openOutfitAiAssistant } from './OutfitAiAssistant.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';
import { errorLog } from '../../utils/logger.js';

const PREVIEW_MAX_EDGE = 768;
const PREVIEW_QUALITY = 0.86;
const MAX_RAW_PREVIEW_BYTES = 16 * 1024 * 1024;
const UNGROUPED_KEY = '__UNGROUPED__';
const GLOBAL_SCOPE_KEY = '__GLOBAL__';
const CARD_ASIDE_COLLAPSED_KEY = 'ccore_img_outfit_card_aside_collapsed';
const SUB_ASIDE_OPEN_KEY = 'ccore_img_outfit_sub_aside_open';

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
let selectedOutfitId = '';
let filterMode = 'all'; // 'all' | 'active'
let filterGroup = '';
let cardAsideCollapsed = loadBoolPref(CARD_ASIDE_COLLAPSED_KEY, false);
let subAsideOpen = loadBoolPref(SUB_ASIDE_OPEN_KEY, true);
const collapsedGroups = new Set();
const chatListCache = new Map();
const chatListLoading = new Set();

let draftOutfit = null;
const draftMap = new Map();
const baselineMap = new Map();
const draftUploadedPreviewPathsById = new Map();
let previewDims = { view: 'front', head: 'on', upper: 'sfw', lower: 'sfw' };
let previewTryOnCharId = '';

function addDraftUploadedPath(outfitId, path) {
    if (!outfitId || !path) return;
    let set = draftUploadedPreviewPathsById.get(outfitId);
    if (!set) {
        set = new Set();
        draftUploadedPreviewPathsById.set(outfitId, set);
    }
    set.add(path);
}

function getDraftUploadedPaths(outfitId) {
    const set = draftUploadedPreviewPathsById.get(outfitId);
    return set ? [...set] : [];
}

function getAllDraftUploadedPaths() {
    const out = [];
    for (const set of draftUploadedPreviewPathsById.values()) {
        out.push(...set);
    }
    return out;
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
    if (Array.isArray(when?.view) && when.view.length > 0) parts.push(`视角:${when.view.map(v => viewMap[v] || v).join('/')}`);
    if (Array.isArray(when?.head) && when.head.length > 0) parts.push(`头:${when.head.map(v => headMap[v] || v).join('/')}`);
    if (Array.isArray(when?.upper) && when.upper.length > 0) parts.push(`上:${when.upper.map(v => stateMap[v] || v).join('/')}`);
    if (Array.isArray(when?.lower) && when.lower.length > 0) parts.push(`下:${when.lower.map(v => stateMap[v] || v).join('/')}`);
    return parts.length > 0 ? parts.join(' · ') : '通用';
}

function cloneOutfitDraft(o) {
    return normalizeOutfitEntry(JSON.parse(JSON.stringify(o || {})));
}

function collectOutfitPreviewPaths(o) {
    if (!o || typeof o !== 'object') return [];
    const out = [];
    if (o.previewPath) out.push(o.previewPath);
    if (Array.isArray(o.previewPaths)) out.push(...o.previewPaths);
    return out;
}

async function cleanupOrphanPreviews(candidatePaths) {
    const store = getImageOutfitStore();
    const keepOutfits = [...(store.outfits || []), ...draftMap.values()];
    const orphans = findOrphanOutfitPreviewPaths(candidatePaths, keepOutfits);
    for (const p of orphans) {
        await deleteImage(p).catch((err) => {
            errorLog('[ImageOutfits] 清理孤立服装预览图失败:', p, err);
        });
    }
}

function isItemDirty(outfitId) {
    if (!outfitId || !draftMap.has(outfitId)) return false;
    const draft = draftMap.get(outfitId);
    const baseline = baselineMap.get(outfitId);
    if (!draft || !baseline) return false;
    return JSON.stringify(normalizeOutfitEntry(draft)) !== baseline;
}

function getDirtyIds() {
    const ids = [];
    for (const id of draftMap.keys()) {
        if (isItemDirty(id)) ids.push(id);
    }
    return ids;
}

function isDraftDirty() {
    return getDirtyIds().length > 0;
}

function getMergedOutfits() {
    const base = getImageOutfitStore().outfits || [];
    const merged = [];
    const seen = new Set();
    for (const o of base) {
        if (!o?.id) continue;
        seen.add(o.id);
        merged.push(draftMap.has(o.id) ? normalizeOutfitEntry(draftMap.get(o.id)) : o);
    }
    for (const [id, draft] of draftMap.entries()) {
        if (!seen.has(id) && draft) {
            merged.push(normalizeOutfitEntry(draft));
        }
    }
    return merged;
}

function syncActiveListItemDom() {
    if (!selectedOutfitId) return;
    const listEl = $('np-outfit-list');
    if (!listEl) return;
    const row = [...listEl.querySelectorAll('.np-char-list-item')].find(
        el => el.dataset.outfitId === selectedOutfitId,
    );
    if (!row) return;
    row.classList.toggle('is-dirty', isItemDirty(selectedOutfitId));
    const nameEl = row.querySelector('.module-item-name');
    if (nameEl && draftOutfit) {
        const nextName = draftOutfit.name || '未命名服装';
        if (nameEl.textContent !== nextName) nameEl.textContent = nextName;
    }
}

function updateSaveButtonState() {
    const saveBtn = $('np-outfit-save');
    if (saveBtn) {
        const hasErr = Boolean(getImageOutfitStoreError());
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
    const btn = $('np-outfit-bindings-btn');
    if (!btn) return;
    const store = getImageOutfitStore();
    const inspected = inspectBindingsAgainstCards(store.bindings, listKnownHostCards());
    const danglingCount = inspected.filter(item => !item.exists).length;
    btn.textContent = danglingCount > 0 ? `绑定管理 (${danglingCount} 悬空)` : '绑定管理';
    btn.classList.toggle('has-dangling', danglingCount > 0);
}

function showSavedFeedback() {
    const btn = $('np-outfit-save');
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

function syncAsideLayoutState() {
    const splitEl = $('np-outfit-split');
    const cardToggleBtn = $('np-outfit-card-aside-toggle');
    const subAsideEl = $('np-outfit-sub-aside');
    const subToggleBtn = $('np-outfit-aside-toggle');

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
        subToggleBtn.textContent = '服装列表';
        subToggleBtn.classList.toggle('active', subAsideOpen);
        subToggleBtn.title = subAsideOpen ? '收起服装列表' : '展开服装列表';
    }
}

function getBindingEditingState() {
    const store = getImageOutfitStore();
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
        ? '全局服装库'
        : (matchedCard?.label || (cardKey === liveCtx.cardKey ? liveCtx.cardLabel : '') || cardKey);

    const chatFile = (!isGlobal && selectedChatFile) ? selectedChatFile : '';
    const chatId = (!isGlobal && chatFile) ? `${cardKey}::${chatFile}` : '';
    const chatLabel = chatFile;

    const targetCtx = isGlobal
        ? liveCtx
        : { cardKey, cardLabel, chatId, chatFile, chatLabel };
    const active = resolveActiveOutfitIds(store, targetCtx);

    const chatOverrideExists = !isGlobal
        && Boolean(chatId)
        && Boolean(store.bindings?.chatOverrides)
        && Object.prototype.hasOwnProperty.call(store.bindings.chatOverrides, chatId);

    const editingIds = isGlobal
        ? []
        : (chatId
            ? (chatOverrideExists
                ? [...(store.bindings.chatOverrides[chatId] || [])]
                : [...active.outfitIds])
            : (Array.isArray(store.bindings?.cardDefaults?.[cardKey])
                ? [...store.bindings.cardDefaults[cardKey]]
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
    const listEl = $('np-outfit-host-list');
    if (!listEl) return;

    const { store, isGlobal, liveCtx, knownCards } = getBindingEditingState();
    const inspected = inspectBindingsAgainstCards(store.bindings, knownCards);
    const danglingList = inspected.filter(it => !it.exists);
    const kw = hostSearchTerm.trim().toLowerCase();

    listEl.innerHTML = '';

    // 顶部固定项：「全局」
    const globalItem = doc.createElement('div');
    globalItem.className = 'binding-tree-char';
    const globalRow = doc.createElement('div');
    globalRow.className = `binding-tree-row${isGlobal ? ' active' : ''}`;
    globalRow.title = '浏览并管理服装库中的全部服装（跨角色卡共享复用）';
    globalRow.innerHTML = `
        <span class="binding-tree-avatar">🌐</span>
        <span class="binding-tree-name">全局</span>
        <span class="np-char-host-count">${store.outfits.length}</span>
    `;
    globalRow.addEventListener('click', () => {
        selectedHostScope = GLOBAL_SCOPE_KEY;
        selectedChatFile = '';
        if (filterMode === 'active') filterMode = 'all';
        renderHostCardTree();
        renderScopeHeader();
        renderFilterBar();
        renderOutfitList();
    });
    globalItem.appendChild(globalRow);
    listEl.appendChild(globalItem);

    const sortedKnown = [...knownCards].sort((a, b) => {
        const aCur = a.cardKey === liveCtx.cardKey ? 0 : 1;
        const bCur = b.cardKey === liveCtx.cardKey ? 0 : 1;
        if (aCur !== bCur) return aCur - bCur;
        if (a.isGroup !== b.isGroup) return a.isGroup ? 1 : -1;
        return 0;
    });

    const filteredKnown = sortedKnown.filter(c => !kw || String(c.label || '').toLowerCase().includes(kw) || String(c.cardKey || '').toLowerCase().includes(kw));
    const filteredDangling = danglingList.filter(d => !kw || String(d.label || '').toLowerCase().includes(kw) || String(d.cardKey || '').toLowerCase().includes(kw));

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
            miss.title = '原角色卡已失联，可在「绑定管理」重映射';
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
            cnt.title = `默认激活 ${stats.cardDefaultCount} 套 · 聊天覆盖 ${stats.overrideCount} 条`;
            row.appendChild(cnt);
        }

        row.addEventListener('click', () => {
            selectedHostScope = card.cardKey;
            selectedChatFile = (liveCtx.cardKey === card.cardKey && liveCtx.chatFile) ? liveCtx.chatFile : '';
            if (card && !card.isGroup && !chatListCache.has(card.cardKey)) {
                ensureChatsLoadedForCard(card);
            }
            renderHostCardTree();
            renderScopeHeader();
            renderFilterBar();
            renderOutfitList();
        });
        item.appendChild(row);
        return item;
    };

    for (const c of filteredKnown) listEl.appendChild(createCardRow(c, false));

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
    if (liveCtx.cardKey === cardKey && liveCtx.chatFile) pushName(liveCtx.chatFile);
    const cached = chatListCache.get(cardKey);
    if (Array.isArray(cached)) {
        for (const item of cached) pushName(item?.name);
    }
    const prefix = `${cardKey}::`;
    for (const k of Object.keys(store.bindings?.chatOverrides || {})) {
        if (k.startsWith(prefix)) pushName(k.slice(prefix.length));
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
    const labelEl = $('np-outfit-scope-label');
    const chatSel = $('np-outfit-chat-select');
    const clearBtn = $('np-outfit-clear-chat-override');
    const pillEl = $('np-outfit-active-pill');
    if (!labelEl || !chatSel || !pillEl) return;

    const { store, isGlobal, ctx, liveCtx, matchedCard, active, chatOverrideExists, editingIds } = getBindingEditingState();

    if (isGlobal) {
        labelEl.textContent = '全局服装库';
        labelEl.title = '全局服装库';
        chatSel.hidden = true;
        if (clearBtn) clearBtn.hidden = true;
        pillEl.textContent = `全库 ${store.outfits.length} 套`;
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
        if (hasOv) tags.push(`已覆写 ${overrides[cid].length}套`);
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

    if (ctx.chatId) {
        pillEl.textContent = chatOverrideExists
            ? `${active.outfitIds.length} 套激活 · 聊天覆写`
            : `${active.outfitIds.length} 套激活 · 继承卡默认`;
    } else {
        pillEl.textContent = `${editingIds.length} 套 · 卡默认`;
    }

    if (matchedCard && !matchedCard.isGroup && !chatListCache.has(matchedCard.cardKey)) {
        ensureChatsLoadedForCard(matchedCard);
    }
}

function applyBindingIds(nextIds) {
    const { isGlobal, ctx } = getBindingEditingState();
    if (isGlobal) return;
    if (ctx.chatId) {
        setOutfitChatOverrideBinding(ctx.chatId, nextIds);
    } else if (ctx.cardKey) {
        setOutfitCardDefaultBinding(ctx.cardKey, nextIds);
    }
}

function compressPreviewFile(file) {
    return new Promise((resolve) => {
        if (!file || !file.type || !file.type.startsWith('image/')) return resolve(null);
        const reader = new FileReader();
        reader.onload = () => {
            const img = new Image();
            img.onload = () => {
                try {
                    const scale = Math.min(1, PREVIEW_MAX_EDGE / Math.max(img.width, img.height));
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
                    }, 'image/jpeg', PREVIEW_QUALITY);
                } catch (e) {
                    errorLog('[ImageOutfits] 预览图压缩失败:', e);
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

function renderErrorBanner() {
    const banner = $('np-outfit-error-banner');
    if (!banner) return;
    const err = getImageOutfitStoreError();
    if (!err) {
        banner.style.display = 'none';
        banner.innerHTML = '';
        return;
    }
    banner.style.display = 'flex';
    banner.innerHTML = `
        <span>⚠ 服装库文件读取失败，已进入防误覆盖保护态：${escapeHtml(err?.message || String(err))}</span>
        <button type="button" class="btn-secondary" id="np-outfit-retry-load">重试加载</button>
    `;
    banner.querySelector('#np-outfit-retry-load')?.addEventListener('click', async () => {
        await reloadImageOutfitStore();
        refreshImageOutfits(doc);
    });
}

function renderFilterBar() {
    const bar = $('np-outfit-filter-bar');
    if (!bar) return;
    const { isGlobal, editingIds } = getBindingEditingState();
    const outfits = getMergedOutfits();
    const groups = listOutfitGroups(outfits);
    const hasUngrouped = outfits.some(o => !String(o.group || '').trim());

    const modeTabs = !isGlobal
        ? `
            <div class="np-char-filter-tabs">
                <button type="button" class="np-when-chip${filterMode === 'all' ? ' active' : ''}" data-om="all">全部 (${outfits.length})</button>
                <button type="button" class="np-when-chip${filterMode === 'active' ? ' active' : ''}" data-om="active">已激活 (${editingIds.length})</button>
            </div>
        `
        : '';

    const groupChips = [];
    groupChips.push(`<button type="button" class="np-when-chip${filterGroup === '' ? ' active' : ''}" data-og="">全部分组</button>`);
    for (const g of groups) {
        const cnt = outfits.filter(o => o.group === g).length;
        groupChips.push(`<button type="button" class="np-when-chip${filterGroup === g ? ' active' : ''}" data-og="${escapeHtml(g)}">${escapeHtml(g)} (${cnt})</button>`);
    }
    if (hasUngrouped && groups.length > 0) {
        const cnt = outfits.filter(o => !String(o.group || '').trim()).length;
        groupChips.push(`<button type="button" class="np-when-chip${filterGroup === UNGROUPED_KEY ? ' active' : ''}" data-og="${UNGROUPED_KEY}">未分组 (${cnt})</button>`);
    }

    bar.innerHTML = `${modeTabs}<div class="np-when-chips" style="flex-wrap:wrap;gap:4px;">${groupChips.join('')}</div>`;
    bar.querySelectorAll('[data-om]').forEach(btn => {
        btn.addEventListener('click', () => {
            filterMode = btn.getAttribute('data-om') || 'all';
            renderFilterBar();
            renderOutfitList();
        });
    });
    bar.querySelectorAll('[data-og]').forEach(btn => {
        btn.addEventListener('click', () => {
            filterGroup = btn.getAttribute('data-og') || '';
            renderFilterBar();
            renderOutfitList();
        });
    });
}

function getOutfitRefCountByChar(outfitId) {
    const chars = getImageCharacterStore().characters || [];
    let cnt = 0;
    for (const ch of chars) {
        if (ch?.defaultOutfitId === outfitId || (Array.isArray(ch?.outfitIds) && ch.outfitIds.includes(outfitId))) {
            cnt += 1;
        }
    }
    return cnt;
}

function renderOutfitList() {
    const listEl = $('np-outfit-list');
    if (!listEl) return;

    const { isGlobal, hasChat, hasCard, editingIds } = getBindingEditingState();
    const outfits = getMergedOutfits();
    const checkedSet = new Set(editingIds);
    const hasErr = Boolean(getImageOutfitStoreError());
    const showCheckboxes = !isGlobal;
    const canToggleBinding = !isGlobal && !hasErr && (hasChat || hasCard);
    const kw = searchTerm.trim().toLowerCase();

    const filtered = outfits.filter((o) => {
        if (!isGlobal && filterMode === 'active' && !checkedSet.has(o.id)) return false;
        const g = String(o.group || '').trim();
        if (filterGroup === UNGROUPED_KEY && g) return false;
        if (filterGroup && filterGroup !== UNGROUPED_KEY && g !== filterGroup) return false;
        if (!kw) return true;
        return String(o.name || '').toLowerCase().includes(kw)
            || (Array.isArray(o.aliases) && o.aliases.some(a => String(a || '').toLowerCase().includes(kw)))
            || g.toLowerCase().includes(kw);
    });

    listEl.innerHTML = '';
    if (filtered.length === 0) {
        listEl.innerHTML = `<div class="np-char-list-empty">${!isGlobal && filterMode === 'active' ? '当前角色卡/聊天尚未激活任何服装。' : '暂无服装。可点击「+」新建、「生成服装」或到工具箱从智绘姬导入。'}</div>`;
        return;
    }

    const byGroup = new Map();
    for (const o of filtered) {
        const key = String(o.group || '').trim() || UNGROUPED_KEY;
        if (!byGroup.has(key)) byGroup.set(key, []);
        byGroup.get(key).push(o);
    }

    const groupKeys = [...byGroup.keys()].sort((a, b) => {
        if (a === UNGROUPED_KEY) return 1;
        if (b === UNGROUPED_KEY) return -1;
        return a.localeCompare(b, 'zh-CN');
    });

    for (const gk of groupKeys) {
        const items = byGroup.get(gk);
        const label = gk === UNGROUPED_KEY ? '未分组' : gk;
        const checkedInGroup = items.filter(o => checkedSet.has(o.id)).length;
        const isCollapsed = collapsedGroups.has(gk) && !kw;

        const groupBox = doc.createElement('div');
        groupBox.className = `np-char-group-box${isCollapsed ? ' collapsed' : ''}`;

        const groupHead = doc.createElement('div');
        groupHead.className = 'np-char-group-head';
        groupHead.innerHTML = `
            <span class="np-char-group-toggle" title="折叠或展开分组">
                <span class="np-char-group-caret">${isCollapsed ? '▸' : '▾'}</span>
                <span class="np-char-group-name">${escapeHtml(label)}</span>
                <span class="np-char-group-count">(${showCheckboxes ? `${checkedInGroup}/${items.length}` : items.length})</span>
            </span>
            ${canToggleBinding ? `
                <span class="np-char-group-actions">
                    <button type="button" data-grp-act="all" title="激活本组全部服装">全选</button>
                    <button type="button" data-grp-act="none" title="取消激活本组服装">清空</button>
                </span>
            ` : ''}
        `;

        groupHead.querySelector('.np-char-group-toggle')?.addEventListener('click', () => {
            if (collapsedGroups.has(gk)) collapsedGroups.delete(gk);
            else collapsedGroups.add(gk);
            groupBox.classList.toggle('collapsed', collapsedGroups.has(gk));
            const caret = groupHead.querySelector('.np-char-group-caret');
            if (caret) caret.textContent = collapsedGroups.has(gk) ? '▸' : '▾';
        });

        groupHead.querySelector('[data-grp-act="all"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            try {
                const nextSet = new Set(checkedSet);
                for (const o of items) nextSet.add(o.id);
                applyBindingIds([...nextSet]);
            } catch (err) {
                showToast(doc, err?.message || '更新服装激活状态失败', 'error');
            }
        });

        groupHead.querySelector('[data-grp-act="none"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            try {
                const nextSet = new Set(checkedSet);
                for (const o of items) nextSet.delete(o.id);
                applyBindingIds([...nextSet]);
            } catch (err) {
                showToast(doc, err?.message || '更新服装激活状态失败', 'error');
            }
        });

        const groupItems = doc.createElement('div');
        groupItems.className = 'np-char-group-items';

        for (const o of items) {
            const item = doc.createElement('div');
            const isDirty = isItemDirty(o.id);
            item.className = `module-list-item np-char-list-item${o.id === selectedOutfitId ? ' active' : ''}${isDirty ? ' is-dirty' : ''}`;
            item.dataset.outfitId = o.id;
            const thumbPath = o.previewPath || o.previewPaths?.[0] || '';
            const thumbUrl = thumbPath ? toFetchUrl(thumbPath) : '';
            const refCnt = getOutfitRefCountByChar(o.id);
            const filledCnt = OUTFIT_FIELDS.filter(f => Boolean(String(o.fields?.[f.id] || '').trim())).length;
            const thumbHtml = thumbUrl
                ? `<img class="np-char-mini-avatar" src="${escapeHtml(thumbUrl)}" alt="" />`
                : `<span class="np-char-mini-avatar np-char-mini-placeholder">${escapeHtml((o.name || '?').slice(0, 1))}</span>`;
            const isChecked = checkedSet.has(o.id);

            item.innerHTML = `
                ${showCheckboxes ? `
                    <label class="np-char-check-wrap" title="${canToggleBinding ? '勾选以在当前范围激活该服装' : '当前只读'}">
                        <input type="checkbox" data-outfit-check="${escapeHtml(o.id)}" ${isChecked ? 'checked' : ''} ${canToggleBinding ? '' : 'disabled'} />
                    </label>
                ` : ''}
                ${thumbHtml}
                <div class="module-item-content">
                    <div class="module-item-header">
                        <span class="module-item-name">${escapeHtml(o.name || '未命名服装')}</span>
                        <span class="np-char-dirty-dot" title="有未保存修改"></span>
                        <small class="np-char-item-sub">${filledCnt}/${OUTFIT_FIELDS.length} 字段${refCnt > 0 ? ` · ${refCnt} 人关联` : ''}</small>
                    </div>
                </div>
            `;

            const cb = item.querySelector('input[type="checkbox"]');
            if (cb) {
                cb.addEventListener('click', (e) => e.stopPropagation());
                cb.addEventListener('change', () => {
                    try {
                        const nextSet = new Set(checkedSet);
                        if (cb.checked) nextSet.add(o.id);
                        else nextSet.delete(o.id);
                        applyBindingIds([...nextSet]);
                    } catch (err) {
                        showToast(doc, err?.message || '更新服装激活状态失败', 'error');
                    }
                });
            }

            item.addEventListener('click', () => {
                if (o.id === selectedOutfitId) {
                    if (doc.body && window.matchMedia?.('(max-width: 768px)')?.matches && subAsideOpen) {
                        subAsideOpen = false;
                        saveBoolPref(SUB_ASIDE_OPEN_KEY, subAsideOpen);
                        syncAsideLayoutState();
                    }
                    return;
                }
                selectOutfit(o.id);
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

function openPreviewLibDialog() {
    if (!doc || !doc.body) return;
    doc.querySelector('dialog.np-outfitlib-dialog')?.remove();

    const { store, isGlobal, ctx: scopeCtx, active: scopeActive } = getBindingEditingState();
    let outfits = [];
    let sourceText = '';
    if (isGlobal) {
        const live = getActiveOutfits();
        outfits = live.outfits;
        sourceText = live.source === 'chat'
            ? `当前聊天独立覆盖 (${live.context.chatLabel || live.context.chatId})`
            : (live.source === 'card' ? `当前角色卡默认 (${live.context.cardLabel || live.context.cardKey})` : '当前聊天未激活任何共享服装');
    } else {
        const map = new Map(store.outfits.map(o => [o.id, o]));
        outfits = (scopeActive.outfitIds || []).map(id => map.get(id)).filter(Boolean);
        sourceText = scopeActive.source === 'chat'
            ? `聊天独立覆盖 (${scopeCtx.cardLabel} · ${scopeCtx.chatFile})`
            : (scopeActive.source === 'card' ? `角色卡默认 (${scopeCtx.cardLabel})` : `${scopeCtx.cardLabel} 未激活任何共享服装`);
    }
    const dirText = buildOutfitLibDirectory(outfits);

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-charlib-dialog np-outfitlib-dialog';
    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>规划 AI 共享服装目录预览</h3>
                <div class="np-field-dialog-sub">当前生效来源：${escapeHtml(sourceText)} · 激活服装 ${outfits.length} 套</div>
            </div>
            <button type="button" class="header-close-btn" data-act="close">✕</button>
        </div>
        <div class="np-field-dialog-body">
            <pre class="np-charlib-preview-pre">${escapeHtml(dirText || '（当前上下文未激活任何共享服装；角色已关联的默认服装仍会随 [charlib|...|outfits:...] 自动注入）')}</pre>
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
            showToast(doc, '已复制服装目录文本', 'success');
        } catch {
            showToast(doc, '复制失败，请手动复制', 'warning');
        }
    });
    doc.body.appendChild(dialog);
    dialog.showModal();
}

function openBindingsManagerDialog() {
    if (!doc || !doc.body || getImageOutfitStoreError()) return;
    doc.querySelector('dialog.np-outfit-bind-dialog')?.remove();

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-bind-dialog np-outfit-bind-dialog';
    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>角色卡 / 聊天服装绑定管理与重映射</h3>
                <div class="np-field-dialog-sub">服装资产独立保存于 <code>ccore_image_outfits_store.json</code>。原角色卡改名导致旧绑定悬空时，可在此一键迁移或清理。</div>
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
        const store = getImageOutfitStore();
        const knownCards = listKnownHostCards();
        const inspected = inspectBindingsAgainstCards(store.bindings, knownCards);
        const nameMap = new Map(store.outfits.map(o => [o.id, o.name]));
        const danglingTotal = inspected.filter(i => !i.exists).length;

        if (summaryEl) summaryEl.textContent = `共 ${inspected.length} 条角色卡绑定记录（${danglingTotal} 条悬空）`;
        listEl.innerHTML = '';
        if (inspected.length === 0) {
            listEl.innerHTML = '<div class="np-field-empty">当前尚未配置任何服装角色卡默认绑定或聊天覆盖。</div>';
            return;
        }

        for (const item of inspected) {
            const row = doc.createElement('div');
            row.className = `np-bind-row${item.exists ? '' : ' is-dangling'}`;
            const defaultNames = item.defaultCharIds.map(id => nameMap.get(id) || id);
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
                const res = remapOutfitCardBinding(item.cardKey, targetKey, { merge: true });
                await saveImageOutfitStoreNow().catch(() => {});
                renderRows();
                renderHostCardTree();
                renderScopeHeader();
                renderOutfitList();
                updateBindingsButtonBadge();
                showToast(doc, `已迁移至「${targetCard?.label || targetKey}」（默认:${res.movedCardDefault ? '已迁' : '无'}，聊天覆盖:${res.movedChatOverrides} 条）`, 'success');
            });

            row.querySelector('[data-act="del-binding"]')?.addEventListener('click', async () => {
                const ok = await confirmWithDialog(doc, {
                    title: '清理服装绑定记录',
                    message: `确定删除「${item.label}」下的全部服装激活绑定吗？`,
                    hint: '仅删除绑定关系，不会删除服装库里的服装本体。',
                    confirmText: '确认清理',
                });
                if (!ok) return;
                deleteOutfitCardBinding(item.cardKey);
                await saveImageOutfitStoreNow().catch(() => {});
                renderRows();
                renderHostCardTree();
                renderScopeHeader();
                renderOutfitList();
                updateBindingsButtonBadge();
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

function openPreviewLightbox(paths, startIndex, titleName) {
    if (!doc || !doc.body || !Array.isArray(paths) || paths.length === 0) return;
    doc.querySelector('dialog.np-outfit-lightbox')?.remove();

    let curIdx = Math.max(0, Math.min(startIndex || 0, paths.length - 1));
    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-avatar-lightbox np-outfit-lightbox';

    const close = () => {
        try { if (dialog.open) dialog.close(); } catch { /* 忽略 */ }
        dialog.remove();
    };

    const render = () => {
        const curPath = paths[curIdx] || paths[0];
        const url = toFetchUrl(curPath);
        dialog.innerHTML = `
            <div class="np-field-dialog-head">
                <div>
                    <h3>${escapeHtml(titleName || '服装预览')}</h3>
                    <div class="np-field-dialog-sub">第 ${curIdx + 1} / ${paths.length} 张</div>
                </div>
                <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
            </div>
            <div class="np-field-dialog-body np-avatar-lightbox-body">
                <img src="${escapeHtml(url)}" alt="服装预览" />
            </div>
            <div class="np-field-dialog-foot">
                <div class="np-field-dialog-foot-left">
                    ${paths.length > 1 ? `
                        <button type="button" class="btn-secondary" data-act="prev">‹ 上一张</button>
                        <button type="button" class="btn-secondary" data-act="next">下一张 ›</button>
                    ` : ''}
                </div>
                <div class="np-field-dialog-foot-right">
                    <button type="button" class="btn-primary" data-act="close">关闭</button>
                </div>
            </div>
        `;
        dialog.querySelectorAll('[data-act="close"]').forEach(b => b.addEventListener('click', close));
        dialog.querySelector('[data-act="prev"]')?.addEventListener('click', () => {
            curIdx = (curIdx - 1 + paths.length) % paths.length;
            render();
        });
        dialog.querySelector('[data-act="next"]')?.addEventListener('click', () => {
            curIdx = (curIdx + 1) % paths.length;
            render();
        });
    };

    dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });
    render();
    doc.body.appendChild(dialog);
    dialog.showModal();
}

function renderOutfitPreview(container) {
    const previewPre = container.querySelector('[data-el="outfit-preview-pre"]');
    if (!previewPre || !draftOutfit) return;

    const normOutfit = normalizeOutfitEntry(draftOutfit);
    if (previewTryOnCharId) {
        const charStore = getImageCharacterStore();
        const ch = (charStore.characters || []).find(c => c && c.id === previewTryOnCharId);
        if (ch) {
            const resolved = resolveCharacterEntryCore(
                {
                    ref: {
                        charId: ch.id,
                        name: ch.name,
                        outfit: normOutfit.id,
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
                charStore,
                { outfits: [normOutfit] },
            );
            const oActive = (resolved.outfitFieldStates || []).filter(s => s.active);
            const fbList = oActive.filter(s => s.fallbackFromFront).map(s => s.field.label);
            previewPre.textContent = [
                `试穿角色: ${ch.name} · 命中服装字段: ${oActive.length}/${(resolved.outfitFieldStates || []).length}${fbList.length ? ` (含背面回退: ${fbList.join(', ')})` : ''}`,
                `正向词 (Prompt): ${resolved.prompt || '(空)'}`,
                `负面词 (UC): ${resolved.uc || '(空)'}`,
            ].join('\n');
            return;
        }
    }

    const states = computeOutfitFieldStates(normOutfit, previewDims, { ...previewDims, add: [], drop: [] });
    const pos = states.filter(s => s.active && s.field.role !== 'negative').map(s => s.value);
    const neg = states.filter(s => s.active && s.field.role === 'negative').map(s => s.value);
    const fbList = states.filter(s => s.active && s.fallbackFromFront).map(s => s.field.label);
    previewPre.textContent = [
        `命中字段: ${states.filter(s => s.active).length} / ${states.length} 个非空字段${fbList.length ? `（背面回退复用: ${fbList.join(', ')}）` : ''}`,
        `服装正向词: ${pos.join(', ') || '(空)'}`,
        `服装负面词 (UC): ${neg.join(', ') || '(空)'}`,
    ].join('\n');
}

function renderOutfitDetail() {
    const detailEl = $('np-outfit-detail');
    if (!detailEl) return;

    if (!draftOutfit) {
        detailEl.innerHTML = `
            <div class="np-char-empty-detail">
                <p>请在左侧选择或新建一套服装。</p>
                <p style="font-size:12px;opacity:0.75;">服装资产独立保存，可通过「全局」或左侧角色卡/聊天勾选启用，也可被多个角色直接关联复用。</p>
            </div>
        `;
        updateSaveButtonState();
        return;
    }

    const store = getImageOutfitStore();
    const existingGroups = listOutfitGroups(store.outfits || []);
    const norm = normalizeOutfitEntry(draftOutfit);
    const paths = Array.isArray(norm.previewPaths) ? norm.previewPaths : [];
    const activePath = norm.previewPath || paths[0] || '';
    const activeIdx = Math.max(0, paths.indexOf(activePath));
    const previewUrl = activePath ? toFetchUrl(activePath) : '';

    const curGroup = String(draftOutfit.group || '').trim();
    const groupSelectOptions = [
        `<option value=""${curGroup === '' ? ' selected' : ''}>未分组</option>`,
        ...existingGroups.map(g => `<option value="${escapeHtml(g)}"${curGroup === g ? ' selected' : ''}>${escapeHtml(g)}</option>`),
        ...(curGroup && !existingGroups.includes(curGroup) ? [`<option value="${escapeHtml(curGroup)}" selected>${escapeHtml(curGroup)}（新分组）</option>`] : []),
        '<option value="__NEW__">+ 新建分组…</option>',
    ].join('');

    const renderGroupSection = (groupKey) => {
        const gFields = OUTFIT_FIELDS.filter(f => f.group === groupKey);
        if (gFields.length === 0) return '';
        const rowsHtml = gFields.map(f => {
            const val = String(draftOutfit.fields?.[f.id] ?? '');
            return `
                <div class="np-char-field-row" data-field-id="${escapeHtml(f.id)}">
                    <div class="np-char-field-head">
                        <div class="np-char-field-meta">
                            <span class="np-char-field-label">${escapeHtml(f.label)}</span>
                            <code class="np-char-field-key">${escapeHtml(f.key)}</code>
                            <span class="np-char-field-when" title="${escapeHtml(f.llmHint || '')}">${escapeHtml(formatWhenBadge(f.when))}</span>
                        </div>
                    </div>
                    <textarea rows="2" class="np-char-field-input" data-val-for="${escapeHtml(f.id)}" placeholder="${escapeHtml(f.llmHint || '')}">${escapeHtml(val)}</textarea>
                </div>
            `;
        }).join('');
        return `
            <div class="cc-form-section">
                <div class="form-section-title">${escapeHtml(OUTFIT_GROUP_LABELS[groupKey] || groupKey)}</div>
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

    const allChars = getImageCharacterStore().characters || [];
    const tryOnOpts = [
        `<option value=""${!previewTryOnCharId ? ' selected' : ''}>仅看服装词</option>`,
        ...allChars.map(c => `<option value="${escapeHtml(c.id)}"${previewTryOnCharId === c.id ? ' selected' : ''}>试穿：${escapeHtml(c.name)}</option>`),
    ].join('');

    detailEl.innerHTML = `
        <div class="np-char-detail-inner">
            <div class="cc-form-section">
                <div class="form-section-title cc-section-head">
                    <span>基础信息</span>
                    <div class="cc-section-head-actions">
                        <span class="np-char-id-pill">ID: ${escapeHtml(draftOutfit.id)}</span>
                        <button type="button" class="btn-secondary" data-act="duplicate-outfit">复制服装</button>
                        <button type="button" class="btn-danger" data-act="delete-outfit" style="padding:2px 8px;font-size:12px;">删除服装</button>
                    </div>
                </div>
                <div class="np-char-base-grid">
                    <div class="np-char-avatar-box">
                        <div class="np-char-avatar-drop" data-act="preview-drop" title="${previewUrl ? '点击查看大图 / 拖拽图片追加到服装图库' : '点击或拖拽上传服装预览图'}">
                            ${previewUrl
                                ? `<img src="${escapeHtml(previewUrl)}" alt="服装预览" />`
                                : `<span>点击/拖图<br/>上传预览</span>`}
                        </div>
                        ${paths.length >= 2 ? `
                            <div class="np-char-avatar-nav">
                                <button type="button" class="btn-secondary" data-act="preview-prev" title="上一张">‹</button>
                                <span>${activeIdx + 1} / ${paths.length}</span>
                                <button type="button" class="btn-secondary" data-act="preview-next" title="下一张">›</button>
                            </div>
                            <div class="np-char-avatar-thumbs">
                                ${paths.map((p, idx) => (
                                    `<button type="button" class="np-char-avatar-thumb${p === activePath ? ' active' : ''}" data-preview-idx="${idx}" title="切换为第 ${idx + 1} 张"><img src="${escapeHtml(toFetchUrl(p))}" alt="" /></button>`
                                )).join('')}
                            </div>
                        ` : ''}
                        <input type="file" accept="image/*" data-el="preview-file" style="display:none;" />
                        <div class="np-char-avatar-actions">
                            <button type="button" class="btn-secondary" data-act="preview-generate" title="平铺展示或角色试穿生图">🎨 生成</button>
                            <button type="button" class="btn-secondary" data-act="preview-pick">上传</button>
                            ${paths.length > 0 ? '<button type="button" class="btn-secondary" data-act="preview-remove-current" title="从图库移除当前预览图">移除</button>' : ''}
                        </div>
                    </div>
                    <div class="np-char-base-inputs">
                        <div class="np-char-base-row-2">
                            <div class="form-group form-stacked">
                                <label title="供 [char|outfit:名称] 匹配">服装名称</label>
                                <input type="text" data-base="name" value="${escapeHtml(draftOutfit.name)}" placeholder="例如 夏季水手校服" />
                            </div>
                            <div class="form-group form-stacked">
                                <label title="可选，用于左侧折叠归类">分组</label>
                                <select data-base="group-select">${groupSelectOptions}</select>
                                <input type="text" data-base="group-custom" placeholder="输入新分组名…" style="display:none;margin-top:4px;" />
                            </div>
                        </div>
                        <div class="form-group form-stacked">
                            <label title="英文逗号分隔，如 水手服, 夏服">别称 / 别名</label>
                            <input type="text" data-base="aliases" value="${escapeHtml((draftOutfit.aliases || []).join(', '))}" placeholder="可选：别名1, 别名2" />
                        </div>
                    </div>
                </div>
            </div>

            ${OUTFIT_GROUPS.map(renderGroupSection).join('')}

            <details class="cc-form-section np-char-preview-card" open>
                <summary class="form-section-title" style="cursor:pointer;">四维度展开 & 试穿预览</summary>
                <div class="np-char-preview-dims">
                    ${dimControlsHtml}
                    <div class="np-char-preview-dim">
                        <span>试穿</span>
                        <select data-el="tryon-char" style="font-size:12px;">${tryOnOpts}</select>
                    </div>
                </div>
                <pre class="np-char-preview-pre" data-el="outfit-preview-pre"></pre>
            </details>
        </div>
    `;

    detailEl.querySelector('[data-base="name"]')?.addEventListener('input', (e) => {
        draftOutfit.name = e.target.value;
        updateSaveButtonState();
    });
    const groupSel = detailEl.querySelector('[data-base="group-select"]');
    const groupCustom = detailEl.querySelector('[data-base="group-custom"]');
    groupSel?.addEventListener('change', (e) => {
        const val = e.target.value;
        if (val === '__NEW__') {
            if (groupCustom) {
                groupCustom.style.display = '';
                groupCustom.value = '';
                groupCustom.focus();
            }
            draftOutfit.group = '';
        } else {
            if (groupCustom) groupCustom.style.display = 'none';
            draftOutfit.group = val;
        }
        updateSaveButtonState();
    });
    groupCustom?.addEventListener('input', (e) => {
        draftOutfit.group = e.target.value.trim();
        updateSaveButtonState();
    });
    detailEl.querySelector('[data-base="aliases"]')?.addEventListener('input', (e) => {
        draftOutfit.aliases = e.target.value.split(/[,，\n]/).map(s => s.trim()).filter(Boolean);
        updateSaveButtonState();
    });

    detailEl.querySelectorAll('[data-val-for]').forEach(ta => {
        ta.addEventListener('input', () => {
            const fid = ta.getAttribute('data-val-for');
            if (!draftOutfit.fields) draftOutfit.fields = {};
            const v = ta.value.trim();
            if (v) draftOutfit.fields[fid] = v;
            else delete draftOutfit.fields[fid];
            updateSaveButtonState();
            renderOutfitPreview(detailEl);
        });
    });

    const fileInput = detailEl.querySelector('[data-el="preview-file"]');
    const dropBox = detailEl.querySelector('[data-act="preview-drop"]');

    const addPreviewToDraft = async (newPath, setAsActive = true, tryOnCharId = '') => {
        if (!newPath || !draftOutfit) return;
        const wasThisItemDirty = isItemDirty(draftOutfit.id);
        const existsInStore = getImageOutfitStore().outfits.some(o => o && o.id === draftOutfit.id);
        const nextPaths = Array.isArray(draftOutfit.previewPaths) ? [...draftOutfit.previewPaths] : [];
        if (draftOutfit.previewPath && !nextPaths.includes(draftOutfit.previewPath)) nextPaths.unshift(draftOutfit.previewPath);
        if (!nextPaths.includes(newPath)) nextPaths.push(newPath);
        draftOutfit.previewPaths = nextPaths;
        if (setAsActive || !draftOutfit.previewPath) draftOutfit.previewPath = newPath;

        const cleanTryOnCharId = String(tryOnCharId || '').trim();
        let linkedCharName = '';
        if (cleanTryOnCharId) {
            setOutfitPreviewCharLink(draftOutfit, newPath, cleanTryOnCharId);
            const targetChar = (getImageCharacterStore().characters || []).find(c => c && c.id === cleanTryOnCharId);
            if (targetChar) {
                linkedCharName = targetChar.name || '';
                const curOutfitIds = Array.isArray(targetChar.outfitIds) ? targetChar.outfitIds : [];
                if (draftOutfit.id && !curOutfitIds.includes(draftOutfit.id)) {
                    upsertCharacter({
                        ...targetChar,
                        outfitIds: [...curOutfitIds, draftOutfit.id],
                    });
                    saveImageCharacterStoreNow().catch(() => {});
                }
            }
        }

        if (!wasThisItemDirty && existsInStore && !getImageOutfitStoreError()) {
            try {
                const saved = upsertOutfit(normalizeOutfitEntry(draftOutfit));
                await saveImageOutfitStoreNow();
                const savedClone = cloneOutfitDraft(saved);
                draftMap.set(saved.id, savedClone);
                baselineMap.set(saved.id, JSON.stringify(savedClone));
                draftOutfit = savedClone;
                renderOutfitList();
                renderOutfitDetail();
                const linkTip = linkedCharName ? `，已关联试穿角色「${linkedCharName}」` : '';
                showToast(doc, `已存入服装图库（共 ${saved.previewPaths.length} 张）${linkTip}`, 'success');
                return;
            } catch (err) {
                errorLog('[ImageOutfits] 自动保存预览图失败:', err);
            }
        }
        addDraftUploadedPath(draftOutfit.id, newPath);
        renderOutfitList();
        renderOutfitDetail();
        updateSaveButtonState();
        showToast(doc, '已加入服装图库，请点击顶栏「保存」生效', 'info');
    };

    const handlePreviewFile = async (file) => {
        if (!file || !file.type?.startsWith('image/')) {
            showToast(doc, '请选择有效的图片文件', 'warning');
            return;
        }
        if (file.size > MAX_RAW_PREVIEW_BYTES) {
            showToast(doc, '图片文件过大（上限 16MB）', 'error');
            return;
        }
        try {
            const b64 = await compressPreviewFile(file);
            if (!b64) throw new Error('压缩失败');
            const uploaded = await uploadImage({
                image: b64,
                format: 'jpeg',
                imageId: generateImageId('outfit_preview'),
                folder: IMAGE_FOLDERS.images,
            });
            await addPreviewToDraft(uploaded.path, true);
        } catch (err) {
            showToast(doc, `上传失败：${err?.message || err}`, 'error');
        }
    };

    detailEl.querySelector('[data-act="preview-pick"]')?.addEventListener('click', () => fileInput?.click());
    dropBox?.addEventListener('click', () => {
        if (paths.length > 0 && previewUrl) openPreviewLightbox(paths, activeIdx, draftOutfit.name);
        else fileInput?.click();
    });
    dropBox?.addEventListener('dragover', (e) => { e.preventDefault(); dropBox.classList.add('dragover'); });
    dropBox?.addEventListener('dragleave', () => dropBox.classList.remove('dragover'));
    dropBox?.addEventListener('drop', (e) => {
        e.preventDefault();
        dropBox.classList.remove('dragover');
        const file = e.dataTransfer?.files?.[0];
        if (file) handlePreviewFile(file);
    });
    fileInput?.addEventListener('change', () => {
        const file = fileInput.files?.[0];
        fileInput.value = '';
        if (file) handlePreviewFile(file);
    });

    detailEl.querySelector('[data-act="preview-prev"]')?.addEventListener('click', () => {
        if (paths.length < 2) return;
        draftOutfit.previewPath = paths[(activeIdx - 1 + paths.length) % paths.length];
        renderOutfitDetail();
        updateSaveButtonState();
    });
    detailEl.querySelector('[data-act="preview-next"]')?.addEventListener('click', () => {
        if (paths.length < 2) return;
        draftOutfit.previewPath = paths[(activeIdx + 1) % paths.length];
        renderOutfitDetail();
        updateSaveButtonState();
    });
    detailEl.querySelectorAll('[data-preview-idx]').forEach(btn => {
        btn.addEventListener('click', () => {
            const idx = Number(btn.getAttribute('data-preview-idx'));
            if (paths[idx]) {
                draftOutfit.previewPath = paths[idx];
                renderOutfitDetail();
                updateSaveButtonState();
            }
        });
    });
    detailEl.querySelector('[data-act="preview-remove-current"]')?.addEventListener('click', () => {
        if (!activePath) return;
        const nextPaths = paths.filter(p => p !== activePath);
        draftOutfit.previewPaths = nextPaths;
        draftOutfit.previewPath = nextPaths[0] || '';
        renderOutfitDetail();
        updateSaveButtonState();
    });
    detailEl.querySelector('[data-act="preview-generate"]')?.addEventListener('click', () => {
        openOutfitPreviewGenerator(doc, {
            outfit: draftOutfit,
            onSavePreview: ({ path, setAsActive, tryOnCharId }) => addPreviewToDraft(path, setAsActive, tryOnCharId),
        });
    });

    detailEl.querySelector('[data-act="duplicate-outfit"]')?.addEventListener('click', async () => {
        try {
            const copy = normalizeOutfitEntry({
                ...JSON.parse(JSON.stringify(draftOutfit)),
                id: createOutfitId(),
                name: `${draftOutfit.name || '服装'} (副本)`,
                previewPath: '',
                previewPaths: [],
            });
            const saved = upsertOutfit(copy);
            await saveImageOutfitStoreNow();
            selectOutfit(saved.id);
            showToast(doc, `已复制服装「${saved.name}」`, 'success');
        } catch (err) {
            showToast(doc, `复制失败：${err?.message || err}`, 'error');
        }
    });

    detailEl.querySelector('[data-act="delete-outfit"]')?.addEventListener('click', async () => {
        const refCnt = getOutfitRefCountByChar(draftOutfit.id);
        const ok = await confirmWithDialog(doc, {
            title: '删除服装',
            message: `确定永久删除服装「${draftOutfit.name || draftOutfit.id}」？`,
            hint: refCnt > 0 ? `将同时从 ${refCnt} 个角色中解除该服装关联与默认设置，并清理绑定与孤立预览图。` : '将同时清理绑定与不再被引用的预览图。',
            confirmText: '确认删除',
        });
        if (!ok) return;
        try {
            const targetId = draftOutfit.id;
            const candidatePaths = [...collectOutfitPreviewPaths(draftOutfit), ...getDraftUploadedPaths(targetId)];
            draftMap.delete(targetId);
            baselineMap.delete(targetId);
            draftUploadedPreviewPathsById.delete(targetId);
            deleteOutfit(targetId);
            await saveImageOutfitStoreNow();
            const changedChars = removeOutfitFromAllCharacters(targetId);
            if (changedChars > 0) await saveImageCharacterStoreNow().catch(() => {});
            await cleanupOrphanPreviews(candidatePaths);
            draftOutfit = null;
            selectedOutfitId = '';
            refreshImageOutfits(doc);
            showToast(doc, '已删除服装', 'success');
        } catch (err) {
            showToast(doc, `删除失败：${err?.message || err}`, 'error');
        }
    });

    detailEl.querySelectorAll('[data-preview-dim]').forEach(btn => {
        btn.addEventListener('click', () => {
            const dim = btn.getAttribute('data-preview-dim');
            const val = btn.getAttribute('data-preview-val');
            if (!dim || !val) return;
            previewDims[dim] = val;
            detailEl.querySelectorAll(`[data-preview-dim="${dim}"]`).forEach(b => b.classList.toggle('active', b.getAttribute('data-preview-val') === val));
            renderOutfitPreview(detailEl);
        });
    });
    detailEl.querySelector('[data-el="tryon-char"]')?.addEventListener('change', (e) => {
        previewTryOnCharId = e.target.value || '';
        renderOutfitPreview(detailEl);
    });

    renderOutfitPreview(detailEl);
    updateSaveButtonState();
}

function selectOutfit(outfitId) {
    if (selectedOutfitId && selectedOutfitId !== outfitId && !isItemDirty(selectedOutfitId)) {
        draftMap.delete(selectedOutfitId);
        baselineMap.delete(selectedOutfitId);
    }

    if (!outfitId) {
        selectedOutfitId = '';
        draftOutfit = null;
    } else if (draftMap.has(outfitId)) {
        selectedOutfitId = outfitId;
        draftOutfit = draftMap.get(outfitId);
    } else {
        const store = getImageOutfitStore();
        const hit = (store.outfits || []).find(o => o && o.id === outfitId) || null;
        if (!hit) {
            selectedOutfitId = '';
            draftOutfit = null;
        } else {
            const clone = cloneOutfitDraft(hit);
            draftMap.set(hit.id, clone);
            baselineMap.set(hit.id, JSON.stringify(clone));
            selectedOutfitId = hit.id;
            draftOutfit = clone;
        }
    }
    renderFilterBar();
    renderOutfitList();
    renderOutfitDetail();
}

async function handleSaveDraft() {
    if (getImageOutfitStoreError()) return;
    const dirtyIds = getDirtyIds();
    if (dirtyIds.length === 0) return;

    for (const id of dirtyIds) {
        const draft = draftMap.get(id);
        const norm = normalizeOutfitEntry(draft);
        if (!norm.name) {
            selectOutfit(id);
            showToast(doc, '服装名称不能为空', 'warning');
            return;
        }
    }

    try {
        const storeOutfits = getImageOutfitStore().outfits || [];
        const cleanupCandidates = [...getAllDraftUploadedPaths()];
        for (const id of dirtyIds) {
            const prevSaved = storeOutfits.find(o => o && o.id === id);
            cleanupCandidates.push(...collectOutfitPreviewPaths(prevSaved));
        }

        let lastSaved = null;
        for (const id of dirtyIds) {
            const draft = draftMap.get(id);
            if (!draft) continue;
            lastSaved = upsertOutfit(normalizeOutfitEntry(draft));
        }
        await saveImageOutfitStoreNow();
        draftMap.clear();
        baselineMap.clear();
        draftUploadedPreviewPathsById.clear();
        await cleanupOrphanPreviews(cleanupCandidates);

        if (selectedOutfitId) {
            const fresh = (getImageOutfitStore().outfits || []).find(o => o && o.id === selectedOutfitId);
            if (fresh) {
                const freshClone = cloneOutfitDraft(fresh);
                draftMap.set(fresh.id, freshClone);
                baselineMap.set(fresh.id, JSON.stringify(freshClone));
                draftOutfit = freshClone;
            } else {
                selectedOutfitId = '';
                draftOutfit = null;
            }
        } else {
            draftOutfit = null;
        }

        renderHostCardTree();
        renderScopeHeader();
        renderFilterBar();
        renderOutfitList();
        renderOutfitDetail();
        showSavedFeedback();
        if (dirtyIds.length > 1) {
            showToast(doc, `已保存 ${dirtyIds.length} 套服装`, 'success');
        } else if (lastSaved) {
            showToast(doc, `已保存服装「${lastSaved.name}」`, 'success');
        }
    } catch (err) {
        showToast(doc, `保存失败：${err?.message || err}`, 'error');
    }
}

function bindStaticControls() {
    if (!doc) return;
    if (boundDoc !== doc) {
        boundDoc = doc;

    $('np-outfit-card-aside-toggle')?.addEventListener('click', () => {
        cardAsideCollapsed = !cardAsideCollapsed;
        saveBoolPref(CARD_ASIDE_COLLAPSED_KEY, cardAsideCollapsed);
        syncAsideLayoutState();
    });
    $('np-outfit-mobile-back')?.addEventListener('click', () => {
        cardAsideCollapsed = false;
        saveBoolPref(CARD_ASIDE_COLLAPSED_KEY, false);
        syncAsideLayoutState();
    });
    $('np-outfit-aside-toggle')?.addEventListener('click', () => {
        subAsideOpen = !subAsideOpen;
        saveBoolPref(SUB_ASIDE_OPEN_KEY, subAsideOpen);
        syncAsideLayoutState();
    });
    $('np-outfit-host-search')?.addEventListener('input', (e) => {
        hostSearchTerm = e.target.value || '';
        renderHostCardTree();
    });
    $('np-outfit-chat-select')?.addEventListener('change', (e) => {
        selectedChatFile = e.target.value || '';
        renderScopeHeader();
        renderFilterBar();
        renderOutfitList();
    });
    $('np-outfit-clear-chat-override')?.addEventListener('click', () => {
        const { ctx } = getBindingEditingState();
        if (!ctx.chatId) return;
        setOutfitChatOverrideBinding(ctx.chatId, null);
        showToast(doc, '已清除当前聊天独立覆盖，恢复继承角色卡默认', 'info');
    });
    $('np-outfit-preview-lib')?.addEventListener('click', openPreviewLibDialog);
    $('np-outfit-bindings-btn')?.addEventListener('click', openBindingsManagerDialog);

    $('np-outfit-search')?.addEventListener('input', (e) => {
        searchTerm = e.target.value || '';
        renderOutfitList();
    });

    $('np-outfit-new')?.addEventListener('click', async () => {
        if (getImageOutfitStoreError()) {
            showToast(doc, '服装库处于防误覆盖保护态，无法新建', 'error');
            return;
        }
        try {
            const newOutfit = normalizeOutfitEntry({
                id: createOutfitId(),
                name: '新服装',
                group: (filterGroup && filterGroup !== UNGROUPED_KEY) ? filterGroup : '',
                fields: {},
            });
            const saved = upsertOutfit(newOutfit);
            await saveImageOutfitStoreNow();
            selectOutfit(saved.id);
            renderHostCardTree();
            renderScopeHeader();
            renderFilterBar();
            showToast(doc, '已新建服装草稿，请填写词条并保存', 'info');
        } catch (err) {
            showToast(doc, `新建失败：${err?.message || err}`, 'error');
        }
    });

    $('np-outfit-save')?.addEventListener('click', handleSaveDraft);

    $('np-outfit-ai-btn')?.addEventListener('click', () => {
        openOutfitAiAssistant(doc, {
            mode: 'create',
            outfit: draftOutfit ? normalizeOutfitEntry(draftOutfit) : null,
            defaultGroup: (filterGroup && filterGroup !== UNGROUPED_KEY) ? filterGroup : '',
            onApplied: (saved) => {
                if (saved?.id) {
                    const savedClone = cloneOutfitDraft(saved);
                    draftMap.set(saved.id, savedClone);
                    baselineMap.set(saved.id, JSON.stringify(savedClone));
                    draftUploadedPreviewPathsById.delete(saved.id);
                    selectedOutfitId = saved.id;
                    draftOutfit = savedClone;
                }
                refreshImageOutfits(doc);
            },
        });
    });
    }

    if (windowListenersBound) return;
    windowListenersBound = true;

    window.addEventListener(IMAGE_OUTFITS_EVENT, () => {
        if (!doc) return;
        const outfits = getImageOutfitStore().outfits || [];
        const outfitById = new Map(outfits.map(o => [o.id, o]));
        for (const id of [...draftMap.keys()]) {
            if (!outfitById.has(id)) {
                draftMap.delete(id);
                baselineMap.delete(id);
                draftUploadedPreviewPathsById.delete(id);
            } else if (!isItemDirty(id)) {
                const freshClone = cloneOutfitDraft(outfitById.get(id));
                draftMap.set(id, freshClone);
                baselineMap.set(id, JSON.stringify(freshClone));
            }
        }
        if (selectedOutfitId && draftMap.has(selectedOutfitId)) {
            draftOutfit = draftMap.get(selectedOutfitId);
        } else if (selectedOutfitId && !outfitById.has(selectedOutfitId)) {
            selectedOutfitId = '';
            draftOutfit = null;
        }
        const active = doc.querySelector('.content-area .view-section.active');
        if (active?.id === 'view-outfits') {
            renderErrorBanner();
            renderHostCardTree();
            renderScopeHeader();
            renderFilterBar();
            renderOutfitList();
            updateBindingsButtonBadge();
            if (selectedOutfitId && !isItemDirty(selectedOutfitId)) {
                renderOutfitDetail();
            }
        }
    });
}

export function refreshImageOutfits(iframeDoc) {
    if (iframeDoc) doc = iframeDoc;
    if (!doc) return;
    syncAsideLayoutState();
    renderErrorBanner();
    renderHostCardTree();
    renderScopeHeader();
    updateBindingsButtonBadge();
    const outfits = getImageOutfitStore().outfits || [];
    const outfitById = new Map(outfits.map(o => [o.id, o]));
    for (const id of [...draftMap.keys()]) {
        if (!outfitById.has(id)) {
            draftMap.delete(id);
            baselineMap.delete(id);
            draftUploadedPreviewPathsById.delete(id);
        } else if (!isItemDirty(id)) {
            const freshClone = cloneOutfitDraft(outfitById.get(id));
            draftMap.set(id, freshClone);
            baselineMap.set(id, JSON.stringify(freshClone));
        }
    }

    if (!selectedOutfitId && outfits.length > 0) {
        selectedOutfitId = outfits[0].id;
    } else if (selectedOutfitId && !outfitById.has(selectedOutfitId)) {
        selectedOutfitId = outfits[0]?.id || '';
    }

    if (selectedOutfitId) {
        if (draftMap.has(selectedOutfitId)) {
            draftOutfit = draftMap.get(selectedOutfitId);
        } else if (outfitById.has(selectedOutfitId)) {
            const freshClone = cloneOutfitDraft(outfitById.get(selectedOutfitId));
            draftMap.set(selectedOutfitId, freshClone);
            baselineMap.set(selectedOutfitId, JSON.stringify(freshClone));
            draftOutfit = freshClone;
        } else {
            draftOutfit = null;
        }
    } else {
        draftOutfit = null;
    }

    renderFilterBar();
    renderOutfitList();
    renderOutfitDetail();
}

export function initImageOutfits(iframeDoc) {
    doc = iframeDoc;
    if (!doc) return;
    bindStaticControls();
    syncAsideLayoutState();
    if (!isImageOutfitStoreLoaded()) {
        outfitStoreReady().then(() => refreshImageOutfits(doc)).catch(() => {});
    } else {
        refreshImageOutfits(doc);
    }
}
