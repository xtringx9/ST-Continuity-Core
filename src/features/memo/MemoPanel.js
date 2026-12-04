// MemoPanel.js
// 便利便签：右下角悬浮球 + 可拖动小面板，两份纯文本草稿互不干扰：
//   1) 当前聊天 —— user/files 下的 ccore-memo-store.json（不写 chat_metadata，避免整份聊天回写）
//   2) 全局     —— extension_settings[...].chat_tools.globalMemo（经 configManager，跨聊天共享）
// 设计取舍：输入 800ms 防抖自动保存，无保存按钮；失焦 / 切 tab / 收起 / 页面隐藏时立即刷盘。
// 不注入提示词、不做楼层锚定（有意保持"随手记"的轻量）。

import { eventSource, event_types, getCurrentChatDetails } from '../../../../../../../script.js';
import { translate } from '../../../../../../i18n.js';
import configManager from '../../singleton/configManager.js';
import * as chatFileBridge from '../../shared/chatFileBridge.js';
import * as userFileBridge from '../../shared/userFileBridge.js';
import { isInChatPage } from '../../core/contextBottomUI.js';
import { makeDraggable, applyFloatingPosition, keepFloatingOnTop } from '../../shared/floatingDrag.js';
import { getTheme } from '../../shared/themeScheme.js';
import { debugLog, warnLog } from '../../utils/logger.js';

const LOG_TAG = '[Memo]';
const MEMO_KEY = 'memo';              // 旧的 chat_metadata.ccore.memo（仅用于迁移）
const MEMO_STORE_SCOPE = 'memo';      // user/files 内的作用域名 → ccore-memo-store.json
const STYLE_ID = 'ccore_memo_styles';
const BALL_ID = 'ccore-memo-ball';
const PANEL_ID = 'ccore-memo-panel';
const UI_STATE_KEY = 'ccore_memo_panel_ui'; // 仅 UI 状态（开合/位置/当前 tab），非便签内容
const BALL_POS_KEY = 'memo-ball';            // 悬浮球拖拽位置（localStorage）
const BACKUP_PREFIX = 'ccore_memo_backup::'; // 聊天便签本地备份（按 角色::聊天 隔离）
const SAVE_DEBOUNCE_MS = 800;
const PANEL_W = 320;
const PANEL_H = 360;

let els = null;              // { ball, panel, textarea, status, count, tabChat, tabGlobal }
let ballPinned = false;      // 用户拖过 / 有保存位置：不再自动定位
let activeTab = 'chat';
let saveTimer = null;
let pendingText = null;      // 尚未落盘的文本；null = 无待保存改动
let chatChangedHandler = null;
let visibilityHandler = null;
let layoutHandler = null;
let themeHandler = null;

// ---------- 数据读写 ----------

/** 归一化聊天级便签（chatFileBridge 返回原始值） */
function normalizeMemo(raw) {
    if (!raw || typeof raw !== 'object') return { text: '', updatedAt: 0 };
    return {
        text: typeof raw.text === 'string' ? raw.text : '',
        updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
    };
}

/**
 * 当前聊天唯一标识（角色::聊天文件），用于本地备份隔离；非聊天页返回 ''
 * @returns {string}
 */
function chatBackupKey() {
    try {
        const d = getCurrentChatDetails();
        return d?.characterName && d?.sessionName ? `${d.characterName}::${d.sessionName}` : '';
    } catch {
        return '';
    }
}

function readChatBackup(key) {
    if (!key) return null;
    try {
        const raw = localStorage.getItem(BACKUP_PREFIX + key);
        return raw ? normalizeMemo(JSON.parse(raw)) : null;
    } catch {
        return null;
    }
}

function writeChatBackup(key, memo) {
    if (!key) return;
    try {
        localStorage.setItem(BACKUP_PREFIX + key, JSON.stringify(memo));
    } catch {
        // localStorage 不可用时仅失去备份能力
    }
}

function memoEntryKey(chatKey) {
    return `memo::${chatKey}`;
}

