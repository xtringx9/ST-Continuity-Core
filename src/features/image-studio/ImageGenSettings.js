// src/features/image-studio/ImageGenSettings.js
// 文生图设置页与测试出图闭环逻辑：
//   表单草稿 ↔ ChangesSummary 确认弹窗 & 保存反馈 ↔ 调 NAI 生图 → imageBridge 落盘 → 回读显示 & 一键清空测试图。

import configManager from '../../singleton/configManager.js';
import {
    NAI_MODELS,
    NAI_SAMPLERS,
    NAI_NOISE_SCHEDULES,
    NAI_SIZE_PRESETS,
    NAI_DEFAULT_ENDPOINT,
    createNaiProfileId,
    normalizeImageConfig,
    validateImageConfig,
} from '../../config/imageConfigTemplate.js';
import { listAvailablePresets } from '../../services/image/presetResolver.js';
import { generateAndSaveImage } from '../../services/image/imageProvider.js';
import { generateImageConfigChangesSummary } from '../../services/image/imageConfigDiff.js';
import {
    IMAGE_TEST_FOLDER,
    generateImageId,
    fetchImageBlobUrl,
    deleteImage,
    listImages,
    clearImageFolder,
} from '../../shared/imageBridge.js';
import {
    PROMPT_LIBRARY_EVENT,
    ready as promptLibraryReady,
    getTextPromptGroups,
} from '../../singleton/promptLibraryStore.js';
import { ensureDefaultImagePromptGroup } from '../../services/promptLibraryService.js';
import { mountPromptGroupPicker } from '../../shared/PromptGroupPicker.js';
import { mountModulePickList } from '../../shared/ModulePickList.js';
import { openai_setting_names } from '../../../../../../openai.js';
import { IframeDialog, confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';
import { debugLog, errorLog } from '../../utils/logger.js';

const CUSTOM_VALUE = '__CUSTOM__';
const FOLLOW_DEFAULT_PRESET = '__DEFAULT__';

const MODE_HINTS = {
    direct: '浏览器直连：直接请求上方接口地址并携带 Bearer Token，原生支持 V4/V4.5 与多角色坐标。若第三方反代未开启 CORS 导致浏览器拦截，请切换为「酒馆 CORS 代理 (proxy)」。',
    proxy: '酒馆 CORS 代理：复用 SillyTavern 原生 /proxy/ 转发请求（无需安装服务端插件），解决第三方反代未开启 CORS 的跨域问题。使用前需在酒馆 config.yaml 中设置 enableCorsProxy: true 并重启酒馆。',
    st: '酒馆内置接口：复用 SillyTavern 内置 /api/novelai/generate-image，Token 读取酒馆 API 设置中的 NovelAI 密钥（不支持自定义反代地址与部分 V4/V5 原生扩展字段）。',
};

let doc = null;
let initialized = false;
let originalConfig = null;
let originalConfigJson = '';
let workingProfiles = [];
let activeTestController = null;
let lastTestBlobUrl = '';
let lastTestSavedPath = '';
let workingPromptGroupIds = [];
let workingSelectedModules = [];
let promptGroupPicker = null;
let modulePicker = null;
let promptLibListenerBound = false;

function $(id) {
    return doc ? doc.getElementById(id) : null;
}

function revokeLastBlobUrl() {
    if (lastTestBlobUrl) {
        try { URL.revokeObjectURL(lastTestBlobUrl); } catch { /* 忽略 */ }
        lastTestBlobUrl = '';
    }
}

function cloneNormalized(cfg) {
    return normalizeImageConfig(JSON.parse(JSON.stringify(cfg || {})));
}

function populateStaticSelects() {
    const modelSel = $('np-imgcfg-model');
    if (modelSel && modelSel.options.length === 0) {
        for (const m of NAI_MODELS) {
            const opt = doc.createElement('option');
            opt.value = m.value;
            opt.textContent = m.label;
            modelSel.appendChild(opt);
        }
        const customOpt = doc.createElement('option');
        customOpt.value = CUSTOM_VALUE;
        customOpt.textContent = '自定义模型名…';
        modelSel.appendChild(customOpt);
    }

    const sizeSel = $('np-imgcfg-size');
    if (sizeSel && sizeSel.options.length === 0) {
        for (const s of NAI_SIZE_PRESETS) {
            const opt = doc.createElement('option');
            opt.value = s.value;
            opt.textContent = s.label;
            sizeSel.appendChild(opt);
        }
        const customOpt = doc.createElement('option');
        customOpt.value = CUSTOM_VALUE;
        customOpt.textContent = '自定义尺寸…';
        sizeSel.appendChild(customOpt);
    }

    const testSizeSel = $('np-imgcfg-test-size');
    if (testSizeSel && testSizeSel.options.length <= 1) {
        for (const s of NAI_SIZE_PRESETS) {
            const opt = doc.createElement('option');
            opt.value = s.value;
            opt.textContent = s.label;
            testSizeSel.appendChild(opt);
        }
    }

    const samplerSel = $('np-imgcfg-sampler');
    if (samplerSel && samplerSel.options.length === 0) {
        for (const sp of NAI_SAMPLERS) {
            const opt = doc.createElement('option');
            opt.value = sp;
            opt.textContent = sp;
            samplerSel.appendChild(opt);
        }
    }

    const noiseSel = $('np-imgcfg-noise');
    if (noiseSel && noiseSel.options.length === 0) {
        for (const ns of NAI_NOISE_SCHEDULES) {
            const opt = doc.createElement('option');
            opt.value = ns;
            opt.textContent = ns;
            noiseSel.appendChild(opt);
        }
    }
}

function ensureSelectOption(sel, value) {
    if (!sel || !value) return;
    if (!Array.from(sel.options).some(o => o.value === value)) {
        const opt = doc.createElement('option');
        opt.value = value;
        opt.textContent = value;
        sel.appendChild(opt);
    }
}

function updateModeUi() {
    const mode = $('np-imgcfg-mode')?.value || 'direct';
    const epInput = $('np-imgcfg-endpoint');
    const keyInput = $('np-imgcfg-apikey');
    const keyToggle = $('np-imgcfg-apikey-toggle');
    const hintEl = $('np-imgcfg-mode-hint');

    const isSt = mode === 'st';
    if (epInput) epInput.disabled = isSt;
    if (keyInput) keyInput.disabled = isSt;
    if (keyToggle) keyToggle.disabled = isSt;
    if (hintEl) hintEl.textContent = MODE_HINTS[mode] || MODE_HINTS.direct;
}

function updateCustomFieldsVisibility() {
    const modelSel = $('np-imgcfg-model');
    const modelCustomWrap = $('np-imgcfg-model-custom-wrap');
    if (modelSel && modelCustomWrap) {
        modelCustomWrap.style.display = modelSel.value === CUSTOM_VALUE ? '' : 'none';
    }

    const sizeSel = $('np-imgcfg-size');
    const sizeCustomWrap = $('np-imgcfg-size-custom-wrap');
    if (sizeSel && sizeCustomWrap) {
        sizeCustomWrap.style.display = sizeSel.value === CUSTOM_VALUE ? '' : 'none';
    }
}

function renderProfileOptions(selectedId = '') {
    const sel = $('np-imgcfg-profile');
    const delBtn = $('np-imgcfg-profile-del');
    if (!sel) return;

    const currentVal = selectedId || sel.value || '';
    sel.innerHTML = '<option value="">— 选择已保存档案 —</option>';
    for (const p of workingProfiles) {
        const opt = doc.createElement('option');
        opt.value = p.id;
        opt.textContent = `${p.name} (${p.mode})`;
        sel.appendChild(opt);
    }

    const exists = workingProfiles.some(p => p.id === currentVal);
    sel.value = exists ? currentVal : '';
    if (delBtn) delBtn.disabled = !sel.value;
}

function renderPresetOptions(selectedPresetId) {
    const presetSel = $('np-imgcfg-preset');
    const testPresetSel = $('np-imgcfg-test-preset');
    const warnEl = $('np-imgcfg-preset-warn');
    if (!presetSel) return;

    const availableList = listAvailablePresets();
    const targetId = selectedPresetId !== undefined ? selectedPresetId : presetSel.value;

    presetSel.innerHTML = '<option value="">（不使用画风预设）</option>';
    for (const item of availableList) {
        const opt = doc.createElement('option');
        opt.value = item.id;
        opt.textContent = item.available ? item.name : `${item.name}（外部已缺失）`;
        presetSel.appendChild(opt);
    }

    let missingWarning = '';
    if (targetId) {
        const hit = availableList.find(p => p.id === targetId || p.name === targetId);
        if (hit) {
            presetSel.value = hit.id;
            if (!hit.available) {
                missingWarning = `⚠ 默认画风预设「${hit.name}」在外部数据源（st-chatu8）中已不存在，请重新选择或关联。`;
            }
        } else {
            const ghost = doc.createElement('option');
            ghost.value = targetId;
            ghost.textContent = `${targetId}（已失联）`;
            presetSel.appendChild(ghost);
            presetSel.value = targetId;
            missingWarning = `⚠ 默认画风预设（${targetId}）已失联，请重新选择。`;
        }
    } else {
        presetSel.value = '';
    }

    if (warnEl) {
        warnEl.textContent = missingWarning;
        warnEl.style.display = missingWarning ? '' : 'none';
    }

    if (testPresetSel) {
        const prevTestVal = testPresetSel.value || FOLLOW_DEFAULT_PRESET;
        testPresetSel.innerHTML = '';
        const followOpt = doc.createElement('option');
        followOpt.value = FOLLOW_DEFAULT_PRESET;
        followOpt.textContent = '跟随默认画风预设';
        testPresetSel.appendChild(followOpt);

        const noneOpt = doc.createElement('option');
        noneOpt.value = '';
        noneOpt.textContent = '不使用画风预设';
        testPresetSel.appendChild(noneOpt);

        for (const item of availableList) {
            if (!item.available) continue;
            const opt = doc.createElement('option');
            opt.value = item.id;
            opt.textContent = item.name;
            testPresetSel.appendChild(opt);
        }

        const hasPrev = Array.from(testPresetSel.options).some(o => o.value === prevTestVal);
        testPresetSel.value = hasPrev ? prevTestVal : FOLLOW_DEFAULT_PRESET;
    }
}

function renderPromptGroupPicker(selectedGroupIds) {
    const container = $('np-imgcfg-prompt-groups');
    if (!container) return;

    if (selectedGroupIds !== undefined) {
        workingPromptGroupIds = Array.isArray(selectedGroupIds) ? [...selectedGroupIds] : [];
    }

    promptGroupPicker = mountPromptGroupPicker(doc, container, {
        groups: getTextPromptGroups(),
        promptGroupIds: workingPromptGroupIds,
        emptyText: '未选择提示词组（留空则使用内置默认正文配图规则）',
        title: '选择配图规划提示词组',
        onChange: (state) => {
            workingPromptGroupIds = Array.isArray(state?.promptGroupIds) ? [...state.promptGroupIds] : [];
            checkForChanges();
        },
    });
}

function renderModulePicker(selectedModules) {
    const wrap = $('np-imgcfg-module-pick-wrap');
    if (!wrap) return;

    if (selectedModules !== undefined) {
        workingSelectedModules = Array.isArray(selectedModules) ? [...selectedModules] : [];
    }

    const mode = $('np-imgcfg-module-filter-mode')?.value || 'selected';
    wrap.style.display = mode === 'selected' ? '' : 'none';

    const modules = configManager.getModules() || [];
    const selectedSet = new Set(workingSelectedModules);
    const items = modules.map(m => ({
        name: m.name,
        displayName: m.displayName || m.name,
        enabled: m.enabled !== false,
        checked: selectedSet.has(m.name),
    }));

    // 保留已被选但配置里暂未列出的模块名（防误删）
    for (const name of workingSelectedModules) {
        if (!items.some(it => it.name === name)) {
            items.push({ name, displayName: name, enabled: false, checked: true });
        }
    }

    modulePicker = mountModulePickList(doc, wrap, {
        title: '选择要注入的模块快照（留空则不注入任何模块）',
        items,
        search: true,
        showEnabledButton: true,
        emptyText: '当前未配置任何模块（可直接调大上方注入楼层数补充前情）',
    });
}

function renderAsyncPresetOptions(selectedPresetName) {
    const sel = $('np-imgcfg-async-preset');
    if (!sel) return;
    const targetVal = selectedPresetName !== undefined ? selectedPresetName : sel.value;
    const names = Object.keys(openai_setting_names || {});
    sel.innerHTML = '<option value="">（使用当前 ST 预设）</option>'
        + names.map(n => `<option value="${String(n).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}">${String(n).replace(/&/g, '&amp;').replace(/</g, '&lt;')}</option>`).join('');
    if (targetVal && !names.includes(targetVal)) {
        const ghost = doc.createElement('option');
        ghost.value = targetVal;
        ghost.textContent = `${targetVal}（外部已缺失）`;
        sel.appendChild(ghost);
    }
    sel.value = targetVal || '';
}

function updateAsyncVisibility() {
    const followGlobal = $('np-imgcfg-async-follow-global')?.checked !== false;
    const overrideWrap = $('np-imgcfg-async-override-wrap');
    if (overrideWrap) overrideWrap.style.display = followGlobal ? 'none' : '';

    const indApi = Boolean($('np-imgcfg-async-ind-api')?.checked);
    const apiWrap = $('np-imgcfg-async-api-wrap');
    if (apiWrap) apiWrap.style.display = (!followGlobal && indApi) ? '' : 'none';
}

function applyAsyncFields(asyncCfg) {
    const a = asyncCfg || {};
    if ($('np-imgcfg-async-follow-global')) $('np-imgcfg-async-follow-global').checked = a.followGlobal !== false;
    renderAsyncPresetOptions(a.presetName || '');
    if ($('np-imgcfg-async-ask')) $('np-imgcfg-async-ask').checked = Boolean(a.askPromptBeforeGenerate);
    if ($('np-imgcfg-async-debug')) $('np-imgcfg-async-debug').checked = a.showDebug !== false;
    if ($('np-imgcfg-async-push-user')) $('np-imgcfg-async-push-user').checked = Boolean(a.pushUserMessageAsLast);
    if ($('np-imgcfg-async-ind-api')) $('np-imgcfg-async-ind-api').checked = Boolean(a.useIndependentApi);
    if ($('np-imgcfg-async-api-url')) $('np-imgcfg-async-api-url').value = a.customApi?.apiurl || '';
    if ($('np-imgcfg-async-api-key')) $('np-imgcfg-async-api-key').value = a.customApi?.key || '';
    if ($('np-imgcfg-async-api-model')) $('np-imgcfg-async-api-model').value = a.customApi?.model || '';
    if ($('np-imgcfg-async-api-source')) $('np-imgcfg-async-api-source').value = a.customApi?.source || 'openai';
    if ($('np-imgcfg-async-api-temp')) $('np-imgcfg-async-api-temp').value = String(a.customApi?.temperature ?? 0.3);
    if ($('np-imgcfg-async-api-tokens')) $('np-imgcfg-async-api-tokens').value = String(a.customApi?.max_tokens ?? 0);
    updateAsyncVisibility();
}

function fillFormFromConfig(cfg) {
    const c = normalizeImageConfig(cfg);
    workingProfiles = (c.nai.profiles || []).map(p => ({ ...p }));

    const enabledEl = $('np-imgcfg-enabled');
    if (enabledEl) enabledEl.checked = Boolean(c.enabled);

    const providerEl = $('np-imgcfg-provider');
    if (providerEl) providerEl.value = c.provider || 'nai';

    const modeEl = $('np-imgcfg-mode');
    if (modeEl) modeEl.value = c.nai.mode;

    const epEl = $('np-imgcfg-endpoint');
    if (epEl) epEl.value = c.nai.endpoint || NAI_DEFAULT_ENDPOINT;

    const keyEl = $('np-imgcfg-apikey');
    if (keyEl) keyEl.value = c.nai.apiKey || '';

    renderProfileOptions('');

    const modelSel = $('np-imgcfg-model');
    const modelCustom = $('np-imgcfg-model-custom');
    if (modelSel) {
        const known = NAI_MODELS.some(m => m.value === c.nai.model);
        if (known) {
            modelSel.value = c.nai.model;
            if (modelCustom) modelCustom.value = '';
        } else {
            modelSel.value = CUSTOM_VALUE;
            if (modelCustom) modelCustom.value = c.nai.model;
        }
    }

    const sizeSel = $('np-imgcfg-size');
    const sizeCustom = $('np-imgcfg-size-custom');
    if (sizeSel) {
        const knownSize = NAI_SIZE_PRESETS.some(s => s.value === c.nai.defaultSize);
        if (knownSize) {
            sizeSel.value = c.nai.defaultSize;
            if (sizeCustom) sizeCustom.value = '';
        } else {
            sizeSel.value = CUSTOM_VALUE;
            if (sizeCustom) sizeCustom.value = c.nai.defaultSize;
        }
    }

    const stepsEl = $('np-imgcfg-steps');
    if (stepsEl) stepsEl.value = String(c.nai.steps);

    const scaleEl = $('np-imgcfg-scale');
    if (scaleEl) scaleEl.value = String(c.nai.scale);

    const samplerEl = $('np-imgcfg-sampler');
    if (samplerEl) {
        ensureSelectOption(samplerEl, c.nai.sampler);
        samplerEl.value = c.nai.sampler;
    }

    const noiseEl = $('np-imgcfg-noise');
    if (noiseEl) {
        ensureSelectOption(noiseEl, c.nai.noiseSchedule);
        noiseEl.value = c.nai.noiseSchedule;
    }

    const maxSlotsEl = $('np-imgcfg-max-slots');
    if (maxSlotsEl) maxSlotsEl.value = String(c.prompt.maxSlots);

    const recentFloorsEl = $('np-imgcfg-recent-floors');
    if (recentFloorsEl) recentFloorsEl.value = String(c.prompt.recentFloors ?? 1);

    const filterModeEl = $('np-imgcfg-module-filter-mode');
    if (filterModeEl) filterModeEl.value = c.prompt.moduleFilterMode || 'selected';

    const suppressEl = $('np-imgcfg-suppress-module-prompt');
    if (suppressEl) suppressEl.checked = c.prompt.suppressModulePrompt !== false;

    const maxWidthEl = $('np-imgcfg-max-width');
    if (maxWidthEl) maxWidthEl.value = String(c.display.maxWidth);

    const autoRenderEl = $('np-imgcfg-auto-render');
    if (autoRenderEl) autoRenderEl.checked = c.display.autoRender !== false;

    renderPresetOptions(c.nai.defaultPresetId);
    renderPromptGroupPicker(c.prompt.promptGroupIds);
    renderModulePicker(c.prompt.selectedModules);
    applyAsyncFields(c.async);
    updateModeUi();
    updateCustomFieldsVisibility();
}

function collectDraftFromForm() {
    const modelSelVal = $('np-imgcfg-model')?.value || '';
    const model = modelSelVal === CUSTOM_VALUE
        ? ($('np-imgcfg-model-custom')?.value || '').trim() || 'nai-diffusion-4-5-full'
        : modelSelVal;

    const sizeSelVal = $('np-imgcfg-size')?.value || '';
    const defaultSize = sizeSelVal === CUSTOM_VALUE
        ? ($('np-imgcfg-size-custom')?.value || '').trim()
        : sizeSelVal;

    return {
        version: '1.0.0',
        enabled: Boolean($('np-imgcfg-enabled')?.checked),
        provider: $('np-imgcfg-provider')?.value || 'nai',
        nai: {
            mode: $('np-imgcfg-mode')?.value || 'direct',
            endpoint: ($('np-imgcfg-endpoint')?.value || '').trim(),
            apiKey: ($('np-imgcfg-apikey')?.value || '').trim(),
            profiles: workingProfiles.map(p => ({ ...p })),
            model,
            defaultSize,
            steps: Number($('np-imgcfg-steps')?.value),
            scale: Number($('np-imgcfg-scale')?.value),
            sampler: $('np-imgcfg-sampler')?.value || 'k_euler_ancestral',
            noiseSchedule: $('np-imgcfg-noise')?.value || 'karras',
            defaultPresetId: $('np-imgcfg-preset')?.value || '',
        },
        prompt: {
            promptGroupIds: [...workingPromptGroupIds],
            defaultGroupSeeded: Boolean(originalConfig?.prompt?.defaultGroupSeeded ?? configManager.getImageConfig()?.prompt?.defaultGroupSeeded),
            maxSlots: Number($('np-imgcfg-max-slots')?.value),
            recentFloors: Number($('np-imgcfg-recent-floors')?.value),
            moduleFilterMode: $('np-imgcfg-module-filter-mode')?.value || 'selected',
            selectedModules: ($('np-imgcfg-module-filter-mode')?.value || 'selected') === 'selected' && modulePicker
                ? modulePicker.getSelected()
                : [...workingSelectedModules],
            suppressModulePrompt: $('np-imgcfg-suppress-module-prompt')?.checked !== false,
        },
        async: {
            followGlobal: $('np-imgcfg-async-follow-global')?.checked !== false,
            presetName: $('np-imgcfg-async-preset')?.value || '',
            useIndependentApi: Boolean($('np-imgcfg-async-ind-api')?.checked),
            customApi: {
                apiurl: ($('np-imgcfg-async-api-url')?.value || '').trim(),
                key: ($('np-imgcfg-async-api-key')?.value || '').trim(),
                model: ($('np-imgcfg-async-api-model')?.value || '').trim(),
                source: $('np-imgcfg-async-api-source')?.value || 'openai',
                temperature: Number($('np-imgcfg-async-api-temp')?.value),
                max_tokens: Number($('np-imgcfg-async-api-tokens')?.value),
            },
            showDebug: $('np-imgcfg-async-debug')?.checked !== false,
            pushUserMessageAsLast: Boolean($('np-imgcfg-async-push-user')?.checked),
            askPromptBeforeGenerate: Boolean($('np-imgcfg-async-ask')?.checked),
        },
        display: {
            autoRender: Boolean($('np-imgcfg-auto-render')?.checked),
            maxWidth: Number($('np-imgcfg-max-width')?.value),
        },
    };
}

function hasUnsavedChanges() {
    if (!originalConfigJson) return false;
    const normalizedDraft = normalizeImageConfig(collectDraftFromForm());
    return JSON.stringify(normalizedDraft) !== originalConfigJson;
}

function checkForChanges() {
    const saveBtn = $('np-imgcfg-save');
    if (!saveBtn) return false;

    const changed = hasUnsavedChanges();
    saveBtn.disabled = !changed;
    if (changed) {
        saveBtn.classList.remove('btn-secondary');
        saveBtn.classList.add('btn-primary');
    } else {
        saveBtn.classList.remove('btn-primary');
        saveBtn.classList.add('btn-secondary');
    }
    if (saveBtn.dataset.saving !== 'true') {
        saveBtn.textContent = '保存';
    }
    return changed;
}

function showSavedFeedback() {
    const btn = $('np-imgcfg-save');
    if (!btn || btn.dataset.saving === 'true') return;
    btn.dataset.saving = 'true';
    btn.textContent = '✔ 已保存';
    btn.classList.add('saved');

    setTimeout(() => {
        btn.dataset.saving = 'false';
        btn.classList.remove('saved');
        checkForChanges();
    }, 1000);
}

function buildDiffLookupMaps() {
    const presetNameById = new Map();
    for (const p of listAvailablePresets()) {
        presetNameById.set(p.id, p.name);
    }
    const promptGroupNameById = new Map();
    for (const g of getTextPromptGroups()) {
        promptGroupNameById.set(g.id, g.name || '(未命名组)');
    }
    return { presetNameById, promptGroupNameById };
}

function restoreOriginal() {
    const snap = cloneNormalized(originalConfig);
    fillFormFromConfig(snap);
    checkForChanges();
    showToast(doc, '已撤销未保存的修改', 'info');
}

function commitSave(normalizedDraft) {
    const ok = configManager.setImageConfig(normalizedDraft);
    if (!ok) {
        showToast(doc, '生图设置保存失败', 'error');
        return false;
    }
    originalConfig = cloneNormalized(configManager.getImageConfig());
    originalConfigJson = JSON.stringify(originalConfig);
    fillFormFromConfig(originalConfig);
    checkForChanges();
    showSavedFeedback();
    return true;
}

function confirmAndSave() {
    const draft = collectDraftFromForm();
    const validation = validateImageConfig(draft);
    if (!validation.isValid) {
        showToast(doc, validation.errors[0] || '生图配置校验失败', 'error');
        return;
    }

    const normalizedDraft = normalizeImageConfig(draft);
    const { presetNameById, promptGroupNameById } = buildDiffLookupMaps();
    const summary = generateImageConfigChangesSummary(originalConfig, normalizedDraft, {
        presetNameById,
        promptGroupNameById,
    });

    if (!summary.hasChanges) {
        showSavedFeedback();
        return;
    }

    const dialog = new IframeDialog(doc);
    dialog.open({
        title: '确认保存更改',
        content: summary.html,
        buttons: [
            {
                text: '撤销修改',
                className: 'btn-secondary',
                align: 'left',
                onClick: (d) => {
                    restoreOriginal();
                    d.close();
                },
            },
            {
                text: '取消',
                className: 'btn-secondary',
                onClick: (d) => d.close(),
            },
            {
                text: '确认保存',
                className: 'btn-primary',
                onClick: (d) => {
                    d.close();
                    commitSave(normalizedDraft);
                },
            },
        ],
    });
}

function promptProfileNameDialog(initialName = '') {
    return new Promise((resolve) => {
        const dlg = new IframeDialog(doc);
        let settled = false;
        const finish = (val) => {
            if (settled) return;
            settled = true;
            resolve(val);
        };
        const safeInitial = String(initialName || '')
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;')
            .replace(/</g, '&lt;');

        dlg.open({
            title: '保存 NAI 连接档案',
            content: `
                <div class="np-form-row" style="margin-bottom:0;">
                    <label for="np-imgcfg-profile-name-input">档案名称（同名将覆盖更新）</label>
                    <input type="text" id="np-imgcfg-profile-name-input" class="np-input" value="${safeInitial}" placeholder="例如：官网直连 / 自建反代" />
                </div>
            `,
            onClose: () => finish(null),
            buttons: [
                { text: '取消', className: 'btn-secondary', onClick: () => { finish(null); dlg.close(); } },
                {
                    text: '确定',
                    className: 'btn-primary',
                    onClick: () => {
                        const input = doc.getElementById('np-imgcfg-profile-name-input');
                        const name = (input?.value || '').trim();
                        if (!name) {
                            input?.focus();
                            return;
                        }
                        finish(name);
                        dlg.close();
                    },
                },
            ],
        });

        setTimeout(() => {
            const input = doc.getElementById('np-imgcfg-profile-name-input');
            input?.focus();
            input?.select();
            input?.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    const name = (input.value || '').trim();
                    if (!name) return;
                    finish(name);
                    dlg.close();
                }
            });
        }, 20);
    });
}

