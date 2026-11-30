// GeneratorSettings.js
// 生成内容配置编辑器（合并自 generator-editor，现作为 module-editor 的导航视图「生成内容」）。
// 数据经 configManager.getGeneratorConfig() / setGeneratorConfig / saveGeneratorConfigNow 存取。
// 生成配置的保存与 module 配置**完全分离**：本视图自带「保存」按钮，独立校验/落盘，
// 不触碰 ModuleEditor 的模块保存流程（saveAll / checkForChanges / header-save-btn）。

import configManager from '../../singleton/configManager.js';
import { showToast } from '../../shared/Toast.js';
import { IframeDialog, confirmWithDialog } from '../../shared/IframeDialog.js';
import { infoLog, errorLog } from '../../utils/logger.js';
import { generateGeneratorChangesSummary } from './ChangesSummary.js';
import { renderAsyncSettings } from './AsyncSettings.js';
import { translate } from '../../../../../../i18n.js';

let doc = null;
let currentGenerators = [];
let selectedGenId = null;
let savedGeneratorsJson = ''; // 保存后的 JSON 字符串（用于 hasChanges 检测）
let genSearchTerm = ''; // 左侧列表搜索关键词（仅过滤列表显示，不影响数据）
// 提示词列表的展开态（下标集合）。默认空 = 全部折叠，只显示条目名；切 generator 时清空。
const expandedPromptIdx = new Set();
// 提示词列表分页：每页条数 + 当前页（0 起）；切 generator 时回到第一页。
const PROMPTS_PAGE_SIZE = 20;
let promptPage = 0;
// 上一次渲染详情区的 generator id（用于判断是否切换了 generator）
let lastDetailGenId = null;
// 详情页当前分栏：内容配置 / 异步配置
let activeGenDetailTab = 'gen-tab-content';

/**
 * 初始化「生成内容」视图。由 ModuleEditor.initModuleEditor 调用。
 * @param {Document} iframeDocument iframe 的文档对象
 */
export function initGeneratorSettings(iframeDocument) {
    doc = iframeDocument;

    // 加载数据（深拷贝避免直接修改引用）
    const config = configManager.getGeneratorConfig();
    currentGenerators = JSON.parse(JSON.stringify(config.generators || []));
    savedGeneratorsJson = JSON.stringify(currentGenerators);
    selectedGenId = currentGenerators.length > 0 ? currentGenerators[0].id : null;

    // 渲染
    renderGeneratorList();
    renderGeneratorDetail();

    // 绑定新增按钮
    const addBtn = doc.getElementById('btn-add-generator');
    if (addBtn) {
        addBtn.addEventListener('click', addGenerator);
    }

    // 绑定左侧搜索框（仅过滤列表；清空即恢复全部）
    const searchInput = doc.getElementById('gen-search');
    if (searchInput) {
        searchInput.addEventListener('input', () => {
            genSearchTerm = (searchInput.value || '').trim().toLowerCase();
            renderGeneratorList();
        });
    }

    // 绑定顶栏独立「保存」按钮（仅生成内容 tab 显示；不触碰 module 保存）。
    // 顶栏按钮常驻 DOM，仅在 init 绑定一次即可（detail 重渲不会重建它）。
    const headerSaveBtn = doc.getElementById('header-gen-save-btn');
    if (headerSaveBtn) {
        headerSaveBtn.addEventListener('click', onSaveClick);
    }

    checkForChanges();
}

/**
 * 检测变更，更新生成内容顶栏「保存」按钮状态（独立于 module 保存按钮）。
 */
function checkForChanges() {
    // ⚠️ 先把手头表单内容写回 currentGenerators，否则改动检测不到（保存按钮将一直为灰）
    collectCurrentDetail();
    // 名称是列表项标签的来源，改完即时同步（避免必须重渲列表才看到新名字）
    syncSelectedListItem();
    const saveBtn = doc.getElementById('header-gen-save-btn');
    if (!saveBtn) return;
    const hasChanges = JSON.stringify(currentGenerators) !== savedGeneratorsJson;
    saveBtn.disabled = !hasChanges;
    if (hasChanges) {
        saveBtn.classList.remove('btn-secondary');
        saveBtn.classList.add('btn-primary');
    } else {
        saveBtn.classList.remove('btn-primary');
        saveBtn.classList.add('btn-secondary');
    }
}

/**
 * 渲染左侧列表（复用 module-list-item / module-item-content / toggle-switch class）
 * 搜索词只过滤显示，不改变 currentGenerators 与其顺序。
 */
