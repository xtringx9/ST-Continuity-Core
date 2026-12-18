// src/ui/imageSlotEditorModal.js
// 图形化槽位编辑弹窗（基于 SillyTavern 原生 Popup）：编辑定位、场景词、负面、画幅、预设、角色站位与词条（按 M3 三维度/角色库结构留口）。

import { chat } from '../../../../../../script.js';
import { Popup, POPUP_TYPE, POPUP_RESULT } from '../../../../../popup.js';
import configManager, { extensionFolderPath } from '../singleton/configManager.js';
import { NAI_SIZE_PRESETS, parseImageSize } from '../config/imageConfigTemplate.js';
import { listAvailablePresets, resolvePreset } from '../services/image/presetResolver.js';
import { PRESET_NONE_SENTINEL, normalizeSlot, normalizeImagePlan } from '../services/image/imagePlanModel.js';
import { extractDomParagraphs, splitPlainTextToParagraphs } from '../services/image/paragraphAnchor.js';
import { parseImagePlanText, formatImagePlanSummary } from '../services/image/imagePlanParser.js';
import { getOuterSwipeId, getActiveImagePlan, saveImagePlan, readImagePlanVersion, updateSlotInPlan, removeSlotFromPlan } from '../services/image/imagePlanStore.js';
import { assembleSlotPrompt, generateSlotImage, deletePlanDiskImages } from '../services/image/slotImageService.js';
import { ensureHostUiCss } from '../shared/hostUiStyle.js';
import { showToast } from '../shared/Toast.js';

const INLINE_IMAGE_CSS_ID = 'ccore-inline-image-css';
const GRID_COLS = ['A', 'B', 'C', 'D', 'E'];
const GRID_ROWS = [1, 2, 3, 4, 5];

export function ensureInlineImageCss() {
    ensureHostUiCss();
    if (typeof document === 'undefined') return;
    if (document.getElementById(INLINE_IMAGE_CSS_ID)) return;
    const link = document.createElement('link');
    link.id = INLINE_IMAGE_CSS_ID;
    link.rel = 'stylesheet';
    link.href = `${extensionFolderPath}/assets/css/inline-image-cards.css`;
    document.head.appendChild(link);
}

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getParagraphsForMessage(mesId) {
    if (typeof document !== 'undefined') {
        const mesTextEl = document.querySelector(`#chat .mes[mesid="${CSS.escape(String(mesId))}"] .mes_text`);
        if (mesTextEl) {
            const domParas = extractDomParagraphs(mesTextEl);
            if (domParas.length > 0) return domParas;
        }
    }
    const rawText = chat?.[mesId]?.extra?.display_text || chat?.[mesId]?.mes || '';
    return splitPlainTextToParagraphs(rawText);
}

function closeNativePopup(popup) {
    if (!popup) return;
    if (typeof popup.complete === 'function') {
        popup.complete(POPUP_RESULT.CANCELLED);
        return;
    }
    popup.dlg?.querySelector('.popup-button-cancel')?.click();
}

/**
 * 打开配图槽位图形化编辑弹窗（复用 ST 原生 Popup 居中适配桌面与窄屏）
 * @param {Object} params
 * @param {number} params.mesId
 * @param {number|string} params.outerSwipeId
 * @param {number|string} params.planSwipeId
 * @param {string} params.slotId
 */
