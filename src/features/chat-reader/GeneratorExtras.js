// src/features/chat-reader/GeneratorExtras.js
// 图文阅读器「番外」视图（父窗口驱动，操作 iframe doc，与 ChatReader / ChatManager 同构）。
//
// 布局参考「聊天管理」与「角色绑定」：左栏角色树 + 右栏聊天下拉；
// 右侧再分「目录 / 阅读」两栏（书籍式，与生成内容总览面板一致）。
//
// 数据来源：
//   - 当前聊天：直接用 ST 的 chat（内存，含尚未落盘的最新生成内容），支持「重新映射」与「跳转」
//   - 历史聊天：ctx.loadMessages(chatName, char) → /api/chats/get，消息顶层自带 ccore
//
// 主题：只有正文容器（.extras-article）注入 ST 主题变量；左栏/工具栏/目录仍用阅读器自己的 data-theme。

import { characters, chat, getPastCharacterChats, getCurrentChatDetails } from '../../../../../../../script.js';
import { timestampToMoment } from '../../../../../../utils.js';
import { errorLog, infoLog } from '../../utils/logger.js';
import configManager from '../../singleton/configManager.js';
import { getAvatarThumbUrl } from '../../shared/characterBridge.js';
import { showToast } from '../../shared/Toast.js';
import { syncStPanelTheme, watchStPanelTheme } from '../../shared/iframeThemeSync.js';
import {
    renderContent,
    getFiltersFor,
    resolveGeneratorConfig,
    installDocHeightBridge,
} from '../../shared/generatorContentRender.js';
import { renameGeneratorKey } from '../../core/floorModuleStore.js';

const LOG_TAG = '[ReaderExtras]';

/** 正文容器的 ST 变量注入目标（只有它继承 ST 主题） */
const ST_SCOPE_SELECTOR = '.extras-article';
const ST_SCOPE_STYLE_ID = 'ccore-st-extras-theme';

let doc = null;
let ctx = null;
let themeDispose = null;

// 左栏：角色树
let charListEl = null;
let charSearchEl = null;
// 右栏头部：角色名 + 聊天下拉
let charLabelEl = null;
let chatSelectEl = null;
// 目录 / 阅读
let tocEl = null;
let headEl = null;
let genEl = null;
let metaEl = null;
let verLabelEl = null;
let prevVerBtn = null;
let nextVerBtn = null;
let jumpBtn = null;
let remapBarEl = null;
let remapLabelEl = null;
let remapSelectEl = null;
let bodyEl = null;

let entries = [];
let selectedKey = null;

// 当前选择的聊天
let activeChar = null;
let activeCharIdx = -1;
let isCurrentChat = false;
let loadToken = 0;

/**
 * 初始化番外视图（由 initChatReader 调用，幂等）。
 * @param {Document} iframeDoc 阅读器 iframe 文档
 * @param {{loadMessages?: (chatName: string, char: object) => Promise<Array|null>,
 *          jumpToMesId?: (mesId: number) => void}} context
 */
export function initGeneratorExtras(iframeDoc, context) {
    if (!iframeDoc) return;
    if (iframeDoc !== doc) {
        // 换 iframe（抽屉重建）：先断开旧主题监听，避免 MutationObserver 泄漏
        themeDispose?.();
        themeDispose = null;
        entries = [];
        selectedKey = null;
        activeChar = null;
        activeCharIdx = -1;
        isCurrentChat = false;

        doc = iframeDoc;
        ctx = context || {};
        bindDom();
        installDocHeightBridge(doc.defaultView);
        applyStScopeTheme();
        infoLog(LOG_TAG, '番外视图初始化完成');
    } else if (context) {
        ctx = context;
    }
    renderCharList('');
}

/** 正文区继承 ST 主题变量（作用域限定，不外溢到其它视图） */
function applyStScopeTheme() {
    const iframe = doc?.defaultView?.frameElement;
    if (!iframe) return;
    const opts = { scopeSelector: ST_SCOPE_SELECTOR, styleId: ST_SCOPE_STYLE_ID };
    syncStPanelTheme(iframe, opts);
    if (!themeDispose) themeDispose = watchStPanelTheme(iframe, opts);
}