function renderGeneratorList() {
    const listEl = doc.getElementById('gen-list');
    if (!listEl) return;
    listEl.innerHTML = '';

    const visible = genSearchTerm
        ? currentGenerators.filter(gen => `${gen.displayName || ''} ${gen.name || ''}`.toLowerCase().includes(genSearchTerm))
        : currentGenerators;

    if (visible.length === 0) {
        listEl.innerHTML = `<div style="padding: 10px; text-align: center; color: var(--text-secondary); font-size: 12px;">${escapeHtml(translate('ccore_gen_empty'))}</div>`;
        return;
    }

    visible.forEach(gen => {
        const item = doc.createElement('div');
        item.className = 'module-list-item gen-list-item';
        if (gen.id === selectedGenId) item.classList.add('active');
        if (gen.enabled === false) item.classList.add('disabled');
        item.dataset.genId = gen.id;

        item.innerHTML = `
            <div class="module-item-content">
                <div class="module-item-header">
                    <span class="module-item-name gen-item-name">${escapeHtml(gen.displayName || gen.name || translate('ccore_gen_msg_new'))}</span>
                    <small class="gen-item-id" style="opacity: 0.5; font-size: 0.8em;">#${escapeHtml(gen.name || '')}</small>
                </div>
            </div>
            <div class="module-item-actions">
                <label class="toggle-switch" title="${escapeHtml(translate('ccore_title_toggle_enabled'))}">
                    <input type="checkbox" class="gen-enable-toggle" ${gen.enabled !== false ? 'checked' : ''}>
                    <span class="slider round"></span>
                </label>
            </div>
        `;

        // 点击选中
        item.addEventListener('click', () => {
            collectCurrentDetail();
            selectedGenId = gen.id;
            renderGeneratorList();
            renderGeneratorDetail();
            // 移动端适配：点击后切换到详情视图
            if (window.innerWidth <= 768) {
                doc.body.classList.add('mobile-view-detail-module');
            }
        });

        // 绑定启用/禁用开关事件
        const toggle = item.querySelector('.gen-enable-toggle');
        toggle.addEventListener('click', (e) => {
            gen.enabled = e.target.checked;
            if (gen.enabled === false) item.classList.add('disabled');
            else item.classList.remove('disabled');
            checkForChanges();
        });

        // 阻止开关容器的点击冒泡，防止触发列表项选中
        const actions = item.querySelector('.module-item-actions');
        if (actions) {
            actions.addEventListener('click', (e) => e.stopPropagation());
        }

        listEl.appendChild(item);
    });
}

/**
 * 渲染右侧详情（复用 settings-container / detail-tabs / form-grid / form-group class）
 */