function newerOf(a, b) {
    if (!a) return b;
    if (!b) return a;
    return (b.updatedAt || 0) > (a.updatedAt || 0) ? b : a;
}

/**
 * 读取当前聊天便签，并顺带完成旧数据迁移：
 *   user/files 文件 → chat_metadata.ccore.memo → localStorage 备份，取 updatedAt 最新者。
 * 迁移写入成功后清掉 chat_metadata 旧键，之后便签不再触发聊天文件整份回写。
 * @returns {Promise<{text:string, updatedAt:number}>}
 */
async function loadChatMemo() {
    const chatKey = chatBackupKey();
    if (!chatKey) return { text: '', updatedAt: 0 };

    let stored = null;
    let storeOk = true;
    try {
        const raw = await userFileBridge.getEntry(MEMO_STORE_SCOPE, memoEntryKey(chatKey));
        stored = raw ? normalizeMemo(raw) : null;
    } catch (e) {
        storeOk = false;
        warnLog(LOG_TAG, '读取便签文件失败，改用本地缓存', e);
    }

    const legacy = chatFileBridge.has(MEMO_KEY) ? normalizeMemo(chatFileBridge.get(MEMO_KEY)) : null;
    const backup = readChatBackup(chatKey);
    const newest = [stored, legacy, backup].reduce((acc, item) => newerOf(acc, item), null);

    if (newest) writeChatBackup(chatKey, newest);

    // 文件不是最新（含首次迁移）时补写；失败则什么都不删，保留旧数据
    if (storeOk && newest && (!stored || (newest.updatedAt || 0) > (stored.updatedAt || 0))) {
        try {
            await userFileBridge.upsertEntry(MEMO_STORE_SCOPE, memoEntryKey(chatKey), newest, {
                updatedAt: newest.updatedAt || Date.now(),
            });
            stored = newest;
        } catch (e) {
            warnLog(LOG_TAG, '便签写入文件失败', e);
        }
    }

    // 文件里已有不旧于旧键的内容，才清除 chat_metadata 的 memo（只删这一个键）
    if (legacy && stored && (stored.updatedAt || 0) >= (legacy.updatedAt || 0)) {
        try {
            chatFileBridge.del(MEMO_KEY);
            debugLog(LOG_TAG, '已迁移并清除 chat_metadata 旧便签', { chatKey });
        } catch (e) {
            warnLog(LOG_TAG, '清除旧便签失败', e);
        }
    }

    return stored || { text: '', updatedAt: 0 };
}

async function readMemo(tab) {
    if (tab === 'global') return configManager.getGlobalMemo();
    if (!isInChatPage()) return { text: '', updatedAt: 0 };
    return loadChatMemo();
}

/** 写回当前 tab 的便签；聊天级在非聊天页直接跳过，避免写入错误的聊天 */
async function writeMemo(tab, text) {
    const memo = { text, updatedAt: Date.now() };
    if (tab === 'global') {
        configManager.setGlobalMemo(memo);
        return true;
    }
    if (!isInChatPage()) return false;
    const chatKey = chatBackupKey();
    if (!chatKey) return false;
    writeChatBackup(chatKey, memo); // 本地镜像先落，网络失败也不丢
    await userFileBridge.upsertEntry(MEMO_STORE_SCOPE, memoEntryKey(chatKey), memo);
    return true;
}

// ---------- UI 状态 ----------

