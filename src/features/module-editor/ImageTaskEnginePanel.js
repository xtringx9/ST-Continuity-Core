// src/features/module-editor/ImageTaskEnginePanel.js
// 「生成任务 → 配图 → 引擎与显示」面板：
//   汇总原「文生图工作台 → 生图设置」全部能力（NAI 接口、默认生图参数、文内显示、测试出图闭环）。
//   连接档案 UI 已按需隐藏（底层 nai.profiles 数据原样保留兼容）。

import configManager from '../../singleton/configManager.js';
import {
    NAI_MODELS,
    NAI_SAMPLERS,
    NAI_NOISE_SCHEDULES,
    NAI_SIZE_PRESETS,
    NAI_DEFAULT_ENDPOINT,
    normalizeImageConfig,
    validateImageConfig,
} from '../../config/imageConfigTemplate.js';
import { listAvailablePresets } from '../../services/image/presetResolver.js';
import { generateAndSaveImage } from '../../services/image/imageProvider.js';
import {
    IMAGE_TEST_FOLDER,
    generateImageId,
    fetchImageBlobUrl,
    deleteImage,
    listImages,
    clearImageFolder,
} from '../../shared/imageBridge.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';
import { debugLog, errorLog } from '../../utils/logger.js';

const CUSTOM_VALUE = '__CUSTOM__';
const FOLLOW_DEFAULT_PRESET = '__DEFAULT__';

let activeTestController = null;
let lastTestBlobUrl = '';
let lastTestSavedPath = '';

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function revokeLastBlobUrl() {
    if (lastTestBlobUrl) {
        try { URL.revokeObjectURL(lastTestBlobUrl); } catch { /* 忽略 */ }
        lastTestBlobUrl = '';
    }
}

function ensureSelectOption(doc, sel, value) {
    if (!sel || !value) return;
    if (!Array.from(sel.options).some(o => o.value === value)) {
        const opt = doc.createElement('option');
        opt.value = value;
        opt.textContent = value;
        sel.appendChild(opt);
    }
}

/**
 * 构建「引擎与显示」标签页 HTML
 */