function renderGeneratorDetail() {
    const detailEl = doc.getElementById('gen-detail');
    if (!detailEl) return;

    const gen = currentGenerators.find(g => g.id === selectedGenId);
    if (!gen) {
        detailEl.innerHTML = `<div style="text-align: center; margin-top: 50px; color: var(--text-muted);"><p>${escapeHtml(translate('ccore_gen_select_prompt'))}</p><p>${escapeHtml(translate('ccore_gen_or_create'))}</p></div>`;
        return;
    }

    const displayName = gen.displayName || gen.name || translate('ccore_gen_msg_new');
    // 切到另一个 generator 时清空提示词展开态（下标是相对的，跨 generator 复用会错位）
    if (lastDetailGenId !== gen.id) {
        expandedPromptIdx.clear();
        promptPage = 0;
        lastDetailGenId = gen.id;
    }
    // 提示词模式：兼容旧值 'select'（当时没有多选面板，实际行为就是全部合并）
    const promptMode = (gen.promptMode === 'all' || gen.promptMode === 'select') ? 'all'
        : (gen.promptMode === 'fixed' ? 'fixed' : 'random');
    detailEl.innerHTML = `
        <div class="settings-container module-detail-view">
            <div class="detail-tabs">
                <div class="sticky-title-group">
                    <button id="btn-back-to-list" class="mobile-only btn-back-icon" title="${escapeHtml(translate('ccore_title_back_to_list'))}">❮</button>
                    <span class="sticky-module-name" title="${escapeHtml(displayName)}">${escapeHtml(displayName)}</span>
                    <button id="btn-delete-gen" class="btn-delete-small" title="${escapeHtml(translate('ccore_gen_title_delete'))}">🗑️</button>
                </div>
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-content' ? 'active' : ''}" data-target="gen-tab-content">${escapeHtml(translate('ccore_gen_tab_content'))}</div>
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-regex' ? 'active' : ''}" data-target="gen-tab-regex">${escapeHtml(translate('ccore_gen_tab_regex'))}</div>
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-async' ? 'active' : ''}" data-target="gen-tab-async">${escapeHtml(translate('ccore_gen_tab_async'))}</div>
            </div>
            <div id="gen-tab-content" class="detail-tab-panel ${activeGenDetailTab === 'gen-tab-content' ? 'active' : ''}">
            <div class="form-grid">
                <div class="form-section-title">${escapeHtml(translate('ccore_gen_title_basic'))}</div>

                <div class="form-group">
                    <label>${escapeHtml(translate('ccore_gen_label_name'))}</label>
                    <input type="text" id="gen-name" value="${escapeHtml(gen.name || '')}" placeholder="side_scene">
                </div>
                <div class="form-group">
                    <label>${escapeHtml(translate('ccore_label_display_name'))}</label>
                    <input type="text" id="gen-display-name" value="${escapeHtml(gen.displayName || '')}" placeholder="${escapeHtml(translate('ccore_gen_msg_new'))}">
                </div>

                <div class="form-group">
                    <label>${escapeHtml(translate('ccore_gen_label_prompt_mode'))}</label>
                    <select id="gen-prompt-mode">
                        <option value="random" ${promptMode === 'random' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_option_random'))}</option>
                        <option value="all" ${promptMode === 'all' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_option_all'))}</option>
                        <option value="fixed" ${promptMode === 'fixed' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_option_fixed'))}</option>
                    </select>
                </div>
            </div>
            <!-- 前置 / 后置提示词：独立一组，与下方提示词列表分开 -->
            <div class="prompts-section">
                <h3><span>${escapeHtml(translate('ccore_gen_title_wrappers'))}</span></h3>
                <div class="form-group">
                    <label>${escapeHtml(translate('ccore_gen_label_prefix_prompt'))}</label>
                    <textarea id="gen-prefix-prompt" rows="3" placeholder="${escapeHtml(translate('ccore_gen_prefix_prompt_ph'))}">${escapeHtml(gen.prefixPrompt || '')}</textarea>
                </div>
                <div class="form-group">
                    <label>${escapeHtml(translate('ccore_gen_label_suffix_prompt'))}</label>
                    <textarea id="gen-suffix-prompt" rows="3" placeholder="${escapeHtml(translate('ccore_gen_suffix_prompt_ph'))}">${escapeHtml(gen.suffixPrompt || '')}</textarea>
                </div>
            </div>
            <div class="prompts-section">
                <h3>
                    <span>${escapeHtml(translate('ccore_gen_title_prompts'))} (<span id="prompts-count">${(gen.prompts || []).length}</span>)</span>
                </h3>
                <div class="btn-add-prompt" id="btn-add-prompt">${escapeHtml(translate('ccore_gen_btn_add_prompt'))}</div>
                <div id="prompts-container"></div>
            </div>
            <div class="spacer-bottom"></div>
            </div>
            <!-- 正则（仅影响展示清洗，不改落库原文） -->
            <div id="gen-tab-regex" class="detail-tab-panel ${activeGenDetailTab === 'gen-tab-regex' ? 'active' : ''}">
                <div class="form-grid">
                    <div class="form-section-title">${escapeHtml(translate('ccore_gen_title_filters'))}</div>
                    <div class="prompts-hint form-full-width">${escapeHtml(translate('ccore_gen_regex_hint'))}</div>
                    <div id="gen-filters-container" class="form-full-width"></div>
                    <div class="btn-add-prompt form-full-width" id="btn-add-filter">${escapeHtml(translate('ccore_gen_btn_add_filter'))}</div>
                </div>
            </div>
            <!-- 异步配置（每个生成内容一套，随本页保存一起提交） -->
            <div id="gen-tab-async" class="detail-tab-panel ${activeGenDetailTab === 'gen-tab-async' ? 'active' : ''}"></div>
        </div>
    `;

    renderPrompts(gen);
    renderFilterList(gen);

    // 「设为当前条目」的单选只在「指定条目」模式下生效，非该模式时把单选淡出，避免"勾了却没用"的误解
    const modeEl = doc.getElementById('gen-prompt-mode');
    const syncPromptModeUi = () => {
        const wrap = doc.getElementById('prompts-container');
        if (wrap && modeEl) wrap.classList.toggle('prompts-not-fixed', modeEl.value !== 'fixed');
    };
    if (modeEl) {
        modeEl.addEventListener('change', syncPromptModeUi);
        syncPromptModeUi();
    }

    // 绑定详情区输入事件 → checkForChanges
    detailEl.querySelectorAll('input, select, textarea').forEach(el => {
        el.addEventListener('input', checkForChanges);
        el.addEventListener('change', checkForChanges);
    });

    const addPromptBtn = doc.getElementById('btn-add-prompt');
    if (addPromptBtn) {
        addPromptBtn.addEventListener('click', addPrompt);
    }

    const addFilterBtn = doc.getElementById('btn-add-filter');
    if (addFilterBtn) {
        addFilterBtn.addEventListener('click', addFilter);
    }

    const deleteGenBtn = doc.getElementById('btn-delete-gen');
    if (deleteGenBtn) {
        deleteGenBtn.addEventListener('click', () => deleteGenerator(gen.id));
    }

    // 移动端返回按钮
    const backBtn = doc.getElementById('btn-back-to-list');
    if (backBtn) {
        backBtn.addEventListener('click', () => {
            doc.body.classList.remove('mobile-view-detail-module');
        });
    }

    // 详情页分栏：内容配置 / 异步配置
    detailEl.querySelectorAll('.detail-tab-item').forEach(tab => {
        tab.addEventListener('click', () => {
            activeGenDetailTab = tab.dataset.target;
            detailEl.querySelectorAll('.detail-tab-item').forEach(t => t.classList.toggle('active', t === tab));
            detailEl.querySelectorAll('.detail-tab-panel').forEach(p => p.classList.toggle('active', p.id === activeGenDetailTab));
        });
    });

    // 异步配置表单（放在内容配置事件绑定之后，避免重复绑定）
    if (!gen.async || typeof gen.async !== 'object') gen.async = {};
    renderAsyncSettings(doc, {
        containerId: 'gen-tab-async',
        prefix: 'genasync',
        mode: 'generator',
        config: gen.async,
        onChange: checkForChanges,
    });
}

