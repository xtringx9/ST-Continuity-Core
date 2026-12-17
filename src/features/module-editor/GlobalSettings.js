import { translate } from '../../../../../../i18n.js';
import { DEFAULT_MACRO_INJECT_ENTRIES } from '../../singleton/configManager.js';

/** 三态模式标签（全局设置 UI 用） */
const PROMPT_MODE_LABELS = [
    { key: 'sync', labelKey: 'ccore_option_async_sync' },
    { key: 'async-body', labelKey: 'ccore_option_async_body' },
    { key: 'async-alone', labelKey: 'ccore_option_async_alone' },
];

/** 宏注入条目显示名 */
const MACRO_INJECT_LABELS = {
    prompt: 'ccore_macro_inject_prompt',
    order: 'ccore_macro_inject_order',
    guide: 'ccore_macro_inject_guide',
    data: 'ccore_macro_inject_data',
    perFloor: 'ccore_macro_inject_per_floor',
};

/** 宏注入各条目对应的宏名（卡片标题右侧提示，只作说明用） */
const MACRO_INJECT_MACROS = {
    prompt: '{{ccore_module_prompt}}',
    order: '{{ccore_module_order}}',
    guide: '{{ccore_module_guide}}',
    data: '{{ccore_module_data}}',
    perFloor: '{{ccore_module_data_diff_recent_N}}',
};

/**
 * 渲染「宏注入」配置区（全局设置内）。
 * 数据源是编辑器草稿对象（ModuleEditor 的 currentInject），此处只读不写；
 * 改动由下面的 saveMacroInject 写回草稿，随编辑器「保存」统一落盘。
 * 每条宏一行（不折叠）：左侧标题 + 启用滑块，右侧位置/深度/角色/顺序/扫描。
 * @param {{injectMode:'macro'|'extension', entries:Object}} inject 宏注入配置草稿
 * @returns {string} HTML
 */
function renderMacroInjectSection(inject) {
    const cfg = inject;

    const options = (list, selected) => list
        .map(([value, key, fallback]) => `<option value="${value}"${Number(selected) === value ? ' selected' : ''}>${translate(key) || fallback}</option>`)
        .join('');

    const rows = Object.keys(DEFAULT_MACRO_INJECT_ENTRIES).map(key => {
        const entry = cfg.entries[key];
        // 逐层模块变更的深度由楼层号推导（remainLayers 决定注册范围），不开放给用户设置
        const depthField = key === 'perFloor' ? '' : `
                    <label class="mi-field">${translate('ccore_macro_inject_depth') || '深度'}
                        <input type="number" min="0" step="1" data-mi data-entry="${key}" data-field="depth" value="${entry.depth}" />
                    </label>`;
        return `
            <div class="mi-item">
                <div class="mi-item-main">
                    <label class="toggle-switch" title="${translate('ccore_macro_inject_enabled') || '启用'}">
                        <input type="checkbox" data-mi data-entry="${key}" data-field="enabled"${entry.enabled ? ' checked' : ''} />
                        <span class="slider round"></span>
                    </label>
                    <span class="mi-item-title">${translate(MACRO_INJECT_LABELS[key]) || key}<span class="cc-macro-name">${MACRO_INJECT_MACROS[key]}</span></span>
                </div>
                <div class="mi-item-fields">
                    <label class="mi-field">${translate('ccore_macro_inject_position') || '位置'}
                        <select data-mi data-entry="${key}" data-field="position">
                            ${options([[0, 'ccore_macro_inject_pos_in_prompt', '提示词内'], [1, 'ccore_macro_inject_pos_in_chat', '聊天内'], [2, 'ccore_macro_inject_pos_before', '提示词前']], entry.position)}
                        </select>
                    </label>${depthField}
                    <label class="mi-field">${translate('ccore_macro_inject_role') || '角色'}
                        <select data-mi data-entry="${key}" data-field="role">
                            ${options([[0, 'ccore_macro_inject_role_system', 'system'], [1, 'ccore_macro_inject_role_user', 'user'], [2, 'ccore_macro_inject_role_assistant', 'assistant']], entry.role)}
                        </select>
                    </label>
                    <label class="mi-field">${translate('ccore_macro_inject_order_label') || '顺序'}
                        <input type="number" step="1" data-mi data-entry="${key}" data-field="order" value="${entry.order}" />
                    </label>
                    <label class="mi-field">${translate('ccore_macro_inject_scan') || '允许世界书扫描'}
                        <input type="checkbox" data-mi data-entry="${key}" data-field="scan"${entry.scan ? ' checked' : ''} />
                    </label>
                </div>
            </div>`;
    }).join('');

    return `
        <div class="form-section-title">${translate('ccore_title_macro_inject') || '宏注入方式'}</div>
        <div class="form-group form-full-width">
            <label>${translate('ccore_macro_inject_switch') || '注入方式'}</label>
            <select id="global-mi-inject-mode" data-mi>
                <option value="extension"${cfg.injectMode === 'extension' ? ' selected' : ''}>${translate('ccore_macro_inject_switch_auto') || '自动注入'}</option>
                <option value="macro"${cfg.injectMode !== 'extension' ? ' selected' : ''}>${translate('ccore_macro_inject_switch_worldbook') || '世界书宏'}</option>
            </select>
        </div>
        <div class="mi-list" id="global-mi-list"${cfg.injectMode === 'extension' ? '' : ' hidden'}>${rows}</div>
    `;
}

