/**
 * 角色绑定页主逻辑
 * 左栏：角色树（角色 -> 展开其聊天）；右栏：选中节点的编辑器。
 *
 * 层级（Model A 继承/逐键覆盖）：
 *   有效值 = 默认 < 角色级 < 聊天级；聊天只覆盖显式设过的键，其余继承下层。
 *   - 半灰(默认)/实心(覆盖)：effective 与全局默认比较；"继承自角色"徽标标示来自角色层。
 *   - 存储用 Delta：override 仅在该节点设的值 ≠ 下层时才写入；拨回下层即删除 override（会员制仍保留）。
 *
 * 注意：本脚本跑在 iframe 内；ST 实时数据经 `import { getContext } from '../../../../../../extensions.js'`
 * 直接获取（同目录 Toolbox.js 已验证可用）。切勿 import script.js（相对路径 404）。
 */

import { translate } from '../../../../../../i18n.js';
import configManager from '../../singleton/configManager.js';
import { refreshOnModuleConfigChange } from '../../core/contextBottomUI.js';
import { IframeDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';
import { mountModulePickList } from '../../shared/ModulePickList.js';
// 直接 import SillyTavern 的 getContext（同目录 Toolbox.js 已验证可用：iframe 内可经此拿到实时角色/聊天上下文）
// ⚠️ getContext() 返回对象含 chat 数组（st-context.js:96）——iframe 内不要 import script.js（404），
// 一律走 getContext().chat 拿实时聊天数组。
import { getContext } from '../../../../../../extensions.js';
import {
    getChatModuleEntryConfig,
    writeChatModuleEntriesConfig,
    notifyChatModuleEntriesChange,
    collectWorldBookModuleEntries,
} from '../../core/chatModuleEntryStore.js';
import { createEmptyBoundVariable } from '../../config/characterBindingTemplate.js';
import { applyCurrentVariables } from '../variable-binding/variableBindingState.js';
import { getCharMacroConfig, saveCharMacroConfig } from '../../core/charMacroStore.js';
import { generateBindingChangesSummary } from './ChangesSummary.js';
import { generateModuleDataPromptFromChat } from '../../modules/promptGenerator.js';
import * as chatFileBridge from '../../shared/chatFileBridge.js';
import { getAvatarThumbUrl } from '../../shared/characterBridge.js';
import { timestampToMoment } from '../../../../../../utils.js';

// 全局文档引用（指向 iframe 的 document）
let doc = null;
// 角色树滚动位置记忆：重新打开编辑器 / 进入本视图后还原，避免频繁编辑时角色栏跳回顶部
const BINDING_TREE_SCROLL_KEY = 'ccore_bindingtree_scroll';
import { persistScroll, restoreScroll } from '../../shared/scrollPersistence.js';
let treeListEl = null;
let detailEl = null;
let selected = null;                 // { scope, charName, chatFile }
const expandedMods = new Set();      // 已展开的模块名
let treeSearchQuery = '';            // 角色树搜索词（实时过滤）
let activeBindingTab = 'binding-tab-modules';   // 当前详情页活动 Tab（跨重渲染记忆，与模块配置详情一致）

// ===== 草稿状态（点保存才生效）=====
// 绑定域：extension_settings.character_bindings（便宜，saveSettings 落盘）
let draftBindings = [];
let savedBindingsJson = '[]';
let bindingsDirty = false;
// 聊天域：当前打开的聊天的 chat_metadata.ccore.*（整份聊天存盘，仅在保存时写一次）
let draftChatEntries = { enabled: true, entries: [] };
let savedChatEntriesJson = '';
let chatEntriesDirty = false;
let draftCharMacros = { activeIndex: -1, modulesActiveIndex: -1, activeByGenerator: {}, options: [] };
let savedCharMacrosJson = '';
let charMacrosDirty = false;
let boundChatKey = '';               // 聊天域草稿归属的当前聊天：角色名::聊天文件名
let chatDraftStaleNotified = false;  // 聊天切换导致草稿失配时只提示一次
let draftEntryIdCounter = 0;

function cloneJson(value) {
    return JSON.parse(JSON.stringify(value));
}

/** 稳定序列化（对象键排序 + 忽略 undefined），用于脏检测与外部改动比对，避免键顺序差异造成误判 */
function stableJson(value) {
    if (value === undefined) return 'null';
    if (Array.isArray(value)) {
        return `[${value.map(v => (v === undefined ? 'null' : stableJson(v))).join(',')}]`;
    }
    if (value && typeof value === 'object') {
        const keys = Object.keys(value).filter(k => value[k] !== undefined).sort();
        return `{${keys.map(k => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

function nextDraftEntryId() {
    draftEntryIdCounter++;
    return `${Date.now()}_${draftEntryIdCounter}`;
}

function getCurrentChatKey() {
    const { charName, chatFile } = getCurrentChat();
    return (charName && chatFile) ? `${charName}::${chatFile}` : '';
}

/* ---- 草稿快照 / 还原 ---- */

function snapshotBindings() {
    draftBindings = cloneJson(configManager.getBindings());
    savedBindingsJson = stableJson(draftBindings);
    bindingsDirty = false;
}

function snapshotChatDomain() {
    boundChatKey = getCurrentChatKey();
    draftChatEntries = cloneJson(getChatModuleEntryConfig());
    savedChatEntriesJson = stableJson(draftChatEntries);
    chatEntriesDirty = false;
    draftCharMacros = cloneJson(getCharMacroConfig());
    savedCharMacrosJson = stableJson(draftCharMacros);
    charMacrosDirty = false;
    chatDraftStaleNotified = false;
}

/* ---- 变更标记 / 保存按钮 ---- */

function markBindingsDirty() {
    bindingsDirty = true;
    updateSaveButtonState();
}

function markChatEntriesDirty() {
    chatEntriesDirty = true;
    updateSaveButtonState();
}

function markCharMacrosDirty() {
    charMacrosDirty = true;
    updateSaveButtonState();
}

function hasUnsavedBindingDraft() {
    return bindingsDirty || chatEntriesDirty || charMacrosDirty;
}

/** 聊天域草稿是否已不属于当前打开的聊天（编辑期间切了聊天） */
function isChatDraftStale() {
    return (chatEntriesDirty || charMacrosDirty) && !!boundChatKey && boundChatKey !== getCurrentChatKey();
}

/** 当前聊天是否就是右栏选中的聊天级节点 */
function isSelectedCurrentChat() {
    if (!selected || selected.scope !== 'chat') return false;
    const cur = getCurrentChat();
    return !!cur.chatFile && selected.charName === cur.charName && selected.chatFile === cur.chatFile;
}

function updateSaveButtonState() {
    if (!doc) return;
    const btn = doc.getElementById('header-binding-save-btn');
    if (!btn) return;
    const hasChanges = hasUnsavedBindingDraft();
    btn.disabled = !hasChanges;
    btn.classList.toggle('btn-primary', hasChanges);
    btn.classList.toggle('btn-secondary', !hasChanges);
}

function showBindingSavedFeedback() {
    const btn = doc?.getElementById('header-binding-save-btn');
    if (!btn) return;
    if (btn.dataset.saving === 'true') return;
    btn.dataset.saving = 'true';
    btn.textContent = translate('ccore_msg_saved');
    btn.classList.add('btn-primary', 'saved');
    btn.classList.remove('btn-secondary');
    setTimeout(() => {
        btn.textContent = translate('ccore_btn_save');
        btn.dataset.saving = 'false';
        btn.classList.remove('saved');
        updateSaveButtonState();
    }, 1000);
}

/* ---- 绑定域草稿读写（替代 configManager.getBindings/findBinding/upsertBinding/removeBinding） ---- */

function getBindingsDraft() {
    return draftBindings;
}

function findBindingDraft(scope, charName, chatFile = null) {
    const file = scope === 'chat' ? (chatFile ?? '') : null;
    return draftBindings.find(b =>
        b.scope === scope && b.charName === charName && (b.chatFile ?? null) === file
    ) || null;
}

function upsertBindingDraft(binding) {
    const file = binding.scope === 'chat' ? (binding.chatFile ?? '') : null;
    const normalized = {
        scope: binding.scope === 'chat' ? 'chat' : 'character',
        charName: binding.charName,
        chatFile: file,
        modules: Array.isArray(binding.modules) ? binding.modules : [],
        variables: Array.isArray(binding.variables) ? binding.variables.map(v => ({
            enabled: v.enabled !== false,
            name: String(v.name || ''),
            value: v.value == null ? '' : String(v.value),
            comment: v.comment == null ? '' : String(v.comment),
        })) : [],
    };
    const idx = draftBindings.findIndex(b =>
        b.scope === normalized.scope && b.charName === normalized.charName && (b.chatFile ?? null) === file
    );
    if (idx !== -1) draftBindings[idx] = normalized;
    else draftBindings.push(normalized);
    markBindingsDirty();
}

function removeBindingDraft(scope, charName, chatFile = null) {
    const file = scope === 'chat' ? (chatFile ?? '') : null;
    draftBindings = draftBindings.filter(b =>
        !(b.scope === scope && b.charName === charName && (b.chatFile ?? null) === file)
    );
    markBindingsDirty();
}

function renameCharacterInDraft(oldName, newName) {
    if (!oldName || !newName || oldName === newName) return;
    let changed = false;
    for (const b of draftBindings) {
        if (b.charName === oldName) {
            b.charName = newName;
            changed = true;
        }
    }
    if (changed) markBindingsDirty();
}

/**
 * 初始化角色绑定页
 * @param {Document} iframeDocument iframe 的文档对象
 */
export function initCharacterBinding(iframeDocument) {
    doc = iframeDocument;
    treeListEl = doc.getElementById('binding-tree-list');
    detailEl = doc.getElementById('binding-detail-content');
    if (!treeListEl || !detailEl) return;

    // 实时记忆角色树滚动位置（关闭/重新打开编辑器时还原）
    treeListEl.addEventListener('scroll', () => persistScroll(treeListEl, BINDING_TREE_SCROLL_KEY));

    // 初始化草稿（绑定域 + 当前聊天域），此后所有页面编辑都只改草稿
    snapshotBindings();
    snapshotChatDomain();

    // 顶栏独立「保存」按钮（仅角色绑定视图显示；不触碰模块/生成内容保存）
    const headerSaveBtn = doc.getElementById('header-binding-save-btn');
    if (headerSaveBtn) headerSaveBtn.addEventListener('click', onBindingSaveClick);

    // 角色树搜索：输入即过滤（修复此前搜索框失效）
    const searchEl = doc.getElementById('binding-tree-search');
    if (searchEl) {
        searchEl.addEventListener('input', () => {
            treeSearchQuery = (searchEl.value || '').trim();
            renderTree();
        });
    }

    renderTree();
    updateSaveButtonState();

    // 切换到本视图时刷新（支持"当前聊天自动跟随"）
    const navItem = doc.querySelector('.nav-item[data-target="view-profiles"]');
    if (navItem) {
        navItem.addEventListener('click', () => {
            // 仅在"进入"（而非已在角色绑定页重复点击）时从 localStorage 还原上次滚动位置，
            // 避免同会话内编辑/切换时把当前滚动位置错误跳回存档值
            const entering = !navItem.classList.contains('active');
            if (entering) syncChatDomainIfClean();
            renderTree();
            if (entering) restoreBindingTreeScroll();
        });
    }

    // 若角色绑定是启动时的初始视图（上次离开前停留在此），激活后异步还原滚动位置
    requestAnimationFrame(() => {
        if (doc.getElementById('view-profiles')?.classList.contains('active')) {
            restoreBindingTreeScroll();
        }
    });
}

/**
 * 重开编辑器时的轻量刷新：只重渲角色树，不重跑 init（避免重复绑定事件），
 * 也不动未保存的编辑状态。仅当角色绑定视图当前可见时执行。
 */
export function refreshCharacterBinding() {
    if (!doc) return;
    if (!doc.getElementById('view-profiles')?.classList.contains('active')) return;
    syncChatDomainIfClean();
    renderTree();
    updateSaveButtonState();
}

/**
 * 重开编辑器/切回本视图时，若当前聊天已变化：
 * - 聊天域草稿干净 → 直接按新聊天重新快照（绑定域草稿保留）；
 * - 聊天域草稿有未保存改动 → 保留原归属（保存时会拦截并提示），仅提示一次。
 */
function syncChatDomainIfClean() {
    const curKey = getCurrentChatKey();
    if (curKey === boundChatKey) return;
    if (!chatEntriesDirty && !charMacrosDirty) {
        snapshotChatDomain();
        return;
    }
    if (!chatDraftStaleNotified) {
        chatDraftStaleNotified = true;
        showToast(translate('ccore_binding_chat_draft_stale_notice'), 'warning');
    }
}

/* ===================== 左栏角色树 ===================== */

// ST 实时数据：经 import 的 getContext 直接取（iframe 内可用，见文件头说明）
function getCurrentChat() {
    try {
        const ctx = getContext();
        const charName = ctx?.characters?.[ctx.characterId]?.name || '';
        const chatFile = ctx?.chatId ?? '';
        return { charName, chatFile };
    } catch {
        return { charName: '', chatFile: '' };
    }
}

function getRealCharacters() {
    try {
        const chars = getContext()?.characters || [];
        return chars
            .filter(c => c && c.name)
            .map(c => ({ name: c.name, avatar: c.avatar }));
    } catch {
        return [];
    }
}

// 按角色名缓存聊天列表（Promise<string[]>），避免反复请求
const chatCache = new Map();
function getChatNamesForChar(charName, avatar) {
    if (chatCache.has(charName)) return chatCache.get(charName);
    const p = (async () => {
        try {
            const ctx = getContext();
            const headers = ctx?.getRequestHeaders?.() || {};
            const response = await fetch('/api/characters/chats', {
                method: 'POST',
                headers,
                body: JSON.stringify({ avatar_url: avatar }),
            });
            if (!response.ok) return [];
            const data = await response.json();
            // 返回完整元数据：文件名 / 楼层数 chat_items / 文件大小 file_size / 最后消息 last_mes
            return Object.values(data || {}).map(x => ({
                name: String(x.file_name || '').replace(/\.jsonl$/, ''),
                chat_items: x.chat_items,
                file_size: x.file_size,
                last_mes: x.last_mes,
            }));
        } catch {
            return [];
        }
    })();
    chatCache.set(charName, p);
    return p;
}

function fmtChatMetaDate(v) {
    if (!v) return '';
    const d = new Date(v);
    if (isNaN(d.getTime())) return String(v);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function renderTree() {
    if (!treeListEl) return;
    const prevScroll = treeListEl.scrollTop; // 重渲前记录，便于同会话内编辑后保留位置
    treeListEl.innerHTML = '';

    const current = getCurrentChat();
    let realChars = getRealCharacters();
    // 角色树搜索过滤（大小写不敏感）
    if (treeSearchQuery) {
        const q = treeSearchQuery.toLowerCase();
        realChars = realChars.filter(c => (c.name || '').toLowerCase().includes(q));
    }
    // 当前角色置顶（如有）
    if (current.charName) {
        const idx = realChars.findIndex(c => c.name === current.charName);
        if (idx > 0) {
            const [cur] = realChars.splice(idx, 1);
            realChars.unshift(cur);
        }
    }
    const realNames = new Set(realChars.map(c => c.name));
    const bindings = getBindingsDraft();

    // 1) 真实角色（扁平，聊天选择移到右栏下拉）
    for (const char of realChars) {
        treeListEl.appendChild(buildCharNode(char.name, current, false));
    }

    // 2) 配置中存在但已找不到的角色（改名/删除后残留），仅显示角色节点
    const danglingNames = [...new Set(bindings.map(b => b.charName))]
        .filter(name => name && !realNames.has(name))
        .filter(name => !treeSearchQuery || name.toLowerCase().includes(treeSearchQuery.toLowerCase()));
    for (const name of danglingNames) {
        treeListEl.appendChild(buildCharNode(name, current, true));
    }

    // 首次进入且存在当前角色：自动选中（不覆盖用户后续手动选择）
    if (!selected && current.charName && realNames.has(current.charName)) {
        selected = { scope: 'character', charName: current.charName, chatFile: null };
    }
    // 同会话内重渲（增删/重定向角色绑定等）保留当前滚动位置。
    // 必须同步设置：下方 await renderDetail()（含 fetch 聊天列表）会在后续帧续延，
    // 若放在 await 之后才设置，会在此刻已完成的进入时存档还原（rAF）之后把它覆盖回 0。
    treeListEl.scrollTop = prevScroll;
    applyActive();
    await renderDetail();
}

// 从 localStorage 还原角色树滚动位置（仅当角色绑定视图可见时有效，隐藏元素设置 scrollTop 无效）
function restoreBindingTreeScroll() {
    if (!treeListEl) return;
    if (!doc.getElementById('view-profiles')?.classList.contains('active')) return;
    restoreScroll(treeListEl, BINDING_TREE_SCROLL_KEY);
}

function firstChar(s) {
    return (s || '?').trim().charAt(0).toUpperCase();
}

function buildCharNode(name, current, isDangling) {
    const node = doc.createElement('div');
    node.className = 'binding-tree-char';
    const realChar = !isDangling ? (getRealCharacters().find(c => c.name === name) || null) : null;
    const ph = firstChar(name);
    const avFile = realChar && realChar.avatar && realChar.avatar !== 'none' ? realChar.avatar : '';
    const avatarHtml = avFile
        ? `<img class="binding-tree-avatar" src="${escapeAttr(getAvatarThumbUrl(avFile))}" data-ph="${escapeAttr(ph)}">`
        : `<span class="binding-tree-avatar">${escapeHtml(ph)}</span>`;
    node.innerHTML = `
        <div class="binding-tree-row" data-char="${escapeAttr(name)}">
            ${avatarHtml}
            <span class="binding-tree-name">${escapeHtml(name)}</span>
            ${isDangling ? `<span class="binding-tree-missing" title="${translate('ccore_binding_missing_char')}">⚠</span>` : ''}
            ${name === current.charName ? `<span class="binding-tree-current" title="${translate('ccore_binding_current_chat')}">●</span>` : ''}
            ${isDangling
                ? `<button class="btn-secondary binding-char-repoint" data-repoint-char="${escapeAttr(name)}" title="${translate('ccore_binding_repoint_char')}">${translate('ccore_binding_repoint_char')}</button>`
                    + `<button class="btn-secondary binding-char-del" data-del-char="${escapeAttr(name)}" title="${translate('ccore_binding_missing_char')}">${translate('ccore_binding_delete')}</button>`
                : ''}
        </div>
        `;
    node.querySelector('.binding-tree-row').addEventListener('click', () => selectNode('character', name, null));
    node.querySelectorAll('img.binding-tree-avatar').forEach(img => {
        img.onerror = () => {
            const s = doc.createElement('span');
            s.className = 'binding-tree-avatar';
            s.textContent = img.dataset.ph || '';
            img.replaceWith(s);
        };
    });
    const del = node.querySelector('.binding-char-del');
    if (del) del.addEventListener('click', e => { e.stopPropagation(); deleteCharBinding(name); });
    const repoint = node.querySelector('.binding-char-repoint');
    if (repoint) repoint.addEventListener('click', e => { e.stopPropagation(); repointCharBinding(name); });
    return node;
}

// 删除整个悬空角色节点（角色级 + 其下所有聊天级绑定）
function deleteCharBinding(name) {
    const all = getBindingsDraft().filter(b => b.charName === name);
    all.forEach(b => removeBindingDraft(b.scope, b.charName, b.chatFile ?? null));
    if (selected && selected.charName === name) selected = null;
    renderTree();
}

// 把某个（通常已悬空的）角色名下的全部绑定重指到新角色名
function repointCharBinding(oldName) {
    const realChars = getRealCharacters().filter(c => c.name !== oldName);
    const options = realChars.length
        ? realChars.map(c => `<label class="binding-repoint-item" style="display:block;padding:4px 2px;cursor:pointer;"><input type="radio" name="repoint-target" value="${escapeAttr(c.name)}"> ${escapeHtml(c.name)}</label>`).join('')
        : `<div style="color:var(--text-muted);padding:6px;">${translate('ccore_binding_no_char')}</div>`;
    const dialog = new IframeDialog(doc);
    const d = dialog;
    dialog.open({
        title: translate('ccore_binding_repoint_char'),
        content: `<div style="margin-bottom:8px;">${translate('ccore_binding_repoint_confirm').replace('{name}', escapeHtml(oldName))}</div>
            <div style="max-height:300px;overflow:auto;border:1px solid var(--border-light);border-radius:4px;padding:6px;">${options}</div>`,
        buttons: [
            {
                text: translate('ccore_binding_repoint_confirm_btn'),
                className: 'btn-primary',
                onClick: () => {
                    const sel = doc.querySelector('input[name="repoint-target"]:checked');
                    if (!sel) return; // 未选则保持弹窗
                    renameCharacterInDraft(oldName, sel.value);
                    d.close();
                    renderTree();
                }
            },
            { text: translate('ccore_btn_cancel'), className: 'btn-secondary', onClick: (dd) => dd.close() }
        ]
    });
}

function selectNode(scope, charName, chatFile) {
    selected = { scope, charName, chatFile };
    renderTree();
}

// 重渲染后恢复选中高亮（renderTree 末尾调用）
function applyActive() {
    if (!treeListEl || !selected) return;
    treeListEl.querySelectorAll('.binding-tree-row').forEach(r => r.classList.remove('active'));
    const sel = treeListEl.querySelector(
        `.binding-tree-row[data-char="${CSS.escape(selected.charName)}"]:not([data-chat])`
    );
    if (sel) sel.classList.add('active');
}

/* ===================== 右栏编辑器 + Model A 解析 ===================== */

function getModuleDef(modName) {
    return configManager.getModules(true).find(m => m.name === modName) || null;
}

function getNodeBinding() {
    let b = findBindingDraft(selected.scope, selected.charName, selected.chatFile);
    if (!b) {
        b = { scope: selected.scope, charName: selected.charName, chatFile: selected.scope === 'chat' ? selected.chatFile : null, modules: [], variables: [] };
    }
    return b;
}

function ensureModuleEntry(b, modName) {
    let entry = b.modules.find(m => m.name === modName);
    if (!entry) {
        entry = { name: modName, variableOverrides: {} };
        b.modules.push(entry);
    }
    return entry;
}

// 某模块在某节点下的有效状态（默认 < 角色 < 聊天）
function resolveModuleState(modName) {
    const def = getModuleDef(modName);
    const charB = findBindingDraft('character', selected.charName, null);
    const chatB = selected.scope === 'chat' ? findBindingDraft('chat', selected.charName, selected.chatFile) : null;
    const charEntry = charB?.modules?.find(m => m.name === modName);
    const chatEntry = chatB?.modules?.find(m => m.name === modName);
    const defEnabled = def ? (def.enabled !== false) : true;
    const effectiveEnabled = (chatEntry && typeof chatEntry.moduleOverride === 'boolean') ? chatEntry.moduleOverride
        : ((charEntry && typeof charEntry.moduleOverride === 'boolean') ? charEntry.moduleOverride : defEnabled);
    const entryHere = selected.scope === 'chat' ? chatEntry : charEntry;
    const moduleSetHere = !!(entryHere && typeof entryHere.moduleOverride === 'boolean');
    const inheritedModule = !moduleSetHere && effectiveEnabled !== defEnabled;
    return { def, charEntry, chatEntry, defEnabled, effectiveEnabled, moduleSetHere, inheritedModule };
}

function resolveVarState(modName, varName) {
    const { def, charEntry, chatEntry } = resolveModuleState(modName);
    const defVar = def?.variables?.find(v => v.name === varName);
    const defVarEnabled = defVar ? (defVar.enabled !== false) : true;
    const charVO = charEntry?.variableOverrides?.[varName];
    const chatVO = chatEntry?.variableOverrides?.[varName];
    const effective = typeof chatVO === 'boolean' ? chatVO
        : (typeof charVO === 'boolean' ? charVO : defVarEnabled);
    const entryHere = selected.scope === 'chat' ? chatEntry : charEntry;
    const varSetHere = !!(entryHere && typeof entryHere.variableOverrides?.[varName] === 'boolean');
    const inherited = !varSetHere && effective !== defVarEnabled;
    return { defVar, defVarEnabled, effective, varSetHere, inherited };
}

// 判断某模块在本节点是否显式钉住（有 moduleOverride 或变量覆盖）
function isModuleOverridden(st) {
    const entryHere = selected.scope === 'chat' ? st.chatEntry : st.charEntry;
    if (!entryHere) return false;
    if (typeof entryHere.moduleOverride === 'boolean') return true;
    return Object.keys(entryHere.variableOverrides || {}).length > 0;
}

async function renderDetail() {
    if (!detailEl) return;

    if (!selected) {
        detailEl.innerHTML = `<div style="text-align:center;margin-top:50px;color:var(--text-muted);"><p>${translate('ccore_binding_select_hint')}</p></div>`;
        return;
    }

    // 移动端：同步切到详情单栏，不依赖下方的异步聊天列表请求（避免点击角色后切换被网络延迟/卡住）
    if (window.innerWidth <= 768) {
        doc.body.classList.add('mobile-view-detail-binding');
    }

    const scopeLabel = selected.scope === 'character'
        ? translate('ccore_binding_scope_character')
        : translate('ccore_binding_scope_chat');
    // 角色级只显示角色名；聊天级显示「角色名 · 聊天名」
    const title = selected.scope === 'character'
        ? selected.charName
        : `${selected.charName} · ${selected.chatFile}`;

    // 构建聊天下拉选项（当前聊天置顶；默认=角色级）
    const current = getCurrentChat();
    const isCurrentChar = current.charName === selected.charName;
    let chatOptions = [];
    // 真实角色（任意角色）都可枚举其聊天列表，用于配置聊天级绑定 / 跨聊天取 module_data
    const selectedChar = getRealCharacters().find(c => c.name === selected.charName);
    if (selectedChar?.avatar) {
        const chats = await getChatNamesForChar(selected.charName, selectedChar.avatar);
        // 按最后消息时间从新到旧排序（复用 ST 的 timestampToMoment，兼容 last_mes 各种历史格式）；当前聊天随后置顶
        chats.sort((a, b) => {
            const tv = (x) => {
                if (x == null || x === '') return 0;
                try { const m = timestampToMoment(x); return m && m.isValid() ? m.valueOf() : 0; }
                catch { return 0; }
            };
            return tv(b.last_mes) - tv(a.last_mes);
        });
        // 当前聊天置顶
        if (isCurrentChar && current.chatFile) {
            const idx = chats.findIndex(c => c.name === current.chatFile);
            if (idx > 0) { const [c] = chats.splice(idx, 1); chats.unshift(c); }
        }
        chatOptions = chats;
    } else {
        // 角色已不存在（改名/删除残留）：列出配置里残留的聊天绑定（无法枚举真实聊天，元数据留空）
        chatOptions = getBindingsDraft()
            .filter(x => x.charName === selected.charName && x.scope === 'chat' && x.chatFile)
            .map(x => ({ name: x.chatFile, chat_items: null, file_size: null, last_mes: null }));
    }

    const isChatScope = selected.scope === 'chat';
    // 聊天级数据（模块条目/角色宏/聊天操作）只能编辑当前打开的聊天，且草稿未失配
    const canEditChatData = isChatScope && isSelectedCurrentChat() && !isChatDraftStale();
    // 四项 Tab 始终显示：「模块条目 / 聊天操作」仅聊天级可用，角色级置灰禁用（保留入口可见，避免被遗忘）
    const tabDefs = [
        ['binding-tab-modules', '模块覆盖', false],
        ['binding-tab-vars', '变量与宏', false],
        ['binding-tab-entries', '模块条目', !isChatScope],
        ['binding-tab-chatops', '聊天操作', !isChatScope],
    ];
    // 记忆上次选中的 Tab；若它当前被禁用（如从聊天级切回角色级），回退到第一个可用 Tab
    const activeTabDef = tabDefs.find(([t, , disabled]) => t === activeBindingTab && !disabled);
    const activeTab = (activeTabDef || tabDefs[0])[0];
    const tabDisabledTitle = translate('ccore_binding_chat_scope_only');
    const tabItemsHtml = tabDefs.map(([t, label, disabled]) =>
        `<div class="detail-tab-item${t === activeTab ? ' active' : ''}${disabled ? ' disabled' : ''}" data-target="${t}"${disabled ? ` data-disabled="1" title="${escapeAttr(tabDisabledTitle)}"` : ''}>${label}</div>`
    ).join('');

    const scopeOptions = [
        `<option value="" ${!selected.chatFile ? 'selected' : ''}>${translate('ccore_binding_all_chats')}</option>`,
        ...chatOptions.map(chat => {
            const isCur = isCurrentChar && chat.name === current.chatFile;
            const meta = [];
            if (chat.chat_items != null) meta.push(`${chat.chat_items}楼`);
            if (chat.file_size) meta.push(String(chat.file_size));
            if (chat.last_mes) meta.push(fmtChatMetaDate(chat.last_mes));
            const label = meta.length ? `${chat.name}（${meta.join(' · ')}）` : chat.name;
            return `<option value="${escapeAttr(chat.name)}" ${selected.chatFile === chat.name ? 'selected' : ''}>${isCur ? '● ' : ''}${escapeHtml(label)}</option>`;
        }),
    ].join('');

    // 会员制取并集（角色级 + 聊天级）
    const b = findBindingDraft(selected.scope, selected.charName, selected.chatFile);
    const charB = findBindingDraft('character', selected.charName, null);
    const names = new Set();
    (b?.modules || []).forEach(m => names.add(m.name));
    (charB?.modules || []).forEach(m => names.add(m.name));
    // 按模块配置里的 order 排序（而非默认添加顺序）
    const moduleOrderMap = new Map(configManager.getModules(true).map(m => [m.name, typeof m.order === 'number' ? m.order : 0]));
    const modNames = [...names].sort((a, b) => (moduleOrderMap.get(a) ?? 0) - (moduleOrderMap.get(b) ?? 0));

    detailEl.innerHTML = `
        <div class="detail-tabs" id="binding-detail-tabs">
            <div class="sticky-title-group">
                <button class="mobile-only btn-back-icon" id="binding-back-btn" title="${translate('ccore_binding_back_to_chars')}">❮</button>
                <span class="sticky-module-name" title="${escapeHtml(title)}">${escapeHtml(title)}</span>
                <span class="binding-detail-scope">${scopeLabel}</span>
            </div>
            ${tabItemsHtml}
        </div>
        <div class="binding-chat-select-row">
            <label class="binding-chat-select-label">${translate('ccore_binding_chat_select')}</label>
            <select class="binding-chat-select" id="binding-chat-select">
                ${scopeOptions}
            </select>
            ${buildCurrentChatJumpBtn()}
        </div>
        <div class="binding-detail-body" id="binding-detail-body">
            <div class="detail-tab-panel ${activeTab === 'binding-tab-modules' ? 'active' : ''}" id="binding-tab-modules">
                <div class="form-section-title binding-section-head">
                    <span>${translate('ccore_binding_section_modules')}</span>
                    <div class="binding-section-head-actions">
                        <button class="btn-secondary binding-add-btn" id="binding-add-btn">＋ ${translate('ccore_binding_add_module')}</button>
                        <button class="btn-secondary binding-reset-btn" id="binding-reset-btn" title="${translate('ccore_binding_reset')}">${translate('ccore_binding_reset')}</button>
                    </div>
                </div>
                <div class="binding-section-body">
                    <div class="binding-mod-list" id="binding-mod-list">
                        ${modNames.length
                            ? modNames.map(renderModuleBlock).join('')
                            : `<p style="color:var(--text-muted);">${translate('ccore_binding_empty')}</p>`}
                    </div>
                </div>
            </div>
            <div class="detail-tab-panel ${activeTab === 'binding-tab-vars' ? 'active' : ''}" id="binding-tab-vars">
                ${renderVarBindingSection()}
                ${renderCharMacroSection()}
            </div>
            ${isChatScope ? `
            <div class="detail-tab-panel ${activeTab === 'binding-tab-entries' ? 'active' : ''}" id="binding-tab-entries">
                ${renderChatModuleEntriesSection(true)}
            </div>
            <div class="detail-tab-panel ${activeTab === 'binding-tab-chatops' ? 'active' : ''}" id="binding-tab-chatops">
                <div class="form-section-title">${translate('ccore_binding_section_chatops')}</div>
                <div class="binding-section-body">
                    <p style="color:var(--text-muted);">${translate('ccore_binding_section_chatops_hint')}</p>
                    <button class="btn-secondary chat-op-migrate-wb" ${canEditChatData ? '' : 'disabled title="' + escapeAttr(translate('ccore_binding_chat_data_current_only')) + '"'} style="padding:4px 10px;font-size:12px;margin-top:6px;">${translate('ccore_btn_migrate_worldbook_chat')}</button>
                    <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border-light);">
                        <div style="display:flex;align-items:center;flex-wrap:wrap;gap:6px;">
                            <button class="btn-secondary chat-op-get-module-data" style="padding:4px 10px;font-size:12px;">${translate('ccore_btn_get_module_data')}</button>
                            <button class="btn-secondary chat-op-copy-module-data" style="display:none;padding:4px 10px;font-size:12px;">${translate('ccore_btn_copy_module_data')}</button>
                            <span class="chat-op-module-data-status" style="font-size:12px;color:var(--text-muted);"></span>
                        </div>
                        <textarea class="chat-op-module-data-result" readonly style="display:none;width:100%;min-height:180px;margin-top:8px;font-family:monospace;font-size:12px;resize:vertical;"></textarea>
                    </div>
                </div>
            </div>` : ''}
        </div>
    `;

    detailEl.querySelector('#binding-add-btn').addEventListener('click', openAddModuleDialog);
    detailEl.querySelector('#binding-reset-btn').addEventListener('click', onReset);
    const backBtn = detailEl.querySelector('#binding-back-btn');
    if (backBtn) {
        backBtn.addEventListener('click', () => {
            // 仅退出详情视图，回到左栏角色列表（左栏内容仍完好，无需重渲染）
            doc.body.classList.remove('mobile-view-detail-binding');
        });
    }
    const chatSel = detailEl.querySelector('#binding-chat-select');
    chatSel.addEventListener('change', (e) => {
        const v = e.target.value;
        if (v === '') selectNode('character', selected.charName, null);
        else selectNode('chat', selected.charName, v);
    });
    const jumpBtn = detailEl.querySelector('#binding-current-chat-btn');
    if (jumpBtn) {
        jumpBtn.addEventListener('click', () => {
            const current = getCurrentChat();
            if (!current.charName) return;
            const isOnCurrentChat = selected.scope === 'chat' && selected.charName === current.charName && selected.chatFile === current.chatFile;
            if (isOnCurrentChat) {
                // 已在当前聊天聊天级 → 跳回角色级
                selectNode('character', current.charName, null);
            } else {
                // 跳转到当前聊天的聊天级（需确保该角色在树中存在）
                const realNames = new Set(getRealCharacters().map(c => c.name));
                const targetChar = realNames.has(current.charName) ? current.charName : selected.charName;
                selectNode('chat', targetChar, current.chatFile);
            }
        });
    }
    bindModuleBlocks();
    bindChatModuleEntries();
    bindVarBinding();
    bindCharMacro();
    bindChatOpMigrateButton();
    bindChatOpModuleDataButton();
    bindBindingTabs();
}

/**
 * 读取目标聊天的消息与 chat_metadata（只读，不碰当前聊天状态）。
 * 目标就是当前打开的聊天时直接用内存数据（文件可能尚未落盘）；否则 fetch 聊天文件，用完即丢。
 * @param {string} charName
 * @param {string} chatFile
 * @returns {Promise<{messages:Array, chatMetadata:object}>}
 */
async function loadChatMessagesForModuleData(charName, chatFile) {
    const ctx = getContext();
    const current = getCurrentChat();
    if (current.charName === charName && current.chatFile === chatFile && Array.isArray(ctx?.chat)) {
        return { messages: ctx.chat, chatMetadata: ctx?.chatMetadata || {} };
    }
    const char = getRealCharacters().find(c => c.name === charName);
    if (!char?.avatar) throw new Error(translate('ccore_msg_module_data_char_missing'));
    const headers = ctx?.getRequestHeaders?.() || {};
    const response = await fetch('/api/chats/get', {
        method: 'POST',
        headers,
        body: JSON.stringify({ ch_name: char.name, file_name: chatFile, avatar_url: char.avatar }),
        cache: 'no-cache',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data)) throw new Error('聊天文件格式异常');
    const meta = data[0] || null;
    return { messages: data.slice(1), chatMetadata: meta?.chat_metadata || {} };
}

/** 复制文本到剪贴板（iframe 内兼容非安全上下文） */
async function copyTextFromIframe(text) {
    if (navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch { /* 回退 execCommand */ }
    }
    try {
        const ta = doc.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        doc.body.appendChild(ta);
        ta.select();
        const ok = doc.execCommand('copy');
        ta.remove();
        return ok;
    } catch {
        return false;
    }
}

/** 绑定「聊天操作」区的获取 module_data 按钮（任意选中聊天可用，只读加载目标聊天文件） */
function bindChatOpModuleDataButton() {
    const btn = detailEl.querySelector('.chat-op-get-module-data');
    if (!btn) return;
    const copyBtn = detailEl.querySelector('.chat-op-copy-module-data');
    const statusEl = detailEl.querySelector('.chat-op-module-data-status');
    const resultEl = detailEl.querySelector('.chat-op-module-data-result');

    btn.addEventListener('click', async () => {
        if (!selected || selected.scope !== 'chat' || !selected.chatFile) return;
        const targetCharName = selected.charName;
        const targetChatFile = selected.chatFile;
        btn.disabled = true;
        statusEl.textContent = translate('ccore_msg_getting_module_data');
        try {
            const { messages, chatMetadata } = await loadChatMessagesForModuleData(targetCharName, targetChatFile);
            const text = generateModuleDataPromptFromChat(messages, chatMetadata, {
                charName: targetCharName,
                chatFile: targetChatFile,
            });
            resultEl.value = text;
            resultEl.style.display = 'block';
            copyBtn.style.display = 'inline-block';
            statusEl.textContent = `${translate('ccore_msg_module_data_done')}（${messages.length} 层）`;
        } catch (err) {
            statusEl.textContent = translate('ccore_msg_module_data_failed') + (err?.message || '');
        } finally {
            btn.disabled = false;
        }
    });

    copyBtn.addEventListener('click', async () => {
        const text = resultEl.value || '';
        if (!text) return;
        const ok = await copyTextFromIframe(text);
        if (ok) statusEl.textContent = translate('ccore_msg_module_data_copied');
    });
}

/** 绑定「聊天操作」区的搬迁世界书模块按钮（仅聊天级 scope 显示） */
function bindChatOpMigrateButton() {
    const btn = detailEl.querySelector('.chat-op-migrate-wb');
    if (!btn || btn.disabled) return;
    btn.addEventListener('click', async () => {
        const list = await collectWorldBookModuleEntries();
        const now = Date.now();
        for (const item of list) {
            draftChatEntries.entries.push({
                id: nextDraftEntryId(),
                name: item.name,
                content: item.content,
                messageIndex: item.messageIndex,
                enabled: true,
                createdAt: now,
                updatedAt: now,
            });
        }
        if (list.length > 0) markChatEntriesDirty();
        showToast(`${translate('ccore_btn_migrate_worldbook_chat')} 完成，复制 ${list.length} 条到当前聊天（保存后生效）`, 'success');
        renderDetail(); // 刷新条目列表显示新搬迁的条目
    });
}

/** 绑定详情顶部的 tab 切换（模块覆盖/变量设置/模块条目/聊天操作） */
function bindBindingTabs() {
    const tabsEl = detailEl.querySelector('#binding-detail-tabs');
    if (!tabsEl) return;
    tabsEl.querySelectorAll('.detail-tab-item').forEach((tab) => {
        tab.addEventListener('click', () => {
            if (tab.dataset.disabled === '1') return; // 角色级禁用的 Tab 不响应点击
            const target = tab.dataset.target;
            activeBindingTab = target;   // 记忆选择，重渲染后保持（对齐模块配置详情页行为）
            tabsEl.querySelectorAll('.detail-tab-item').forEach((t) => t.classList.toggle('active', t === tab));
            detailEl.querySelectorAll('.detail-tab-panel').forEach((p) => p.classList.toggle('active', p.id === target));
        });
    });
}

/**
 * 当前聊天快捷跳转按钮。
 * - 当前选中的不是「当前聊天的聊天级」→ 显示「🎯 当前聊天」，点击跳到当前聊天的聊天级配置
 * - 当前已是「当前聊天的聊天级」→ 显示「⬅ 角色级」，点击跳回角色级
 * 解决：聊天级模块条目藏在角色树的聊天节点里，手动找麻烦；这个按钮一键到位。
 */
function buildCurrentChatJumpBtn() {
    const current = getCurrentChat();
    if (!current.charName || !current.chatFile) return '';
    const isOnCurrentChat = selected.scope === 'chat' && selected.charName === current.charName && selected.chatFile === current.chatFile;
    return `<button class="btn-secondary binding-current-chat-btn" id="binding-current-chat-btn" style="padding:3px 10px;font-size:12px;flex-shrink:0;"
        title="${isOnCurrentChat ? translate('ccore_binding_jump_char') : translate('ccore_binding_jump_chat')}">
        ${isOnCurrentChat ? '⬅ ' + translate('ccore_binding_jump_char') : '🎯 ' + translate('ccore_binding_jump_chat')}
    </button>`;
}

/** 新增条目的默认楼层：当前楼层 - 2（当前楼层不足时取 0） */
function getDefaultChatEntryFloor() {
    const currentChat = getContext()?.chat;
    const currentFloor = (currentChat && Array.isArray(currentChat)) ? currentChat.length - 1 : 0;
    return Math.max(0, currentFloor - 2);
}

/**
 * 渲染「聊天级模块内容条目」区块。
 * 仅聊天级节点（selected.scope === 'chat'）显示；角色级显示提示「切到具体聊天配置」。
 * 数据存 chat_metadata.ccore.chatModuleEntries（聊天级共享，条目独立于消息生命周期）。
 */
function renderChatModuleEntriesSection(isChatScope) {
    const editable = isChatScope && isSelectedCurrentChat() && !isChatDraftStale();
    // 标题行右侧动作（仅当前聊天可编辑时显示：启用开关 + 新增按钮）
    const headActions = editable ? `
        <div class="binding-section-head-actions">
            <label class="toggle-switch binding-toggle-override" style="margin:0;" title="${translate('ccore_chat_entries_enable')}">
                <input type="checkbox" class="chat-entries-enabled" ${draftChatEntries.enabled !== false ? 'checked' : ''}>
                <span class="slider round"></span>
            </label>
            <button class="btn-secondary chat-entry-add">＋ ${translate('ccore_chat_entries_add')}</button>
        </div>` : '';

    const sectionHead = `
        <div class="form-section-title${isChatScope ? ' binding-section-head' : ''}">
            <span>${translate('ccore_chat_entries_title')}</span>
            ${headActions}
        </div>`;

    if (!isChatScope) {
        return `${sectionHead}
            <div class="binding-section-body"><p style="color:var(--text-muted);">${translate('ccore_chat_entries_scope_hint')}</p></div>`;
    }
    if (!editable) {
        // 模块条目保存在当前打开的聊天里：不是当前聊天/草稿失配时不可编辑
        const hint = isChatDraftStale()
            ? translate('ccore_binding_chat_draft_stale_hint')
            : translate('ccore_binding_chat_data_current_only');
        return `${sectionHead}
            <div class="binding-section-body"><p style="color:var(--text-muted);">${escapeHtml(hint)}</p></div>`;
    }

    const entries = draftChatEntries.entries || [];
    const defaultFloor = getDefaultChatEntryFloor();

    let listHtml = '';
    if (entries.length === 0) {
        listHtml = `<p style="color:var(--text-muted);">${translate('ccore_chat_entries_empty')}</p>`;
    } else {
        listHtml = entries.map((e, idx) => {
            const entryEnabled = e.enabled !== false;
            return `
            <div class="chat-entry-row" data-entry-id="${escapeAttr(e.id)}" style="border:1px solid var(--border-light);border-radius:4px;padding:6px 8px;margin-bottom:6px;${entryEnabled ? '' : 'opacity:0.55;'}"
                ${entryEnabled ? '' : 'data-disabled="1"'}>
                <div style="display:flex;align-items:center;gap:6px;">
                    <label class="toggle-switch binding-toggle-override" style="margin:0;flex-shrink:0;" title="${translate('ccore_chat_entries_enable_one')}">
                        <input type="checkbox" class="chat-entry-enabled" ${entryEnabled ? 'checked' : ''}>
                        <span class="slider round"></span>
                    </label>
                    <span class="chat-entry-idx" style="color:var(--text-muted);font-size:11px;">#${idx + 1}</span>
                    <input type="text" class="chat-entry-name" value="${escapeAttr(e.name)}" placeholder="${translate('ccore_chat_entries_name_ph')}"
                        style="flex:1;min-width:0;padding:3px 6px;border-radius:3px;border:1px solid var(--border-color);background:var(--bg-input);color:var(--text-input);font-size:12px;">
                    <input type="number" class="chat-entry-floor" value="${e.messageIndex}" title="${translate('ccore_chat_entries_floor_title')}"
                        style="width:64px;padding:3px 6px;border-radius:3px;border:1px solid var(--border-color);background:var(--bg-input);color:var(--text-input);font-size:12px;text-align:center;">
                    <button class="btn-secondary chat-entry-del" title="${translate('ccore_binding_delete')}" style="padding:2px 8px;font-size:12px;">✕</button>
                </div>
                <textarea class="chat-entry-content" rows="3" placeholder="${translate('ccore_chat_entries_content_ph')}"
                    style="width:100%;margin-top:4px;padding:4px 6px;border-radius:3px;border:1px solid var(--border-color);background:var(--bg-input);color:var(--text-input);font-size:12px;resize:vertical;box-sizing:border-box;">${escapeHtml(e.content)}</textarea>
            </div>
        `;
        }).join('');
    }

    return `
        ${sectionHead}
        <div class="binding-section-body">
            <div class="chat-entry-list">${listHtml}</div>
            <p style="color:var(--text-muted);font-size:11px;margin-top:6px;">${translate('ccore_chat_entries_hint').replace('{floor}', String(defaultFloor))}</p>
        </div>`;
}

/* ===================== C 变量绑定 区块（角色级/聊天级都显示） ===================== */

/** 当前节点绑定的 variables 数组（无则空） */
function nodeVarBindings() {
    return getNodeBinding().variables || [];
}

/** 渲染「变量设置」区块 */
function renderVarBindingSection() {
    const vars = nodeVarBindings();
    const rows = vars.length
        ? vars.map((v, i) => renderVarBindingRow(v, i)).join('')
        : `<p style="color:var(--text-muted);">${translate('ccore_var_binding_empty')}</p>`;
    return `
        <div class="form-section-title binding-section-head">
            <span>${translate('ccore_var_binding_title')}</span>
            <div class="binding-section-head-actions">
                <button class="btn-secondary var-binding-add">＋ ${translate('ccore_var_binding_add')}</button>
            </div>
        </div>
        <div class="binding-section-body">
            <div class="var-binding-list">${rows}</div>
        </div>`;
}

/**
 * 渲染「角色宏」区块（{{char}} / <char> / <BOT> 的替代文本）。
 * 数据存当前聊天的 chat_metadata.ccore.charMacros，per-chat 无继承：
 * 只有选中「当前打开的聊天」时才可编辑，其余节点显示提示，避免误写。
 */
function renderCharMacroSection() {
    const current = getCurrentChat();
    const stale = isChatDraftStale();
    const isCurrentChat = isSelectedCurrentChat() && !stale;
    const hint = selected.scope !== 'chat'
        ? translate('ccore_char_macro_hint_role')
        : (stale ? translate('ccore_binding_chat_draft_stale_hint')
            : (isCurrentChat ? '' : translate('ccore_char_macro_hint_other')));
    const cfg = isCurrentChat
        ? draftCharMacros
        : { activeIndex: -1, modulesActiveIndex: -1, activeByGenerator: {}, options: [] };
    const defaultName = selected.charName || current.charName || '';
    const textPh = translate('ccore_char_macro_ph').replace('{name}', defaultName);

    // 每行行首按钮：模块 + 每个已启用的生成内容，点哪个就设给谁（可同屏分别设置）
    let generators = [];
    try { generators = configManager.getGenerators() || []; } catch { generators = []; }
    const shortLabel = (s, max = 10) => {
        const str = String(s || '');
        return str.length > max ? `${str.slice(0, max)}…` : str;
    };
    /** 某个 generator 当前生效的索引（未单独设置 → 回退旧版共用项） */
    const genActiveOf = (name) => (Number.isInteger(cfg.activeByGenerator?.[name])
        ? cfg.activeByGenerator[name]
        : cfg.activeIndex);

    // 行首激活按钮：当前生效项高亮
    const useBtnStyle = (active) => 'flex:0 0 auto;padding:2px 8px;font-size:11px;'
        + (active ? 'background:var(--accent-color);color:#fff;border-color:var(--accent-color);' : '');
    const rows = cfg.options.map((text, idx) => {
        const usable = !!String(text).trim();
        const scopeButtons = [
            `<button class="btn-secondary char-macro-use" data-idx="${idx}" data-scope="modules" ${isCurrentChat ? '' : 'disabled'} style="${useBtnStyle(usable && idx === cfg.modulesActiveIndex)}">${escapeHtml(translate('ccore_char_macro_btn_module'))}</button>`,
            ...generators.map(g => `<button class="btn-secondary char-macro-use" data-idx="${idx}" data-scope="${escapeAttr(g.name)}" title="${escapeAttr(g.displayName || g.name)}" ${isCurrentChat ? '' : 'disabled'} style="${useBtnStyle(usable && idx === genActiveOf(g.name))}">${escapeHtml(shortLabel(g.displayName || g.name))}</button>`),
        ].join('');
        return `
            <div class="char-macro-row" data-idx="${idx}" style="display:flex;align-items:center;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
                <div style="display:flex;flex-wrap:wrap;gap:4px;flex:0 0 auto;">${scopeButtons}</div>
                <input type="text" class="char-macro-text" value="${escapeAttr(escapeHtml(text))}" placeholder="${escapeAttr(escapeHtml(textPh))}" ${isCurrentChat ? '' : 'disabled'} style="flex:1 1 160px;min-width:120px;height:28px;padding:6px;border-radius:4px;border:1px solid var(--border-color);background:var(--bg-input);color:var(--text-input);font-size:12px;box-sizing:border-box;${isCurrentChat ? '' : 'opacity:0.6;cursor:not-allowed;'}">
                <button class="btn-secondary char-macro-del" ${isCurrentChat ? '' : 'disabled'} title="${translate('ccore_binding_delete')}" style="flex:0 0 auto;padding:2px 8px;font-size:12px;">✕</button>
            </div>`;
    }).join('');

    return `
        <div class="form-section-title binding-section-head">
            <span>${translate('ccore_char_macro_title')}</span>
        </div>
        <div class="binding-section-body">
            ${hint ? `<p style="color:var(--text-muted);font-size:12px;margin:0 0 6px;">${escapeHtml(hint)}</p>` : ''}
            ${rows || `<p style="color:var(--text-muted);font-size:12px;margin:0 0 8px;">${escapeHtml(translate('ccore_char_macro_empty'))}</p>`}
            <button class="btn-secondary char-macro-add" ${isCurrentChat ? '' : 'disabled'} style="padding:3px 10px;font-size:12px;">＋ ${translate('ccore_char_macro_add')}</button>
            <p style="color:var(--text-muted);font-size:11px;margin:6px 0 0;">${escapeHtml(translate('ccore_char_macro_desc'))}</p>
        </div>`;
}

function renderVarBindingRow(v, idx) {
    const fallback = fallbackHint(v);
    return `
        <div class="var-binding-row" data-var-idx="${idx}" ${v.enabled ? '' : 'data-disabled="1"'}>
            <div style="display:flex;align-items:center;gap:6px;">
                <label class="toggle-switch binding-toggle-override" style="margin:0;flex-shrink:0;" title="${translate('ccore_var_binding_enable_title')}">
                    <input type="checkbox" class="var-binding-enabled" ${v.enabled ? 'checked' : ''}>
                    <span class="slider round"></span>
                </label>
                <input type="text" class="var-binding-name" value="${escapeAttr(v.name)}" placeholder="${translate('ccore_var_binding_name_ph')}"
                style="flex:1;min-width:0;padding:3px 6px;border-radius:3px;border:1px solid var(--border-color);background:var(--bg-input);color:var(--text-input);font-size:12px;">
                ${fallback}
                <button class="btn-secondary var-binding-del" title="${translate('ccore_binding_delete')}" style="padding:2px 8px;font-size:12px;">✕</button>
            </div>
            <textarea class="var-binding-value" rows="2" placeholder="${translate('ccore_var_binding_value_ph')}"
                style="width:100%;margin-top:4px;padding:4px 6px;border-radius:3px;border:1px solid var(--border-color);background:var(--bg-input);color:var(--text-input);font-size:12px;resize:vertical;box-sizing:border-box;">${escapeHtml(v.value)}</textarea>
            <textarea class="var-binding-comment" rows="2" placeholder="${translate('ccore_var_binding_comment_ph')}"
                style="width:100%;margin-top:4px;padding:4px 6px;border-radius:3px;border:1px solid var(--border-color);background:var(--bg-input);color:var(--text-input);font-size:12px;resize:vertical;box-sizing:border-box;">${escapeHtml(v.comment)}</textarea>
        </div>`;
}

/** 聊天级·开关关 且 角色级同名 enabled → 提示「回退角色级」徽标 */
function fallbackHint(v) {
    if (selected.scope !== 'chat' || v.enabled) return '';
    const charV = findBindingDraft('character', selected.charName, null)?.variables?.find(x => x.name === v.name);
    if (charV && charV.enabled !== false) {
        return `<span class="binding-inherited-badge">${translate('ccore_var_binding_fallback_char')}</span>`;
    }
    return '';
}

function bindVarBinding() {
    const root = detailEl.querySelector('.var-binding-list');
    if (!root) return;

    const addBtn = detailEl.querySelector('.var-binding-add');
    if (addBtn) {
        addBtn.addEventListener('click', () => {
            const b = getNodeBinding();
            if (!Array.isArray(b.variables)) b.variables = [];
            b.variables.push(createEmptyBoundVariable());
            upsertBindingDraft(b);
            renderDetail();
        });
    }

    root.querySelectorAll('.var-binding-del').forEach(btn => {
        btn.addEventListener('click', e => {
            e.stopPropagation();
            const row = btn.closest('.var-binding-row');
            const idx = Number(row?.dataset?.varIdx);
            if (Number.isNaN(idx)) return;
            const dlg = new IframeDialog(doc);
            const d = dlg;
            dlg.open({
                title: translate('ccore_binding_delete'),
                content: `<div>${translate('ccore_var_binding_delete_confirm')}</div>`,
                buttons: [
                    { text: translate('ccore_btn_confirm'), className: 'btn-secondary', style: 'background-color: var(--red, #ff4444); color: white;', onClick: () => {
                        removeVarBinding(idx);
                        d.close();
                        renderDetail();
                    } },
                    { text: translate('ccore_btn_cancel'), className: 'btn-primary', onClick: (dialog) => dialog.close() },
                ],
            });
        });
    });

    root.querySelectorAll('.var-binding-enabled').forEach(sw => {
        sw.addEventListener('change', e => {
            const row = e.target.closest('.var-binding-row');
            const idx = Number(row?.dataset?.varIdx);
            if (Number.isNaN(idx)) return;
            updateVarBinding(idx, v => { v.enabled = e.target.checked; });
            // 同步置灰态（不整页重渲，避免失焦丢失正在编辑的备注/值）
            row.style.opacity = e.target.checked ? '' : '0.55';
            if (e.target.checked) row.removeAttribute('data-disabled');
            else row.setAttribute('data-disabled', '1');
        });
    });

    const bindField = (selector, apply) => {
        root.querySelectorAll(selector).forEach(el => {
            const row = el.closest('.var-binding-row');
            const idx = Number(row?.dataset?.varIdx);
            if (Number.isNaN(idx)) return;
            el.addEventListener('input', () => {
                updateVarBinding(idx, v => apply(v, el.value));
            });
        });
    };
    bindField('.var-binding-name', (v, val) => { v.name = val; });
    bindField('.var-binding-value', (v, val) => { v.value = val; });
    bindField('.var-binding-comment', (v, val) => { v.comment = val; });
}

/** 绑定「角色宏」区块：增删选项 + 生效项选择（均为草稿，保存后生效；文本为空 = 该选项不覆盖，回退 ST 原生 {{char}}） */
function bindCharMacro() {
    const addBtn = detailEl.querySelector('.char-macro-add');
    if (addBtn && !addBtn.disabled) {
        addBtn.addEventListener('click', () => {
            draftCharMacros.options.push('');
            markCharMacrosDirty();
            renderDetail();
        });
    }

    detailEl.querySelectorAll('.char-macro-use').forEach((btn) => {
        if (btn.disabled) return;
        btn.addEventListener('click', () => {
            // data-scope：'modules' 或 generator 名
            setActiveCharMacroDraft(Number(btn.getAttribute('data-idx')), btn.getAttribute('data-scope') || 'modules');
            markCharMacrosDirty();
            renderDetail();
        });
    });

    detailEl.querySelectorAll('.char-macro-row').forEach((row) => {
        const idx = Number(row.getAttribute('data-idx'));
        const textArea = row.querySelector('.char-macro-text');
        const delBtn = row.querySelector('.char-macro-del');
        if (textArea && !textArea.disabled) {
            textArea.addEventListener('input', () => updateCharMacroText(idx, textArea.value));
        }
        if (delBtn && !delBtn.disabled) {
            delBtn.addEventListener('click', () => removeCharMacroOption(idx));
        }
    });
}

/** 草稿：设置某场景（模块 / generator 名）的生效角色宏索引 */
function setActiveCharMacroDraft(index, scope) {
    if (scope === 'modules') {
        draftCharMacros.modulesActiveIndex = index;
    } else {
        draftCharMacros.activeByGenerator = {
            ...(draftCharMacros.activeByGenerator || {}),
            [scope]: index,
        };
    }
}

/** 草稿：更新单个角色宏选项文本 */
function updateCharMacroText(idx, text) {
    if (idx < 0 || idx >= draftCharMacros.options.length) return;
    draftCharMacros.options[idx] = typeof text === 'string' ? text : '';
    markCharMacrosDirty();
}

/** 草稿：删除一个角色宏选项，并修正模块/各生成内容两侧的生效索引 */
function removeCharMacroOption(idx) {
    const cfg = draftCharMacros;
    if (idx < 0 || idx >= cfg.options.length) return;
    cfg.options = cfg.options.filter((_, i) => i !== idx);
    // 被删项 → -1；位于其后 → 前移一位
    const shift = (i) => (i === idx ? -1 : (i > idx ? i - 1 : i));
    const activeByGenerator = {};
    for (const [name, i] of Object.entries(cfg.activeByGenerator || {})) {
        activeByGenerator[name] = shift(i);
    }
    cfg.activeIndex = shift(cfg.activeIndex ?? -1);
    cfg.modulesActiveIndex = shift(cfg.modulesActiveIndex ?? -1);
    cfg.activeByGenerator = activeByGenerator;
    markCharMacrosDirty();
    renderDetail();
}

/** 草稿：按索引更新当前节点绑定的一个变量 */
function updateVarBinding(idx, mutate) {
    const b = getNodeBinding();
    const vars = Array.isArray(b.variables) ? b.variables : (b.variables = []);
    const v = vars[idx];
    if (!v) return;
    mutate(v);
    upsertBindingDraft(b);
}

/** 草稿：按索引删除当前节点绑定的一个变量 */
function removeVarBinding(idx) {
    const b = findBindingDraft(selected.scope, selected.charName, selected.chatFile);
    if (!b) return;
    if (Array.isArray(b.variables)) b.variables.splice(idx, 1);
    upsertBindingDraft(b);
}

function renderModuleBlock(modName) {
    const st = resolveModuleState(modName);
    if (!st.def) {
        // 悬空最小处理（完整重指 UI 留 Step 6）：模块已不存在，可删除
        return `<div class="binding-mod-row binding-mod-dangling">
            <span>⚠ ${translate('ccore_binding_no_module_def').replace('{name}', modName)}</span>
            <button class="btn-secondary binding-del-btn" data-del-mod="${escapeAttr(modName)}">${translate('ccore_binding_delete')}</button>
        </div>`;
    }

    const isExpanded = expandedMods.has(modName);
    const overridden = isModuleOverridden(st);
    const disabled = !st.effectiveEnabled;
    const rowCls = `binding-mod-row${disabled ? ' binding-mod-disabled' : ''}`;
    const canDelete = st.moduleSetHere; // 仅本节点显式钉住的模块可移除（回到继承）

    return `
        <div class="${rowCls}" data-mod="${escapeAttr(modName)}">
            <div class="binding-mod-head">
                <span class="binding-mod-toggle">${isExpanded ? '▾' : '▸'}</span>
                <span class="binding-mod-name">${st.def.displayName ? `${st.def.displayName} (${modName})` : modName}</span>
                ${overridden ? `<span class="binding-override-dot" title="${translate('ccore_binding_overridden')}"></span>` : ''}
                <label class="toggle-switch binding-toggle-override">
                    <input type="checkbox" class="binding-mod-switch" ${st.effectiveEnabled ? 'checked' : ''}>
                    <span class="slider round"></span>
                </label>
                ${st.inheritedModule ? `<span class="binding-inherited-badge">${translate('ccore_binding_inherited')}</span>` : ''}
                ${canDelete ? `<button class="binding-del-btn binding-del-icon" data-del-mod="${escapeAttr(modName)}" title="${translate('ccore_binding_delete')}">✕</button>` : ''}
            </div>
            ${isExpanded ? `<div class="binding-var-list">${renderVarBlocks(modName)}</div>` : ''}
        </div>
    `;
}

function renderVarBlocks(modName) {
    const def = getModuleDef(modName);
    const vars = def?.variables || [];
    const st = resolveModuleState(modName);
    const nodeEntry = selected.scope === 'chat' ? st.chatEntry : st.charEntry;
    const danglingKeys = nodeEntry?.variableOverrides
        ? Object.keys(nodeEntry.variableOverrides).filter(k => !vars.some(v => v.name === k))
        : [];
    if (!vars.length && !danglingKeys.length) {
        return `<div class="binding-var-empty">${translate('ccore_binding_no_var')}</div>`;
    }
    const varHtml = vars.map(v => {
        const vs = resolveVarState(modName, v.name);
        return `<div class="binding-var-row" data-var="${escapeAttr(v.name)}">
            <span class="binding-var-name">${v.displayName ? `${v.displayName} (${v.name})` : v.name}</span>
            <label class="toggle-switch binding-toggle-override">
                <input type="checkbox" class="binding-var-switch" ${vs.effective ? 'checked' : ''}>
                <span class="slider round"></span>
            </label>
            ${vs.inherited ? `<span class="binding-inherited-badge">${translate('ccore_binding_inherited')}</span>` : ''}
        </div>`;
    }).join('');
    const danglingHtml = danglingKeys.map(k => `
        <div class="binding-var-row binding-var-dangling" data-dangle-var="${escapeAttr(k)}">
            <span class="binding-var-name">⚠ ${translate('ccore_binding_no_var_def').replace('{name}', k)}</span>
            <button class="btn-secondary binding-var-del" data-del-var="${escapeAttr(k)}">${translate('ccore_binding_delete')}</button>
        </div>
    `).join('');
    return varHtml + danglingHtml;
}

function bindModuleBlocks() {
    detailEl.querySelectorAll('.binding-mod-head').forEach(head => {
        head.addEventListener('click', e => {
            if (e.target.closest('.toggle-switch')) return; // 开关点击不触发展开
            if (e.target.closest('.binding-del-btn')) return; // 删除按钮不触发展开
            const row = head.closest('.binding-mod-row');
            const mod = row.dataset.mod;
            if (expandedMods.has(mod)) expandedMods.delete(mod);
            else expandedMods.add(mod);
            renderDetail();
        });
    });

    detailEl.querySelectorAll('.binding-mod-switch').forEach(sw => {
        sw.addEventListener('change', e => {
            const mod = e.target.closest('.binding-mod-row').dataset.mod;
            toggleModule(mod, e.target.checked);
        });
    });

    detailEl.querySelectorAll('.binding-var-switch').forEach(sw => {
        sw.addEventListener('change', e => {
            const mod = e.target.closest('.binding-mod-row').dataset.mod;
            const v = e.target.closest('.binding-var-row').dataset.var;
            toggleVar(mod, v, e.target.checked);
        });
    });

    detailEl.querySelectorAll('.binding-del-btn').forEach(btn => {
        btn.addEventListener('click', e => {
            deleteModuleEntry(e.target.dataset.delMod);
        });
    });

    detailEl.querySelectorAll('.binding-var-del').forEach(btn => {
        btn.addEventListener('click', e => {
            const mod = e.target.closest('.binding-mod-row').dataset.mod;
            deleteVarOverride(mod, e.target.dataset.delVar);
        });
    });
}

/**
 * 绑定「聊天级模块内容条目」区块事件。
 * 所有改动只写入草稿（保存时统一写回一次聊天文件），不再逐条触发 store 写入与刷新事件。
 */
function bindChatModuleEntries() {
    const root = detailEl.querySelector('.chat-entry-list');
    if (!root) return; // 角色级/非当前聊天（或草稿失配）无可编辑区块

    const getEntries = () => (Array.isArray(draftChatEntries.entries) ? draftChatEntries.entries : (draftChatEntries.entries = []));
    const findEntry = (id) => getEntries().find(e => e.id === id) || null;

    const enabledSwitch = detailEl.querySelector('.chat-entries-enabled');
    if (enabledSwitch) {
        enabledSwitch.addEventListener('change', e => {
            draftChatEntries.enabled = e.target.checked;
            markChatEntriesDirty();
        });
    }

    const addBtn = detailEl.querySelector('.chat-entry-add');
    if (addBtn) {
        addBtn.addEventListener('click', () => {
            const now = Date.now();
            getEntries().push({
                id: nextDraftEntryId(),
                name: '',
                content: '',
                messageIndex: getDefaultChatEntryFloor(),
                enabled: true,
                createdAt: now,
                updatedAt: now,
            });
            markChatEntriesDirty();
            renderDetail();
        });
    }

    root.querySelectorAll('.chat-entry-del').forEach(btn => {
        btn.addEventListener('click', e => {
            e.stopPropagation();
            const row = btn.closest('.chat-entry-row');
            const id = row?.dataset?.entryId;
            if (!id) return;
            const dlg = new IframeDialog(doc);
            const d = dlg;
            dlg.open({
                title: translate('ccore_binding_delete'),
                content: `<div>${translate('ccore_chat_entries_delete_confirm')}</div>`,
                buttons: [
                    { text: translate('ccore_btn_confirm'), className: 'btn-secondary', style: 'background-color: var(--red, #ff4444); color: white;', onClick: () => {
                        draftChatEntries.entries = getEntries().filter(item => item.id !== id);
                        markChatEntriesDirty();
                        d.close();
                        renderDetail();
                    } },
                    { text: translate('ccore_btn_cancel'), className: 'btn-primary', onClick: (dialog) => dialog.close() },
                ],
            });
        });
    });

    // 条目独立开关（与世界书条目 disable 语义对齐）
    root.querySelectorAll('.chat-entry-enabled').forEach(sw => {
        sw.addEventListener('change', e => {
            const row = e.target.closest('.chat-entry-row');
            const entry = findEntry(row?.dataset?.entryId);
            if (!entry) return;
            entry.enabled = e.target.checked;
            entry.updatedAt = Date.now();
            markChatEntriesDirty();
            // 立即反馈置灰状态（不整页重渲，避免失焦丢失正在编辑的内容）
            row.style.opacity = e.target.checked ? '' : '0.55';
            if (e.target.checked) row.removeAttribute('data-disabled');
            else row.setAttribute('data-disabled', '1');
        });
    });

    // 名称 / 内容 / 楼层号：输入即写草稿（不重渲，保存按钮实时亮起）
    const bindField = (selector, apply, eventName = 'input') => {
        root.querySelectorAll(selector).forEach(el => {
            const row = el.closest('.chat-entry-row');
            const id = row?.dataset?.entryId;
            if (!id) return;
            el.addEventListener(eventName, () => {
                const entry = findEntry(id);
                if (!entry) return;
                apply(entry, el);
                entry.updatedAt = Date.now();
                markChatEntriesDirty();
            });
        });
    };
    bindField('.chat-entry-name', (entry, el) => { entry.name = el.value; });
    bindField('.chat-entry-content', (entry, el) => { entry.content = el.value; });
    bindField('.chat-entry-floor', (entry, el) => { entry.messageIndex = Number(el.value) || 0; });
}

// 删除某个悬空变量覆盖（变量已改名/不存在）——仅改草稿
function deleteVarOverride(modName, varName) {
    const b = findBindingDraft(selected.scope, selected.charName, selected.chatFile);
    if (!b) return;
    const entry = b.modules.find(m => m.name === modName);
    if (entry?.variableOverrides) delete entry.variableOverrides[varName];
    upsertBindingDraft(b);
    renderDetail();
}

function toggleModule(modName, newVal) {
    const b = getNodeBinding();
    const entry = ensureModuleEntry(b, modName);
    entry.moduleOverride = !!newVal; // 始终钉死当前值（去 Delta：不再因等于默认而删除）
    upsertBindingDraft(b);
    renderDetail();
}

function toggleVar(modName, varName, newVal) {
    const b = getNodeBinding();
    const entry = ensureModuleEntry(b, modName);
    if (!entry.variableOverrides) entry.variableOverrides = {};
    entry.variableOverrides[varName] = !!newVal; // 始终钉死当前值
    upsertBindingDraft(b);
    renderDetail();
}

function deleteModuleEntry(modName) {
    const b = findBindingDraft(selected.scope, selected.charName, selected.chatFile);
    if (!b) return;
    b.modules = b.modules.filter(m => m.name !== modName);
    upsertBindingDraft(b);
    renderDetail();
}

function onReset() {
    const dialog = new IframeDialog(doc);
    dialog.open({
        title: translate('ccore_binding_reset'),
        content: `<div>${translate('ccore_binding_reset_confirm')}</div>`,
        buttons: [
            {
                text: translate('ccore_btn_confirm'),
                className: 'btn-secondary',
                style: 'background-color: var(--red, #ff4444); color: white;',
                onClick: (d) => {
                    // 只清空当前节点的「模块覆盖」；保留条目本体（未来聊天操作等其它配置不受影响）
                    const b = findBindingDraft(selected.scope, selected.charName, selected.chatFile);
                    if (b) {
                        b.modules = [];
                        upsertBindingDraft(b);
                    }
                    expandedMods.clear();
                    d.close();
                    renderTree();
                    renderDetail();
                }
            },
            { text: translate('ccore_btn_cancel'), className: 'btn-primary', onClick: (d) => d.close() }
        ]
    });
}

function openAddModuleDialog() {
    const b = getNodeBinding();
    const existing = new Set((b.modules || []).map(m => m.name));
    const addable = configManager.getModules(true).filter(m => !existing.has(m.name));

    const dialog = new IframeDialog(doc);
    const d = dialog;
    let picker = null;
    dialog.open({
        title: translate('ccore_binding_add_module_title'),
        content: `<div id="binding-add-list"></div>`,
        buttons: [
            {
                text: translate('ccore_binding_confirm_add'),
                className: 'btn-primary',
                onClick: () => {
                    const checked = picker ? picker.getSelected() : [];
                    if (!checked.length) { d.close(); return; }
                    const nb = getNodeBinding();
                    checked.forEach(name => {
                        const entry = ensureModuleEntry(nb, name);
                        const st = resolveModuleState(name);
                        // 添加即钉死"当前 effective 值"（模块 + 全部变量），不再留半灰/未记录
                        entry.moduleOverride = !!st.effectiveEnabled;
                        if (st.def?.variables && st.def.variables.length) {
                            if (!entry.variableOverrides) entry.variableOverrides = {};
                            st.def.variables.forEach(v => {
                                const vs = resolveVarState(name, v.name);
                                entry.variableOverrides[v.name] = !!vs.effective;
                            });
                        }
                    });
                    upsertBindingDraft(nb);
                    expandedMods.clear();
                    d.close();
                    renderDetail();
                }
            },
            { text: translate('ccore_btn_cancel'), className: 'btn-secondary', onClick: (dd) => dd.close() }
        ]
    });

    // 共享模块选择列表：搜索框 + 全选/仅启用/清空 + 状态底边线
    picker = mountModulePickList(doc, doc.getElementById('binding-add-list'), {
        items: addable.map(m => ({
            name: m.name,
            displayName: m.displayName,
            // 当前节点下的有效启用状态（含角色级继承）
            enabled: resolveModuleState(m.name).effectiveEnabled,
        })),
        search: true,
        onTitle: translate('ccore_binding_module_on_title'),
        offTitle: translate('ccore_binding_module_off_title'),
        emptyText: translate('ccore_binding_no_module'),
    });
}

/* ===================== 保存 / 撤销 / 变更确认 ===================== */

/** 旧/新绑定数组：模块覆盖部分是否变化（影响模块管线渲染） */
function bindingsAffectModuleRender(oldBindings, newBindings) {
    const strip = (list) => JSON.stringify((list || []).map(b => ({
        scope: b.scope, charName: b.charName, chatFile: b.chatFile, modules: b.modules,
    })));
    return strip(oldBindings) !== strip(newBindings);
}

/** 当前打开聊天的「有效变量集」来源（角色级 + 当前聊天级）是否变化 */
function currentChatVariablesChanged(oldBindings, newBindings) {
    const cur = getCurrentChat();
    if (!cur.charName) return false;
    const pick = (list) => JSON.stringify((list || [])
        .filter(x => (x.scope === 'character' && x.charName === cur.charName)
            || (x.scope === 'chat' && x.charName === cur.charName && x.chatFile === (cur.chatFile || '')))
        .map(x => ({ scope: x.scope, charName: x.charName, chatFile: x.chatFile, variables: x.variables })));
    return pick(oldBindings) !== pick(newBindings);
}

/**
 * 保存前对齐外部改动（如模块保存时改名迁移直写 live 绑定）：
 * 三路合并「上次基线 / live / 草稿」——用户改过的节点保留草稿，未改但 live 变了的节点采用 live，
 * 并把基线对齐到 live，避免用旧草稿覆盖掉外部迁移。
 * @returns {boolean} 是否发生合并
 */
function reconcileBindingsWithLive() {
    let live;
    try {
        live = configManager.getBindings();
    } catch {
        return false;
    }
    const base = JSON.parse(savedBindingsJson || '[]');
    if (stableJson(live) === stableJson(base)) return false;
    const keyOf = (b) => `${b.scope}|${b.charName}|${b.chatFile ?? ''}`;
    const toMap = (arr) => new Map((arr || []).map(x => [keyOf(x), x]));
    const baseMap = toMap(base);
    const liveMap = toMap(live);
    const draftMap = toMap(draftBindings);
    const keys = new Set([...baseMap.keys(), ...liveMap.keys(), ...draftMap.keys()]);
    const merged = [];
    for (const k of keys) {
        const b = baseMap.get(k);
        const l = liveMap.get(k);
        const d = draftMap.get(k);
        const dChanged = stableJson(d) !== stableJson(b);
        const lChanged = stableJson(l) !== stableJson(b);
        const pick = dChanged ? d : (lChanged ? l : (d !== undefined ? d : l));
        if (pick !== undefined) merged.push(cloneJson(pick));
    }
    draftBindings = merged;
    savedBindingsJson = stableJson(live);
    bindingsDirty = stableJson(draftBindings) !== savedBindingsJson;
    return true;
}

/** 顶栏保存按钮：先比对摘要确认，再落盘（与模块/生成内容保存体验一致） */
function onBindingSaveClick() {
    if (isChatDraftStale()) {
        showChatDraftStaleDialog();
        return;
    }
    if (reconcileBindingsWithLive()) renderTree();
    const bindingsChanged = stableJson(draftBindings) !== savedBindingsJson;
    const entriesChanged = stableJson(draftChatEntries) !== savedChatEntriesJson;
    const macrosChanged = stableJson(draftCharMacros) !== savedCharMacrosJson;
    if (!bindingsChanged && !entriesChanged && !macrosChanged) {
        bindingsDirty = false;
        chatEntriesDirty = false;
        charMacrosDirty = false;
        updateSaveButtonState();
        showBindingSavedFeedback();
        return;
    }
    const oldBindings = JSON.parse(savedBindingsJson || '[]');
    const oldEntries = JSON.parse(savedChatEntriesJson || '{"enabled":true,"entries":[]}');
    const oldMacros = JSON.parse(savedCharMacrosJson || '{}');
    const summary = generateBindingChangesSummary({
        originalBindings: oldBindings,
        currentBindings: draftBindings,
        originalChatEntries: oldEntries,
        currentChatEntries: draftChatEntries,
        originalCharMacros: oldMacros,
        currentCharMacros: draftCharMacros,
        boundChatKey,
    });
    if (!summary.hasChanges) {
        bindingsDirty = false;
        chatEntriesDirty = false;
        charMacrosDirty = false;
        updateSaveButtonState();
        showBindingSavedFeedback();
        return;
    }
    const dlg = new IframeDialog(doc);
    dlg.open({
        title: translate('ccore_title_confirm_save'),
        content: summary.html,
        buttons: [
            {
                text: translate('ccore_btn_undo_changes'),
                className: 'btn-secondary',
                align: 'left',
                onClick: (d) => {
                    d.close();
                    revertBindingDrafts();
                },
            },
            { text: translate('ccore_btn_cancel'), className: 'btn-secondary', onClick: (d) => d.close() },
            { text: translate('ccore_btn_confirm_save'), className: 'btn-primary', onClick: (d) => { d.close(); saveBindingDrafts(); } },
        ],
    });
}

/** 撤销未保存的修改：恢复到上次保存的基线 */
function revertBindingDrafts() {
    draftBindings = JSON.parse(savedBindingsJson || '[]');
    bindingsDirty = false;
    if (boundChatKey && boundChatKey !== getCurrentChatKey()) {
        // 聊天域基线属于旧聊天，无法在当前聊天使用 → 直接按当前聊天重新快照
        snapshotChatDomain();
    } else {
        draftChatEntries = JSON.parse(savedChatEntriesJson || '{"enabled":true,"entries":[]}');
        draftCharMacros = JSON.parse(savedCharMacrosJson || '{}');
        chatEntriesDirty = false;
        charMacrosDirty = false;
    }
    renderTree();
    updateSaveButtonState();
    showToast(translate('ccore_binding_msg_reverted'), 'info');
}

/**
 * 实际落盘：按变化的域分别写入（不碰聊天文件 / 一次整份聊天存盘）；
 * 副作用（模块刷新 / 变量应用 / 条目刷新）各最多执行一次。
 */
function saveBindingDrafts() {
    const oldBindings = JSON.parse(savedBindingsJson || '[]');
    const oldEntries = JSON.parse(savedChatEntriesJson || '{"enabled":true,"entries":[]}');
    const bindingsChanged = stableJson(draftBindings) !== savedBindingsJson;
    const entriesChanged = stableJson(draftChatEntries) !== savedChatEntriesJson;
    const macrosChanged = stableJson(draftCharMacros) !== savedCharMacrosJson;

    // 1) 绑定域 → extension_settings
    if (bindingsChanged) {
        const config = configManager.getCharacterBindingConfig();
        config.bindings = cloneJson(draftBindings);
        configManager.setCharacterBindingConfig(config);
        if (configManager.characterBindingAutoSaveTimeout) {
            clearTimeout(configManager.characterBindingAutoSaveTimeout);
            configManager.characterBindingAutoSaveTimeout = null;
        }
        configManager.saveCharacterBindingConfigNow();
        savedBindingsJson = stableJson(draftBindings);
        bindingsDirty = false;
    }

    // 2) 聊天域 → chat_metadata（全部先写内存，末尾统一 saveMetadata 一次）
    let chatTouched = false;
    if (entriesChanged) {
        const savedEntries = writeChatModuleEntriesConfig(draftChatEntries, { save: false });
        draftChatEntries = cloneJson(savedEntries);
        savedChatEntriesJson = stableJson(draftChatEntries);
        chatEntriesDirty = false;
        chatTouched = true;
    }
    if (macrosChanged) {
        const savedMacros = saveCharMacroConfig(draftCharMacros, { save: false });
        draftCharMacros = cloneJson(savedMacros);
        savedCharMacrosJson = stableJson(draftCharMacros);
        charMacrosDirty = false;
        chatTouched = true;
    }
    if (chatTouched) {
        chatFileBridge.save(); // ST 一次整份聊天存盘
    }

    // 3) 运行时副作用（从每次改动后移到这里，各一次）
    if (bindingsChanged) {
        if (bindingsAffectModuleRender(oldBindings, draftBindings)) {
            refreshOnModuleConfigChange();
        }
        if (currentChatVariablesChanged(oldBindings, draftBindings)) {
            applyCurrentVariables();
        }
    }
    if (entriesChanged) {
        // 精确失效：只清受影响锚定楼层的 chatMeta 缓存 + 从最小受影响楼层续算快照/刷新
        notifyChatModuleEntriesChange(oldEntries, draftChatEntries);
    }

    // 4) 同步界面 & 保存基线
    renderTree();
    updateSaveButtonState();
    showBindingSavedFeedback();
}

/** 聊天域草稿归属的聊天已切换：提示并允许放弃聊天域草稿（绑定域保留，放弃后可再次保存） */
function showChatDraftStaleDialog() {
    const oldChat = (boundChatKey || '').split('::').slice(1).join('::');
    const cur = getCurrentChat();
    const dlg = new IframeDialog(doc);
    dlg.open({
        title: translate('ccore_binding_chat_draft_stale_title'),
        content: `<div style="margin-bottom:8px;">${escapeHtml(translate('ccore_binding_chat_draft_stale_desc').replace('{oldChat}', oldChat).replace('{curChat}', cur.chatFile || ''))}</div>`,
        buttons: [
            {
                text: translate('ccore_binding_chat_draft_discard'),
                className: 'btn-secondary',
                onClick: (d) => {
                    snapshotChatDomain();
                    renderTree();
                    updateSaveButtonState();
                    d.close();
                },
            },
            { text: translate('ccore_btn_cancel'), className: 'btn-primary', onClick: (d) => d.close() },
        ],
    });
}

function escapeAttr(s) {
    return String(s).replace(/"/g, '&quot;');
}

function escapeHtml(s) {
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}