async function handleSaveProfile() {
    const sel = $('np-imgcfg-profile');
    const currentProfile = workingProfiles.find(p => p.id === sel?.value) || null;
    const name = await promptProfileNameDialog(currentProfile?.name || '');
    if (!name) return;

    const mode = $('np-imgcfg-mode')?.value || 'direct';
    const endpoint = ($('np-imgcfg-endpoint')?.value || '').trim() || NAI_DEFAULT_ENDPOINT;
    const apiKey = ($('np-imgcfg-apikey')?.value || '').trim();

    const existing = workingProfiles.find(p => p.name === name);
    let targetId;
    if (existing) {
        existing.mode = mode;
        existing.endpoint = endpoint;
        existing.apiKey = apiKey;
        targetId = existing.id;
    } else {
        targetId = createNaiProfileId();
        workingProfiles.push({ id: targetId, name, mode, endpoint, apiKey });
    }

    renderProfileOptions(targetId);
    checkForChanges();
    showToast(doc, `已更新档案草稿「${name}」，请点击顶栏「保存」生效`, 'info');
}

async function handleDeleteProfile() {
    const sel = $('np-imgcfg-profile');
    const targetId = sel?.value || '';
    const target = workingProfiles.find(p => p.id === targetId);
    if (!target) return;

    const confirmed = await confirmWithDialog(doc, {
        title: '删除连接档案',
        message: `确定移除连接档案「${target.name}」？`,
        hint: '需点击顶栏「保存」后正式生效。',
        confirmText: '移除',
    });
    if (!confirmed) return;

    workingProfiles = workingProfiles.filter(p => p.id !== targetId);
    renderProfileOptions('');
    checkForChanges();
    showToast(doc, `已移除档案草稿「${target.name}」，请点击顶栏「保存」生效`, 'info');
}

