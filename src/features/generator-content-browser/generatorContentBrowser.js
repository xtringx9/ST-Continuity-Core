// src/features/generator-content-browser/generatorContentBrowser.js
// 生成内容总览：书籍式阅读（左目录 + 右阅读区）。
// 数据来自 floorModuleStore（chat[floor].ccore.generators，含已从配置删除但仍有历史内容的名称），
// 正文渲染复用与消息底部同源的整页 / markdown 管线。
// 主题：IframeModal 传 inheritStTheme，由 syncStPanelTheme 注入 ST 主题变量（仅本面板）。

import { IframeModal } from '../../shared/IframeModal.js';
import { showToast } from '../../shared/Toast.js';
import configManager from '../../singleton/configManager.js';
import { chat } from '../../../../../../../script.js';
import { listGeneratorNames, readAllGeneratorContents, getActiveGeneratorSwipe, renameGeneratorKey } from '../../core/floorModuleStore.js';
import { splitHtmlDocument, buildDocumentIframe } from '../../shared/htmlDocument.js';
import { renderMarkdownToSafeHtml } from '../../shared/messageRenderer.js';
import { errorLog, debugLog } from '../../utils/logger.js';

const PANEL_HTML_URL = new URL('generatorContentBrowser.html', import.meta.url).href;

let panelModal = null;
let panelDoc = null;
let entries = [];        // 目录数据（楼层倒序）
let selectedKey = null;  // `${mesId}::${genName}`
let filterTestOpen = false;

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

    // name → 配置（含禁用；已删除的 generator 取不到，回退用 name / 无过滤）
    const genConfigs = new Map();
    for (const g of configManager.getGenerators(true)) {
        genConfigs.set(g.name, g);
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

            const genConfig = genConfigs.get(genName);
            out.push({
                key: `${mesId}::${genName}`,
                mesId,
                genName,
                displayName: genConfig?.displayName || genName,
                filters: genConfig?.filters || [],
                versions: ids.map(id => ({ id, text: versions[id] })),
                index,
            });
        }
    }
    return out;
}

/**
 * 构造正则，兼容酒馆写法：
 * - `/pattern/flags`（自带斜杠和 flags，如 ST 正则脚本）→ 按字面量解析，自带的 flags 优先；
 * - 纯 pattern → 使用配置里的 flags，缺省 g。
 * @param {string} pattern
 * @param {string} [flags]
 * @returns {RegExp|null}
 */
function toRegExp(pattern, flags) {
    const raw = String(pattern ?? '').trim();
    if (!raw) return null;

    if (/^\/[\s\S]*\/[a-z]*$/i.test(raw)) {
        const m = raw.match(/(\/?)(.+)\1([a-z]*)/i);
        if (m) {
            try {
                return new RegExp(m[2], m[3]);
            } catch (e) {
                // 字面量解析失败，退回按纯 pattern 处理
                debugLog('[GenContentBrowser] 字面量正则解析失败，按纯 pattern 处理', raw, e);
            }
        }
    }

    // flags 去重并过滤非法字符（重复 flag 会让 RegExp 抛错）
    const merged = [...new Set(String(flags || 'g').replace(/[^dgimsuvy]/g, '').split(''))].join('') || 'g';
    return new RegExp(raw, merged);
}

/** 顺序应用过滤正则（只影响展示，不改动落库原文） */
function applyFilters(text, filters) {
    let out = String(text ?? '');
    for (const f of filters || []) {
        if (!f || !f.pattern) continue;
        try {
            const re = toRegExp(f.pattern, f.flags);
            if (!re) continue;
            const before = out;
            out = out.replace(re, f.replacement ?? '');
            // 调试开关打开时才输出，用来确认过滤器是否真的命中
            if (out !== before) debugLog('[GenContentBrowser] 过滤命中', f.pattern);
        } catch (e) {
            debugLog('[GenContentBrowser] 过滤正则无效，跳过', f.pattern, e);
        }
    }
    return out;
}