function bindDom() {
    charListEl = doc.getElementById('extras-char-list');
    charSearchEl = doc.getElementById('extras-char-search');
    charLabelEl = doc.getElementById('extras-char-label');
    chatSelectEl = doc.getElementById('extras-chat-select');
    tocEl = doc.getElementById('extras-toc');
    headEl = doc.getElementById('extras-reader-head');
    genEl = doc.getElementById('extras-reader-gen');
    metaEl = doc.getElementById('extras-reader-meta');
    verLabelEl = doc.getElementById('extras-ver-label');
    prevVerBtn = doc.getElementById('extras-ver-prev');
    nextVerBtn = doc.getElementById('extras-ver-next');
    jumpBtn = doc.getElementById('extras-jump-btn');
    remapBarEl = doc.getElementById('extras-remap');
    remapLabelEl = doc.getElementById('extras-remap-label');
    remapSelectEl = doc.getElementById('extras-remap-target');
    bodyEl = doc.getElementById('extras-reader-body');

    doc.getElementById('reader-nav-extras')?.addEventListener('click', activate);
    doc.getElementById('extras-back')?.addEventListener('click', () => {
        doc.body.classList.remove('mobile-view-detail-manage');
    });
    charSearchEl?.addEventListener('input', () => renderCharList(charSearchEl.value));
    chatSelectEl?.addEventListener('change', onChatChange);
    prevVerBtn?.addEventListener('click', () => switchVersion(-1));
    nextVerBtn?.addEventListener('click', () => switchVersion(1));
    doc.getElementById('extras-remap-btn')?.addEventListener('click', doRemap);
    jumpBtn?.addEventListener('click', onJump);
}

/** 切到番外视图（与 ChatManager.switchView 的激活样式保持一致） */
function activate() {
    doc.querySelectorAll('#reader-nav .nav-item').forEach((el) => {
        el.classList.toggle('active', el.id === 'reader-nav-extras');
    });
    for (const view of ['read', 'manage', 'extras']) {
        doc.getElementById(`reader-view-${view}`)?.classList.toggle('active', view === 'extras');
    }
    doc.body.classList.remove('mobile-view-detail-manage');
    renderCharList(charSearchEl?.value || '');
}

/* =====================================================
 * 左栏：角色树（与聊天管理/角色绑定同款）
 * ===================================================== */

function renderCharList(query) {
    if (!charListEl) return;
    charListEl.innerHTML = '';
    const q = String(query || '').trim().toLowerCase();
    const curCharName = getCurrentChatDetails()?.characterName || '';

    let list = characters.map((char, i) => ({ char, idx: i }));
    if (q) list = list.filter(({ char }) => String(char?.name || '').toLowerCase().includes(q));
    // 当前角色置顶
    if (curCharName) {
        const ci = list.findIndex(({ char }) => char && char.name === curCharName);
        if (ci > 0) {
            const [cur] = list.splice(ci, 1);
            list.unshift(cur);
        }
    }

    for (const { char, idx } of list) {
        if (!char) continue;
        const item = doc.createElement('div');
        item.className = 'binding-tree-char';
        const row = doc.createElement('div');
        row.className = 'binding-tree-row' + (idx === activeCharIdx ? ' active' : '');
        row.dataset.idx = String(idx);
        row.appendChild(makeAvatar(char.avatar, char.name));
        const name = doc.createElement('span');
        name.className = 'binding-tree-name';
        name.textContent = char.name || '';
        row.appendChild(name);
        if (curCharName && char.name === curCharName) {
            const dot = doc.createElement('span');
            dot.className = 'binding-tree-current';
            dot.textContent = '●';
            dot.title = '当前角色';
            row.appendChild(dot);
        }
        row.addEventListener('click', () => {
            charListEl.querySelectorAll('.binding-tree-row.active').forEach((r) => r.classList.remove('active'));
            row.classList.add('active');
            selectCharacter(idx);
        });
        item.appendChild(row);
        charListEl.appendChild(item);
    }
}