function setTestStatus(message, kind = 'info') {
    const el = $('np-imgcfg-test-status');
    if (!el) return;
    if (!message) {
        el.style.display = 'none';
        el.textContent = '';
        el.className = 'np-imgcfg-test-status';
        return;
    }
    el.style.display = '';
    el.textContent = message;
    el.className = `np-imgcfg-test-status is-${kind}`;
}

function setTestRunning(running) {
    const runBtn = $('np-imgcfg-test-run');
    const abortBtn = $('np-imgcfg-test-abort');
    if (runBtn) {
        runBtn.disabled = running;
        runBtn.textContent = running ? '生成中…' : '🎨 测试出图';
    }
    if (abortBtn) {
        abortBtn.style.display = running ? '' : 'none';
    }
}

function clearPreviewCard() {
    revokeLastBlobUrl();
    lastTestSavedPath = '';
    const imgEl = $('np-imgcfg-test-img');
    if (imgEl) imgEl.removeAttribute('src');
    const card = $('np-imgcfg-test-result');
    if (card) card.style.display = 'none';
}

async function handleRunTestGenerate() {
    if (activeTestController) return;

    const prompt = ($('np-imgcfg-test-prompt')?.value || '').trim();
    const negative = ($('np-imgcfg-test-neg')?.value || '').trim();
    if (!prompt) {
        showToast(doc, '请先填写测试正向提示词', 'warning');
        $('np-imgcfg-test-prompt')?.focus();
        return;
    }

    const draft = collectDraftFromForm();
    const validation = validateImageConfig(draft);
    if (!validation.isValid) {
        setTestStatus(validation.errors[0] || '连接/参数配置有误', 'error');
        return;
    }
    const normalizedCfg = normalizeImageConfig(draft);

    if (normalizedCfg.nai.mode !== 'st' && !normalizedCfg.nai.apiKey) {
        setTestStatus('请先填写 NAI API Token 后再测试出图', 'error');
        $('np-imgcfg-apikey')?.focus();
        return;
    }

    const testPresetVal = $('np-imgcfg-test-preset')?.value;
    const presetId = testPresetVal === FOLLOW_DEFAULT_PRESET ? undefined : testPresetVal;
    const testSize = ($('np-imgcfg-test-size')?.value || '').trim() || undefined;

    const seedRaw = ($('np-imgcfg-test-seed')?.value || '').trim();
    let seed;
    if (seedRaw !== '') {
        const parsedSeed = Number(seedRaw);
        if (!Number.isInteger(parsedSeed) || parsedSeed < 0) {
            setTestStatus('Seed 必须是非负整数，或留空以随机生成', 'error');
            return;
        }
        seed = parsedSeed;
    }

    const resultCard = $('np-imgcfg-test-result');
    const imgEl = $('np-imgcfg-test-img');
    const metaEl = $('np-imgcfg-test-meta');
    const dumpEl = $('np-imgcfg-test-prompts-dump');

    const controller = new AbortController();
    activeTestController = controller;
    setTestRunning(true);
    setTestStatus('1/3 正在请求 NAI 生成图片…', 'loading');

    try {
        const result = await generateAndSaveImage(
            {
                prompt,
                negative,
                size: testSize,
                presetId,
                seed,
            },
            {
                imageConfig: normalizedCfg,
                folder: IMAGE_TEST_FOLDER,
                imageId: generateImageId('test_img'),
                signal: controller.signal,
            },
        );

        setTestStatus('2/3 已落盘到 ST 图片目录，正在回读验证显示…', 'loading');

        const fetched = await fetchImageBlobUrl(result.path);
        revokeLastBlobUrl();
        lastTestBlobUrl = fetched.url;
        lastTestSavedPath = result.path;

        if (imgEl) {
            imgEl.src = fetched.url;
            imgEl.style.maxWidth = `${normalizedCfg.display.maxWidth}px`;
        }
        if (metaEl) {
            const presetLabel = result.presetInfo?.status === 'ok'
                ? result.presetInfo.name
                : (result.presetInfo?.missing ? `${result.presetInfo.name}（失联，已忽略）` : '无');
            metaEl.textContent = [
                `ID: ${result.imageId}`,
                `路径: ${result.path}`,
                `Seed: ${result.seed}`,
                `尺寸: ${result.width}×${result.height}`,
                `模型: ${result.model}`,
                `模式: ${result.mode}`,
                `预设: ${presetLabel}`,
                `耗时: ${(result.durationMs / 1000).toFixed(2)}s`,
            ].join(' · ');
        }
        if (dumpEl) {
            dumpEl.textContent = `[Positive]\n${result.resolvedPrompt}\n\n[Negative]\n${result.resolvedNegative || '(空)'}`;
        }
        if (resultCard) resultCard.style.display = '';

        const missingNotice = result.presetInfo?.missing
            ? `（注意：${result.presetInfo.reason}）`
            : '';
        const unsavedNotice = hasUnsavedChanges()
            ? '（提示：当前测试使用的是未保存草稿，请点击右上角「保存」后正文配图才会生效）'
            : '';
        setTestStatus(
            `3/3 闭环成功：已生成并落盘回显${missingNotice}${unsavedNotice}`,
            (result.presetInfo?.missing || unsavedNotice) ? 'warning' : 'success',
        );
        debugLog('[ImageGenSettings] 测试出图闭环完成', { imageId: result.imageId, path: result.path, seed: result.seed });
    } catch (err) {
        if (err?.name === 'AbortError') {
            setTestStatus('已中止本次测试出图', 'info');
        } else {
            errorLog('[ImageGenSettings] 测试出图失败:', err);
            const unsavedNotice = hasUnsavedChanges() ? '（提示：当前有未保存改动）' : '';
            setTestStatus(`测试出图失败：${err?.message || err}${unsavedNotice}`, 'error');
        }
    } finally {
        if (activeTestController === controller) {
            activeTestController = null;
        }
        setTestRunning(false);
    }
}

