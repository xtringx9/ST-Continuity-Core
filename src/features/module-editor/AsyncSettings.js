// src/features/module-editor/AsyncSettings.js
// 统一异步配置表单（Scheme A）：
//   - mode='global' ：全局默认值（顶层 async_config）+「各生成任务覆写总览」（内置 modules/images + 自定义番外，展开即可按项编辑）
//   - mode='scope'  ：单生成任务的 4 组按项覆写表单（生成模式 / 酒馆预设 / API 通道 / 确认面板），未勾选覆写时实时预览并跟随全局值。

import { translate } from '../../../../../../i18n.js';
import { openai_setting_names } from '../../../../../../openai.js';
import { errorLog } from '../../utils/logger.js';
import { showToast } from '../../shared/Toast.js';
import configManager from '../../singleton/configManager.js';
import { SECRET_KEYS, secret_state, readSecretState } from '../../../../../../secrets.js';
import { getRequestHeaders } from '../../../../../../../script.js';
import { rotateSecretQuiet } from '../../services/secretRotator.js';
import { IMAGE_GEN_NAME, VOICE_GEN_NAME } from '../../core/floorModuleStore.js';
import {
    DEFAULT_CUSTOM_API,
    normalizeAsyncConfig,
    isScopeGroupOverridden,
    getScopeOverriddenGroups,
    setScopeGroupOverride,
} from '../../config/asyncConfigTemplate.js';

const GROUP_META = {
    generationMode: '生成模式',
    preset: '酒馆预设',
    api: 'API 通道',
    model: '模型',
    showDebug: '确认面板',
};

const _renderCtxMap = new Map();
const _expandedOverviewScopes = new Set();
let _apiManagerMsgBound = false;

function _rerenderAll() {
    for (const [containerId, opts] of _renderCtxMap.entries()) {
        if (!opts?.doc?.getElementById?.(containerId)) continue;
        try {
            renderAsyncSettings(opts.doc, opts);
        } catch (err) {
            errorLog('[AsyncSettings] 重渲染失败:', err);
        }
    }
}

