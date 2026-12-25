/**
 * 模块详情渲染器
 * 负责渲染模块详情页（属性设置 + 变量列表），处理表单联动和实时数据更新
 */

import { translate } from '../../../../../../i18n.js';
import { renderVariableList } from './VariableListRenderer.js';
import { generateModuleStylesText, parseAndApplyModuleStylesText, generateModulePromptText } from '../../modules/promptGenerator.js';
import { IframeDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';

/**
 * 渲染模块详情页
 * @param {Object} module 模块对象
 * @param {number} index 模块在列表中的索引
 * @param {Document} doc iframe 的 document 对象
 * @param {Function} checkForChanges 检查变更的回调函数
 * @param {Function} deleteModule 删除模块的回调函数
 * @param {Function} renderModuleList 重新渲染模块列表的回调函数
 * @param {string} activeDetailTab 当前活动的详情页Tab ID
 * @param {Function} onTabChange Tab切换时的回调函数，参数为新的Tab ID
 * @param {Array} allModules 全部模块列表（用于变量跨模块复制），可选
 * @param {Function} refreshSidebar 重建侧边栏的回调（变量数量变化后同步侧边栏计数），可选
 */
export function renderModuleDetail(module, index, doc, checkForChanges, deleteModule, renderModuleList, activeDetailTab = 'module-detail-settings', onTabChange = null, allModules = [], refreshSidebar = null, setSelectedId = null, toggleArchiveModule = null) {
    const container = doc.querySelector('.module-detail-panel .detail-content');
    const isArchived = module?.archived === true;

    container.innerHTML = `
        <div class="settings-container module-detail-view">
            <!-- Tab Navigation -->
            <div class="detail-tabs">
                <div class="sticky-title-group">
                    <button id="btn-back-to-list" class="mobile-only btn-back-icon" title="${translate('ccore_title_back_to_list')}">❮</button>
                    <span class="sticky-module-name" title="${module.displayName || module.name}">${module.displayName || module.name}</span>
                    <button type="button" id="btn-archive-module" class="btn-delete-small" title="${isArchived ? '取消归档（恢复到活跃模块列表）' : '归档模块（停用提示词与生成，老聊天历史条目仍按样式渲染）'}">${isArchived ? '♻️' : '📦'}</button>
                    <button id="btn-delete-module" class="btn-delete-small" title="${translate('ccore_title_delete_module')}">🗑️</button>
                </div>
                <div class="detail-tab-item ${activeDetailTab === 'module-detail-settings' ? 'active' : ''}" data-target="module-detail-settings" data-i18n="ccore_title_module_attributes">${translate('ccore_title_module_attributes')}</div>
                <div class="detail-tab-item ${activeDetailTab === 'module-detail-variables' ? 'active' : ''}" data-target="module-detail-variables" data-i18n="ccore_title_variables">${translate('ccore_title_variables')}</div>
            </div>

            <!-- Tab Panel: Settings -->
            <div id="module-detail-settings" class="detail-tab-panel ${activeDetailTab === 'module-detail-settings' ? 'active' : ''}">
                ${isArchived ? '<div style="margin-bottom:10px;padding:7px 10px;border:1px solid rgba(217,119,6,0.35);background:rgba(217,119,6,0.08);border-radius:6px;font-size:12px;line-height:1.45;">已归档：不会进入提示词与新生成；老聊天中已有的该模块历史条目仍继续按样式渲染。</div>' : ''}
                <div class="form-grid cc-form-section">
                    <!-- 基础信息 -->
                    <div class="form-section-title">${translate('ccore_title_edit_module')}</div>

                    <div class="form-group">
                        <label>${translate('ccore_label_name')}</label>
                        <input type="text" id="edit-name" value="${module.name}">
                    </div>

                    <div class="form-group">
                        <label>${translate('ccore_label_display_name')}</label>
                        <input type="text" id="edit-display-name" value="${module.displayName}">
                    </div>

                    <div class="form-group form-full-width">
                        <label>${translate('ccore_label_compatible_modules')}</label>
                        <input type="text" id="edit-compatible-modules" value="${(module.compatibleModuleNames || []).join(',')}" placeholder="${translate('ccore_placeholder_compatible_modules')}">
                    </div>
                </div>

                <div class="form-grid cc-form-section">
                    <!-- 模块属性 -->
                    <div class="form-section-title">${translate('ccore_title_module_attributes')}</div>
                    <div class="form-group form-full-width module-toggles" style="margin-bottom: 15px;">
                        <button id="btn-edit-include-in-module-data" class="btn-text-toggle ${module.includeInModuleData ? 'active' : ''}">
                            <input type="checkbox" ${module.includeInModuleData ? 'checked' : ''}>
                            ${translate('ccore_label_include_in_module_data')}
                        </button>
                        <button id="btn-edit-external" class="btn-text-toggle ${module.isExternalDisplay ? 'active' : ''}">
                            <input type="checkbox" ${module.isExternalDisplay ? 'checked' : ''}>
                            ${translate('ccore_label_external')}
                        </button>
                        <button id="btn-edit-time-reference-standard" class="btn-text-toggle ${module.timeReferenceStandard ? 'active' : ''}">
                            <input type="checkbox" ${module.timeReferenceStandard ? 'checked' : ''}>
                            ${translate('ccore_label_time_ref')}
                        </button>
                        <button id="btn-edit-summary-mode" class="btn-text-toggle ${module.summaryMode ? 'active' : ''}">
                            <input type="checkbox" ${module.summaryMode ? 'checked' : ''}>
                            ${translate('ccore_label_summary_mode')}
                        </button>
                    </div>
                </div>

                <div class="form-grid cc-form-section">
                    <!-- 行为设置 -->
                    <div class="form-section-title">${translate('ccore_title_behavior_settings')}</div>

                    <div class="form-group">
                        <label>${translate('ccore_label_output_pos')}</label>
                        <div style="display: flex; gap: 10px; flex: 1;">
                            <select id="edit-output-pos" style="flex: 1;">
                                <option value="after_body" ${module.outputPosition === 'after_body' ? 'selected' : ''}>${translate('ccore_option_after_body')}</option>
                                <option value="body" ${module.outputPosition === 'body' ? 'selected' : ''}>${translate('ccore_option_body')}</option>
                                <option value="body_start" ${module.outputPosition === 'body_start' ? 'selected' : ''}>${translate('ccore_option_body_start')}</option>
                                <option value="body_dynamic" ${module.outputPosition === 'body_dynamic' ? 'selected' : ''}>${translate('ccore_option_body_dynamic')}</option>
                                <option value="body_end" ${module.outputPosition === 'body_end' ? 'selected' : ''}>${translate('ccore_option_body_end')}</option>
                                <option value="body_surround" ${module.outputPosition === 'body_surround' ? 'selected' : ''}>${translate('ccore_option_body_surround')}</option>
                                <option value="specific_position" ${module.outputPosition === 'specific_position' ? 'selected' : ''}>${translate('ccore_option_specific_position')}</option>
                                <option value="embedded" ${module.outputPosition === 'embedded' ? 'selected' : ''}>${translate('ccore_option_embedded')}</option>
                            </select>
                            <input type="text" id="edit-prompt-position" value="${module.positionPrompt || ''}" placeholder="${translate('ccore_label_prompt_position')}" style="flex: 1; display: none;">
                        </div>
                    </div>

                    <div class="form-group">
                        <label>${translate('ccore_label_output_mode')}</label>
                        <select id="edit-output-mode">
                            <option value="full" ${module.outputMode === 'full' ? 'selected' : ''}>${translate('ccore_option_full')}</option>
                            <option value="incremental" ${module.outputMode === 'incremental' ? 'selected' : ''}>${translate('ccore_option_incremental')}</option>
                        </select>
                    </div>

                    <div class="form-group">
                        <label>${translate('ccore_label_range_mode')}</label>
                        <div style="display: flex; gap: 10px;">
                            <select id="edit-range-mode" style="flex: 1; padding: 8px; background: var(--bg-input); border: 1px solid var(--border-color); color: var(--text-input); border-radius: 4px;">
                                <option value="unlimited" ${module.rangeMode === 'unlimited' ? 'selected' : ''}>${translate('ccore_option_unlimited')}</option>
                                <option value="specified" ${module.rangeMode === 'specified' ? 'selected' : ''}>${translate('ccore_option_specified')}</option>
                                <option value="range" ${module.rangeMode === 'range' ? 'selected' : ''}>${translate('ccore_option_range')}</option>
                            </select>
                            <input type="number" id="edit-item-min" value="${module.itemMin || 0}" placeholder="${translate('ccore_label_item_min')}" style="width: 70px; padding: 8px; background: var(--bg-input); border: 1px solid var(--border-color); color: var(--text-input); border-radius: 4px; display: none;">
                            <input type="number" id="edit-item-max" value="${module.itemMax || 1}" placeholder="${translate('ccore_label_item_max')}" style="width: 70px; padding: 8px; background: var(--bg-input); border: 1px solid var(--border-color); color: var(--text-input); border-radius: 4px; display: none;">
                        </div>
                    </div>
                </div>

                <div class="form-grid cc-form-section">
                    <!-- 提示词保留 -->
                    <div class="form-section-title" id="retain-settings-title">${translate('ccore_title_retain_settings')}</div>

                    <div class="form-group">
                        <label>${translate('ccore_label_retain_mode')}</label>
                        <div style="display: flex; gap: 10px;">
                            <select id="edit-retain-mode" style="flex: 1; padding: 8px; background: var(--bg-input); border: 1px solid var(--border-color); color: var(--text-input); border-radius: 4px;">
                                <option value="floor" ${module.retainMode !== 'count' && module.retainMode !== 'variable' ? 'selected' : ''}>${translate('ccore_option_retain_floor')}</option>
                                <option value="count" ${module.retainMode === 'count' ? 'selected' : ''}>${translate('ccore_option_retain_count')}</option>
                                <option value="variable" ${module.retainMode === 'variable' ? 'selected' : ''}>${translate('ccore_option_retain_variable')}</option>
                            </select>
                            <input type="number" id="edit-retain-layers" value="${module.retainLayers !== undefined ? module.retainLayers : -1}" placeholder="${translate('ccore_label_retain_layers')}" style="width: 70px; padding: 8px; background: var(--bg-input); border: 1px solid var(--border-color); color: var(--text-input); border-radius: 4px; display: none;">
                            <input type="number" id="edit-retain-count" value="${module.retainCount !== undefined ? module.retainCount : -1}" placeholder="${translate('ccore_label_retain_count')}" style="width: 70px; padding: 8px; background: var(--bg-input); border: 1px solid var(--border-color); color: var(--text-input); border-radius: 4px; display: none;">
                        </div>
                    </div>

                    <div class="form-group" id="retain-group-by-group">
                        <label>${translate('ccore_label_retain_group_by')}</label>
                        <select id="edit-retain-group-by" style="padding: 8px; background: var(--bg-input); border: 1px solid var(--border-color); color: var(--text-input); border-radius: 4px;">
                            <option value="">${translate('ccore_option_retain_group_none')}</option>
                            ${(module.variables || []).filter(v => v.enabled !== false).map(v => `<option value="${v.name}" ${module.retainGroupBy === v.name ? 'selected' : ''}>${v.displayName || v.name}</option>`).join('')}
                        </select>
                    </div>

                    <div class="form-group" id="retain-layer-basis-group">
                        <label>${translate('ccore_label_retain_layer_basis')}</label>
                        <select id="edit-retain-layer-basis" style="padding: 8px; background: var(--bg-input); border: 1px solid var(--border-color); color: var(--text-input); border-radius: 4px;">
                            <option value="chat" ${module.retainLayerBasis !== 'module' && module.retainLayerBasis !== 'module-appearance' ? 'selected' : ''}>${translate('ccore_option_retain_basis_chat')}</option>
                            <option value="module" ${module.retainLayerBasis === 'module' ? 'selected' : ''}>${translate('ccore_option_retain_basis_module')}</option>
                            <option value="module-appearance" ${module.retainLayerBasis === 'module-appearance' ? 'selected' : ''}>${translate('ccore_option_retain_basis_appearance')}</option>
                        </select>
                    </div>

                    <!-- 排序（属于提示词保留的一部分） -->
                    <div class="form-group">
                        <label>${translate('ccore_label_sort_priority')}</label>
                        <select id="edit-sort-priority" style="padding: 8px; background: var(--bg-input); border: 1px solid var(--border-color); color: var(--text-input); border-radius: 4px;">
                            <option value="auto" ${module.sortPriority !== 'identifier' && module.sortPriority !== 'floor' ? 'selected' : ''}>${translate('ccore_option_sort_auto')}</option>
                            <option value="identifier" ${module.sortPriority === 'identifier' ? 'selected' : ''}>${translate('ccore_option_sort_identifier')}</option>
                            <option value="floor" ${module.sortPriority === 'floor' ? 'selected' : ''}>${translate('ccore_option_sort_floor')}</option>
                        </select>
                    </div>
                </div>

                <div class="form-grid cc-form-section">
                    <!-- 提示词设置 -->
                    <div class="form-section-title" style="display:flex;align-items:center;gap:6px;">
                        <span>${translate('ccore_title_prompt_config')}</span>
                        <button id="btn-copy-module-prompt" class="copy-styles-btn" title="${translate('ccore_title_copy_prompt')}">⧉</button>
                    </div>

                    <div class="form-group form-full-width">
                        <label>${translate('ccore_label_prompt_timing')}</label>
                        <textarea id="edit-prompt-timing" rows="2">${module.timingPrompt || ''}</textarea>
                    </div>

                    <div class="form-group form-full-width">
                        <label>${translate('ccore_label_prompt_gen')}</label>
                        <textarea id="edit-prompt" rows="2">${module.prompt || ''}</textarea>
                    </div>

                    <div class="form-group form-full-width">
                        <label>${translate('ccore_label_prompt_usage')}</label>
                        <textarea id="edit-prompt-content" rows="2">${module.contentPrompt || ''}</textarea>
                    </div>
                </div>

                <div class="form-grid cc-form-section">
                    <!-- 样式设置 -->
                    <div class="form-section-title" style="display:flex;align-items:center;gap:6px;">
                        <span>${translate('ccore_title_style_config')}</span>
                        <label class="styles-include-label" title="${translate('ccore_title_include_container_hint')}">
                            <input type="checkbox" id="chk-include-container">
                            <span class="styles-include-text">${translate('ccore_title_include_container')}</span>
                        </label>
                        <button id="btn-copy-module-styles" class="copy-styles-btn" title="${translate('ccore_title_copy_styles')}">⧉</button>
                        <button id="btn-import-module-styles" class="copy-styles-btn" title="${translate('ccore_title_import_styles')}">⤓</button>
                    </div>

                    <div class="form-group form-full-width">
                        <label>${translate('ccore_label_styles_custom')}</label>
                        <textarea id="edit-styles-custom" rows="2">${module.customStyles || ''}</textarea>
                    </div>
                    <div class="form-group form-full-width">
                        <label>${translate('ccore_label_styles_container')}</label>
                        <textarea id="edit-styles-container" rows="2">${module.containerStyles || ''}</textarea>
                    </div>
                    <div class="form-group form-full-width">
                        <label>${translate('ccore_label_styles_external')}</label>
                        <textarea id="edit-styles-external" rows="2">${module.externalStyles || ''}</textarea>
                    </div>
                </div>
            </div>

            <!-- Tab Panel: Variables -->
            <div id="module-detail-variables" class="detail-tab-panel ${activeDetailTab === 'module-detail-variables' ? 'active' : ''}">
                <div class="form-section-title section-header variable-sticky-header">
                    <span>${translate('ccore_title_variables')}</span>
                    <span class="variable-count" id="variable-count"></span>
                    <button id="btn-add-variable" class="btn-secondary">
                        + ${translate('ccore_btn_add_variable')}
                    </button>
                </div>
                <div class="form-full-width" id="variable-list-container">
                </div>
            </div>

            <div class="spacer-bottom"></div>
        </div>
    `;

    // 渲染变量列表
    renderVariableList(module, doc.getElementById('variable-list-container'), doc, checkForChanges, allModules, -1, refreshSidebar);

    // 绑定 Tab 切换事件（限定在模块详情容器内，避免误绑定/误清理 generator 等其他详情页的 tab 与面板）
    const tabs = container.querySelectorAll('.detail-tab-item');
    const panels = container.querySelectorAll('.detail-tab-panel');
    tabs.forEach(tab => {
        tab.addEventListener('click', () => {
            tabs.forEach(t => t.classList.remove('active'));
            panels.forEach(p => p.classList.remove('active'));
            tab.classList.add('active');
            const targetPanel = doc.getElementById(tab.getAttribute('data-target'));
            if (targetPanel) targetPanel.classList.add('active');
            if (onTabChange) onTabChange(tab.getAttribute('data-target'));
        });
    });

    // 处理 Range Mode 联动
    const rangeModeSelect = doc.getElementById('edit-range-mode');
    const itemMinInput = doc.getElementById('edit-item-min');
    const itemMaxInput = doc.getElementById('edit-item-max');

    // 处理 Output Position 联动
    const outputPosSelect = doc.getElementById('edit-output-pos');
    const positionPromptInput = doc.getElementById('edit-prompt-position');

    // 处理 Output Mode 联动
    const outputModeSelect = doc.getElementById('edit-output-mode');
    const retainLayersInput = doc.getElementById('edit-retain-layers');
    const retainModeSelect = doc.getElementById('edit-retain-mode');
    const retainCountInput = doc.getElementById('edit-retain-count');

    const updateRangeInputs = () => {
        const mode = rangeModeSelect.value;
        itemMinInput.style.display = mode === 'range' ? 'block' : 'none';
        itemMaxInput.style.display = (mode === 'specified' || mode === 'range') ? 'block' : 'none';
    };

    const updateOutputPosInputs = () => {
        const pos = outputPosSelect.value;
        positionPromptInput.style.display = pos === 'specific_position' ? 'block' : 'none';
    };

    const updateRetainModeInputs = () => {
        const mode = retainModeSelect.value;
        // 层数输入仅 floor 用；条数输入 count / variable 都用（variable 是每组的保留条数）
        retainLayersInput.style.display = mode === 'floor' ? 'block' : 'none';
        retainCountInput.style.display = (mode === 'count' || mode === 'variable') ? 'block' : 'none';
        // 分组变量只在「按变量」时显示；层数基准只在「按层数」时显示
        const groupByGroup = doc.getElementById('retain-group-by-group');
        if (groupByGroup) groupByGroup.style.display = mode === 'variable' ? '' : 'none';
        const basisGroup = doc.getElementById('retain-layer-basis-group');
        if (basisGroup) basisGroup.style.display = mode === 'floor' ? '' : 'none';
    };

    const updateOutputModeInputs = () => {
        const mode = outputModeSelect.value;
        // retain 相关（mode/layers/count/group-by/basis）只在 full 模式显示
        const modeGroup = retainModeSelect.closest('.form-group');
        if (modeGroup) modeGroup.style.display = mode === 'full' ? '' : 'none';
        const retainTitle = doc.getElementById('retain-settings-title');
        if (retainTitle) retainTitle.style.display = mode === 'full' ? '' : 'none';
        if (mode !== 'full') {
            ['retain-group-by-group', 'retain-layer-basis-group'].forEach(id => {
                const el = doc.getElementById(id);
                if (el) el.style.display = 'none';
            });
            return;
        }
        updateRetainModeInputs();
    };

    updateRangeInputs();
    updateOutputPosInputs();
    updateOutputModeInputs();

    rangeModeSelect.addEventListener('change', updateRangeInputs);
    outputPosSelect.addEventListener('change', updateOutputPosInputs);
    outputModeSelect.addEventListener('change', updateOutputModeInputs);
    retainModeSelect.addEventListener('change', updateRetainModeInputs);

    // === 实时数据更新逻辑 ===
    const updateModuleData = () => {
        module.name = doc.getElementById('edit-name').value;
        module.displayName = doc.getElementById('edit-display-name').value;
        module.compatibleModuleNames = doc.getElementById('edit-compatible-modules').value.split(',').map(s => s.trim()).filter(s => s);

        module.outputPosition = doc.getElementById('edit-output-pos').value;
        module.outputMode = doc.getElementById('edit-output-mode').value;
        module.rangeMode = doc.getElementById('edit-range-mode').value;
        module.itemMin = parseInt(doc.getElementById('edit-item-min').value) || 0;
        module.itemMax = parseInt(doc.getElementById('edit-item-max').value) || 1;
        const retainLayers = parseInt(doc.getElementById('edit-retain-layers').value);
        module.retainLayers = Number.isNaN(retainLayers) ? -1 : retainLayers;
        module.retainMode = doc.getElementById('edit-retain-mode').value;
        const retainCount = parseInt(doc.getElementById('edit-retain-count').value);
        module.retainCount = Number.isNaN(retainCount) ? -1 : retainCount;
        module.retainGroupBy = doc.getElementById('edit-retain-group-by').value;
        module.retainLayerBasis = doc.getElementById('edit-retain-layer-basis').value;
        module.sortPriority = doc.getElementById('edit-sort-priority').value;

        module.isExternalDisplay = doc.getElementById('btn-edit-external').classList.contains('active');
        module.timeReferenceStandard = doc.getElementById('btn-edit-time-reference-standard').classList.contains('active');
        module.includeInModuleData = doc.getElementById('btn-edit-include-in-module-data').classList.contains('active');
        module.summaryMode = doc.getElementById('btn-edit-summary-mode').classList.contains('active');

        module.prompt = doc.getElementById('edit-prompt').value;
        module.timingPrompt = doc.getElementById('edit-prompt-timing').value;
        module.contentPrompt = doc.getElementById('edit-prompt-content').value;
        module.positionPrompt = doc.getElementById('edit-prompt-position').value;

        module.containerStyles = doc.getElementById('edit-styles-container').value;
        module.externalStyles = doc.getElementById('edit-styles-external').value;
        module.customStyles = doc.getElementById('edit-styles-custom').value;

        checkForChanges();

        // 刷新左侧列表项名称（按模块对象引用定位，避免 data-index 漂移导致刷新错项/失效）
        const listItem = Array.from(doc.querySelectorAll('.module-list-item')).find(el => el.__moduleRef === module);
        if (listItem) {
            const nameEl = listItem.querySelector('.module-item-name');
            if (nameEl) nameEl.textContent = module.displayName || module.name;
            const metaEl = listItem.querySelector('.module-item-header small');
            if (metaEl) metaEl.textContent = `#${module.name}${module.variables && module.variables.length ? ` · ${module.variables.length}` : ''}`;
            listItem.dataset.moduleName = module.name; // 同步 data-module-name，避免后续按名定位失败
        }
        // 选中态已使用稳定 module.id，改名时仅在无 id 的兜底场景同步
        if (typeof setSelectedId === 'function' && module.id) {
            setSelectedId(module.id);
        }
    };

    // 绑定模块高级开关按钮
    doc.getElementById('btn-edit-external').addEventListener('click', function () {
        this.classList.toggle('active');
        const cb = this.querySelector('input'); if (cb) cb.checked = this.classList.contains('active');
        updateModuleData();
    });
    doc.getElementById('btn-edit-time-reference-standard').addEventListener('click', function () {
        this.classList.toggle('active');
        const cb = this.querySelector('input'); if (cb) cb.checked = this.classList.contains('active');
        updateModuleData();
    });
    doc.getElementById('btn-edit-include-in-module-data').addEventListener('click', function () {
        this.classList.toggle('active');
        const cb = this.querySelector('input'); if (cb) cb.checked = this.classList.contains('active');
        updateModuleData();
    });
    doc.getElementById('btn-edit-summary-mode').addEventListener('click', function () {
        this.classList.toggle('active');
        const cb = this.querySelector('input'); if (cb) cb.checked = this.classList.contains('active');
        updateModuleData();
    });

    // 绑定返回按钮事件
    const backBtn = doc.getElementById('btn-back-to-list');
    if (backBtn) {
        backBtn.addEventListener('click', () => {
            doc.body.classList.remove('mobile-view-detail-module');
        });
    }

    // 绑定归档/取消归档按钮
    const archiveBtn = doc.getElementById('btn-archive-module');
    if (archiveBtn && typeof toggleArchiveModule === 'function') {
        archiveBtn.addEventListener('click', () => {
            toggleArchiveModule(module);
        });
    }

    // 绑定删除模块按钮
    const deleteBtn = doc.getElementById('btn-delete-module');
    if (deleteBtn) {
        deleteBtn.addEventListener('click', () => {
            deleteModule(index);
        });
    }

    // 绑定复制样式按钮
    const copyStylesBtn = doc.getElementById('btn-copy-module-styles');
    const chkIncludeContainer = doc.getElementById('chk-include-container');
    if (copyStylesBtn) {
        copyStylesBtn.addEventListener('click', async () => {
            const includeContainer = chkIncludeContainer ? chkIncludeContainer.checked : true;
            const stylesText = generateModuleStylesText(module, { includeContainer });
            try {
                if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(stylesText);
                } else {
                    const ta = doc.createElement('textarea');
                    ta.value = stylesText;
                    doc.body.appendChild(ta);
                    ta.select();
                    doc.execCommand('copy');
                    ta.remove();
                }
                copyStylesBtn.textContent = '✓';
                setTimeout(() => { copyStylesBtn.textContent = '⧉'; }, 1000);
            } catch (e) {
                copyStylesBtn.textContent = '✗';
                setTimeout(() => { copyStylesBtn.textContent = '⧉'; }, 1000);
            }
        });
    }

    // 绑定复制提示词按钮（复制单个模块的提示词，数据源同 {{CONTINUITY_PROMPT}} 单模块片段）
    const copyPromptBtn = doc.getElementById('btn-copy-module-prompt');
    if (copyPromptBtn) {
        copyPromptBtn.addEventListener('click', async () => {
            const promptText = generateModulePromptText(module);
            try {
                if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(promptText);
                } else {
                    const ta = doc.createElement('textarea');
                    ta.value = promptText;
                    doc.body.appendChild(ta);
                    ta.select();
                    doc.execCommand('copy');
                    ta.remove();
                }
                copyPromptBtn.textContent = '✓';
                setTimeout(() => { copyPromptBtn.textContent = '⧉'; }, 1000);
            } catch (e) {
                copyPromptBtn.textContent = '✗';
                setTimeout(() => { copyPromptBtn.textContent = '⧉'; }, 1000);
            }
        });
    }

    // 绑定导入样式按钮
    const importStylesBtn = doc.getElementById('btn-import-module-styles');
    if (importStylesBtn) {
        importStylesBtn.addEventListener('click', () => {
            showImportStylesDialog(doc, module, checkForChanges, updateModuleData, allModules, refreshSidebar);
        });
    }

    // 绑定添加变量按钮
    doc.getElementById('btn-add-variable').addEventListener('click', () => {
        if (!module.variables) module.variables = [];
        module.variables.push({
            name: 'new_var',
            displayName: translate('ccore_msg_new_variable'),
            enabled: true,
            description: '',
            usagePrompt: '',
            isIdentifier: false,
            isBackupIdentifier: false,
            keepFull: false,
            isHideCondition: false,
            hideConditionValues: [],
            isNormalize: false,
            customStyles: ''
        });
        renderVariableList(module, doc.getElementById('variable-list-container'), doc, checkForChanges, allModules, -1, refreshSidebar);
        checkForChanges();
        if (refreshSidebar) refreshSidebar();
    });

    // 绑定所有输入框的实时更新
    container.querySelectorAll('input, textarea, select').forEach(el => {
        el.addEventListener('input', updateModuleData);
        el.addEventListener('change', updateModuleData);
    });
}

