// src/features/image-studio/CharacterAvatarGenerator.js
// 角色头像库生成弹窗（原生 <dialog>.showModal()，零 backdrop-filter）：
//   基于角色四维度装配出正向/负面提示词，支持用户自由微调、选画风与尺寸生图，并存入角色头像库（ccore_images）。

import configManager from '../../singleton/configManager.js';
import { NAI_SIZE_PRESETS } from '../../config/imageConfigTemplate.js';
import { DIM_OPTIONS, normalizeCharacterEntry } from '../../services/image/imageCharacterModel.js';
import { resolveCharacterEntryCore } from '../../services/image/characterResolverCore.js';
import { joinPromptParts } from '../../services/image/presetResolverCore.js';
import { isV5Model, stripSimpleBgTags } from '../../services/image/naiPayload.js';
import { listAvailablePresets } from '../../services/image/presetResolver.js';
import { ready as promptLibraryReady, isPromptLibraryLoaded } from '../../singleton/promptLibraryStore.js';
import { generateImage } from '../../services/image/imageProvider.js';
import { IMAGE_FOLDERS, generateImageId, uploadImage } from '../../shared/imageBridge.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';
import { errorLog } from '../../utils/logger.js';

const FOLLOW_DEFAULT_PRESET = '__DEFAULT__';
const NO_PRESET = '__NONE__';
const AVATAR_GEN_PREFS_KEY = 'ccore_avatar_gen_prefs_v1';