function makeAvatar(avatarFile, name) {
    const ph = String(name || '?').trim().charAt(0).toUpperCase();
    const url = (avatarFile && avatarFile !== 'none') ? getAvatarThumbUrl(avatarFile) : '';
    if (url) {
        const img = doc.createElement('img');
        img.className = 'binding-tree-avatar';
        img.src = url;
        img.dataset.ph = ph;
        img.onerror = () => {
            const s = doc.createElement('span');
            s.className = 'binding-tree-avatar';
            s.textContent = ph;
            img.replaceWith(s);
        };
        return img;
    }
    const span = doc.createElement('span');
    span.className = 'binding-tree-avatar';
    span.textContent = ph;
    return span;
}

function selectCharacter(idx) {
    if (!characters[idx]) return;
    activeCharIdx = idx;
    activeChar = characters[idx];
    if (charLabelEl) charLabelEl.textContent = activeChar.name || '';
    // 移动端：与聊天管理一致，选中角色后切到右侧单栏
    doc.body.classList.add('mobile-view-detail-manage');
    populateChatSelect();
}

/* =====================================================
 * 右栏：聊天下拉
 * ===================================================== */

async function populateChatSelect() {
    if (!chatSelectEl) return;
    const char = activeChar;
    const cur = getCurrentChatDetails();
    const isCurChar = !!char && !!cur?.characterName && char.name === cur.characterName;

    chatSelectEl.innerHTML = '';
    chatSelectEl.disabled = true;
    showEmpty('选择聊天后在这里阅读番外内容');

    let chats = [];
    try {
        chats = (await getPastCharacterChats(activeCharIdx)) || [];
    } catch (e) {
        chats = [];
    }
    // 等待期间用户可能又点了别的角色，丢弃过期结果
    if (char !== activeChar) return;
    // 按最后消息时间从新到旧（兼容 last_mes 的各种历史格式）
    chats.sort((a, b) => timeValue(b.last_mes) - timeValue(a.last_mes));

    const opts = [];
    if (isCurChar && cur?.sessionName) {
        const opt = doc.createElement('option');
        opt.value = '__current__';
        opt.textContent = `● 当前聊天：${cur.sessionName}`;
        opts.push(opt);
    }
    for (const c of chats) {
        const fn = String(c.file_name || '').replace(/\.jsonl$/i, '');
        if (!fn) continue;
        // 当前聊天已由上面的快捷项代表，避免重复
        if (isCurChar && fn === cur?.sessionName) continue;
        const parts = [];
        if (c.chat_items != null) parts.push(`${c.chat_items}楼`);
        if (c.file_size) parts.push(String(c.file_size));
        if (c.last_mes) parts.push(formatTime(c.last_mes));
        const opt = doc.createElement('option');
        opt.value = fn;
        opt.textContent = parts.length ? `${fn}　(${parts.join(' · ')})` : fn;
        opts.push(opt);
    }

    if (!opts.length) {
        const opt = doc.createElement('option');
        opt.value = '';
        opt.textContent = '该角色没有聊天记录';
        chatSelectEl.appendChild(opt);
        chatSelectEl.disabled = true;
        return;
    }
    opts.forEach((o) => chatSelectEl.appendChild(o));
    chatSelectEl.disabled = false;
    chatSelectEl.value = opts[0].value;
    onChatChange();
}

async function onChatChange() {
    const value = chatSelectEl?.value || '';
    if (!value) return;
    const token = ++loadToken;
    showEmpty('加载中…');

    let messages = null;
    if (value === '__current__') {
        messages = Array.isArray(chat) ? chat : [];
        isCurrentChat = true;
    } else {
        isCurrentChat = false;
        try {
            messages = await ctx.loadMessages?.(value, activeChar);
        } catch (e) {
            errorLog(LOG_TAG, '加载聊天消息失败:', e);
        }
    }
    if (token !== loadToken) return;
    if (!Array.isArray(messages)) {
        showEmpty('聊天加载失败，请重试');
        return;
    }

    entries = collectEntries(messages);
    selectedKey = null;
    renderToc();
    if (!entries.length) {
        if (headEl) headEl.hidden = true;
        if (remapBarEl) remapBarEl.hidden = true;
        showEmpty('该聊天还没有生成内容');
        return;
    }
    selectEntry(entries[0].key);
}

