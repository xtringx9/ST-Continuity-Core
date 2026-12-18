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
import {
    FIELD_GROUPS,
    FIELD_GROUP_LABELS,
    DIM_OPTIONS,
    createCharacterId,
    normalizeCharacterEntry,
    resolveActiveCharacterIds,
    listCharacterGroups,
    inspectBindingsAgainstCards,
} from '../../services/image/imageCharacterModel.js';
import {
    buildCharLibDirectory,
    buildCharLibEntry,
    resolveCharacterEntryCore,
} from '../../services/image/characterResolverCore.js';
import {
    IMAGE_FOLDERS,
    generateImageId,
    uploadImage,
    toFetchUrl,
} from '../../shared/imageBridge.js';
import { openFieldManagerDialog } from './ImageCharacterFieldManager.js';
import { getAvatarThumbUrl } from '../../shared/characterBridge.js';
import { fetchChatListForCharacter } from '../../core/foreignChatData.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';
import { errorLog } from '../../utils/logger.js';

const AVATAR_MAX_EDGE = 512;
const AVATAR_QUALITY = 0.86;
const MAX_RAW_AVATAR_BYTES = 16 * 1024 * 1024;
const UNGROUPED_KEY = '__UNGROUPED__';
const GLOBAL_SCOPE_KEY = '__GLOBAL__';
const CARD_ASIDE_COLLAPSED_KEY = 'ccore_img_char_card_aside_collapsed';
const SUB_ASIDE_OPEN_KEY = 'ccore_img_char_sub_aside_open';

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
let initialized = false;
let searchTerm = '';
let hostSearchTerm = '';
let selectedHostScope = '';
let selectedChatFile = '';
let selectedCharId = '';
let filterMode = 'all'; // 'all' | 'active'
let filterGroup = ''; // '' | UNGROUPED_KEY | groupName
let cardAsideCollapsed = loadBoolPref(CARD_ASIDE_COLLAPSED_KEY, false);
let subAsideOpen = loadBoolPref(SUB_ASIDE_OPEN_KEY, true);
const collapsedGroups = new Set();
const chatListCache = new Map();
const chatListLoading = new Set();

let draftChar = null;
let originalDraftJson = '';
let previewDims = { view: 'front', upper: 'sfw', lower: 'sfw' };
let listenersBound = false;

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
    const stateMap = { sfw: '日常', nsfw: '隐私', none: '无' };
    if (Array.isArray(when?.view) && when.view.length > 0) {
        parts.push(`视角:${when.view.map(v => viewMap[v] || v).join('/')}`);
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
    return normalizeCharacterEntry(JSON.parse(JSON.stringify(ch || {})));
}

function isDraftDirty() {
    if (!draftChar || !originalDraftJson) return false;
    const norm = normalizeCharacterEntry(draftChar);
    return JSON.stringify(norm) !== originalDraftJson;
}

