// src/features/module-editor/VoiceTaskEnginePanel.js
// 「生成任务 → 配音 → 引擎」面板（镜像 ImageTaskEnginePanel.js）：
//   汇总 Fish Audio 接口、模型（含 Free 与自定义模型名）、默认参数、播放行为、单句试听测试闭环及 GPT-SoVITS 预留字段。

import configManager from '../../singleton/configManager.js';
import voiceProfileStore from '../../singleton/voiceProfileStore.js';
import {
    FISH_DEFAULT_ENDPOINT,
    FISH_MODELS,
    GPTSOVITS_DEFAULT_ENDPOINT,
    normalizeVoiceConfig,
} from '../../config/voiceConfigTemplate.js';
import { synthesizeAndSaveVoice } from '../../services/voice/voiceProvider.js';
import { toAudioFetchUrl, deleteAudio } from '../../shared/audioBridge.js';
import { showToast } from '../../shared/Toast.js';
import { errorLog } from '../../utils/logger.js';

const CUSTOM_VALUE = '__CUSTOM__';

const MODE_HINTS = {
    direct: '浏览器直连：直接请求 Fish Audio /v1/tts 并携带 Bearer Key。若遇 CORS 拦截，请切换为「酒馆 CORS 代理 (proxy)」。',
    proxy: '酒馆 CORS 代理：复用 ST 原生 /proxy/ 转发（需在酒馆 config.yaml 设置 enableCorsProxy: true 并重启酒馆）。',
};

let activeTestController = null;
let lastTestAudioPath = '';

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * 构建「生成任务 → 配音 → 引擎」HTML
 */