async function handleDeleteTestImage() {
    if (!lastTestSavedPath) return;
    const pathToDelete = lastTestSavedPath;
    try {
        await deleteImage(pathToDelete);
        clearPreviewCard();
        setTestStatus(`已删除测试图：${pathToDelete}`, 'info');
        showToast(doc, '已删除测试图', 'success');
    } catch (err) {
        errorLog('[ImageGenSettings] 删除测试图失败:', err);
        showToast(doc, `删除失败：${err?.message || err}`, 'error');
    }
}

async function handleClearTestImages() {
    try {
        const testItems = await listImages({ folder: IMAGE_TEST_FOLDER });
        if (testItems.length === 0) {
            showToast(doc, `当前没有已保存的测试图（user/images/${IMAGE_TEST_FOLDER}/ 为空）`, 'info');
            return;
        }

        const confirmed = await confirmWithDialog(doc, {
            title: '清空测试图',
            message: `确定清空测试图目录（<code>user/images/${IMAGE_TEST_FOLDER}/</code>）中的全部 <b>${testItems.length}</b> 张图片吗？`,
            hint: '仅清理测试目录，不影响正式配图目录（ccore_images），删除后不可恢复。',
            confirmText: '清空',
        });
        if (!confirmed) return;

        const res = await clearImageFolder(IMAGE_TEST_FOLDER);
        if (lastTestSavedPath && lastTestSavedPath.includes(`/${IMAGE_TEST_FOLDER}/`)) {
            clearPreviewCard();
        }
        const msg = res.failed > 0
            ? `已清理 ${res.deleted} 张测试图，失败 ${res.failed} 张`
            : `已清空 ${res.deleted} 张测试图`;
        setTestStatus(msg, res.failed > 0 ? 'warning' : 'success');
        showToast(doc, msg, res.failed > 0 ? 'warning' : 'success');
    } catch (err) {
        errorLog('[ImageGenSettings] 清空测试图失败:', err);
        showToast(doc, `清空失败：${err?.message || err}`, 'error');
    }
}

