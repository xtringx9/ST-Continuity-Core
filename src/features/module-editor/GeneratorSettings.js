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
import { handleDragStart, handleDragOver, handleDragEnter, handleDragLeave, handleDrop, handleDragEnd } from './DragHandler.js';
import { translate } from '../../../../../../i18n.js';
import { isSpecialGenerator } from '../../core/floorModuleStore.js';
import * as promptStore from '../../singleton/promptLibraryStore.js';
import { mountPromptGroupPicker } from '../../shared/PromptGroupPicker.js';

let doc = null;
let currentGenerators = [];
let selectedGenId = null;
let savedGeneratorsJson = ''; // 保存后的 JSON 字符串（用于 hasChanges 检测）
let genSearchTerm = ''; // 左侧列表搜索关键词（仅过滤列表显示，不影响数据）
// 上一次渲染详情区的 generator id（用于判断是否切换了 generator）
let lastDetailGenId = null;
// 已展开的过滤正则行（key = `${genId}::${index}`，默认折叠只显示名称）
const expandedFilters = new Set();
// 详情页当前分栏：内容配置 / 异步配置
let activeGenDetailTab = 'gen-tab-regex';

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

    // 提示词库变化时刷新当前生成内容的引用选择（不覆盖正在编辑的其他字段）
    window.addEventListener(promptStore.PROMPT_LIBRARY_EVENT, () => {
        const gen = currentGenerators.find(g => g.id === selectedGenId);
        if (gen) renderPromptRefs(gen);
    });

    // 视图从隐藏变为可见 / 尺寸变化时重排提示词列表。
    // 初始化时生成内容视图可能还没显示，量不到真实高度；分页必须等可见后重算。
    const scrollEl = doc.getElementById('gen-detail');
    if (scrollEl && typeof ResizeObserver !== 'undefined' && !scrollEl._ccoreResizeObserved) {
        scrollEl._ccoreResizeObserved = true;
        let refitTimer = null;
        const ro = new ResizeObserver(() => {
            if (!scrollEl.clientHeight) return;
            clearTimeout(refitTimer);
            refitTimer = setTimeout(() => {
                const gen = currentGenerators.find(g => g.id === selectedGenId);
                if (gen) renderPromptRefs(gen);
            }, 120);
        });
        ro.observe(scrollEl);
    }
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
    lastDetailGenId = gen.id;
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
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-regex' ? 'active' : ''}" data-target="gen-tab-regex">${escapeHtml(translate('ccore_gen_tab_general'))}</div>
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-async' ? 'active' : ''}" data-target="gen-tab-async">${escapeHtml(translate('ccore_gen_tab_async'))}</div>
            </div>
            <!-- 常规：基本信息 + 前置/后置 + 提示词组 + 过滤正则 -->
            <div id="gen-tab-regex" class="detail-tab-panel ${activeGenDetailTab === 'gen-tab-regex' ? 'active' : ''}">
                <div class="form-grid cc-form-section">
                    <div class="form-section-title">${escapeHtml(translate('ccore_gen_title_basic'))}</div>

                    <div class="form-group">
                        <label>${escapeHtml(translate('ccore_gen_label_name'))}</label>
                        <input type="text" id="gen-name" value="${escapeHtml(gen.name || '')}" placeholder="side_scene">
                    </div>
                    <div class="form-group">
                        <label>${escapeHtml(translate('ccore_label_display_name'))}</label>
                        <input type="text" id="gen-display-name" value="${escapeHtml(gen.displayName || '')}" placeholder="${escapeHtml(translate('ccore_gen_msg_new'))}">
                    </div>
                </div>
                <!-- 前后置提示词：独立分组（与基本信息/正则同级） -->
                <div class="form-grid cc-form-section">
                    <div class="form-section-title">${escapeHtml(translate('ccore_gen_title_wrappers'))}</div>
                    <div class="form-group form-full-width form-stacked">
                        <label>${escapeHtml(translate('ccore_gen_label_prefix_prompt'))}</label>
                        <textarea id="gen-prefix-prompt" rows="3" placeholder="${escapeHtml(translate('ccore_gen_prefix_prompt_ph'))}">${escapeHtml(gen.prefixPrompt || '')}</textarea>
                    </div>
                    <div class="form-group form-full-width form-stacked">
                        <label>${escapeHtml(translate('ccore_gen_label_suffix_prompt'))}</label>
                        <textarea id="gen-suffix-prompt" rows="3" placeholder="${escapeHtml(translate('ccore_gen_suffix_prompt_ph'))}">${escapeHtml(gen.suffixPrompt || '')}</textarea>
                    </div>
                </div>
                <!-- 提示词组引用：与基本信息/正则同款分区标题；右侧放统计、模式、打开提示词库 -->
                <div class="form-grid cc-form-section">
                    <div class="form-section-title cc-section-head">
                        <span>${escapeHtml(translate('ccore_async_prompt_groups_title'))}</span>
                        <span class="cc-section-head-actions">
                            <span class="variable-count" id="prompts-count"></span>
                            <select id="gen-prompt-mode" class="cc-prompt-mode" title="${escapeHtml(translate('ccore_gen_label_prompt_mode'))}">
                                <option value="random" ${promptMode === 'random' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_option_random'))}</option>
                                <option value="all" ${promptMode === 'all' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_option_all'))}</option>
                                <option value="fixed" ${promptMode === 'fixed' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_option_fixed'))}</option>
                            </select>
                            <button type="button" class="btn-secondary" id="btn-open-prompt-library">打开提示词库</button>
                        </span>
                    </div>
                    <div class="form-group form-full-width">
                        <div id="prompt-refs-container"></div>
                    </div>
                </div>
                <!-- 过滤正则（仅影响展示清洗，不改落库原文） -->
                <div class="form-grid cc-form-section">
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

    renderPromptRefs(gen);
    renderFilterList(gen);

    // 模式切换：重新渲染引用区（fixed 时显示固定条目单选）
    const modeEl = doc.getElementById('gen-prompt-mode');
    modeEl?.addEventListener('change', () => {
        collectCurrentDetail();
        renderPromptRefs(gen);
        checkForChanges();
    });

    // 绑定详情区输入事件 → checkForChanges
    detailEl.querySelectorAll('input, select, textarea').forEach(el => {
        el.addEventListener('input', checkForChanges);
        el.addEventListener('change', checkForChanges);
    });

    doc.getElementById('btn-open-prompt-library')?.addEventListener('click', () => {
        collectCurrentDetail();
        doc.querySelector('.main-nav .nav-item[data-target="view-prompt-library"]')?.click();
    });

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

    // 详情页分栏：常规配置 / 异步配置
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
 * 渲染「词组」tab：按组选择提示词库中的提示词组（整组生效，组内全部条目自动包含）。
 * @param {Object} gen 当前生成内容（草稿对象）
 */
function renderPromptRefs(gen) {
    const container = doc.getElementById('prompt-refs-container');
    const countEl = doc.getElementById('prompts-count');
    if (!container || !gen) return;
    const groups = promptStore.getTextPromptGroups();

    const updateCount = () => {
        if (!countEl) return;
        const enabledGroupIds = Array.isArray(gen.promptGroupIds) ? gen.promptGroupIds : [];
        const enabledGroups = groups.filter(g => enabledGroupIds.includes(g.id));
        const count = enabledGroups.reduce((n, g) => n + (g.prompts || []).length, 0);
        countEl.textContent = `${enabledGroups.length} 组 / ${count} 条`;
    };
    updateCount();

    mountPromptGroupPicker(doc, container, {
        groups,
        promptGroupIds: gen.promptGroupIds || [],
        onChange: (state) => {
            gen.promptGroupIds = state.promptGroupIds;
            // 组级选择：清掉旧版条目子集过滤，让组内新增条目自动包含
            gen.promptIds = [];
            updateCount();
            checkForChanges();
        },
    });
}

/**
 * 渲染过滤正则列表（每条 pattern + flags + replacement）
 */
function renderFilterList(gen) {
    const container = doc.getElementById('gen-filters-container');
    if (!container) return;
    const filters = gen.filters || [];
    const filterKey = idx => `${gen.id}::${idx}`;
    if (filters.length === 0) {
        container.innerHTML = `<div class="empty-hint">${escapeHtml(translate('ccore_gen_no_filters'))}</div>`;
    } else {
        container.innerHTML = filters.map((f, index) => {
            const expanded = expandedFilters.has(filterKey(index));
            const title = (f.name || '').trim() || (f.pattern || '').trim() || translate('ccore_gen_filter_untitled');
            return `
            <div class="gen-filter-row" data-filter-idx="${index}" data-index="${index}">
                <div class="gen-filter-header">
                    <span class="drag-handle" draggable="true" title="${escapeHtml(translate('ccore_title_drag_sort'))}">⋮⋮</span>
                    <span class="gen-filter-caret">${expanded ? '▾' : '▸'}</span>
                    <span class="gen-filter-title">${escapeHtml(title)}</span>
                    <label class="toggle-switch" title="${escapeHtml(translate('ccore_gen_filter_enabled_title'))}">
                        <input type="checkbox" class="gen-filter-enabled-box" ${f.enabled === false ? '' : 'checked'}>
                        <span class="slider round"></span>
                    </label>
                    <button class="btn-secondary gen-filter-del" data-filter-idx="${index}">✕</button>
                </div>
                <div class="gen-filter-body" ${expanded ? '' : 'hidden'}>
                    <div class="gen-filter-fields">
                        <input type="text" class="gen-filter-name" value="${escapeHtml(f.name || '')}" placeholder="${escapeHtml(translate('ccore_gen_filter_name_ph'))}">
                        <select class="gen-filter-mode" data-filter-idx="${index}" title="${escapeHtml(translate('ccore_gen_filter_mode_title'))}">
                            <option value="filter" ${f.mode === 'style' ? '' : 'selected'}>${escapeHtml(translate('ccore_gen_filter_mode_filter'))}</option>
                            <option value="style" ${f.mode === 'style' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_filter_mode_style'))}</option>
                        </select>
                        <input type="text" class="gen-filter-pattern" value="${escapeHtml(f.pattern || '')}" placeholder="${escapeHtml(translate('ccore_gen_filter_pattern_ph'))}">
                        <input type="text" class="gen-filter-flags" value="${escapeHtml(f.flags || '')}" placeholder="${escapeHtml(translate('ccore_gen_filter_flags_ph'))}">
                    </div>
                    <textarea class="gen-filter-replacement" rows="2" placeholder="${escapeHtml(translate('ccore_gen_filter_replacement_ph'))}">${escapeHtml(f.replacement || '')}</textarea>
                </div>
            </div>
        `;
        }).join('');
    }

    // 过滤行会随「新增过滤」局部重渲，故监听必须在这里绑定（detail 初次渲染时的统一绑定覆盖不到新行）
    container.querySelectorAll('.gen-filter-mode, .gen-filter-name, .gen-filter-pattern, .gen-filter-flags, .gen-filter-replacement, .gen-filter-enabled-box').forEach(el => {
        el.addEventListener('input', checkForChanges);
        el.addEventListener('change', checkForChanges);
    });

    container.querySelectorAll('.gen-filter-del').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const idx = parseInt(e.target.dataset.filterIdx, 10);
            deleteFilter(idx);
        });
    });

    // 折叠：平时只显示名称，点表头展开详情（启用开关/删除/拖拽不触发展开）
    container.querySelectorAll('.gen-filter-header').forEach(header => {
        header.addEventListener('click', (e) => {
            if (e.target.closest('.toggle-switch, .gen-filter-del, .drag-handle')) return;
            const row = header.closest('.gen-filter-row');
            const idx = parseInt(row?.dataset.filterIdx, 10);
            if (isNaN(idx)) return;
            const body = row.querySelector('.gen-filter-body');
            const caret = header.querySelector('.gen-filter-caret');
            const willExpand = body.hidden;
            body.hidden = !willExpand;
            if (caret) caret.textContent = willExpand ? '▾' : '▸';
            if (willExpand) expandedFilters.add(filterKey(idx));
            else expandedFilters.delete(filterKey(idx));
        });
    });

    // 名称/正则变化时同步折叠标题
    container.querySelectorAll('.gen-filter-row').forEach(row => {
        const nameEl = row.querySelector('.gen-filter-name');
        const patternEl = row.querySelector('.gen-filter-pattern');
        const titleEl = row.querySelector('.gen-filter-title');
        const syncTitle = () => {
            if (!titleEl) return;
            titleEl.textContent = (nameEl?.value || '').trim()
                || (patternEl?.value || '').trim()
                || translate('ccore_gen_filter_untitled');
        };
        nameEl?.addEventListener('input', syncTitle);
        patternEl?.addEventListener('input', syncTitle);

        const handle = row.querySelector('.drag-handle');
        if (!handle) return;
        handle.addEventListener('dragstart', (e) => handleDragStart(e, row, 'filter', row));
        row.addEventListener('dragover', handleDragOver);
        row.addEventListener('dragenter', handleDragEnter);
        row.addEventListener('dragleave', handleDragLeave);
        row.addEventListener('drop', (e) => handleDrop(e, row, 'filter', gen.filters, () => {
            renderFilterList(gen);
            checkForChanges();
        }));
        row.addEventListener('dragend', (e) => handleDragEnd(e, doc));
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

    // 提示词列表是只读渲染（编辑走弹窗，改动直接写 gen.prompts），这里不需要从 DOM 回写

    const modeSelects = doc.querySelectorAll('.gen-filter-mode');
    const nameInputs = doc.querySelectorAll('.gen-filter-name');
    const patternInputs = doc.querySelectorAll('.gen-filter-pattern');
    const flagsInputs = doc.querySelectorAll('.gen-filter-flags');
    const replacementInputs = doc.querySelectorAll('.gen-filter-replacement');
    const enabledBoxes = doc.querySelectorAll('.gen-filter-enabled-box');
    gen.filters = [];
    for (let i = 0; i < patternInputs.length; i++) {
        const pattern = (patternInputs[i].value || '').trim();
        if (!pattern) continue;
        gen.filters.push({
            name: (nameInputs[i]?.value || '').trim(),
            pattern,
            flags: (flagsInputs[i].value || '').trim(),
            replacement: replacementInputs[i] ? replacementInputs[i].value : '',
            mode: modeSelects[i]?.value === 'style' ? 'style' : 'filter',
            enabled: enabledBoxes[i] ? !!enabledBoxes[i].checked : true,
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
    gen.filters.push({ name: '', pattern: '', flags: '', replacement: '', mode: 'filter', enabled: true });
    // 新增行默认展开，便于直接填写
    expandedFilters.add(`${gen.id}::${gen.filters.length - 1}`);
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
    // 删除后索引左移：重建该 generator 的展开状态
    const prefix = `${gen.id}::`;
    [...expandedFilters].filter(k => k.startsWith(prefix)).forEach(k => {
        expandedFilters.delete(k);
        const i = Number(k.slice(prefix.length));
        if (i < index) expandedFilters.add(k);
        else if (i > index) expandedFilters.add(`${prefix}${i - 1}`);
    });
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
        activePromptId: '',
        promptGroupIds: [],
        promptIds: [],
        fixedPromptId: '',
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
            {
                text: translate('ccore_btn_undo_changes'),
                className: 'btn-secondary',
                align: 'left', // 与模块保存弹窗一致：撤销放左下角
                onClick: (dialog) => {
                    dialog.close();
                    revertGenerators();
                },
            },
            { text: translate('ccore_btn_cancel'), className: 'btn-secondary', onClick: (dialog) => dialog.close() },
            { text: translate('ccore_btn_confirm_save'), className: 'btn-primary', onClick: () => {
                d.close();
                doSaveGenerators();
            } },
        ],
    });
    return true;
}

/**
 * 撤销未保存的修改：恢复到上次保存的生成内容配置（与模块保存弹窗的「撤销修改」一致）。
 */
function revertGenerators() {
    try {
        currentGenerators = JSON.parse(savedGeneratorsJson || '[]');
    } catch {
        currentGenerators = [];
    }
    // 选中项可能已被删除 → 回退到第一项
    if (!currentGenerators.some(g => g.id === selectedGenId)) {
        selectedGenId = currentGenerators.length > 0 ? currentGenerators[0].id : null;
    }
    renderGeneratorList();
    renderGeneratorDetail();
    checkForChanges();
    showToast(translate('ccore_gen_msg_reverted'), 'info');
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
        } else if (isSpecialGenerator(gen.name)) {
            errors.push(`${prefix}: "${gen.name}" ${translate('ccore_gen_error_name_reserved') || '为系统保留名称，不能用作生成内容标识'}`);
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