function readUiState() {
    try {
        const raw = localStorage.getItem(UI_STATE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

function writeUiState(patch) {
    try {
        localStorage.setItem(UI_STATE_KEY, JSON.stringify({ ...readUiState(), ...patch }));
    } catch {
        // localStorage 不可用时仅丢失开合/位置记忆，不影响便签数据
    }
}

// ---------- 通用 ----------

function formatTime(ts) {
    try {
        return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
        return '';
    }
}

function setStatus(text) {
    if (els?.status) els.status.textContent = text || '';
}

function updateCount() {
    if (els?.count) els.count.textContent = `${els.textarea.value.length} ${translate('ccore_memo_chars')}`;
}

/** 面板不单独拖动：始终由悬浮球位置推导（优先正上方、右对齐；上方放不下则放下方） */
function positionPanelNearBall() {
    if (!els) return;
    const ballRect = els.ball.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const w = Math.min(PANEL_W, viewportW - 16);
    const h = els.panel.offsetHeight || Math.min(PANEL_H, viewportH - 16);

    let left = ballRect.right - w;
    left = Math.min(Math.max(8, left), Math.max(8, viewportW - w - 8));

    let top = ballRect.top - h - 8;
    if (top < 8) top = ballRect.bottom + 8;
    top = Math.min(Math.max(8, top), Math.max(8, viewportH - h - 8));

    els.panel.style.left = `${left}px`;
    els.panel.style.top = `${top}px`;
}

/**
 * 把悬浮球钉在「发送栏上方」的右下角。
 * 手机/窄屏下 `#send_form` 会变高并铺满底部，写死 bottom 会被输入区挡住，故按实际矩形抬升。
 */
function positionBall() {
    if (!els || ballPinned) return;
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const w = els.ball.offsetWidth || 30;
    const h = els.ball.offsetHeight || 30;
    const form = document.getElementById('send_form') || document.getElementById('form_sheld');
    let bottom = 14;
    if (form) {
        const rect = form.getBoundingClientRect();
        // 只认「在视口内、且位于下半屏」的发送栏；布局未就绪时 rect 可能跑到视口外
        const usable = rect.height > 0 && rect.top > viewportH / 2 && rect.top < viewportH;
        if (usable) bottom = viewportH - rect.top + 8;
    }
    bottom = Math.min(Math.max(14, bottom), Math.max(14, viewportH - 60));
    // ⚠️ 只用 left/top：移动端 body 是 fixed，html 高度会塌成 0，
    // 此时 fixed 元素的 bottom 是相对「0 高的 html 盒子」算的，会把按钮顶到视口上方。
    const left = Math.max(8, viewportW - 14 - w);
    const top = Math.min(Math.max(8, viewportH - bottom - h), Math.max(8, viewportH - h - 8));
    els.ball.style.left = `${left}px`;
    els.ball.style.top = `${top}px`;
    els.ball.style.right = 'auto';
    els.ball.style.bottom = 'auto';
}

/** 兜底：若因布局异常跑到视口外，重新钉回右下角 */
function ensureBallInViewport() {
    if (!els) return;
    const r = els.ball.getBoundingClientRect();
    const outside = r.width === 0 || r.height === 0
        || r.left < 0 || r.top < 0
        || r.right > window.innerWidth + 1 || r.bottom > window.innerHeight + 1;
    if (!outside) return;
    ballPinned = false;
    els.ball.style.left = 'auto';
    els.ball.style.top = 'auto';
    positionBall();
}

/** 窗口尺寸变化：未拖动过就重新避让发送栏；拖动过则把位置夹回视口内 */
function relayoutBall() {
    if (!els) return;
    if (!ballPinned) {
        positionBall();
    } else {
        // 拖拽过：按保存的「页边锚点」重算，缩放窗口时保持贴边距离
        applyFloatingPosition(els.ball, BALL_POS_KEY);
    }
    if (els.panel.classList.contains('ccore-memo-open')) positionPanelNearBall();
}

// ---------- 保存 ----------

function scheduleSave() {
    pendingText = els.textarea.value;
    setStatus(translate('ccore_memo_saving'));
    updateCount();
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
}

/** 立即落盘待保存文本（失焦/切 tab/收起/页面隐藏时调用） */
async function flushSave() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    if (pendingText === null) return;
    const tab = activeTab;
    const text = pendingText;
    pendingText = null;
    try {
        // 非聊天页的聊天级改动无归属，丢弃而不是写进别的聊天
        if (!(await writeMemo(tab, text))) {
            setStatus(translate('ccore_memo_need_chat'));
            return;
        }
        setStatus(`${translate('ccore_memo_saved')} ${formatTime(Date.now())}`);
    } catch (e) {
        warnLog(LOG_TAG, '保存便签失败', e);
        setStatus(translate('ccore_memo_save_failed'));
    }
}

// ---------- 渲染 ----------

async function loadActive() {
    const tab = activeTab;
    pendingText = null; // 先清待保存，避免读到旧 tab 的残留
    const memo = await readMemo(tab);
    // 读取期间切了 tab 或用户已开始输入，丢弃这次结果
    if (!els || tab !== activeTab || pendingText !== null) return;
    els.textarea.value = memo.text || '';
    updateCount();
    setStatus(memo.updatedAt ? `${translate('ccore_memo_saved')} ${formatTime(memo.updatedAt)}` : '');
    refreshAvailability();
}

function refreshAvailability() {
    if (!els) return;
    const inChat = isInChatPage();
    els.tabChat.disabled = !inChat;
    const readOnly = activeTab === 'chat' && !inChat;
    els.textarea.readOnly = readOnly;
    if (activeTab === 'global') {
        els.textarea.placeholder = translate('ccore_memo_placeholder_global');
    } else {
        els.textarea.placeholder = inChat
            ? translate('ccore_memo_placeholder')
            : translate('ccore_memo_need_chat');
    }
    els.tabChat.classList.toggle('ccore-memo-tab-disabled', !inChat);
}

function switchTab(tab) {
    if (!els || tab === activeTab) return;
    flushSave();
    activeTab = tab;
    els.tabChat.classList.toggle('active', tab === 'chat');
    els.tabGlobal.classList.toggle('active', tab === 'global');
    loadActive();
    writeUiState({ tab });
}

function openPanel() {
    if (!els) return;
    positionBall();

    // 打开时优先当前页面：聊天页 → 当前聊天；非聊天页 → 全局
    const targetTab = isInChatPage() ? 'chat' : 'global';
    if (targetTab !== activeTab) {
        flushSave();
        activeTab = targetTab;
        writeUiState({ tab: activeTab });
    }
    els.tabChat.classList.toggle('active', activeTab === 'chat');
    els.tabGlobal.classList.toggle('active', activeTab === 'global');

    positionPanelNearBall();
    els.panel.classList.add('ccore-memo-open');
    els.ball.classList.add('active');
    writeUiState({ open: true });

    loadActive();
    setTimeout(() => els.textarea.focus(), 0);
}

function closePanel() {
    if (!els) return;
    flushSave();
    els.panel.classList.remove('ccore-memo-open');
    els.ball.classList.remove('active');
    writeUiState({ open: false });
}

function togglePanel() {
    if (!els) return;
    if (els.panel.classList.contains('ccore-memo-open')) closePanel();
    else openPanel();
}

async function copyText() {
    const text = els.textarea.value;
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
        } else {
            // 非安全上下文（HTTP 局域网）下 clipboard 不可用，回退 execCommand
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
        }
        setStatus(translate('ccore_memo_copied'));
    } catch (e) {
        warnLog(LOG_TAG, '复制便签失败', e);
    }
}

