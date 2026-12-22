// 提示词库 → 快速回复栏按钮（自行注入，不写入原生 Quick Reply 集合数据）
//
// 显示方式由提示词库中每个提示词组的 quickReplyMode 决定：
// - items：每条提示词一个按钮，按钮文案 = 条目名；
// - group：每组一个按钮（文案 = 组名），点击弹出可搜索/按标签筛选的条目选择弹窗。
//
// 点击行为对齐原生 Quick Reply（集合 disableSend=true）：
// 先对 `内容 + ' '` 调用 ST 的 substituteParams（支持 {{input}} 读取当前输入框等全部宏），
// 再整体写回 #send_textarea 并聚焦，不发送；若该组设置里选择「直接发送」，填入后触发发送键。
// 按钮使用 ST 原生 `.qr--button menu_button` 样式，不额外覆盖外观。

import { substituteParams } from '../../../../../../../script.js';
import { Popup, POPUP_TYPE, POPUP_RESULT } from '../../../../../../popup.js';
import * as store from '../../singleton/promptLibraryStore.js';
import { errorLog } from '../../utils/logger.js';
import { ensureHostUiCss } from '../../shared/hostUiStyle.js';
import { hasActivePreAction, applyPreActionValues } from '../../services/preActionCore.js';
import { openPreActionInputDialog } from '../../shared/PreActionInputDialog.js';

const STYLE_ID = 'ccore-qr-promptlib-styles';
const GROUP_CLASS = 'ccore-qr-promptlib-group';
const BTN_MARK_CLASS = 'ccore-qr-promptlib-btn';
const HOLDER_SIG_ATTR = 'data-ccore-promptlib-sig';
const OWN_BAR_ID = 'ccore-promptlib-qrbar';