function updateSaveButtonState() {
    const saveBtn = $('np-char-save');
    if (!saveBtn) return;
    const hasErr = Boolean(getImageCharacterStoreError());
    const dirty = !hasErr && isDraftDirty();
    saveBtn.disabled = !dirty;
    if (dirty) {
        saveBtn.classList.remove('btn-secondary');
        saveBtn.classList.add('btn-primary');
    } else {
        saveBtn.classList.remove('btn-primary');
        saveBtn.classList.add('btn-secondary');
    }
    if (saveBtn.dataset.saving !== 'true') {
        saveBtn.textContent = '保存';
    }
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
    const store = getImageCharacterStore();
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
    const active = resolveActiveCharacterIds(store, targetCtx);

    const chatOverrideExists = !isGlobal
        && Boolean(chatId)
        && Boolean(store.bindings?.chatOverrides)
        && Object.prototype.hasOwnProperty.call(store.bindings.chatOverrides, chatId);

    const editingIds = isGlobal
        ? []
        : (chatId
            ? (chatOverrideExists
                ? [...(store.bindings.chatOverrides[chatId] || [])]
                : [...active.charIds])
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
    if (!labelEl || !chatSel || !pillEl) return;

    const { store, isGlobal, ctx, liveCtx, matchedCard, active, chatOverrideExists, editingIds } = getBindingEditingState();

    if (isGlobal) {
        labelEl.textContent = '全局角色库';
        labelEl.title = '全局角色库';
        chatSel.hidden = true;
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
    const { store, isGlobal } = getBindingEditingState();
    const chars = Array.isArray(store.characters) ? store.characters : [];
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

    bar.querySelector('[data-el="group-filter"]')?.addEventListener('change', (e) => {
        filterGroup = e.target.value || '';
        renderCharacterList();
    });
}

function applyBindingIds(nextIds) {
    const { isGlobal, ctx, hasChat, hasCard } = getBindingEditingState();
    if (isGlobal) return;
    if (hasChat) {
        setChatOverrideBinding(ctx.chatId, nextIds);
    } else if (hasCard) {
        setCardDefaultBinding(ctx.cardKey, nextIds);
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

    const { store, isGlobal, active, hasChat, hasCard, editingIds } = getBindingEditingState();
    const chars = Array.isArray(store.characters) ? store.characters : [];
    const checkedSet = new Set(editingIds);
    const activeSet = new Set(active.charIds || []);
    const hasErr = Boolean(getImageCharacterStoreError());
    const showCheckboxes = !isGlobal;
    const canToggleBinding = !isGlobal && !hasErr && (hasChat || hasCard);

    const kw = searchTerm.trim().toLowerCase();
    const filtered = chars.filter((ch) => {
        if (!isGlobal && filterMode === 'active' && !activeSet.has(ch.id)) return false;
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
            item.className = `module-list-item np-char-list-item${ch.id === selectedCharId ? ' active' : ''}`;
            const filledCount = Object.values(ch.fields || {}).filter(v => String(v || '').trim()).length;
            const avatarUrl = ch.avatarPath ? toFetchUrl(ch.avatarPath) : '';
            const avatarHtml = avatarUrl
                ? `<img class="np-char-mini-avatar" src="${escapeHtml(avatarUrl)}" alt="" />`
                : `<span class="np-char-mini-avatar np-char-mini-placeholder">${escapeHtml((ch.name || '?').slice(0, 1))}</span>`;

            const isChecked = checkedSet.has(ch.id);
            item.innerHTML = `
                ${showCheckboxes ? `
                    <label class="np-char-check-wrap" title="${canToggleBinding ? '勾选以在当前范围激活该角色' : '当前只读'}">
                        <input type="checkbox" data-char-check="${escapeHtml(ch.id)}" ${isChecked ? 'checked' : ''} ${canToggleBinding ? '' : 'disabled'} />
                    </label>
                ` : ''}
                ${avatarHtml}
                <div class="module-item-content">
                    <div class="module-item-header">
                        <span class="module-item-name">${escapeHtml(ch.name)}</span>
                        <small class="np-char-item-sub">${
                            ch.aliases?.length ? `${escapeHtml(ch.aliases.slice(0, 2).join(', '))} · ` : ''
                        }${filledCount} 字段</small>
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

            item.addEventListener('click', async () => {
                if (ch.id === selectedCharId) {
                    if (doc.body && window.matchMedia?.('(max-width: 768px)')?.matches && subAsideOpen) {
                        subAsideOpen = false;
                        saveBoolPref(SUB_ASIDE_OPEN_KEY, subAsideOpen);
                        syncAsideLayoutState();
                    }
                    return;
                }
                if (isDraftDirty()) {
                    const ok = await confirmWithDialog(doc, {
                        title: '有未保存的角色修改',
                        message: `当前正在编辑的角色「${draftChar?.name || ''}」有未保存改动，确定放弃并切换角色吗？`,
                        confirmText: '放弃修改并切换',
                        cancelText: '留在本页',
                    });
                    if (!ok) return;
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
    const normChar = normalizeCharacterEntry(draftChar);
    const resolved = resolveCharacterEntryCore(
        {
            ref: {
                charId: normChar.id,
                name: normChar.name,
                view: previewDims.view,
                upper: previewDims.upper,
                lower: previewDims.lower,
                add: [],
                drop: [],
            },
            pos: '',
            tags: '',
            uc: '',
        },
        { fields: store.fields, characters: [normChar] },
    );

    const activeCount = (resolved.fieldStates || []).filter(s => s.active).length;
    previewPre.textContent = [
        `命中字段: ${activeCount} / ${(resolved.fieldStates || []).length} 个非空字段`,
        `正向词 (Character Prompt): ${resolved.prompt || '(空)'}`,
        `角色负面 (Character UC): ${resolved.uc || '(空)'}`,
    ].join('\n');

    if (libPre) {
        libPre.textContent = buildCharLibEntry(normChar, store.fields) || '(空)';
    }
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
    const existingGroups = listCharacterGroups(store.characters);
    const avatarUrl = draftChar.avatarPath ? toFetchUrl(draftChar.avatarPath) : '';

    const renderGroupSection = (groupKey) => {
        const groupFields = fields.filter(f => f.group === groupKey);
        if (groupFields.length === 0) return '';
        const groupTitle = FIELD_GROUP_LABELS[groupKey] || groupKey;
        const rowsHtml = groupFields.map((f) => {
            const val = String(draftChar.fields?.[f.id] ?? '');
            const ov = draftChar.defaultOverrides?.[f.id] || '';
            const globalLabel = f.default === 'off' ? '关' : '开';
            return `
                <div class="np-char-field-row" data-field-id="${escapeHtml(f.id)}">
                    <div class="np-char-field-head">
                        <div class="np-char-field-meta">
                            <span class="np-char-field-label">${escapeHtml(f.label)}</span>
                            <code class="np-char-field-key">${escapeHtml(f.key)}</code>
                            <span class="np-char-field-when" title="${escapeHtml(f.llmHint || '')}">${escapeHtml(formatWhenBadge(f.when))}</span>
                        </div>
                        <select class="np-char-override-sel" data-override-for="${escapeHtml(f.id)}" title="单角色覆写全局默认开关（如常戴眼镜角色可将眼镜覆写为默认开）">
                            <option value=""${ov === '' ? ' selected' : ''}>跟随全局 (默认${globalLabel})</option>
                            <option value="on"${ov === 'on' ? ' selected' : ''}>本角色默认开 (on)</option>
                            <option value="off"${ov === 'off' ? ' selected' : ''}>本角色默认关 (off)</option>
                        </select>
                    </div>
                    <textarea rows="2" class="np-char-field-input" data-val-for="${escapeHtml(f.id)}" placeholder="${escapeHtml(f.llmHint || `填写 ${f.key} 英文 tag（留空则不占目录）`)}">${escapeHtml(val)}</textarea>
                </div>
            `;
        }).join('');

        if (groupKey === 'detail') {
            const hasFilled = groupFields.some(f => String(draftChar.fields?.[f.id] ?? '').trim());
            return `
                <details class="cc-form-section np-char-detail-group"${hasFilled ? ' open' : ''}>
                    <summary class="form-section-title" style="cursor:pointer;">${escapeHtml(groupTitle)} (${groupFields.length})</summary>
                    <div class="np-char-field-list">${rowsHtml}</div>
                </details>
            `;
        }

        return `
            <div class="cc-form-section">
                <div class="form-section-title">${escapeHtml(groupTitle)}</div>
                <div class="np-char-field-list">${rowsHtml}</div>
            </div>
        `;
    };

    const dimControlsHtml = ['view', 'upper', 'lower'].map((dim) => {
        const titles = { view: '视角', upper: '上身', lower: '下身' };
        const labels = {
            front: '正面', side: '侧面', back: '背面',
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

    const datalistHtml = existingGroups.map(g => `<option value="${escapeHtml(g)}"></option>`).join('');

    detailEl.innerHTML = `
        <div class="np-char-detail-inner">
            <div class="cc-form-section">
                <div class="form-section-title cc-section-head">
                    <span>基础信息</span>
                    <div class="cc-section-head-actions">
                        <span class="np-char-id-pill">ID: ${escapeHtml(draftChar.id)}</span>
                        <button type="button" class="btn-secondary" data-act="duplicate-char">复制角色</button>
                        <button type="button" class="btn-danger" data-act="delete-char" style="padding:2px 8px;font-size:12px;">删除角色</button>
                    </div>
                </div>
                <div class="np-char-base-grid">
                    <div class="np-char-avatar-box">
                        <div class="np-char-avatar-drop" data-act="avatar-drop" title="点击或拖拽上传角色参考头像">
                            ${avatarUrl
                                ? `<img src="${escapeHtml(avatarUrl)}" alt="头像" />`
                                : `<span>点击/拖图<br/>上传头像</span>`}
                        </div>
                        <input type="file" accept="image/*" data-el="avatar-file" style="display:none;" />
                        <div class="np-char-avatar-actions">
                            <button type="button" class="btn-secondary" data-act="avatar-pick">上传头像</button>
                            ${avatarUrl ? '<button type="button" class="btn-secondary" data-act="avatar-clear">清除</button>' : ''}
                        </div>
                    </div>
                    <div class="np-char-base-inputs">
                        <div class="np-char-base-row-2">
                            <div class="form-group form-stacked">
                                <label>角色名称（供 <code>[char|ref:名称]</code> 匹配）</label>
                                <input type="text" data-base="name" value="${escapeHtml(draftChar.name)}" placeholder="例如 角色A / Alice" />
                            </div>
                            <div class="form-group form-stacked">
                                <label>分组 / 世界观（可选，用于左侧折叠归类）</label>
                                <input type="text" data-base="group" list="np-char-group-datalist" value="${escapeHtml(draftChar.group || '')}" placeholder="如：现代都市 / 奇幻冒险（留空=未分组）" />
                                <datalist id="np-char-group-datalist">${datalistHtml}</datalist>
                            </div>
                        </div>
                        <div class="form-group form-stacked">
                            <label>别称 / 别名（英文逗号分隔，如 别称1, 别称2）</label>
                            <input type="text" data-base="aliases" value="${escapeHtml((draftChar.aliases || []).join(', '))}" placeholder="可选：别名1, 别名2" />
                        </div>
                    </div>
                </div>
            </div>

            ${FIELD_GROUPS.map(renderGroupSection).join('')}

            <details class="cc-form-section np-char-preview-card" open>
                <summary class="form-section-title" style="cursor:pointer;">三维度展开 & 目录预览</summary>
                <div class="np-char-preview-dims">${dimControlsHtml}</div>
                <pre class="np-char-preview-pre" data-el="char-preview-pre"></pre>
                <div class="np-char-lib-row">
                    <span>规划 AI 极简目录：</span>
                    <code data-el="char-lib-pre"></code>
                </div>
            </details>
        </div>
    `;

    // 基础输入绑定
    detailEl.querySelector('[data-base="name"]')?.addEventListener('input', (e) => {
        draftChar.name = e.target.value;
        updateSaveButtonState();
        renderCharacterDetailPreview(detailEl);
    });
    detailEl.querySelector('[data-base="group"]')?.addEventListener('input', (e) => {
        draftChar.group = e.target.value;
        updateSaveButtonState();
    });
    detailEl.querySelector('[data-base="aliases"]')?.addEventListener('input', (e) => {
        draftChar.aliases = e.target.value.split(/[,，\n]/).map(s => s.trim()).filter(Boolean);
        updateSaveButtonState();
        renderCharacterDetailPreview(detailEl);
    });

    // 头像上传/拖拽/清除
    const fileInput = detailEl.querySelector('[data-el="avatar-file"]');
    const dropBox = detailEl.querySelector('[data-act="avatar-drop"]');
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
            draftChar.avatarPath = uploaded.path;
            renderCharacterDetail();
            updateSaveButtonState();
            showToast(doc, '头像已上传，请点击顶栏「保存」生效', 'info');
        } catch (err) {
            showToast(doc, `上传头像失败：${err?.message || err}`, 'error');
        }
    };

    detailEl.querySelector('[data-act="avatar-pick"]')?.addEventListener('click', () => fileInput?.click());
    dropBox?.addEventListener('click', () => fileInput?.click());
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
    detailEl.querySelector('[data-act="avatar-clear"]')?.addEventListener('click', () => {
        draftChar.avatarPath = '';
        renderCharacterDetail();
        updateSaveButtonState();
    });

    // 复制 / 删除角色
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
        const ok = await confirmWithDialog(doc, {
            title: '删除角色',
            message: `确定永久删除角色「${draftChar.name}」吗？`,
            hint: '将同时移除该角色在角色卡默认与聊天覆盖中的激活绑定。',
            confirmText: '删除角色',
        });
        if (!ok) return;
        const targetId = draftChar.id;
        deleteCharacter(targetId);
        await saveImageCharacterStoreNow().catch(() => {});
        selectedCharId = '';
        draftChar = null;
        originalDraftJson = '';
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
            const fid = ta.getAttribute('data-val-for');
            draftChar.fields ||= {};
            const val = ta.value;
            if (val.trim()) draftChar.fields[fid] = val;
            else delete draftChar.fields[fid];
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
    const chars = getImageCharacterStore().characters;
    const hit = chars.find(c => c && c.id === charId) || null;
    if (!hit) {
        selectedCharId = '';
        draftChar = null;
        originalDraftJson = '';
    } else {
        selectedCharId = hit.id;
        draftChar = cloneCharDraft(hit);
        originalDraftJson = JSON.stringify(draftChar);
    }
    renderFilterBar();
    renderCharacterList();
    renderCharacterDetail();
}

async function handleSaveCharacter() {
    if (getImageCharacterStoreError() || !draftChar) return;
    const normalized = normalizeCharacterEntry(draftChar);
    if (!String(draftChar.name || '').trim()) {
        showToast(doc, '请填写角色名称', 'warning');
        return;
    }

    try {
        const saved = upsertCharacter(normalized);
        await saveImageCharacterStoreNow();
        selectedCharId = saved.id;
        draftChar = cloneCharDraft(saved);
        originalDraftJson = JSON.stringify(draftChar);
        renderHostCardTree();
        renderBindingBar();
        renderFilterBar();
        renderCharacterList();
        renderCharacterDetail();
        showSavedFeedback();
    } catch (err) {
        showToast(doc, `保存角色失败：${err?.message || err}`, 'error');
    }
}

async function handleCreateCharacter() {
    if (getImageCharacterStoreError()) return;
    if (isDraftDirty()) {
        const ok = await confirmWithDialog(doc, {
            title: '有未保存的角色修改',
            message: `当前正在编辑的角色「${draftChar?.name || ''}」有未保存改动，确定放弃并新建角色吗？`,
            confirmText: '放弃并新建',
            cancelText: '留在本页',
        });
        if (!ok) return;
    }

    const existingNames = new Set(getImageCharacterStore().characters.map(c => c.name));
    let idx = getImageCharacterStore().characters.length + 1;
    let name = `新角色 ${idx}`;
    while (existingNames.has(name)) {
        idx += 1;
        name = `新角色 ${idx}`;
    }

    const initialGroup = (filterGroup && filterGroup !== UNGROUPED_KEY) ? filterGroup : '';
    const created = upsertCharacter({
        id: createCharacterId(),
        name,
        group: initialGroup,
        aliases: [],
        avatarPath: '',
        fields: {},
        defaultOverrides: {},
    });

    // 若当前选中了某个角色卡/聊天（非全局），顺便为其激活新建的角色
    const editState = getBindingEditingState();
    if (!editState.isGlobal && (editState.hasChat || editState.hasCard)) {
        const nextIds = [...new Set([...editState.editingIds, created.id])];
        if (editState.hasChat) setChatOverrideBinding(editState.ctx.chatId, nextIds);
        else if (editState.hasCard) setCardDefaultBinding(editState.ctx.cardKey, nextIds);
    }

    await saveImageCharacterStoreNow().catch(() => {});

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
    const dirText = buildCharLibDirectory(characters, store.fields);

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-charlib-dialog';

    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>规划 AI 角色目录预览 (<code>{{ccore_image_charlib}}</code>)</h3>
                <div class="np-field-dialog-sub">当前生效来源：${escapeHtml(sourceText)} · 激活角色 ${characters.length} 人</div>
            </div>
            <button type="button" class="header-close-btn" data-act="close">✕</button>
        </div>
        <div class="np-field-dialog-body">
            <pre class="np-charlib-preview-pre">${escapeHtml(dirText || '（当前上下文未激活任何角色，规划提示词中 {{ccore_image_charlib}} 为空）')}</pre>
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

function bindEventsOnce() {
    if (listenersBound || !doc) return;
    listenersBound = true;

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

    $('np-char-clear-chat-override')?.addEventListener('click', () => {
        const { isGlobal, ctx } = getBindingEditingState();
        if (isGlobal || !ctx.chatId) return;
        setChatOverrideBinding(ctx.chatId, null);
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

    window.addEventListener(IMAGE_CHARACTERS_EVENT, () => {
        if (!doc) return;
        renderStoreErrorBanner();
        renderHostCardTree();
        renderBindingBar();
        renderFilterBar();
        renderCharacterList();
        updateBindingsButtonBadge();
        if (!isDraftDirty() && selectedCharId) {
            const hit = getImageCharacterStore().characters.find(c => c.id === selectedCharId);
            if (hit) {
                draftChar = cloneCharDraft(hit);
                originalDraftJson = JSON.stringify(draftChar);
                renderCharacterDetail();
            }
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

    renderStoreErrorBanner();
    renderHostCardTree();
    renderBindingBar();
    renderFilterBar();
    updateBindingsButtonBadge();

    const chars = getImageCharacterStore().characters;
    if (!selectedCharId && chars.length > 0) {
        selectedCharId = chars[0].id;
        draftChar = cloneCharDraft(chars[0]);
        originalDraftJson = JSON.stringify(draftChar);
    } else if (selectedCharId && !chars.some(c => c.id === selectedCharId)) {
        selectedCharId = chars[0]?.id || '';
        draftChar = selectedCharId ? cloneCharDraft(chars[0]) : null;
        originalDraftJson = draftChar ? JSON.stringify(draftChar) : '';
    } else if (selectedCharId && !isDraftDirty()) {
        const latest = chars.find(c => c.id === selectedCharId);
        if (latest) {
            draftChar = cloneCharDraft(latest);
            originalDraftJson = JSON.stringify(draftChar);
        }
    }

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
    if (!initialized) {
        initialized = true;
    }
    refreshImageCharacters(doc);
}
