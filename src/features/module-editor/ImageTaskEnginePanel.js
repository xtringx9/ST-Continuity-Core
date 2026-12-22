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
import { generateAndSaveImage, augmentAndSaveImage } from '../../services/image/imageProvider.js';
import { NAI_EMOTIONS, NAI_EMOTION_LEVELS } from '../../services/image/naiDirectorPayload.js';
import {
    IMAGE_TEST_FOLDER,
    generateImageId,
    uploadImage,
    fetchImageBlob,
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
const INPAINT_SESSION_KEY = 'ccore_inpaint_session_v1';

let activeTestController = null;
let lastTestBlobUrl = '';
let lastTestSavedPath = '';

function readInpaintSessionRecord() {
    try {
        const raw = localStorage.getItem(INPAINT_SESSION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

function writeInpaintSessionRecord(record) {
    try {
        if (!record) {
            localStorage.removeItem(INPAINT_SESSION_KEY);
            return;
        }
        localStorage.setItem(INPAINT_SESSION_KEY, JSON.stringify(record));
    } catch { /* 忽略存储失败 */ }
}

function clearInpaintSessionRecord() {
    writeInpaintSessionRecord(null);
}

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
            <div class="form-group">
                <label for="gen-img-test-mode">测试类型</label>
                <select id="gen-img-test-mode">
                    <option value="generate">文生图（单图闭环）</option>
                    <option value="inpaint">局部重绘（NAI infill · 画笔蒙版）</option>
                    <option value="emotion">表情差分（NAI Director · 换表情）</option>
                </select>
            </div>
            <div class="form-group form-stacked form-full-width" data-test-source-only style="display:none;">
                <label id="gen-img-test-source-title">原图（表情差分底图）</label>
                <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                    <button type="button" id="gen-img-test-emotion-use-last" class="btn-secondary" disabled>使用上次测试图</button>
                    <label for="gen-img-test-emotion-file" class="btn-secondary" style="display:inline-flex;align-items:center;cursor:pointer;margin:0;">选择本地图片…</label>
                    <input type="file" id="gen-img-test-emotion-file" accept="image/png,image/jpeg,image/webp" style="display:none;" />
                    <span id="gen-img-test-emotion-src-info" style="font-size:12px;opacity:.75;">尚未选择原图</span>
                </div>
                <div data-test-emotion-only style="display:none;margin-top:8px;">
                    <img id="gen-img-test-emotion-src" alt="表情差分原图预览" style="max-width:220px;max-height:220px;border-radius:8px;display:none;border:1px solid rgba(127,127,127,.35);" />
                </div>
            </div>
            <div class="form-group form-stacked form-full-width" data-test-inpaint-only style="display:none;">
                <label>重绘蒙版（在底图上涂抹要重绘的区域，涂抹处将显示为半透明红色）</label>
                <div id="gen-img-test-inpaint-wrap" style="display:none;">
                    <canvas id="gen-img-test-inpaint-canvas" style="max-width:100%;width:340px;height:auto;border-radius:8px;border:1px solid rgba(127,127,127,.35);cursor:crosshair;touch-action:none;display:block;"></canvas>
                    <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px;">
                        <span style="font-size:12px;opacity:.8;">画笔大小</span>
                        <input type="range" id="gen-img-test-inpaint-brush" min="8" max="160" step="8" value="48" style="width:140px;" />
                        <span id="gen-img-test-inpaint-brush-val" style="font-size:12px;min-width:36px;">48px</span>
                        <button type="button" id="gen-img-test-inpaint-undo" class="btn-secondary">↶ 撤销</button>
                        <button type="button" id="gen-img-test-inpaint-clear" class="btn-secondary">清空蒙版</button>
                    </div>
                </div>
                <div id="gen-img-test-inpaint-hint" style="font-size:12px;opacity:.75;margin-top:6px;">请先选择原图，再在画布上涂抹需要重绘的区域。</div>
            </div>
            <div class="form-group" data-test-inpaint-only style="display:none;">
                <label for="gen-img-test-inpaint-strength">重绘强度 (strength，0.01~1)</label>
                <input type="number" id="gen-img-test-inpaint-strength" min="0.01" max="1" step="0.01" value="1" />
            </div>
            <div class="form-group" data-test-inpaint-only style="display:none;">
                <label for="gen-img-test-inpaint-expand">蒙版外扩 (px，送 NAI 前扩边，建议 ≥ 羽化×3)</label>
                <input type="number" id="gen-img-test-inpaint-expand" min="0" max="96" step="1" value="32" />
            </div>
            <div class="form-group" data-test-inpaint-only style="display:none;">
                <label for="gen-img-test-inpaint-feather">边缘羽化 (px，回填原图用)</label>
                <input type="number" id="gen-img-test-inpaint-feather" min="0" max="48" step="1" value="10" />
            </div>
            <div class="form-group" data-test-emotion-only style="display:none;">
                <label for="gen-img-test-emotion">目标表情</label>
                <select id="gen-img-test-emotion"></select>
            </div>
            <div class="form-group" data-test-emotion-only style="display:none;">
                <label for="gen-img-test-emotion-level">情绪强度 (defry)</label>
                <select id="gen-img-test-emotion-level"></select>
            </div>
            <div class="form-group form-stacked form-full-width" data-test-emotion-only style="display:none;">
                <label for="gen-img-test-emotion-prompt">补充提示词（可选）</label>
                <input type="text" id="gen-img-test-emotion-prompt" placeholder="接在 emotion;; 之后，如 blush, tears" />
            </div>
            <div class="form-group form-stacked form-full-width" data-test-gen-only>
                <label for="gen-img-test-prompt">正向提示词</label>
                <textarea id="gen-img-test-prompt" rows="3" placeholder="输入英文 tag，如 1girl, solo, silver hair, sunlight, outdoors">1girl, solo, silver hair, blue eyes, sunlight, detailed background, upper body</textarea>
            </div>
            <div class="form-group form-stacked form-full-width" data-test-gen-only>
                <label for="gen-img-test-neg">额外负向提示词（可选）</label>
                <textarea id="gen-img-test-neg" rows="2" placeholder="将与所选画风预设的通用负面拼接；留空则仅用预设负面"></textarea>
            </div>
            <div class="form-group" data-test-gen-only>
                <label for="gen-img-test-preset">临时画风预设</label>
                <select id="gen-img-test-preset">
                    <option value="${FOLLOW_DEFAULT_PRESET}">跟随默认画风预设</option>
                    <option value="">不使用画风预设</option>
                </select>
            </div>
            <div class="form-group" data-test-gen-size-only>
                <label for="gen-img-test-size">临时画幅</label>
                <select id="gen-img-test-size">
                    <option value="">跟随默认画幅</option>
                </select>
            </div>
            <div class="form-group" data-test-gen-only>
                <label for="gen-img-test-seed">Seed（留空随机）</label>
                <input type="number" id="gen-img-test-seed" min="0" step="1" placeholder="随机" />
            </div>
            <div class="form-group" data-test-gen-only>
                <label class="checkbox-label" for="gen-img-test-transparent-bg" style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;margin-top:6px;">
                    <input type="checkbox" id="gen-img-test-transparent-bg" />
                    <span>透明底（仅 NAI V5 生效，非 V5 自动忽略）</span>
                </label>
            </div>
            <div class="form-group gen-imgcfg-test-actions">
                <button type="button" id="gen-img-test-clear-all" class="btn-secondary">🧹 清空测试图</button>
                <button type="button" id="gen-img-test-abort" class="btn-secondary" style="display:none;">中止</button>
                <button type="button" id="gen-img-test-run" class="btn-primary">🎨 测试出图</button>
            </div>
            <div id="gen-img-test-status" class="gen-imgcfg-test-status form-full-width" style="display:none;"></div>
            <div id="gen-img-test-inpaint-session" class="form-full-width" style="display:none;padding:10px;border:1px solid rgba(127,127,127,.25);border-radius:8px;">
                <div style="font-weight:600;margin-bottom:8px;">重绘素材对照（原图 / NAI 原始返回，均已保存到测试目录）</div>
                <div style="display:flex;gap:12px;flex-wrap:wrap;">
                    <div style="display:flex;flex-direction:column;gap:4px;">
                        <span style="font-size:12px;opacity:.75;">原图</span>
                        <img id="gen-img-test-inpaint-src-preview" alt="原图" style="max-width:200px;max-height:200px;border-radius:8px;border:1px solid rgba(127,127,127,.35);" />
                    </div>
                    <div style="display:flex;flex-direction:column;gap:4px;">
                        <span style="font-size:12px;opacity:.75;">NAI 原始返回</span>
                        <img id="gen-img-test-inpaint-raw-preview" alt="NAI 原始返回" style="max-width:200px;max-height:200px;border-radius:8px;border:1px solid rgba(127,127,127,.35);" />
                    </div>
                </div>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px;">
                    <button type="button" id="gen-img-test-inpaint-recompose" class="btn-primary">🖼 按当前外扩/羽化重新合成</button>
                    <span id="gen-img-test-inpaint-session-info" style="font-size:12px;opacity:.75;word-break:break-all;"></span>
                </div>
            </div>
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

    const testEmotionSel = $('gen-img-test-emotion');
    if (testEmotionSel) {
        testEmotionSel.innerHTML = '';
        for (const item of NAI_EMOTIONS) {
            const opt = doc.createElement('option');
            opt.value = item.value;
            opt.textContent = `${item.label}（${item.value}）`;
            testEmotionSel.appendChild(opt);
        }
        testEmotionSel.value = 'happy';
    }

    const testEmotionLevelSel = $('gen-img-test-emotion-level');
    if (testEmotionLevelSel) {
        testEmotionLevelSel.innerHTML = '';
        for (const item of NAI_EMOTION_LEVELS) {
            const opt = doc.createElement('option');
            opt.value = String(item.value);
            opt.textContent = item.label;
            testEmotionLevelSel.appendChild(opt);
        }
        testEmotionLevelSel.value = '0';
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

    let testMode = (() => {
        const v = $('gen-img-test-mode')?.value;
        return v === 'emotion' || v === 'inpaint' ? v : 'generate';
    })();
    let testSourceImage = null;
    let testSourceLoading = false;

    // 局部重绘：蒙版画布 / 笔触
    let inpaintMaskCanvas = null;
    let inpaintTintCanvas = null;
    let inpaintSourceImg = null;
    let inpaintStrokes = [];
    let inpaintDrawing = false;
    let inpaintCurrentStroke = null;
    let inpaintRawData = null;   // { base64, format, path } 最近一次 NAI 原始返回
    let inpaintSession = null;   // 持久化的素材/参数记录（含保存到测试目录的文件路径）

    const getTestRunLabel = () => {
        if (testMode === 'emotion') return '😊 表情差分';
        if (testMode === 'inpaint') return '🖌 局部重绘';
        return '🎨 测试出图';
    };

    const setTestRunning = (running) => {
        const runBtn = $('gen-img-test-run');
        const abortBtn = $('gen-img-test-abort');
        if (runBtn) {
            runBtn.disabled = running;
            runBtn.textContent = running ? '生成中…' : getTestRunLabel();
        }
        if (abortBtn) abortBtn.style.display = running ? '' : 'none';
    };

    const syncSourceUseLastBtn = () => {
        const btn = $('gen-img-test-emotion-use-last');
        if (btn) btn.disabled = !lastTestSavedPath || testSourceLoading;
    };

    const getInpaintCanvas = () => $('gen-img-test-inpaint-canvas');

    const getInpaintBrushSize = () => {
        const v = Number($('gen-img-test-inpaint-brush')?.value);
        return Number.isFinite(v) && v > 0 ? v : 48;
    };

    const drawInpaintStroke = (ctx, p1, p2, size, color) => {
        if (!ctx) return;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = size;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 0.5) {
            ctx.beginPath();
            ctx.arc(p1.x, p1.y, size / 2, 0, Math.PI * 2);
            ctx.fill();
        } else {
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.stroke();
        }
        ctx.restore();
    };

    const renderInpaintComposite = () => {
        const canvas = getInpaintCanvas();
        if (!canvas || !inpaintMaskCanvas || !inpaintSourceImg) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(inpaintSourceImg, 0, 0, canvas.width, canvas.height);
        if (!inpaintTintCanvas) inpaintTintCanvas = doc.createElement('canvas');
        if (inpaintTintCanvas.width !== canvas.width || inpaintTintCanvas.height !== canvas.height) {
            inpaintTintCanvas.width = canvas.width;
            inpaintTintCanvas.height = canvas.height;
        }
        const tctx = inpaintTintCanvas.getContext('2d');
        if (!tctx) return;
        tctx.clearRect(0, 0, inpaintTintCanvas.width, inpaintTintCanvas.height);
        tctx.fillStyle = 'rgba(255, 60, 60, 0.55)';
        tctx.fillRect(0, 0, inpaintTintCanvas.width, inpaintTintCanvas.height);
        tctx.globalCompositeOperation = 'destination-in';
        tctx.drawImage(inpaintMaskCanvas, 0, 0);
        tctx.globalCompositeOperation = 'source-over';
        ctx.drawImage(inpaintTintCanvas, 0, 0);
    };

    const rebuildInpaintMask = () => {
        if (!inpaintMaskCanvas) return;
        const mctx = inpaintMaskCanvas.getContext('2d');
        if (!mctx) return;
        mctx.clearRect(0, 0, inpaintMaskCanvas.width, inpaintMaskCanvas.height);
        for (const stroke of inpaintStrokes) {
            const pts = stroke.points || [];
            for (let i = 0; i < pts.length; i++) {
                const prev = pts[i - 1] || pts[i];
                drawInpaintStroke(mctx, prev, pts[i], stroke.size, '#ffffff');
            }
        }
        renderInpaintComposite();
    };

    const resetInpaintMask = () => {
        inpaintStrokes = [];
        inpaintDrawing = false;
        inpaintCurrentStroke = null;
        if (inpaintMaskCanvas) {
            const mctx = inpaintMaskCanvas.getContext('2d');
            if (mctx) mctx.clearRect(0, 0, inpaintMaskCanvas.width, inpaintMaskCanvas.height);
        }
        renderInpaintComposite();
    };

    const detectImageHasTransparency = (img, format = '') => {
        const fmt = String(format || '').toLowerCase();
        if (fmt === 'jpeg' || fmt === 'jpg') return false;
        if (!doc || !img) return false;
        try {
            const natW = img.naturalWidth || img.width || 0;
            const natH = img.naturalHeight || img.height || 0;
            if (!natW || !natH) return false;
            const maxDim = 128;
            const scale = Math.min(1, maxDim / Math.max(natW, natH));
            const w = Math.max(1, Math.round(natW * scale));
            const h = Math.max(1, Math.round(natH * scale));
            const c = doc.createElement('canvas');
            c.width = w;
            c.height = h;
            const ctx = c.getContext('2d');
            if (!ctx) return false;
            ctx.clearRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
            const data = ctx.getImageData(0, 0, w, h).data;
            for (let i = 3; i < data.length; i += 4) {
                if (data[i] < 250) return true;
            }
            return false;
        } catch {
            return false;
        }
    };

    const syncInpaintTransparentBgCheck = () => {
        const cb = $('gen-img-test-transparent-bg');
        if (!cb || testMode !== 'inpaint' || !inpaintSourceImg) return;
        cb.checked = detectImageHasTransparency(inpaintSourceImg, testSourceImage?.format);
    };

    const setupInpaintCanvasForSource = async (source) => {
        if (!source?.base64) {
            inpaintSourceImg = null;
            inpaintStrokes = [];
            const canvas = getInpaintCanvas();
            if (canvas) {
                const ctx = canvas.getContext('2d');
                if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
            }
            return;
        }
        const dataUrl = `data:image/${source.format || 'png'};base64,${source.base64}`;
        const img = await new Promise((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error('无法解码原图'));
            el.src = dataUrl;
        });
        if (testSourceImage !== source) return;
        inpaintSourceImg = img;
        syncInpaintTransparentBgCheck();
        inpaintStrokes = [];
        inpaintDrawing = false;
        inpaintCurrentStroke = null;
        const w = Math.max(1, Math.round(source.width || img.naturalWidth || 64));
        const h = Math.max(1, Math.round(source.height || img.naturalHeight || 64));
        const canvas = getInpaintCanvas();
        if (canvas) {
            canvas.width = w;
            canvas.height = h;
        }
        if (!inpaintMaskCanvas) inpaintMaskCanvas = doc.createElement('canvas');
        inpaintMaskCanvas.width = w;
        inpaintMaskCanvas.height = h;
        if (!inpaintTintCanvas) inpaintTintCanvas = doc.createElement('canvas');
        inpaintTintCanvas.width = w;
        inpaintTintCanvas.height = h;
        renderInpaintComposite();
    };

    const syncSourceUi = () => {
        const hasSource = Boolean(testSourceImage?.base64);
        const titleEl = $('gen-img-test-source-title');
        const previewEl = $('gen-img-test-emotion-src');
        const infoEl = $('gen-img-test-emotion-src-info');
        const wrapEl = $('gen-img-test-inpaint-wrap');
        const hintEl = $('gen-img-test-inpaint-hint');

        if (titleEl) {
            titleEl.textContent = testMode === 'inpaint'
                ? '原图（局部重绘底图，须与蒙版同尺寸）'
                : '原图（表情差分底图）';
        }

        if (!hasSource) {
            if (previewEl) {
                previewEl.removeAttribute('src');
                previewEl.style.display = 'none';
            }
            if (infoEl) {
                infoEl.textContent = testMode === 'inpaint'
                    ? '尚未选择原图（底图与蒙版将按同尺寸 PNG 发送）'
                    : '尚未选择原图（需 direct 模式，且端点/反代需支持 /ai/augment-image）';
            }
            if (wrapEl) wrapEl.style.display = 'none';
            if (hintEl) hintEl.textContent = '请先选择原图，再在画布上涂抹需要重绘的区域。';
            return;
        }

        if (previewEl && testMode === 'emotion') {
            previewEl.src = `data:image/${testSourceImage.format || 'png'};base64,${testSourceImage.base64}`;
            previewEl.style.display = '';
        }
        if (infoEl) {
            infoEl.textContent = `${testSourceImage.label || '原图'} · ${testSourceImage.width}×${testSourceImage.height}`;
        }
        if (wrapEl) wrapEl.style.display = '';
        if (hintEl) {
            hintEl.textContent = `${testSourceImage.label || '原图'} · ${testSourceImage.width}×${testSourceImage.height} · 请在画布上涂抹要重绘的区域（已涂区域显示为半透明红色）`;
        }
    };

    const setTestSourceImage = (source) => {
        testSourceImage = source || null;
        inpaintSourceImg = null;
        inpaintStrokes = [];
        inpaintDrawing = false;
        inpaintCurrentStroke = null;
        if (inpaintMaskCanvas) {
            const mctx = inpaintMaskCanvas.getContext('2d');
            if (mctx) mctx.clearRect(0, 0, inpaintMaskCanvas.width, inpaintMaskCanvas.height);
        }
        const cv = getInpaintCanvas();
        if (cv) {
            const cctx = cv.getContext('2d');
            if (cctx) cctx.clearRect(0, 0, cv.width, cv.height);
        }
        syncSourceUi();
        syncSourceUseLastBtn();
        setupInpaintCanvasForSource(testSourceImage).catch((err) => {
            errorLog('[ImageTaskEnginePanel] 初始化重绘蒙版画布失败:', err);
            showToast(doc, `初始化重绘蒙版画布失败：${err?.message || err}`, 'error');
        });
    };

    const readBlobAsDataUrl = (blob) => new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result || ''));
        fr.onerror = () => reject(fr.error || new Error('读取图片失败'));
        fr.readAsDataURL(blob);
    });

    const decodeImageDimensions = (dataUrl) => new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve({
            width: img.naturalWidth || img.width,
            height: img.naturalHeight || img.height,
            img,
        });
        img.onerror = () => reject(new Error('无法解码图片'));
        img.src = dataUrl;
    });

    const loadTestSourceFromBlob = async (blob, label = '原图', sourcePath = '') => {
        if (!blob || !blob.size) throw new Error('图片文件为空');
        const dataUrl = await readBlobAsDataUrl(blob);
        const decoded = await decodeImageDimensions(dataUrl);
        const rawW = decoded.width;
        const rawH = decoded.height;
        if (!rawW || !rawH) throw new Error('无法读取图片尺寸');

        // 底图/蒙版需要与生成尺寸一致，按 64 对齐；已是 64 倍数的 PNG/JPEG 保持原字节不变
        const align64 = (v) => Math.max(64, Math.round(v / 64) * 64);
        const alignedW = align64(rawW);
        const alignedH = align64(rawH);
        const mime = String(blob.type || '').toLowerCase();
        const keepRaw = (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/jpg')
            && rawW === alignedW && rawH === alignedH;

        let base64 = '';
        let format = 'png';
        let width = rawW;
        let height = rawH;
        if (keepRaw) {
            const commaIdx = dataUrl.indexOf(',');
            base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
            format = (mime === 'image/jpeg' || mime === 'image/jpg') ? 'jpeg' : 'png';
        } else {
            const canvas = doc.createElement('canvas');
            canvas.width = alignedW;
            canvas.height = alignedH;
            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('无法创建画布处理图片');
            ctx.drawImage(decoded.img, 0, 0, alignedW, alignedH);
            const pngUrl = canvas.toDataURL('image/png');
            base64 = pngUrl.slice(pngUrl.indexOf(',') + 1);
            format = 'png';
            width = alignedW;
            height = alignedH;
        }
        if (!base64) throw new Error('读取图片 base64 失败');
        setTestSourceImage({
            base64,
            format,
            width,
            height,
            label,
            path: keepRaw && sourcePath ? sourcePath : '',
        });
    };

    const drawInpaintStrokesToCanvas = (ctx, brushExpandPx = 0) => {
        if (!ctx) return;
        for (const stroke of inpaintStrokes) {
            const pts = stroke.points || [];
            const size = Math.max(1, Number(stroke.size) || 1) + Math.max(0, brushExpandPx) * 2;
            for (let i = 0; i < pts.length; i++) {
                const prev = pts[i - 1] || pts[i];
                drawInpaintStroke(ctx, prev, pts[i], size, '#ffffff');
            }
        }
    };

    // 构造发给 NAI 的蒙版：与原图同尺寸、透明底 + 白色不透明笔触（白色/alpha>0=重绘），可外扩
    const buildInpaintSendMaskBase64 = (expandPx = 0) => {
        if (!inpaintMaskCanvas) return '';
        const w = inpaintMaskCanvas.width;
        const h = inpaintMaskCanvas.height;
        const canvas = doc.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return '';
        ctx.clearRect(0, 0, w, h);
        drawInpaintStrokesToCanvas(ctx, expandPx);
        // 阈值化为纯白不透明 / 全透明，避免抗锯齿半透明边被服务端当作额外区域
        try {
            const imgData = ctx.getImageData(0, 0, w, h);
            const data = imgData.data;
            for (let i = 0; i < data.length; i += 4) {
                if (data[i + 3] > 127) {
                    data[i] = 255;
                    data[i + 1] = 255;
                    data[i + 2] = 255;
                    data[i + 3] = 255;
                } else {
                    data[i] = 0;
                    data[i + 1] = 0;
                    data[i + 2] = 0;
                    data[i + 3] = 0;
                }
            }
            ctx.putImageData(imgData, 0, 0);
        } catch { /* 忽略阈值化失败 */ }
        const url = canvas.toDataURL('image/png');
        return url.slice(url.indexOf(',') + 1);
    };

    // 将 NAI 返回的局部重绘结果按“边缘羽化的原蒙版”回填到原图，选区外像素保留原图
    const composeInpaintResultBase64 = async (resultBase64, resultFormat = 'png', featherPx = 10, expandPx = 0) => {
        if (!resultBase64 || !testSourceImage?.base64 || !inpaintMaskCanvas) return resultBase64;
        const w = inpaintMaskCanvas.width;
        const h = inpaintMaskCanvas.height;
        const srcUrl = `data:image/${testSourceImage.format || 'png'};base64,${testSourceImage.base64}`;
        const resUrl = `data:image/${resultFormat || 'png'};base64,${resultBase64}`;
        const [srcDecoded, resDecoded] = await Promise.all([
            decodeImageDimensions(srcUrl),
            decodeImageDimensions(resUrl),
        ]);

        // alpha = 原蒙版（高斯羽化），并裁切到外扩蒙版范围内，避免羽化拖尾伸出太远
        const alphaCanvas = doc.createElement('canvas');
        alphaCanvas.width = w;
        alphaCanvas.height = h;
        const actx = alphaCanvas.getContext('2d');
        if (!actx) return resultBase64;
        if (featherPx > 0) {
            actx.filter = `blur(${featherPx}px)`;
            actx.drawImage(inpaintMaskCanvas, 0, 0);
            actx.filter = 'none';
        } else {
            actx.drawImage(inpaintMaskCanvas, 0, 0);
        }
        if (expandPx > 0) {
            const clipCanvas = doc.createElement('canvas');
            clipCanvas.width = w;
            clipCanvas.height = h;
            const cctx = clipCanvas.getContext('2d');
            if (cctx) {
                drawInpaintStrokesToCanvas(cctx, expandPx);
                actx.globalCompositeOperation = 'destination-in';
                actx.drawImage(clipCanvas, 0, 0);
                actx.globalCompositeOperation = 'source-over';
            }
        }

        const maskedCanvas = doc.createElement('canvas');
        maskedCanvas.width = w;
        maskedCanvas.height = h;
        const mctx = maskedCanvas.getContext('2d');
        if (!mctx) return resultBase64;
        mctx.drawImage(resDecoded.img, 0, 0, w, h);
        mctx.globalCompositeOperation = 'destination-in';
        mctx.drawImage(alphaCanvas, 0, 0);
        mctx.globalCompositeOperation = 'source-over';

        const outCanvas = doc.createElement('canvas');
        outCanvas.width = w;
        outCanvas.height = h;
        const octx = outCanvas.getContext('2d');
        if (!octx) return resultBase64;
        octx.drawImage(srcDecoded.img, 0, 0, w, h);
        octx.drawImage(maskedCanvas, 0, 0);
        const outUrl = outCanvas.toDataURL('image/png');
        return outUrl.slice(outUrl.indexOf(',') + 1);
    };

    const getInpaintCompositeParams = () => {
        const expandRaw = Number($('gen-img-test-inpaint-expand')?.value ?? 32);
        const expandPx = Number.isFinite(expandRaw) ? Math.max(0, Math.min(96, Math.round(expandRaw))) : 32;
        const featherRaw = Number($('gen-img-test-inpaint-feather')?.value ?? 10);
        const featherPx = Number.isFinite(featherRaw) ? Math.max(0, Math.min(48, Math.round(featherRaw))) : 10;
        return { expandPx, featherPx };
    };

    const getInpaintMaskPngBase64 = () => {
        if (!inpaintMaskCanvas) return '';
        try {
            const url = inpaintMaskCanvas.toDataURL('image/png');
            return url.slice(url.indexOf(',') + 1);
        } catch {
            return '';
        }
    };

    const syncInpaintSessionUi = () => {
        const box = $('gen-img-test-inpaint-session');
        if (!box) return;
        const visible = testMode === 'inpaint' && Boolean(inpaintSession || inpaintRawData);
        box.style.display = visible ? '' : 'none';
        if (!visible) return;
        const srcPrev = $('gen-img-test-inpaint-src-preview');
        const rawPrev = $('gen-img-test-inpaint-raw-preview');
        const infoEl = $('gen-img-test-inpaint-session-info');
        if (srcPrev && testSourceImage?.base64) {
            srcPrev.src = `data:image/${testSourceImage.format || 'png'};base64,${testSourceImage.base64}`;
        }
        if (rawPrev && inpaintRawData?.base64) {
            rawPrev.src = `data:image/${inpaintRawData.format || 'png'};base64,${inpaintRawData.base64}`;
        }
        if (infoEl) {
            const parts = [];
            if (inpaintSession?.sourcePath) parts.push(`原图: ${inpaintSession.sourcePath}`);
            if (inpaintSession?.rawPath) parts.push(`原始返回: ${inpaintSession.rawPath}`);
            if (inpaintSession?.maskPath) parts.push(`蒙版: ${inpaintSession.maskPath}`);
            if (inpaintSession?.compositePath) parts.push(`最近合成: ${inpaintSession.compositePath}`);
            infoEl.textContent = parts.join(' · ');
        }
    };

    const resetInpaintSessionState = ({ clearStorage = true } = {}) => {
        inpaintSession = null;
        inpaintRawData = null;
        if (clearStorage) clearInpaintSessionRecord();
        syncInpaintSessionUi();
    };

    // 仅用本地保存的 原图 + 蒙版 + NAI 原始返回 重新合成并另存，不再请求 NAI
    const recomposeInpaintResult = async ({ normalizedCfg = null, rawResult = null } = {}) => {
        const raw = inpaintRawData || (rawResult
            ? { base64: rawResult.base64, format: rawResult.format || 'png', path: rawResult.path }
            : null);
        if (!raw?.base64) {
            showToast(doc, '没有可用的 NAI 原始返回，请先执行一次局部重绘', 'warning');
            return null;
        }
        if (!testSourceImage?.base64 || !inpaintMaskCanvas) {
            showToast(doc, '缺少原图或蒙版，无法重新合成', 'warning');
            return null;
        }
        if (inpaintMaskCanvas.width !== testSourceImage.width || inpaintMaskCanvas.height !== testSourceImage.height) {
            showToast(doc, '原图尺寸与蒙版不一致，无法重新合成', 'error');
            return null;
        }
        const { expandPx, featherPx } = getInpaintCompositeParams();
        const composed = await composeInpaintResultBase64(raw.base64, raw.format || 'png', featherPx, expandPx);
        if (!composed) throw new Error('合成结果为空');

        const uploaded = await uploadImage({
            image: composed,
            format: 'png',
            imageId: generateImageId('test_img'),
            folder: IMAGE_TEST_FOLDER,
        });

        if (inpaintSession) {
            inpaintSession.compositePath = uploaded.path;
            inpaintSession.expandPx = expandPx;
            inpaintSession.featherPx = featherPx;
            inpaintSession.updatedAt = Date.now();
            writeInpaintSessionRecord(inpaintSession);
        }

        const displayCfg = normalizedCfg || normalizeImageConfig(configManager.getImageConfig());
        await showSavedResultImage({ path: uploaded.path, imageId: uploaded.imageId }, displayCfg);

        const session = inpaintSession || {};
        const metaEl = $('gen-img-test-meta');
        if (metaEl) {
            metaEl.textContent = [
                `ID: ${uploaded.imageId}`,
                `路径: ${uploaded.path}`,
                '动作: 局部重绘合成',
                `外扩/羽化: ${expandPx}/${featherPx}px`,
                session.strength !== undefined ? `强度: ${session.strength}` : '',
                session.rawModel ? `模型: ${session.rawModel}` : '',
                session.rawSeed !== undefined ? `Seed: ${session.rawSeed}` : '',
                `尺寸: ${testSourceImage.width}×${testSourceImage.height}`,
                session.rawPath ? `原始返回: ${session.rawPath}` : '',
            ].filter(Boolean).join(' · ');
        }
        const dumpEl = $('gen-img-test-prompts-dump');
        if (dumpEl) {
            dumpEl.textContent = `[Positive]\n${session.resolvedPrompt || '(未保存)'}\n\n[Negative]\n${session.resolvedNegative || '(空)'}\n\n[Inpaint Composite]\naction: infill\nmask expand/feather: ${expandPx}/${featherPx}px\nraw result: ${session.rawPath || '-'}\nsource: ${session.sourcePath || '-'}\nmask: ${session.maskPath || '-'}`;
        }
        syncInpaintSessionUi();
        return uploaded;
    };

    const restoreInpaintSession = async () => {
        const rec = readInpaintSessionRecord();
        if (!rec?.sourcePath || !rec?.rawPath) return;
        if (testSourceImage || inpaintStrokes.length > 0 || inpaintRawData) return;
        try {
            const [srcFile, rawFile] = await Promise.all([
                fetchImageBlob(rec.sourcePath),
                fetchImageBlob(rec.rawPath),
            ]);
            if (testSourceImage || inpaintStrokes.length > 0 || inpaintRawData) return;
            const srcUrl = await readBlobAsDataUrl(srcFile.blob);
            const rawUrl = await readBlobAsDataUrl(rawFile.blob);
            const srcComma = srcUrl.indexOf(',');
            const rawComma = rawUrl.indexOf(',');
            if (srcComma < 0 || rawComma < 0) return;
            const inferFormat = (blob, fallback = 'png') => {
                const t = String(blob?.type || '').toLowerCase();
                if (t.includes('jpeg') || t.includes('jpg')) return 'jpeg';
                if (t.includes('webp')) return 'webp';
                if (t.includes('png')) return 'png';
                return fallback || 'png';
            };

            testSourceImage = {
                base64: srcUrl.slice(srcComma + 1),
                format: inferFormat(srcFile.blob, rec.sourceFormat || 'png'),
                width: Number(rec.width) || 0,
                height: Number(rec.height) || 0,
                label: rec.sourceLabel || rec.sourcePath.split('/').pop() || '原图',
                path: rec.sourcePath,
            };
            inpaintRawData = {
                base64: rawUrl.slice(rawComma + 1),
                format: inferFormat(rawFile.blob, rec.rawFormat || 'png'),
                path: rec.rawPath,
            };
            inpaintSession = { ...rec };

            if ($('gen-img-test-inpaint-expand')) $('gen-img-test-inpaint-expand').value = String(rec.expandPx ?? 32);
            if ($('gen-img-test-inpaint-feather')) $('gen-img-test-inpaint-feather').value = String(rec.featherPx ?? 10);
            if ($('gen-img-test-inpaint-strength') && rec.strength !== undefined) {
                $('gen-img-test-inpaint-strength').value = String(rec.strength);
            }

            await setupInpaintCanvasForSource(testSourceImage);
            const restoredCanvas = getInpaintCanvas();
            if (restoredCanvas) {
                if (!testSourceImage.width) testSourceImage.width = restoredCanvas.width;
                if (!testSourceImage.height) testSourceImage.height = restoredCanvas.height;
            }
            if (Array.isArray(rec.strokes) && rec.strokes.length > 0) {
                inpaintStrokes = rec.strokes.map(s => ({
                    size: Math.max(1, Number(s.size) || 48),
                    points: (Array.isArray(s.points) ? s.points : []).map(pt => {
                        if (Array.isArray(pt)) return { x: Number(pt[0]) || 0, y: Number(pt[1]) || 0 };
                        return { x: Number(pt?.x) || 0, y: Number(pt?.y) || 0 };
                    }),
                }));
                rebuildInpaintMask();
            }
            syncSourceUi();
            syncSourceUseLastBtn();
            syncInpaintSessionUi();

            if (rec.compositePath) {
                try {
                    const fetched = await fetchImageBlobUrl(rec.compositePath);
                    revokeLastBlobUrl();
                    lastTestBlobUrl = fetched.url;
                    lastTestSavedPath = rec.compositePath;
                    syncSourceUseLastBtn();
                    const imgEl = $('gen-img-test-img');
                    if (imgEl) {
                        imgEl.src = fetched.url;
                        imgEl.style.width = 'auto';
                        imgEl.style.maxWidth = '100%';
                        imgEl.style.maxHeight = `${normalizeImageConfig(configManager.getImageConfig()).display.maxHeight}px`;
                    }
                    const card = $('gen-img-test-result');
                    if (card) card.style.display = '';
                    const metaEl = $('gen-img-test-meta');
                    if (metaEl) metaEl.textContent = `已恢复上次局部重绘会话 · 最近合成: ${rec.compositePath}`;
                } catch { /* 忽略预览恢复失败 */ }
            }
            debugLog('[ImageTaskEnginePanel] 已恢复上次局部重绘会话', { rawPath: rec.rawPath, compositePath: rec.compositePath });
        } catch (err) {
            errorLog('[ImageTaskEnginePanel] 恢复上次局部重绘会话失败:', err);
        }
    };

    const showSavedResultImage = async (result, cfgForDisplay) => {
        setTestStatus('2/3 已落盘到 ST 图片目录，正在回读验证显示…', 'loading');
        const fetched = await fetchImageBlobUrl(result.path);
        revokeLastBlobUrl();
        lastTestBlobUrl = fetched.url;
        lastTestSavedPath = result.path;
        syncSourceUseLastBtn();

        const imgEl = $('gen-img-test-img');
        if (imgEl) {
            imgEl.src = fetched.url;
            if (cfgForDisplay.display.sizeMode === 'percent') {
                imgEl.style.width = `${cfgForDisplay.display.widthPercent}%`;
                imgEl.style.maxWidth = '100%';
                imgEl.style.maxHeight = 'none';
            } else {
                imgEl.style.width = 'auto';
                imgEl.style.maxWidth = '100%';
                imgEl.style.maxHeight = `${cfgForDisplay.display.maxHeight}px`;
            }
        }
        const resultCard = $('gen-img-test-result');
        if (resultCard) resultCard.style.display = '';
    };

    const clearPreviewCard = () => {
        revokeLastBlobUrl();
        lastTestSavedPath = '';
        syncSourceUseLastBtn();
        const imgEl = $('gen-img-test-img');
        if (imgEl) imgEl.removeAttribute('src');
        const card = $('gen-img-test-result');
        if (card) card.style.display = 'none';
    };

    const applyTestModeUi = () => {
        const modeSel = $('gen-img-test-mode');
        const modeVal = modeSel?.value;
        testMode = (modeVal === 'emotion' || modeVal === 'inpaint') ? modeVal : 'generate';
        const showGen = testMode === 'generate';
        const showInpaint = testMode === 'inpaint';
        const showEmotion = testMode === 'emotion';
        doc.querySelectorAll('[data-test-gen-only]').forEach(el => {
            el.style.display = (showGen || showInpaint) ? '' : 'none';
        });
        doc.querySelectorAll('[data-test-gen-size-only]').forEach(el => {
            el.style.display = showGen ? '' : 'none';
        });
        doc.querySelectorAll('[data-test-source-only]').forEach(el => {
            el.style.display = (showInpaint || showEmotion) ? '' : 'none';
        });
        doc.querySelectorAll('[data-test-emotion-only]').forEach(el => {
            el.style.display = showEmotion ? '' : 'none';
        });
        doc.querySelectorAll('[data-test-inpaint-only]').forEach(el => {
            el.style.display = showInpaint ? '' : 'none';
        });
        if (!activeTestController) setTestRunning(false);
        syncSourceUseLastBtn();
        syncSourceUi();
        syncInpaintSessionUi();
        syncInpaintTransparentBgCheck();
    };

    $('gen-img-test-mode')?.addEventListener('change', () => {
        const modeSel = $('gen-img-test-mode');
        if (activeTestController) {
            if (modeSel) modeSel.value = testMode;
            return;
        }
        setTestStatus('', 'info');
        applyTestModeUi();
    });

    $('gen-img-test-emotion-use-last')?.addEventListener('click', async () => {
        if (testSourceLoading) return;
        if (!lastTestSavedPath) {
            showToast(doc, '当前没有上次测试图，请先生成一张或选择本地图片', 'info');
            return;
        }
        resetInpaintSessionState();
        testSourceLoading = true;
        syncSourceUseLastBtn();
        try {
            const { blob } = await fetchImageBlob(lastTestSavedPath);
            await loadTestSourceFromBlob(blob, lastTestSavedPath.split('/').pop() || '上次测试图', lastTestSavedPath);
            clearPreviewCard();
            setTestStatus('已载入上次测试图作为原图', 'info');
        } catch (err) {
            errorLog('[ImageTaskEnginePanel] 载入上次测试图失败:', err);
            showToast(doc, `载入原图失败：${err?.message || err}`, 'error');
        } finally {
            testSourceLoading = false;
            syncSourceUseLastBtn();
        }
    });

    $('gen-img-test-emotion-file')?.addEventListener('change', async (e) => {
        const input = e.target;
        const file = input?.files?.[0];
        if (!file) return;
        resetInpaintSessionState();
        testSourceLoading = true;
        syncSourceUseLastBtn();
        try {
            await loadTestSourceFromBlob(file, file.name || '本地图片');
            setTestStatus(`已载入原图：${file.name || '本地图片'}`, 'info');
        } catch (err) {
            errorLog('[ImageTaskEnginePanel] 读取本地图片失败:', err);
            showToast(doc, `读取图片失败：${err?.message || err}`, 'error');
        } finally {
            testSourceLoading = false;
            if (input) input.value = '';
            syncSourceUseLastBtn();
        }
    });

    // 局部重绘：画笔蒙版交互
    const updateInpaintBrushLabel = () => {
        const valEl = $('gen-img-test-inpaint-brush-val');
        if (valEl) valEl.textContent = `${getInpaintBrushSize()}px`;
    };
    $('gen-img-test-inpaint-brush')?.addEventListener('input', updateInpaintBrushLabel);
    updateInpaintBrushLabel();

    const inpaintCanvasEl = getInpaintCanvas();
    const getInpaintCanvasPoint = (ev) => {
        const rect = inpaintCanvasEl.getBoundingClientRect();
        const scaleX = inpaintCanvasEl.width / Math.max(1, rect.width);
        const scaleY = inpaintCanvasEl.height / Math.max(1, rect.height);
        return {
            x: Math.max(0, Math.min(inpaintCanvasEl.width, (ev.clientX - rect.left) * scaleX)),
            y: Math.max(0, Math.min(inpaintCanvasEl.height, (ev.clientY - rect.top) * scaleY)),
        };
    };

    inpaintCanvasEl?.addEventListener('pointerdown', (ev) => {
        if (!inpaintMaskCanvas || !inpaintSourceImg) return;
        if (ev.pointerType === 'mouse' && ev.button !== 0) return;
        ev.preventDefault();
        try { inpaintCanvasEl.setPointerCapture(ev.pointerId); } catch { /* 忽略 */ }
        const p = getInpaintCanvasPoint(ev);
        inpaintDrawing = true;
        inpaintCurrentStroke = { size: getInpaintBrushSize(), points: [p] };
        inpaintStrokes.push(inpaintCurrentStroke);
        drawInpaintStroke(inpaintMaskCanvas.getContext('2d'), p, p, inpaintCurrentStroke.size, '#ffffff');
        drawInpaintStroke(inpaintCanvasEl.getContext('2d'), p, p, inpaintCurrentStroke.size, 'rgba(255, 60, 60, 0.55)');
    });

    inpaintCanvasEl?.addEventListener('pointermove', (ev) => {
        if (!inpaintDrawing || !inpaintCurrentStroke || !inpaintMaskCanvas) return;
        const pts = inpaintCurrentStroke.points;
        const last = pts[pts.length - 1];
        if (!last) return;
        const p = getInpaintCanvasPoint(ev);
        if (Math.hypot(p.x - last.x, p.y - last.y) < 0.5) return;
        pts.push(p);
        drawInpaintStroke(inpaintMaskCanvas.getContext('2d'), last, p, inpaintCurrentStroke.size, '#ffffff');
        drawInpaintStroke(inpaintCanvasEl.getContext('2d'), last, p, inpaintCurrentStroke.size, 'rgba(255, 60, 60, 0.55)');
    });

    const endInpaintStroke = (ev) => {
        if (!inpaintDrawing) return;
        inpaintDrawing = false;
        inpaintCurrentStroke = null;
        if (ev && inpaintCanvasEl) {
            try { inpaintCanvasEl.releasePointerCapture(ev.pointerId); } catch { /* 忽略 */ }
        }
        renderInpaintComposite();
    };
    inpaintCanvasEl?.addEventListener('pointerup', endInpaintStroke);
    inpaintCanvasEl?.addEventListener('pointercancel', endInpaintStroke);

    $('gen-img-test-inpaint-undo')?.addEventListener('click', () => {
        if (inpaintStrokes.length === 0) return;
        inpaintStrokes.pop();
        rebuildInpaintMask();
    });

    $('gen-img-test-inpaint-clear')?.addEventListener('click', () => {
        if (inpaintStrokes.length === 0) return;
        resetInpaintMask();
    });

    $('gen-img-test-inpaint-recompose')?.addEventListener('click', async () => {
        if (activeTestController) {
            showToast(doc, '当前有生图任务进行中，请稍候', 'info');
            return;
        }
        if (!inpaintRawData?.base64) {
            showToast(doc, '还没有 NAI 原始返回，请先执行一次局部重绘', 'warning');
            return;
        }
        collectImageTaskEngineFields(doc, draftConfig);
        const normalizedCfg = normalizeImageConfig(draftConfig);
        try {
            setTestStatus('正在按当前外扩/羽化重新合成并保存…', 'loading');
            const uploaded = await recomposeInpaintResult({ normalizedCfg });
            if (uploaded) {
                const { expandPx, featherPx } = getInpaintCompositeParams();
                setTestStatus(
                    `已按 外扩 ${expandPx}px / 羽化 ${featherPx}px 重新合成并保存（原始返回与素材保留不变）`,
                    'success',
                );
                showToast(doc, '已重新合成并保存', 'success');
            }
        } catch (err) {
            errorLog('[ImageTaskEnginePanel] 局部重绘重新合成失败:', err);
            setTestStatus(`重新合成失败：${err?.message || err}`, 'error');
        }
    });

    applyTestModeUi();
    restoreInpaintSession();

    const handleRunEmotion = async () => {
        if (!testSourceImage?.base64) {
            showToast(doc, '请先选择表情差分的原图（上次测试图或本地图片）', 'warning');
            return;
        }
        const emotion = $('gen-img-test-emotion')?.value || 'happy';
        const emotionLevel = Number($('gen-img-test-emotion-level')?.value || 0);
        const extraPrompt = ($('gen-img-test-emotion-prompt')?.value || '').trim();

        collectImageTaskEngineFields(doc, draftConfig);
        const normalizedCfg = normalizeImageConfig(draftConfig);
        if (normalizedCfg.nai.mode === 'st') {
            setTestStatus('表情差分需使用 direct 接入模式（酒馆内置接口 st 不支持 augment-image）', 'error');
            return;
        }
        if (!normalizedCfg.nai.apiKey) {
            setTestStatus('请先填写 NAI API Token 后再测试表情差分', 'error');
            $('gen-img-apikey')?.focus();
            return;
        }
        try {
            const url = new URL(normalizedCfg.nai.endpoint);
            if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('invalid protocol');
        } catch {
            setTestStatus('接口地址不是合法的 URL', 'error');
            return;
        }

        const controller = new AbortController();
        activeTestController = controller;
        setTestRunning(true);
        setTestStatus('1/3 正在请求 NAI 表情差分…', 'loading');

        try {
            const result = await augmentAndSaveImage(
                {
                    action: 'emotion',
                    image: testSourceImage.base64,
                    width: testSourceImage.width,
                    height: testSourceImage.height,
                    emotion,
                    emotionLevel,
                    prompt: extraPrompt,
                },
                {
                    imageConfig: normalizedCfg,
                    folder: IMAGE_TEST_FOLDER,
                    imageId: generateImageId('test_img'),
                    signal: controller.signal,
                    recordMeta: { source: 'test', sourceLabel: `测试出图 · 表情差分(${emotion})` },
                },
            );

            await showSavedResultImage(result, normalizedCfg);

            const emotionLabel = NAI_EMOTIONS.find(item => item.value === result.emotion)?.label || '';
            const metaEl = $('gen-img-test-meta');
            if (metaEl) {
                metaEl.textContent = [
                    `ID: ${result.imageId}`,
                    `路径: ${result.path}`,
                    '动作: 表情差分',
                    `表情: ${result.emotion}${emotionLabel ? `（${emotionLabel}）` : ''}`,
                    `强度: ${result.emotionLevel}`,
                    `尺寸: ${result.width}×${result.height}`,
                    `模式: ${result.mode}`,
                    `耗时: ${(result.durationMs / 1000).toFixed(2)}s`,
                ].join(' · ');
            }
            const dumpEl = $('gen-img-test-prompts-dump');
            if (dumpEl) {
                const safePayload = {
                    req_type: 'emotion',
                    width: result.width,
                    height: result.height,
                    prompt: result.resolvedPrompt,
                    defry: result.emotionLevel,
                };
                dumpEl.textContent = `[Emotion Prompt]\n${result.resolvedPrompt}\n\n[Request Payload]\n${JSON.stringify(safePayload, null, 2)}`;
            }

            const unsavedNotice = hasUnsavedChanges?.()
                ? '（提示：当前测试使用的是未保存草稿，请点击右上角「保存」后生效）'
                : '';
            setTestStatus(
                `3/3 闭环成功：已生成并落盘回显${unsavedNotice}`,
                unsavedNotice ? 'warning' : 'success',
            );
            debugLog('[ImageTaskEnginePanel] 表情差分测试闭环完成', {
                imageId: result.imageId,
                path: result.path,
                emotion: result.emotion,
            });
        } catch (err) {
            if (err?.name === 'AbortError') {
                setTestStatus('已中止本次表情差分', 'info');
            } else {
                errorLog('[ImageTaskEnginePanel] 表情差分测试失败:', err);
                const unsavedNotice = hasUnsavedChanges?.() ? '（提示：当前有未保存改动）' : '';
                setTestStatus(`表情差分失败：${err?.message || err}${unsavedNotice}`, 'error');
            }
        } finally {
            if (activeTestController === controller) activeTestController = null;
            setTestRunning(false);
        }
    };

    const handleRunInpaint = async () => {
        const prompt = ($('gen-img-test-prompt')?.value || '').trim();
        const negative = ($('gen-img-test-neg')?.value || '').trim();
        if (!prompt) {
            showToast(doc, '请先填写重绘提示词（描述画面或涂抹区域想要的内容）', 'warning');
            $('gen-img-test-prompt')?.focus();
            return;
        }
        if (!testSourceImage?.base64) {
            showToast(doc, '请先选择局部重绘的原图（上次测试图或本地图片）', 'warning');
            return;
        }
        if (!inpaintMaskCanvas || inpaintStrokes.length === 0) {
            showToast(doc, '请先在原图画布上涂抹要重绘的区域', 'warning');
            return;
        }
        const strengthRaw = Number($('gen-img-test-inpaint-strength')?.value ?? 1);
        if (!Number.isFinite(strengthRaw) || strengthRaw < 0.01 || strengthRaw > 1) {
            setTestStatus('重绘强度需在 0.01~1 之间', 'error');
            return;
        }
        const { expandPx, featherPx } = getInpaintCompositeParams();

        collectImageTaskEngineFields(doc, draftConfig);
        const validation = validateImageConfig(draftConfig);
        if (!validation.isValid) {
            setTestStatus(validation.errors[0] || '连接/参数配置有误', 'error');
            return;
        }
        const normalizedCfg = normalizeImageConfig(draftConfig);
        if (normalizedCfg.nai.mode === 'st') {
            setTestStatus('局部重绘需使用 direct 接入模式（酒馆内置接口 st 不支持 infill）', 'error');
            return;
        }
        if (!normalizedCfg.nai.apiKey) {
            setTestStatus('请先填写 NAI API Token 后再测试局部重绘', 'error');
            $('gen-img-apikey')?.focus();
            return;
        }

        const testPresetVal = $('gen-img-test-preset')?.value;
        const presetId = testPresetVal === FOLLOW_DEFAULT_PRESET ? undefined : testPresetVal;
        const transparentBg = Boolean($('gen-img-test-transparent-bg')?.checked);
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

        let maskBase64 = '';
        try {
            maskBase64 = buildInpaintSendMaskBase64(expandPx);
        } catch (err) {
            setTestStatus(`导出蒙版失败：${err?.message || err}`, 'error');
            return;
        }
        if (!maskBase64) {
            setTestStatus('导出重绘蒙版失败（蒙版为空）', 'error');
            return;
        }

        const controller = new AbortController();
        activeTestController = controller;
        setTestRunning(true);
        setTestStatus('1/4 正在请求 NAI 局部重绘（保存原始返回，不自动覆盖）…', 'loading');

        try {
            // 只保存 NAI 原始返回（保留元数据）；合成改为本地步骤，可反复调整参数重做
            const rawResult = await generateAndSaveImage(
                {
                    action: 'infill',
                    prompt,
                    negative,
                    presetId,
                    seed,
                    width: testSourceImage.width,
                    height: testSourceImage.height,
                    image: testSourceImage.base64,
                    mask: maskBase64,
                    strength: strengthRaw,
                    transparentBg,
                },
                {
                    imageConfig: normalizedCfg,
                    folder: IMAGE_TEST_FOLDER,
                    imageId: generateImageId('test_raw'),
                    signal: controller.signal,
                    recordMeta: { source: 'test', sourceLabel: '测试出图 · 局部重绘(原始)' },
                },
            );

            setTestStatus('2/4 正在保存原图 / 蒙版 / 原始返回素材…', 'loading');

            // 保存原图副本（若来源本身就是测试目录文件则复用原路径）
            if (!testSourceImage.path) {
                const uploadedSrc = await uploadImage({
                    image: testSourceImage.base64,
                    format: testSourceImage.format || 'png',
                    imageId: generateImageId('test_src'),
                    folder: IMAGE_TEST_FOLDER,
                });
                testSourceImage.path = uploadedSrc.path;
            }
            // 保存原始蒙版（透明底白色笔触，不含外扩）
            const maskSaveBase64 = getInpaintMaskPngBase64();
            const uploadedMask = await uploadImage({
                image: maskSaveBase64,
                format: 'png',
                imageId: generateImageId('test_mask'),
                folder: IMAGE_TEST_FOLDER,
            });

            inpaintRawData = {
                base64: rawResult.base64,
                format: rawResult.format || 'png',
                path: rawResult.path,
            };
            inpaintSession = {
                sourcePath: testSourceImage.path || '',
                sourceLabel: testSourceImage.label || '原图',
                sourceFormat: testSourceImage.format || 'png',
                width: testSourceImage.width,
                height: testSourceImage.height,
                rawPath: rawResult.path,
                rawFormat: rawResult.format || 'png',
                rawWidth: rawResult.width,
                rawHeight: rawResult.height,
                rawModel: rawResult.model || '',
                rawSeed: rawResult.seed,
                resolvedPrompt: rawResult.resolvedPrompt || '',
                resolvedNegative: rawResult.resolvedNegative || '',
                maskPath: uploadedMask.path,
                strokes: inpaintStrokes.map(s => ({
                    size: s.size,
                    points: s.points.map(p => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]),
                })),
                expandPx,
                featherPx,
                strength: strengthRaw,
                compositePath: '',
                updatedAt: Date.now(),
            };
            writeInpaintSessionRecord(inpaintSession);
            syncInpaintSessionUi();

            setTestStatus('3/4 已保存原图与原始返回，正在按当前外扩/羽化合成…', 'loading');
            await recomposeInpaintResult({ normalizedCfg });

            const missingNotice = rawResult.presetInfo?.missing ? `（注意：${rawResult.presetInfo.reason}）` : '';
            const unsavedNotice = hasUnsavedChanges?.()
                ? '（提示：当前测试使用的是未保存草稿，请点击右上角「保存」后生效）'
                : '';
            setTestStatus(
                `4/4 完成：已保存原图/蒙版/NAI 原始返回并完成首次合成；可调外扩/羽化后点「重新合成」${missingNotice}${unsavedNotice}`,
                (rawResult.presetInfo?.missing || unsavedNotice) ? 'warning' : 'success',
            );
            debugLog('[ImageTaskEnginePanel] 局部重绘闭环完成', {
                rawPath: rawResult.path,
                sourcePath: inpaintSession.sourcePath,
                maskPath: inpaintSession.maskPath,
                model: rawResult.model,
            });
        } catch (err) {
            if (err?.name === 'AbortError') {
                setTestStatus('已中止本次局部重绘', 'info');
            } else {
                errorLog('[ImageTaskEnginePanel] 局部重绘测试失败:', err);
                const unsavedNotice = hasUnsavedChanges?.() ? '（提示：当前有未保存改动）' : '';
                setTestStatus(`局部重绘失败：${err?.message || err}${unsavedNotice}`, 'error');
            }
        } finally {
            if (activeTestController === controller) activeTestController = null;
            setTestRunning(false);
        }
    };

    $('gen-img-test-run')?.addEventListener('click', async () => {
        if (activeTestController) return;
        if (testMode === 'emotion') {
            await handleRunEmotion();
            return;
        }
        if (testMode === 'inpaint') {
            await handleRunInpaint();
            return;
        }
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
        const transparentBg = Boolean($('gen-img-test-transparent-bg')?.checked);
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
                { prompt, negative, size: testSize, presetId, seed, transparentBg },
                {
                    imageConfig: normalizedCfg,
                    folder: IMAGE_TEST_FOLDER,
                    imageId: generateImageId('test_img'),
                    signal: controller.signal,
                    recordMeta: { source: 'test', sourceLabel: '测试出图' },
                },
            );

            await showSavedResultImage(result, normalizedCfg);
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
            const deletedPath = lastTestSavedPath;
            if (inpaintSession && (
                deletedPath === inpaintSession.sourcePath
                || deletedPath === inpaintSession.rawPath
                || deletedPath === inpaintSession.maskPath
            )) {
                showToast(doc, '该文件是当前局部重绘素材（原图/原始返回/蒙版），请使用「清空测试图」统一清理', 'info');
                return;
            }
            await deleteImage(deletedPath);
            if (testSourceImage?.path === deletedPath) testSourceImage.path = '';
            if (inpaintSession?.compositePath === deletedPath) {
                inpaintSession.compositePath = '';
                writeInpaintSessionRecord(inpaintSession);
                syncInpaintSessionUi();
            }
            const keepNotice = inpaintRawData ? '（原图/蒙版/NAI 原始返回仍保留）' : '';
            clearPreviewCard();
            setTestStatus(`已删除当前结果${keepNotice}`, 'info');
            showToast(doc, `已删除当前结果${keepNotice}`, 'success');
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
            resetInpaintSessionState();
            if (testSourceImage?.path && testSourceImage.path.includes(`/${IMAGE_TEST_FOLDER}/`)) {
                testSourceImage.path = '';
            }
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