let observer = null;
let scheduleTimer = null;
let initialized = false;
let onLibraryChanged = null;

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function injectStyles() {
    ensureHostUiCss();
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
/* 没有可用快速回复栏时自建的同位栏容器 */
#${OWN_BAR_ID} {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    /* 自建栏间距唯一权威来源（优化样式不再用 !important 覆盖它） */
    gap: 8px;
    width: 100%;
    max-width: 100%;
    order: 1;
    margin: 0;
    padding: 1px 0;
    box-sizing: border-box;
}
/* 组按钮弹窗：高密度紧凑条目选择 */
.ccore-qr-prompt-picker {
    display: flex;
    flex-direction: column;
    gap: 6px;
    text-align: left;
    width: 100%;
    min-width: 0;
}
.ccore-qr-prompt-picker-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}
.ccore-qr-prompt-picker-title {
    font-weight: 700;
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.ccore-qr-prompt-picker-count {
    font-size: 11px;
    color: var(--ccore-host-text-dim);
    white-space: nowrap;
    flex: 0 0 auto;
}
.ccore-qr-prompt-picker-filters {
    display: flex;
    gap: 5px;
    align-items: center;
    flex-wrap: nowrap;
}
.ccore-qr-prompt-picker-search,
.ccore-qr-prompt-picker-tag {
    height: 26px;
    padding: 2px 7px;
    border-radius: 5px;
    border: 1px solid var(--ccore-host-border);
    background: var(--ccore-host-input-bg);
    color: inherit;
    font-family: inherit;
    font-size: 12px;
    min-width: 0;
    box-sizing: border-box;
}
.ccore-qr-prompt-picker-search {
    flex: 1 1 auto;
}
.ccore-qr-prompt-picker-tag {
    flex: 0 0 auto;
    max-width: 130px;
}
.ccore-qr-prompt-picker-tag option {
    color: #111;
}
.ccore-qr-prompt-picker-list {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 5px;
    max-height: 48vh;
    overflow-y: auto;
    padding-right: 2px;
}
@media (max-width: 440px) {
    .ccore-qr-prompt-picker-list {
        grid-template-columns: minmax(0, 1fr);
    }
}
.ccore-qr-prompt-picker-item {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    justify-content: flex-start;
    gap: 2px;
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
    text-align: left;
    padding: 5px 7px;
    background: var(--ccore-host-surface);
    border: 1px solid var(--ccore-host-border);
    border-radius: 5px;
    color: inherit;
    font-family: inherit;
    cursor: pointer;
    transition: border-color 0.15s ease, background-color 0.15s ease;
}
.ccore-qr-prompt-picker-item:hover {
    border-color: var(--ccore-host-accent);
    background: var(--ccore-host-accent-soft);
}
.ccore-qr-prompt-picker-label-row {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: nowrap;
    width: 100%;
    min-width: 0;
}
.ccore-qr-prompt-picker-label {
    font-weight: 600;
    font-size: 12px;
    line-height: 1.25;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1 1 auto;
    min-width: 0;
}
.ccore-qr-prompt-picker-tags {
    display: inline-flex;
    gap: 3px;
    flex-wrap: nowrap;
    overflow: hidden;
    flex: 0 1 auto;
    max-width: 48%;
}
.ccore-qr-prompt-picker-tag-chip {
    font-size: 10px;
    opacity: 0.78;
    padding: 0 4px;
    border: 1px solid var(--ccore-host-border);
    border-radius: 3px;
    line-height: 1.35;
    white-space: nowrap;
}
.ccore-qr-prompt-picker-snippet {
    font-size: 11px;
    line-height: 1.25;
    opacity: 0.65;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    width: 100%;
}
.ccore-qr-prompt-picker-empty {
    grid-column: 1 / -1;
    font-size: 12px;
    opacity: 0.7;
    padding: 10px;
    text-align: center;
}
`;
    document.head.appendChild(style);
}

/** 点击提示词后的填入行为（与原生 QR 一致；可选填入后直接发送） */
function applyPromptContent(rawContent, clickAction) {
    const ta = document.querySelector('#send_textarea');
    if (!ta) return;
    const content = String(rawContent ?? '');
    let next;
    try {
        // `{{input}}` 会在 substituteParams 中读取当前尚未被覆盖的 textarea 内容
        next = substituteParams(`${content} `);
    } catch (err) {
        errorLog('[PromptLibraryQR] 宏展开失败，已回退原文:', err);
        next = `${content} `;
    }
    ta.value = next;
    ta.focus();

    if (clickAction === 'send') {
        document.querySelector('#send_but')?.click();
    }
}

async function triggerQuickReplyPrompt(prompt, group) {
    if (!prompt) return;
    if (hasActivePreAction(prompt)) {
        const values = await openPreActionInputDialog({
            doc: document,
            promptLabel: prompt.label || group?.name || '',
            preAction: prompt.preAction,
            confirmText: group?.quickReplyClickAction === 'send' ? '填入并发送' : '填入输入框',
            isIframeMode: false,
        });
        if (values === null) return;
        const expanded = applyPreActionValues(prompt.content, prompt.preAction, values);
        applyPromptContent(expanded, group?.quickReplyClickAction);
        return;
    }
    applyPromptContent(prompt.content, group?.quickReplyClickAction);
}

function openPromptPicker(groupId) {
    const group = store.getPromptGroupById(groupId);
    if (!group || !store.isTextGroupType(group.type)) return;
    const prompts = Array.isArray(group.prompts) ? group.prompts : [];
    if (prompts.length === 0) return;

    const allTags = [...new Set(prompts.flatMap(p => (Array.isArray(p.tags) ? p.tags : [])))]
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));

    const wrap = document.createElement('div');
    wrap.className = 'ccore-qr-prompt-picker';
    wrap.innerHTML = `
        <div class="ccore-qr-prompt-picker-head">
            <div class="ccore-qr-prompt-picker-title" title="${escapeHtml(group.name || '未命名提示词组')}">${escapeHtml(group.name || '未命名提示词组')}</div>
            <span class="ccore-qr-prompt-picker-count">${prompts.length} 条</span>
        </div>
        <div class="ccore-qr-prompt-picker-filters">
            <input type="text" class="ccore-qr-prompt-picker-search" placeholder="搜索提示词..." autocomplete="off">
            ${allTags.length ? `<select class="ccore-qr-prompt-picker-tag"><option value="">全部标签</option>${allTags.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('')}</select>` : ''}
        </div>
        <div class="ccore-qr-prompt-picker-list"></div>
    `;

    const searchEl = wrap.querySelector('.ccore-qr-prompt-picker-search');
    const tagEl = wrap.querySelector('.ccore-qr-prompt-picker-tag');
    const countEl = wrap.querySelector('.ccore-qr-prompt-picker-count');
    const listEl = wrap.querySelector('.ccore-qr-prompt-picker-list');
    let popup = null;

    const renderList = () => {
        if (!listEl) return;
        const kw = String(searchEl?.value || '').trim().toLowerCase();
        const tag = String(tagEl?.value || '');
        const filtered = prompts
            .map((prompt, index) => ({ prompt, index }))
            .filter(({ prompt }) => {
                if (tag && !(Array.isArray(prompt.tags) && prompt.tags.includes(tag))) return false;
                if (!kw) return true;
                const haystack = `${prompt.label || ''}\n${prompt.content || ''}\n${(prompt.tags || []).join(' ')}`.toLowerCase();
                return haystack.includes(kw);
            });

        if (countEl) {
            countEl.textContent = filtered.length === prompts.length
                ? `${prompts.length} 条`
                : `${filtered.length} / ${prompts.length} 条`;
        }

        if (filtered.length === 0) {
            listEl.innerHTML = `<div class="ccore-qr-prompt-picker-empty">没有匹配的提示词</div>`;
            return;
        }

        listEl.innerHTML = '';
        filtered.forEach(({ prompt, index }) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ccore-qr-prompt-picker-item';
            const label = prompt.label || `#${index + 1}`;
            const rawTags = Array.isArray(prompt.tags) ? prompt.tags : [];
            const tags = rawTags
                .slice(0, 2)
                .map(t => `<span class="ccore-qr-prompt-picker-tag-chip">${escapeHtml(t)}</span>`)
                .join('');
            const snippetRaw = String(prompt.content || '').replace(/\s+/g, ' ').trim();
            const snippet = snippetRaw.length > 48 ? `${snippetRaw.slice(0, 48)}…` : snippetRaw;
            btn.title = `${label}${rawTags.length ? ` [${rawTags.join(' / ')}]` : ''}\n${snippetRaw.slice(0, 240)}`;
            btn.innerHTML = `
                <div class="ccore-qr-prompt-picker-label-row">
                    <span class="ccore-qr-prompt-picker-label">${escapeHtml(label)}</span>
                    ${tags ? `<span class="ccore-qr-prompt-picker-tags">${tags}</span>` : ''}
                </div>
                ${snippet ? `<div class="ccore-qr-prompt-picker-snippet">${escapeHtml(snippet)}</div>` : ''}
            `;
            btn.addEventListener('click', () => {
                const found = store.findPromptInLibrary(prompt.id);
                Promise.resolve(popup?.complete(POPUP_RESULT.AFFIRMATIVE)).catch(() => {});
                if (found) {
                    void triggerQuickReplyPrompt(found.prompt, found.group);
                }
            });
            listEl.appendChild(btn);
        });
    };

    popup = new Popup(wrap, POPUP_TYPE.TEXT, '', {
        okButton: false,
        cancelButton: false,
        leftAlign: true,
        onOpen: () => {
            setTimeout(() => searchEl?.focus(), 0);
        },
    });
    popup.dlg?.classList.add('ccore-st-popup', 'ccore-qr-picker-popup');
    popup.dlg?.addEventListener('click', (e) => {
        if (e.target !== popup.dlg) return;
        const r = popup.dlg.getBoundingClientRect();
        const outside = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
        if (outside) {
            Promise.resolve(popup.complete(POPUP_RESULT.CANCELLED)).catch(() => {});
        }
    });
    searchEl?.addEventListener('input', renderList);
    tagEl?.addEventListener('change', renderList);
    renderList();

    popup.show().catch((err) => {
        errorLog('[PromptLibraryQR] 打开提示词选择弹窗失败:', err);
    });
}