/**
 * 渲染「三态 × 前置/后置」提示词编辑区（分组卡片）。
 * 结构：可点击的组标题（label，点击展开/折叠三态填写区）+ 三态各一组前置/后置 textarea。
 * 默认折叠；组之间分隔线。
 * @param {string} idPrefix 元素 id 前缀（唯一）
 * @param {string} title 提示词标题（已翻译，如「模块生成规则」）
 * @param {Object} value 三态×前后置对象 { sync:{pre,post}, 'async-body':{pre,post}, 'async-alone':{pre,post} }
 * @param {string} [macroName] 对应宏名（标题右侧浅色显示，如 {{ccore_module_prompt}}）
 * @returns {string} HTML
 */
function renderTristatePromptEditor(idPrefix, title, value, macroName = '') {
    const groups = PROMPT_MODE_LABELS.map(mode => {
        const part = (value && value[mode.key]) || { pre: '', post: '', tag: '' };
        const preVal = (typeof part === 'string' ? part : part.pre || '');
        const postVal = (typeof part === 'string' ? '' : part.post || '');
        // tag 会注入 input value 属性，做最小转义（单行短文本）
        const tagVal = (typeof part === 'string' ? '' : part.tag || '')
            .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
        return `
            <div class="form-group tristate-mode-group">
                <label class="tristate-mode-label">${translate(mode.labelKey)}</label>
                <div class="tristate-tag-row">
                    <label class="tristate-tag-label">${translate('ccore_label_prompt_tag')}</label>
                    <input type="text" id="${idPrefix}-${mode.key}-tag" placeholder="${translate('ccore_placeholder_global_prompt_tag')}" value="${tagVal}">
                </div>
                <label class="tristate-pre-label">${translate('ccore_label_prompt_pre')}</label>
                <textarea id="${idPrefix}-${mode.key}-pre" rows="2" placeholder="${translate('ccore_placeholder_global_prompt_pre')}">${preVal}</textarea>
                <label class="tristate-post-label">${translate('ccore_label_prompt_post')}</label>
                <textarea id="${idPrefix}-${mode.key}-post" rows="2" placeholder="${translate('ccore_placeholder_global_prompt_post')}">${postVal}</textarea>
            </div>
        `;
    }).join('');

    return `
        <div class="form-group form-full-width tristate-prompt-card">
            <div class="tristate-prompt-header" data-tristate-toggle="${idPrefix}" title="${translate('ccore_title_tristate_prompt')}">
                <span class="tristate-prompt-title">${title}${macroName ? `<span class="cc-macro-name">${macroName}</span>` : ''}</span>
                <span class="tristate-prompt-caret">▸</span>
            </div>
            <div class="tristate-prompt-body" data-tristate-body="${idPrefix}" style="display:none;">
                ${groups}
            </div>
        </div>
    `;
}

/**
 * 渲染全局设置界面
 * @param {Document} doc Iframe文档对象
 * @param {Object} settings 当前全局设置对象 (引用)
 * @param {Function} onChange 设置变更时的回调函数
 * @param {Object} inject 宏注入配置草稿（module_config.inject 的编辑副本，引用）
 */
