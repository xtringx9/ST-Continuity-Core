// src/features/module-editor/AsyncSettings.js
// 异步配置通用表单：同一个渲染器挂载三种 scope
//   - mode='global'    ：全局默认值（顶层 async_config）+ 全局提示词组
//   - mode='module'    ：模块域（module_config.async）：开关 + 跟随全局 + 覆写 + 模块提示词组
//   - mode='generator' ：生成内容域（generator.async）：跟随全局 + 覆写 + 该生成内容的提示词组
// 提示词组始终独立：全局组在弹窗中始终可见，scope 本地组追加在后面。

import { translate } from '../../../../../../i18n.js';
import { openai_setting_names } from '../../../../../../openai.js';
import { errorLog } from '../../utils/logger.js';
import { showToast } from '../../shared/Toast.js';
import configManager from '../../singleton/configManager.js';
import { SECRET_KEYS, secret_state, readSecretState } from '../../../../../../secrets.js';
import { getRequestHeaders } from '../../../../../../../script.js';
import { rotateSecretQuiet } from '../../services/secretRotator.js';

const ROLE_OPTIONS = ['user', 'assistant', 'system'];

// 每个容器各自的渲染上下文（供 api-manager 开关实时重渲染）
const _renderCtxMap = new Map();
let _apiManagerMsgBound = false;

function _bindApiManagerMessageListener() {
    if (_apiManagerMsgBound) return;
    _apiManagerMsgBound = true;
    window.addEventListener('ccore:api-manager-changed', () => {
        for (const opts of _renderCtxMap.values()) {
            try {
                renderAsyncSettings(opts.doc, opts);
            } catch (err) {
                errorLog('[AsyncSettings] 根据 API连接管理开关重渲染失败:', err);
            }
        }
    });
}

async function _transientlyActivateSecret(secretId) {
    if (!secretId) return null;
    try {
        if (!secret_state[SECRET_KEYS.CUSTOM]) {
            await readSecretState();
        }
        const prior = (secret_state[SECRET_KEYS.CUSTOM] || []).find(s => s && s.active);
        const priorId = prior?.id || null;
        await rotateSecretQuiet(SECRET_KEYS.CUSTOM, secretId);
        return priorId;
    } catch (e) {
        errorLog('[AsyncSettings] 临时激活 secretId 失败:', e);
        return null;
    }
}

/**
 * 渲染异步配置页
 * @param {Document} doc iframe 文档
 * @param {Object} options
 * @param {string} options.containerId 目标容器 id
 * @param {string} options.prefix 控件 id 前缀（同页多实例防冲突）
 * @param {'global'|'module'|'generator'} options.mode
 * @param {Object} options.config 被编辑的配置对象（直接读写）
 * @param {Function} [options.onChange] 变更回调
 */