function getQuickReplyGroups() {
    try {
        return store.getTextPromptGroups().filter(g => g.quickReplyMode === 'items' || g.quickReplyMode === 'group');
    } catch {
        return [];
    }
}

function buildSignature(groups) {
    return JSON.stringify(groups.map(g => [
        g.id,
        g.name || '',
        g.quickReplyMode,
        (g.prompts || []).map(p => [p.id, p.label || '']),
    ]));
}

const ITEM_TOOLTIP_PREVIEW_MAX = 300;

/** 条目按钮悬停预览：组名 · 条目名 + 正文预览（过长截断，不展示完整长文） */
function formatItemTooltip(groupName, prompt, index) {
    const label = prompt?.label || `#${(index ?? 0) + 1}`;
    let content = String(prompt?.content ?? '')
        .replace(/\r\n?/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    if (!content) return `${groupName} · ${label}\n（无内容）`;
    const total = content.length;
    if (content.length > ITEM_TOOLTIP_PREVIEW_MAX) {
        content = `${content.slice(0, ITEM_TOOLTIP_PREVIEW_MAX).trimEnd()}…（共 ${total} 字）`;
    }
    return `${groupName} · ${label}\n${content}`;
}

function createButton(label, title, onClick, refreshTooltip) {
    const btn = document.createElement('div');
    btn.className = `qr--button menu_button ${BTN_MARK_CLASS}`;
    btn.title = title || label;
    btn.textContent = label;
    btn.setAttribute('role', 'button');
    btn.addEventListener('click', onClick);
    if (typeof refreshTooltip === 'function') {
        btn.addEventListener('mouseenter', () => {
            try {
                const next = refreshTooltip();
                if (next) btn.title = next;
            } catch { /* 悬停失败不影响点击 */ }
        });
    }
    return btn;
}

function buildButtons(groups) {
    const buttons = [];
    for (const group of groups) {
        const groupName = group.name || '未命名提示词组';
        const prompts = Array.isArray(group.prompts) ? group.prompts : [];
        if (group.quickReplyMode === 'group') {
            if (prompts.length === 0) continue;
            buttons.push(createButton(
                groupName,
                `${groupName}（${prompts.length} 条，点击选择提示词）`,
                () => openPromptPicker(group.id),
            ));
            continue;
        }
        // items：每条提示词一个按钮
        prompts.forEach((prompt, index) => {
            if (!prompt || !prompt.id) return;
            const label = prompt.label || `#${index + 1}`;
            buttons.push(createButton(
                label,
                formatItemTooltip(groupName, prompt, index),
                () => {
                    const found = store.findPromptInLibrary(prompt.id);
                    if (found) void triggerQuickReplyPrompt(found.prompt, found.group);
                },
                () => {
                    const found = store.findPromptInLibrary(prompt.id);
                    if (!found) return formatItemTooltip(groupName, prompt, index);
                    return formatItemTooltip(found.group?.name || groupName, found.prompt, index);
                },
            ));
        });
    }
    return buttons;
}

/**
 * 取按钮挂载点，让提示词按钮与栏内现有按钮共用同一个 flex 容器（不另起一行）：
 * - 栏内有直接挂载的注入按钮（非 .qr--buttons 容器）→ 挂到栏容器本身；
 * - 否则挂到栏内已有的 .qr--buttons 容器（与原生按钮/同容器注入按钮共用）；
 * - 都没有时挂到栏容器本身。
 * 我们自己的按钮包在一个 display:contents 的 .qr--buttons 包装里：
 * DOM 上保留 .qr--buttons 祖先以命中 ST 原生按钮样式，布局上不产生额外盒子，按钮成为 holder 的直接 flex 项。
 */
function getInjectHolder(container) {
    const hasDirectButtons = [...container.children].some(el =>
        !el.classList.contains('qr--buttons')
        && el.id !== 'qr--popoutTrigger'
        && (el.tagName === 'BUTTON' || el.classList.contains('qr--button') || el.classList.contains('menu_button')),
    );
    if (hasDirectButtons) return container;
    const existing = container.querySelector(`.qr--buttons:not(.${GROUP_CLASS})`);
    return existing || container;
}

function renderInContainer(container, groups) {
    const holder = getInjectHolder(container);
    const signature = buildSignature(groups);

    // 清掉不属于当前 holder 的旧包装
    container.querySelectorAll(`.${GROUP_CLASS}`).forEach(el => {
        if (el.parentElement !== holder) el.remove();
    });
    const existing = holder.querySelector(`:scope > .${GROUP_CLASS}`);
    if (existing && existing.getAttribute(HOLDER_SIG_ATTR) === signature && existing.children.length > 0) {
        return;
    }
    holder.querySelectorAll(`:scope > .${GROUP_CLASS}`).forEach(el => el.remove());

    const buttons = buildButtons(groups);
    if (buttons.length === 0) return;

    const wrapper = document.createElement('div');
    wrapper.className = `qr--buttons ${GROUP_CLASS}`;
    wrapper.style.display = 'contents';
    wrapper.setAttribute(HOLDER_SIG_ATTR, signature);
    buttons.forEach(btn => wrapper.appendChild(btn));
    holder.appendChild(wrapper);
}

/** 栏容器里是否已经有按钮（原生按钮组 / 直接注入按钮） */
function barHasButtons(el) {
    if (!el) return false;
    if (el.querySelector('.qr--button, button, .menu_button:not(#qr--popoutTrigger)')) return true;
    return [...el.children].some(child =>
        child.id !== 'qr--popoutTrigger'
        && child.classList.contains('qr--buttons')
        && child.children.length > 0,
    );
}

function isElementVisible(el) {
    if (!el) return false;
    try {
        const view = el.ownerDocument?.defaultView;
        if (view) {
            const cs = view.getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        }
        return el.getClientRects().length > 0;
    } catch {
        return true;
    }
}

/**
 * 选择实际生效的快速回复栏：
 * 原生 QR 栏 id 为 #qr--bar；原生未启用时外部快捷按钮会自建 #qr-bar。
 * 两者同时存在时，优先有按钮内容且可见的那个，避免把提示词按钮注入到空栏里另起一行；
 * 都不可用（不存在或不可见）时返回 null，由调用方创建自己的栏容器。
 */
function getMainBar() {
    const candidates = [...document.querySelectorAll('#qr--bar, #qr-bar')]
        .filter(el => !el.closest('#qr--popout') && isElementVisible(el));
    if (candidates.length === 0) return null;
    const filled = candidates.filter(barHasButtons);
    return filled[0] || candidates[0];
}

function getOrCreateOwnBar() {
    let bar = document.getElementById(OWN_BAR_ID);
    if (bar) return bar;
    bar = document.createElement('div');
    bar.id = OWN_BAR_ID;
    bar.className = 'ccore-promptlib-qrbar';
    const sendForm = document.getElementById('send_form');
    if (sendForm) sendForm.insertBefore(bar, sendForm.firstChild || null);
    else document.body.appendChild(bar);
    return bar;
}

function removeOwnBar() {
    document.getElementById(OWN_BAR_ID)?.remove();
}

function ensureInjected() {
    if (!document.body) return;
    injectStyles();

    const groups = getQuickReplyGroups();
    if (groups.length === 0) {
        document.querySelectorAll(`.${GROUP_CLASS}`).forEach(el => el.remove());
        removeOwnBar();
        return;
    }

    const containers = [];
    const externalBar = getMainBar();
    let primaryBar = externalBar;
    if (primaryBar) {
        removeOwnBar();
    } else {
        primaryBar = getOrCreateOwnBar();
    }
    if (primaryBar) containers.push(primaryBar);
    const popoutBody = document.querySelector('#qr--popout .qr--body');
    if (popoutBody) containers.push(popoutBody);

    // 清理不属于当前栏/弹窗的残留按钮包装
    document.querySelectorAll(`.${GROUP_CLASS}`).forEach(el => {
        const container = el.closest(`#qr--bar, #qr-bar, #${OWN_BAR_ID}, #qr--popout .qr--body`);
        if (!container || !containers.includes(container)) {
            el.remove();
        }
    });

    containers.forEach(container => {
        try {
            renderInContainer(container, groups);
        } catch (err) {
            errorLog('[PromptLibraryQR] 注入快速回复按钮失败:', err);
        }
    });
}

function scheduleRefresh() {
    if (scheduleTimer) return;
    scheduleTimer = setTimeout(() => {
        scheduleTimer = null;
        try { ensureInjected(); } catch (err) { errorLog('[PromptLibraryQR] 刷新按钮失败:', err); }
    }, 0);
}

function isRelevantMutation(m) {
    const target = m.target && m.target.nodeType === 1 ? m.target : null;
    if (target?.closest?.(`.${BTN_MARK_CLASS}, .${GROUP_CLASS}`)) return false;
    if (m.type === 'attributes') {
        return !!target && (target.id === 'qr--bar' || target.id === 'qr-bar' || target.id === OWN_BAR_ID);
    }
    const nodes = [...m.addedNodes, ...m.removedNodes].filter(n => n && n.nodeType === 1);
    if (target?.closest?.(`#qr--bar, #qr-bar, #${OWN_BAR_ID}, #qr--popout`)) {
        // 栏内变化：忽略纯属我们自己的按钮增删，其它（原生/外部按钮重渲）都要重新对齐
        return !nodes.every(n => n.classList?.contains(BTN_MARK_CLASS) || n.classList?.contains(GROUP_CLASS));
    }
    for (const node of nodes) {
        if (node.classList?.contains(BTN_MARK_CLASS) || node.classList?.contains(GROUP_CLASS)) continue;
        if (node.id === 'qr--bar' || node.id === 'qr-bar' || node.id === OWN_BAR_ID || node.id === 'qr--popout') return true;
        if (node.closest?.(`#qr--bar, #qr-bar, #${OWN_BAR_ID}, #qr--popout`)) return true;
        if (node.querySelector?.(`#qr--bar, #qr-bar, #${OWN_BAR_ID}, #qr--popout`)) return true;
    }
    return false;
}

/**
 * 初始化提示词库快速回复栏按钮（幂等）
 */
export function initPromptLibraryQuickReply() {
    if (initialized) return;
    initialized = true;
    injectStyles();

    onLibraryChanged = () => scheduleRefresh();
    window.addEventListener(store.PROMPT_LIBRARY_EVENT, onLibraryChanged);
    document.addEventListener(store.PROMPT_LIBRARY_EVENT, onLibraryChanged);
    window.addEventListener(store.PROMPT_LIBRARY_SAVED_EVENT, onLibraryChanged);
    document.addEventListener(store.PROMPT_LIBRARY_SAVED_EVENT, onLibraryChanged);

    store.ready().then(() => scheduleRefresh()).catch(() => { /* 读取失败由页面展示 */ });

    if (document.body) {
        observer = new MutationObserver((mutations) => {
            if (mutations.some(isRelevantMutation)) scheduleRefresh();
        });
        observer.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['style', 'class'],
        });
    }
    scheduleRefresh();
}

/** 移除注入（禁用/卸载场景） */
export function removePromptLibraryQuickReply() {
    if (observer) {
        observer.disconnect();
        observer = null;
    }
    if (scheduleTimer) {
        clearTimeout(scheduleTimer);
        scheduleTimer = null;
    }
    if (onLibraryChanged) {
        window.removeEventListener(store.PROMPT_LIBRARY_EVENT, onLibraryChanged);
        document.removeEventListener(store.PROMPT_LIBRARY_EVENT, onLibraryChanged);
        window.removeEventListener(store.PROMPT_LIBRARY_SAVED_EVENT, onLibraryChanged);
        document.removeEventListener(store.PROMPT_LIBRARY_SAVED_EVENT, onLibraryChanged);
        onLibraryChanged = null;
    }
    document.querySelectorAll(`.${GROUP_CLASS}`).forEach(el => el.remove());
    document.getElementById(OWN_BAR_ID)?.remove();
    document.getElementById(STYLE_ID)?.remove();
    initialized = false;
}