/**
 * 提示词字数标签（折叠态也能看出这条有多长）
 * @param {string} content
 * @returns {string}
 */
function promptCharsLabel(content) {
    return translate('ccore_gen_prompt_chars').replace('{{count}}', String(String(content || '').length));
}

/**
 * 构建分页条（列表上下各一条，长列表翻页时不必来回滚动）。
 * 结构：« / ‹ / 页码按钮（含省略号）/ › / »，纯符号，文案放 title。
 * 样式为 editor-shell.css 的通用 .cc-pager 组件。
 * @param {object} gen 当前生成内容
 * @param {number} totalPages 总页数
 * @returns {HTMLElement}
 */
function buildPromptsPager(gen, totalPages) {
    const pager = doc.createElement('div');
    pager.className = 'cc-pager';

    const navBtn = (page, symbol, titleKey, disabled) =>
        `<button type="button" class="cc-pager-btn" data-page="${page}" title="${escapeHtml(translate(titleKey))}" ${disabled ? 'disabled' : ''}>${symbol}</button>`;

    const nums = buildPagerPageList(totalPages).map(p => p === '...'
        ? '<span class="cc-pager-ellipsis">…</span>'
        : `<button type="button" class="cc-pager-num${p === promptPage ? ' active' : ''}" data-page="${p}">${p + 1}</button>`
    ).join('');

    pager.innerHTML = `
        ${navBtn(0, '«', 'ccore_gen_page_first', promptPage <= 0)}
        ${navBtn(promptPage - 1, '‹', 'ccore_gen_page_prev', promptPage <= 0)}
        ${nums}
        ${navBtn(promptPage + 1, '›', 'ccore_gen_page_next', promptPage >= totalPages - 1)}
        ${navBtn(totalPages - 1, '»', 'ccore_gen_page_last', promptPage >= totalPages - 1)}
    `;

    pager.addEventListener('click', (e) => {
        const el = e.target.closest('[data-page]');
        if (!el || el.disabled) return;
        gotoPromptPage(gen, Number(el.dataset.page));
    });
    return pager;
}

/**
 * 计算页码按钮序列（0 起），过长时用 '...' 省略中间页。
 * @param {number} totalPages
 * @returns {Array<number|string>}
 */
function buildPagerPageList(totalPages) {
    if (totalPages <= 7) {
        return Array.from({ length: totalPages }, (_, i) => i);
    }
    const cur = promptPage;
    let start = Math.max(1, cur - 1);
    let end = Math.min(totalPages - 2, cur + 1);
    if (cur <= 2) {
        start = 1;
        end = 4;
    } else if (cur >= totalPages - 3) {
        start = totalPages - 5;
        end = totalPages - 2;
    }
    const list = [0];
    if (start > 1) list.push('...');
    for (let i = start; i <= end; i++) list.push(i);
    if (end < totalPages - 2) list.push('...');
    list.push(totalPages - 1);
    return list;
}

/** 切页并回到列表顶部（否则重渲后视口会停在底部） */
function gotoPromptPage(gen, page) {
    if (page === promptPage) return;
    promptPage = page;
    renderPrompts(gen);
    doc.getElementById('prompts-container')?.querySelector('.prompt-item')?.scrollIntoView({ block: 'nearest' });
}

/**
 * 渲染 prompts 列表。
 * 默认折叠：每行只显示「设为当前条目的单选 + 条目名 + 字数 + 展开箭头 + 删除」，点箭头才出 textarea。
 * ⚠️ 折叠时 textarea 不在 DOM 里，因此正文以 gen.prompts 为准：输入事件直接回写数组，
 *    collectCurrentDetail 也不能再按 DOM 重建数组（否则会清空未展开条目的内容）。
 */