export function openImageSlotEditor({ mesId, outerSwipeId, planSwipeId, slotId }) {
    ensureInlineImageCss();
    const plan = readImagePlanVersion(mesId, outerSwipeId, planSwipeId);
    const sourceSlot = plan?.slots?.find(s => s && s.slotId === slotId);
    if (!sourceSlot) {
        showToast(`未找到槽位 ${slotId}`, 'error');
        return;
    }

    const imgCfg = configManager.getImageConfig();
    const defaultSize = imgCfg?.nai?.defaultSize || '832x1216';
    const draft = normalizeSlot(JSON.parse(JSON.stringify(sourceSlot)), { defaultSize });
    const paragraphs = getParagraphsForMessage(mesId);
    const presets = listAvailablePresets();

    const root = document.createElement('div');
    root.className = 'ccore-slot-popup-root';

    const knownSize = NAI_SIZE_PRESETS.some(s => s.value === draft.prompt.size);

    root.innerHTML = `
        <div class="ccore-slot-popup-head">
            <h3>编辑配图槽位 #${escapeHtml(String(mesId))} · ${escapeHtml(slotId)}</h3>
            <div class="ccore-slot-popup-quick">
                <button type="button" class="menu_button interactable" data-act="save-generate" title="保存设置并立即重新生图">🎨 保存并重绘</button>
                <button type="button" class="menu_button interactable ccore-slot-btn-danger" data-act="delete-slot" title="删除此配图槽位">🗑 删除槽位</button>
            </div>
        </div>
        <div class="ccore-slot-section">
            <div class="ccore-slot-section-title"><span>段落定位</span></div>
            <div class="ccore-slot-grid-2">
                <div class="ccore-slot-field">
                    <label>插入位置</label>
                    <select data-field="at">
                        <option value="after"${draft.anchor.at !== 'before' ? ' selected' : ''}>段落之后</option>
                        <option value="before"${draft.anchor.at === 'before' ? ' selected' : ''}>段落之前</option>
                    </select>
                </div>
                <div class="ccore-slot-field">
                    <label>选择段落（兜底索引）</label>
                    <select data-field="para"></select>
                </div>
                <div class="ccore-slot-field">
                    <label>原文定位片段 (quote)</label>
                    <input type="text" data-field="quote" value="${escapeHtml(draft.anchor.quote)}" placeholder="留空则按所选段落索引定位" />
                </div>
                <div class="ccore-slot-field">
                    <label>同名片段序号 (occurrence, 从0起)</label>
                    <input type="number" data-field="occurrence" min="0" step="1" value="${escapeHtml(String(draft.anchor.occurrence ?? 0))}" />
                </div>
            </div>
        </div>

        <div class="ccore-slot-section">
            <div class="ccore-slot-section-title"><span>场景画面与出图参数</span></div>
            <div class="ccore-slot-grid-2">
                <div class="ccore-slot-field">
                    <label>画幅尺寸</label>
                    <select data-field="size-select"></select>
                </div>
                <div class="ccore-slot-field" data-wrap="size-custom" style="${knownSize ? 'display:none;' : ''}">
                    <label>自定义宽高 (64倍数)</label>
                    <input type="text" data-field="size-custom" value="${escapeHtml(knownSize ? '' : draft.prompt.size)}" placeholder="如 896x1152" />
                </div>
                <div class="ccore-slot-field ${knownSize ? '' : 'full'}">
                    <label>画风预设</label>
                    <select data-field="preset"></select>
                </div>
                <div class="ccore-slot-warn full" data-el="preset-warn" style="display:none;"></div>
                <div class="ccore-slot-field full">
                    <label>场景正向提示词 (scene tags)</label>
                    <textarea rows="3" data-field="scene" placeholder="1girl, 1boy, sunlight, ruins, mid shot">${escapeHtml(draft.prompt.scene)}</textarea>
                </div>
                <div class="ccore-slot-field full">
                    <label>场景额外负面 (neg)</label>
                    <textarea rows="2" data-field="neg" placeholder="与画风预设通用负面合并；可留空">${escapeHtml(draft.prompt.neg)}</textarea>
                </div>
            </div>
        </div>

        <div class="ccore-slot-section">
            <div class="ccore-slot-section-title">
                <span>入镜角色 (${draft.prompt.characters.length})</span>
                <button type="button" class="menu_button interactable" data-act="add-char">+ 添加角色</button>
            </div>
            <div data-el="char-list" style="display:flex;flex-direction:column;gap:8px;"></div>
        </div>

        <details class="ccore-slot-section ccore-slot-preview">
            <summary style="cursor:pointer;font-size:12px;font-weight:600;">查看最终组装提示词预览</summary>
            <pre data-el="preview-pre"></pre>
        </details>
    `;

    const $q = (sel) => root.querySelector(sel);

    // 填充段落下拉
    const paraSel = $q('[data-field="para"]');
    if (paragraphs.length === 0) {
        const opt = document.createElement('option');
        opt.value = '0';
        opt.textContent = '（当前消息暂无段落，默认末尾）';
        paraSel.appendChild(opt);
    } else {
        paragraphs.forEach((p, idx) => {
            const opt = document.createElement('option');
            opt.value = String(idx);
            const snippet = p.text.replace(/\s+/g, ' ').slice(0, 34);
            opt.textContent = `#${idx + 1}：${snippet}${p.text.length > 34 ? '…' : ''}`;
            paraSel.appendChild(opt);
        });
    }
    const clampedPara = paragraphs.length > 0
        ? Math.max(0, Math.min(draft.anchor.para, paragraphs.length - 1))
        : 0;
    paraSel.value = String(clampedPara);
    draft.anchor.para = clampedPara;

    // 填充尺寸下拉
    const sizeSel = $q('[data-field="size-select"]');
    for (const s of NAI_SIZE_PRESETS) {
        const opt = document.createElement('option');
        opt.value = s.value;
        opt.textContent = s.label;
        sizeSel.appendChild(opt);
    }
    const customSizeOpt = document.createElement('option');
    customSizeOpt.value = '__CUSTOM__';
    customSizeOpt.textContent = '自定义尺寸…';
    sizeSel.appendChild(customSizeOpt);
    sizeSel.value = knownSize ? draft.prompt.size : '__CUSTOM__';

    // 填充预设下拉
    const presetSel = $q('[data-field="preset"]');
    const presetWarnEl = $q('[data-el="preset-warn"]');
    const presetOptions = [
        { value: '', label: '跟随默认画风预设' },
        { value: PRESET_NONE_SENTINEL, label: '不使用画风预设' },
    ];
    for (const p of presets) {
        presetOptions.push({
            value: p.id,
            label: p.available ? p.name : `${p.name}（外部已缺失）`,
        });
    }
    for (const optCfg of presetOptions) {
        const opt = document.createElement('option');
        opt.value = optCfg.value;
        opt.textContent = optCfg.label;
        presetSel.appendChild(opt);
    }

    if (draft.prompt.presetId && draft.prompt.presetId !== PRESET_NONE_SENTINEL) {
        const matched = presets.find(p => p.id === draft.prompt.presetId || p.name === draft.prompt.presetId);
        if (matched) {
            draft.prompt.presetId = matched.id;
        } else {
            const ghost = document.createElement('option');
            ghost.value = draft.prompt.presetId;
            ghost.textContent = `${draft.prompt.presetId}（已失联）`;
            presetSel.appendChild(ghost);
        }
    }
    presetSel.value = draft.prompt.presetId || '';

    const syncPresetWarning = () => {
        const val = presetSel.value;
        if (!val || val === PRESET_NONE_SENTINEL) {
            presetWarnEl.style.display = 'none';
            presetWarnEl.textContent = '';
            return;
        }
        const info = resolvePreset(val, { fallbackToDefault: false });
        if (info.missing) {
            presetWarnEl.textContent = `⚠ ${info.reason}`;
            presetWarnEl.style.display = '';
        } else {
            presetWarnEl.style.display = 'none';
            presetWarnEl.textContent = '';
        }
    };

    const syncDraftFromTopFields = () => {
        draft.anchor.at = $q('[data-field="at"]').value === 'before' ? 'before' : 'after';
        draft.anchor.para = Math.max(0, Math.trunc(Number(paraSel.value) || 0));
        draft.anchor.quote = String($q('[data-field="quote"]').value || '').trim();
        const occVal = Number($q('[data-field="occurrence"]').value);
        draft.anchor.occurrence = Number.isInteger(occVal) && occVal >= 0 ? occVal : 0;

        const rawSize = sizeSel.value === '__CUSTOM__'
            ? ($q('[data-field="size-custom"]').value || defaultSize)
            : sizeSel.value;
        const dims = parseImageSize(rawSize, parseImageSize(defaultSize));
        draft.prompt.size = `${dims.width}x${dims.height}`;

        draft.prompt.presetId = presetSel.value || '';
        draft.prompt.scene = String($q('[data-field="scene"]').value || '').trim();
        draft.prompt.neg = String($q('[data-field="neg"]').value || '').trim();
    };

    const refreshPreview = () => {
        syncDraftFromTopFields();
        syncPresetWarning();
        const { preview } = assembleSlotPrompt(draft);
        const lines = [
            `画幅: ${preview.size} | 预设: ${preview.presetName}`,
            `正向: ${preview.positive || '(空)'}`,
            `负面: ${preview.negative || '(空)'}`,
        ];
        if (preview.presetWarning) {
            lines.unshift(`⚠ ${preview.presetWarning}`);
        }
        if (preview.characters.length > 0) {
            preview.characters.forEach((c, i) => {
                lines.push(`角色${i + 1} [${c.pos}${c.refName ? ` · ${c.refName}` : ''}]: ${c.prompt || '(空)'}`);
                if (c.uc) lines.push(`  └ UC: ${c.uc}`);
            });
        }
        $q('[data-el="preview-pre"]').textContent = lines.join('\n');
    };

    const renderCharList = () => {
        const titleSpan = root.querySelector('.ccore-slot-section-title span');
        // 定位入镜角色 section 标题
        const charTitle = $q('[data-act="add-char"]')?.closest('.ccore-slot-section-title')?.querySelector('span');
        if (charTitle) {
            charTitle.textContent = `入镜角色 (${draft.prompt.characters.length})`;
        } else if (titleSpan?.textContent?.startsWith('入镜角色')) {
            titleSpan.textContent = `入镜角色 (${draft.prompt.characters.length})`;
        }
        const container = $q('[data-el="char-list"]');
        container.innerHTML = '';

        if (draft.prompt.characters.length === 0) {
            const empty = document.createElement('div');
            empty.style.cssText = 'font-size:11px;opacity:0.65;padding:4px 0;';
            empty.textContent = '当前为纯场景/未添加独立角色（可点击右上角「+ 添加角色」）。';
            container.appendChild(empty);
            refreshPreview();
            return;
        }

        draft.prompt.characters.forEach((ch, idx) => {
            const card = document.createElement('div');
            card.className = 'ccore-slot-char-card';

            const refInfo = ch.ref
                ? `<span class="ccore-slot-ref-pill" title="M3 角色库绑定将在后续阶段启用联动">🔗 ${escapeHtml(ch.ref.name || ch.ref.charId)} · ${escapeHtml(ch.ref.view)}/${escapeHtml(ch.ref.upper)}/${escapeHtml(ch.ref.lower)} <button type="button" data-char-act="unlink-ref" style="background:none;border:none;color:inherit;cursor:pointer;padding:0 2px;" title="解除引用保留普通标签">×</button></span>`
                : '';

            let gridHtml = '';
            for (const row of GRID_ROWS) {
                for (const col of GRID_COLS) {
                    const code = `${col}${row}`;
                    const active = String(ch.pos || '').toUpperCase() === code;
                    gridHtml += `<button type="button" class="ccore-pos-cell${active ? ' active' : ''}" data-grid-pos="${code}">${code}</button>`;
                }
            }

            card.innerHTML = `
                <div class="ccore-slot-char-head">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <strong>角色 ${idx + 1}</strong>
                        ${refInfo}
                    </div>
                    <button type="button" class="menu_button interactable ccore-slot-btn-danger" data-char-act="remove">移除</button>
                </div>
                <div class="ccore-slot-char-m3-mount" data-char-index="${idx}"></div>
                <div class="ccore-slot-char-layout">
                    <div class="ccore-pos-picker">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;">
                            <span style="font-size:11px;opacity:0.8;">站位</span>
                            <button type="button" class="menu_button interactable" data-char-act="clear-pos" style="padding:1px 5px;font-size:10px;">自动</button>
                        </div>
                        <div class="ccore-pos-grid">${gridHtml}</div>
                        <input type="text" data-char-field="pos" value="${escapeHtml(ch.pos || '')}" placeholder="自动或 x,y" style="width:118px;font-size:11px;padding:3px 6px;border-radius:4px;border:1px solid var(--SmartThemeBorderColor,rgba(128,128,128,0.38));background:rgba(0,0,0,0.22);color:inherit;" />
                    </div>
                    <div class="ccore-slot-char-fields">
                        <div class="ccore-slot-field">
                            <label>角色正向提示词 (tags)</label>
                            <textarea rows="2" data-char-field="tags" placeholder="1girl, silver hair, standing">${escapeHtml(ch.tags || '')}</textarea>
                        </div>
                        <div class="ccore-slot-field">
                            <label>角色额外负面 (uc)</label>
                            <input type="text" data-char-field="uc" value="${escapeHtml(ch.uc || '')}" placeholder="fused bodies, background characters" />
                        </div>
                    </div>
                </div>
            `;

            card.querySelector('[data-char-act="remove"]').addEventListener('click', () => {
                draft.prompt.characters.splice(idx, 1);
                renderCharList();
            });

            const unlinkBtn = card.querySelector('[data-char-act="unlink-ref"]');
            if (unlinkBtn) {
                unlinkBtn.addEventListener('click', () => {
                    ch.ref = null;
                    renderCharList();
                });
            }

            const posInput = card.querySelector('[data-char-field="pos"]');
            const syncGridActive = (val) => {
                const upper = String(val || '').trim().toUpperCase();
                card.querySelectorAll('.ccore-pos-cell').forEach(btn => {
                    btn.classList.toggle('active', btn.getAttribute('data-grid-pos') === upper);
                });
            };

            card.querySelectorAll('.ccore-pos-cell').forEach(btn => {
                btn.addEventListener('click', () => {
                    const code = btn.getAttribute('data-grid-pos') || '';
                    ch.pos = ch.pos === code ? '' : code;
                    posInput.value = ch.pos;
                    syncGridActive(ch.pos);
                    refreshPreview();
                });
            });

            card.querySelector('[data-char-act="clear-pos"]').addEventListener('click', () => {
                ch.pos = '';
                posInput.value = '';
                syncGridActive('');
                refreshPreview();
            });

            posInput.addEventListener('input', () => {
                ch.pos = posInput.value.trim();
                syncGridActive(ch.pos);
                refreshPreview();
            });

            card.querySelector('[data-char-field="tags"]').addEventListener('input', (e) => {
                ch.tags = e.target.value;
                refreshPreview();
            });

            card.querySelector('[data-char-field="uc"]').addEventListener('input', (e) => {
                ch.uc = e.target.value;
                refreshPreview();
            });

            container.appendChild(card);
        });

        refreshPreview();
    };

    // 段落切换时若 quote 为空，辅助回填一段短句
    paraSel.addEventListener('change', () => {
        const idx = Number(paraSel.value) || 0;
        const quoteInput = $q('[data-field="quote"]');
        if (!quoteInput.value.trim() && paragraphs[idx]?.text) {
            quoteInput.value = paragraphs[idx].text.slice(0, 32);
        }
        refreshPreview();
    });

    sizeSel.addEventListener('change', () => {
        const customWrap = $q('[data-wrap="size-custom"]');
        const isCustom = sizeSel.value === '__CUSTOM__';
        customWrap.style.display = isCustom ? '' : 'none';
        presetSel.closest('.ccore-slot-field').classList.toggle('full', !isCustom);
        refreshPreview();
    });

    ['at', 'quote', 'occurrence', 'size-custom', 'preset', 'scene', 'neg'].forEach((field) => {
        const el = $q(`[data-field="${field}"]`);
        if (el) {
            el.addEventListener('input', refreshPreview);
            el.addEventListener('change', refreshPreview);
        }
    });

    $q('[data-act="add-char"]').addEventListener('click', () => {
        draft.prompt.characters.push({ ref: null, pos: '', tags: '', uc: '' });
        renderCharList();
    });

    const persistDraft = () => {
        syncDraftFromTopFields();
        const saved = updateSlotInPlan(mesId, outerSwipeId, planSwipeId, slotId, (slot) => {
            slot.anchor = { ...draft.anchor };
            slot.prompt = {
                ...slot.prompt,
                scene: draft.prompt.scene,
                neg: draft.prompt.neg,
                nl: draft.prompt.nl,
                size: draft.prompt.size,
                presetId: draft.prompt.presetId,
                characters: draft.prompt.characters.map(c => ({
                    ref: c.ref ? { ...c.ref } : null,
                    pos: c.pos,
                    tags: String(c.tags || '').trim(),
                    uc: String(c.uc || '').trim(),
                })),
            };
            return slot;
        });
        if (!saved) {
            showToast('保存槽位失败（方案或槽位可能已不存在）', 'error');
            return false;
        }
        return true;
    };

    renderCharList();

    let handledExternally = false;
    const popup = new Popup(root, POPUP_TYPE.CONFIRM, '', {
        wide: true,
        large: true,
        allowVerticalScrolling: true,
        okButton: '保存',
        cancelButton: '取消',
    });

    $q('[data-act="save-generate"]').addEventListener('click', () => {
        if (!persistDraft()) return;
        handledExternally = true;
        closeNativePopup(popup);
        generateSlotImage(mesId, outerSwipeId, planSwipeId, slotId);
    });

    $q('[data-act="delete-slot"]').addEventListener('click', async () => {
        const latestPlan = readImagePlanVersion(mesId, outerSwipeId, planSwipeId);
        const latestSlot = latestPlan?.slots?.find(s => s && s.slotId === slotId);
        const imgCount = latestSlot?.images?.length || 0;

        const wrap = document.createElement('div');
        wrap.innerHTML = `<p>确定删除配图槽位 <b>${escapeHtml(slotId)}</b> 吗？</p>`;
        let deleteDiskCb = null;
        if (imgCount > 0) {
            const label = document.createElement('label');
            label.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px;margin-top:8px;cursor:pointer;';
            deleteDiskCb = document.createElement('input');
            deleteDiskCb.type = 'checkbox';
            label.append(deleteDiskCb, document.createTextNode(`同时删除磁盘上关联的 ${imgCount} 张图片文件`));
            wrap.appendChild(label);
        }

        const res = await new Popup(wrap, POPUP_TYPE.CONFIRM, '', {
            okButton: '删除槽位',
            cancelButton: '取消',
        }).show();
        if (res !== POPUP_RESULT.AFFIRMATIVE) return;

        if (deleteDiskCb?.checked && latestSlot) {
            await deletePlanDiskImages([latestSlot]);
        }
        const { removed } = removeSlotFromPlan(mesId, outerSwipeId, planSwipeId, slotId);
        if (removed) {
            showToast(`已删除槽位 ${slotId}`, 'success');
            handledExternally = true;
            closeNativePopup(popup);
        } else {
            showToast('删除槽位失败', 'error');
        }
    });

    popup.show().then((res) => {
        if (!handledExternally && res === POPUP_RESULT.AFFIRMATIVE) {
            if (persistDraft()) {
                showToast(`已保存槽位 ${slotId}`, 'success');
            }
        }
    });
}