/**
 * 正文渲染：先识别整页 HTML，再决定过滤范围。
 * - 命中整页：doc 段原文不动（避免正则改坏标签/样式/脚本），只对前后文字跑 filters；
 * - 未命中：整段跑 filters 后走 markdown。
 * @param {string} text 落库原文
 * @param {Array} filters generator 的过滤正则
 */
function renderContent(text, filters) {
    const split = splitHtmlDocument(text);
    if (split) {
        try {
            const parts = [];
            if (split.before) {
                parts.push(renderMarkdownToSafeHtml(applyFilters(split.before, filters), { stylePrefix: '.ccore-article ' }));
            }
            parts.push(buildDocumentIframe(split.doc));
            if (split.after) {
                parts.push(renderMarkdownToSafeHtml(applyFilters(split.after, filters), { stylePrefix: '.ccore-article ' }));
            }
            return parts.join('');
        } catch (e) {
            errorLog('[GenContentBrowser] 整页渲染失败，回退 markdown', e);
        }
    }
    const filtered = applyFilters(text, filters);
    try {
        return renderMarkdownToSafeHtml(filtered, { stylePrefix: '.ccore-article ' });
    } catch (e) {
        errorLog('[GenContentBrowser] markdown 渲染失败，回退纯文本', e);
        return escapeHtml(filtered);
    }
}

/**
 * 按存储里的 generator key 找当前配置（实时读，避免面板快照过期）。
 * 先精确匹配 name，再忽略大小写/首尾空格兜底。
 * @param {string} genName
 * @returns {Object|null}
 */
function resolveGeneratorConfig(genName) {
    const name = String(genName ?? '');
    if (!name) return null;
    const all = configManager.getGenerators(true);
    return all.find(g => g.name === name)
        || all.find(g => String(g.name || '').trim().toLowerCase() === name.trim().toLowerCase())
        || null;
}

/** 当前条目应使用的过滤列表（优先实时配置，兼容已删除的 generator） */
function getFiltersFor(entry) {
    return resolveGeneratorConfig(entry?.genName)?.filters || entry?.filters || [];
}

/** 当前选中的条目 / 版本 */
function getCurrentEntry() {
    return entries.find(e => e.key === selectedKey) || null;
}

function getCurrentVersion() {
    const entry = getCurrentEntry();
    return entry ? entry.versions[entry.index] || null : null;
}

/**
 * 当前生成内容的存储 key 在配置里找不到同名项时，显示「重新映射」条：
 * 允许把历史数据迁移到某个已配置的 generator 名下（跨全部楼层）。
 */
function renderRemapBar(entry) {
    if (!panelDoc) return;
    const bar = panelDoc.getElementById('ccore-remap');
    const label = panelDoc.getElementById('ccore-remap-label');
    const select = panelDoc.getElementById('ccore-remap-target');
    if (!bar || !label || !select) return;

    if (!entry || resolveGeneratorConfig(entry.genName)) {
        bar.hidden = true;
        return;
    }

    bar.hidden = false;
    label.textContent = `未匹配配置：${entry.genName} →`;

    const previous = select.value;
    select.innerHTML = '';
    for (const g of configManager.getGenerators(true)) {
        if (g.name === entry.genName) continue;
        const opt = document.createElement('option');
        opt.value = g.name;
        opt.textContent = `${g.displayName || g.name}（${g.name}）`;
        select.appendChild(opt);
    }
    if (previous) select.value = previous;
    select.dataset.from = entry.genName;
    select.dataset.mesId = String(entry.mesId);
}

/** 执行重新映射：旧 key → 选中 generator 的 name，跨楼层迁移后刷新面板 */
function doRemap() {
    if (!panelDoc) return;
    const select = panelDoc.getElementById('ccore-remap-target');
    const from = select?.dataset.from;
    const mesId = Number(select?.dataset.mesId);
    const to = select?.value;
    if (!from || !to) {
        showToast('没有可映射的目标 generator', 'error');
        return;
    }
    if (!window.confirm(`把「${from}」在全部楼层的生成内容迁移到「${to}」？\n目标已有数据时会合并，不覆盖已有内容。`)) {
        return;
    }

    try {
        const { floors, merged } = renameGeneratorKey(from, to);
        if (Number.isFinite(mesId)) selectedKey = `${mesId}::${to}`;
        refresh();
        showToast(`已迁移 ${floors} 个楼层${merged ? `（其中 ${merged} 个合并）` : ''}`, 'success');
    } catch (e) {
        errorLog('[GenContentBrowser] 重新映射失败', e);
        showToast(`重新映射失败：${e.message}`, 'error');
    }
}