function bindChangeTracking() {
    const trackedIds = [
        'np-imgcfg-enabled',
        'np-imgcfg-provider',
        'np-imgcfg-mode',
        'np-imgcfg-endpoint',
        'np-imgcfg-apikey',
        'np-imgcfg-model',
        'np-imgcfg-model-custom',
        'np-imgcfg-size',
        'np-imgcfg-size-custom',
        'np-imgcfg-steps',
        'np-imgcfg-scale',
        'np-imgcfg-sampler',
        'np-imgcfg-noise',
        'np-imgcfg-preset',
        'np-imgcfg-max-slots',
        'np-imgcfg-recent-floors',
        'np-imgcfg-module-filter-mode',
        'np-imgcfg-suppress-module-prompt',
        'np-imgcfg-max-width',
        'np-imgcfg-auto-render',
        'np-imgcfg-async-follow-global',
        'np-imgcfg-async-preset',
        'np-imgcfg-async-ask',
        'np-imgcfg-async-debug',
        'np-imgcfg-async-push-user',
        'np-imgcfg-async-ind-api',
        'np-imgcfg-async-api-url',
        'np-imgcfg-async-api-key',
        'np-imgcfg-async-api-model',
        'np-imgcfg-async-api-source',
        'np-imgcfg-async-api-temp',
        'np-imgcfg-async-api-tokens',
    ];
    for (const id of trackedIds) {
        const el = $(id);
        if (!el) continue;
        el.addEventListener('input', checkForChanges);
        el.addEventListener('change', checkForChanges);
    }

    const pickWrap = $('np-imgcfg-module-pick-wrap');
    if (pickWrap) {
        pickWrap.addEventListener('change', () => {
            if (modulePicker) workingSelectedModules = modulePicker.getSelected();
            checkForChanges();
        });
        pickWrap.addEventListener('click', (e) => {
            if (e.target.closest('button[data-act]')) {
                setTimeout(() => {
                    if (modulePicker) workingSelectedModules = modulePicker.getSelected();
                    checkForChanges();
                }, 0);
            }
        });
    }
}