/* =====================================================
 * 目录 / 阅读
 * ===================================================== */

/**
 * 收集目录：从最新楼层到最旧楼层，每个楼层每个 generator 一条，内含全部版本。
 * 结构来源：msg.ccore.generators[genName][outerSwipeId] = { swipe_id, swipes }
 * （'modules' 是模块专用，不在此视图展示）
 * @param {Array} messages
 */
function collectEntries(messages) {
    const out = [];
    const genConfigs = new Map();
    for (const g of configManager.getGenerators(true)) genConfigs.set(g.name, g);

    for (let mesId = messages.length - 1; mesId >= 0; mesId--) {
        const msg = messages[mesId];
        const bag = msg && typeof msg === 'object' ? msg.ccore?.generators : null;
        if (!bag || typeof bag !== 'object') continue;
        const outer = String(msg.swipe_id ?? 0);
        for (const genName of Object.keys(bag)) {
            if (genName === 'modules') continue;
            const node = bag[genName]?.[outer];
            const versions = node?.swipes;
            if (!versions || typeof versions !== 'object') continue;
            const ids = Object.keys(versions)
                .map(Number)
                .filter(Number.isFinite)
                .sort((a, b) => a - b)
                .filter((id) => versions[String(id)]);
            if (!ids.length) continue;

            // 激活版本：指针指向的版本优先；指针不在可见版本里则回退到最新一版
            let index = ids.indexOf(Number(node.swipe_id));
            if (index < 0) index = ids.length - 1;

            const cfg = genConfigs.get(genName);
            out.push({
                key: `${mesId}::${genName}`,
                mesId,
                genName,
                displayName: cfg?.displayName || genName,
                filters: cfg?.filters || [],
                versions: ids.map((id) => ({ id, text: versions[String(id)] })),
                index,
            });
        }
    }
    return out;
}

function renderToc() {
    if (!tocEl) return;
    tocEl.innerHTML = '';
    if (!entries.length) {
        tocEl.innerHTML = '<div class="extras-toc-empty">暂无生成内容</div>';
        return;
    }
    for (const e of entries) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'extras-toc-item' + (e.key === selectedKey ? ' active' : '');
        btn.dataset.key = e.key;
        btn.innerHTML = `<span class="extras-toc-floor">#${e.mesId}</span>`
            + `<span class="extras-toc-name">${escapeHtml(e.displayName)}</span>`
            + (e.versions.length > 1 ? `<span class="extras-toc-count">${e.versions.length}</span>` : '');
        btn.addEventListener('click', () => selectEntry(e.key));
        tocEl.appendChild(btn);
    }
}

function updateTocActive() {
    if (!tocEl) return;
    tocEl.querySelectorAll('.extras-toc-item').forEach((el) => {
        el.classList.toggle('active', el.dataset.key === selectedKey);
    });
}

function getCurrentEntry() {
    return entries.find((e) => e.key === selectedKey) || null;
}

function selectEntry(key) {
    const entry = entries.find((e) => e.key === key);
    if (!entry) return;
    selectedKey = key;
    updateTocActive();
    renderReader(entry);
}