export function renderAsyncSettings(doc, options) {
    const {
        containerId = 'view-async',
        prefix = 'async',
        mode = 'module',
        config,
        onChange,
    } = options;

    const container = doc.getElementById(containerId);
    if (!container || !config) return;

    _renderCtxMap.set(containerId, options);
    _bindApiManagerMessageListener();

    const isGlobal = mode === 'global';
    const isModule = mode === 'module';
    const p = prefix;

    if (!config.customApi || typeof config.customApi !== 'object') config.customApi = {};
    const customApi = config.customApi;
    const apiManagerEnabled = configManager.isApiManagerEnabled();
    const apiProfiles = (configManager.getStFeatureEnhanceConfig()?.apiManager?.profiles || []).filter(x => x && x.id);

    const rawContentTags = configManager.getGlobalSettings()?.contentTag;
    const contentTags = (Array.isArray(rawContentTags) ? rawContentTags : (rawContentTags ? [rawContentTags] : []))
        .map(t => String(t || '').trim()).filter(Boolean);
    const tagsText = contentTags.map(t => `&lt;/${escapeHtml(t)}&gt;`).join(' / ');
    const tailCheckLabel = contentTags.length
        ? translate('ccore_option_auto_generate_tail_check').replace('{{tags}}', tagsText)
        : translate('ccore_option_auto_generate_tail_check_nocfg');
    const triggerTitle = translate('ccore_settings_auto_generate_trigger_title').replace('{{tags}}', tagsText || '—');
    const legacyRawMode = config.generationMode === 'raw';

    const apiProfileOptions = apiManagerEnabled && apiProfiles.length > 0
        ? `<select id="${p}-api-profile" class="text_pole" style="width:100%;">
                <option value="">${translate('ccore_async_api_profile_ph')}</option>
                ${apiProfiles.map(x => `<option value="${x.id}">${escapeHtml(x.name || x.id)}</option>`).join('')}
           </select>`
        : '';

    const followRow = !isGlobal ? `
        <div class="async-follow-row">
            <label class="async-toggle">
                <input type="checkbox" id="${p}-follow-global" ${config.followGlobal !== false ? 'checked' : ''}>
                <span>${translate('ccore_async_follow_global')}</span>
            </label>
            <div class="async-group-hint">${translate('ccore_async_follow_global_hint')}</div>
        </div>
    ` : '';

    const masterRow = isModule ? `
        <div class="async-master-row">
            <div class="async-master-text">
                <span class="async-master-title">${translate('ccore_settings_async_enabled')}</span>
            </div>
            <label class="toggle-switch async-master-switch">
                <input type="checkbox" id="${p}-enabled" ${config.enabled ? 'checked' : ''}>
                <span class="slider round"></span>
            </label>
        </div>
    ` : '';

    const autoGenerateBlock = isModule ? `
        <div class="form-group async-auto-gen-cell">
            <label class="async-toggle">
                <input type="checkbox" id="${p}-auto-generate" ${config.autoGenerateOnMessageEnd !== false ? 'checked' : ''}>
                <span>${translate('ccore_settings_auto_generate_on_message_end')}</span>
            </label>
            <div class="async-auto-trigger" id="${p}-auto-generate-trigger-field" style="display:none;">
                <select id="${p}-auto-generate-trigger" title="${triggerTitle}">
                    <option value="always" ${config.autoGenerateTrigger !== 'tailCheck' ? 'selected' : ''}>${translate('ccore_option_auto_generate_always')}</option>
                    <option value="tailCheck" ${config.autoGenerateTrigger === 'tailCheck' ? 'selected' : ''}>${tailCheckLabel}</option>
                </select>
            </div>
        </div>
    ` : '';

    container.innerHTML = `
        <div class="detail-content">
            <div class="settings-container async-settings">
                ${masterRow}
                ${followRow}

                <div class="form-section-title">${translate('ccore_async_prompt_groups_title')}</div>
                <div class="form-group form-full-width">
                    <div class="async-group-hint">${translate('ccore_async_prompt_group_default_hint')}</div>
                    <div id="${p}-prompt-groups"></div>
                    <button type="button" id="${p}-prompt-group-add" class="btn-secondary">${translate('ccore_async_prompt_group_add')}</button>
                </div>

                <div id="${p}-override-block">
                    <div class="form-section-title">${translate('ccore_settings_custom_api_summary')}</div>
                    <div class="form-group form-full-width">
                        <label class="async-toggle">
                            <input type="checkbox" id="${p}-use-independent-api" ${customApi && config.useIndependentApi ? 'checked' : ''}>
                            <span>${translate('ccore_settings_use_independent_api')}</span>
                        </label>
                    </div>
                    <div class="form-group form-full-width" id="${p}-custom-api-block" style="display:none;">
                        ${apiManagerEnabled && apiProfiles.length > 0 ? `
                        <div class="form-group form-full-width">
                            <label>${translate('ccore_async_api_profile_label')}</label>
                            ${apiProfileOptions}
                        </div>
                        <label style="margin-top:8px;">API URL:</label>` : `
                        <label>API URL:</label>`}
                        <input type="text" id="${p}-custom-api-url" value="${escapeHtml(customApi.apiurl || '')}" placeholder="https://api.openai.com/v1">
                        <label style="margin-top:8px;">API Key:</label>
                        <input type="password" id="${p}-custom-api-key" value="${escapeHtml(customApi.key || '')}" placeholder="sk-...">
                        <label style="margin-top:8px;">${translate('ccore_settings_fetch_models')}:</label>
                        <div style="display:flex; gap:6px; align-items:center;">
                            <select id="${p}-custom-api-model" style="flex:1;"></select>
                            <input type="text" id="${p}-custom-api-model-custom" value="${escapeHtml(customApi.model || '')}" placeholder="${translate('ccore_settings_custom_api_model_manual')}" style="flex:1; display:none;">
                            <button type="button" id="${p}-custom-api-fetch" class="btn-secondary">${translate('ccore_settings_fetch_models')}</button>
                        </div>
                        <label style="margin-top:8px;">${translate('ccore_settings_custom_api_source')}:</label>
                        <select id="${p}-custom-api-source">
                            <option value="openai" ${customApi.source === 'claude' || customApi.source === 'custom' ? '' : 'selected'}>OpenAI</option>
                            <option value="claude" ${customApi.source === 'claude' ? 'selected' : ''}>Claude</option>
                            <option value="custom" ${customApi.source === 'custom' ? 'selected' : ''}>Custom</option>
                        </select>
                        <div class="form-grid" style="margin-top:8px;">
                            <div class="form-group">
                                <label>Temperature:</label>
                                <input type="number" id="${p}-custom-api-temperature" min="0" max="2" step="0.1" value="${customApi.temperature ?? 0.3}">
                            </div>
                            <div class="form-group">
                                <label>Max Tokens:</label>
                                <input type="number" id="${p}-custom-api-max-tokens" min="1" max="32000" value="${customApi.max_tokens ?? 0}">
                            </div>
                        </div>
                    </div>

                    <div class="form-section-title">${translate('ccore_async_behavior_title')}</div>
                    <div class="form-grid async-behavior-grid">
                        <div class="async-behavior-col">
                            <div class="async-inline-field">
                                <label for="${p}-generation-mode">${translate('ccore_settings_generation_mode')}</label>
                                <select id="${p}-generation-mode">
                                    <option value="pipeline" selected>${translate('ccore_option_pipeline')}</option>
                                </select>
                            </div>
                            ${legacyRawMode ? `<div class="async-group-hint">${escapeHtml(translate('ccore_async_generation_mode_legacy_raw'))}</div>` : ''}
                            <div class="async-inline-field">
                                <label for="${p}-preset-name">${translate('ccore_settings_generation_preset')}</label>
                                <select id="${p}-preset-name">
                                    <option value="">${translate('ccore_settings_ai_preset_default')}</option>
                                </select>
                            </div>
                        </div>
                        <div class="async-behavior-col">
                            <div class="form-group">
                                <label class="async-toggle">
                                    <input type="checkbox" id="${p}-show-debug" ${config.showDebug !== false ? 'checked' : ''}>
                                    <span>${translate('ccore_settings_show_debug')}</span>
                                </label>
                            </div>
                        </div>
                    </div>

                    ${isGlobal ? `
                    <div class="form-group form-full-width" id="${p}-raw-block" style="display:none;">
                        <label>${translate('ccore_settings_raw_system_prompt')}</label>
                        <textarea id="${p}-raw-system-prompt" rows="3">${escapeHtml(config.rawSystemPrompt || '')}</textarea>
                        <label style="margin-top:8px;">${translate('ccore_settings_raw_user_prompt')}</label>
                        <textarea id="${p}-raw-user-prompt" rows="2">${escapeHtml(config.rawUserPromptTemplate || '')}</textarea>
                    </div>` : ''}
                </div>

                ${autoGenerateBlock}

                <div class="spacer-bottom"></div>
            </div>
        </div>
    `;

    const $ = (suffix) => container.querySelector(`#${p}-${suffix}`);

    // === 提示词组 ===
    const groupsEl = $(`prompt-groups`);
    const renderGroups = () => {
        const groupArr = Array.isArray(config.promptGroups) ? config.promptGroups : (config.promptGroups = []);
        if (groupArr.length === 1) groupArr[0].isDefault = true;
        groupsEl.innerHTML = '';
        groupArr.forEach((g, i) => {
            const card = doc.createElement('div');
            card.className = 'async-group-card';
            card.innerHTML = `
                <div class="async-group-head">
                    <label class="async-group-default">
                        <input type="checkbox" class="pg-default" ${g.isDefault ? 'checked' : ''} ${groupArr.length === 1 ? 'disabled' : ''}>
                        <span>${translate('ccore_async_prompt_group_default')}</span>
                    </label>
                    <input type="text" class="pg-name" value="${escapeHtml(g.name)}" placeholder="${translate('ccore_async_prompt_group_name_ph')}">
                    <select class="pg-role">
                        ${ROLE_OPTIONS.map(r => `<option value="${r}" ${(g.role || 'user') === r ? 'selected' : ''}>${r}</option>`).join('')}
                    </select>
                    <button type="button" class="pg-del" title="${translate('ccore_async_prompt_group_del')}">✕</button>
                </div>
                <textarea class="pg-prompt" rows="2" placeholder="${translate('ccore_async_prompt_group_prompt_ph')}">${escapeHtml(g.prompt)}</textarea>
            `;
            card.querySelector('.pg-default').addEventListener('change', (e) => {
                if (e.target.checked) {
                    groupArr.forEach(x => { x.isDefault = false; });
                    g.isDefault = true;
                } else {
                    g.isDefault = false;
                }
                renderGroups();
                onChange?.();
            });
            card.querySelector('.pg-name').addEventListener('input', (e) => { g.name = e.target.value; onChange?.(); });
            card.querySelector('.pg-role').addEventListener('change', (e) => { g.role = e.target.value; onChange?.(); });
            card.querySelector('.pg-prompt').addEventListener('input', (e) => { g.prompt = e.target.value; onChange?.(); });
            card.querySelector('.pg-del').addEventListener('click', () => {
                groupArr.splice(i, 1);
                renderGroups();
                onChange?.();
            });
            groupsEl.appendChild(card);
        });
    };
    renderGroups();

    $(`prompt-group-add`).addEventListener('click', () => {
        if (!Array.isArray(config.promptGroups)) config.promptGroups = [];
        config.promptGroups.push({ id: `pg_${Date.now()}`, name: '', role: 'user', prompt: '', isDefault: false });
        renderGroups();
        onChange?.();
    });

    // === 预设下拉 ===
    const presetSel = $(`preset-name`);
    const renderPresetOptions = () => {
        const prev = presetSel.value;
        const names = Object.keys(openai_setting_names || {});
        presetSel.innerHTML = '<option value="">' + translate('ccore_settings_ai_preset_default') + '</option>'
            + names.map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
        presetSel.value = prev && names.includes(prev) ? prev : '';
    };
    presetSel.addEventListener('focus', renderPresetOptions);
    renderPresetOptions();
    if (config.presetName && Object.keys(openai_setting_names || {}).includes(config.presetName)) {
        presetSel.value = config.presetName;
    }

    // === 模型下拉 ===
    const modelSel = $(`custom-api-model`);
    const modelCustom = $(`custom-api-model-custom`);
    const MANUAL = '__manual__';
    let fetchedModels = [];
    const syncModelCustomVisibility = () => {
        modelCustom.style.display = modelSel.value === MANUAL ? '' : 'none';
    };
    const currentModel = String(customApi.model || '').trim();
    const renderModelOptions = () => {
        const values = new Set(fetchedModels);
        if (!fetchedModels.length && currentModel && !values.has(currentModel)) values.add(currentModel);
        modelSel.innerHTML = [`<option value="${MANUAL}">${translate('ccore_settings_custom_api_model_manual')}</option>`]
            + [...values].map(v => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('');
        if (currentModel && !fetchedModels.length) modelSel.value = currentModel;
        else if (currentModel && fetchedModels.includes(currentModel)) modelSel.value = currentModel;
        else modelSel.value = MANUAL;
        syncModelCustomVisibility();
    };
    renderModelOptions();

    // === 从 API 配置应用 ===
    const profileSel = $(`api-profile`);
    const renderProfileState = () => {
        if (!profileSel) return;
        const secretId = String(customApi.secretId || '');
        profileSel.value = secretId ? (apiProfiles.find(x => x.secretId && x.secretId === secretId)?.id || '') : '';
    };
    if (profileSel) {
        profileSel.addEventListener('change', (e) => {
            const profile = apiProfiles.find(x => x.id === e.target.value);
            if (!profile) { renderProfileState(); return; }
            customApi.apiurl = profile.apiurl || '';
            customApi.secretId = profile.secretId || '';
            customApi.key = '';
            customApi.source = 'custom';
            if ($(`custom-api-url`)) $(`custom-api-url`).value = customApi.apiurl;
            if ($(`custom-api-key`)) $(`custom-api-key`).value = '';
            if ($(`custom-api-source`)) $(`custom-api-source`).value = 'custom';
            renderProfileState();
            showToast(`已应用独立 API 配置：「${profile.name || profile.id}」`, 'success');
            onChange?.();
        });
    }
    renderProfileState();

    // === 显隐联动 ===
    const updateModeVisibility = () => {
        const modeSel = $(`generation-mode`);
        const rawBlock = $(`raw-block`);
        if (rawBlock) rawBlock.style.display = modeSel.value === 'raw' ? '' : 'none';
        const presetField = $(`preset-name`)?.closest('.async-inline-field');
        if (presetField) presetField.style.display = modeSel.value === 'raw' ? 'none' : '';

        const useApi = $(`use-independent-api`).checked;
        $(`custom-api-block`).style.display = useApi ? '' : 'none';

        const autoGen = $(`auto-generate`);
        const triggerField = $(`auto-generate-trigger-field`);
        if (autoGen && triggerField) triggerField.style.display = autoGen.checked ? '' : 'none';

        const follow = $(`follow-global`);
        const overrideBlock = $(`override-block`);
        if (follow && overrideBlock) {
            const following = follow.checked;
            overrideBlock.style.display = following ? 'none' : '';
        }
    };

    // === 变更收集 ===
    const collect = () => {
        const modeSel = $(`generation-mode`);
        if (modeSel) config.generationMode = modeSel.value;
        if ($(`preset-name`)) config.presetName = $(`preset-name`).value;
        if ($(`show-debug`)) config.showDebug = $(`show-debug`).checked;
        if ($(`use-independent-api`)) config.useIndependentApi = $(`use-independent-api`).checked;
        if ($(`enabled`)) config.enabled = $(`enabled`).checked;
        if ($(`follow-global`)) config.followGlobal = $(`follow-global`).checked;

        const autoGen = $(`auto-generate`);
        if (autoGen) {
            config.autoGenerateOnMessageEnd = autoGen.checked;
            const trigger = $(`auto-generate-trigger`);
            if (trigger) config.autoGenerateTrigger = trigger.value;
        }
        const rawSys = $(`raw-system-prompt`);
        if (rawSys) config.rawSystemPrompt = rawSys.value;
        const rawUser = $(`raw-user-prompt`);
        if (rawUser) config.rawUserPromptTemplate = rawUser.value;

        if ($(`custom-api-url`)) {
            const ca = config.customApi = config.customApi || {};
            ca.apiurl = $(`custom-api-url`).value;
            ca.key = $(`custom-api-key`).value;
            if (ca.key) ca.secretId = '';
            ca.model = modelSel.value === MANUAL ? modelCustom.value.trim() : modelSel.value;
            ca.source = $(`custom-api-source`).value;
            ca.temperature = parseFloat($(`custom-api-temperature`).value) || 0.3;
            ca.max_tokens = parseInt($(`custom-api-max-tokens`).value, 10) || 0;
        }

        onChange?.();
    };

    container.querySelectorAll(`#${p}-enabled, #${p}-follow-global, #${p}-auto-generate, #${p}-auto-generate-trigger, #${p}-generation-mode, #${p}-preset-name, #${p}-raw-system-prompt, #${p}-raw-user-prompt, #${p}-use-independent-api, #${p}-show-debug, #${p}-custom-api-url, #${p}-custom-api-key, #${p}-custom-api-source, #${p}-custom-api-temperature, #${p}-custom-api-max-tokens`).forEach(el => {
        if (!el) return;
        el.addEventListener('input', collect);
        el.addEventListener('change', () => {
            collect();
            updateModeVisibility();
        });
    });
    updateModeVisibility();

    // 从「跟随全局」切到自定义时，用全局值初始化覆写字段，避免空值覆盖全局配置
    const followEl = $(`follow-global`);
    let wasFollowing = config.followGlobal !== false;
    followEl?.addEventListener('change', (e) => {
        if (wasFollowing && !e.target.checked) {
            const g = configManager.getGlobalAsyncConfig();
            config.generationMode = g.generationMode;
            config.useIndependentApi = g.useIndependentApi;
            config.showDebug = g.showDebug;
            config.presetName = g.presetName;
            config.pushUserMessageAsLast = g.pushUserMessageAsLast;
            config.askPromptBeforeGenerate = g.askPromptBeforeGenerate;
            config.customApi = JSON.parse(JSON.stringify(g.customApi || {}));
            onChange?.();
            renderAsyncSettings(doc, options);
        }
        wasFollowing = e.target.checked;
    });

    // === 拉取模型 ===
    $(`custom-api-fetch`)?.addEventListener('click', async () => {
        const apiurl = String($(`custom-api-url`).value?.trim() || '');
        const source = String($(`custom-api-source`).value || 'openai');
        if (!apiurl) {
            showToast('请先填写 API URL', 'warning');
            return;
        }
        const btn = $(`custom-api-fetch`);
        const originalText = btn.textContent;
        btn.textContent = '...';
        try {
            let models = [];
            const plainKey = String($(`custom-api-key`).value?.trim() || '');
            if (plainKey) {
                const base = apiurl.replace(/\/+$/, '');
                const headers = { 'Content-Type': 'application/json' };
                headers['Authorization'] = `Bearer ${plainKey}`;
                if (source === 'claude') {
                    headers['x-api-key'] = plainKey;
                    headers['anthropic-version'] = '2023-06-01';
                }
                const response = await fetch(`${base}/models`, { headers });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const data = await response.json();
                if (Array.isArray(data.data)) models = data.data.map(m => m.id).filter(Boolean);
                else if (Array.isArray(data.models)) models = data.models.map(m => m.id || m.name).filter(Boolean);
            } else if (customApi.secretId) {
                const prev = await _transientlyActivateSecret(customApi.secretId);
                try {
                    const statusResp = await fetch('/api/backends/chat-completions/status', {
                        method: 'POST',
                        headers: getRequestHeaders(),
                        body: JSON.stringify({ chat_completion_source: 'custom', custom_url: apiurl }),
                    });
                    if (!statusResp.ok) throw new Error(`HTTP ${statusResp.status}`);
                    const data = await statusResp.json();
                    if (Array.isArray(data?.data)) models = data.data.map(m => m.id).filter(Boolean);
                    else if (Array.isArray(data?.models)) models = data.models.map(m => m.id || m.name).filter(Boolean);
                } finally {
                    if (prev) { try { await rotateSecretQuiet(SECRET_KEYS.CUSTOM, prev); } catch { /* 忽略还原失败 */ } }
                }
            } else {
                showToast('未配置密钥（明文 key 为空且无 secretId）', 'warning');
                return;
            }
            if (models.length === 0) throw new Error('响应中未找到模型列表');
            models.sort((a, b) => String(a).toLowerCase().localeCompare(String(b).toLowerCase()));
            fetchedModels = models;
            const prev = modelSel.value === MANUAL ? modelCustom.value.trim() : modelSel.value;
            renderModelOptions();
            if (fetchedModels.includes(prev)) {
                modelSel.value = prev;
            } else if (prev) {
                modelSel.value = MANUAL;
                modelCustom.value = prev;
            }
            syncModelCustomVisibility();
            showToast(`拉取到 ${models.length} 个模型`, 'success');
        } catch (err) {
            errorLog('[AsyncSettings] 拉取模型失败:', err);
            showToast(`拉取模型失败: ${err.message}`, 'error');
        } finally {
            btn.textContent = originalText;
        }
    });

    modelSel.addEventListener('change', () => {
        syncModelCustomVisibility();
        collect();
        updateModeVisibility();
    });
    modelCustom.addEventListener('input', collect);
}

/** 简单 HTML 转义（防注入） */
function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