function renderPrompts(gen) {
    const container = doc.getElementById('prompts-container');
    if (!container) return;
    container.innerHTML = '';

    const prompts = Array.isArray(gen.prompts) ? gen.prompts : [];
    // 标题里的条数同步刷新（增删条目后详情区不重渲，只重渲本列表）
    const countEl = doc.getElementById('prompts-count');
    if (countEl) countEl.textContent = String(prompts.length);
    if (prompts.length === 0) {
        container.innerHTML = `<div style="color:var(--text-muted);font-size:12px;padding:5px;">${escapeHtml(translate('ccore_gen_no_prompts'))}</div>`;
        return;
    }

    const totalPages = Math.max(1, Math.ceil(prompts.length / PROMPTS_PAGE_SIZE));
    // 删除条目 / 外部改动可能让当前页越界，这里夹紧
    promptPage = Math.min(Math.max(promptPage, 0), totalPages - 1);
    const start = promptPage * PROMPTS_PAGE_SIZE;
    const end = Math.min(start + PROMPTS_PAGE_SIZE, prompts.length);

    const activeIdx = Math.min(Math.max(Number(gen.activePromptIndex) || 0, 0), prompts.length - 1);

    if (totalPages > 1) container.appendChild(buildPromptsPager(gen, totalPages));

    for (let index = start; index < end; index++) {
        const prompt = prompts[index];
        const expanded = expandedPromptIdx.has(index);
        const item = doc.createElement('div');
        item.className = 'prompt-item' + (expanded ? ' is-expanded' : '');
        item.dataset.promptIndex = index;
        item.innerHTML = `
            <div class="prompt-header">
                <input type="radio" class="prompt-active-radio" name="gen-active-prompt" data-prompt-index="${index}" ${index === activeIdx ? 'checked' : ''} title="${escapeHtml(translate('ccore_gen_active_entry'))}">
                <input type="text" class="prompt-label-input" value="${escapeHtml(prompt.label || '')}" placeholder="${escapeHtml(translate('ccore_gen_prompt_label_placeholder'))}" data-prompt-index="${index}" data-field="label">
                <span class="prompt-meta">${escapeHtml(promptCharsLabel(prompt.content))}</span>
                <button type="button" class="prompt-toggle" data-prompt-index="${index}" title="${escapeHtml(translate('ccore_gen_prompt_toggle'))}">${expanded ? '▾' : '▸'}</button>
                <div class="btn-delete-prompt" data-prompt-index="${index}">${escapeHtml(translate('ccore_gen_title_delete'))}</div>
            </div>
            ${expanded ? `<textarea class="prompt-content-input" data-prompt-index="${index}" data-field="content" placeholder="${escapeHtml(translate('ccore_gen_prompt_content_placeholder'))}">${escapeHtml(prompt.content || '')}</textarea>` : ''}
        `;
        container.appendChild(item);
    }

    if (totalPages > 1) container.appendChild(buildPromptsPager(gen, totalPages));

    // 条目名：实时回写数组
    container.querySelectorAll('.prompt-label-input').forEach(el => {
        el.addEventListener('input', (e) => {
            const idx = Number(e.target.dataset.promptIndex);
            if (gen.prompts[idx]) gen.prompts[idx].label = e.target.value;
            checkForChanges();
        });
    });

    // 正文：实时回写数组 + 就地刷新字数
    container.querySelectorAll('.prompt-content-input').forEach(el => {
        el.addEventListener('input', (e) => {
            const idx = Number(e.target.dataset.promptIndex);
            if (!gen.prompts[idx]) return;
            gen.prompts[idx].content = e.target.value;
            const meta = e.target.closest('.prompt-item')?.querySelector('.prompt-meta');
            if (meta) meta.textContent = promptCharsLabel(e.target.value);
            checkForChanges();
        });
    });

    // 「设为当前条目」（互斥）：勾选即切到「指定条目」模式，否则勾了不生效会让人困惑
    container.querySelectorAll('.prompt-active-radio').forEach(el => {
        el.addEventListener('change', (e) => {
            gen.activePromptIndex = Number(e.target.dataset.promptIndex) || 0;
            if (gen.promptMode !== 'fixed') {
                gen.promptMode = 'fixed';
                const modeEl = doc.getElementById('gen-prompt-mode');
                if (modeEl) modeEl.value = 'fixed';
                // 程序化改 select 不会触发 change，这里手动解除淡出
                container.classList.remove('prompts-not-fixed');
            }
            checkForChanges();
        });
    });

    // 展开/折叠
    container.querySelectorAll('.prompt-toggle').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const idx = Number(e.currentTarget.dataset.promptIndex);
            if (expandedPromptIdx.has(idx)) expandedPromptIdx.delete(idx);
            else expandedPromptIdx.add(idx);
            renderPrompts(gen);
        });
    });

    container.querySelectorAll('.btn-delete-prompt').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const idx = parseInt(e.currentTarget.dataset.promptIndex, 10);
            deletePrompt(idx);
        });
    });
}

/**
 * 渲染过滤正则列表（每条 pattern + flags + replacement）
 */
