// src/features/generator-content-browser/generatorContentBrowser.js
// 生成内容总览：书籍式阅读（左目录 + 右阅读区）。
// 数据来自 floorModuleStore（chat[floor].ccore.generators，含已从配置删除但仍有历史内容的名称），
// 正文渲染复用与消息底部同源的整页 / markdown 管线。
// 主题：IframeModal 传 inheritStTheme，由 syncStPanelTheme 注入 ST 主题变量（仅本面板）。

import { IframeModal } from '../../shared/IframeModal.js';
import { showToast } from '../../shared/Toast.js';
import configManager from '../../singleton/configManager.js';
import { chat } from '../../../../../../../script.js';
import { listGeneratorNames, readAllGeneratorContents, getActiveGeneratorSwipe } from '../../core/floorModuleStore.js';
import { splitHtmlDocument, buildDocumentIframe } from '../../shared/htmlDocument.js';
import { renderMarkdownToSafeHtml } from '../../shared/messageRenderer.js';
import { errorLog } from '../../utils/logger.js';

const PANEL_HTML_URL = new URL('generatorContentBrowser.html', import.meta.url).href;

let panelModal = null;
let panelDoc = null;
let entries = [];        // 目录数据（楼层倒序）
let selectedKey = null;  // `${mesId}::${genName}`

/** 转义为 HTML 文本 */
function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

/**
 * 收集目录：从最新楼层到最旧楼层，每个楼层每个 generator 一条，内含该 generator 的全部版本。
 * @returns {Array<{key:string, mesId:number, genName:string, displayName:string,
 *                  versions:Array<{id:number, text:string}>, index:number}>}
 */
function collectEntries() {
    const out = [];
    const chatArr = Array.isArray(chat) ? chat : [];

    // name → displayName（含禁用；已删除的 generator 回退用 name）
    const displayNames = {};
    for (const g of configManager.getGenerators(true)) {
        displayNames[g.name] = g.displayName || g.name;
    }

    for (let mesId = chatArr.length - 1; mesId >= 0; mesId--) {
        const msg = chatArr[mesId];
        if (!msg || typeof msg !== 'object') continue;
        const outerSwipeId = msg.swipe_id ?? 0;
        for (const genName of listGeneratorNames(mesId)) {
            const versions = readAllGeneratorContents(mesId, genName, outerSwipeId, { includeEmpty: false });
            const ids = Object.keys(versions).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
            if (ids.length === 0) continue;

            // 激活版本：指针指向的版本优先；指针不在可见版本里则回退到最新一版
            const active = getActiveGeneratorSwipe(mesId, genName, outerSwipeId);
            let index = ids.indexOf(active);
            if (index < 0) index = ids.length - 1;

            out.push({
                key: `${mesId}::${genName}`,
                mesId,
                genName,
                displayName: displayNames[genName] || genName,
                versions: ids.map(id => ({ id, text: versions[id] })),
                index,
            });
        }
    }
    return out;
}

/** 正文渲染：整页 → 沙盒 iframe；其余 → markdown（前后文字按原顺序拼接） */
function renderContent(text) {
    const split = splitHtmlDocument(text);
    if (split) {
        try {
            const parts = [];
            if (split.before) parts.push(renderMarkdownToSafeHtml(split.before, { stylePrefix: '.ccore-article ' }));
            parts.push(buildDocumentIframe(split.doc));
            if (split.after) parts.push(renderMarkdownToSafeHtml(split.after, { stylePrefix: '.ccore-article ' }));
            return parts.join('');
        } catch (e) {
            errorLog('[GenContentBrowser] 整页渲染失败，回退 markdown', e);
        }
    }
    try {
        return renderMarkdownToSafeHtml(text, { stylePrefix: '.ccore-article ' });
    } catch (e) {
        errorLog('[GenContentBrowser] markdown 渲染失败，回退纯文本', e);
        return escapeHtml(text);
    }
}

/** 渲染左侧目录 */
function renderNav() {
    if (!panelDoc) return;
    const list = panelDoc.getElementById('ccore-content-nav-list');
    const navEmpty = panelDoc.getElementById('ccore-content-nav-empty');
    if (!list) return;

    list.innerHTML = '';
    if (entries.length === 0) {
        if (navEmpty) navEmpty.hidden = false;
        return;
    }
    if (navEmpty) navEmpty.hidden = true;

    for (const e of entries) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ccore-nav-item' + (e.key === selectedKey ? ' active' : '');
        btn.dataset.key = e.key;
        const count = e.versions.length > 1 ? `<span class="ccore-nav-count">${e.versions.length}</span>` : '';
        btn.innerHTML = `<span class="ccore-nav-floor">#${e.mesId}</span>`
            + `<span class="ccore-nav-name">${escapeHtml(e.displayName)}</span>`
            + count;
        btn.addEventListener('click', () => selectEntry(e.key));
        list.appendChild(btn);
    }
}

/** 同步目录选中态（不重渲） */
function updateNavActive() {
    if (!panelDoc) return;
    panelDoc.querySelectorAll('.ccore-nav-item').forEach(el => {
        el.classList.toggle('active', el.dataset.key === selectedKey);
    });
}

/** 选中一条生成内容并渲染阅读区 */
function selectEntry(key) {
    if (!panelDoc) return;
    const entry = entries.find(e => e.key === key);
    if (!entry) return;
    selectedKey = key;
    updateNavActive();
    renderReader(entry);

    // 窄屏下选完自动收起目录抽屉
    panelDoc.getElementById('ccore-content-nav')?.classList.remove('open');
}