/**
 * 显示导入样式对话框（复用通用 IframeDialog，结果通过通用 Toast 提示）
 */
function showImportStylesDialog(doc, module, checkForChanges, updateModuleData, allModules = [], refreshSidebar = null) {
    const dialog = new IframeDialog(doc);

    dialog.open({
        title: translate('ccore_title_import_styles'),
        content: `<textarea class="import-styles-textarea" placeholder="${translate('ccore_placeholder_import_styles')}" rows="12"></textarea>`,
        buttons: [
            {
                text: translate('ccore_btn_import_cancel'),
                className: 'btn-secondary',
                onClick: (d) => d.close(),
            },
            {
                text: translate('ccore_btn_import_confirm'),
                className: 'btn-primary',
                onClick: (d) => {
                    const textarea = d.dialogElement.querySelector('.import-styles-textarea');
                    const text = textarea.value.trim();
                    if (!text) {
                        showToast(translate('ccore_msg_import_styles_empty'), 'warning');
                        return;
                    }

                    const { applied, skipped } = parseAndApplyModuleStylesText(text, module);

                    // 同步到样式编辑控件
                    const customTa = doc.getElementById('edit-styles-custom');
                    const containerTa = doc.getElementById('edit-styles-container');
                    const externalTa = doc.getElementById('edit-styles-external');
                    if (customTa) customTa.value = module.customStyles || '';
                    if (containerTa) containerTa.value = module.containerStyles || '';
                    if (externalTa) externalTa.value = module.externalStyles || '';

                    // 同步变量 customStyles（重新渲染变量列表）
                    const varListContainer = doc.getElementById('variable-list-container');
                    if (varListContainer) renderVariableList(module, varListContainer, doc, checkForChanges, allModules, -1, refreshSidebar);

                    updateModuleData();
                    checkForChanges();
                    d.close();

                    // 结果拆分为多条 toast（纵向堆叠）：模块样式、变量样式各自一条，跳过项单独提示
                    const moduleKeys = applied.filter(x => !x.startsWith('变量 '));
                    const varNames = applied.filter(x => x.startsWith('变量 ')).map(x => x.replace(/^变量 (.+?) customStyles$/, '$1'));
                    const head = translate('ccore_msg_import_styles_success_head');
                    const lines = [];
                    if (moduleKeys.length > 0) lines.push(head + translate('ccore_msg_import_styles_module'));
                    if (varNames.length > 0) lines.push(head + translate('ccore_msg_import_styles_vars').replace('{list}', varNames.join('、')));
                    if (lines.length === 0) lines.push(translate('ccore_msg_import_styles_none'));
                    if (skipped.length > 0) lines.push(translate('ccore_msg_import_styles_skip').replace('{skipped}', String(skipped.length)));

                    const toastType = applied.length > 0 ? 'success' : 'warning';
                    lines.forEach(line => showToast(line, toastType));
                },
            },
        ],
    });

    // 打开后自动聚焦到输入框
    setTimeout(() => {
        const textarea = dialog.dialogElement?.querySelector('.import-styles-textarea');
        if (textarea) textarea.focus();
    }, 50);
}