export function renderGlobalSettings(doc, settings, onChange, inject) {
    const container = doc.getElementById('view-settings');
    if (!container) return;

    container.innerHTML = `
        <div class="detail-content">
            <div class="settings-container module-detail-view">
                <div class="detail-tabs">
                    <div class="sticky-title-group">
                        <span class="sticky-module-name">${translate('ccore_nav_settings')}</span>
                    </div>
                    <div class="detail-tab-item active" data-target="settings-tab-general">${translate('ccore_settings_tab_general')}</div>
                    <div class="detail-tab-item" data-target="settings-tab-async">${translate('ccore_settings_tab_async')}</div>
                </div>
                <div id="settings-tab-general" class="detail-tab-panel active">
                <div class="cc-form-section">
                    <div class="form-section-title">${translate('ccore_title_tag_settings')}</div>
                    <div class="form-grid">
                        <div class="form-group">
                            <label>${translate('ccore_label_global_module_tag')}</label>
                            <input type="text" id="global-module-tag" value="${settings.moduleTag || 'module'}" placeholder="${translate('ccore_placeholder_default_module')}">
                        </div>
                        <div class="form-group">
                            <label>${translate('ccore_label_global_module_update_tag')}</label>
                            <input type="text" id="global-module-update-tag" value="${settings.moduleUpdateTag || 'module_update'}" placeholder="${translate('ccore_placeholder_default_module_update')}">
                        </div>
                        <div class="form-group">
                            <label>${translate('ccore_label_global_compatible_module_tags')}</label>
                            <input type="text" id="global-compatible-module-tags" value="${(settings.compatibleModuleTags || []).join(',')}" placeholder="${translate('ccore_placeholder_compatible_module_tags')}">
                        </div>
                        <div class="form-group">
                            <label>${translate('ccore_label_global_cot_tags')}</label>
                            <input type="text" id="global-cot-tags" value="${(settings.cotTags || []).join(',')}" placeholder="${translate('ccore_placeholder_tags')}">
                        </div>
                        <div class="form-group">
                            <label>${translate('ccore_label_global_content_tag')}</label>
                            <input type="text" id="global-content-tag" value="${(settings.contentTag || []).join(',')}" placeholder="${translate('ccore_placeholder_tags')}">
                        </div>
                        <div class="form-group">
                            <label>${translate('ccore_label_global_content_remain_layers')}</label>
                            <input type="number" id="global-content-remain-layers" value="${settings.contentRemainLayers !== undefined ? settings.contentRemainLayers : 6}" placeholder="${translate('ccore_placeholder_content_remain_layers')}">
                        </div>
                    </div>
                </div>

                <div class="cc-form-section">
                    <div class="form-section-title">${translate('ccore_title_global_prompt_config')}</div>

                    ${renderTristatePromptEditor('global-prompt', translate('ccore_label_global_prompt'), settings.prompt, '{{ccore_module_prompt}}')}

                    ${renderTristatePromptEditor('global-order-prompt', translate('ccore_label_global_order_prompt'), settings.orderPrompt, '{{ccore_module_order}}')}

                    ${renderTristatePromptEditor('global-usage-prompt', translate('ccore_label_global_usage_prompt'), settings.usagePrompt, '{{ccore_module_guide}}')}

                    ${renderTristatePromptEditor('global-module-data-prompt', translate('ccore_label_global_module_data_prompt'), settings.moduleDataPrompt, '{{ccore_module_data}}')}

                    ${renderMacroInjectSection(inject)}
                </div>

                <div class="cc-form-section">
                    <div class="form-section-title">${translate('ccore_title_global_style_config')}</div>

                    <div class="form-group form-full-width">
                        <label>${translate('ccore_label_global_container_styles')}</label>
                        <textarea id="global-container-styles" rows="2" placeholder="${translate('ccore_placeholder_inject_styles')}">${settings.containerStyles || ''}</textarea>
                    </div>

                    <div class="form-group form-full-width">
                        <label>${translate('ccore_label_global_external_styles')}</label>
                        <textarea id="global-external-styles" rows="2" placeholder="${translate('ccore_placeholder_inject_styles')}">${settings.externalStyles || ''}</textarea>
                    </div>

                    <div class="form-group form-full-width">
                        <label>${translate('ccore_label_global_bottom_styles')}</label>
                        <textarea id="global-bottom-styles" rows="2" placeholder="${translate('ccore_placeholder_inject_styles')}">${settings.bottomStyles || ''}</textarea>
                    </div>
                </div>

                <div class="cc-form-section">
                    <div class="form-section-title">${translate('ccore_title_other_settings')}</div>

                    <div class="form-group">
                        <label>${translate('ccore_label_global_time_format')}</label>
                        <input type="text" id="global-time-format" value="${settings.timeFormat || ''}">
                    </div>

                    <div class="form-group">
                        <label>${translate('ccore_label_global_timeline_modules')}</label>
                        <input type="text" id="global-timeline-modules" value="${(settings.timeline?.moduleNames || []).join(',')}" placeholder="${translate('ccore_placeholder_global_timeline_modules')}">
                    </div>
                </div>

                <div class="spacer-bottom"></div>
                </div>
                <!-- 模块域异步配置（由 ModuleEditor 调用 AsyncSettings.js 渲染） -->
                <div id="settings-tab-async" class="detail-tab-panel">
                    <div id="view-async"></div>
                </div>
            </div>
        </div>
    `;

    // 设置页内分栏 tab：常规设置 / 异步配置
    container.querySelectorAll('.detail-tab-item').forEach(tab => {
        tab.addEventListener('click', () => {
            container.querySelectorAll('.detail-tab-item').forEach(t => t.classList.toggle('active', t === tab));
            container.querySelectorAll('.detail-tab-panel').forEach(p => p.classList.toggle('active', p.id === tab.dataset.target));
        });
    });

    // === 实时数据更新逻辑 ===
    const updateGlobalSettings = () => {
        // 收集数据，直接修改传入的 settings 对象引用
        settings.moduleTag = doc.getElementById('global-module-tag').value;
        settings.moduleUpdateTag = doc.getElementById('global-module-update-tag').value;
        settings.compatibleModuleTags = doc.getElementById('global-compatible-module-tags').value.split(',').map(s => s.trim()).filter(s => s);
        settings.cotTags = doc.getElementById('global-cot-tags').value.split(',').map(s => s.trim()).filter(s => s);
        settings.contentTag = doc.getElementById('global-content-tag').value.split(',').map(s => s.trim()).filter(s => s);
        settings.contentRemainLayers = parseInt(doc.getElementById('global-content-remain-layers').value) || 0;

        const collectTristate = (idPrefix) => {
            const out = {};
            for (const mode of PROMPT_MODE_LABELS) {
                out[mode.key] = {
                    pre: doc.getElementById(`${idPrefix}-${mode.key}-pre`).value,
                    post: doc.getElementById(`${idPrefix}-${mode.key}-post`).value,
                    tag: doc.getElementById(`${idPrefix}-${mode.key}-tag`).value,
                };
            }
            return out;
        };

        settings.prompt = collectTristate('global-prompt');
        settings.orderPrompt = collectTristate('global-order-prompt');
        settings.usagePrompt = collectTristate('global-usage-prompt');
        settings.moduleDataPrompt = collectTristate('global-module-data-prompt');
        settings.containerStyles = doc.getElementById('global-container-styles').value;
        settings.externalStyles = doc.getElementById('global-external-styles').value;
        settings.bottomStyles = doc.getElementById('global-bottom-styles').value;
        settings.timeFormat = doc.getElementById('global-time-format').value;
        settings.timeline = {
            moduleNames: doc.getElementById('global-timeline-modules').value
                .split(',').map(s => s.trim()).filter(Boolean),
        };
        // 「消息底部内联显示生成内容」暂不开放：固定 false，等到用品总览面板查看
        settings.showGeneratorInMessages = false;

        if (onChange) onChange();
    };

    // 绑定所有输入框的实时更新（宏注入控件单独处理，不触发 module_config 保存）
    container.querySelectorAll('input:not([data-mi]), textarea:not([data-mi])').forEach(el => {
        el.addEventListener('input', updateGlobalSettings);
        el.addEventListener('change', updateGlobalSettings);
    });

    // 宏注入配置：只写草稿对象（ModuleEditor 的 currentInject），由编辑器「保存」统一落盘 +
    // 应用到注入点；变更参与 ChangeSummary 差异确认，不在这里直接保存/广播。
    const saveMacroInject = () => {
        const modeSelect = container.querySelector('#global-mi-inject-mode');
        if (modeSelect) inject.injectMode = modeSelect.value === 'extension' ? 'extension' : 'macro';
        // 逐宏配置只在「自动注入」下有意义，世界书宏模式直接收起来
        const listEl = container.querySelector('#global-mi-list');
        if (listEl) listEl.hidden = inject.injectMode !== 'extension';
        Object.keys(DEFAULT_MACRO_INJECT_ENTRIES).forEach(key => {
            const field = name => container.querySelector(`[data-entry="${key}"][data-field="${name}"]`);
            const prev = inject.entries[key] || DEFAULT_MACRO_INJECT_ENTRIES[key];
            // perFloor 无深度输入（深度由楼层号推导），保留原值不动
            const depthInput = field('depth');
            inject.entries[key] = {
                ...prev,
                enabled: field('enabled')?.checked ?? prev.enabled,
                position: Number(field('position')?.value),
                depth: depthInput ? Number(depthInput.value) : prev.depth,
                role: Number(field('role')?.value),
                order: Number(field('order')?.value),
                scan: field('scan')?.checked ?? prev.scan,
            };
        });
        if (onChange) onChange();
    };
    container.querySelectorAll('[data-mi]').forEach(el => {
        el.addEventListener('change', saveMacroInject);
    });

    // 三态提示词分组折叠/展开（点击标题切换）
    container.querySelectorAll('[data-tristate-toggle]').forEach(header => {
        header.addEventListener('click', () => {
            const idPrefix = header.dataset.tristateToggle;
            const body = container.querySelector(`[data-tristate-body="${idPrefix}"]`);
            const caret = header.querySelector('.tristate-prompt-caret');
            if (!body) return;
            const isOpen = body.style.display !== 'none';
            body.style.display = isOpen ? 'none' : 'block';
            if (caret) caret.textContent = isOpen ? '▸' : '▾';
        });
    });
}