export function buildImageTaskEngineHtml() {
    return `
        <div class="form-grid cc-form-section">
            <div class="form-section-title cc-section-head">
                <span>生图后端</span>
                <select id="gen-img-provider" class="gen-img-provider-select" title="选择生图后端">
                    <option value="nai">NovelAI (NAI)</option>
                </select>
            </div>
            <div class="form-group">
                <label for="gen-img-mode">接入模式</label>
                <select id="gen-img-mode">
                    <option value="direct">浏览器直连 (direct)</option>
                    <option value="st">酒馆内置接口 (st)</option>
                </select>
            </div>
            <div class="form-group">
                <label for="gen-img-endpoint">接口地址</label>
                <input type="text" id="gen-img-endpoint" placeholder="https://image.novelai.net" />
            </div>
            <div class="form-group form-full-width gen-imgcfg-apikey-row">
                <label for="gen-img-apikey">API Token</label>
                <input type="password" id="gen-img-apikey" autocomplete="off" placeholder="pst-..." />
                <button type="button" id="gen-img-apikey-toggle" class="btn-secondary">显示</button>
            </div>
        </div>

        <div class="form-grid cc-form-section">
            <div class="form-section-title">默认生图参数</div>
            <div class="form-group">
                <label for="gen-img-model">模型</label>
                <select id="gen-img-model"></select>
            </div>
            <div class="form-group" id="gen-img-model-custom-wrap" style="display:none;">
                <label for="gen-img-model-custom">自定义模型</label>
                <input type="text" id="gen-img-model-custom" placeholder="例如 nai-diffusion-5-full" />
            </div>
            <div class="form-group">
                <label for="gen-img-size">默认画幅</label>
                <select id="gen-img-size"></select>
            </div>
            <div class="form-group" id="gen-img-size-custom-wrap" style="display:none;">
                <label for="gen-img-size-custom">自定义尺寸</label>
                <input type="text" id="gen-img-size-custom" placeholder="宽x高，如 896x1152" />
            </div>
            <div class="form-group">
                <label for="gen-img-steps">步数 (Steps)</label>
                <input type="number" id="gen-img-steps" min="1" max="50" step="1" />
            </div>
            <div class="form-group">
                <label for="gen-img-scale">引导系数 (CFG)</label>
                <input type="number" id="gen-img-scale" min="0" max="30" step="0.5" />
            </div>
            <div class="form-group">
                <label for="gen-img-sampler">采样器</label>
                <select id="gen-img-sampler"></select>
            </div>
            <div class="form-group">
                <label for="gen-img-noise">噪声调度</label>
                <select id="gen-img-noise"></select>
            </div>
        </div>

        <div class="form-grid cc-form-section">
            <div class="form-section-title">文内显示设置</div>
            <div class="form-group">
                <label for="gen-img-size-mode">图片尺寸限制方式</label>
                <select id="gen-img-size-mode">
                    <option value="maxHeight">按最大高度限制 (px)</option>
                    <option value="percent">按宽度百分比 (%)</option>
                </select>
            </div>
            <div class="form-group" id="gen-img-max-height-wrap">
                <label for="gen-img-max-height">图片最大高度 (px)</label>
                <input type="number" id="gen-img-max-height" min="120" max="2000" step="10" />
            </div>
            <div class="form-group" id="gen-img-width-percent-wrap" style="display:none;">
                <label for="gen-img-width-percent">图片宽度百分比 (%)</label>
                <input type="number" id="gen-img-width-percent" min="15" max="100" step="5" />
            </div>
            <div class="form-group gen-imgcfg-switch-row">
                <label for="gen-img-auto-render">行内自动渲染图片卡片</label>
                <label class="toggle-switch">
                    <input type="checkbox" id="gen-img-auto-render" />
                    <span class="slider"></span>
                </label>
            </div>
        </div>

        <div class="form-grid cc-form-section">
            <div class="form-section-title">测试出图（单图闭环）</div>
            <div class="form-group form-stacked form-full-width">
                <label for="gen-img-test-prompt">正向提示词</label>
                <textarea id="gen-img-test-prompt" rows="3" placeholder="输入英文 tag，如 1girl, solo, silver hair, sunlight, outdoors">1girl, solo, silver hair, blue eyes, sunlight, detailed background, upper body</textarea>
            </div>
            <div class="form-group form-stacked form-full-width">
                <label for="gen-img-test-neg">额外负向提示词（可选）</label>
                <textarea id="gen-img-test-neg" rows="2" placeholder="将与所选画风预设的通用负面拼接；留空则仅用预设负面"></textarea>
            </div>
            <div class="form-group">
                <label for="gen-img-test-preset">临时画风预设</label>
                <select id="gen-img-test-preset">
                    <option value="${FOLLOW_DEFAULT_PRESET}">跟随默认画风预设</option>
                    <option value="">不使用画风预设</option>
                </select>
            </div>
            <div class="form-group">
                <label for="gen-img-test-size">临时画幅</label>
                <select id="gen-img-test-size">
                    <option value="">跟随默认画幅</option>
                </select>
            </div>
            <div class="form-group">
                <label for="gen-img-test-seed">Seed（留空随机）</label>
                <input type="number" id="gen-img-test-seed" min="0" step="1" placeholder="随机" />
            </div>
            <div class="form-group gen-imgcfg-test-actions">
                <button type="button" id="gen-img-test-clear-all" class="btn-secondary">🧹 清空测试图</button>
                <button type="button" id="gen-img-test-abort" class="btn-secondary" style="display:none;">中止</button>
                <button type="button" id="gen-img-test-run" class="btn-primary">🎨 测试出图</button>
            </div>
            <div id="gen-img-test-status" class="gen-imgcfg-test-status form-full-width" style="display:none;"></div>
            <div id="gen-img-test-result" class="gen-imgcfg-test-result form-full-width" style="display:none;">
                <div class="gen-imgcfg-test-img-wrap">
                    <img id="gen-img-test-img" class="gen-imgcfg-test-img" alt="测试生成结果" />
                </div>
                <div id="gen-img-test-meta" class="gen-imgcfg-test-meta"></div>
                <details class="gen-imgcfg-test-details">
                    <summary>查看最终组装提示词</summary>
                    <pre id="gen-img-test-prompts-dump" class="gen-imgcfg-test-prompts-dump"></pre>
                </details>
                <div class="gen-imgcfg-test-result-actions">
                    <button type="button" id="gen-img-test-delete" class="btn-secondary">🗑 删除此测试图</button>
                </div>
            </div>
        </div>
    `;
}