/** 测试区提示前缀（当前 generator + 过滤条数） */
function getFilterTestPrefix() {
    const entry = getCurrentEntry();
    const configCount = getFiltersFor(entry).length;
    // 找不到同名配置时明确提示，便于发现「存储 key 与配置 name 不一致」
    const missing = entry && !resolveGeneratorConfig(entry.genName);
    return entry
        ? `当前 generator「${entry.genName}」配置 ${configCount} 条过滤${missing ? '（配置里没有同名项）' : ''}`
        : `当前 generator 配置 ${configCount} 条过滤`;
}

/** 统计命中次数（非全局时临时补 g，只用于统计，不影响替换语义） */
function countMatches(text, re) {
    if (!text) return 0;
    const countFlags = re.flags.includes('g') ? re.flags : re.flags + 'g';
    return (text.match(new RegExp(re.source, countFlags)) || []).length;
}

/** 结果预览上限：超大整页文档避免纯文本预览卡顿 */
const FILTER_TEST_PREVIEW_LIMIT = 20000;

/**
 * 显示/隐藏过滤测试区。打开时用当前版本原文填充测试文本，
 * 并把当前 generator 的第一条过滤配置带出来，方便直接改。
 * 不自动执行：大文本 + 复杂正则会阻塞主线程，交给用户点「测试」。
 */
function setFilterTestVisible(visible) {
    if (!panelDoc) return;
    filterTestOpen = !!visible;

    const box = panelDoc.getElementById('ccore-filter-test');
    const btn = panelDoc.getElementById('ccore-filter-test-btn');
    if (box) box.hidden = !filterTestOpen;
    if (btn) btn.classList.toggle('active', filterTestOpen);
    if (!filterTestOpen) return;

    const entry = getCurrentEntry();
    const version = getCurrentVersion();
    const textEl = panelDoc.getElementById('ccore-ft-text');
    if (textEl && version) textEl.value = version.text;

    const first = getFiltersFor(entry)[0];
    const patternEl = panelDoc.getElementById('ccore-ft-pattern');
    const flagsEl = panelDoc.getElementById('ccore-ft-flags');
    const replEl = panelDoc.getElementById('ccore-ft-replacement');
    if (first && patternEl && !patternEl.value.trim()) {
        patternEl.value = first.pattern || '';
        if (flagsEl) flagsEl.value = first.flags || '';
        if (replEl) replEl.value = first.replacement || '';
    }

    resetFilterTestResult();
}

/** 清空测试结果，提示等待手动执行 */
function resetFilterTestResult() {
    if (!panelDoc) return;
    const resultEl = panelDoc.getElementById('ccore-ft-result');
    const hintEl = panelDoc.getElementById('ccore-ft-hint');
    if (resultEl) resultEl.textContent = '';
    if (hintEl) hintEl.textContent = `${getFilterTestPrefix()} · 点击「测试」运行`;
}

/**
 * 按当前输入跑一次过滤并展示结果（只读预览，不改动原文）。
 * 勾选「按正式流程」时与阅读区一致：先识别整页 HTML，
 * doc 段原样保留，只过滤文档前后的文字。
 */
