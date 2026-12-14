// GeneratorSettings.js
// 生成内容配置编辑器（合并自 generator-editor，现作为 module-editor 的导航视图「生成内容」）。
// 数据经 configManager.getGeneratorConfig() / setGeneratorConfig / saveGeneratorConfigNow 存取。
// 生成配置的保存与 module 配置**完全分离**：本视图自带「保存」按钮，独立校验/落盘，
// 不触碰 ModuleEditor 的模块保存流程（saveAll / checkForChanges / header-save-btn）。

import configManager from '../../singleton/configManager.js';
import { createPromptId } from '../../config/generatorConfigTemplate.js';
import { showToast } from '../../shared/Toast.js';
import { IframeDialog, confirmWithDialog } from '../../shared/IframeDialog.js';
import { infoLog, errorLog } from '../../utils/logger.js';
import { generateGeneratorChangesSummary } from './ChangesSummary.js';
import { renderAsyncSettings } from './AsyncSettings.js';
import { mountTagEditor } from '../../shared/TagPicker.js';
import { PROMPT_FILTER_UNTAGGED, collectPromptTags, hasUntaggedPrompt, matchesPromptTag, matchesPromptKeyword, PROMPT_SORT_KEY, getPromptSortMode, sortPromptsForDisplay } from '../../shared/promptFilter.js';
import { handleDragStart, handleDragOver, handleDragEnter, handleDragLeave, handleDrop, handleDragEnd } from './DragHandler.js';
import { translate } from '../../../../../../i18n.js';

let doc = null;
let currentGenerators = [];
let selectedGenId = null;
let savedGeneratorsJson = ''; // 保存后的 JSON 字符串（用于 hasChanges 检测）
let genSearchTerm = ''; // 左侧列表搜索关键词（仅过滤列表显示，不影响数据）
// 提示词列表的标签筛选（空 = 全部；UNTAGGED = 只看未打标签）
let promptTagFilter = '';
// 提示词列表分页：每页条数按可见高度计算（不再固定 20 条）+ 当前页（0 起）；切 generator 时回到第一页。
let promptPage = 0;
/** 提示词列表搜索词（按条目名/正文/标签过滤） */
let promptSearchTerm = '';

/** 提示词排序方式（localStorage 记忆，与生成弹窗共用同一份） */
let promptSortMode = getPromptSortMode();