export function buildVoiceTaskEngineHtml() {
    return `
        <div class="form-grid cc-form-section">
            <div class="form-section-title cc-section-head">
                <span>配音后端</span>
                <select id="gen-voice-provider" class="gen-img-provider-select" title="选择默认 TTS 后端">
                    <option value="fish">Fish Audio（已可用）</option>
                    <option value="gptsovits">GPT-SoVITS（本地）</option>
                </select>
            </div>
            <div class="form-group">
                <label for="gen-voice-mode">请求模式</label>
                <select id="gen-voice-mode">
                    <option value="direct">浏览器直连 (direct)</option>
                    <option value="proxy">酒馆 CORS 代理 (proxy)</option>
                </select>
            </div>
            <div class="form-group">
                <label for="gen-voice-endpoint">接口地址 (Endpoint)</label>
                <input type="text" id="gen-voice-endpoint" placeholder="${FISH_DEFAULT_ENDPOINT}" />
            </div>
            <div class="form-group form-full-width gen-imgcfg-apikey-row">
                <label for="gen-voice-apikey">API Key</label>
                <input type="password" id="gen-voice-apikey" autocomplete="off" placeholder="输入 Fish Audio API Key" />
                <button type="button" id="gen-voice-apikey-toggle" class="btn-secondary">显示</button>
            </div>
            <div class="prompts-hint form-full-width" id="gen-voice-mode-hint"></div>
        </div>

        <div class="form-grid cc-form-section">
            <div class="form-section-title">默认合成参数</div>
            <div class="form-group">
                <label for="gen-voice-model">模型</label>
                <select id="gen-voice-model"></select>
            </div>
            <div class="form-group" id="gen-voice-model-custom-wrap" style="display:none;">
                <label for="gen-voice-model-custom">自定义模型名</label>
                <input type="text" id="gen-voice-model-custom" placeholder="例如 s3-pro-free 或自定义模型名" />
            </div>
            <div class="form-group">
                <label for="gen-voice-default-ref">默认音色 reference_id</label>
                <input type="text" id="gen-voice-default-ref" placeholder="未匹配声线时回退（可空）" />
            </div>
            <div class="form-group">
                <label for="gen-voice-format">输出格式</label>
                <select id="gen-voice-format">
                    <option value="mp3">mp3</option>
                    <option value="wav">wav</option>
                    <option value="opus">opus</option>
                </select>
            </div>
            <div class="form-group">
                <label for="gen-voice-bitrate">MP3 码率 (kbps)</label>
                <select id="gen-voice-bitrate">
                    <option value="64">64</option>
                    <option value="128">128</option>
                    <option value="192">192</option>
                </select>
            </div>
            <div class="form-group">
                <label for="gen-voice-latency">延迟策略 (latency)</label>
                <select id="gen-voice-latency">
                    <option value="normal">normal（音质优先）</option>
                    <option value="balanced">balanced（速度均衡）</option>
                </select>
            </div>
        </div>

        <div class="form-grid cc-form-section">
            <div class="form-section-title">播放与渲染行为</div>
            <div class="form-group gen-imgcfg-switch-row">
                <label for="gen-voice-auto-render">行内自动渲染配音胶囊</label>
                <label class="toggle-switch">
                    <input type="checkbox" id="gen-voice-auto-render" />
                    <span class="slider"></span>
                </label>
            </div>
            <div class="form-group gen-imgcfg-switch-row">
                <label for="gen-voice-auto-synth">规划后自动顺序合成（默认关闭）</label>
                <label class="toggle-switch">
                    <input type="checkbox" id="gen-voice-auto-synth" />
                    <span class="slider"></span>
                </label>
            </div>
            <div class="form-group gen-imgcfg-switch-row">
                <label for="gen-voice-auto-play">合成后自动连播（默认关闭）</label>
                <label class="toggle-switch">
                    <input type="checkbox" id="gen-voice-auto-play" />
                    <span class="slider"></span>
                </label>
            </div>
            <div class="form-group">
                <label for="gen-voice-volume">播放音量 (0 ~ 1)</label>
                <input type="number" id="gen-voice-volume" min="0" max="1" step="0.05" />
            </div>
            <div class="form-group">
                <label for="gen-voice-gap">连播句间停顿 (ms)</label>
                <input type="number" id="gen-voice-gap" min="0" max="5000" step="50" />
            </div>
            <div class="form-group gen-imgcfg-switch-row">
                <label for="gen-voice-viewport-follow">按视口连播（默认开启，跟随滚动；关闭则从头连续播放）</label>
                <label class="toggle-switch">
                    <input type="checkbox" id="gen-voice-viewport-follow" />
                    <span class="slider"></span>
                </label>
            </div>
        </div>

        <div class="form-grid cc-form-section">
            <div class="form-section-title">单句试听测试（闭环验证）</div>
            <div class="form-group">
                <label for="gen-voice-test-voice">测试声线</label>
                <select id="gen-voice-test-voice">
                    <option value="">（使用默认 reference_id）</option>
                </select>
            </div>
            <div class="form-group">
                <label for="gen-voice-test-speed">语速 (0.5 ~ 2.0)</label>
                <input type="number" id="gen-voice-test-speed" min="0.5" max="2.0" step="0.05" value="1.0" />
            </div>
            <div class="form-group form-stacked form-full-width">
                <label for="gen-voice-test-text">测试台词</label>
                <textarea id="gen-voice-test-text" rows="2" placeholder="输入测试台词，如：[sigh] 你终于回来了……">[sigh] 你终于回来了……[whisper] 我还以为你不会来了。</textarea>
                <div id="gen-voice-test-chips" style="display:flex;gap:5px;flex-wrap:wrap;margin-top:4px;">
                    <button type="button" class="btn-secondary" data-tag="sigh" style="padding:2px 8px;font-size:11px;">[sigh]</button>
                    <button type="button" class="btn-secondary" data-tag="whisper" style="padding:2px 8px;font-size:11px;">[whisper]</button>
                    <button type="button" class="btn-secondary" data-tag="laugh" style="padding:2px 8px;font-size:11px;">[laugh]</button>
                    <button type="button" class="btn-secondary" data-tag="chuckle" style="padding:2px 8px;font-size:11px;">[chuckle]</button>
                    <button type="button" class="btn-secondary" data-tag="gasp" style="padding:2px 8px;font-size:11px;">[gasp]</button>
                    <button type="button" class="btn-secondary" data-tag="sad" style="padding:2px 8px;font-size:11px;">[sad]</button>
                </div>
            </div>
            <div class="form-group form-full-width" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <button type="button" id="gen-voice-test-run" class="btn-primary" style="width:auto;">合成并试听</button>
                <button type="button" id="gen-voice-test-delete" class="btn-secondary" style="width:auto;" disabled>删除测试音频</button>
                <a id="gen-voice-test-download" class="btn-secondary" style="display:none;width:auto;text-decoration:none;" download>下载测试音频</a>
                <span id="gen-voice-test-status" class="prompts-hint" style="margin:0;"></span>
            </div>
            <div class="form-group form-full-width" id="gen-voice-test-player-wrap" style="display:none;flex-direction:column;gap:6px;">
                <audio id="gen-voice-test-audio" controls preload="metadata" style="width:100%;height:36px;"></audio>
                <div id="gen-voice-test-meta" class="prompts-hint"></div>
            </div>
        </div>

        <div class="form-grid cc-form-section">
            <div class="form-section-title">GPT-SoVITS（本地接口）</div>
            <div class="form-group">
                <label for="gen-voice-gpt-endpoint">接口地址</label>
                <input type="text" id="gen-voice-gpt-endpoint" placeholder="${GPTSOVITS_DEFAULT_ENDPOINT}" />
            </div>
            <div class="form-group">
                <label for="gen-voice-gpt-media-type">音频格式</label>
                <select id="gen-voice-gpt-media-type">
                    <option value="ogg">ogg</option>
                    <option value="wav">wav</option>
                    <option value="mp3">mp3</option>
                </select>
            </div>
            <div class="form-group">
                <label for="gen-voice-gpt-split">切分方式 (text_split_method)</label>
                <select id="gen-voice-gpt-split">
                    <option value="cut5">cut5（按标点）</option>
                    <option value="cut0">cut0（不切）</option>
                    <option value="cut1">cut1（四句一凑）</option>
                    <option value="cut2">cut2（50字一凑）</option>
                    <option value="cut3">cut3（中文句号）</option>
                    <option value="cut4">cut4（英文句号）</option>
                </select>
            </div>
            <div class="form-group">
                <label for="gen-voice-gpt-speed">语速倍率 (speed_factor)</label>
                <input type="number" id="gen-voice-gpt-speed" min="0.5" max="2.0" step="0.05" value="1.0" />
            </div>
            <div class="prompts-hint form-full-width">角色参考音频与情绪映射请在「多媒体工作台 → 角色库 → 配音 → GPT-SoVITS 配置」中填写；请求会自动剥离 Fish 风格标签。</div>
        </div>
    `;
}

