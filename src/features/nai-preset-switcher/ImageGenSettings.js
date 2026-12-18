// src/features/nai-preset-switcher/ImageGenSettings.js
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
    TEST_IMAGE_PREFIX,
    generateImageId,
    fetchImageBlobUrl,
    deleteImage,
    listImages,
    clearImagesByFilter,
} from '../../shared/imageBridge.js';
import {
    ready as promptLibraryReady,
    getTextPromptGroups,
} from '../../singleton/promptLibraryStore.js';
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

function renderPromptEntryOptions(selectedEntryId) {
    const sel = $('np-imgcfg-prompt-entry');
    if (!sel) return;

    const targetId = selectedEntryId !== undefined ? selectedEntryId : sel.value;
    const groups = getTextPromptGroups();
    sel.innerHTML = '<option value="">（不使用提示词库条目，仅使用下方系统提示词）</option>';

    for (const group of groups) {
        const prompts = Array.isArray(group.prompts) ? group.prompts : [];
        if (prompts.length === 0) continue;
        const optgroup = doc.createElement('optgroup');
        optgroup.label = group.name || '未命名分组';
        for (const p of prompts) {
            const opt = doc.createElement('option');
            opt.value = p.id;
            opt.textContent = p.label || '(未命名条目)';
            optgroup.appendChild(opt);
        }
        sel.appendChild(optgroup);
    }

    if (targetId) {
        const exists = Array.from(sel.options).some(o => o.value === targetId);
        if (!exists) {
            const ghost = doc.createElement('option');
            ghost.value = targetId;
            ghost.textContent = `${targetId}（条目已缺失）`;
            sel.appendChild(ghost);
        }
        sel.value = targetId;
    } else {
        sel.value = '';
    }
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

    const sysPromptEl = $('np-imgcfg-system-prompt');
    if (sysPromptEl) sysPromptEl.value = c.prompt.systemPrompt || '';

    const maxSlotsEl = $('np-imgcfg-max-slots');
    if (maxSlotsEl) maxSlotsEl.value = String(c.prompt.maxSlots);

    const maxWidthEl = $('np-imgcfg-max-width');
    if (maxWidthEl) maxWidthEl.value = String(c.display.maxWidth);

    const autoRenderEl = $('np-imgcfg-auto-render');
    if (autoRenderEl) autoRenderEl.checked = c.display.autoRender !== false;

    renderPresetOptions(c.nai.defaultPresetId);
    renderPromptEntryOptions(c.prompt.promptEntryId);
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
            promptEntryId: $('np-imgcfg-prompt-entry')?.value || '',
            systemPrompt: $('np-imgcfg-system-prompt')?.value || '',
            maxSlots: Number($('np-imgcfg-max-slots')?.value),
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
    const promptNameById = new Map();
    for (const g of getTextPromptGroups()) {
        for (const p of (g.prompts || [])) {
            promptNameById.set(p.id, p.label || '(未命名条目)');
        }
    }
    return { presetNameById, promptNameById };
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
    const { presetNameById, promptNameById } = buildDiffLookupMaps();
    const summary = generateImageConfigChangesSummary(originalConfig, normalizedDraft, {
        presetNameById,
        promptNameById,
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
        setTestStatus(`3/3 闭环成功：已生成并落盘回显${missingNotice}`, result.presetInfo?.missing ? 'warning' : 'success');
        debugLog('[ImageGenSettings] 测试出图闭环完成', { imageId: result.imageId, path: result.path, seed: result.seed });
    } catch (err) {
        if (err?.name === 'AbortError') {
            setTestStatus('已中止本次测试出图', 'info');
        } else {
            errorLog('[ImageGenSettings] 测试出图失败:', err);
            setTestStatus(`测试出图失败：${err?.message || err}`, 'error');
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

async function runClearTestImages(predicate) {
    const res = await clearImagesByFilter(predicate);
    if (lastTestSavedPath) {
        const stillExists = (await listImages().catch(() => [])).some(i => i.path === lastTestSavedPath);
        if (!stillExists) clearPreviewCard();
    }
    const msg = res.failed > 0
        ? `已清理 ${res.deleted} 张图片，失败 ${res.failed} 张`
        : `已清空 ${res.deleted} 张图片`;
    setTestStatus(msg, res.failed > 0 ? 'warning' : 'success');
    showToast(doc, msg, res.failed > 0 ? 'warning' : 'success');
}

async function handleClearTestImages() {
    try {
        const all = await listImages();
        if (all.length === 0) {
            showToast(doc, '当前没有已保存的测试图', 'info');
            return;
        }

        const testItems = all.filter(item => item.filename.startsWith(TEST_IMAGE_PREFIX));
        const otherItems = all.filter(item => !item.filename.startsWith(TEST_IMAGE_PREFIX));

        if (otherItems.length === 0) {
            const confirmed = await confirmWithDialog(doc, {
                title: '清空测试图',
                message: `确定删除目录中的全部 ${testItems.length} 张测试图（${TEST_IMAGE_PREFIX}*）吗？`,
                hint: '此操作不可恢复。',
                confirmText: '清空',
            });
            if (!confirmed) return;
            await runClearTestImages(item => item.filename.startsWith(TEST_IMAGE_PREFIX));
            return;
        }

        const action = await new Promise((resolve) => {
            const dlg = new IframeDialog(doc);
            let settled = false;
            const finish = (val) => {
                if (settled) return;
                settled = true;
                resolve(val);
            };
            const buttons = [
                { text: '取消', className: 'btn-primary', onClick: () => { finish('cancel'); dlg.close(); } },
            ];
            if (testItems.length > 0) {
                buttons.push({
                    text: `仅清空测试图 (${testItems.length})`,
                    className: 'btn-secondary',
                    onClick: () => { finish('test'); dlg.close(); },
                });
            }
            buttons.push({
                text: `清空全部 (${all.length})`,
                className: 'btn-danger',
                onClick: () => { finish('all'); dlg.close(); },
            });

            dlg.open({
                title: '清空测试图',
                content: `
                    <p>找到 <b>${testItems.length}</b> 张测试图（<code>${TEST_IMAGE_PREFIX}*</code>），目录中另有 <b>${otherItems.length}</b> 张其他图片（含早期未带前缀的测试图）。</p>
                    <p style="opacity:0.75">请选择清理范围，删除后不可恢复。</p>
                `,
                onClose: () => finish('cancel'),
                buttons,
            });
        });

        if (action === 'test') {
            await runClearTestImages(item => item.filename.startsWith(TEST_IMAGE_PREFIX));
        } else if (action === 'all') {
            await runClearTestImages(() => true);
        }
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
        'np-imgcfg-prompt-entry',
        'np-imgcfg-system-prompt',
        'np-imgcfg-max-slots',
        'np-imgcfg-max-width',
        'np-imgcfg-auto-render',
    ];
    for (const id of trackedIds) {
        const el = $(id);
        if (!el) continue;
        el.addEventListener('input', checkForChanges);
        el.addEventListener('change', checkForChanges);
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
        .then(() => {
            if (!doc) return;
            renderPromptEntryOptions();
            checkForChanges();
        })
        .catch(() => { /* 忽略提示词库读取失败 */ });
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
        renderPromptEntryOptions();
    }
}