function renderFilterList(gen) {
    const container = doc.getElementById('gen-filters-container');
    if (!container) return;
    const filters = gen.filters || [];
    if (filters.length === 0) {
        container.innerHTML = `<div class="empty-hint">${escapeHtml(translate('ccore_gen_no_filters'))}</div>`;
    } else {
        container.innerHTML = filters.map((f, index) => `
            <div class="gen-filter-row" data-filter-idx="${index}">
                <div class="gen-filter-fields">
                    <input type="text" class="gen-filter-pattern" value="${escapeHtml(f.pattern || '')}" placeholder="${escapeHtml(translate('ccore_gen_filter_pattern_ph'))}">
                    <input type="text" class="gen-filter-flags" value="${escapeHtml(f.flags || '')}" placeholder="${escapeHtml(translate('ccore_gen_filter_flags_ph'))}">
                    <button class="btn-secondary gen-filter-del" data-filter-idx="${index}">✕</button>
                </div>
                <textarea class="gen-filter-replacement" rows="2" placeholder="${escapeHtml(translate('ccore_gen_filter_replacement_ph'))}">${escapeHtml(f.replacement || '')}</textarea>
            </div>
        `).join('');
    }

    // 过滤行会随「新增过滤」局部重渲，故监听必须在这里绑定（detail 初次渲染时的统一绑定覆盖不到新行）
    container.querySelectorAll('.gen-filter-pattern, .gen-filter-flags, .gen-filter-replacement').forEach(el => {
        el.addEventListener('input', checkForChanges);
        el.addEventListener('change', checkForChanges);
    });

    container.querySelectorAll('.gen-filter-del').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const idx = parseInt(e.target.dataset.filterIdx, 10);
            deleteFilter(idx);
        });
    });
}

/**
 * 把选中项的 displayName/name 同步到左侧列表项标签（不重渲列表，避免打断输入）。
 */
function syncSelectedListItem() {
    const gen = currentGenerators.find(g => g.id === selectedGenId);
    if (!gen) return;
    const item = doc.querySelector(`#gen-list .gen-list-item[data-gen-id="${gen.id}"]`);
    if (!item) return;
    const nameEl = item.querySelector('.gen-item-name');
    const idEl = item.querySelector('.gen-item-id');
    if (nameEl) nameEl.textContent = gen.displayName || gen.name || translate('ccore_gen_msg_new');
    if (idEl) idEl.textContent = `#${gen.name || ''}`;
}

/**
 * 从当前详情表单收集数据到 currentGenerators。
 * 注意：启用状态由左侧列表 toggle-switch 管理，不在详情区收集。
 */
function collectCurrentDetail() {
    const gen = currentGenerators.find(g => g.id === selectedGenId);
    if (!gen) return;

    const nameEl = doc.getElementById('gen-name');
    const displayNameEl = doc.getElementById('gen-display-name');
    const promptModeEl = doc.getElementById('gen-prompt-mode');
    const customStylesEl = doc.getElementById('gen-custom-styles');
    const multiStylesEl = doc.getElementById('gen-multi-styles');
    const prefixPromptEl = doc.getElementById('gen-prefix-prompt');
    const suffixPromptEl = doc.getElementById('gen-suffix-prompt');

    if (nameEl) gen.name = nameEl.value.trim();
    if (displayNameEl) gen.displayName = displayNameEl.value.trim();
    if (promptModeEl) gen.promptMode = promptModeEl.value;
    if (customStylesEl) gen.customStyles = customStylesEl.value;
    if (multiStylesEl) gen.multiContainerStyles = multiStylesEl.value;
    if (prefixPromptEl) gen.prefixPrompt = prefixPromptEl.value;
    if (suffixPromptEl) gen.suffixPrompt = suffixPromptEl.value;

    // 提示词：列表默认折叠，未展开的条目在 DOM 里没有 textarea → 不能用 DOM 重建数组，
    // 只对仍然存在的控件做一次兜底同步（正常输入已由 input 事件实时回写）。
    const prompts = Array.isArray(gen.prompts) ? gen.prompts : (gen.prompts = []);
    prompts.forEach((p, i) => {
        const labelEl = doc.querySelector(`.prompt-label-input[data-prompt-index="${i}"]`);
        const contentEl = doc.querySelector(`.prompt-content-input[data-prompt-index="${i}"]`);
        if (labelEl) p.label = labelEl.value;
        if (contentEl) p.content = contentEl.value;
    });
    const activeRadio = doc.querySelector('.prompt-active-radio:checked');
    if (activeRadio) gen.activePromptIndex = Number(activeRadio.dataset.promptIndex) || 0;

    const patternInputs = doc.querySelectorAll('.gen-filter-pattern');
    const flagsInputs = doc.querySelectorAll('.gen-filter-flags');
    const replacementInputs = doc.querySelectorAll('.gen-filter-replacement');
    gen.filters = [];
    for (let i = 0; i < patternInputs.length; i++) {
        const pattern = (patternInputs[i].value || '').trim();
        if (!pattern) continue;
        gen.filters.push({
            pattern,
            flags: (flagsInputs[i].value || '').trim(),
            replacement: replacementInputs[i] ? replacementInputs[i].value : '',
        });
    }
}

/**
 * 新增过滤正则
 */
function addFilter() {
    const gen = currentGenerators.find(g => g.id === selectedGenId);
    if (!gen) return;
    collectCurrentDetail();
    gen.filters = gen.filters || [];
    gen.filters.push({ pattern: '', flags: '', replacement: '' });
    renderFilterList(gen);
    checkForChanges();
}