/**
 * 刷新单句试听测试中的声线库下拉项
 */
export function refreshVoiceTaskTestVoices(doc) {
    const sel = doc?.getElementById('gen-voice-test-voice');
    if (!sel) return;
    const prev = sel.value || '';
    sel.innerHTML = '<option value="">（使用默认 reference_id）</option>';
    const voices = voiceProfileStore.getVoices();
    for (const v of voices) {
        const opt = doc.createElement('option');
        opt.value = v.id;
        const refTag = v.fish?.referenceId ? ` · ${v.fish.referenceId.slice(0, 8)}…` : ' · 默认音色';
        opt.textContent = `${v.name}${refTag}`;
        sel.appendChild(opt);
    }
    sel.value = Array.from(sel.options).some(o => o.value === prev) ? prev : '';
}

/**
 * 从表单采集引擎相关字段写入草稿对象
 */
export function collectVoiceTaskEngineFields(doc, draft) {
    if (!doc || !draft) return draft;
    const $ = (id) => doc.getElementById(id);

    const providerEl = $('gen-voice-provider');
    if (!providerEl) return draft;

    draft.provider = providerEl.value === 'gptsovits' ? 'gptsovits' : 'fish';

    draft.fish ||= {};
    const modeEl = $('gen-voice-mode');
    if (modeEl) draft.fish.mode = modeEl.value === 'proxy' ? 'proxy' : 'direct';
    const epEl = $('gen-voice-endpoint');
    if (epEl) draft.fish.endpoint = epEl.value.trim() || FISH_DEFAULT_ENDPOINT;
    const keyEl = $('gen-voice-apikey');
    if (keyEl) draft.fish.apiKey = keyEl.value.trim();

    const modelSel = $('gen-voice-model');
    const modelCustom = $('gen-voice-model-custom');
    if (modelSel) {
        if (modelSel.value === CUSTOM_VALUE) {
            draft.fish.model = String(modelCustom?.value || '').trim() || 's3-pro-free';
        } else {
            draft.fish.model = modelSel.value || 's3-pro-free';
        }
    }

    const defRefEl = $('gen-voice-default-ref');
    if (defRefEl) draft.fish.defaultReferenceId = defRefEl.value.trim();
    const fmtEl = $('gen-voice-format');
    if (fmtEl) draft.fish.format = fmtEl.value || 'mp3';
    const brEl = $('gen-voice-bitrate');
    if (brEl) draft.fish.mp3Bitrate = Number(brEl.value || 128);
    const latEl = $('gen-voice-latency');
    if (latEl) draft.fish.latency = latEl.value === 'balanced' ? 'balanced' : 'normal';

    draft.playback ||= {};
    const autoRenderEl = $('gen-voice-auto-render');
    if (autoRenderEl) draft.playback.autoRender = Boolean(autoRenderEl.checked);
    const autoSynthEl = $('gen-voice-auto-synth');
    if (autoSynthEl) draft.playback.autoSynthesizeOnPlan = Boolean(autoSynthEl.checked);
    const autoPlayEl = $('gen-voice-auto-play');
    if (autoPlayEl) draft.playback.autoPlayOnSynthesize = Boolean(autoPlayEl.checked);
    const viewportFollowEl = $('gen-voice-viewport-follow');
    if (viewportFollowEl) draft.playback.viewportFollow = Boolean(viewportFollowEl.checked);
    const volEl = $('gen-voice-volume');
    if (volEl) {
        const rawVol = String(volEl.value ?? '').trim();
        draft.playback.volume = rawVol === '' ? 1.0 : Number(rawVol);
    }
    const gapEl = $('gen-voice-gap');
    if (gapEl) {
        const rawGap = String(gapEl.value ?? '').trim();
        draft.playback.gapMs = rawGap === '' ? 250 : Number(rawGap);
    }

    draft.gptsovits ||= {};
    const gptEpEl = $('gen-voice-gpt-endpoint');
    if (gptEpEl) draft.gptsovits.endpoint = gptEpEl.value.trim() || GPTSOVITS_DEFAULT_ENDPOINT;
    const gptFmtEl = $('gen-voice-gpt-media-type');
    if (gptFmtEl) draft.gptsovits.mediaType = gptFmtEl.value || 'ogg';
    const gptSplitEl = $('gen-voice-gpt-split');
    if (gptSplitEl) draft.gptsovits.textSplitMethod = gptSplitEl.value || 'cut5';
    const gptSpeedEl = $('gen-voice-gpt-speed');
    if (gptSpeedEl) {
        const rawGptSp = String(gptSpeedEl.value ?? '').trim();
        draft.gptsovits.speedFactor = rawGptSp === '' ? 1.0 : Number(rawGptSp);
    }

    return draft;
}