/**
 * 打开「粘贴/解析配图标签」弹窗（兼容保留接口，基于 ST 原生 Popup 居中适配）
 * @param {number} mesId
 */
export function openImagePlanImportModal(mesId) {
    ensureInlineImageCss();
    const outerSwipeId = getOuterSwipeId(mesId);
    const active = getActiveImagePlan(mesId, outerSwipeId);
    const paragraphs = getParagraphsForMessage(mesId);
    const imgCfg = configManager.getImageConfig();
    const maxSlots = imgCfg?.prompt?.maxSlots || 3;
    const defaultSize = imgCfg?.nai?.defaultSize || '832x1216';

    const buildSampleText = () => {
        const q1 = (paragraphs[0]?.text || '第一段').replace(/\|/g, ' ').slice(0, 20);
        const q2 = (paragraphs[1]?.text || q1).replace(/\|/g, ' ').slice(0, 20);
        return [
            '<image>',
            `[scene|pos:${q1}|at:after|size:${defaultSize}|tags:1girl, solo, upper body, sunlight, soft lighting, detailed background]`,
            '[char|at:C3|tags:1girl, silver hair, blue eyes, gentle smile|uc:extra fingers]',
            '</image>',
            '',
            '<image>',
            `[scene|pos:${q2}|at:after|size:1216x832|preset:none|tags:no humans, scenery, sunset sky, warm light, wide shot]`,
            '</image>',
        ].join('\n');
    };

    const root = document.createElement('div');
    root.className = 'ccore-slot-popup-root';
    root.innerHTML = `
        <div class="ccore-slot-popup-head">
            <h3>粘贴解析配图方案 #${escapeHtml(String(mesId))}</h3>
            <div class="ccore-slot-popup-quick">
                ${active ? '<button type="button" class="menu_button interactable" data-act="save-overwrite">覆盖当前方案</button>' : ''}
            </div>
        </div>
        <div class="ccore-slot-section">
            <div class="ccore-slot-section-title">
                <span>&lt;image&gt;...&lt;/image&gt; 规划文本</span>
                <button type="button" class="menu_button interactable" data-act="fill-sample">填入示例</button>
            </div>
            <div class="ccore-slot-field">
                <textarea rows="8" data-field="raw-plan" placeholder="粘贴包含 <image> 与 [scene|...]/[char|...] 的文本；点击右上角「填入示例」可立即测试">${escapeHtml(active?.plan?.text || '')}</textarea>
            </div>
            <div class="ccore-slot-warn" data-el="parse-warn" style="display:none;"></div>
        </div>
        <div class="ccore-slot-section ccore-slot-preview">
            <div class="ccore-slot-section-title">
                <span data-el="parse-status">解析预览</span>
            </div>
            <pre data-el="parse-preview"></pre>
        </div>
    `;

    const ta = root.querySelector('[data-field="raw-plan"]');
    const statusEl = root.querySelector('[data-el="parse-status"]');
    const warnEl = root.querySelector('[data-el="parse-warn"]');
    const previewEl = root.querySelector('[data-el="parse-preview"]');

    const runParse = () => {
        const rawText = String(ta.value || '');
        const parsed = parseImagePlanText(rawText, {
            paragraphs,
            maxSlots,
            defaultSize,
            resolvePresetId: (nameOrId) => resolvePreset(nameOrId, { fallbackToDefault: false }),
        });

        const msgs = [...(parsed.errors || []), ...(parsed.warnings || [])];
        if (msgs.length > 0) {
            warnEl.textContent = msgs.join('；');
            warnEl.style.display = '';
        } else {
            warnEl.style.display = 'none';
            warnEl.textContent = '';
        }

        statusEl.textContent = `解析预览：${parsed.slots.length} 个槽位`;
        previewEl.textContent = parsed.slots.length > 0
            ? formatImagePlanSummary({ slots: parsed.slots })
            : (parsed.errors[0] || '未解析到有效配图槽位');

        return { rawText, parsed };
    };

    root.querySelector('[data-act="fill-sample"]')?.addEventListener('click', () => {
        ta.value = buildSampleText();
        runParse();
    });
    ta.addEventListener('input', runParse);

    const commitImport = (mode) => {
        const { rawText, parsed } = runParse();
        if (parsed.slots.length === 0) {
            showToast(parsed.errors[0] || '未解析到有效配图槽位', 'error');
            return false;
        }
        const plan = normalizeImagePlan({
            text: rawText,
            source: 'manual',
            createdAt: Date.now(),
            slots: parsed.slots,
        }, { defaultSize });

        const savedSwipe = saveImagePlan(mesId, outerSwipeId, plan, { mode });
        if (savedSwipe < 0) {
            showToast('写入配图方案失败', 'error');
            return false;
        }
        showToast(`已保存 ${plan.slots.length} 个配图槽位`, 'success');
        return true;
    };

    runParse();

    let handledExternally = false;
    const popup = new Popup(root, POPUP_TYPE.CONFIRM, '', {
        wide: true,
        large: true,
        allowVerticalScrolling: true,
        okButton: '保存为新方案',
        cancelButton: '取消',
    });

    root.querySelector('[data-act="save-overwrite"]')?.addEventListener('click', () => {
        if (commitImport('overwrite')) {
            handledExternally = true;
            closeNativePopup(popup);
        }
    });

    popup.show().then((res) => {
        if (!handledExternally && res === POPUP_RESULT.AFFIRMATIVE) {
            commitImport('append');
        }
    });
}