/** 渲染阅读区（头部信息 + 正文） */
function renderReader(entry) {
    if (!panelDoc) return;
    const head = panelDoc.getElementById('ccore-reader-head');
    const emptyEl = panelDoc.getElementById('ccore-content-reader-empty');
    const body = panelDoc.getElementById('ccore-content-reader-body');
    if (!head || !body) return;

    const total = entry.versions.length;
    const version = entry.versions[entry.index];

    head.hidden = false;
    if (emptyEl) emptyEl.remove();

    const genEl = panelDoc.getElementById('ccore-reader-gen');
    const metaEl = panelDoc.getElementById('ccore-reader-meta');
    const verLabel = panelDoc.getElementById('ccore-ver-label');
    const prevBtn = panelDoc.getElementById('ccore-ver-prev');
    const nextBtn = panelDoc.getElementById('ccore-ver-next');
    const jumpBtn = panelDoc.getElementById('ccore-jump-btn');

    if (genEl) genEl.textContent = entry.displayName;
    if (metaEl) metaEl.textContent = `#${entry.mesId}`;
    if (verLabel) verLabel.textContent = `${entry.index + 1}/${total}`;
    if (prevBtn) prevBtn.disabled = entry.index <= 0;
    if (nextBtn) nextBtn.disabled = entry.index >= total - 1;
    if (jumpBtn) jumpBtn.onclick = () => jumpToFloor(entry.mesId);

    body.innerHTML = `<div class="ccore-article">${renderContent(version.text)}</div>`;
    body.scrollTop = 0;
}

/** 切换当前条目的版本 */
function switchVersion(delta) {
    if (!panelDoc) return;
    const entry = entries.find(e => e.key === selectedKey);
    if (!entry) return;
    const next = entry.index + delta;
    if (next < 0 || next >= entry.versions.length) return;
    entry.index = next;
    renderReader(entry);
}

/** 重读数据并重渲染（面板已打开时复用） */
function refresh() {
    if (!panelDoc) return;
    entries = collectEntries();

    const subtitle = panelDoc.getElementById('ccore-content-subtitle');
    if (subtitle) subtitle.textContent = `${entries.length} 条`;

    const body = panelDoc.getElementById('ccore-content-reader-body');
    const head = panelDoc.getElementById('ccore-reader-head');

    // 优先保留当前选中项；数据里没有了就落到第一条
    let target = entries.find(e => e.key === selectedKey) || entries[0] || null;
    if (!target) {
        selectedKey = null;
        renderNav();
        if (head) head.hidden = true;
        if (body) body.innerHTML = '<div class="ccore-content-empty" id="ccore-content-reader-empty">从左侧选择一条生成内容开始阅读</div>';
        return;
    }
    selectedKey = target.key;
    renderNav();
    renderReader(target);
}

/** 关闭面板并滚动到对应楼层 */
function jumpToFloor(mesId) {
    if (panelModal) panelModal.close();
    setTimeout(() => {
        try {
            const el = document.querySelector(`#chat .mes[mesid="${CSS.escape(String(mesId))}"]`);
            if (!el) {
                showToast(`未找到楼层 #${mesId}`, 'error');
                return;
            }
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            const prev = el.style.boxShadow;
            el.style.boxShadow = '0 0 0 3px var(--SmartThemeQuoteColor, #C9762E)';
            setTimeout(() => { el.style.boxShadow = prev; }, 2000);
        } catch (e) {
            errorLog('[GenContentBrowser] 跳转楼层失败', e);
        }
    }, 300); // 等面板关闭动画
}

/** 绑定面板内的事件（iframe 加载后执行一次） */
function bindPanel(doc) {
    const closeBtn = doc.getElementById('ccore-content-close');
    if (closeBtn) closeBtn.addEventListener('click', () => panelModal.close());

    const navToggle = doc.getElementById('ccore-content-nav-toggle');
    const nav = doc.getElementById('ccore-content-nav');
    if (navToggle && nav) {
        navToggle.addEventListener('click', () => nav.classList.toggle('open'));
    }

    doc.getElementById('ccore-ver-prev')?.addEventListener('click', () => switchVersion(-1));
    doc.getElementById('ccore-ver-next')?.addEventListener('click', () => switchVersion(1));
}

/**
 * 打开生成内容总览（单实例）。已打开时重读数据并刷新。
 */
export function openGeneratorContentBrowser() {
    if (panelModal && panelModal.backdrop && panelDoc) {
        panelModal.backdrop.style.display = '';
        requestAnimationFrame(() => panelModal.backdrop.classList.add('open'));
        refresh();
        return;
    }

    if (!panelModal) panelModal = new IframeModal();
    panelModal.open(PANEL_HTML_URL, '生成内容总览', {
        variant: 'center',
        // 仅本面板继承 ST 主题（消息底部 iframe 不受影响）
        inheritStTheme: true,
        onLoad: (iframe) => {
            const doc = iframe.contentDocument;
            if (!doc) return;
            panelDoc = doc;
            bindPanel(doc);
            refresh();
        },
    });
}

// 供 EntryButton 等通过 window 调用（与 openGenerationRecords 同构）
if (typeof window !== 'undefined') {
    window.openGeneratorContentBrowser = openGeneratorContentBrowser;
}