/**
 * 填充并绑定「引擎」面板事件
 */
export function bindVoiceTaskEnginePanel(doc, voiceTaskDraft, { hasUnsavedChanges, onChange } = {}) {
    if (!doc || !voiceTaskDraft) return;
    const $ = (id) => doc.getElementById(id);

    const modelSel = $('gen-voice-model');
    if (modelSel && modelSel.options.length === 0) {
        for (const m of FISH_MODELS) {
            const opt = doc.createElement('option');
            opt.value = m.value;
            opt.textContent = m.label;
            modelSel.appendChild(opt);
        }
        const customOpt = doc.createElement('option');
        customOpt.value = CUSTOM_VALUE;
        customOpt.textContent = '自定义模型…';
        modelSel.appendChild(customOpt);
    }

    const c = normalizeVoiceConfig(voiceTaskDraft);
    if ($('gen-voice-provider')) $('gen-voice-provider').value = c.provider;
    if ($('gen-voice-mode')) $('gen-voice-mode').value = c.fish.mode;
    if ($('gen-voice-endpoint')) $('gen-voice-endpoint').value = c.fish.endpoint || FISH_DEFAULT_ENDPOINT;
    if ($('gen-voice-apikey')) $('gen-voice-apikey').value = c.fish.apiKey || '';
    if ($('gen-voice-default-ref')) $('gen-voice-default-ref').value = c.fish.defaultReferenceId || '';
    if ($('gen-voice-format')) $('gen-voice-format').value = c.fish.format || 'mp3';
    if ($('gen-voice-bitrate')) $('gen-voice-bitrate').value = String(c.fish.mp3Bitrate || 128);
    if ($('gen-voice-latency')) $('gen-voice-latency').value = c.fish.latency || 'normal';

    if ($('gen-voice-auto-render')) $('gen-voice-auto-render').checked = c.playback.autoRender !== false;
    if ($('gen-voice-auto-synth')) $('gen-voice-auto-synth').checked = Boolean(c.playback.autoSynthesizeOnPlan);
    if ($('gen-voice-auto-play')) $('gen-voice-auto-play').checked = Boolean(c.playback.autoPlayOnSynthesize);
    if ($('gen-voice-viewport-follow')) $('gen-voice-viewport-follow').checked = c.playback.viewportFollow !== false;
    if ($('gen-voice-volume')) $('gen-voice-volume').value = String(c.playback.volume ?? 1.0);
    if ($('gen-voice-gap')) $('gen-voice-gap').value = String(c.playback.gapMs ?? 250);

    if ($('gen-voice-gpt-endpoint')) $('gen-voice-gpt-endpoint').value = c.gptsovits.endpoint || GPTSOVITS_DEFAULT_ENDPOINT;
    if ($('gen-voice-gpt-media-type')) $('gen-voice-gpt-media-type').value = c.gptsovits.mediaType || 'ogg';
    if ($('gen-voice-gpt-split')) $('gen-voice-gpt-split').value = c.gptsovits.textSplitMethod || 'cut5';
    if ($('gen-voice-gpt-speed')) $('gen-voice-gpt-speed').value = String(c.gptsovits.speedFactor ?? 1.0);

    const modelCustom = $('gen-voice-model-custom');
    const modelCustomWrap = $('gen-voice-model-custom-wrap');
    if (modelSel) {
        const known = FISH_MODELS.some(m => m.value === c.fish.model);
        if (known) {
            modelSel.value = c.fish.model;
            if (modelCustom) modelCustom.value = '';
        } else {
            modelSel.value = CUSTOM_VALUE;
            if (modelCustom) modelCustom.value = c.fish.model || '';
        }
        if (modelCustomWrap) {
            modelCustomWrap.style.display = modelSel.value === CUSTOM_VALUE ? '' : 'none';
        }
    }

    const updateModeHint = () => {
        const mode = $('gen-voice-mode')?.value === 'proxy' ? 'proxy' : 'direct';
        const hintEl = $('gen-voice-mode-hint');
        if (hintEl) hintEl.textContent = MODE_HINTS[mode] || MODE_HINTS.direct;
    };
    const updateBitrateDisabled = () => {
        const fmt = $('gen-voice-format')?.value || 'mp3';
        const brSel = $('gen-voice-bitrate');
        if (brSel) brSel.disabled = fmt !== 'mp3';
    };

    updateModeHint();
    updateBitrateDisabled();
    const testTextEl = $('gen-voice-test-text');
    if (testTextEl && !testTextEl.dataset.ccUserEdited) {
        const lang = c.prompt?.targetLanguage || 'same';
        const sampleByLang = {
            ja: '[sigh] やっと帰ってきたんだね……[whisper] もう来ないのかと思ったよ。',
            en: "[sigh] You're finally back...[whisper] I thought you weren't coming.",
            zh: '[sigh] 你终于回来了……[whisper] 我还以为你不会来了。',
            same: '[sigh] 你终于回来了……[whisper] 我还以为你不会来了。',
        };
        testTextEl.value = sampleByLang[lang] || sampleByLang.same;
        testTextEl.addEventListener('input', () => { testTextEl.dataset.ccUserEdited = '1'; }, { once: true });
    }
    refreshVoiceTaskTestVoices(doc);
    voiceProfileStore.ready().then(() => refreshVoiceTaskTestVoices(doc)).catch(() => {});

    $('gen-voice-mode')?.addEventListener('change', () => {
        updateModeHint();
        onChange?.();
    });
    $('gen-voice-format')?.addEventListener('change', () => {
        updateBitrateDisabled();
        onChange?.();
    });
    modelSel?.addEventListener('change', () => {
        if (modelCustomWrap) {
            modelCustomWrap.style.display = modelSel.value === CUSTOM_VALUE ? '' : 'none';
        }
        onChange?.();
    });
    $('gen-voice-apikey-toggle')?.addEventListener('click', () => {
        const inp = $('gen-voice-apikey');
        const btn = $('gen-voice-apikey-toggle');
        if (!inp || !btn) return;
        const show = inp.type === 'password';
        inp.type = show ? 'text' : 'password';
        btn.textContent = show ? '隐藏' : '显示';
    });

    doc.querySelectorAll('#gen-voice-test-chips button[data-tag]').forEach(chip => {
        chip.addEventListener('click', () => {
            const ta = $('gen-voice-test-text');
            if (!ta) return;
            const tag = `[${chip.dataset.tag}]`;
            const start = ta.selectionStart ?? ta.value.length;
            const end = ta.selectionEnd ?? ta.value.length;
            ta.value = `${ta.value.slice(0, start)}${tag} ${ta.value.slice(end)}`;
            ta.focus();
            const pos = start + tag.length + 1;
            ta.setSelectionRange(pos, pos);
        });
    });

    $('gen-voice-test-run')?.addEventListener('click', async () => {
        const btn = $('gen-voice-test-run');
        const delBtn = $('gen-voice-test-delete');
        const dlLink = $('gen-voice-test-download');
        const statusEl = $('gen-voice-test-status');
        const playerWrap = $('gen-voice-test-player-wrap');
        const audioEl = $('gen-voice-test-audio');
        const metaEl = $('gen-voice-test-meta');

        if (activeTestController) {
            activeTestController.abort();
            activeTestController = null;
            if (btn) btn.textContent = '合成并试听';
            if (statusEl) statusEl.textContent = '已中止';
            return;
        }

        collectVoiceTaskEngineFields(doc, voiceTaskDraft);
        const draftCfg = normalizeVoiceConfig(voiceTaskDraft);
        const text = String($('gen-voice-test-text')?.value || '').trim();
        if (!text) {
            showToast(doc, '请先输入测试台词', 'warning');
            return;
        }
        const activeProvider = draftCfg.provider === 'gptsovits' ? 'gptsovits' : 'fish';
        if (activeProvider === 'fish' && !draftCfg.fish.apiKey) {
            showToast(doc, '请先填写 Fish Audio API Key', 'warning');
            return;
        }

        const voiceId = $('gen-voice-test-voice')?.value || '';
        const voiceProfile = voiceId ? voiceProfileStore.getVoiceById(voiceId) : null;
        const speed = Number($('gen-voice-test-speed')?.value || 1.0);

        const controller = new AbortController();
        activeTestController = controller;
        if (btn) btn.textContent = '中止合成';
        if (statusEl) statusEl.textContent = activeProvider === 'gptsovits'
            ? '正在调用本地 GPT-SoVITS 并上传 ST…'
            : '正在调用 Fish Audio 并上传 ST…';

        try {
            const saved = await synthesizeAndSaveVoice(
                { text, voiceProfile, speed, provider: activeProvider },
                {
                    voiceConfig: draftCfg,
                    signal: controller.signal,
                    recordMeta: { sourceLabel: '设置页试听测试' },
                },
            );
            lastTestAudioPath = saved.path;
            const fetchUrl = toAudioFetchUrl(saved.path);
            if (playerWrap) playerWrap.style.display = 'flex';
            if (dlLink) {
                dlLink.href = fetchUrl;
                dlLink.download = saved.path.split('/').pop() || `ccore_test.${saved.format || 'mp3'}`;
                dlLink.style.display = '';
            }
            const rawVol = Number(draftCfg.playback.volume ?? 1.0);
            const clampedVol = Number.isFinite(rawVol) ? Math.max(0, Math.min(1, rawVol)) : 1.0;
            let playNotice = '';
            if (audioEl) {
                audioEl.muted = false;
                audioEl.volume = clampedVol;
                audioEl.onerror = () => {
                    if (statusEl) statusEl.textContent = `播放器加载/解码失败 (code=${audioEl.error?.code ?? '?'})`;
                };
                audioEl.src = fetchUrl;
                audioEl.load();
                try {
                    await audioEl.play();
                } catch (playErr) {
                    if (playErr?.name === 'NotAllowedError') {
                        playNotice = '（浏览器拦截了延迟自动播放，请点击下方播放器 ▶ 试听）';
                    } else {
                        playNotice = `（自动播放失败：${playErr?.message || playErr}，请点击下方 ▶ 重试或下载检查）`;
                    }
                }
            }
            if (metaEl) {
                const durStr = saved.durationMs > 0 ? `${(saved.durationMs / 1000).toFixed(2)}s` : '未知';
                const sizeKb = ((saved.bytesLength || 0) / 1024).toFixed(1);
                const volPct = Math.round((audioEl?.volume ?? clampedVol) * 100);
                metaEl.textContent = `路径：${saved.path} · 格式：${saved.format} · 大小：${sizeKb} KB · 时长：${durStr} · 音量：${volPct}% · 模型：${saved.model}`;
            }
            if (delBtn) delBtn.disabled = false;
            const unsavedNotice = hasUnsavedChanges?.() ? '（当前使用未保存草稿，请点击右上角「保存」生效）' : '';
            if (statusEl) statusEl.textContent = `合成成功，已落盘${unsavedNotice}${playNotice}`;
            showToast(doc, playNotice ? '测试音频已合成，请点击播放器试听' : '测试音频合成成功', 'success');
        } catch (err) {
            if (err?.name === 'AbortError') {
                if (statusEl) statusEl.textContent = '已中止';
            } else {
                errorLog('[VoiceTaskEnginePanel] 测试合成失败:', err);
                if (statusEl) statusEl.textContent = `失败：${err?.message || err}`;
                showToast(doc, `合成失败：${err?.message || err}`, 'error');
            }
        } finally {
            if (activeTestController === controller) activeTestController = null;
            if (btn) btn.textContent = '合成并试听';
        }
    });

    $('gen-voice-test-delete')?.addEventListener('click', async () => {
        if (!lastTestAudioPath) return;
        const audioEl = $('gen-voice-test-audio');
        const delBtn = $('gen-voice-test-delete');
        const dlLink = $('gen-voice-test-download');
        const statusEl = $('gen-voice-test-status');
        const playerWrap = $('gen-voice-test-player-wrap');
        try {
            if (audioEl) {
                audioEl.pause();
                audioEl.removeAttribute('src');
                audioEl.load();
            }
            await deleteAudio(lastTestAudioPath);
            lastTestAudioPath = '';
            if (delBtn) delBtn.disabled = true;
            if (dlLink) {
                dlLink.removeAttribute('href');
                dlLink.style.display = 'none';
            }
            if (playerWrap) playerWrap.style.display = 'none';
            if (statusEl) statusEl.textContent = '已删除测试音频文件';
            showToast(doc, '已清理测试音频', 'success');
        } catch (err) {
            showToast(doc, `删除失败：${escapeHtml(err?.message || err)}`, 'error');
        }
    });

    // 若外部刚修改了 configManager，保持提示一致
    void configManager;
}