function runFilterTest() {
    const doc = panelDoc;
    if (!doc) return;

    const pattern = doc.getElementById('ccore-ft-pattern')?.value || '';
    const flags = doc.getElementById('ccore-ft-flags')?.value || '';
    const replacement = doc.getElementById('ccore-ft-replacement')?.value || '';
    const text = doc.getElementById('ccore-ft-text')?.value || '';
    const pipeline = doc.getElementById('ccore-ft-pipeline')?.checked !== false;
    const resultEl = doc.getElementById('ccore-ft-result');
    const hintEl = doc.getElementById('ccore-ft-hint');
    if (!resultEl) return;

    const prefix = getFilterTestPrefix();

    if (!pattern.trim()) {
        resultEl.textContent = '';
        if (hintEl) hintEl.textContent = prefix;
        return;
    }

    let re;
    try {
        re = toRegExp(pattern, flags);
    } catch (e) {
        resultEl.textContent = `正则无效：${e.message}`;
        if (hintEl) hintEl.textContent = prefix;
        return;
    }
    if (!re) return;

    const filter = { pattern, flags, replacement };
    const started = performance.now();
    let branch = '';
    let count = 0;
    let result = '';

    try {
        if (pipeline) {
            const split = splitHtmlDocument(text);
            if (split) {
                branch = `识别为整页 HTML（before ${split.before.length} / doc ${split.doc.length} / after ${split.after.length}），doc 不过滤`;
                count = countMatches(split.before, re) + countMatches(split.after, re);
                result = applyFilters(split.before, [filter]) + split.doc + applyFilters(split.after, [filter]);
            } else {
                branch = '未识别为整页 HTML，整段过滤';
                count = countMatches(text, re);
                result = applyFilters(text, [filter]);
            }
        } else {
            branch = '不识别 HTML，整段过滤';
            count = countMatches(text, re);
            result = applyFilters(text, [filter]);
        }
    } catch (e) {
        resultEl.textContent = `测试失败：${e.message}`;
        return;
    }

    const cost = performance.now() - started;
    const truncated = result.length > FILTER_TEST_PREVIEW_LIMIT;
    resultEl.textContent = truncated
        ? `${result.slice(0, FILTER_TEST_PREVIEW_LIMIT)}\n…（预览已截断，完整输出 ${result.length} 字符）`
        : result;
    if (hintEl) {
        hintEl.textContent = `${prefix} · ${branch} · 命中 ${count} 处 · 耗时 ${cost.toFixed(1)}ms`;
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

    renderRemapBar(entry);
    if (genEl) genEl.textContent = entry.displayName;
    if (metaEl) metaEl.textContent = `#${entry.mesId}`;
    if (verLabel) verLabel.textContent = `${entry.index + 1}/${total}`;
    if (prevBtn) prevBtn.disabled = entry.index <= 0;
    if (nextBtn) nextBtn.disabled = entry.index >= total - 1;
    if (jumpBtn) jumpBtn.onclick = () => jumpToFloor(entry.mesId);

    body.innerHTML = `<div class="ccore-article">${renderContent(version.text, getFiltersFor(entry))}</div>`;
    body.scrollTop = 0;

    // 测试区打开时，切换条目/版本后同步测试文本（不自动执行，避免大文本卡顿）
    if (filterTestOpen) {
        const textEl = panelDoc.getElementById('ccore-ft-text');
        if (textEl) textEl.value = version.text;
        resetFilterTestResult();
    }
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
        const remapBar = panelDoc.getElementById('ccore-remap');
        if (remapBar) remapBar.hidden = true;
        if (filterTestOpen) setFilterTestVisible(false);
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

    doc.getElementById('ccore-remap-btn')?.addEventListener('click', () => doRemap());
    doc.getElementById('ccore-filter-test-btn')?.addEventListener('click', () => setFilterTestVisible(!filterTestOpen));
    doc.getElementById('ccore-ft-run')?.addEventListener('click', () => runFilterTest());
    // 在任一输入框里按 Ctrl/⌘+Enter 直接测试
    for (const id of ['ccore-ft-pattern', 'ccore-ft-flags', 'ccore-ft-replacement', 'ccore-ft-text']) {
        doc.getElementById(id)?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                runFilterTest();
            }
        });
    }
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
            // 重新打开时，测试区按上次的开合状态恢复
            setFilterTestVisible(filterTestOpen);
        },
    });
}

// 供 EntryButton 等通过 window 调用（与 openGenerationRecords 同构）
if (typeof window !== 'undefined') {
    window.openGeneratorContentBrowser = openGeneratorContentBrowser;
}