function bindEvents() {
    $('np-imgcfg-save')?.addEventListener('click', confirmAndSave);

    $('np-imgcfg-mode')?.addEventListener('change', updateModeUi);
    $('np-imgcfg-model')?.addEventListener('change', updateCustomFieldsVisibility);
    $('np-imgcfg-size')?.addEventListener('change', updateCustomFieldsVisibility);

    $('np-imgcfg-apikey-toggle')?.addEventListener('click', () => {
        const input = $('np-imgcfg-apikey');
        const btn = $('np-imgcfg-apikey-toggle');
        if (!input || !btn) return;
        const hidden = input.type === 'password';
        input.type = hidden ? 'text' : 'password';
        btn.textContent = hidden ? '隐藏' : '显示';
    });

    $('np-imgcfg-profile')?.addEventListener('change', (e) => {
        const id = e.target.value;
        const delBtn = $('np-imgcfg-profile-del');
        if (delBtn) delBtn.disabled = !id;
        const profile = workingProfiles.find(p => p.id === id);
        if (!profile) return;
        if ($('np-imgcfg-mode')) $('np-imgcfg-mode').value = profile.mode || 'direct';
        if ($('np-imgcfg-endpoint')) $('np-imgcfg-endpoint').value = profile.endpoint || NAI_DEFAULT_ENDPOINT;
        if ($('np-imgcfg-apikey')) $('np-imgcfg-apikey').value = profile.apiKey || '';
        updateModeUi();
        checkForChanges();
        showToast(doc, `已载入连接档案「${profile.name}」，确认无误后请点击「保存」`, 'info');
    });

    $('np-imgcfg-profile-save')?.addEventListener('click', handleSaveProfile);
    $('np-imgcfg-profile-del')?.addEventListener('click', handleDeleteProfile);

    $('np-imgcfg-preset')?.addEventListener('change', () => {
        renderPresetOptions($('np-imgcfg-preset')?.value || '');
    });

    $('np-imgcfg-open-promptlib')?.addEventListener('click', () => {
        window.dispatchEvent(new CustomEvent('ccore:open-prompt-library'));
    });

    $('np-imgcfg-module-filter-mode')?.addEventListener('change', () => {
        const wrap = $('np-imgcfg-module-pick-wrap');
        if (wrap) {
            wrap.style.display = ($('np-imgcfg-module-filter-mode')?.value || 'selected') === 'selected' ? '' : 'none';
        }
        checkForChanges();
    });

    let wasFollowingGlobal = true;
    $('np-imgcfg-async-follow-global')?.addEventListener('focus', () => {
        wasFollowingGlobal = $('np-imgcfg-async-follow-global')?.checked !== false;
    });
    $('np-imgcfg-async-follow-global')?.addEventListener('change', (e) => {
        const nowFollowing = Boolean(e.target.checked);
        if (wasFollowingGlobal && !nowFollowing) {
            const g = configManager.getGlobalAsyncConfig() || {};
            applyAsyncFields({
                followGlobal: false,
                presetName: g.presetName || '',
                useIndependentApi: Boolean(g.useIndependentApi),
                customApi: g.customApi || {},
                showDebug: g.showDebug !== false,
                pushUserMessageAsLast: Boolean(g.pushUserMessageAsLast),
                askPromptBeforeGenerate: Boolean(g.askPromptBeforeGenerate),
            });
        } else {
            updateAsyncVisibility();
        }
        wasFollowingGlobal = nowFollowing;
        checkForChanges();
    });

    $('np-imgcfg-async-ind-api')?.addEventListener('change', () => {
        updateAsyncVisibility();
        checkForChanges();
    });

    $('np-imgcfg-async-preset')?.addEventListener('focus', () => {
        renderAsyncPresetOptions();
    });

    $('np-imgcfg-test-run')?.addEventListener('click', handleRunTestGenerate);
    $('np-imgcfg-test-abort')?.addEventListener('click', () => {
        if (activeTestController) {
            activeTestController.abort();
        }
    });
    $('np-imgcfg-test-delete')?.addEventListener('click', handleDeleteTestImage);
    $('np-imgcfg-test-clear-all')?.addEventListener('click', handleClearTestImages);

    $('np-imgcfg-test-img')?.addEventListener('click', () => {
        if (lastTestBlobUrl) {
            window.open(lastTestBlobUrl, '_blank', 'noopener');
        }
    });

    bindChangeTracking();
}