function renderReader(entry) {
    if (!doc || !bodyEl) return;
    const version = entry.versions[entry.index];
    if (!version) return;

    if (headEl) headEl.hidden = false;
    if (genEl) genEl.textContent = entry.displayName;
    if (metaEl) metaEl.textContent = `#${entry.mesId}`;
    if (verLabelEl) verLabelEl.textContent = `${entry.index + 1}/${entry.versions.length}`;
    if (prevVerBtn) prevVerBtn.disabled = entry.index <= 0;
    if (nextVerBtn) nextVerBtn.disabled = entry.index >= entry.versions.length - 1;
    if (jumpBtn) jumpBtn.hidden = !isCurrentChat;
    renderRemapBar(entry);

    bodyEl.innerHTML = `<div class="ccore-article">${renderContent(version.text, getFiltersFor(entry.genName, entry.filters))}</div>`;
    bodyEl.scrollTop = 0;
}

function switchVersion(delta) {
    const entry = getCurrentEntry();
    if (!entry) return;
    const next = entry.index + delta;
    if (next < 0 || next >= entry.versions.length) return;
    entry.index = next;
    renderReader(entry);
}

/** 存储 key 在配置里找不到同名项时，允许把历史数据迁移到某个已配置的 generator（仅当前聊天） */
function renderRemapBar(entry) {
    if (!remapBarEl || !remapSelectEl || !remapLabelEl) return;
    if (!isCurrentChat || !entry || resolveGeneratorConfig(entry.genName)) {
        remapBarEl.hidden = true;
        return;
    }
    remapBarEl.hidden = false;
    remapLabelEl.textContent = `未匹配配置：${entry.genName} →`;
    remapSelectEl.innerHTML = '';
    for (const g of configManager.getGenerators(true)) {
        if (g.name === entry.genName) continue;
        const opt = doc.createElement('option');
        opt.value = g.name;
        opt.textContent = `${g.displayName || g.name}（${g.name}）`;
        remapSelectEl.appendChild(opt);
    }
    remapSelectEl.dataset.from = entry.genName;
    remapSelectEl.dataset.mesId = String(entry.mesId);
}

function doRemap() {
    const from = remapSelectEl?.dataset.from;
    const to = remapSelectEl?.value;
    const mesId = Number(remapSelectEl?.dataset.mesId);
    if (!from || !to) {
        showToast('没有可映射的目标 generator', 'error');
        return;
    }
    if (!window.confirm(`把「${from}」在全部楼层的生成内容迁移到「${to}」？\n目标已有数据时会合并，不覆盖已有内容。`)) {
        return;
    }
    try {
        const { floors, merged } = renameGeneratorKey(from, to);
        entries = collectEntries(Array.isArray(chat) ? chat : []);
        selectedKey = Number.isFinite(mesId) ? `${mesId}::${to}` : null;
        renderToc();
        const target = entries.find((e) => e.key === selectedKey) || entries[0];
        if (target) {
            selectEntry(target.key);
        } else {
            if (headEl) headEl.hidden = true;
            showEmpty('该聊天还没有生成内容');
        }
        showToast(`已迁移 ${floors} 个楼层${merged ? `（其中 ${merged} 个合并）` : ''}`, 'success');
    } catch (e) {
        errorLog(LOG_TAG, '重新映射失败:', e);
        showToast(`重新映射失败：${e.message}`, 'error');
    }
}

function onJump() {
    const entry = getCurrentEntry();
    if (!entry || !ctx?.jumpToMesId) return;
    ctx.jumpToMesId(entry.mesId);
}

/* =====================================================
 * 工具
 * ===================================================== */

function showEmpty(text) {
    if (headEl) headEl.hidden = true;
    if (remapBarEl) remapBarEl.hidden = true;
    if (bodyEl) bodyEl.innerHTML = `<div class="extras-empty">${escapeHtml(text)}</div>`;
}

function timeValue(ts) {
    if (ts === undefined || ts === null || ts === '') return 0;
    try {
        const m = timestampToMoment(ts);
        return m && m.isValid() ? m.valueOf() : 0;
    } catch (e) {
        return 0;
    }
}

function formatTime(ts) {
    if (ts === undefined || ts === null || ts === '') return '';
    try {
        const m = timestampToMoment(ts);
        return m && m.isValid() ? m.format('YYYY-MM-DD HH:mm') : '';
    } catch (e) {
        return '';
    }
}

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}