function clearMemo() {
    if (!els || !els.textarea.value) return;
    if (!window.confirm(translate('ccore_memo_clear_confirm'))) return;
    els.textarea.value = '';
    pendingText = '';
    updateCount();
    flushSave();
}

// ---------- 事件 ----------

function onKeyDown(event) {
    if (event.key === 'Escape') {
        event.stopPropagation();
        closePanel();
    }
}

function onChatChanged() {
    // 切聊天时不把上一个聊天的待保存文本写进新聊天：直接丢弃（切聊天前 blur 已刷盘）
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    pendingText = null;
    if (!els) return;
    positionBall();
    refreshAvailability();
    if (els.panel.classList.contains('ccore-memo-open')) {
        coerceTabForAvailability();
        if (activeTab === 'chat') loadActive();
    }
}

/** 离开聊天页时若停在「本次聊天」，自动切到全局（避免空框误导） */
function coerceTabForAvailability() {
    if (activeTab === 'chat' && !isInChatPage()) switchTab('global');
}

function onVisibilityChange() {
    if (document.visibilityState === 'hidden') flushSave();
}

// ---------- DOM ----------

function buildBall() {
    const ball = document.createElement('div');
    ball.id = BALL_ID;
    ball.className = 'interactable';
    ball.setAttribute('role', 'button');
    ball.setAttribute('tabindex', '0');
    ball.innerHTML = '<i class="fa-solid fa-note-sticky"></i>';
    ball.setAttribute('data-theme', getTheme());
    ball.addEventListener('click', togglePanel);
    ball.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            togglePanel();
        }
    });
    document.body.appendChild(ball);
    keepFloatingOnTop(ball);
    ballPinned = applyFloatingPosition(ball, BALL_POS_KEY);
    // 拖动球时，若面板已展开则跟着球重算位置
    makeDraggable(ball, BALL_POS_KEY, {
        onDrag: () => {
            ballPinned = true;
            if (els?.panel.classList.contains('ccore-memo-open')) positionPanelNearBall();
        },
    });
    return ball;
}