/**
 * 初始化「生图设置」Tab
 * @param {Document} iframeDocument
 */
export function initImageGenSettings(iframeDocument) {
    if (!iframeDocument) return;
    doc = iframeDocument;
    if (initialized) {
        refreshImageGenSettings(doc);
        return;
    }
    initialized = true;

    populateStaticSelects();
    bindEvents();

    originalConfig = cloneNormalized(configManager.getImageConfig());
    originalConfigJson = JSON.stringify(originalConfig);
    fillFormFromConfig(originalConfig);
    checkForChanges();

    promptLibraryReady()
        .then(() => ensureDefaultImagePromptGroup())
        .then(() => {
            if (!doc) return;
            if (!hasUnsavedChanges()) {
                originalConfig = cloneNormalized(configManager.getImageConfig());
                originalConfigJson = JSON.stringify(originalConfig);
                fillFormFromConfig(originalConfig);
            } else {
                renderPromptGroupPicker();
            }
            checkForChanges();
        })
        .catch(() => { /* 忽略提示词库读取失败 */ });

    if (!promptLibListenerBound) {
        promptLibListenerBound = true;
        window.addEventListener(PROMPT_LIBRARY_EVENT, () => {
            if (!doc) return;
            renderPromptGroupPicker();
            checkForChanges();
        });
    }
}

/**
 * 重开抽屉或切换至「生图设置」Tab 时同步预设/配置最新状态
 * @param {Document} iframeDocument
 */
export function refreshImageGenSettings(iframeDocument) {
    if (iframeDocument) doc = iframeDocument;
    if (!doc) return;
    if (!initialized) {
        initImageGenSettings(doc);
        return;
    }
    if (!hasUnsavedChanges()) {
        originalConfig = cloneNormalized(configManager.getImageConfig());
        originalConfigJson = JSON.stringify(originalConfig);
        fillFormFromConfig(originalConfig);
        checkForChanges();
    } else {
        renderPresetOptions();
        renderPromptGroupPicker();
        renderModulePicker();
    }
}