function loadAvatarGenPrefs() {
    try {
        const raw = localStorage.getItem(AVATAR_GEN_PREFS_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

function saveAvatarGenPrefs(prefs) {
    try {
        localStorage.setItem(AVATAR_GEN_PREFS_KEY, JSON.stringify(prefs || {}));
    } catch { /* 忽略 */ }
}

const FRAMING_PRESETS = [
    {
        id: 'closeup',
        label: '头像/特写',
        tags: 'solo, portrait, close-up, looking at viewer, simple background',
    },
    {
        id: 'upper_body',
        label: '半身立绘',
        tags: 'solo, upper body, portrait, looking at viewer, simple background',
    },
    {
        id: 'full_body',
        label: '全身立绘',
        tags: 'solo, full body, standing, simple background',
    },
];

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * 打开角色头像生成弹窗
 * @param {Document} doc
 * @param {Object} params
 * @param {Object} params.character
 * @param {Array<Object>} params.fields
 * @param {Array<Object>} [params.allCharacters=[]]
 * @param {(result: { path: string, setAsActive: boolean }) => (Promise<void>|void)} [params.onSaveAvatar]
 */
export function openCharacterAvatarGenerator(doc, { character, fields = [], allCharacters = [], onSaveAvatar } = {}) {
    if (!doc || !doc.body || !character) return;

    doc.querySelector('dialog.np-avatar-gen-dialog')?.remove();

    const normChar = normalizeCharacterEntry(character);
    const pool = Array.isArray(allCharacters) ? [...allCharacters] : [];
    const poolWithSelf = pool.some(c => c && c.id === normChar.id)
        ? pool.map(c => (c && c.id === normChar.id ? normChar : c))
        : [...pool, normChar];

    const saved = loadAvatarGenPrefs();
    const defaultDims = { view: 'front', head: 'on', upper: 'none', lower: 'none' };
    const dims = {};
    for (const k of ['view', 'head', 'upper', 'lower']) {
        const candidateVal = saved?.dims?.[k];
        dims[k] = DIM_OPTIONS[k].includes(candidateVal) ? candidateVal : defaultDims[k];
    }
    let selectedFramingId = FRAMING_PRESETS.some(f => f.id === saved?.framingId)
        ? saved.framingId
        : 'closeup';
    const savedPresetVal = (typeof saved?.presetVal === 'string' && saved.presetVal)
        ? saved.presetVal
        : FOLLOW_DEFAULT_PRESET;
    let transparentBg = saved?.transparentBg !== false;
    const isCurrentModelV5 = () => isV5Model(configManager.getImageConfig()?.nai?.model);
    let activeController = null;
    const candidates = [];
    let activeCandIdx = -1;

    const buildPromptsFromCharacter = () => {
        const resolved = resolveCharacterEntryCore(
            {
                ref: {
                    charId: normChar.id,
                    name: normChar.name,
                    view: dims.view,
                    head: dims.head,
                    upper: dims.upper,
                    lower: dims.lower,
                    add: [],
                    drop: [],
                },
                pos: '',
                tags: '',
                uc: '',
            },
            { fields, characters: poolWithSelf },
        );
        const framing = FRAMING_PRESETS.find(f => f.id === selectedFramingId) || FRAMING_PRESETS[0];
        const framingTags = (transparentBg && isCurrentModelV5()) ? stripSimpleBgTags(framing.tags) : framing.tags;
        return {
            prompt: joinPromptParts([resolved.prompt, framingTags]),
            negative: resolved.uc || '',
            resolved,
        };
    };

    const initialPrompts = buildPromptsFromCharacter();
    const presets = listAvailablePresets();
    const hasSquare = NAI_SIZE_PRESETS.some(s => s.value === '1024x1024');
    const defaultSizeVal = hasSquare ? '1024x1024' : (NAI_SIZE_PRESETS[0]?.value || '832x1216');
    const initialSizeVal = NAI_SIZE_PRESETS.some(s => s.value === saved?.sizeVal)
        ? saved.sizeVal
        : defaultSizeVal;

    const validPresetIds = new Set([FOLLOW_DEFAULT_PRESET, NO_PRESET, ...presets.map(p => p.id)]);
    const initialPresetVal = validPresetIds.has(savedPresetVal) ? savedPresetVal : FOLLOW_DEFAULT_PRESET;

    const presetOpts = [
        `<option value="${FOLLOW_DEFAULT_PRESET}"${initialPresetVal === FOLLOW_DEFAULT_PRESET ? ' selected' : ''}>跟随全局默认预设</option>`,
        `<option value="${NO_PRESET}"${initialPresetVal === NO_PRESET ? ' selected' : ''}>不使用画风预设</option>`,
        ...presets.map(p => (
            `<option value="${escapeHtml(p.id)}"${initialPresetVal === p.id ? ' selected' : ''}>${escapeHtml(p.name)}${p.available === false ? ' (不可用)' : ''}</option>`
        )),
    ].join('');

    const sizeOpts = NAI_SIZE_PRESETS.map(s => (
        `<option value="${escapeHtml(s.value)}"${s.value === initialSizeVal ? ' selected' : ''}>${escapeHtml(s.label)}</option>`
    )).join('');

    const dimHtml = ['view', 'head', 'upper', 'lower'].map((dim) => {
        const titles = { view: '视角', head: '头部', upper: '上身', lower: '下身' };
        const labels = {
            front: '正面', side: '侧面', back: '背面',
            on: '入镜', off: '未入镜',
            sfw: '日常', nsfw: '隐私', none: '未入镜',
        };
        const chips = DIM_OPTIONS[dim].map(val => (
            `<button type="button" class="np-when-chip${dims[dim] === val ? ' active' : ''}" data-dim="${dim}" data-val="${val}">${labels[val] || val}</button>`
        )).join('');
        return `
            <div class="np-avatar-gen-dim">
                <span>${titles[dim]}</span>
                <div class="np-when-chips">${chips}</div>
            </div>
        `;
    }).join('');

    const framingHtml = FRAMING_PRESETS.map(f => (
        `<button type="button" class="np-when-chip${f.id === selectedFramingId ? ' active' : ''}" data-framing="${escapeHtml(f.id)}">${escapeHtml(f.label)}</button>`
    )).join('');

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-avatar-gen-dialog';
    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>生成角色头像：${escapeHtml(normChar.name)}</h3>
                <div class="np-field-dialog-sub">自动从角色字段按四维度装配提示词，支持自由修改后生图并写入 <code>ccore_images</code> 头像库。</div>
            </div>
            <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="np-field-dialog-body np-avatar-gen-grid">
            <div class="np-avatar-gen-left">
                <div class="np-avatar-gen-toolbar">
                    <div class="np-avatar-gen-dims">${dimHtml}</div>
                    <div class="np-avatar-gen-dim">
                        <span>构图</span>
                        <div class="np-when-chips">${framingHtml}</div>
                        <button type="button" class="btn-secondary" data-act="refill" style="margin-left:auto;padding:2px 8px;font-size:11px;">↺ 按角色词重填</button>
                    </div>
                </div>
                <div class="form-group form-stacked">
                    <label>正向提示词 (Positive Prompt)</label>
                    <textarea rows="5" data-el="prompt" placeholder="角色英文 tag 与构图词…">${escapeHtml(initialPrompts.prompt)}</textarea>
                </div>
                <div class="form-group form-stacked">
                    <label>负面提示词 (Negative / UC)</label>
                    <textarea rows="2" data-el="negative" placeholder="可选负面词…">${escapeHtml(initialPrompts.negative)}</textarea>
                </div>
                <div class="np-avatar-gen-opts">
                    <div class="form-group form-stacked">
                        <label>画风预设</label>
                        <select data-el="preset">${presetOpts}</select>
                    </div>
                    <div class="form-group form-stacked">
                        <label>生成尺寸</label>
                        <select data-el="size">${sizeOpts}</select>
                    </div>
                    <div class="form-group form-stacked">
                        <label>Seed (可选)</label>
                        <input type="number" min="0" step="1" data-el="seed" placeholder="留空随机" />
                    </div>
                </div>
                <div class="form-group" style="margin:2px 0 4px;">
                    <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;">
                        <input type="checkbox" data-el="transparent-bg"${transparentBg ? ' checked' : ''} />
                        <span>透明底（仅 NAI V5 生效，非 V5 自动忽略）</span>
                    </label>
                </div>
                <div class="np-avatar-gen-run-bar">
                    <span class="np-avatar-gen-status" data-el="status"></span>
                    <div class="np-avatar-gen-run-actions">
                        <button type="button" class="btn-secondary" data-act="abort" style="display:none;">停止</button>
                        <button type="button" class="btn-primary" data-act="generate">🎨 开始生成</button>
                    </div>
                </div>
            </div>
            <div class="np-avatar-gen-right">
                <div class="np-avatar-gen-preview" data-el="preview">
                    <div class="np-avatar-gen-placeholder">点击左侧「开始生成」预览角色头像，满意后再存入头像库。</div>
                </div>
                <div class="np-avatar-gen-cands" data-el="cands" style="display:none;"></div>
                <div class="np-avatar-gen-meta" data-el="meta"></div>
                <details class="np-avatar-gen-debug" data-el="debug" style="display:none;">
                    <summary>查看最终发送给 NAI 的完整提示词</summary>
                    <pre data-el="debug-pre"></pre>
                </details>
            </div>
        </div>
        <div class="np-field-dialog-foot">
            <div class="np-field-dialog-foot-left">
                <span style="font-size:12px;color:var(--text-muted,#6b7280);" data-el="save-hint">未生成结果时不会写入图片目录</span>
            </div>
            <div class="np-field-dialog-foot-right">
                <button type="button" class="btn-secondary" data-act="close">关闭</button>
                <button type="button" class="btn-secondary" data-act="save-only" disabled>存入头像库（不切换）</button>
                <button type="button" class="btn-primary" data-act="save-active" disabled>💾 存入头像库并设为当前</button>
            </div>
        </div>
    `;

    const promptEl = dialog.querySelector('[data-el="prompt"]');
    const negEl = dialog.querySelector('[data-el="negative"]');
    const presetEl = dialog.querySelector('[data-el="preset"]');
    if (!isPromptLibraryLoaded() && presetEl) {
        promptLibraryReady().then(() => {
            const curVal = presetEl.value || FOLLOW_DEFAULT_PRESET;
            const prev = curVal !== FOLLOW_DEFAULT_PRESET ? curVal : savedPresetVal;
            const list = listAvailablePresets();
            presetEl.innerHTML = [
                `<option value="${FOLLOW_DEFAULT_PRESET}">跟随全局默认预设</option>`,
                `<option value="${NO_PRESET}">不使用画风预设</option>`,
                ...list.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}${p.available === false ? ' (不可用)' : ''}</option>`),
            ].join('');
            presetEl.value = Array.from(presetEl.options).some(o => o.value === prev) ? prev : FOLLOW_DEFAULT_PRESET;
        }).catch(() => {});
    }
    const sizeEl = dialog.querySelector('[data-el="size"]');
    const seedEl = dialog.querySelector('[data-el="seed"]');
    const transparentBgEl = dialog.querySelector('[data-el="transparent-bg"]');
    const statusEl = dialog.querySelector('[data-el="status"]');
    const previewEl = dialog.querySelector('[data-el="preview"]');
    const candsEl = dialog.querySelector('[data-el="cands"]');
    const metaEl = dialog.querySelector('[data-el="meta"]');
    const debugEl = dialog.querySelector('[data-el="debug"]');
    const debugPreEl = dialog.querySelector('[data-el="debug-pre"]');
    const saveHintEl = dialog.querySelector('[data-el="save-hint"]');
    const genBtn = dialog.querySelector('[data-act="generate"]');
    const abortBtn = dialog.querySelector('[data-act="abort"]');
    const saveOnlyBtn = dialog.querySelector('[data-act="save-only"]');
    const saveActiveBtn = dialog.querySelector('[data-act="save-active"]');

    const setStatus = (text, kind = 'info') => {
        if (!statusEl) return;
        statusEl.textContent = text || '';
        statusEl.className = `np-avatar-gen-status is-${kind}`;
    };

    const setRunning = (running) => {
        if (genBtn) {
            genBtn.disabled = running;
            genBtn.textContent = running ? '生成中…' : '🎨 开始生成';
        }
        if (abortBtn) {
            abortBtn.style.display = running ? '' : 'none';
        }
    };

    const syncPromptsFromDims = () => {
        const next = buildPromptsFromCharacter();
        if (promptEl) promptEl.value = next.prompt;
        if (negEl) negEl.value = next.negative;
    };

    const openCandidateLightbox = (startIdx) => {
        if (!candidates.length) return;
        let curIdx = Math.max(0, Math.min(candidates.length - 1, Number(startIdx) || 0));
        if (!candidates[curIdx]?.dataUrl) return;

        doc.querySelector('dialog.np-avatar-lightbox')?.remove();
        const lb = doc.createElement('dialog');
        lb.className = 'np-field-dialog np-avatar-lightbox';
        lb.innerHTML = `
            <div class="np-field-dialog-head">
                <h3 data-el="lb-title"></h3>
                <button type="button" class="header-close-btn" data-act="lb-close" title="关闭">✕</button>
            </div>
            <div class="np-field-dialog-body np-avatar-lightbox-body">
                <img data-el="lb-img" alt="大图预览" />
            </div>
            <div class="np-field-dialog-foot">
                <div class="np-field-dialog-foot-left">
                    <span class="np-avatar-gen-meta" data-el="lb-meta"></span>
                </div>
                <div class="np-field-dialog-foot-right">
                    ${candidates.length > 1 ? '<button type="button" class="btn-secondary" data-act="lb-prev">← 上一张</button><button type="button" class="btn-secondary" data-act="lb-next">下一张 →</button>' : ''}
                    <button type="button" class="btn-secondary" data-act="lb-close">关闭</button>
                </div>
            </div>
        `;

        const titleEl = lb.querySelector('[data-el="lb-title"]');
        const imgEl = lb.querySelector('[data-el="lb-img"]');
        const lbMetaEl = lb.querySelector('[data-el="lb-meta"]');
        const prevBtn = lb.querySelector('[data-act="lb-prev"]');
        const nextBtn = lb.querySelector('[data-act="lb-next"]');

        const renderLb = () => {
            const c = candidates[curIdx];
            if (!c) return;
            if (titleEl) {
                titleEl.textContent = candidates.length > 1
                    ? `大图预览（${curIdx + 1} / ${candidates.length}）`
                    : '大图预览';
            }
            if (imgEl) imgEl.src = c.dataUrl;
            if (lbMetaEl) lbMetaEl.textContent = `Seed: ${c.seed} · ${c.width}×${c.height}`;
            if (prevBtn) prevBtn.disabled = curIdx <= 0;
            if (nextBtn) nextBtn.disabled = curIdx >= candidates.length - 1;
        };

        const stepLb = (delta) => {
            const next = curIdx + delta;
            if (next < 0 || next >= candidates.length) return;
            curIdx = next;
            renderLb();
        };

        const onKeyDown = (e) => {
            if (e.key === 'ArrowLeft') stepLb(-1);
            else if (e.key === 'ArrowRight') stepLb(1);
        };

        prevBtn?.addEventListener('click', () => stepLb(-1));
        nextBtn?.addEventListener('click', () => stepLb(1));
        lb.querySelectorAll('[data-act="lb-close"]').forEach(btn => {
            btn.addEventListener('click', () => {
                try { if (lb.open) lb.close(); } catch { /* 忽略 */ }
            });
        });
        lb.addEventListener('click', (e) => {
            if (e.target === lb) {
                try { if (lb.open) lb.close(); } catch { /* 忽略 */ }
            }
        });
        lb.addEventListener('close', () => {
            doc.removeEventListener('keydown', onKeyDown);
            lb.remove();
        });

        doc.body.appendChild(lb);
        doc.addEventListener('keydown', onKeyDown);
        renderLb();
        lb.showModal();
    };

    const renderPreview = () => {
        const cand = activeCandIdx >= 0 ? candidates[activeCandIdx] : null;
        if (!cand) {
            previewEl.innerHTML = '<div class="np-avatar-gen-placeholder">点击左侧「开始生成」预览角色头像，满意后再存入头像库。</div>';
            candsEl.style.display = 'none';
            metaEl.textContent = '';
            debugEl.style.display = 'none';
            saveOnlyBtn.disabled = true;
            saveActiveBtn.disabled = true;
            saveHintEl.textContent = '未生成结果时不会写入图片目录';
            return;
        }

        previewEl.innerHTML = `<img src="${cand.dataUrl}" alt="生成预览" title="点击查看大图" />`;
        previewEl.querySelector('img')?.addEventListener('click', () => openCandidateLightbox(activeCandIdx));
        const presetLabel = cand.presetInfo?.status === 'ok'
            ? cand.presetInfo.name
            : (cand.presetInfo?.missing ? `${cand.presetInfo.name}（失联，已忽略）` : '无');
        metaEl.textContent = [
            `Seed: ${cand.seed}`,
            `${cand.width}×${cand.height}`,
            `${cand.durationMs}ms`,
            `画风: ${presetLabel}`,
            cand.savedPath ? '已入库' : '未保存',
        ].join(' · ');
        debugEl.style.display = '';
        debugPreEl.textContent = `Positive:\n${cand.resolvedPrompt || '(空)'}\n\nNegative:\n${cand.resolvedNegative || '(空)'}`;

        saveOnlyBtn.disabled = false;
        saveActiveBtn.disabled = false;
        saveOnlyBtn.textContent = cand.savedPath ? '已存入（保持其他当前头像）' : '存入头像库（不切换）';
        saveActiveBtn.textContent = cand.savedPath ? '✓ 已入库 / 设为当前头像' : '💾 存入头像库并设为当前';
        saveHintEl.textContent = cand.savedPath ? `已保存至 ${cand.savedPath}` : `共生成 ${candidates.length} 张候选图，选中当前图入库`;

        if (candidates.length > 1) {
            candsEl.style.display = 'flex';
            candsEl.innerHTML = candidates.map((c, idx) => (
                `<button type="button" class="np-avatar-gen-cand${idx === activeCandIdx ? ' active' : ''}" data-cand-idx="${idx}" title="第 ${idx + 1} 张 (${c.seed})">`
                + `<img src="${c.dataUrl}" alt="" />`
                + `${c.savedPath ? '<span class="np-avatar-gen-cand-badge">✓</span>' : ''}`
                + `</button>`
            )).join('');
            candsEl.querySelectorAll('[data-cand-idx]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    activeCandIdx = Number(btn.getAttribute('data-cand-idx'));
                    renderPreview();
                });
            });
        } else {
            candsEl.style.display = 'none';
        }
    };

    const forceCloseDialog = () => {
        if (activeController) {
            activeController.abort();
            activeController = null;
        }
        try {
            if (dialog.open) dialog.close();
        } catch { /* 忽略 */ }
        dialog.remove();
    };

    const requestCloseDialog = async () => {
        if (!activeController) {
            forceCloseDialog();
            return;
        }
        const ok = await confirmWithDialog(doc, {
            title: '正在生成头像',
            message: '头像正在生成中，关闭将中断本次请求并丢弃未保存结果。',
            hint: '若请求已送达 NAI 服务器，中途取消仍可能消耗本次生成点数。',
            confirmText: '中断并关闭',
            cancelText: '继续等待',
        });
        if (ok) {
            forceCloseDialog();
        }
    };

    const persistPrefs = () => {
        saveAvatarGenPrefs({
            dims: { ...dims },
            framingId: selectedFramingId,
            presetVal: presetEl?.value || savedPresetVal,
            sizeVal: sizeEl?.value || initialSizeVal,
            transparentBg,
        });
    };

    dialog.querySelectorAll('[data-dim]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const dim = btn.getAttribute('data-dim');
            const val = btn.getAttribute('data-val');
            if (!dim || !val) return;
            dims[dim] = val;
            dialog.querySelectorAll(`[data-dim="${dim}"]`).forEach((b) => {
                b.classList.toggle('active', b.getAttribute('data-val') === val);
            });
            persistPrefs();
            syncPromptsFromDims();
        });
    });

    dialog.querySelectorAll('[data-framing]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const fid = btn.getAttribute('data-framing');
            if (!fid) return;
            selectedFramingId = fid;
            dialog.querySelectorAll('[data-framing]').forEach((b) => {
                b.classList.toggle('active', b.getAttribute('data-framing') === fid);
            });
            persistPrefs();
            syncPromptsFromDims();
        });
    });

    presetEl?.addEventListener('change', persistPrefs);
    sizeEl?.addEventListener('change', persistPrefs);
    transparentBgEl?.addEventListener('change', () => {
        transparentBg = Boolean(transparentBgEl.checked);
        persistPrefs();
        if (transparentBg && isCurrentModelV5() && promptEl) {
            promptEl.value = stripSimpleBgTags(promptEl.value);
        }
    });

    dialog.querySelector('[data-act="refill"]')?.addEventListener('click', syncPromptsFromDims);

    abortBtn?.addEventListener('click', () => {
        if (activeController) activeController.abort();
    });

    genBtn?.addEventListener('click', async () => {
        if (activeController) return;
        const prompt = String(promptEl?.value || '').trim();
        const negative = String(negEl?.value || '').trim();
        if (!prompt) {
            showToast(doc, '请先填写正向提示词', 'warning');
            promptEl?.focus();
            return;
        }

        const imageConfig = configManager.getImageConfig();
        if (imageConfig?.nai?.mode !== 'st' && !String(imageConfig?.nai?.apiKey || '').trim()) {
            setStatus('请先在「文生图参数与预设」中填写 NAI API Token', 'error');
            return;
        }

        const seedRaw = String(seedEl?.value || '').trim();
        let seed;
        if (seedRaw !== '') {
            const parsed = Number(seedRaw);
            if (!Number.isInteger(parsed) || parsed < 0) {
                setStatus('Seed 必须是非负整数或留空', 'error');
                return;
            }
            seed = parsed;
        }

        const rawPresetVal = presetEl?.value || FOLLOW_DEFAULT_PRESET;
        const presetId = rawPresetVal === FOLLOW_DEFAULT_PRESET
            ? undefined
            : (rawPresetVal === NO_PRESET ? null : rawPresetVal);
        const size = (sizeEl?.value || '').trim() || defaultSizeVal;

        const controller = new AbortController();
        activeController = controller;
        setRunning(true);
        setStatus('正在请求 NAI 生成头像…', 'loading');

        try {
            const generated = await generateImage(
                { prompt, negative, size, presetId, seed, transparentBg },
                {
                    imageConfig,
                    signal: controller.signal,
                    recordMeta: {
                        source: 'avatar',
                        sourceLabel: `角色头像 · ${character?.name || '未命名'}`,
                    },
                },
            );
            const fmt = generated.format || 'png';
            const dataUrl = `data:image/${fmt};base64,${generated.base64}`;
            candidates.push({
                ...generated,
                dataUrl,
                savedPath: '',
            });
            activeCandIdx = candidates.length - 1;
            setStatus('生成完成，可继续微调生成或点击右下角存入头像库', 'ok');
            renderPreview();
        } catch (err) {
            if (err?.name === 'AbortError') {
                setStatus('已取消生成', 'warning');
            } else {
                const msg = err?.message || String(err);
                setStatus(`生成失败：${msg}`, 'error');
                errorLog('[CharacterAvatarGenerator]', err);
            }
        } finally {
            activeController = null;
            setRunning(false);
        }
    });

    const handleSaveCandidate = async (setAsActive) => {
        const cand = activeCandIdx >= 0 ? candidates[activeCandIdx] : null;
        if (!cand) return;

        saveOnlyBtn.disabled = true;
        saveActiveBtn.disabled = true;
        try {
            if (!cand.savedPath) {
                setStatus('正在保存到角色图片目录…', 'loading');
                const uploaded = await uploadImage({
                    image: cand.base64,
                    format: cand.format || 'png',
                    imageId: generateImageId('char_avatar'),
                    folder: IMAGE_FOLDERS.images,
                });
                if (!uploaded?.path) {
                    throw new Error('上传返回路径为空');
                }
                cand.savedPath = uploaded.path;
            }
            const presetInfo = cand.presetInfo;
            const presetRef = presetInfo && (presetInfo.status === 'ok' || presetInfo.status === 'missing')
                ? String(presetInfo.id || presetInfo.name || '').trim()
                : '__none__';
            await onSaveAvatar?.({ path: cand.savedPath, setAsActive, presetId: presetRef });
            renderPreview();
            setStatus(setAsActive ? '已存入头像库并设为当前头像' : '已存入头像库', 'ok');
        } catch (err) {
            const msg = err?.message || String(err);
            setStatus(`保存头像失败：${msg}`, 'error');
            showToast(doc, `保存头像失败：${msg}`, 'error');
            saveOnlyBtn.disabled = false;
            saveActiveBtn.disabled = false;
        }
    };

    saveOnlyBtn?.addEventListener('click', () => handleSaveCandidate(false));
    saveActiveBtn?.addEventListener('click', () => handleSaveCandidate(true));

    dialog.querySelectorAll('[data-act="close"]').forEach((btn) => {
        btn.addEventListener('click', () => { requestCloseDialog(); });
    });
    dialog.addEventListener('click', (e) => {
        if (e.target !== dialog) return;
        if (activeController) {
            showToast(doc, '正在生成头像中，请等待完成或点击「停止」', 'info');
            return;
        }
        forceCloseDialog();
    });
    dialog.addEventListener('cancel', (e) => {
        if (activeController) {
            e.preventDefault();
            requestCloseDialog();
        }
    });

    doc.body.appendChild(dialog);
    dialog.showModal();
}