function buildPanel() {
    const panel = document.createElement('div');
    panel.id = PANEL_ID;

    const head = document.createElement('div');
    head.className = 'ccore-memo-head';

    const tabs = document.createElement('div');
    tabs.className = 'ccore-memo-tabs';
    const tabChat = document.createElement('button');
    tabChat.type = 'button';
    tabChat.className = 'ccore-memo-tab';
    tabChat.textContent = translate('ccore_memo_tab_chat');
    tabChat.addEventListener('click', () => switchTab('chat'));
    const tabGlobal = document.createElement('button');
    tabGlobal.type = 'button';
    tabGlobal.className = 'ccore-memo-tab';
    tabGlobal.textContent = translate('ccore_memo_tab_global');
    tabGlobal.addEventListener('click', () => switchTab('global'));
    tabs.appendChild(tabChat);
    tabs.appendChild(tabGlobal);

    const tools = document.createElement('div');
    tools.className = 'ccore-memo-tools';
    const btnCopy = document.createElement('button');
    btnCopy.type = 'button';
    btnCopy.title = translate('ccore_memo_copy');
    btnCopy.innerHTML = '<i class="fa-solid fa-copy"></i>';
    btnCopy.addEventListener('click', copyText);
    const btnClear = document.createElement('button');
    btnClear.type = 'button';
    btnClear.title = translate('ccore_memo_clear');
    btnClear.innerHTML = '<i class="fa-solid fa-trash-can"></i>';
    btnClear.addEventListener('click', clearMemo);
    const btnClose = document.createElement('button');
    btnClose.type = 'button';
    btnClose.title = translate('ccore_memo_close');
    btnClose.innerHTML = '<i class="fa-solid fa-chevron-down"></i>';
    btnClose.addEventListener('click', closePanel);
    // 顺序：清空 | 复制 | 收回 —— 收回按钮旁放「复制」，避免收面板时误触清空
    tools.appendChild(btnClear);
    tools.appendChild(btnCopy);
    tools.appendChild(btnClose);

    head.appendChild(tabs);
    head.appendChild(tools);

    const textarea = document.createElement('textarea');
    textarea.className = 'ccore-memo-text';
    textarea.spellcheck = false;
    textarea.setAttribute('placeholder', translate('ccore_memo_placeholder'));
    textarea.addEventListener('input', scheduleSave);
    textarea.addEventListener('blur', flushSave);
    textarea.addEventListener('keydown', onKeyDown);

    const foot = document.createElement('div');
    foot.className = 'ccore-memo-foot';
    const status = document.createElement('span');
    status.className = 'ccore-memo-status';
    const count = document.createElement('span');
    count.className = 'ccore-memo-count';
    foot.appendChild(status);
    foot.appendChild(count);

    panel.appendChild(head);
    panel.appendChild(textarea);
    panel.appendChild(foot);
    document.body.appendChild(panel);

    return { panel, head, tabChat, tabGlobal, textarea, status, count };
}