/**
 * 删除过滤正则
 */
function deleteFilter(index) {
    const gen = currentGenerators.find(g => g.id === selectedGenId);
    if (!gen) return;
    collectCurrentDetail();
    if (!gen.filters) return;
    gen.filters.splice(index, 1);
    renderFilterList(gen);
    checkForChanges();
}

/**
 * 新增 generator
 */
function addGenerator() {
    collectCurrentDetail();

    const maxId = currentGenerators.reduce((max, g) => Math.max(max, g.id || 0), 0);
    const newGen = {
        id: maxId + 1,
        name: '',
        displayName: '',
        enabled: true,
        prompts: [],
        prefixPrompt: '',
        suffixPrompt: '',
        promptMode: 'random',
        activePromptIndex: 0,
        async: {},
        customStyles: '',
        multiContainerStyles: '',
        filters: [],
    };
    currentGenerators.push(newGen);
    selectedGenId = newGen.id;

    // 新建项名称为空，可能被当前搜索词过滤掉 → 清空搜索，保证新项可见可编辑
    genSearchTerm = '';
    const searchInput = doc.getElementById('gen-search');
    if (searchInput) searchInput.value = '';

    renderGeneratorList();
    renderGeneratorDetail();
    checkForChanges();
}

/**
 * 删除 generator（统一确认弹窗：取消为重点色、删除为次要色）
 */
async function deleteGenerator(genId) {
    const confirmed = await confirmWithDialog(doc, {
        title: translate('ccore_binding_delete'),
        message: translate('ccore_gen_confirm_delete'),
        confirmText: translate('ccore_btn_confirm'),
        cancelText: translate('ccore_btn_cancel'),
    });
    if (!confirmed) return;
    currentGenerators = currentGenerators.filter(g => g.id !== genId);
    selectedGenId = currentGenerators.length > 0 ? currentGenerators[0].id : null;
    renderGeneratorList();
    renderGeneratorDetail();
    checkForChanges();
    // 移动端：删除后返回列表视图
    doc.body.classList.remove('mobile-view-detail-module');
}

/**
 * 新增 prompt（弹窗填写标签 + 正文，避免长列表末尾跨屏操作）
 */
function addPrompt() {
    collectCurrentDetail();

    const gen = currentGenerators.find(g => g.id === selectedGenId);
    if (!gen) return;

    const dlg = new IframeDialog(doc);
    dlg.open({
        title: translate('ccore_gen_btn_add_prompt').replace(/^\+\s*/, ''),
        content: `
            <div style="display:flex;flex-direction:column;gap:10px;">
                <input type="text" id="dlg-prompt-label" placeholder="${escapeHtml(translate('ccore_gen_prompt_label_placeholder'))}"
                    style="width:100%;box-sizing:border-box;padding:8px;font-size:13px;font-family:inherit;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border-color);border-radius:6px;">
                <textarea id="dlg-prompt-content" rows="8" placeholder="${escapeHtml(translate('ccore_gen_prompt_content_placeholder'))}"
                    style="width:100%;box-sizing:border-box;padding:8px;font-size:13px;font-family:inherit;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border-color);border-radius:6px;resize:vertical;"></textarea>
            </div>
        `,
        buttons: [
            { text: translate('ccore_btn_cancel'), className: 'btn-secondary', onClick: () => dlg.close() },
            {
                text: translate('ccore_btn_confirm'),
                className: 'btn-primary',
                onClick: () => {
                    const labelEl = dlg.dialogElement?.querySelector('#dlg-prompt-label');
                    const contentEl = dlg.dialogElement?.querySelector('#dlg-prompt-content');
                    const label = (labelEl?.value || '').trim();
                    const content = (contentEl?.value || '').trim();
                    if (!label && !content) {
                        showToast(translate('ccore_gen_prompt_empty_hint'), 'warning');
                        return;
                    }
                    gen.prompts = gen.prompts || [];
                    const newIndex = gen.prompts.length;
                    gen.prompts.push({ label, content });
                    // 新建的这条默认展开，方便继续调整
                    expandedPromptIdx.add(newIndex);
                    if (!Number.isInteger(gen.activePromptIndex) || gen.activePromptIndex < 0) gen.activePromptIndex = 0;
                    dlg.close();
                    // 新条目在末尾：跳到它所在的页。⚠️ 不能走 gotoPromptPage 的「同页直接 return」——
                    //   新条目落在当前页时那样不会重渲，用户看不到刚加的内容（要切页才出现）。
                    promptPage = Math.floor(newIndex / PROMPTS_PAGE_SIZE);
                    renderPrompts(gen);
                    doc.getElementById('prompts-container')
                        ?.querySelector(`.prompt-item[data-prompt-index="${newIndex}"]`)
                        ?.scrollIntoView({ block: 'nearest' });
                    checkForChanges();
                },
            },
        ],
    });
}