function _bindApiManagerMessageListener() {
    if (_apiManagerMsgBound) return;
    _apiManagerMsgBound = true;
    window.addEventListener('ccore:api-manager-changed', _rerenderAll);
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

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function describeGlobalGroupValue(globalCfg, groupKey) {
    const g = normalizeAsyncConfig(globalCfg);
    if (groupKey === 'generationMode') {
        return g.generationMode === 'raw' ? 'Raw 模式' : (translate('ccore_option_pipeline') || 'ST 管线');
    }
    if (groupKey === 'preset') {
        return g.presetName ? g.presetName : (translate('ccore_settings_ai_preset_default') || '当前 ST 预设');
    }
    if (groupKey === 'api') {
        if (!g.useIndependentApi) return '主 API（跟随 ST 主接口）';
        const url = g.customApi?.apiurl || '未填 URL';
        return `独立 API · ${url}`;
    }
    if (groupKey === 'model') {
        const m = g.customApi?.model || '未设置';
        return g.useIndependentApi ? m : `${m}（全局当前使用 ST 主 API）`;
    }
    if (groupKey === 'showDebug') {
        return g.showDebug !== false ? '弹出确认面板' : '自动静默保存';
    }
    return '';
}

function buildApiHtml(prefix, useIndependentApi, customApi, apiManagerEnabled, apiProfiles, { hideModel = false } = {}) {
    const ca = customApi && typeof customApi === 'object' ? customApi : {};
    const apiProfileOptions = apiManagerEnabled && apiProfiles.length > 0
        ? `<div class="form-group form-full-width">
                <label>${escapeHtml(translate('ccore_async_api_profile_label'))}</label>
                <select id="${prefix}-api-profile" class="text_pole" style="width:100%;">
                    <option value="">${escapeHtml(translate('ccore_async_api_profile_ph'))}</option>
                    ${apiProfiles.map(x => `<option value="${escapeHtml(x.id)}">${escapeHtml(x.name || x.id)}</option>`).join('')}
                </select>
           </div>`
        : '';

    const modelBlock = hideModel ? '' : `
            <label style="margin-top:8px;">${escapeHtml(translate('ccore_settings_fetch_models'))}:</label>
            <div style="display:flex; gap:6px; align-items:center;">
                <select id="${prefix}-custom-api-model" style="flex:1;"></select>
                <input type="text" id="${prefix}-custom-api-model-custom" value="${escapeHtml(ca.model || '')}" placeholder="${escapeHtml(translate('ccore_settings_custom_api_model_manual'))}" style="flex:1; display:none;">
                <button type="button" id="${prefix}-custom-api-fetch" class="btn-secondary">${escapeHtml(translate('ccore_settings_fetch_models'))}</button>
            </div>`;

    return `
        <div class="form-group form-full-width">
            <label class="async-toggle">
                <input type="checkbox" id="${prefix}-use-independent-api" ${useIndependentApi ? 'checked' : ''}>
                <span>${escapeHtml(translate('ccore_settings_use_independent_api'))}</span>
            </label>
        </div>
        <div class="form-group form-full-width" id="${prefix}-custom-api-block" style="${useIndependentApi ? '' : 'display:none;'}">
            ${apiProfileOptions}
            <label style="margin-top:8px;">API URL:</label>
            <input type="text" id="${prefix}-custom-api-url" value="${escapeHtml(ca.apiurl || '')}" placeholder="https://api.openai.com/v1">
            <label style="margin-top:8px;">API Key:</label>
            <input type="password" id="${prefix}-custom-api-key" value="${escapeHtml(ca.key || '')}" placeholder="sk-...">
            ${modelBlock}
            <label style="margin-top:8px;">${escapeHtml(translate('ccore_settings_custom_api_source'))}:</label>
            <select id="${prefix}-custom-api-source">
                <option value="openai" ${ca.source === 'claude' || ca.source === 'custom' ? '' : 'selected'}>OpenAI</option>
                <option value="claude" ${ca.source === 'claude' ? 'selected' : ''}>Claude</option>
                <option value="custom" ${ca.source === 'custom' ? 'selected' : ''}>Custom</option>
            </select>
            <div class="form-grid" style="margin-top:8px;">
                <div class="form-group">
                    <label>Temperature:</label>
                    <input type="number" id="${prefix}-custom-api-temperature" min="0" max="2" step="0.1" value="${ca.temperature ?? 0.3}">
                </div>
                <div class="form-group">
                    <label>Max Tokens:</label>
                    <input type="number" id="${prefix}-custom-api-max-tokens" min="0" max="128000" value="${ca.max_tokens ?? 0}">
                </div>
            </div>
        </div>
    `;
}

function bindPresetSelect(sel, initialVal, onUpdate) {
    if (!sel) return;
    const renderOpts = (targetVal) => {
        const cur = targetVal !== undefined ? targetVal : sel.value;
        const names = Object.keys(openai_setting_names || {});
        sel.innerHTML = `<option value="">${escapeHtml(translate('ccore_settings_ai_preset_default'))}</option>`
            + names.map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
        if (cur && !names.includes(cur)) {
            const ghost = sel.ownerDocument.createElement('option');
            ghost.value = cur;
            ghost.textContent = `${cur}（外部已缺失）`;
            sel.appendChild(ghost);
        }
        sel.value = cur || '';
    };
    renderOpts(initialVal || '');
    sel.addEventListener('focus', () => renderOpts(sel.value));
    sel.addEventListener('change', () => onUpdate?.(sel.value));
}

async function fetchModelsForApiConfig({ apiurl, key, secretId, source = 'openai' }) {
    const cleanUrl = String(apiurl || '').trim();
    if (!cleanUrl) {
        throw new Error('请先填写 API URL');
    }
    let models = [];
    const plainKey = String(key || '').trim();
    if (plainKey) {
        const base = cleanUrl.replace(/\/+$/, '');
        const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${plainKey}` };
        if (source === 'claude') {
            headers['x-api-key'] = plainKey;
            headers['anthropic-version'] = '2023-06-01';
        }
        const response = await fetch(`${base}/models`, { headers });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (Array.isArray(data.data)) models = data.data.map(m => m.id).filter(Boolean);
        else if (Array.isArray(data.models)) models = data.models.map(m => m.id || m.name).filter(Boolean);
    } else if (secretId) {
        const prev = await _transientlyActivateSecret(secretId);
        try {
            const statusResp = await fetch('/api/backends/chat-completions/status', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ chat_completion_source: 'custom', custom_url: cleanUrl }),
            });
            if (!statusResp.ok) throw new Error(`HTTP ${statusResp.status}`);
            const data = await statusResp.json();
            if (Array.isArray(data?.data)) models = data.data.map(m => m.id).filter(Boolean);
            else if (Array.isArray(data?.models)) models = data.models.map(m => m.id || m.name).filter(Boolean);
        } finally {
            if (prev) { try { await rotateSecretQuiet(SECRET_KEYS.CUSTOM, prev); } catch { /* 忽略 */ } }
        }
    } else {
        throw new Error('未配置密钥（明文 key 为空且无 secretId）');
    }
    if (models.length === 0) throw new Error('响应中未找到模型列表');
    models.sort((a, b) => String(a).toLowerCase().localeCompare(String(b).toLowerCase()));
    return models;
}

function bindCustomApiControls(container, prefix, targetObj, apiProfiles, onChange, { hideModel = false } = {}) {
    const $ = (suffix) => container.querySelector(`#${prefix}-${suffix}`);
    if (!targetObj.customApi || typeof targetObj.customApi !== 'object') {
        targetObj.customApi = { ...DEFAULT_CUSTOM_API };
    }
    const customApi = targetObj.customApi;

    const useApiEl = $('use-independent-api');
    const apiBlockEl = $('custom-api-block');
    const modelSel = $('custom-api-model');
    const modelCustom = $('custom-api-model-custom');
    const profileSel = $('api-profile');
    const MANUAL = '__manual__';
    let fetchedModels = [];

    const syncVisibility = () => {
        if (apiBlockEl && useApiEl) {
            apiBlockEl.style.display = useApiEl.checked ? '' : 'none';
        }
    };

    const syncModelCustomVisibility = () => {
        if (modelCustom && modelSel) {
            modelCustom.style.display = modelSel.value === MANUAL ? '' : 'none';
        }
    };

    const renderModelOptions = () => {
        if (!modelSel) return;
        const currentModel = String(customApi.model || '').trim();
        const values = new Set(fetchedModels);
        if (!fetchedModels.length && currentModel && !values.has(currentModel)) values.add(currentModel);
        modelSel.innerHTML = `<option value="${MANUAL}">${escapeHtml(translate('ccore_settings_custom_api_model_manual'))}</option>`
            + [...values].map(v => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('');
        if (currentModel && !fetchedModels.length) modelSel.value = currentModel;
        else if (currentModel && fetchedModels.includes(currentModel)) modelSel.value = currentModel;
        else modelSel.value = MANUAL;
        syncModelCustomVisibility();
    };

    const renderProfileState = () => {
        if (!profileSel) return;
        const secretId = String(customApi.secretId || '');
        profileSel.value = secretId ? (apiProfiles.find(x => x.secretId && x.secretId === secretId)?.id || '') : '';
    };

    const collectApi = () => {
        if (useApiEl) targetObj.useIndependentApi = useApiEl.checked;
        if ($('custom-api-url')) {
            customApi.apiurl = $('custom-api-url').value;
            customApi.key = $('custom-api-key').value;
            if (customApi.key) customApi.secretId = '';
            if (!hideModel && modelSel) {
                customApi.model = modelSel.value === MANUAL ? (modelCustom?.value || '').trim() : (modelSel.value || '');
            }
            customApi.source = $('custom-api-source')?.value || 'openai';
            const tempVal = parseFloat($('custom-api-temperature')?.value);
            customApi.temperature = Number.isFinite(tempVal) ? tempVal : 0.3;
            customApi.max_tokens = parseInt($('custom-api-max-tokens')?.value, 10) || 0;
        }
        onChange?.();
    };

    renderModelOptions();
    renderProfileState();
    syncVisibility();

    if (profileSel) {
        profileSel.addEventListener('change', (e) => {
            const profile = apiProfiles.find(x => x.id === e.target.value);
            if (!profile) { renderProfileState(); return; }
            customApi.apiurl = profile.apiurl || '';
            customApi.secretId = profile.secretId || '';
            customApi.key = '';
            customApi.source = 'custom';
            if ($('custom-api-url')) $('custom-api-url').value = customApi.apiurl;
            if ($('custom-api-key')) $('custom-api-key').value = '';
            if ($('custom-api-source')) $('custom-api-source').value = 'custom';
            renderProfileState();
            showToast(`已应用独立 API 配置：「${profile.name || profile.id}」`, 'success');
            onChange?.();
        });
    }

    ['use-independent-api', 'custom-api-url', 'custom-api-key', 'custom-api-source', 'custom-api-temperature', 'custom-api-max-tokens']
        .forEach((suffix) => {
            const el = $(suffix);
            if (!el) return;
            el.addEventListener('input', collectApi);
            el.addEventListener('change', () => {
                syncVisibility();
                collectApi();
            });
        });

    if (modelSel) {
        modelSel.addEventListener('change', () => {
            syncModelCustomVisibility();
            collectApi();
        });
    }
    if (modelCustom) {
        modelCustom.addEventListener('input', collectApi);
    }

    $('custom-api-fetch')?.addEventListener('click', async () => {
        const apiurl = String($('custom-api-url')?.value?.trim() || '');
        const source = String($('custom-api-source')?.value || 'openai');
        const plainKey = String($('custom-api-key')?.value?.trim() || '');
        if (!apiurl) {
            showToast('请先填写 API URL', 'warning');
            return;
        }
        const btn = $('custom-api-fetch');
        const originalText = btn.textContent;
        btn.textContent = '...';
        try {
            const models = await fetchModelsForApiConfig({
                apiurl,
                key: plainKey,
                secretId: customApi.secretId,
                source,
            });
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
}

function renderScopeOverrideForm(doc, container, {
    prefix,
    scopeEntry,
    globalConfig,
    onChange,
    compact = false,
}) {
    if (!scopeEntry.overrides || typeof scopeEntry.overrides !== 'object') {
        scopeEntry.overrides = {};
    }
    const ov = scopeEntry.overrides;
    const g = normalizeAsyncConfig(globalConfig || {});
    const overriddenGroups = getScopeOverriddenGroups(scopeEntry);
    const apiManagerEnabled = configManager.isApiManagerEnabled();
    const apiProfiles = (configManager.getStFeatureEnhanceConfig()?.apiManager?.profiles || []).filter(x => x && x.id);

    const isModeOv = isScopeGroupOverridden(scopeEntry, 'generationMode');
    const isPresetOv = isScopeGroupOverridden(scopeEntry, 'preset');
    const isApiOv = isScopeGroupOverridden(scopeEntry, 'api');
    const isModelOv = isScopeGroupOverridden(scopeEntry, 'model');
    const isDebugOv = isScopeGroupOverridden(scopeEntry, 'showDebug');

    const effUseInd = isApiOv ? (ov.useIndependentApi === true) : (g.useIndependentApi === true);
    const effApi = isApiOv ? (ov.customApi || {}) : (g.customApi || {});

    const groupCard = (groupKey, title, overridden, controlHtml, { disabled = false, disabledHint = '' } = {}) => `
        <div class="cc-form-section" style="padding:${compact ? '10px 12px' : '12px 14px'};margin-bottom:10px;${disabled ? 'opacity:0.55;' : ''}">
            <div class="form-section-title cc-section-head" style="margin-bottom:${overridden ? '8px' : '4px'};">
                <span>${escapeHtml(title)}</span>
                <label class="async-toggle" style="padding:2px 8px;margin:0;border-radius:4px;font-weight:normal;${disabled ? 'cursor:not-allowed;' : ''}">
                    <input type="checkbox" data-ov-toggle="${groupKey}" ${overridden ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
                    <span>单独覆写</span>
                </label>
            </div>
            ${overridden
                ? controlHtml
                : `<div style="font-size:12px;opacity:0.72;">${escapeHtml(disabled && disabledHint ? disabledHint : `跟随全局：${describeGlobalGroupValue(g, groupKey)}`)}</div>`}
        </div>
    `;

    const modeControl = `
        <div class="async-inline-field">
            <label for="${prefix}-generation-mode">${escapeHtml(translate('ccore_settings_generation_mode'))}</label>
            <select id="${prefix}-generation-mode">
                <option value="pipeline" ${ov.generationMode !== 'raw' ? 'selected' : ''}>${escapeHtml(translate('ccore_option_pipeline'))}</option>
                <option value="raw" ${ov.generationMode === 'raw' ? 'selected' : ''}>Raw（独立提示词直出）</option>
            </select>
        </div>
    `;

    const presetControl = `
        <div class="async-inline-field">
            <label for="${prefix}-preset-name">${escapeHtml(translate('ccore_settings_generation_preset'))}</label>
            <select id="${prefix}-preset-name"></select>
        </div>
    `;

    const apiControl = buildApiHtml(prefix, ov.useIndependentApi === true, ov.customApi, apiManagerEnabled, apiProfiles, { hideModel: true });

    const modelControl = `
        <div class="form-group form-full-width" style="margin-bottom:0;">
            <label style="margin-bottom:4px;">覆写模型名（独立于 API 地址/密钥）</label>
            <div style="display:flex; gap:6px; align-items:center;">
                <select id="${prefix}-ov-model-select" style="flex:1;" ${effUseInd ? '' : 'disabled'}></select>
                <input type="text" id="${prefix}-ov-model-custom" value="${escapeHtml(ov.model || '')}" placeholder="${escapeHtml(translate('ccore_settings_custom_api_model_manual'))}" style="flex:1; display:none;" ${effUseInd ? '' : 'disabled'}>
                <button type="button" id="${prefix}-ov-model-fetch" class="btn-secondary" ${effUseInd ? '' : 'disabled'}>${escapeHtml(translate('ccore_settings_fetch_models'))}</button>
            </div>
            ${effUseInd ? '' : '<div style="font-size:11px;opacity:0.78;margin-top:4px;">当前使用 ST 主 API，模型跟随主 API（开启独立 API 后可单独覆写）。</div>'}
        </div>
    `;

    const debugControl = `
        <label class="async-toggle">
            <input type="checkbox" id="${prefix}-show-debug" ${ov.showDebug !== false ? 'checked' : ''}>
            <span>${escapeHtml(translate('ccore_settings_show_debug'))}</span>
        </label>
    `;

    container.innerHTML = `
        <div class="settings-container async-settings" style="${compact ? 'padding:0;' : ''}">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;padding:6px 10px;border:1px solid var(--border-color);border-radius:6px;background:var(--bg-card);">
                <span style="font-size:12px;opacity:0.85;">
                    ${overriddenGroups.length === 0
                        ? '当前任务全部配置均跟随全局默认值'
                        : `已单独覆写 ${overriddenGroups.length} 项：${overriddenGroups.map(k => GROUP_META[k]).join(' / ')}`}
                </span>
                ${overriddenGroups.length > 0
                    ? `<button type="button" class="btn-secondary" id="${prefix}-reset-all" style="padding:2px 8px;font-size:12px;">全部恢复跟随</button>`
                    : ''}
            </div>
            ${groupCard('generationMode', GROUP_META.generationMode, isModeOv, modeControl)}
            ${groupCard('preset', GROUP_META.preset, isPresetOv, presetControl)}
            ${groupCard('api', GROUP_META.api, isApiOv, apiControl)}
            ${groupCard('model', GROUP_META.model, isModelOv, modelControl, {
                disabled: !effUseInd,
                disabledHint: '当前使用 ST 主 API，模型跟随主 API（开启独立 API 后可单独覆写）',
            })}
            ${groupCard('showDebug', GROUP_META.showDebug, isDebugOv, debugControl)}
        </div>
    `;

    const rerenderSelf = () => renderScopeOverrideForm(doc, container, {
        prefix,
        scopeEntry,
        globalConfig,
        onChange,
        compact,
    });

    container.querySelectorAll('[data-ov-toggle]').forEach(cb => {
        cb.addEventListener('change', () => {
            const key = cb.getAttribute('data-ov-toggle');
            setScopeGroupOverride(scopeEntry, key, cb.checked, globalConfig);
            rerenderSelf();
            onChange?.();
        });
    });

    container.querySelector(`#${prefix}-reset-all`)?.addEventListener('click', () => {
        scopeEntry.overrides = {};
        rerenderSelf();
        onChange?.();
    });

    if (isModeOv) {
        const modeSel = container.querySelector(`#${prefix}-generation-mode`);
        modeSel?.addEventListener('change', () => {
            ov.generationMode = modeSel.value === 'raw' ? 'raw' : 'pipeline';
            onChange?.();
        });
    }

    if (isPresetOv) {
        const presetSel = container.querySelector(`#${prefix}-preset-name`);
        bindPresetSelect(presetSel, ov.presetName || '', (val) => {
            ov.presetName = val;
            onChange?.();
        });
    }

    if (isApiOv) {
        const prevUseInd = ov.useIndependentApi === true;
        bindCustomApiControls(container, prefix, ov, apiProfiles, () => {
            onChange?.();
            if ((ov.useIndependentApi === true) !== prevUseInd) {
                rerenderSelf();
            }
        }, { hideModel: true });
    }

    if (isModelOv) {
        const mSel = container.querySelector(`#${prefix}-ov-model-select`);
        const mCustom = container.querySelector(`#${prefix}-ov-model-custom`);
        const mFetch = container.querySelector(`#${prefix}-ov-model-fetch`);
        const MANUAL = '__manual__';
        let fetched = [];

        const syncCustomVis = () => {
            if (mCustom && mSel) mCustom.style.display = mSel.value === MANUAL ? '' : 'none';
        };
        const renderOpts = () => {
            if (!mSel) return;
            const cur = String(ov.model || '').trim();
            const vals = new Set(fetched);
            if (!fetched.length && cur) vals.add(cur);
            mSel.innerHTML = `<option value="${MANUAL}">${escapeHtml(translate('ccore_settings_custom_api_model_manual'))}</option>`
                + [...vals].map(v => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('');
            if (cur && vals.has(cur)) mSel.value = cur;
            else mSel.value = MANUAL;
            if (mCustom) mCustom.value = cur;
            syncCustomVis();
        };
        const collectModel = () => {
            if (!mSel) return;
            ov.model = mSel.value === MANUAL ? String(mCustom?.value || '').trim() : String(mSel.value || '').trim();
            onChange?.();
        };
        renderOpts();
        mSel?.addEventListener('change', () => {
            syncCustomVis();
            collectModel();
        });
        mCustom?.addEventListener('input', collectModel);
        mFetch?.addEventListener('click', async () => {
            const origText = mFetch.textContent;
            mFetch.textContent = '...';
            try {
                const liveApi = isApiOv ? (ov.customApi || {}) : (globalConfig?.customApi || {});
                const models = await fetchModelsForApiConfig({
                    apiurl: liveApi.apiurl,
                    key: liveApi.key,
                    secretId: liveApi.secretId,
                    source: liveApi.source || 'openai',
                });
                fetched = models;
                renderOpts();
                showToast(`拉取到 ${models.length} 个模型`, 'success');
            } catch (err) {
                errorLog('[AsyncSettings] 独立模型覆写拉取失败:', err);
                showToast(`拉取模型失败: ${err.message}`, 'error');
            } finally {
                mFetch.textContent = origText;
            }
        });
    }

    if (isDebugOv) {
        const debugCb = container.querySelector(`#${prefix}-show-debug`);
        debugCb?.addEventListener('change', () => {
            ov.showDebug = debugCb.checked;
            onChange?.();
        });
    }
}

function collectTaskListForOverview() {
    const list = [
        { scopeName: 'modules', displayName: '模块', builtin: true },
        { scopeName: IMAGE_GEN_NAME, displayName: '配图', builtin: true },
        { scopeName: VOICE_GEN_NAME, displayName: '配音', builtin: true },
    ];
    try {
        const gens = configManager.getGenerators(true) || [];
        for (const g of gens) {
            if (!g?.name) continue;
            list.push({
                scopeName: g.name,
                displayName: g.displayName || g.name,
                builtin: false,
            });
        }
    } catch { /* 忽略 */ }
    return list;
}

function renderGlobalOverviewSection(doc, container, prefix, globalConfig, onChange) {
    const listWrap = container.querySelector(`#${prefix}-overview-list`);
    if (!listWrap) return;
    if (!globalConfig.scopes || typeof globalConfig.scopes !== 'object') {
        globalConfig.scopes = {};
    }

    const tasks = collectTaskListForOverview();
    listWrap.innerHTML = tasks.map((task, idx) => {
        const entry = globalConfig.scopes[task.scopeName] || { overrides: {} };
        const ovGroups = getScopeOverriddenGroups(entry);
        const expanded = _expandedOverviewScopes.has(task.scopeName);
        const badges = ovGroups.length > 0
            ? ovGroups.map(k => `<span style="display:inline-block;padding:1px 6px;border-radius:10px;font-size:11px;border:1px solid var(--accent-color);color:var(--accent-color);">${escapeHtml(GROUP_META[k])}</span>`).join(' ')
            : '<span style="font-size:12px;opacity:0.65;">全部跟随全局</span>';
        const kindTag = task.builtin
            ? '<span style="font-size:11px;padding:1px 5px;border-radius:4px;border:1px solid var(--border-color);opacity:0.75;">内置</span>'
            : '<span style="font-size:11px;padding:1px 5px;border-radius:4px;border:1px solid var(--border-color);opacity:0.65;">自定义</span>';

        return `
            <div data-ov-task="${escapeHtml(task.scopeName)}" style="border:1px solid var(--border-color);border-radius:6px;background:var(--bg-card);margin-bottom:8px;overflow:hidden;">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;">
                    <div style="display:flex;align-items:center;gap:6px;min-width:150px;">
                        <strong style="font-size:13px;">${escapeHtml(task.displayName)}</strong>
                        <small style="opacity:0.55;">#${escapeHtml(task.scopeName)}</small>
                        ${kindTag}
                    </div>
                    <div style="flex:1;display:flex;align-items:center;gap:4px;flex-wrap:wrap;" data-ov-badges="${escapeHtml(task.scopeName)}">
                        ${badges}
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;">
                        ${ovGroups.length > 0 ? `<button type="button" class="btn-secondary" data-ov-clear="${escapeHtml(task.scopeName)}" style="padding:2px 8px;font-size:12px;">恢复跟随</button>` : ''}
                        <button type="button" class="btn-secondary" data-ov-expand="${escapeHtml(task.scopeName)}" style="padding:2px 8px;font-size:12px;">${expanded ? '收起' : '编辑'}</button>
                    </div>
                </div>
                <div id="${prefix}-ov-body-${idx}" style="display:${expanded ? 'block' : 'none'};padding:8px 10px 10px;border-top:1px solid var(--border-color);"></div>
            </div>
        `;
    }).join('');

    tasks.forEach((task, idx) => {
        const scopeName = task.scopeName;
        const bodyId = `${prefix}-ov-body-${idx}`;
        const subPrefix = `${prefix}-ov-${idx}`;

        const mountSub = () => {
            if (!globalConfig.scopes[scopeName] || typeof globalConfig.scopes[scopeName] !== 'object') {
                globalConfig.scopes[scopeName] = { overrides: {} };
            }
            const subContainer = listWrap.querySelector(`#${bodyId}`);
            if (!subContainer) return;
            renderScopeOverrideForm(doc, subContainer, {
                prefix: subPrefix,
                scopeEntry: globalConfig.scopes[scopeName],
                globalConfig,
                compact: true,
                onChange: () => {
                    const entry = globalConfig.scopes[scopeName];
                    if (entry && getScopeOverriddenGroups(entry).length === 0) {
                        delete globalConfig.scopes[scopeName];
                    }
                    // 仅刷新该行的 badges 与「恢复跟随」按钮，不销毁已展开的子面板
                    const row = listWrap.querySelector(`[data-ov-task="${CSS.escape(scopeName)}"]`);
                    const badgeEl = row?.querySelector(`[data-ov-badges="${CSS.escape(scopeName)}"]`);
                    const ovGroups = getScopeOverriddenGroups(globalConfig.scopes[scopeName]);
                    if (badgeEl) {
                        badgeEl.innerHTML = ovGroups.length > 0
                            ? ovGroups.map(k => `<span style="display:inline-block;padding:1px 6px;border-radius:10px;font-size:11px;border:1px solid var(--accent-color);color:var(--accent-color);">${escapeHtml(GROUP_META[k])}</span>`).join(' ')
                            : '<span style="font-size:12px;opacity:0.65;">全部跟随全局</span>';
                    }
                    onChange?.();
                },
            });
        };

        if (_expandedOverviewScopes.has(scopeName)) {
            mountSub();
        }

        listWrap.querySelector(`[data-ov-expand="${CSS.escape(scopeName)}"]`)?.addEventListener('click', () => {
            if (_expandedOverviewScopes.has(scopeName)) {
                _expandedOverviewScopes.delete(scopeName);
            } else {
                _expandedOverviewScopes.add(scopeName);
            }
            renderGlobalOverviewSection(doc, container, prefix, globalConfig, onChange);
        });

        listWrap.querySelector(`[data-ov-clear="${CSS.escape(scopeName)}"]`)?.addEventListener('click', () => {
            delete globalConfig.scopes[scopeName];
            renderGlobalOverviewSection(doc, container, prefix, globalConfig, onChange);
            onChange?.();
        });
    });
}

function renderGlobalAsyncView(doc, container, { prefix, config, onChange }) {
    if (!config.customApi || typeof config.customApi !== 'object') {
        config.customApi = { ...DEFAULT_CUSTOM_API };
    }
    if (!config.scopes || typeof config.scopes !== 'object') {
        config.scopes = {};
    }
    const apiManagerEnabled = configManager.isApiManagerEnabled();
    const apiProfiles = (configManager.getStFeatureEnhanceConfig()?.apiManager?.profiles || []).filter(x => x && x.id);
    const isRaw = config.generationMode === 'raw';

    container.innerHTML = `
        <div class="detail-content">
            <div class="settings-container async-settings">
                <div class="cc-form-section">
                    <div class="form-section-title">${escapeHtml(translate('ccore_settings_custom_api_summary'))}</div>
                    ${buildApiHtml(prefix, config.useIndependentApi === true, config.customApi, apiManagerEnabled, apiProfiles)}
                </div>

                <div class="cc-form-section">
                    <div class="form-section-title">${escapeHtml(translate('ccore_async_behavior_title'))}</div>
                    <div class="form-grid async-behavior-grid">
                        <div class="async-behavior-col">
                            <div class="async-inline-field">
                                <label for="${prefix}-generation-mode">${escapeHtml(translate('ccore_settings_generation_mode'))}</label>
                                <select id="${prefix}-generation-mode">
                                    <option value="pipeline" ${!isRaw ? 'selected' : ''}>${escapeHtml(translate('ccore_option_pipeline'))}</option>
                                    <option value="raw" ${isRaw ? 'selected' : ''}>Raw（独立提示词直出）</option>
                                </select>
                            </div>
                            <div class="async-inline-field">
                                <label for="${prefix}-preset-name">${escapeHtml(translate('ccore_settings_generation_preset'))}</label>
                                <select id="${prefix}-preset-name"></select>
                            </div>
                        </div>
                        <div class="async-behavior-col">
                            <div class="form-group">
                                <label class="async-toggle">
                                    <input type="checkbox" id="${prefix}-show-debug" ${config.showDebug !== false ? 'checked' : ''}>
                                    <span>${escapeHtml(translate('ccore_settings_show_debug'))}</span>
                                </label>
                            </div>
                        </div>
                    </div>
                    <div class="form-group form-full-width" id="${prefix}-raw-block" style="display:${isRaw ? '' : 'none'};margin-top:8px;">
                        <label>${escapeHtml(translate('ccore_settings_raw_system_prompt'))}</label>
                        <textarea id="${prefix}-raw-system-prompt" rows="3">${escapeHtml(config.rawSystemPrompt || '')}</textarea>
                        <label style="margin-top:8px;">${escapeHtml(translate('ccore_settings_raw_user_prompt'))}</label>
                        <textarea id="${prefix}-raw-user-prompt" rows="2">${escapeHtml(config.rawUserPromptTemplate || '')}</textarea>
                    </div>
                </div>

                <div class="cc-form-section">
                    <div class="form-section-title cc-section-head">
                        <span>各生成任务覆写总览</span>
                        <span style="font-size:12px;font-weight:normal;opacity:0.75;">未单独覆写的分组自动跟随上方全局默认值</span>
                    </div>
                    <div id="${prefix}-overview-list"></div>
                </div>

                <div class="spacer-bottom"></div>
            </div>
        </div>
    `;

    const refreshExpandedPreviews = () => {
        if (_expandedOverviewScopes.size > 0) {
            renderGlobalOverviewSection(doc, container, prefix, config, onChange);
        }
    };

    bindCustomApiControls(container, prefix, config, apiProfiles, () => {
        refreshExpandedPreviews();
        onChange?.();
    });

    const modeSel = container.querySelector(`#${prefix}-generation-mode`);
    const rawBlock = container.querySelector(`#${prefix}-raw-block`);
    modeSel?.addEventListener('change', () => {
        config.generationMode = modeSel.value === 'raw' ? 'raw' : 'pipeline';
        if (rawBlock) rawBlock.style.display = config.generationMode === 'raw' ? '' : 'none';
        refreshExpandedPreviews();
        onChange?.();
    });

    const presetSel = container.querySelector(`#${prefix}-preset-name`);
    bindPresetSelect(presetSel, config.presetName || '', (val) => {
        config.presetName = val;
        refreshExpandedPreviews();
        onChange?.();
    });

    const showDebugCb = container.querySelector(`#${prefix}-show-debug`);
    showDebugCb?.addEventListener('change', () => {
        config.showDebug = showDebugCb.checked;
        refreshExpandedPreviews();
        onChange?.();
    });

    const rawSysEl = container.querySelector(`#${prefix}-raw-system-prompt`);
    rawSysEl?.addEventListener('input', () => {
        config.rawSystemPrompt = rawSysEl.value;
        onChange?.();
    });
    const rawUserEl = container.querySelector(`#${prefix}-raw-user-prompt`);
    rawUserEl?.addEventListener('input', () => {
        config.rawUserPromptTemplate = rawUserEl.value;
        onChange?.();
    });

    renderGlobalOverviewSection(doc, container, prefix, config, onChange);
}

/**
 * 渲染异步配置页
 * @param {Document} doc iframe 文档
 * @param {Object} options
 * @param {string} options.containerId 目标容器 id
 * @param {string} options.prefix 控件 id 前缀（同页多实例防冲突）
 * @param {'global'|'scope'} options.mode
 * @param {Object} [options.config] 全局异步配置（mode='global' 时传入）
 * @param {string} [options.scopeName] 任务 scopeName（mode='scope' 时传入）
 * @param {Object} [options.scopeEntry] `{ overrides }`（mode='scope' 时传入）
 * @param {Object} [options.globalConfig] 当前全局默认（mode='scope' 预览用）
 * @param {Function} [options.onChange] 变更回调
 */
export function renderAsyncSettings(doc, options) {
    const {
        containerId = 'view-async',
        prefix = 'async',
        mode = 'global',
        config,
        scopeName,
        scopeEntry,
        globalConfig,
        onChange,
        compact = false,
    } = options;

    const container = doc?.getElementById?.(containerId);
    if (!container) return;

    _renderCtxMap.set(containerId, { ...options, doc });
    _bindApiManagerMessageListener();

    if (mode === 'scope') {
        const entry = (scopeEntry && typeof scopeEntry === 'object') ? scopeEntry : { overrides: {} };
        const baseGlobal = globalConfig || configManager.getGlobalAsyncConfig();
        renderScopeOverrideForm(doc, container, {
            prefix,
            scopeName,
            scopeEntry: entry,
            globalConfig: baseGlobal,
            onChange,
            compact,
        });
        return;
    }

    if (!config) return;
    renderGlobalAsyncView(doc, container, { prefix, config, onChange });
}