function ensureDom() {
    if (els) return;
    const state = readUiState();
    activeTab = state.tab === 'global' ? 'global' : 'chat';

    const existedBall = document.getElementById(BALL_ID);
    const existedPanel = document.getElementById(PANEL_ID);
    existedBall?.remove();
    existedPanel?.remove();

    const ball = buildBall();
    const built = buildPanel();
    els = {
        ball,
        panel: built.panel,
        textarea: built.textarea,
        status: built.status,
        count: built.count,
        tabChat: built.tabChat,
        tabGlobal: built.tabGlobal,
    };
    els.tabChat.classList.toggle('active', activeTab === 'chat');
    els.tabGlobal.classList.toggle('active', activeTab === 'global');
    refreshAvailability();
    updateCount();

    if (state.open) openPanel();
}

function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
/* 悬浮球：完全对齐大 Cc 浮动按钮（同尺寸/圆角/描边/配色/悬浮缩放/编辑器主题三套方案） */
#${BALL_ID} {
    position: fixed;
    right: 14px;
    bottom: 14px;
    width: 30px;
    height: 30px;
    border-radius: 6px;
    background-color: var(--smart-background, #202123);
    color: var(--smart-text-color, #fff);
    border: 2px solid var(--smart-border-color, rgba(128,128,128,0.5));
    box-shadow: 0 2px 5px rgba(0,0,0,0.2);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 13px;
    font-weight: bold;
    cursor: pointer;
    z-index: 3000;
    box-sizing: border-box;
    touch-action: none; /* 触摸拖拽时不被页面滚动抢走 */
    transition: transform 0.2s ease, background-color 0.3s, color 0.3s, border-color 0.3s;
    user-select: none;
}
#${BALL_ID}:hover {
    transform: scale(1.1);
}
/* 展开态：与大 Cc 浮动按钮的激活效果一致 */
#${BALL_ID}.active {
    filter: brightness(0.85);
}
#${BALL_ID}[data-theme="light"] {
    background-color: #ffffff;
    color: #333333;
    border-color: #cccccc;
}
#${BALL_ID}[data-theme="warm"] {
    background-color: #fffdfa;
    color: #2f2822;
    border-color: #d8cbbd;
}
#${BALL_ID}[data-theme="dark"] {
    background-color: #202123;
    color: #ffffff;
    border-color: rgba(128,128,128,0.5);
}
/* 面板：底色/模糊/圆角/投影全部取 ST 菜单变量，浅色与深色主题自动跟随 */
#${PANEL_ID} {
    position: fixed;
    width: min(${PANEL_W}px, calc(100vw - 16px));
    height: ${PANEL_H}px;
    max-height: calc(100dvh - 24px);
    display: none;
    flex-direction: column;
    z-index: 3001;
    box-sizing: border-box;
    border-radius: 10px;
    border: 1px solid var(--SmartThemeBorderColor, rgba(128,128,128,0.5));
    background-color: var(--SmartThemeBlurTintColor, #171717);
    -webkit-backdrop-filter: blur(var(--SmartThemeBlurStrength, 0px));
    backdrop-filter: blur(var(--SmartThemeBlurStrength, 0px));
    color: var(--SmartThemeBodyColor, #dcdcd2);
    box-shadow: 0 0 10px rgba(0,0,0,0.5);
    overflow: hidden;
    font-family: var(--mainFontFamily, inherit);
    font-size: 13px;
}
#${PANEL_ID}.ccore-memo-open {
    display: flex;
}
.ccore-memo-head {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 6px;
    border-bottom: 1px solid var(--SmartThemeBorderColor, rgba(128,128,128,0.35));
    user-select: none;
    flex-shrink: 0;
}
.ccore-memo-tabs {
    display: flex;
    align-items: center;
    gap: 2px;
    flex: 1;
    min-width: 0;
}
.ccore-memo-tab {
    padding: 3px 8px;
    font-family: inherit;
    font-size: 12px;
    line-height: 1.2;
    border: none;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--SmartThemeBodyColor, #dcdcd2);
    opacity: 0.65;
    cursor: pointer;
}
.ccore-memo-tab:hover {
    opacity: 1;
}
.ccore-memo-tab.active {
    opacity: 1;
    color: var(--SmartThemeQuoteColor, #C9762E);
    border-bottom-color: var(--SmartThemeQuoteColor, #C9762E);
}
.ccore-memo-tab.ccore-memo-tab-disabled {
    opacity: 0.3;
    cursor: not-allowed;
}
.ccore-memo-tools {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
}
.ccore-memo-tools button {
    width: 24px;
    height: 24px;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    font-size: 12px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--SmartThemeBodyColor, #dcdcd2);
    opacity: 0.65;
    cursor: pointer;
}
.ccore-memo-tools button:hover {
    opacity: 1;
    background: rgba(128,128,128,0.2);
}
.ccore-memo-text {
    flex: 1;
    width: 100%;
    min-height: 0;
    padding: 8px 10px;
    box-sizing: border-box;
    border: none;
    outline: none;
    resize: none;
    background: transparent;
    color: var(--SmartThemeBodyColor, #dcdcd2);
    font-family: var(--mainFontFamily, inherit);
    font-size: 13px;
    line-height: 1.6;
}
.ccore-memo-text[readonly] {
    opacity: 0.5;
    cursor: not-allowed;
}
.ccore-memo-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 3px 10px 6px;
    font-size: 11px;
    color: var(--SmartThemeBodyColor, #dcdcd2);
    opacity: 0.55;
    user-select: none;
    flex-shrink: 0;
}
`;
    document.head.appendChild(style);
}

// ---------- 生命周期 ----------

/**
 * 初始化（幂等）：功能关闭时调用会移除面板
 */
export function initMemoPanel() {
    if (!configManager.isMemoEnabled()) {
        removeMemoPanel();
        return;
    }
    injectStyles();
    ensureDom();
    positionBall();
    // 移动端布局/发送栏高度在启动后还会变化，补一次延迟定位（已拖动过会跳过）
    setTimeout(() => {
        relayoutBall();
        ensureBallInViewport();
    }, 400);

    if (!layoutHandler) {
        layoutHandler = () => relayoutBall();
        window.addEventListener('resize', layoutHandler);
        window.addEventListener('orientationchange', layoutHandler);
    }
    if (!themeHandler) {
        themeHandler = () => els?.ball?.setAttribute('data-theme', getTheme());
        window.addEventListener('continuity-theme-change', themeHandler);
    }
    if (!chatChangedHandler) {
        chatChangedHandler = () => onChatChanged();
        eventSource.on(event_types.CHAT_CHANGED, chatChangedHandler);
    }
    if (!visibilityHandler) {
        visibilityHandler = () => onVisibilityChange();
        document.addEventListener('visibilitychange', visibilityHandler);
    }
    debugLog(LOG_TAG, '便利便签已启用');
}

/**
 * 关闭并移除面板：先刷盘再销毁 DOM 与监听
 */
export function removeMemoPanel() {
    flushSave();
    if (chatChangedHandler) {
        eventSource.removeListener(event_types.CHAT_CHANGED, chatChangedHandler);
        chatChangedHandler = null;
    }
    if (visibilityHandler) {
        document.removeEventListener('visibilitychange', visibilityHandler);
        visibilityHandler = null;
    }
    if (layoutHandler) {
        window.removeEventListener('resize', layoutHandler);
        window.removeEventListener('orientationchange', layoutHandler);
        layoutHandler = null;
    }
    if (themeHandler) {
        window.removeEventListener('continuity-theme-change', themeHandler);
        themeHandler = null;
    }
    document.getElementById(BALL_ID)?.remove();
    document.getElementById(PANEL_ID)?.remove();
    document.getElementById(STYLE_ID)?.remove();
    els = null;
    saveTimer = null;
    pendingText = null;
}