/**
 * 删除 prompt
 */
function deletePrompt(index) {
    collectCurrentDetail();

    const gen = currentGenerators.find(g => g.id === selectedGenId);
    if (!gen || !gen.prompts) return;

    gen.prompts.splice(index, 1);

    // 「当前条目」与展开态都按数组下标记录，删一条后必须跟着平移，否则会指向错误的那一条
    if (gen.prompts.length === 0) {
        gen.activePromptIndex = 0;
    } else if (gen.activePromptIndex > index) {
        gen.activePromptIndex -= 1;
    } else if (gen.activePromptIndex === index) {
        gen.activePromptIndex = Math.min(index, gen.prompts.length - 1);
    }
    const shifted = new Set();
    expandedPromptIdx.forEach(i => {
        if (i === index) return;
        shifted.add(i > index ? i - 1 : i);
    });
    expandedPromptIdx.clear();
    shifted.forEach(i => expandedPromptIdx.add(i));

    renderPrompts(gen);
    checkForChanges();
}

/**
 * 生成内容保存入口：先校验，再弹变更摘要确认，确认后才落盘（与 module 的 confirmAndSave 体验一致）。
 * @returns {boolean} 是否进入保存确认
 */
function onSaveClick() {
    collectCurrentDetail();

    // 先校验，失败不弹窗直接提示
    const errors = validateGenerators();
    if (errors.length > 0) {
        showToast(doc, translate('ccore_gen_error_save_failed') + '\n' + errors.join('\n'), 'error');
        return false;
    }

    // 比对变更摘要（基线 = 上次保存的 savedGeneratorsJson）
    let oldGens = [];
    try { oldGens = JSON.parse(savedGeneratorsJson || '[]'); } catch (e) { oldGens = []; }
    const summary = generateGeneratorChangesSummary(oldGens, currentGenerators);

    if (!summary.hasChanges) {
        showSavedFeedback();
        return true;
    }

    const dlg = new IframeDialog(doc);
    const d = dlg;
    dlg.open({
        title: translate('ccore_title_confirm_save'),
        content: summary.html,
        buttons: [
            { text: translate('ccore_btn_cancel'), className: 'btn-secondary', onClick: (dialog) => dialog.close() },
            { text: translate('ccore_btn_confirm_save'), className: 'btn-primary', onClick: () => {
                d.close();
                doSaveGenerators();
            } },
        ],
    });
    return true;
}

/** 校验生成内容配置。@returns {string[]} 错误信息数组（空 = 通过） */
function validateGenerators() {
    const errors = [];
    const names = new Set();
    currentGenerators.forEach((gen, index) => {
        const prefix = translate('ccore_gen_error_prefix').replace('{n}', index + 1);
        if (!gen.name) {
            errors.push(`${prefix}: ${translate('ccore_gen_error_name_empty')}`);
        } else if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(gen.name)) {
            errors.push(`${prefix}: "${gen.name}" ${translate('ccore_gen_error_name_format')}`);
        } else if (names.has(gen.name)) {
            errors.push(`${prefix}: "${gen.name}" ${translate('ccore_gen_error_name_duplicate')}`);
        } else {
            names.add(gen.name);
        }
        if (!gen.displayName) {
            errors.push(`${prefix}: ${translate('ccore_gen_error_display_name_empty')}`);
        }
    });
    return errors;
}

/**
 * 实际写入 generator_config 并立即落盘（独立于 module 配置）。
 */
function doSaveGenerators() {
    collectCurrentDetail();
    try {
        const config = configManager.getGeneratorConfig();
        config.generators = currentGenerators;
        configManager.setGeneratorConfig(config);
        configManager.saveGeneratorConfigNow();
        savedGeneratorsJson = JSON.stringify(currentGenerators);
        checkForChanges();
        // 生成内容全部禁用且模块异步关闭时，主窗口据此隐藏整个小 Cc
        window.parent?.ccoreRefreshAiButtons?.();
        showSavedFeedback();
        infoLog('[GeneratorSettings] 生成内容保存成功，共', currentGenerators.length, '个');
    } catch (err) {
        errorLog('[GeneratorSettings] 保存失败:', err);
        showToast(doc, translate('ccore_gen_error_save_failed') + ': ' + err.message, 'error');
    }
}

/** 顶栏生成保存按钮的「已保存」临时绿态提示 */
function showSavedFeedback() {
    const btn = doc.getElementById('header-gen-save-btn');
    if (!btn) return;
    btn.textContent = translate('ccore_msg_saved');
    btn.classList.add('saved');
    setTimeout(() => {
        btn.textContent = translate('ccore_btn_save');
        btn.classList.remove('saved');
        checkForChanges();
    }, 1000);
}

/**
 * HTML 转义
 */
function escapeHtml(text) {
    if (text === undefined || text === null) return '';
    // textContent→innerHTML 不会转义引号，放进 value="..." 会把属性截断；这里统一补齐
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}