/** 按当前排序方式返回新数组（保留原下标，供编辑/删除定位） */
function sortPromptRows(rows) {
    return sortPromptsForDisplay(rows, r => r.prompt?.label);
}
/** 最近一次实际使用的每页条数（新增条目时据此定位页码） */
let lastPromptsPageSize = 20;
/** 提示词行高估算（单行 35px + 8px 间距） */
const PROMPT_ROW_HEIGHT = 43;
/** 初始估算占用：故意宽松，渲染后按真实溢出量收缩到不出现滚动条 */
const PROMPTS_CHROME_HEIGHT = 120;
// 上一次渲染详情区的 generator id（用于判断是否切换了 generator）
let lastDetailGenId = null;
// 已展开的过滤正则行（key = `${genId}::${index}`，默认折叠只显示名称）
const expandedFilters = new Set();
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
                if (gen && activeGenDetailTab === 'gen-tab-content') renderPrompts(gen);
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
    // 切到另一个 generator 时清空筛选/分页（都是相对当前列表的状态）
    if (lastDetailGenId !== gen.id) {
        promptTagFilter = '';
        promptSearchTerm = '';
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
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-content' ? 'active' : ''}" data-target="gen-tab-content">${escapeHtml(translate('ccore_gen_tab_phrases'))}</div>
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-regex' ? 'active' : ''}" data-target="gen-tab-regex">${escapeHtml(translate('ccore_gen_tab_general'))}</div>
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-async' ? 'active' : ''}" data-target="gen-tab-async">${escapeHtml(translate('ccore_gen_tab_async'))}</div>
            </div>
            <!-- 词组：只放提示词列表，编辑/标签走弹窗，给列表留出更多高度 -->
            <div id="gen-tab-content" class="detail-tab-panel ${activeGenDetailTab === 'gen-tab-content' ? 'active' : ''}">
            <div class="prompts-section">
                <h3>
                    <span>${escapeHtml(translate('ccore_gen_title_prompts'))}</span>
                    <span class="variable-count" id="prompts-count"></span>
                    <select class="cc-prompt-sort" id="prompts-sort" title="${escapeHtml(translate('ccore_gen_sort_title'))}">
                        <option value="default" ${promptSortMode === 'default' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_sort_default'))}</option>
                        <option value="default-desc" ${promptSortMode === 'default-desc' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_sort_default_desc'))}</option>
                        <option value="name" ${promptSortMode === 'name' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_sort_name'))}</option>
                        <option value="name-desc" ${promptSortMode === 'name-desc' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_sort_name_desc'))}</option>
                    </select>
                    <button type="button" class="btn-secondary" id="btn-manage-tags">${escapeHtml(translate('ccore_gen_tag_manage_btn'))}</button>
                    <div class="cc-prompt-import-bar">
                        <textarea id="prompts-import-input" rows="1" placeholder="${escapeHtml(translate('ccore_gen_prompt_import_ph'))}"></textarea>
                        ${canReadClipboard() ? `<button type="button" class="btn-secondary cc-prompt-parse-btn" id="prompts-import-paste" title="${escapeHtml(translate('ccore_gen_prompt_paste_btn_title'))}">${escapeHtml(translate('ccore_gen_prompt_paste'))}</button>` : ''}
                        <button type="button" class="btn-secondary" id="btn-add-prompt">+ ${escapeHtml(translate('ccore_gen_btn_add_prompt'))}</button>
                    </div>
                </h3>
                <div class="prompt-tag-filter" id="prompts-tag-filter" hidden></div>
                <!-- 工具条：搜索固定左侧，分页固定靠右 -->
                <div class="cc-prompt-toolbar">
                    <div class="cc-prompt-search-wrap">
                        <input type="text" class="cc-prompt-search" id="prompts-search" placeholder="${escapeHtml(translate('ccore_gen_prompt_search_ph'))}">
                        <button type="button" class="cc-prompt-search-clear" id="prompts-search-clear" title="${escapeHtml(translate('ccore_gen_prompt_search_clear'))}" hidden>×</button>
                    </div>
                    <select id="gen-prompt-mode" class="cc-prompt-mode" title="${escapeHtml(translate('ccore_gen_label_prompt_mode'))}">
                        <option value="random" ${promptMode === 'random' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_option_random'))}</option>
                        <option value="all" ${promptMode === 'all' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_option_all'))}</option>
                        <option value="fixed" ${promptMode === 'fixed' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_option_fixed'))}</option>
                    </select>
                    <div class="cc-prompt-pager" id="prompts-pager-top"></div>
                </div>
                <div id="prompts-container"></div>
                <div class="cc-prompt-pager" id="prompts-pager-bottom"></div>
            </div>
            </div>
            <!-- 常规：基本信息 + 前置/后置 + 过滤正则 -->
            <div id="gen-tab-regex" class="detail-tab-panel ${activeGenDetailTab === 'gen-tab-regex' ? 'active' : ''}">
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
                </div>
                <!-- 前后置提示词：独立分组（与基本信息/正则同级） -->
                <div class="form-grid">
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
                <!-- 过滤正则（仅影响展示清洗，不改落库原文） -->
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
        // 导入框只是粘贴中转，不属于配置数据，不打脏标记
        if (el.id === 'prompts-import-input') return;
        el.addEventListener('input', checkForChanges);
        el.addEventListener('change', checkForChanges);
    });

    const addPromptBtn = doc.getElementById('btn-add-prompt');
    if (addPromptBtn) {
        addPromptBtn.addEventListener('click', addPrompt);
    }

    // 列表导入框：粘贴按钮（解析在点「添加提示词」时触发）
    const importPasteBtn = doc.getElementById('prompts-import-paste');
    if (importPasteBtn) {
        importPasteBtn.addEventListener('click', () => pasteIntoTextarea(doc.getElementById('prompts-import-input')));
    }

    const manageTagsBtn = doc.getElementById('btn-manage-tags');
    if (manageTagsBtn) {
        manageTagsBtn.addEventListener('click', openTagManager);
    }

    // 提示词搜索：输入即过滤（重置回第一页）；输入框不在列表重渲范围内，不会丢焦点
    const promptSearchEl = doc.getElementById('prompts-search');
    const promptSearchClearEl = doc.getElementById('prompts-search-clear');
    const syncSearchClear = () => {
        if (promptSearchClearEl) promptSearchClearEl.hidden = !promptSearchEl?.value;
    };
    if (promptSearchEl) {
        promptSearchEl.addEventListener('input', () => {
            promptSearchTerm = promptSearchEl.value || '';
            promptPage = 0;
            syncSearchClear();
            renderPrompts(gen);
        });
    }
    if (promptSearchClearEl && promptSearchEl) {
        syncSearchClear();
        promptSearchClearEl.addEventListener('click', () => {
            promptSearchEl.value = '';
            promptSearchEl.dispatchEvent(new Event('input', { bubbles: true }));
            promptSearchEl.focus();
        });
    }

    // 排序切换（localStorage 记忆）
    const promptSortEl = doc.getElementById('prompts-sort');
    if (promptSortEl) {
        promptSortEl.value = promptSortMode;
        promptSortEl.addEventListener('change', () => {
            promptSortMode = promptSortEl.value;
            try {
                localStorage.setItem(PROMPT_SORT_KEY, promptSortMode);
            } catch (e) {
                // localStorage 不可用时仅本次生效
            }
            promptPage = 0;
            renderPrompts(gen);
        });
    }

    // 点击条目即打开编辑弹窗（单选框只负责「设为当前条目」）
    const promptsContainerEl = doc.getElementById('prompts-container');
    if (promptsContainerEl) {
        promptsContainerEl.addEventListener('click', (e) => {
            if (e.target.closest('.prompt-active-radio')) return;
            const item = e.target.closest('.prompt-item');
            if (!item) return;
            const idx = parseInt(item.dataset.promptIndex, 10);
            const curGen = currentGenerators.find(g => g.id === selectedGenId);
            if (isNaN(idx) || !curGen?.prompts?.[idx]) return;
            openPromptDialog(curGen, idx, curGen.prompts[idx]);
        });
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
            // 切回词组 tab 时重排一次：分页条数是按可见高度算的，隐藏时量不到真实高度
            if (activeGenDetailTab === 'gen-tab-content') renderPrompts(gen);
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
 * 按详情区可见高度计算每页条数（不再固定条数；最小 5 条，避免极端窗口只显示 1-2 条）。
 * @returns {number}
 */
/**
 * 按容器实际列数估算每页条数（列表为自适应网格：宽屏 2 列、窄屏 1 列）。
 * @param {number} [cols] 列数，缺省按 1 列
 */
function computePromptsPageSize(cols = 1) {
    // ⚠️ 生成内容视图的滚动容器就是 #gen-detail 自身（class="detail-content"）。
    // 不能用 querySelector('.detail-content')——会命中模块管理页的第一个容器，量错高度。
    const scrollEl = doc?.getElementById('gen-detail');
    const viewportH = scrollEl?.clientHeight || 0;
    if (viewportH <= 0) return 20;
    const rowCount = Math.max(1, Math.floor((viewportH - PROMPTS_CHROME_HEIGHT) / PROMPT_ROW_HEIGHT));
    return Math.max(2, rowCount * Math.max(1, cols));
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
 * 行只读：每行只显示「设为当前条目的单选 + 条目名 + 标签 + 字数 + 编辑 + 删除」，
 * 点「编辑」在弹窗里改标签名/正文/标签（与「+ 新增提示词」共用同一个弹窗）。
 * 数据始终以 gen.prompts 为准，DOM 只做展示，不做输入回写。
 */
function renderPrompts(gen) {
    const container = doc.getElementById('prompts-container');
    if (!container) return;
    container.innerHTML = '';
    renderPromptTagFilter(gen);
    // 分页条在列表外（工具条右侧 / 列表下方），先清空避免空态残留
    const pagerTopEl = doc.getElementById('prompts-pager-top');
    const pagerBottomEl = doc.getElementById('prompts-pager-bottom');
    if (pagerTopEl) pagerTopEl.innerHTML = '';
    if (pagerBottomEl) pagerBottomEl.innerHTML = '';

    const prompts = Array.isArray(gen.prompts) ? gen.prompts : [];
    // 标题里的条数同步刷新（增删条目后详情区不重渲，只重渲本列表）
    const countEl = doc.getElementById('prompts-count');
    if (countEl) countEl.textContent = `${prompts.length}${translate('ccore_gen_prompt_count')}`;
    if (prompts.length === 0) {
        container.innerHTML = `<div style="color:var(--text-muted);font-size:12px;padding:5px;">${escapeHtml(translate('ccore_gen_no_prompts'))}</div>`;
        return;
    }

    // 标签筛选 + 搜索过滤：保留原数组下标（编辑/删除按原下标定位）
    const kw = promptSearchTerm.trim().toLowerCase();
    let rows = prompts
        .map((prompt, index) => ({ prompt, index }))
        .filter(({ prompt }) => matchesPromptTag(prompt, promptTagFilter))
        .filter(({ prompt }) => matchesPromptKeyword(prompt, kw));
    rows = sortPromptRows(rows);
    if (rows.length === 0) {
        container.innerHTML = `<div class="empty-hint">${escapeHtml(translate(kw ? 'ccore_gen_prompt_search_empty' : 'ccore_gen_prompt_filter_empty'))}</div>`;
        return;
    }

    const activeId = gen.activePromptId || '';

    /**
     * 词组 tab 可见时，判断内容是否溢出滚动容器（溢出就会出现滚动条）。
     * 非当前 tab 时量不到真实高度，直接视为通过（隐藏时不做收缩）。
     */
    const fitsViewport = () => {
        if (activeGenDetailTab !== 'gen-tab-content') return true;
        const scrollEl = doc.getElementById('gen-detail');
        return !scrollEl || scrollEl.scrollHeight <= scrollEl.clientHeight + 1;
    };

    /** 本次渲染请求的页码（0 起）：探测分页条数时不改动它，避免被临时 totalPages 夹小后回不去 */
    const requestedPage = promptPage;

    /**
     * 按指定每页条数渲染一页（分页条 + 行）。
     * @param {number} size 每页条数
     * @param {number} [pageIdx] 渲染第几页；缺省用 requestedPage
     */
    const renderPage = (size, pageIdx) => {
        const totalPages = Math.max(1, Math.ceil(rows.length / size));
        // 删除条目 / 外部改动可能让当前页越界，这里夹紧（只夹到真实总页数，不影响 requestedPage）
        const page = Math.min(Math.max(pageIdx ?? requestedPage, 0), totalPages - 1);
        promptPage = page;
        const start = page * size;
        const end = Math.min(start + size, rows.length);

        container.innerHTML = '';
        if (pagerTopEl) pagerTopEl.innerHTML = '';
        if (pagerBottomEl) pagerBottomEl.innerHTML = '';
        if (totalPages > 1) {
            if (pagerTopEl) pagerTopEl.appendChild(buildPromptsPager(gen, totalPages));
            if (pagerBottomEl) pagerBottomEl.appendChild(buildPromptsPager(gen, totalPages));
        }

        for (let i = start; i < end; i++) {
            const { prompt, index } = rows[i];
            const item = doc.createElement('div');
            item.className = 'prompt-item';
            item.dataset.promptIndex = index;
            const tagsHtml = (prompt.tags || [])
                .map(t => `<span class="prompt-tag">${escapeHtml(t)}</span>`)
                .join('');
            const labelText = prompt.label || `#${index + 1}`;
            item.innerHTML = `
                <div class="prompt-header">
                    <input type="radio" class="prompt-active-radio" name="gen-active-prompt" data-prompt-index="${index}" ${prompt.id === activeId ? 'checked' : ''} title="${escapeHtml(translate('ccore_gen_active_entry'))}">
                    <span class="prompt-label-text" title="${escapeHtml(labelText)}">${escapeHtml(labelText)}</span>
                    ${tagsHtml ? `<span class="prompt-tags">${tagsHtml}</span>` : ''}
                    <span class="prompt-meta">${escapeHtml(promptCharsLabel(prompt.content))}</span>
                </div>
            `;
            container.appendChild(item);
        }
    };

    /** 实测单行总高（含间距），量不到时用估算值兜底 */
    const measuredRowH = () => {
        const h = container.querySelector('.prompt-item')?.getBoundingClientRect().height;
        return h && h > 0 ? h + 8 : PROMPT_ROW_HEIGHT;
    };

    /** 网格实际列数（宽屏 2 列 / 窄屏 1 列，由 CSS 决定；未渲染时 computed style 也能拿到） */
    const countColumns = () => {
        try {
            const view = container.ownerDocument?.defaultView;
            const tpl = view ? view.getComputedStyle(container).gridTemplateColumns : '';
            const n = String(tpl || '').split(' ').filter(Boolean).length;
            return n > 0 ? n : 1;
        } catch {
            return 1;
        }
    };
    const cols = countColumns();

    // 分页按可见高度计算：估算 → 溢出则收缩 → 放得下再尝试加一行，尽量填满底部。
    // ⚠️ 测量阶段固定渲染第一页（满页）：末页行数少，用它测量会得出偏大的每页条数，导致页数忽多忽少。
    const canMeasure = activeGenDetailTab === 'gen-tab-content';
    const measurePage = 0;
    let pageSize = Math.max(1, Math.min(rows.length, computePromptsPageSize(cols)));
    let bestFit = 0;
    let knownOverflow = Infinity;
    let lastRendered = 0;
    for (let attempt = 0; attempt < 12; attempt++) {
        renderPage(pageSize, measurePage);
        lastRendered = pageSize;
        if (!canMeasure) {
            bestFit = pageSize;
            break;
        }
        if (fitsViewport()) {
            bestFit = pageSize;
            if (pageSize >= rows.length) break;
            const next = pageSize + 1;
            if (next >= knownOverflow) break; // 再多一行就会溢出
            pageSize = next;
            continue;
        }
        knownOverflow = Math.min(knownOverflow, pageSize);
        if (bestFit && pageSize - bestFit <= 1) break; // 已在可行值附近，不再收缩
        const scrollEl = doc.getElementById('gen-detail');
        const overflow = scrollEl ? (scrollEl.scrollHeight - scrollEl.clientHeight) : 0;
        // 网格：一行 = cols 条，收缩量按整行折算
        const shrink = Math.max(1, Math.ceil(overflow / measuredRowH())) * cols;
        pageSize = Math.max(1, pageSize - shrink);
    }
    // 定稿条数确定后，按请求页码渲染一次（测量阶段渲染的是第一页）
    const finalSize = bestFit || lastRendered;
    renderPage(finalSize, requestedPage);
    lastPromptsPageSize = finalSize;

    // 「设为当前条目」（互斥）：按 id 记录，删/改其他条目不影响它
    container.querySelectorAll('.prompt-active-radio').forEach(el => {
        el.addEventListener('change', (e) => {
            const idx = Number(e.target.dataset.promptIndex);
            const target = gen.prompts?.[idx];
            if (!target) return;
            gen.activePromptId = target.id;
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
}

/**
 * 渲染标签筛选条（全部 / 未打标签 / 各标签）。
 * 没有任何标签时不占位；筛选的标签被全部删掉后自动回到「全部」。
 */
function renderPromptTagFilter(gen) {
    const el = doc.getElementById('prompts-tag-filter');
    if (!el) return;
    const prompts = Array.isArray(gen.prompts) ? gen.prompts : [];
    const tags = collectPromptTags(prompts);
    const hasUntagged = hasUntaggedPrompt(prompts);
    if (promptTagFilter && promptTagFilter !== PROMPT_FILTER_UNTAGGED && !tags.includes(promptTagFilter)) {
        promptTagFilter = '';
    }
    if (tags.length === 0) {
        el.hidden = true;
        el.innerHTML = '';
        return;
    }
    const chip = (value, text, active) =>
        `<button type="button" class="prompt-filter-chip${active ? ' active' : ''}" data-tag="${escapeHtml(value)}">${escapeHtml(text)}</button>`;
    el.hidden = false;
    el.innerHTML = chip('', translate('ccore_gen_prompt_filter_all'), !promptTagFilter)
        + (hasUntagged ? chip(PROMPT_FILTER_UNTAGGED, translate('ccore_gen_prompt_filter_untagged'), promptTagFilter === PROMPT_FILTER_UNTAGGED) : '')
        + tags.map(t => chip(t, t, promptTagFilter === t)).join('');
    el.querySelectorAll('.prompt-filter-chip').forEach(btn => {
        btn.addEventListener('click', () => {
            promptTagFilter = btn.dataset.tag || '';
            promptPage = 0;
            renderPrompts(gen);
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
 * 新增 prompt（弹窗填写标签名 + 标签 + 正文）
 * 列表左上角的导入框有内容时，先解析再把结果带进弹窗（解析失败按空白新建），解析成功后清空导入框。
 */
function addPrompt() {
    collectCurrentDetail();

    const gen = currentGenerators.find(g => g.id === selectedGenId);
    if (!gen) return;
    const importInputEl = doc.getElementById('prompts-import-input');
    const parsed = parsePromptImportText(importInputEl?.value || '');
    if (parsed && importInputEl) importInputEl.value = '';
    openPromptDialog(gen, -1, parsed || { label: '', content: '', tags: [] });
}

/**
 * 当前环境能否读剪贴板：非安全上下文（HTTP 局域网）下浏览器不提供 clipboard-read，
 * 粘贴按钮没有意义 → 直接不渲染（换 https / localhost 打开后自动出现）。
 */
function canReadClipboard() {
    return !!(window.isSecureContext && navigator.clipboard?.readText);
}

/**
 * 把剪贴板文本写进目标 textarea。
 * 编辑器在 iframe 里，clipboard-read 常被权限策略 / 非安全上下文拦下：
 * 先试当前文档，再回退同源父窗口（ST 主文档）；都失败则聚焦输入框并提示手动 Ctrl+V。
 */
async function pasteIntoTextarea(textarea) {
    if (!textarea) return;
    const readers = [
        () => navigator.clipboard,
        () => window.parent?.navigator?.clipboard,
    ];
    let lastError = '';
    for (const getClipboard of readers) {
        try {
            const clipboard = getClipboard();
            if (!clipboard?.readText) continue;
            const text = await clipboard.readText();
            if (!text || !text.trim()) {
                showToast(translate('ccore_gen_prompt_clipboard_empty'), 'warning');
                return;
            }
            textarea.value = text;
            return;
        } catch (e) {
            lastError = e?.name || 'Error';
            errorLog('粘贴：读取剪贴板失败', e);
        }
    }
    // 失败原因带进 toast，方便用户判断是权限 / 焦点 / 非安全上下文
    showToast(`${translate('ccore_gen_prompt_paste_failed')}${lastError ? `（${lastError}）` : ''}`, 'warning');
    textarea.focus();
    textarea.select();
}

/** 解析组：头部键名 → 提示词字段（键名做大小写 / 空格 / 下划线 / 连字符归一后比对） */
const PROMPT_IMPORT_KEYS = {
    '标题': 'label', '名称': 'label', 'title': 'label', 'name': 'label',
    '来源': 'source', '出处': 'source', '作者': 'source', 'source': 'source', 'author': 'source',
    '来源url': 'sourceUrl', '来源链接': 'sourceUrl', '链接': 'sourceUrl', 'url': 'sourceUrl', 'link': 'sourceUrl',
    '标签': 'tags', 'tags': 'tags',
};

/** 键名归一：去首尾空白 + 小写 + 去掉空格/下划线/连字符 */
function normalizePromptImportKey(key) {
    return String(key ?? '').trim().toLowerCase().replace(/[\s_-]/g, '');
}

/** 标签串拆分：优先按逗号类分隔；只有一个分段时按空白拆 */
function splitPromptImportTags(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return [];
    const parts = text.split(/[,，、;；]/);
    const list = parts.length > 1 ? parts : text.split(/\s+/);
    return [...new Set(list.map(t => t.trim().replace(/^#/, '')).filter(Boolean))];
}

/** 正文若被 ``` 围栏整体包住，剥掉围栏与语言标记 */
function stripPromptImportFence(text) {
    const matched = String(text ?? '').match(/^```[^\n]*\n([\s\S]*?)\n?```$/);
    return (matched ? matched[1] : String(text ?? '')).trim();
}

/** 标题兜底：取正文第一行，去掉行首 markdown 标记后截断 40 字 */
function promptLabelFromContent(content) {
    const first = String(content ?? '').split('\n').map(line => line.trim()).find(Boolean) || '';
    return first.replace(/^[#>*\-•\s]+/, '').slice(0, 40).trim();
}

/** 从 URL 取站点名（去 www.） */
function promptSourceFromUrl(url) {
    try {
        return new URL(url).hostname.replace(/^www\./i, '');
    } catch {
        return '';
    }
}

/**
 * 解析粘贴文本 → { label, source, sourceUrl, content, tags }。
 * 支持两种输入：
 *   1) 「头部键值 + 分隔线 + 正文」纯文本（分隔线 = 单独一行的 ≥3 个 - 或 =）
 *   2) 一体 JSON：{ title|label|name, source|author, sourceUrl|url|link, content|prompt|body, tags }
 * 解析不到已知字段时按兜底规则处理（整段链接 / 仅正文 / 无内容）。
 * @param {string} raw 粘贴文本
 * @returns {{label:string, source:string, sourceUrl:string, content:string, tags:string[]}|null} null = 无可解析内容
 */
function parsePromptImportText(raw) {
    const text = String(raw ?? '').replace(/\r\n?/g, '\n');
    const trimmed = text.trim();
    if (!trimmed) return null;

    // ── 一体 JSON ──
    if (trimmed.startsWith('{')) {
        try {
            const data = JSON.parse(trimmed);
            if (data && typeof data === 'object' && !Array.isArray(data)) {
                const pick = (...keys) => {
                    for (const key of keys) {
                        const value = data[key];
                        if (typeof value === 'string' && value.trim()) return value.trim();
                    }
                    return '';
                };
                const parsed = {
                    label: pick('title', 'label', 'name'),
                    source: pick('source', 'author'),
                    sourceUrl: pick('sourceUrl', 'source_url', 'url', 'link'),
                    content: stripPromptImportFence(pick('content', 'prompt', 'body', 'text')),
                    tags: Array.isArray(data.tags)
                        ? [...new Set(data.tags.map(t => String(t ?? '').trim()).filter(Boolean))]
                        : splitPromptImportTags(pick('tags')),
                };
                if (!parsed.label && parsed.content) parsed.label = promptLabelFromContent(parsed.content);
                return (parsed.label || parsed.content || parsed.sourceUrl) ? parsed : null;
            }
        } catch {
            // 不是合法 JSON → 落回文本格式
        }
    }

    // ── 头部键值 + 分隔线 + 正文 ──
    const result = { label: '', source: '', sourceUrl: '', content: '', tags: [] };
    const lines = text.split('\n');
    const sepIndex = lines.findIndex(line => /^\s*(?:-{3,}|={3,})\s*$/.test(line));
    const sepHeader = sepIndex >= 0 ? lines.slice(0, sepIndex) : [];
    // 分隔线只在它前面确实有已知键时才算数（否则可能是正文里的 markdown 分割线，不能切）
    const sepHeaderHasKey = sepHeader.some(line => {
        const matched = line.match(/^\s*([^:：]+)[:：]([\s\S]*)$/);
        return !!matched && !!PROMPT_IMPORT_KEYS[normalizePromptImportKey(matched[1])];
    });
    let headerLines;
    let bodyLines;

    if (sepIndex >= 0 && sepHeaderHasKey) {
        headerLines = sepHeader;
        bodyLines = lines.slice(sepIndex + 1);
    } else {
        // 无分隔线：从开头吃连续的已知键值行（跳过前导空行）
        const header = [];
        let cursor = 0;
        for (; cursor < lines.length; cursor++) {
            const line = lines[cursor];
            if (!line.trim()) {
                if (header.length) break;
                continue;
            }
            const matched = line.match(/^\s*([^:：]+)[:：]([\s\S]*)$/);
            if (!matched || !PROMPT_IMPORT_KEYS[normalizePromptImportKey(matched[1])]) break;
            header.push(line);
        }
        if (!header.length) {
            // 整段只有一个链接 → 只填来源URL + 站点名
            if (/^https?:\/\/\S+$/i.test(trimmed)) {
                result.sourceUrl = trimmed;
                result.source = promptSourceFromUrl(trimmed);
                return result;
            }
            bodyLines = lines;
        } else {
            headerLines = header;
            bodyLines = lines.slice(cursor);
        }
    }

    (headerLines || []).forEach(line => {
        const matched = line.match(/^\s*([^:：]+)[:：]([\s\S]*)$/);
        if (!matched) return;
        const field = PROMPT_IMPORT_KEYS[normalizePromptImportKey(matched[1])];
        if (!field) return;
        const value = matched[2].trim();
        if (field === 'tags') result.tags = splitPromptImportTags(value);
        else result[field] = value;
    });

    result.content = stripPromptImportFence((bodyLines || []).join('\n').trim());
    if (!result.label && result.content) result.label = promptLabelFromContent(result.content);
    return (result.label || result.content || result.sourceUrl) ? result : null;
}

/**
 * 提示词编辑弹窗（新增 / 编辑共用）
 * 标签编辑内嵌在弹窗里（参考 NAI 预设编辑）：搜索 / 全选 / 清空 / 标签云 / 新建并选中。
 * @param {object} gen 当前生成内容
 * @param {number} index 编辑时的数组下标；新增传 -1
 * @param {{label:string, source?:string, sourceUrl?:string, content:string, tags:string[]}} prompt 初始值
 */
function openPromptDialog(gen, index, prompt) {
    const isEdit = index >= 0;
    const dlg = new IframeDialog(doc);
    /** 当前生成内容里已出现过的标签（含本条自己的），供标签云列出 */
    const collectAllTags = () => {
        const set = new Set();
        (gen.prompts || []).forEach(p => (p.tags || []).forEach(t => set.add(t)));
        (prompt.tags || []).forEach(t => set.add(t));
        return [...set];
    };
    const selectedTags = new Set(prompt.tags || []);
    /** 内嵌标签编辑区（open 之后挂载，确认时读取） */
    let tagEditor = null;
    /** 可转移到的其他生成内容 */
    const otherGenerators = currentGenerators.filter(g => g.id !== gen.id);

    /** 读取「引用」配置（确认 / 转移时共用）：开关 + 包裹每条引用的前后置文本 */
    const readRefsFields = () => {
        const mode = dlg.dialogElement?.querySelector('#dlg-prompt-refs-mode')?.value === 'custom' ? 'custom' : 'none';
        return {
            refsMode: mode,
            refsPrefix: String(dlg.dialogElement?.querySelector('#dlg-prompt-refs-prefix')?.value ?? ''),
            refsSuffix: String(dlg.dialogElement?.querySelector('#dlg-prompt-refs-suffix')?.value ?? ''),
        };
    };

    /** 楼层范围基准：下拉值 'startBase-endBase'（first/target + target/latest） */
    const floorBaseVal = `${prompt.floorRange?.startBase === 'target' ? 'target' : 'first'}-${prompt.floorRange?.endBase === 'target' ? 'target' : 'latest'}`;

    dlg.open({
        title: translate(isEdit ? 'ccore_gen_prompt_edit' : 'ccore_gen_btn_add_prompt').replace(/^\+\s*/, ''),
        content: `
            <div style="display:flex;flex-direction:column;gap:10px;">
                <div class="cc-prompt-name-row">
                    <input type="text" id="dlg-prompt-label" value="${escapeHtml(prompt.label || '')}" placeholder="${escapeHtml(translate('ccore_gen_prompt_label_placeholder'))}"
                        style="flex:3 1 0;min-width:0;box-sizing:border-box;padding:8px;font-size:13px;font-family:inherit;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border-color);border-radius:6px;">
                    <input type="text" id="dlg-prompt-source" value="${escapeHtml(prompt.source || '')}" placeholder="${escapeHtml(translate('ccore_gen_prompt_source_placeholder'))}"
                        title="${escapeHtml(translate('ccore_gen_prompt_source_title'))}"
                        style="flex:2 1 0;min-width:0;box-sizing:border-box;padding:8px;font-size:13px;font-family:inherit;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border-color);border-radius:6px;">
                    <input type="text" id="dlg-prompt-source-url" value="${escapeHtml(prompt.sourceUrl || '')}" placeholder="${escapeHtml(translate('ccore_gen_prompt_source_url_placeholder'))}"
                        title="${escapeHtml(translate('ccore_gen_prompt_source_url_title'))}"
                        style="flex:3 1 0;min-width:0;box-sizing:border-box;padding:8px;font-size:13px;font-family:inherit;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border-color);border-radius:6px;">
                </div>
                <div class="cc-prompt-split">
                    <div class="cc-prompt-split-main">
                        <div class="cc-tag-editor-title">${escapeHtml(translate('ccore_gen_label_tags'))}</div>
                        <div id="dlg-prompt-tag-editor"></div>
                    </div>
                    <div class="cc-prompt-split-side">
                        <div class="cc-prompt-side-group" title="${escapeHtml(translate('ccore_gen_prompt_floor_mode_title'))}">
                            <div class="cc-tag-editor-title">${escapeHtml(translate('ccore_gen_prompt_floor_mode'))}</div>
                            <div class="cc-prompt-floor-row">
                                <select id="dlg-prompt-floor-mode" style="padding:4px 6px;font-size:13px;font-family:inherit;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border-color);border-radius:6px;">
                                    <option value="current" ${prompt.floorMode === 'latest' || prompt.floorMode === 'range' ? '' : 'selected'}>${escapeHtml(translate('ccore_gen_prompt_floor_current'))}</option>
                                    <option value="latest" ${prompt.floorMode === 'latest' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_prompt_floor_latest'))}</option>
                                    <option value="range" ${prompt.floorMode === 'range' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_prompt_floor_range'))}</option>
                                </select>
                                <span id="dlg-prompt-floor-range" title="${escapeHtml(translate('ccore_gen_prompt_floor_range_hint'))}" style="display:${prompt.floorMode === 'range' ? 'inline-flex' : 'none'};align-items:center;gap:4px;">
                                    <input type="number" id="dlg-prompt-floor-start" min="0" max="100" step="1" value="${escapeHtml(String(prompt.floorRange?.start ?? 0))}"
                                        style="width:58px;padding:4px 6px;font-size:13px;font-family:inherit;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border-color);border-radius:6px;">
                                    <span>% –</span>
                                    <input type="number" id="dlg-prompt-floor-end" min="0" max="100" step="1" value="${escapeHtml(String(prompt.floorRange?.end ?? 100))}"
                                        style="width:58px;padding:4px 6px;font-size:13px;font-family:inherit;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border-color);border-radius:6px;">
                                    <span>%</span>
                                    <select id="dlg-prompt-floor-base" title="${escapeHtml(translate('ccore_gen_prompt_floor_base_hint'))}"
                                        style="padding:4px 6px;font-size:13px;font-family:inherit;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border-color);border-radius:6px;">
                                        <option value="first-latest" ${floorBaseVal === 'first-latest' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_prompt_floor_base_first_latest'))}</option>
                                        <option value="first-target" ${floorBaseVal === 'first-target' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_prompt_floor_base_first_target'))}</option>
                                        <option value="target-latest" ${floorBaseVal === 'target-latest' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_prompt_floor_base_target_latest'))}</option>
                                        <option value="target-target" ${floorBaseVal === 'target-target' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_prompt_floor_base_target_target'))}</option>
                                    </select>
                                </span>
                            </div>
                        </div>
                        <div class="cc-prompt-side-group">
                            <div class="cc-tag-editor-title">${escapeHtml(translate('ccore_gen_prompt_refs'))}</div>
                            <div class="cc-prompt-floor-row">
                                <select id="dlg-prompt-refs-mode" style="padding:4px 6px;font-size:13px;font-family:inherit;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border-color);border-radius:6px;">
                                    <option value="none" ${prompt.refsMode === 'custom' ? '' : 'selected'}>${escapeHtml(translate('ccore_gen_prompt_refs_none'))}</option>
                                    <option value="custom" ${prompt.refsMode === 'custom' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_prompt_refs_list'))}</option>
                                </select>
                            </div>
                            <div id="dlg-prompt-refs-editor" style="display:${prompt.refsMode === 'custom' ? 'flex' : 'none'};">
                                <textarea id="dlg-prompt-refs-prefix" rows="2" placeholder="${escapeHtml(translate('ccore_gen_prompt_refs_prefix'))}"
                                    style="width:100%;box-sizing:border-box;padding:6px;font-size:12px;font-family:inherit;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border-color);border-radius:6px;resize:vertical;">${escapeHtml(prompt.refsPrefix || '')}</textarea>
                                <textarea id="dlg-prompt-refs-suffix" rows="2" placeholder="${escapeHtml(translate('ccore_gen_prompt_refs_suffix'))}"
                                    style="width:100%;box-sizing:border-box;padding:6px;font-size:12px;font-family:inherit;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border-color);border-radius:6px;resize:vertical;">${escapeHtml(prompt.refsSuffix || '')}</textarea>
                            </div>
                        </div>
                        <div class="cc-prompt-side-group cc-prompt-side-bottom">
                            <div class="cc-tag-editor-title">${escapeHtml(translate('ccore_gen_prompt_parse'))}</div>
                            <div class="cc-prompt-parse-row">
                                <textarea id="dlg-prompt-parse-input" rows="1" placeholder="${escapeHtml(translate('ccore_gen_prompt_parse_ph'))}"></textarea>
                                ${canReadClipboard() ? `<button type="button" class="btn-secondary cc-prompt-parse-btn" id="dlg-prompt-paste-btn" title="${escapeHtml(translate('ccore_gen_prompt_paste_btn_title'))}">${escapeHtml(translate('ccore_gen_prompt_paste'))}</button>` : ''}
                                <button type="button" class="btn-secondary cc-prompt-parse-btn" id="dlg-prompt-parse-btn" title="${escapeHtml(translate('ccore_gen_prompt_parse_btn_title'))}">${escapeHtml(translate('ccore_gen_prompt_parse'))}</button>
                            </div>
                        </div>
                        <div class="cc-prompt-side-group">
                            <div class="cc-tag-editor-title">${escapeHtml(translate('ccore_gen_prompt_actions'))}</div>
                            <div class="cc-prompt-actions">
                                ${isEdit && otherGenerators.length > 0 ? `
                                <div class="cc-prompt-transfer">
                                    <span class="cc-prompt-transfer-label">${escapeHtml(translate('ccore_gen_prompt_transfer_to'))}</span>
                                    <select id="dlg-prompt-transfer-target">
                                        ${otherGenerators.map(g => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.displayName || g.name || '')}</option>`).join('')}
                                    </select>
                                    <button type="button" class="btn-secondary" id="dlg-prompt-transfer-btn">${escapeHtml(translate('ccore_gen_prompt_transfer'))}</button>
                                </div>` : ''}
                                <button type="button" class="btn-secondary" id="dlg-prompt-copy">${escapeHtml(translate('ccore_gen_prompt_copy'))}</button>
                            </div>
                        </div>
                    </div>
                </div>
                <textarea id="dlg-prompt-content" rows="8" placeholder="${escapeHtml(translate('ccore_gen_prompt_content_placeholder'))}"
                    style="width:100%;box-sizing:border-box;padding:8px;font-size:13px;font-family:inherit;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border-color);border-radius:6px;resize:vertical;">${escapeHtml(prompt.content || '')}</textarea>
            </div>
        `,
        buttons: [
            ...(isEdit ? [{
                text: translate('ccore_gen_title_delete'),
                className: 'btn-secondary',
                align: 'left',
                onClick: async () => {
                    const confirmed = await confirmWithDialog(doc, {
                        title: translate('ccore_gen_prompt_edit'),
                        message: translate('ccore_gen_prompt_confirm_delete'),
                        confirmText: translate('ccore_gen_title_delete'),
                        cancelText: translate('ccore_btn_cancel'),
                    });
                    if (!confirmed) return;
                    gen.prompts.splice(index, 1);
                    if (gen.activePromptId === prompt.id) {
                        gen.activePromptId = gen.prompts[0]?.id || '';
                    }
                    dlg.close();
                    renderPrompts(gen);
                    renderGeneratorList();
                    checkForChanges();
                },
            }] : []),
            { text: translate('ccore_btn_cancel'), className: 'btn-secondary', onClick: () => dlg.close() },
            {
                text: translate('ccore_btn_confirm'),
                className: 'btn-primary',
                onClick: () => {
                    const labelEl = dlg.dialogElement?.querySelector('#dlg-prompt-label');
                    const sourceEl = dlg.dialogElement?.querySelector('#dlg-prompt-source');
                    const sourceUrlEl = dlg.dialogElement?.querySelector('#dlg-prompt-source-url');
                    const contentEl = dlg.dialogElement?.querySelector('#dlg-prompt-content');
                    const floorModeEl = dlg.dialogElement?.querySelector('#dlg-prompt-floor-mode');
                    const label = (labelEl?.value || '').trim();
                    const source = (sourceEl?.value || '').trim();
                    const sourceUrl = (sourceUrlEl?.value || '').trim();
                    const content = (contentEl?.value || '').trim();
                    const modeVal = floorModeEl?.value;
                    const floorMode = modeVal === 'latest' ? 'latest' : (modeVal === 'range' ? 'range' : 'current');
                    // 指定楼层的百分比范围（0–100），仅在 range 模式生效
                    const readPct = (sel, fallback) => {
                        const n = Number(dlg.dialogElement?.querySelector(sel)?.value);
                        return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : fallback;
                    };
                    // 百分比范围 + 基准（0%/100% 分别对应最旧楼层 / 生成楼层的上一层 / 最新楼层）
                    const baseVal = String(dlg.dialogElement?.querySelector('#dlg-prompt-floor-base')?.value || 'first-latest');
                    const [startBase, endBase] = baseVal === 'first-target' ? ['first', 'target']
                        : baseVal === 'target-latest' ? ['target', 'latest']
                            : baseVal === 'target-target' ? ['target', 'target']
                                : ['first', 'latest'];
                    const floorRange = {
                        start: readPct('#dlg-prompt-floor-start', 0),
                        end: readPct('#dlg-prompt-floor-end', 100),
                        startBase,
                        endBase,
                    };
                    const tags = tagEditor ? tagEditor.getSelected() : [...selectedTags];
                    const { refsMode, refsPrefix, refsSuffix } = readRefsFields();
                    if (!label && !content) {
                        showToast(translate('ccore_gen_prompt_empty_hint'), 'warning');
                        return;
                    }
                    if (isEdit) {
                        if (!gen.prompts?.[index]) {
                            dlg.close();
                            return;
                        }
                        gen.prompts[index].label = label;
                        gen.prompts[index].source = source;
                        gen.prompts[index].sourceUrl = sourceUrl;
                        gen.prompts[index].content = content;
                        gen.prompts[index].tags = tags;
                        gen.prompts[index].floorMode = floorMode;
                        gen.prompts[index].floorRange = floorRange;
                        gen.prompts[index].refsMode = refsMode;
                        gen.prompts[index].refsPrefix = refsPrefix;
                        gen.prompts[index].refsSuffix = refsSuffix;
                        dlg.close();
                        renderPrompts(gen);
                        checkForChanges();
                        return;
                    }
                    gen.prompts = gen.prompts || [];
                    const newId = createPromptId();
                    gen.prompts.push({ id: newId, label, source, sourceUrl, content, tags, floorMode, floorRange, refsMode, refsPrefix, refsSuffix });
                    // 没有「当前条目」时用第一条兜底（指定条目模式才用得到）
                    if (!gen.activePromptId) gen.activePromptId = newId;
                    // 排序模式可变，新条目位置不固定 → 只清掉标签筛选，不跳页/不滚动
                    promptTagFilter = '';
                    dlg.close();
                    renderPrompts(gen);
                    checkForChanges();
                },
            },
        ],
    });

    // 引用：右栏开关（无引用 / 自定引用）；开启后只需前后置文本（具体引用在生成弹窗里选，直连生成随机）
    const refsModeSel = dlg.dialogElement?.querySelector('#dlg-prompt-refs-mode');
    const refsEditorEl = dlg.dialogElement?.querySelector('#dlg-prompt-refs-editor');
    refsModeSel?.addEventListener('change', () => {
        if (refsEditorEl) refsEditorEl.style.display = refsModeSel.value === 'custom' ? 'flex' : 'none';
    });

    // 楼层记忆：切到「指定楼层」时显示百分比范围输入
    const floorModeSel = dlg.dialogElement?.querySelector('#dlg-prompt-floor-mode');
    const floorRangeWrap = dlg.dialogElement?.querySelector('#dlg-prompt-floor-range');
    if (floorModeSel && floorRangeWrap) {
        floorModeSel.addEventListener('change', () => {
            floorRangeWrap.style.display = floorModeSel.value === 'range' ? 'inline-flex' : 'none';
        });
    }

    // 标签编辑：内嵌在弹窗里（仿 NAI 预设编辑：已选展示 + 标签池 + 新建并选中）
    const tagEditorEl = dlg.dialogElement?.querySelector('#dlg-prompt-tag-editor');
    // 标签区需要更多横向空间，弹窗适当加宽（默认 520px）
    const dlgContentEl = dlg.dialogElement?.querySelector('.iframe-dialog-content');
    if (dlgContentEl) dlgContentEl.style.width = 'min(94%, 640px)';
    if (tagEditorEl) {
        tagEditor = mountTagEditor(doc, tagEditorEl, { allTags: collectAllTags(), selected: [...selectedTags] });
    }

    // 解析组：同一行（textarea + 粘贴 + 解析）；解析成功即清空 textarea
    const parseInputEl = dlg.dialogElement?.querySelector('#dlg-prompt-parse-input');
    const pasteBtn = dlg.dialogElement?.querySelector('#dlg-prompt-paste-btn');
    const parseBtn = dlg.dialogElement?.querySelector('#dlg-prompt-parse-btn');
    if (pasteBtn && parseInputEl) {
        pasteBtn.addEventListener('click', () => pasteIntoTextarea(parseInputEl));
    }
    if (parseBtn && parseInputEl) {
        parseBtn.addEventListener('click', () => {
            const parsed = parsePromptImportText(parseInputEl.value);
            if (!parsed) {
                showToast(translate('ccore_gen_prompt_parse_empty'), 'warning');
                return;
            }
            // 解析到的字段覆盖，解析不到的保留原值（空正文不动正文）
            const fill = (selector, value) => {
                const el = dlg.dialogElement?.querySelector(selector);
                if (el && value) el.value = value;
            };
            fill('#dlg-prompt-label', parsed.label);
            fill('#dlg-prompt-source', parsed.source);
            fill('#dlg-prompt-source-url', parsed.sourceUrl);
            fill('#dlg-prompt-content', parsed.content);
            // 标签：与已选合并后重挂标签编辑区（解析不到标签则不动）
            if (parsed.tags.length && tagEditorEl) {
                const merged = [...new Set([...(tagEditor ? tagEditor.getSelected() : []), ...parsed.tags])];
                tagEditor = mountTagEditor(doc, tagEditorEl, { allTags: collectAllTags(), selected: merged });
            }
            parseInputEl.value = '';
            showToast(translate('ccore_gen_prompt_parse_done'), 'info');
        });
    }

    // 转移提示词到其他生成内容：先应用弹窗内的未保存修改，再移动
    const transferBtn = dlg.dialogElement?.querySelector('#dlg-prompt-transfer-btn');
    if (transferBtn) {
        transferBtn.addEventListener('click', () => {
            const targetId = dlg.dialogElement?.querySelector('#dlg-prompt-transfer-target')?.value;
            const target = currentGenerators.find(g => String(g.id) === String(targetId));
            const current = gen.prompts?.[index];
            if (!target || !current) return;
            current.label = (dlg.dialogElement?.querySelector('#dlg-prompt-label')?.value || '').trim();
            current.source = (dlg.dialogElement?.querySelector('#dlg-prompt-source')?.value || '').trim();
            current.sourceUrl = (dlg.dialogElement?.querySelector('#dlg-prompt-source-url')?.value || '').trim();
            current.content = (dlg.dialogElement?.querySelector('#dlg-prompt-content')?.value || '').trim();
            current.tags = tagEditor ? tagEditor.getSelected() : [...selectedTags];
            const refsFields = readRefsFields();
            current.refsMode = refsFields.refsMode;
            current.refsPrefix = refsFields.refsPrefix;
            current.refsSuffix = refsFields.refsSuffix;
            const [moved] = gen.prompts.splice(index, 1);
            if (gen.activePromptId === moved.id) gen.activePromptId = gen.prompts[0]?.id || '';
            target.prompts = Array.isArray(target.prompts) ? target.prompts : [];
            if (!moved.id) moved.id = createPromptId();
            target.prompts.push(moved);
            if (!target.activePromptId) target.activePromptId = moved.id;
            dlg.close();
            renderPrompts(gen);
            renderGeneratorList();
            checkForChanges();
            showToast(translate('ccore_gen_prompt_transfer_done'), 'info');
        });
    }

    // 提示词正文：悬浮复制按钮（HTTP 局域网下 clipboard 不可用，回退 execCommand）
    const copyBtn = dlg.dialogElement?.querySelector('#dlg-prompt-copy');
    const copySourceEl = dlg.dialogElement?.querySelector('#dlg-prompt-content');
    if (copyBtn && copySourceEl) {
        copyBtn.addEventListener('click', async () => {
            const text = copySourceEl.value || '';
            if (!text) return;
            try {
                if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(text);
                } else {
                    throw new Error('clipboard unavailable');
                }
            } catch (e) {
                const ta = doc.createElement('textarea');
                ta.value = text;
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                doc.body.appendChild(ta);
                ta.select();
                try { doc.execCommand('copy'); } catch (_) { /* 忽略 */ }
                ta.remove();
            }
            showToast(translate('ccore_gen_prompt_copied'), 'info');
        });
    }
}

/**
 * 标签管理（参考 NAI 预设切换的标签管理）：列出全部生成内容里用到的标签，支持行内重命名、删除。
 * 只修改内存里的 currentGenerators，持久化仍走编辑器「保存」按钮。
 */
function openTagManager() {
    /** 统计标签使用处数：tag → 使用该标签的提示词条数（同一提示词重复标签只算一次） */
    const countUsages = () => {
        const map = new Map();
        currentGenerators.forEach(g => (g.prompts || []).forEach(p => {
            [...new Set(p.tags || [])].forEach(t => map.set(t, (map.get(t) || 0) + 1));
        }));
        return map;
    };

    const dlg = new IframeDialog(doc);
    const LIST_ID = 'cc-tag-manage-list';

    const renderRows = () => {
        const listEl = dlg.dialogElement?.querySelector(`#${LIST_ID}`);
        if (!listEl) return;
        const usage = [...countUsages().entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh'));
        listEl.innerHTML = usage.length
            ? usage.map(([tag, count]) => `
                <div class="cc-tag-manage-row" data-tag="${escapeHtml(tag)}">
                    <span class="cc-tag-manage-name" title="${escapeHtml(tag)}">${escapeHtml(tag)}</span>
                    <span class="cc-tag-manage-usage">${escapeHtml((translate('ccore_gen_tag_manage_usage') || '{{count}} 处使用').replace('{{count}}', String(count)))}</span>
                    <button type="button" class="btn-secondary cc-tag-manage-btn" data-act="rename">${escapeHtml(translate('ccore_gen_tag_manage_rename'))}</button>
                    <button type="button" class="btn-secondary cc-tag-manage-btn" data-act="delete">${escapeHtml(translate('ccore_gen_title_delete'))}</button>
                </div>
            `).join('')
            : `<div class="cc-tag-manage-empty">${escapeHtml(translate('ccore_gen_tag_manage_empty'))}</div>`;
    };

    dlg.open({
        title: translate('ccore_gen_tag_manage_title'),
        content: `<div class="cc-tag-manage"><div class="cc-tag-manage-list" id="${LIST_ID}"></div></div>`,
        buttons: [
            { text: translate('ccore_btn_close'), className: 'btn-secondary', onClick: (d) => d.close() },
        ],
    });

    const root = dlg.dialogElement;
    if (!root) return;

    /** 改动后刷新管理列表 + 详情页（标签筛选/列表/变更检测） */
    const refreshAfterChange = () => {
        renderRows();
        renderGeneratorDetail();
        checkForChanges();
    };

    root.querySelector(`#${LIST_ID}`)?.addEventListener('click', async (e) => {
        const row = e.target.closest('.cc-tag-manage-row');
        const act = e.target.closest('button')?.dataset.act;
        const tag = row?.dataset.tag;
        if (!row || !act || !tag) return;

        if (act === 'delete') {
            const confirmed = await confirmWithDialog(doc, {
                title: translate('ccore_gen_tag_manage_title'),
                message: (translate('ccore_gen_tag_manage_confirm_delete') || '确定删除标签「{{tag}}」？将从所有提示词中移除。').replace('{{tag}}', tag),
                confirmText: translate('ccore_gen_title_delete'),
                cancelText: translate('ccore_btn_cancel'),
            });
            if (!confirmed) return;
            currentGenerators.forEach(g => (g.prompts || []).forEach(p => {
                if (Array.isArray(p.tags)) p.tags = p.tags.filter(t => t !== tag);
            }));
            if (promptTagFilter === tag) promptTagFilter = '';
            refreshAfterChange();
            return;
        }

        // 重命名：行内输入
        if (row.querySelector('.cc-tag-manage-input')) return;
        const nameEl = row.querySelector('.cc-tag-manage-name');
        if (!nameEl) return;
        const input = doc.createElement('input');
        input.type = 'text';
        input.className = 'cc-tag-manage-input';
        input.value = tag;
        nameEl.replaceWith(input);
        row.querySelector('.cc-tag-manage-usage')?.remove();
        row.querySelectorAll('.cc-tag-manage-btn').forEach(b => b.remove());

        const okBtn = doc.createElement('button');
        okBtn.type = 'button';
        okBtn.className = 'btn-secondary cc-tag-manage-btn';
        okBtn.textContent = translate('ccore_btn_confirm');
        const cancelBtn = doc.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn-secondary cc-tag-manage-btn';
        cancelBtn.textContent = translate('ccore_btn_cancel');
        row.appendChild(okBtn);
        row.appendChild(cancelBtn);
        input.focus();
        input.select();

        const applyRename = () => {
            const newTag = String(input.value || '').trim();
            if (!newTag || newTag === tag) {
                refreshAfterChange();
                return;
            }
            currentGenerators.forEach(g => (g.prompts || []).forEach(p => {
                if (Array.isArray(p.tags) && p.tags.includes(tag)) {
                    p.tags = [...new Set(p.tags.map(t => (t === tag ? newTag : t)))];
                }
            }));
            if (promptTagFilter === tag) promptTagFilter = newTag;
            refreshAfterChange();
        };
        okBtn.addEventListener('click', applyRename);
        cancelBtn.addEventListener('click', () => refreshAfterChange());
        input.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
                ev.preventDefault();
                applyRename();
            } else if (ev.key === 'Escape') {
                ev.preventDefault();
                refreshAfterChange();
            }
        });
    });

    // 初始渲染（open 后 dialogElement 才存在）
    renderRows();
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
    promptPage = 0;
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