/**
 * 刷新测试出图区域中的临时画风预设下拉选项
 * @param {Document} doc
 * @param {string} [selectedDefaultPresetId]
 */
export function refreshImageTaskTestPresets(doc, selectedDefaultPresetId) {
    const testPresetSel = doc?.getElementById('gen-img-test-preset');
    if (!testPresetSel) return;

    const availableList = listAvailablePresets();
    const activeDefaultId = selectedDefaultPresetId !== undefined
        ? String(selectedDefaultPresetId || '').trim()
        : String(configManager.getImageConfig()?.nai?.defaultPresetId || '').trim();
    const activeHit = activeDefaultId
        ? availableList.find(p => p.id === activeDefaultId || p.name === activeDefaultId)
        : null;

    const prevTestVal = testPresetSel.value || FOLLOW_DEFAULT_PRESET;
    testPresetSel.innerHTML = '';

    const followOpt = doc.createElement('option');
    followOpt.value = FOLLOW_DEFAULT_PRESET;
    followOpt.textContent = activeHit
        ? `跟随默认画风预设（当前：${activeHit.name}）`
        : '跟随默认画风预设（当前未设置）';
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

/**
 * 从当前表单收集引擎与显示配置字段，合并回草稿对象（保留 defaultPresetId / profiles）
 * @param {Document} doc
 * @param {Object} draftConfig
 */
export function collectImageTaskEngineFields(doc, draftConfig) {
    if (!doc || !draftConfig) return;
    const liveCfg = normalizeImageConfig(configManager.getImageConfig());
    draftConfig.nai = draftConfig.nai || {};
    draftConfig.display = draftConfig.display || {};

    const providerEl = doc.getElementById('gen-img-provider');
    if (providerEl) draftConfig.provider = providerEl.value || 'nai';

    const modeEl = doc.getElementById('gen-img-mode');
    if (modeEl) draftConfig.nai.mode = modeEl.value || 'direct';

    const epEl = doc.getElementById('gen-img-endpoint');
    if (epEl) draftConfig.nai.endpoint = epEl.value.trim();

    const keyEl = doc.getElementById('gen-img-apikey');
    if (keyEl) draftConfig.nai.apiKey = keyEl.value.trim();

    const modelSel = doc.getElementById('gen-img-model');
    if (modelSel) {
        draftConfig.nai.model = modelSel.value === CUSTOM_VALUE
            ? (doc.getElementById('gen-img-model-custom')?.value || '').trim() || 'nai-diffusion-4-5-full'
            : modelSel.value;
    }

    const sizeSel = doc.getElementById('gen-img-size');
    if (sizeSel) {
        draftConfig.nai.defaultSize = sizeSel.value === CUSTOM_VALUE
            ? (doc.getElementById('gen-img-size-custom')?.value || '').trim()
            : sizeSel.value;
    }

    const stepsEl = doc.getElementById('gen-img-steps');
    if (stepsEl) draftConfig.nai.steps = Number(stepsEl.value);

    const scaleEl = doc.getElementById('gen-img-scale');
    if (scaleEl) draftConfig.nai.scale = Number(scaleEl.value);

    const samplerEl = doc.getElementById('gen-img-sampler');
    if (samplerEl) draftConfig.nai.sampler = samplerEl.value || 'k_euler_ancestral';

    const noiseEl = doc.getElementById('gen-img-noise');
    if (noiseEl) draftConfig.nai.noiseSchedule = noiseEl.value || 'karras';

    const sizeModeEl = doc.getElementById('gen-img-size-mode');
    if (sizeModeEl) draftConfig.display.sizeMode = sizeModeEl.value === 'percent' ? 'percent' : 'maxHeight';

    const maxHeightEl = doc.getElementById('gen-img-max-height');
    if (maxHeightEl) draftConfig.display.maxHeight = Number(maxHeightEl.value);

    const widthPercentEl = doc.getElementById('gen-img-width-percent');
    if (widthPercentEl) draftConfig.display.widthPercent = Number(widthPercentEl.value);

    const autoRenderEl = doc.getElementById('gen-img-auto-render');
    if (autoRenderEl) draftConfig.display.autoRender = Boolean(autoRenderEl.checked);

    // 保留连接档案与工作台设定的默认画风预设
    draftConfig.nai.profiles = Array.isArray(liveCfg.nai?.profiles)
        ? liveCfg.nai.profiles.map(p => ({ ...p }))
        : [];
    draftConfig.nai.defaultPresetId = String(liveCfg.nai?.defaultPresetId || '').trim();
}

/**
 * 填充并绑定「引擎与显示」标签页的所有控件与测试出图闭环
 * @param {Document} doc
 * @param {Object} draftConfig
 * @param {{ hasUnsavedChanges?: () => boolean }} [options]
 */
export function bindImageTaskEnginePanel(doc, draftConfig, { hasUnsavedChanges } = {}) {
    if (!doc) return;
    const $ = (id) => doc.getElementById(id);
    const c = normalizeImageConfig(draftConfig);

    // 静态下拉项填充
    const modelSel = $('gen-img-model');
    if (modelSel) {
        modelSel.innerHTML = '';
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

    const sizeSel = $('gen-img-size');
    if (sizeSel) {
        sizeSel.innerHTML = '';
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

    const testSizeSel = $('gen-img-test-size');
    if (testSizeSel && testSizeSel.options.length <= 1) {
        for (const s of NAI_SIZE_PRESETS) {
            const opt = doc.createElement('option');
            opt.value = s.value;
            opt.textContent = s.label;
            testSizeSel.appendChild(opt);
        }
    }

    const samplerSel = $('gen-img-sampler');
    if (samplerSel) {
        samplerSel.innerHTML = '';
        for (const sp of NAI_SAMPLERS) {
            const opt = doc.createElement('option');
            opt.value = sp;
            opt.textContent = sp;
            samplerSel.appendChild(opt);
        }
    }

    const noiseSel = $('gen-img-noise');
    if (noiseSel) {
        noiseSel.innerHTML = '';
        for (const ns of NAI_NOISE_SCHEDULES) {
            const opt = doc.createElement('option');
            opt.value = ns;
            opt.textContent = ns;
            noiseSel.appendChild(opt);
        }
    }

    // 回填表单值
    if ($('gen-img-provider')) $('gen-img-provider').value = c.provider || 'nai';
    if ($('gen-img-mode')) $('gen-img-mode').value = c.nai.mode === 'st' ? 'st' : 'direct';
    if ($('gen-img-endpoint')) $('gen-img-endpoint').value = c.nai.endpoint || NAI_DEFAULT_ENDPOINT;
    if ($('gen-img-apikey')) $('gen-img-apikey').value = c.nai.apiKey || '';

    if (modelSel) {
        const known = NAI_MODELS.some(m => m.value === c.nai.model);
        if (known) {
            modelSel.value = c.nai.model;
            if ($('gen-img-model-custom')) $('gen-img-model-custom').value = '';
        } else {
            modelSel.value = CUSTOM_VALUE;
            if ($('gen-img-model-custom')) $('gen-img-model-custom').value = c.nai.model;
        }
    }

    if (sizeSel) {
        const knownSize = NAI_SIZE_PRESETS.some(s => s.value === c.nai.defaultSize);
        if (knownSize) {
            sizeSel.value = c.nai.defaultSize;
            if ($('gen-img-size-custom')) $('gen-img-size-custom').value = '';
        } else {
            sizeSel.value = CUSTOM_VALUE;
            if ($('gen-img-size-custom')) $('gen-img-size-custom').value = c.nai.defaultSize;
        }
    }

    if ($('gen-img-steps')) $('gen-img-steps').value = String(c.nai.steps);
    if ($('gen-img-scale')) $('gen-img-scale').value = String(c.nai.scale);
    if (samplerSel) {
        ensureSelectOption(doc, samplerSel, c.nai.sampler);
        samplerSel.value = c.nai.sampler;
    }
    if (noiseSel) {
        ensureSelectOption(doc, noiseSel, c.nai.noiseSchedule);
        noiseSel.value = c.nai.noiseSchedule;
    }
    const sizeModeSel = $('gen-img-size-mode');
    if (sizeModeSel) sizeModeSel.value = c.display.sizeMode === 'percent' ? 'percent' : 'maxHeight';
    if ($('gen-img-max-height')) $('gen-img-max-height').value = String(c.display.maxHeight);
    if ($('gen-img-width-percent')) $('gen-img-width-percent').value = String(c.display.widthPercent);
    if ($('gen-img-auto-render')) $('gen-img-auto-render').checked = c.display.autoRender !== false;

    const updateSizeModeUi = () => {
        const isPercent = sizeModeSel?.value === 'percent';
        if ($('gen-img-max-height-wrap')) $('gen-img-max-height-wrap').style.display = isPercent ? 'none' : '';
        if ($('gen-img-width-percent-wrap')) $('gen-img-width-percent-wrap').style.display = isPercent ? '' : 'none';
    };

    const updateModeUi = () => {
        const mode = $('gen-img-mode')?.value || 'direct';
        const isSt = mode === 'st';
        if ($('gen-img-endpoint')) $('gen-img-endpoint').disabled = isSt;
        if ($('gen-img-apikey')) $('gen-img-apikey').disabled = isSt;
        if ($('gen-img-apikey-toggle')) $('gen-img-apikey-toggle').disabled = isSt;
    };

    const updateCustomFieldsVisibility = () => {
        const mcWrap = $('gen-img-model-custom-wrap');
        if (mcWrap && modelSel) mcWrap.style.display = modelSel.value === CUSTOM_VALUE ? '' : 'none';
        const scWrap = $('gen-img-size-custom-wrap');
        if (scWrap && sizeSel) scWrap.style.display = sizeSel.value === CUSTOM_VALUE ? '' : 'none';
    };

    refreshImageTaskTestPresets(doc, c.nai.defaultPresetId);
    updateModeUi();
    updateCustomFieldsVisibility();
    updateSizeModeUi();

    $('gen-img-mode')?.addEventListener('change', updateModeUi);
    modelSel?.addEventListener('change', updateCustomFieldsVisibility);
    sizeSel?.addEventListener('change', updateCustomFieldsVisibility);
    sizeModeSel?.addEventListener('change', updateSizeModeUi);

    $('gen-img-apikey-toggle')?.addEventListener('click', () => {
        const input = $('gen-img-apikey');
        const btn = $('gen-img-apikey-toggle');
        if (!input || !btn) return;
        const hidden = input.type === 'password';
        input.type = hidden ? 'text' : 'password';
        btn.textContent = hidden ? '隐藏' : '显示';
    });

    // 测试出图闭环
    const setTestStatus = (message, kind = 'info') => {
        const el = $('gen-img-test-status');
        if (!el) return;
        if (!message) {
            el.style.display = 'none';
            el.textContent = '';
            el.className = 'gen-imgcfg-test-status form-full-width';
            return;
        }
        el.style.display = '';
        el.textContent = message;
        el.className = `gen-imgcfg-test-status form-full-width is-${kind}`;
    };

    const setTestRunning = (running) => {
        const runBtn = $('gen-img-test-run');
        const abortBtn = $('gen-img-test-abort');
        if (runBtn) {
            runBtn.disabled = running;
            runBtn.textContent = running ? '生成中…' : '🎨 测试出图';
        }
        if (abortBtn) abortBtn.style.display = running ? '' : 'none';
    };

    const clearPreviewCard = () => {
        revokeLastBlobUrl();
        lastTestSavedPath = '';
        const imgEl = $('gen-img-test-img');
        if (imgEl) imgEl.removeAttribute('src');
        const card = $('gen-img-test-result');
        if (card) card.style.display = 'none';
    };

    $('gen-img-test-run')?.addEventListener('click', async () => {
        if (activeTestController) return;
        const prompt = ($('gen-img-test-prompt')?.value || '').trim();
        const negative = ($('gen-img-test-neg')?.value || '').trim();
        if (!prompt) {
            showToast(doc, '请先填写测试正向提示词', 'warning');
            $('gen-img-test-prompt')?.focus();
            return;
        }

        collectImageTaskEngineFields(doc, draftConfig);
        const validation = validateImageConfig(draftConfig);
        if (!validation.isValid) {
            setTestStatus(validation.errors[0] || '连接/参数配置有误', 'error');
            return;
        }
        const normalizedCfg = normalizeImageConfig(draftConfig);

        if (normalizedCfg.nai.mode !== 'st' && !normalizedCfg.nai.apiKey) {
            setTestStatus('请先填写 NAI API Token 后再测试出图', 'error');
            $('gen-img-apikey')?.focus();
            return;
        }

        const testPresetVal = $('gen-img-test-preset')?.value;
        const presetId = testPresetVal === FOLLOW_DEFAULT_PRESET ? undefined : testPresetVal;
        const testSize = ($('gen-img-test-size')?.value || '').trim() || undefined;
        const seedRaw = ($('gen-img-test-seed')?.value || '').trim();
        let seed;
        if (seedRaw !== '') {
            const parsedSeed = Number(seedRaw);
            if (!Number.isInteger(parsedSeed) || parsedSeed < 0) {
                setTestStatus('Seed 必须是非负整数，或留空以随机生成', 'error');
                return;
            }
            seed = parsedSeed;
        }

        const controller = new AbortController();
        activeTestController = controller;
        setTestRunning(true);
        setTestStatus('1/3 正在请求 NAI 生成图片…', 'loading');

        try {
            const result = await generateAndSaveImage(
                { prompt, negative, size: testSize, presetId, seed },
                {
                    imageConfig: normalizedCfg,
                    folder: IMAGE_TEST_FOLDER,
                    imageId: generateImageId('test_img'),
                    signal: controller.signal,
                    recordMeta: { source: 'test', sourceLabel: '测试出图' },
                },
            );

            setTestStatus('2/3 已落盘到 ST 图片目录，正在回读验证显示…', 'loading');
            const fetched = await fetchImageBlobUrl(result.path);
            revokeLastBlobUrl();
            lastTestBlobUrl = fetched.url;
            lastTestSavedPath = result.path;

            const imgEl = $('gen-img-test-img');
            if (imgEl) {
                imgEl.src = fetched.url;
                if (normalizedCfg.display.sizeMode === 'percent') {
                    imgEl.style.width = `${normalizedCfg.display.widthPercent}%`;
                    imgEl.style.maxWidth = '100%';
                    imgEl.style.maxHeight = 'none';
                } else {
                    imgEl.style.width = 'auto';
                    imgEl.style.maxWidth = '100%';
                    imgEl.style.maxHeight = `${normalizedCfg.display.maxHeight}px`;
                }
            }
            const metaEl = $('gen-img-test-meta');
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
            const dumpEl = $('gen-img-test-prompts-dump');
            if (dumpEl) {
                dumpEl.textContent = `[Positive]\n${result.resolvedPrompt}\n\n[Negative]\n${result.resolvedNegative || '(空)'}`;
            }
            const resultCard = $('gen-img-test-result');
            if (resultCard) resultCard.style.display = '';

            const missingNotice = result.presetInfo?.missing ? `（注意：${result.presetInfo.reason}）` : '';
            const unsavedNotice = hasUnsavedChanges?.()
                ? '（提示：当前测试使用的是未保存草稿，请点击右上角「保存」后生效）'
                : '';
            setTestStatus(
                `3/3 闭环成功：已生成并落盘回显${missingNotice}${unsavedNotice}`,
                (result.presetInfo?.missing || unsavedNotice) ? 'warning' : 'success',
            );
            debugLog('[ImageTaskEnginePanel] 测试出图闭环完成', { imageId: result.imageId, path: result.path });
        } catch (err) {
            if (err?.name === 'AbortError') {
                setTestStatus('已中止本次测试出图', 'info');
            } else {
                errorLog('[ImageTaskEnginePanel] 测试出图失败:', err);
                const unsavedNotice = hasUnsavedChanges?.() ? '（提示：当前有未保存改动）' : '';
                setTestStatus(`测试出图失败：${err?.message || err}${unsavedNotice}`, 'error');
            }
        } finally {
            if (activeTestController === controller) activeTestController = null;
            setTestRunning(false);
        }
    });

    $('gen-img-test-abort')?.addEventListener('click', () => {
        activeTestController?.abort();
    });

    $('gen-img-test-delete')?.addEventListener('click', async () => {
        if (!lastTestSavedPath) return;
        try {
            await deleteImage(lastTestSavedPath);
            clearPreviewCard();
            setTestStatus('已删除测试图', 'info');
            showToast(doc, '已删除测试图', 'success');
        } catch (err) {
            errorLog('[ImageTaskEnginePanel] 删除测试图失败:', err);
            showToast(doc, `删除失败：${err?.message || err}`, 'error');
        }
    });

    $('gen-img-test-clear-all')?.addEventListener('click', async () => {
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
            errorLog('[ImageTaskEnginePanel] 清空测试图失败:', err);
            showToast(doc, `清空失败：${err?.message || err}`, 'error');
        }
    });

    $('gen-img-test-img')?.addEventListener('click', () => {
        if (lastTestBlobUrl) {
            window.open(lastTestBlobUrl, '_blank', 'noopener');
        }
    });
}
