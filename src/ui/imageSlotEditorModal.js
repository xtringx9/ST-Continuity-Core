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
import { readExtraImagePlanVersion, updateSlotInExtraPlan, removeSlotFromExtraPlan } from '../services/image/extraImageStore.js';
import { generateExtraSlotImage } from '../services/image/extraImageService.js';
import { parseNaiGridPos, buildNaiDirectPayload, buildStNaiPayload } from '../services/image/naiPayload.js';
import { ensureHostUiCss } from '../shared/hostUiStyle.js';
import { IframeDialog, confirmWithDialog } from '../shared/IframeDialog.js';
import { showToast } from '../shared/Toast.js';
import {
    ready as promptLibraryReady,
    isPromptLibraryLoaded,
} from '../singleton/promptLibraryStore.js';
import {
    ready as charStoreReady,
    isImageCharacterStoreLoaded,
    getImageCharacterStore,
    getActiveCharacters,
} from '../singleton/imageCharacterStore.js';
import {
    ready as outfitStoreReady,
    isImageOutfitStoreLoaded,
    getImageOutfitStore,
    getActiveOutfits,
} from '../singleton/imageOutfitStore.js';
import { DIM_OPTIONS, resolveEffectiveCharacter } from '../services/image/imageCharacterModel.js';
import {
    findOutfitInStore,
    computeOutfitFieldStates,
    toggleOutfitFieldInCharRef,
} from '../services/image/imageOutfitModel.js';
import {
    findCharacterInStore,
    computeCharacterFieldStates,
    toggleFieldInCharRef,
} from '../services/image/characterResolverCore.js';
import { resolveCharacterRefForParser, resolveOutfitRefForParser } from '../services/image/characterResolver.js';
import { openSlotAiEditDialog } from './slotAiEditDialog.js';

const INLINE_IMAGE_CSS_ID = 'ccore-inline-image-css';
const INLINE_IMAGE_CSS_VERSION = 5;
const GRID_COLS = ['A', 'B', 'C', 'D', 'E'];
const GRID_ROWS = [1, 2, 3, 4, 5];

export function ensureInlineImageCss(targetDoc = null) {
    ensureHostUiCss(targetDoc);
    const d = targetDoc || (typeof document !== 'undefined' ? document : null);
    if (!d || !d.head) return;
    if (d.getElementById(INLINE_IMAGE_CSS_ID)) return;
    const link = d.createElement('link');
    link.id = INLINE_IMAGE_CSS_ID;
    link.rel = 'stylesheet';
    const baseHref = typeof document !== 'undefined' ? document.baseURI : d.baseURI;
    link.href = new URL(`${extensionFolderPath}/assets/css/inline-image-cards.css?v=${INLINE_IMAGE_CSS_VERSION}`, baseHref).href;
    d.head.appendChild(link);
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
export function openImageSlotEditor({ mesId, outerSwipeId, planSwipeId, slotId, extraTarget = null, hostDoc = null }) {
    const d = hostDoc || document;
    const isIframeMode = Boolean(hostDoc && hostDoc !== document);
    const btnCls = isIframeMode ? 'btn-secondary' : 'menu_button interactable';
    const notify = (msg, kind) => (isIframeMode ? showToast(d, msg, kind) : showToast(msg, kind));

    ensureInlineImageCss(d);
    const isExtra = Boolean(extraTarget && extraTarget.genName && extraTarget.extraVersionId !== undefined && extraTarget.extraVersionId !== null);
    const readTargetPlan = () => (isExtra
        ? readExtraImagePlanVersion(mesId, extraTarget.genName, outerSwipeId, extraTarget.extraVersionId, planSwipeId)
        : readImagePlanVersion(mesId, outerSwipeId, planSwipeId));
    const plan = readTargetPlan();
    const sourceSlot = plan?.slots?.find(s => s && s.slotId === slotId);
    if (!sourceSlot) {
        notify(`未找到槽位 ${slotId}`, 'error');
        return;
    }

    const imgCfg = configManager.getImageConfig();
    const defaultSize = imgCfg?.nai?.defaultSize || '832x1216';
    const draft = normalizeSlot(JSON.parse(JSON.stringify(sourceSlot)), { defaultSize });
    const paragraphs = (isExtra && typeof extraTarget.sourceText === 'string')
        ? splitPlainTextToParagraphs(extraTarget.sourceText)
        : getParagraphsForMessage(mesId);
    let presets = listAvailablePresets();
    let storeLoadTriggered = false;
    let outfitLoadTriggered = false;
    let promptLibLoadTriggered = false;

    const root = d.createElement('div');
    root.className = isIframeMode ? 'ccore-slot-popup-root ccore-slot-iframe-mode' : 'ccore-slot-popup-root';

    const knownSize = NAI_SIZE_PRESETS.some(s => s.value === draft.prompt.size);

    root.innerHTML = `
        <div class="ccore-slot-popup-head">
            <h3>${isExtra ? `编辑番外配图槽位「${escapeHtml(extraTarget.genName)}」· ${escapeHtml(slotId)}` : `编辑配图槽位 #${escapeHtml(String(mesId))} · ${escapeHtml(slotId)}`}</h3>
            <div class="ccore-slot-popup-quick">
                <button type="button" class="${btnCls}" data-act="ai-edit-slot" title="根据要求改写当前槽位提示词">✎ 改写</button>
                <button type="button" class="${btnCls}" data-act="save-generate" title="保存设置并立即重新生图">🎨 保存并重绘</button>
            </div>
        </div>
        <div class="ccore-slot-popup-scroll">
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
                    <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-weight:normal;">
                        <input type="checkbox" data-field="transparent-bg"${draft.prompt.transparentBg ? ' checked' : ''} />
                        <span>透明底（仅 NAI V5 生效，非 V5 自动忽略）</span>
                    </label>
                </div>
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
                <button type="button" class="${btnCls}" data-act="add-char">+ 添加角色</button>
            </div>
            <div data-el="char-list" style="display:flex;flex-direction:column;gap:8px;"></div>
        </div>

        <details class="ccore-slot-section ccore-slot-preview">
            <summary style="cursor:pointer;font-size:12px;font-weight:600;">查看最终组装提示词预览</summary>
            <pre data-el="preview-pre"></pre>
            <details class="ccore-slot-preview" style="margin-top:6px;">
                <summary style="cursor:pointer;font-size:11px;opacity:0.85;">查看实际 NAI 请求体 JSON（发送给生图接口的真实结构）</summary>
                <pre data-el="preview-json-pre"></pre>
            </details>
        </details>

        <details class="ccore-slot-section ccore-slot-anchor-details">
            <summary data-el="anchor-summary" style="cursor:pointer;font-size:12px;font-weight:600;">段落定位</summary>
            <div class="ccore-slot-grid-2" style="margin-top:6px;">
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
        </details>
        </div>
    `;

    const $q = (sel) => root.querySelector(sel);

    // 填充段落下拉
    const paraSel = $q('[data-field="para"]');
    if (paragraphs.length === 0) {
        const opt = d.createElement('option');
        opt.value = '0';
        opt.textContent = '（当前消息暂无段落，默认末尾）';
        paraSel.appendChild(opt);
    } else {
        paragraphs.forEach((p, idx) => {
            const opt = d.createElement('option');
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
        const opt = d.createElement('option');
        opt.value = s.value;
        opt.textContent = s.label;
        sizeSel.appendChild(opt);
    }
    const customSizeOpt = d.createElement('option');
    customSizeOpt.value = '__CUSTOM__';
    customSizeOpt.textContent = '自定义尺寸…';
    sizeSel.appendChild(customSizeOpt);
    sizeSel.value = knownSize ? draft.prompt.size : '__CUSTOM__';

    // 填充预设下拉
    const presetSel = $q('[data-field="preset"]');
    const presetWarnEl = $q('[data-el="preset-warn"]');
    const populatePresetOptions = () => {
        presets = listAvailablePresets();
        const prevVal = presetSel.value || draft.prompt.presetId || '';
        presetSel.innerHTML = '';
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
            const opt = d.createElement('option');
            opt.value = optCfg.value;
            opt.textContent = optCfg.label;
            presetSel.appendChild(opt);
        }

        if (prevVal && prevVal !== PRESET_NONE_SENTINEL) {
            const matched = presets.find(p => p.id === prevVal || p.name === prevVal);
            if (matched) {
                draft.prompt.presetId = matched.id;
            } else {
                const ghost = d.createElement('option');
                ghost.value = prevVal;
                ghost.textContent = `${prevVal}（已失联）`;
                presetSel.appendChild(ghost);
            }
        }
        presetSel.value = draft.prompt.presetId || '';
    };
    populatePresetOptions();

    if (!isPromptLibraryLoaded() && !promptLibLoadTriggered) {
        promptLibLoadTriggered = true;
        promptLibraryReady().then(() => {
            populatePresetOptions();
            refreshPreview();
        }).catch(() => {});
    }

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
        const transparentBg = Boolean($q('[data-field="transparent-bg"]')?.checked);
        if (transparentBg) draft.prompt.transparentBg = true;
        else delete draft.prompt.transparentBg;
    };

    const refreshPreview = () => {
        syncDraftFromTopFields();
        syncPresetWarning();
        const latestCfg = configManager.getImageConfig();
        const naiCfg = latestCfg?.nai || {};
        const { request, preview } = assembleSlotPrompt(draft, { imageConfig: latestCfg });

        const anchorSumEl = $q('[data-el="anchor-summary"]');
        if (anchorSumEl) {
            const posText = `第 ${draft.anchor.para + 1} 段${draft.anchor.at === 'before' ? '前' : '后'}`;
            const quoteTrim = String(draft.anchor.quote || '').trim();
            const quoteShort = quoteTrim ? ` · "${quoteTrim.slice(0, 12)}${quoteTrim.length > 12 ? '…' : ''}"` : '';
            anchorSumEl.textContent = `段落定位（${posText}${quoteShort}）`;
        }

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
                const rawPos = request.characters[i]?.pos || '';
                const parsedCoord = parseNaiGridPos(rawPos);
                const coordLabel = parsedCoord.explicit
                    ? `${rawPos} -> (${parsedCoord.x}, ${parsedCoord.y})`
                    : 'auto (未指定坐标)';
                lines.push(`Char #${i + 1} [${coordLabel}${c.refName ? ` · ${c.refName}` : ''}]: ${c.prompt || '(空)'}`);
                if (c.uc) lines.push(`  └ UC: ${c.uc}`);
                if (c.warning) lines.push(`  └ ⚠ ${c.warning}`);
            });
        }
        $q('[data-el="preview-pre"]').textContent = lines.join('\n');

        const jsonPre = $q('[data-el="preview-json-pre"]');
        if (jsonPre) {
            const dims = parseImageSize(request.size || defaultSize);
            const payloadArgs = {
                prompt: preview.positive === '(空)' ? '' : preview.positive,
                negative: preview.negative === '(空)' ? '' : preview.negative,
                model: naiCfg.model || 'nai-diffusion-4-5-full',
                width: dims.width,
                height: dims.height,
                steps: Number(naiCfg.steps) || 28,
                scale: Number(naiCfg.scale) || 5,
                sampler: naiCfg.sampler || 'k_euler_ancestral',
                noiseSchedule: naiCfg.noiseSchedule || 'karras',
                seed: 0,
                characters: request.characters,
                transparentBg: Boolean(draft.prompt.transparentBg),
            };
            const payloadObj = naiCfg.mode === 'st'
                ? buildStNaiPayload(payloadArgs)
                : buildNaiDirectPayload(payloadArgs);
            jsonPre.textContent = JSON.stringify(payloadObj, null, 2);
        }
    };

    const formatRefPillHtml = (ch) => {
        if (!ch?.ref) return '';
        const headSuffix = ch.ref.head === 'off' ? '/无头' : '';
        let outfitSuffix = '';
        if (ch.ref.outfit === 'none') {
            outfitSuffix = ' · 👗无默认服';
        } else if (ch.ref.outfit) {
            outfitSuffix = ` · 👗${escapeHtml(ch.ref.outfit)}`;
        }
        return `🔗 ${escapeHtml(ch.ref.name || ch.ref.charId)}${outfitSuffix} · ${escapeHtml(ch.ref.view)}/${escapeHtml(ch.ref.upper)}/${escapeHtml(ch.ref.lower)}${headSuffix} <button type="button" data-char-act="unlink-ref" style="background:none;border:none;color:inherit;cursor:pointer;padding:0 2px;" title="解除引用保留普通标签">×</button>`;
    };

    const syncCardRefHeader = (card, ch) => {
        const headLeft = card.querySelector('[data-el="char-head-left"]');
        if (headLeft) {
            headLeft.querySelector('[data-el="ref-pill"]')?.remove();
            if (ch.ref) {
                const pill = d.createElement('span');
                pill.className = 'ccore-slot-ref-pill';
                pill.setAttribute('data-el', 'ref-pill');
                pill.innerHTML = formatRefPillHtml(ch);
                pill.querySelector('[data-char-act="unlink-ref"]')?.addEventListener('click', () => {
                    ch.ref = null;
                    renderCharList();
                });
                headLeft.appendChild(pill);
            }
        }
        const tagsLabel = card.querySelector('[data-el="tags-label"]');
        const tagsInput = card.querySelector('[data-char-field="tags"]');
        if (tagsLabel) {
            tagsLabel.textContent = ch.ref ? '本幕动作/衣着/表情 (自动与角色库拼接)' : '角色正向提示词 (tags)';
        }
        if (tagsInput) {
            tagsInput.placeholder = ch.ref ? 'tactical vest, gentle smile, sitting' : '1girl, silver hair, standing';
        }
    };

    const renderCharM3Controls = (mountEl, ch, card) => {
        if (!mountEl) return;
        mountEl.innerHTML = '';

        if (!isImageCharacterStoreLoaded() && !storeLoadTriggered) {
            storeLoadTriggered = true;
            charStoreReady().then(() => renderCharList()).catch(() => {});
        }
        if (!isImageOutfitStoreLoaded() && !outfitLoadTriggered) {
            outfitLoadTriggered = true;
            outfitStoreReady().then(() => renderCharList()).catch(() => {});
        }

        const store = getImageCharacterStore();
        const outfitStore = getImageOutfitStore();
        const allOutfits = Array.isArray(outfitStore.outfits) ? outfitStore.outfits : [];
        const allChars = Array.isArray(store.characters) ? store.characters : [];
        const activeInfo = getActiveCharacters();
        const activeIds = new Set(activeInfo.charIds || []);
        const matchedChar = ch.ref ? findCharacterInStore(store, ch.ref) : null;
        if (ch.ref && matchedChar) {
            ch.ref.charId = matchedChar.id;
            ch.ref.name = matchedChar.name;
        }

        const box = d.createElement('div');
        box.className = 'ccore-m3-box';

        // 1. 角色库选择下拉
        const selectRow = d.createElement('div');
        selectRow.className = 'ccore-m3-select-row';
        const selLabel = d.createElement('label');
        selLabel.textContent = '绑定角色库';
        const charSel = d.createElement('select');
        charSel.setAttribute('data-char-m3', 'char-select');

        const noneOpt = d.createElement('option');
        noneOpt.value = '';
        noneOpt.textContent = '不使用角色库（纯手写外貌 tags）';
        charSel.appendChild(noneOpt);

        const activeChars = allChars.filter(c => activeIds.has(c.id));
        const otherChars = allChars.filter(c => !activeIds.has(c.id));

        if (activeChars.length > 0) {
            const grp = d.createElement('optgroup');
            grp.label = '当前激活角色';
            for (const c of activeChars) {
                const opt = d.createElement('option');
                opt.value = c.id;
                opt.textContent = c.aliases?.length ? `${c.name} (${c.aliases[0]})` : c.name;
                grp.appendChild(opt);
            }
            charSel.appendChild(grp);
        }

        if (otherChars.length > 0) {
            const grp = d.createElement('optgroup');
            grp.label = activeChars.length > 0 ? '其他角色库角色' : '角色库';
            for (const c of otherChars) {
                const opt = d.createElement('option');
                opt.value = c.id;
                const aliasPart = c.aliases?.length ? ` (${c.aliases[0]})` : '';
                const groupPart = c.group ? `[${c.group}] ` : '';
                opt.textContent = `${groupPart}${c.name}${aliasPart}`;
                grp.appendChild(opt);
            }
            charSel.appendChild(grp);
        }

        if (ch.ref && !matchedChar) {
            const ghostVal = `__MISSING__:${ch.ref.charId || ch.ref.name}`;
            const ghostOpt = d.createElement('option');
            ghostOpt.value = ghostVal;
            ghostOpt.textContent = `${ch.ref.name || ch.ref.charId}（角色库未找到）`;
            charSel.appendChild(ghostOpt);
            charSel.value = ghostVal;
        } else {
            charSel.value = matchedChar ? matchedChar.id : '';
        }

        charSel.addEventListener('change', () => {
            const val = charSel.value;
            if (!val) {
                ch.ref = null;
            } else if (!val.startsWith('__MISSING__:')) {
                const target = allChars.find(c => c.id === val);
                if (target) {
                    const prevView = ch.ref?.view || 'front';
                    const prevHead = ch.ref?.head || 'on';
                    const prevUpper = ch.ref?.upper || 'sfw';
                    const prevLower = ch.ref?.lower || 'sfw';
                    ch.ref = {
                        charId: target.id,
                        name: target.name,
                        outfit: '',
                        view: DIM_OPTIONS.view.includes(prevView) ? prevView : 'front',
                        head: DIM_OPTIONS.head.includes(prevHead) ? prevHead : 'on',
                        upper: DIM_OPTIONS.upper.includes(prevUpper) ? prevUpper : 'sfw',
                        lower: DIM_OPTIONS.lower.includes(prevLower) ? prevLower : 'sfw',
                        add: [],
                        drop: [],
                    };
                }
            }
            syncCardRefHeader(card, ch);
            renderCharM3Controls(mountEl, ch, card);
            refreshPreview();
        });

        selectRow.append(selLabel, charSel);
        box.appendChild(selectRow);

        // 1.5. 服装库选择下拉
        let resolvedOutfitEntry = null;
        if (ch.ref) {
            const effCharInfo = matchedChar ? resolveEffectiveCharacter(matchedChar, allChars) : null;
            const effDefaultOutfitId = String(effCharInfo?.character?.defaultOutfitId || '').trim();
            const effDefaultOutfit = effDefaultOutfitId ? findOutfitInStore(outfitStore, effDefaultOutfitId) : null;
            const linkedIds = new Set(Array.isArray(effCharInfo?.character?.outfitIds) ? effCharInfo.character.outfitIds : []);
            if (effDefaultOutfitId) linkedIds.add(effDefaultOutfitId);

            const outfitRow = d.createElement('div');
            outfitRow.className = 'ccore-m3-select-row';
            const outLabel = d.createElement('label');
            outLabel.textContent = '套用服装';
            const outfitSel = d.createElement('select');
            outfitSel.setAttribute('data-char-m3', 'outfit-select');

            const activeOutfitInfo = getActiveOutfits();
            const activeOutfitIds = new Set(activeOutfitInfo.outfitIds || []);
            const isDefaultOutfitActive = Boolean(effDefaultOutfit && activeOutfitIds.has(effDefaultOutfit.id));

            const followOpt = d.createElement('option');
            followOpt.value = '';
            followOpt.textContent = effDefaultOutfit
                ? (isDefaultOutfitActive
                    ? `跟随默认服装（${effDefaultOutfit.name}）`
                    : `跟随默认服装（${effDefaultOutfit.name}，当前聊天未激活，不自动套用）`)
                : '跟随默认服装（未设置）';
            outfitSel.appendChild(followOpt);

            const noneOutOpt = d.createElement('option');
            noneOutOpt.value = 'none';
            noneOutOpt.textContent = '不套用服装（仅用本幕手写 tags）';
            outfitSel.appendChild(noneOutOpt);

            const linkedActiveOutfits = allOutfits.filter(o => linkedIds.has(o.id) && activeOutfitIds.has(o.id));
            const activeExtraOutfits = allOutfits.filter(o => !linkedIds.has(o.id) && activeOutfitIds.has(o.id));
            const otherOutfits = allOutfits.filter(o => !activeOutfitIds.has(o.id));

            if (linkedActiveOutfits.length > 0) {
                const grp = d.createElement('optgroup');
                grp.label = '角色关联服装（当前激活）';
                for (const o of linkedActiveOutfits) {
                    const opt = d.createElement('option');
                    opt.value = o.name;
                    const suffix = o.id === effDefaultOutfitId ? ' (默认)' : '';
                    opt.textContent = `${o.name}${suffix}`;
                    grp.appendChild(opt);
                }
                outfitSel.appendChild(grp);
            }

            if (activeExtraOutfits.length > 0) {
                const grp = d.createElement('optgroup');
                grp.label = '当前激活服装';
                for (const o of activeExtraOutfits) {
                    const opt = d.createElement('option');
                    opt.value = o.name;
                    opt.textContent = o.group ? `[${o.group}] ${o.name}` : o.name;
                    grp.appendChild(opt);
                }
                outfitSel.appendChild(grp);
            }

            if (otherOutfits.length > 0) {
                const grp = d.createElement('optgroup');
                grp.label = (linkedActiveOutfits.length > 0 || activeExtraOutfits.length > 0) ? '其他服装库' : '服装库';
                for (const o of otherOutfits) {
                    const opt = d.createElement('option');
                    opt.value = o.name;
                    const label = o.group ? `[${o.group}] ${o.name}` : o.name;
                    let suffix = '';
                    if (o.id === effDefaultOutfitId) suffix = ' (默认·未激活)';
                    else if (linkedIds.has(o.id)) suffix = ' (角色关联·未激活)';
                    opt.textContent = `${label}${suffix}`;
                    grp.appendChild(opt);
                }
                outfitSel.appendChild(grp);
            }

            const curOutfitRef = String(ch.ref.outfit || '').trim();
            if (curOutfitRef.toLowerCase() === 'none') {
                outfitSel.value = 'none';
                resolvedOutfitEntry = null;
            } else if (curOutfitRef) {
                const matchedOutfit = findOutfitInStore(outfitStore, curOutfitRef);
                if (matchedOutfit) {
                    outfitSel.value = matchedOutfit.name;
                    resolvedOutfitEntry = matchedOutfit;
                } else {
                    const ghostVal = `__MISSING_OUTFIT__:${curOutfitRef}`;
                    const ghostOpt = d.createElement('option');
                    ghostOpt.value = ghostVal;
                    ghostOpt.textContent = `${curOutfitRef}（服装库未找到）`;
                    outfitSel.appendChild(ghostOpt);
                    outfitSel.value = ghostVal;
                    resolvedOutfitEntry = null;
                }
            } else {
                outfitSel.value = '';
                const dropAll = Array.isArray(ch.ref.drop) && ch.ref.drop.some(t => String(t).trim().toLowerCase() === 'outfit');
                resolvedOutfitEntry = (dropAll || !isDefaultOutfitActive) ? null : effDefaultOutfit;
            }

            outfitSel.addEventListener('change', () => {
                const val = outfitSel.value;
                if (val.startsWith('__MISSING_OUTFIT__:')) return;
                ch.ref.outfit = val;
                if (Array.isArray(ch.ref.drop)) {
                    ch.ref.drop = ch.ref.drop.filter(t => String(t).trim().toLowerCase() !== 'outfit');
                }
                syncCardRefHeader(card, ch);
                renderCharM3Controls(mountEl, ch, card);
                refreshPreview();
            });

            outfitRow.append(outLabel, outfitSel);
            box.appendChild(outfitRow);

            if (curOutfitRef && curOutfitRef.toLowerCase() !== 'none' && !resolvedOutfitEntry) {
                const oWarn = d.createElement('div');
                oWarn.className = 'ccore-slot-warn';
                oWarn.textContent = `⚠ 服装库中未找到「${curOutfitRef}」，请重新选择或切为「不套用服装」。`;
                box.appendChild(oWarn);
            }
        }

        if (ch.ref && !matchedChar) {
            const warn = d.createElement('div');
            warn.className = 'ccore-slot-warn';
            warn.textContent = `⚠ 角色库中未找到「${ch.ref.name || ch.ref.charId}」，生图时仅使用本幕手写 tags/uc；可重新选择或点击「×」解除绑定。`;
            box.appendChild(warn);
        }

        // 2. 三维度分段按钮
        if (ch.ref) {
            const dimsRow = d.createElement('div');
            dimsRow.className = 'ccore-m3-dims';
            const dimMeta = [
                { key: 'view', label: '视角', map: { front: '正面', side: '侧面', back: '背面' } },
                { key: 'head', label: '头部', map: { on: '入镜', off: '未入镜' } },
                { key: 'upper', label: '上身', map: { sfw: '日常', nsfw: '隐私', none: '未入镜' } },
                { key: 'lower', label: '下身', map: { sfw: '日常', nsfw: '隐私', none: '未入镜' } },
            ];

            for (const dm of dimMeta) {
                const dimWrap = d.createElement('div');
                dimWrap.className = 'ccore-m3-dim';
                const lbl = d.createElement('span');
                lbl.className = 'ccore-m3-dim-label';
                lbl.textContent = dm.label;
                const seg = d.createElement('div');
                seg.className = 'ccore-m3-seg';

                for (const optVal of DIM_OPTIONS[dm.key]) {
                    const btn = d.createElement('button');
                    btn.type = 'button';
                    btn.textContent = dm.map[optVal] || optVal;
                    btn.classList.toggle('active', ch.ref[dm.key] === optVal);
                    btn.addEventListener('click', () => {
                        ch.ref[dm.key] = optVal;
                        syncCardRefHeader(card, ch);
                        renderCharM3Controls(mountEl, ch, card);
                        refreshPreview();
                    });
                    seg.appendChild(btn);
                }

                dimWrap.append(lbl, seg);
                dimsRow.appendChild(dimWrap);
            }
            box.appendChild(dimsRow);
        }

        // 3. 非空字段勾选芯片（实时联动 add/drop）
        if (ch.ref && matchedChar) {
            const states = computeCharacterFieldStates(matchedChar, store.fields, ch.ref, store.characters);
            const chipsHead = d.createElement('div');
            chipsHead.className = 'ccore-m3-chips-head';
            const headSpan = d.createElement('span');
            const activeCnt = states.filter(s => s.active).length;
            headSpan.textContent = states.length > 0
                ? `角色字段勾选 (${activeCnt}/${states.length} 启用，点击切换 add/drop)`
                : '该角色暂无已填写的非空字段（可在工作台「角色库」填写）';
            chipsHead.appendChild(headSpan);

            if ((ch.ref.add?.length || 0) > 0 || (ch.ref.drop?.length || 0) > 0) {
                const resetBtn = d.createElement('button');
                resetBtn.type = 'button';
                resetBtn.className = btnCls;
                resetBtn.style.cssText = 'padding:1px 6px;font-size:10px;';
                resetBtn.textContent = '重置勾选';
                resetBtn.addEventListener('click', () => {
                    ch.ref.add = [];
                    ch.ref.drop = [];
                    renderCharM3Controls(mountEl, ch, card);
                    refreshPreview();
                });
                chipsHead.appendChild(resetBtn);
            }
            box.appendChild(chipsHead);

            if (states.length > 0) {
                const chipsWrap = d.createElement('div');
                chipsWrap.className = 'ccore-m3-chips';
                for (const st of states) {
                    const chip = d.createElement('button');
                    chip.type = 'button';
                    chip.className = 'ccore-m3-chip';
                    if (st.active) chip.classList.add('is-on');
                    else chip.classList.add('is-off');
                    if (st.reason === 'added') chip.classList.add('is-added');
                    if (st.reason === 'dropped') chip.classList.add('is-dropped');

                    const prefix = st.reason === 'added' ? '+ ' : (st.reason === 'dropped' ? '− ' : '');
                    const ucBadge = st.field.role === 'negative' ? '<span class="ccore-m3-chip-uc">UC</span>' : '';
                    chip.innerHTML = `${escapeHtml(prefix + st.field.label)}${ucBadge}`;
                    const reasonLabel = st.reason === 'added'
                        ? '已显式追加 (add)'
                        : (st.reason === 'dropped' ? '已显式排除 (drop)' : (st.active ? '条件基线启用' : '默认/条件未启用'));
                    const sourceHint = st.fieldSource === 'inherited'
                        ? '（继承自基底）'
                        : (st.fieldSource === 'override' ? '（已覆盖基底）' : '');
                    chip.title = `[${st.field.key}] ${reasonLabel}${sourceHint}\n${st.value}`;

                    chip.addEventListener('click', () => {
                        ch.ref = toggleFieldInCharRef(ch.ref, st.field, matchedChar, store.fields, !st.active, store.characters);
                        renderCharM3Controls(mountEl, ch, card);
                        refreshPreview();
                    });
                    chipsWrap.appendChild(chip);
                }
                box.appendChild(chipsWrap);
            }
        }

        // 4. 服装字段勾选芯片（联动 ref.add / ref.drop 的 outfit_<fieldId>）
        if (ch.ref && resolvedOutfitEntry) {
            const oStates = computeOutfitFieldStates(resolvedOutfitEntry, ch.ref, ch.ref);
            if (oStates.length > 0) {
                const oHead = d.createElement('div');
                oHead.className = 'ccore-m3-chips-head';
                const activeCnt = oStates.filter(s => s.active).length;
                const oSpan = d.createElement('span');
                oSpan.textContent = `服装字段「${resolvedOutfitEntry.name}」 (${activeCnt}/${oStates.length} 启用)`;
                oHead.appendChild(oSpan);
                box.appendChild(oHead);

                const oWrap = d.createElement('div');
                oWrap.className = 'ccore-m3-chips';
                for (const st of oStates) {
                    const chip = d.createElement('button');
                    chip.type = 'button';
                    chip.className = 'ccore-m3-chip';
                    if (st.active) chip.classList.add('is-on');
                    else chip.classList.add('is-off');
                    if (st.reason === 'added') chip.classList.add('is-added');
                    if (st.reason === 'dropped') chip.classList.add('is-dropped');

                    const prefix = st.reason === 'added' ? '+ ' : (st.reason === 'dropped' ? '− ' : '');
                    const ucBadge = st.field.role === 'negative' ? '<span class="ccore-m3-chip-uc">UC</span>' : '';
                    const fbBadge = st.fallbackFromFront ? ' (回退正面)' : '';
                    chip.innerHTML = `${escapeHtml(prefix + st.field.label)}${ucBadge}`;
                    chip.title = `[${st.token}]${fbBadge}\n${st.value}`;

                    chip.addEventListener('click', () => {
                        ch.ref = toggleOutfitFieldInCharRef(ch.ref, st.field.id, resolvedOutfitEntry, !st.active);
                        renderCharM3Controls(mountEl, ch, card);
                        refreshPreview();
                    });
                    oWrap.appendChild(chip);
                }
                box.appendChild(oWrap);
            }
        }

        mountEl.appendChild(box);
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
            const empty = d.createElement('div');
            empty.style.cssText = 'font-size:11px;opacity:0.65;padding:4px 0;';
            empty.textContent = '当前为纯场景/未添加独立角色（可点击右上角「+ 添加角色」）。';
            container.appendChild(empty);
            refreshPreview();
            return;
        }

        draft.prompt.characters.forEach((ch, idx) => {
            const card = d.createElement('div');
            card.className = 'ccore-slot-char-card';

            const refInfo = ch.ref
                ? `<span class="ccore-slot-ref-pill" data-el="ref-pill">${formatRefPillHtml(ch)}</span>`
                : '';

            let gridHtml = '';
            for (const row of GRID_ROWS) {
                for (const col of GRID_COLS) {
                    const code = `${col}${row}`;
                    const active = String(ch.pos || '').toUpperCase() === code;
                    gridHtml += `<button type="button" class="ccore-pos-cell${active ? ' active' : ''}" data-grid-pos="${code}">${code}</button>`;
                }
            }

            const tagsLabelText = ch.ref ? '本幕动作/衣着/表情 (自动与角色库拼接)' : '角色正向提示词 (tags)';

            card.innerHTML = `
                <div class="ccore-slot-char-head">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;" data-el="char-head-left">
                        <strong>角色 ${idx + 1}</strong>
                        ${refInfo}
                    </div>
                    <button type="button" class="${btnCls} ccore-slot-btn-danger" data-char-act="remove">移除</button>
                </div>
                <div class="ccore-slot-char-m3-mount" data-char-index="${idx}"></div>
                <div class="ccore-slot-char-layout">
                    <div class="ccore-pos-picker">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;">
                            <span style="font-size:11px;opacity:0.8;">站位</span>
                            <button type="button" class="${btnCls}" data-char-act="clear-pos" style="padding:1px 5px;font-size:10px;">自动</button>
                        </div>
                        <div class="ccore-pos-grid">${gridHtml}</div>
                        <input type="text" data-char-field="pos" value="${escapeHtml(ch.pos || '')}" placeholder="自动或 x,y" style="width:118px;font-size:11px;padding:3px 6px;border-radius:4px;border:1px solid var(--SmartThemeBorderColor,rgba(128,128,128,0.38));background:rgba(0,0,0,0.22);color:inherit;" />
                    </div>
                    <div class="ccore-slot-char-fields">
                        <div class="ccore-slot-field">
                            <label data-el="tags-label">${tagsLabelText}</label>
                            <textarea rows="2" data-char-field="tags" placeholder="${ch.ref ? 'tactical vest, gentle smile, sitting' : '1girl, silver hair, standing'}">${escapeHtml(ch.tags || '')}</textarea>
                        </div>
                        <div class="ccore-slot-field">
                            <label>角色额外负面 (uc)</label>
                            <input type="text" data-char-field="uc" value="${escapeHtml(ch.uc || '')}" placeholder="fused bodies, background characters" />
                        </div>
                    </div>
                </div>
            `;

            const m3Mount = card.querySelector('.ccore-slot-char-m3-mount');
            renderCharM3Controls(m3Mount, ch, card);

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

    ['at', 'quote', 'occurrence', 'size-custom', 'preset', 'scene', 'neg', 'transparent-bg'].forEach((field) => {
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
        const updater = (slot) => {
            slot.anchor = { ...draft.anchor };
            slot.prompt = {
                ...slot.prompt,
                scene: draft.prompt.scene,
                neg: draft.prompt.neg,
                nl: draft.prompt.nl,
                size: draft.prompt.size,
                presetId: draft.prompt.presetId,
                ...(draft.prompt.transparentBg ? { transparentBg: true } : {}),
                characters: draft.prompt.characters.map(c => ({
                    ref: c.ref ? {
                        charId: String(c.ref.charId || ''),
                        name: String(c.ref.name || ''),
                        outfit: String(c.ref.outfit || ''),
                        view: c.ref.view || 'front',
                        head: c.ref.head || 'on',
                        upper: c.ref.upper || 'sfw',
                        lower: c.ref.lower || 'sfw',
                        add: Array.isArray(c.ref.add) ? [...c.ref.add] : [],
                        drop: Array.isArray(c.ref.drop) ? [...c.ref.drop] : [],
                    } : null,
                    pos: c.pos,
                    tags: String(c.tags || '').trim(),
                    uc: String(c.uc || '').trim(),
                })),
            };
            if (!draft.prompt.transparentBg) {
                delete slot.prompt.transparentBg;
            }
            return slot;
        };
        const saved = isExtra
            ? updateSlotInExtraPlan(mesId, extraTarget.genName, outerSwipeId, extraTarget.extraVersionId, planSwipeId, slotId, updater)
            : updateSlotInPlan(mesId, outerSwipeId, planSwipeId, slotId, updater);
        if (!saved) {
            notify('保存槽位失败（方案或槽位可能已不存在）', 'error');
            return false;
        }
        if (isExtra) extraTarget.onChanged?.();
        return true;
    };

    renderCharList();

    let handledExternally = false;
    let popup = null;
    let iframeDlg = null;

    const closeModal = () => {
        if (isIframeMode) {
            iframeDlg?.close();
        } else if (popup) {
            closeNativePopup(popup);
        }
    };

    const handleSaveSlot = () => {
        if (persistDraft()) {
            handledExternally = true;
            notify(`已保存槽位 ${slotId}`, 'success');
            closeModal();
        }
    };

    const handleDeleteSlot = async () => {
        const latestPlan = readTargetPlan();
        const latestSlot = latestPlan?.slots?.find(s => s && s.slotId === slotId);
        const imgCount = latestSlot?.images?.length || 0;

        let deleteDisk = false;
        let confirmed = false;

        if (isIframeMode) {
            if (imgCount > 0) {
                confirmed = await new Promise((resolve) => {
                    const delDlg = new IframeDialog(d);
                    let settled = false;
                    const finish = (v) => { if (!settled) { settled = true; resolve(v); } };
                    delDlg.open({
                        title: '删除槽位',
                        content: `<p>确定删除配图槽位 <b>${escapeHtml(slotId)}</b> 吗？</p>
                            <label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-top:8px;cursor:pointer;">
                                <input type="checkbox" data-del-disk="1" />
                                <span>同时删除磁盘上关联的 ${imgCount} 张图片文件</span>
                            </label>`,
                        onClose: () => finish(false),
                        buttons: [
                            { text: '取消', className: 'btn-primary', onClick: () => { finish(false); delDlg.close(); } },
                            {
                                text: '删除槽位',
                                className: 'btn-secondary',
                                onClick: () => {
                                    deleteDisk = Boolean(delDlg.dialogElement?.querySelector('[data-del-disk="1"]')?.checked);
                                    finish(true);
                                    delDlg.close();
                                },
                            },
                        ],
                    });
                });
            } else {
                confirmed = await confirmWithDialog(d, {
                    title: '删除槽位',
                    message: `确定删除配图槽位 <b>${escapeHtml(slotId)}</b> 吗？`,
                    confirmText: '删除槽位',
                });
            }
        } else {
            const wrap = d.createElement('div');
            wrap.innerHTML = `<p>确定删除配图槽位 <b>${escapeHtml(slotId)}</b> 吗？</p>`;
            let deleteDiskCb = null;
            if (imgCount > 0) {
                const label = d.createElement('label');
                label.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px;margin-top:8px;cursor:pointer;';
                deleteDiskCb = d.createElement('input');
                deleteDiskCb.type = 'checkbox';
                label.append(deleteDiskCb, d.createTextNode(`同时删除磁盘上关联的 ${imgCount} 张图片文件`));
                wrap.appendChild(label);
            }

            const confirmPopup = new Popup(wrap, POPUP_TYPE.CONFIRM, '', {
                okButton: '删除槽位',
                cancelButton: '取消',
            });
            confirmPopup.dlg?.classList.add('ccore-st-popup');
            const res = await confirmPopup.show();
            confirmed = res === POPUP_RESULT.AFFIRMATIVE;
            deleteDisk = Boolean(deleteDiskCb?.checked);
        }

        if (!confirmed) return;

        if (deleteDisk && latestSlot) {
            await deletePlanDiskImages([latestSlot], {
                mesId,
                outerSwipeId,
                planSwipeId,
                slotId,
                extraGenName: isExtra ? extraTarget.genName : '',
                ...(isExtra ? { extraVersionId: extraTarget.extraVersionId } : {}),
            });
        }
        const { removed } = isExtra
            ? removeSlotFromExtraPlan(mesId, extraTarget.genName, outerSwipeId, extraTarget.extraVersionId, planSwipeId, slotId)
            : removeSlotFromPlan(mesId, outerSwipeId, planSwipeId, slotId);
        if (removed) {
            notify(`已删除槽位 ${slotId}`, 'success');
            if (isExtra) extraTarget.onChanged?.();
            handledExternally = true;
            closeModal();
        } else {
            notify('删除槽位失败', 'error');
        }
    };

    if (isIframeMode) {
        iframeDlg = new IframeDialog(d);
        iframeDlg.open({
            title: isExtra
                ? `编辑番外配图槽位「${escapeHtml(extraTarget.genName)}」· ${escapeHtml(slotId)}`
                : `编辑配图槽位 #${escapeHtml(String(mesId))} · ${escapeHtml(slotId)}`,
            content: '<div data-ccore-slot-mount="1" style="display:flex;flex-direction:column;flex:1 1 auto;min-height:0;overflow:hidden;"></div>',
            buttons: [
                {
                    text: '🗑 删除槽位',
                    className: 'btn-secondary ccore-slot-btn-danger',
                    align: 'left',
                    onClick: handleDeleteSlot,
                },
                {
                    text: '取消',
                    className: 'btn-secondary',
                    onClick: () => closeModal(),
                },
                {
                    text: '保存',
                    className: 'btn-primary',
                    onClick: handleSaveSlot,
                },
            ],
        });
        iframeDlg.dialogElement?.classList.add('ccore-slot-iframe-dlg');
        const dlgHeader = iframeDlg.dialogElement?.querySelector('.iframe-dialog-header');
        const quickActions = root.querySelector('.ccore-slot-popup-quick');
        const headWrap = root.querySelector('.ccore-slot-popup-head');
        if (dlgHeader && quickActions) {
            const closeBtn = dlgHeader.querySelector('.iframe-dialog-close');
            if (closeBtn) closeBtn.replaceWith(quickActions);
            else dlgHeader.appendChild(quickActions);
        }
        headWrap?.remove();
        const mountPoint = iframeDlg.dialogElement?.querySelector('[data-ccore-slot-mount="1"]');
        if (mountPoint) mountPoint.appendChild(root);
    } else {
        popup = new Popup(root, POPUP_TYPE.TEXT, '', {
            okButton: false,
            cancelButton: false,
        });
        popup.dlg?.classList.add('ccore-st-popup', 'ccore-slot-popup-dlg');
        const controls = popup.dlg?.querySelector('.popup-controls');
        if (controls) {
            controls.classList.add('ccore-slot-popup-controls');
            controls.innerHTML = `
                <button type="button" class="menu_button interactable ccore-slot-btn-danger" data-act="delete-slot" title="删除此配图槽位">🗑 删除槽位</button>
                <div class="ccore-slot-controls-right">
                    <button type="button" class="menu_button interactable" data-act="cancel">取消</button>
                    <button type="button" class="menu_button interactable" data-act="save">保存</button>
                </div>
            `;
            controls.querySelector('[data-act="delete-slot"]')?.addEventListener('click', handleDeleteSlot);
            controls.querySelector('[data-act="cancel"]')?.addEventListener('click', () => { handledExternally = true; closeModal(); });
            controls.querySelector('[data-act="save"]')?.addEventListener('click', handleSaveSlot);
        } else {
            const fallbackFooter = d.createElement('div');
            fallbackFooter.className = 'ccore-slot-popup-footer';
            fallbackFooter.innerHTML = `
                <button type="button" class="${btnCls} ccore-slot-btn-danger" data-act="delete-slot" title="删除此配图槽位">🗑 删除槽位</button>
                <div class="ccore-slot-popup-footer-right">
                    <button type="button" class="${btnCls}" data-act="cancel">取消</button>
                    <button type="button" class="${btnCls}" data-act="save">保存</button>
                </div>
            `;
            fallbackFooter.querySelector('[data-act="delete-slot"]')?.addEventListener('click', handleDeleteSlot);
            fallbackFooter.querySelector('[data-act="cancel"]')?.addEventListener('click', () => { handledExternally = true; closeModal(); });
            fallbackFooter.querySelector('[data-act="save"]')?.addEventListener('click', handleSaveSlot);
            root.appendChild(fallbackFooter);
        }
    }

    const actionScope = isIframeMode ? (iframeDlg?.dialogElement || root) : root;

    const applyAiEditedSlot = (nextSlot, { keepAnchor = true } = {}) => {
        if (!nextSlot?.prompt) return;
        const nextPrompt = nextSlot.prompt;
        draft.prompt.size = nextPrompt.size || draft.prompt.size;
        draft.prompt.scene = nextPrompt.scene ?? draft.prompt.scene;
        draft.prompt.neg = nextPrompt.neg ?? draft.prompt.neg;
        if (nextPrompt.presetId !== undefined) draft.prompt.presetId = nextPrompt.presetId;
        draft.prompt.characters = Array.isArray(nextPrompt.characters)
            ? JSON.parse(JSON.stringify(nextPrompt.characters))
            : [];
        if (!keepAnchor && nextSlot.anchor) {
            draft.anchor = { ...draft.anchor, ...nextSlot.anchor };
            const atSel = $q('[data-field="at"]');
            const quoteInp = $q('[data-field="quote"]');
            const occInp = $q('[data-field="occurrence"]');
            if (atSel) atSel.value = draft.anchor.at === 'before' ? 'before' : 'after';
            if (quoteInp) quoteInp.value = draft.anchor.quote || '';
            if (occInp) occInp.value = String(draft.anchor.occurrence ?? 0);
            if (paraSel) paraSel.value = String(Math.max(0, Math.min(draft.anchor.para || 0, Math.max(0, paragraphs.length - 1))));
        }

        const isKnownSz = NAI_SIZE_PRESETS.some(s => s.value === draft.prompt.size);
        sizeSel.value = isKnownSz ? draft.prompt.size : '__CUSTOM__';
        const customWrap = $q('[data-wrap="size-custom"]');
        const customInp = $q('[data-field="size-custom"]');
        if (customWrap) customWrap.style.display = isKnownSz ? 'none' : '';
        if (customInp) customInp.value = isKnownSz ? '' : draft.prompt.size;
        presetSel.closest('.ccore-slot-field')?.classList.toggle('full', isKnownSz);
        if (draft.prompt.presetId) presetSel.value = draft.prompt.presetId;
        const sceneTa = $q('[data-field="scene"]');
        const negTa = $q('[data-field="neg"]');
        if (sceneTa) sceneTa.value = draft.prompt.scene || '';
        if (negTa) negTa.value = draft.prompt.neg || '';

        renderCharList();
        refreshPreview();
        notify('已将改写应用到草稿，点击「保存」或「保存并重绘」生效', 'success');
    };

    actionScope.querySelector('[data-act="ai-edit-slot"]')?.addEventListener('click', () => {
        syncDraftFromTopFields();
        const contextText = (isExtra && typeof extraTarget?.sourceText === 'string')
            ? extraTarget.sourceText
            : String(chat?.[mesId]?.extra?.display_text || chat?.[mesId]?.mes || '');
        openSlotAiEditDialog({
            doc: d,
            isIframeMode,
            slot: JSON.parse(JSON.stringify(draft)),
            paragraphs,
            contextText,
            defaultSize,
            onApply: applyAiEditedSlot,
        });
    });

    actionScope.querySelector('[data-act="save-generate"]')?.addEventListener('click', () => {
        if (!persistDraft()) return;
        handledExternally = true;
        closeModal();
        if (isExtra) {
            generateExtraSlotImage(mesId, extraTarget.genName, outerSwipeId, extraTarget.extraVersionId, planSwipeId, slotId);
        } else {
            generateSlotImage(mesId, outerSwipeId, planSwipeId, slotId);
        }
    });

    if (!isIframeMode && popup) {
        popup.show().then((res) => {
            if (!handledExternally && res === POPUP_RESULT.AFFIRMATIVE) {
                if (persistDraft()) {
                    notify(`已保存槽位 ${slotId}`, 'success');
                }
            }
        });
    }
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
    const defaultSize = imgCfg?.nai?.defaultSize || '832x1216';

    const buildSampleText = () => {
        const q1 = (paragraphs[0]?.text || '第一段').replace(/\|/g, ' ').slice(0, 20);
        const q2 = (paragraphs[1]?.text || q1).replace(/\|/g, ' ').slice(0, 20);
        return [
            '<ccore_image>',
            `[scene|pos:${q1}|at:after|size:${defaultSize}|tags:1girl, solo, upper body, sunlight, soft lighting, detailed background]`,
            '[char|at:C3|tags:1girl, silver hair, blue eyes, gentle smile|uc:extra fingers]',
            '</ccore_image>',
            '',
            '<ccore_image>',
            `[scene|pos:${q2}|at:after|size:1216x832|preset:none|tags:no humans, scenery, sunset sky, warm light, wide shot]`,
            '</ccore_image>',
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
        <div class="ccore-slot-popup-scroll">
        <div class="ccore-slot-section">
            <div class="ccore-slot-section-title">
                <span>&lt;ccore_image&gt;...&lt;/ccore_image&gt; 规划文本</span>
                <button type="button" class="menu_button interactable" data-act="fill-sample">填入示例</button>
            </div>
            <div class="ccore-slot-field">
                <textarea rows="8" data-field="raw-plan" placeholder="粘贴包含 <ccore_image> 与 [scene|...]/[char|...] 的文本；点击右上角「填入示例」可立即测试">${escapeHtml(active?.plan?.text || '')}</textarea>
            </div>
            <div class="ccore-slot-warn" data-el="parse-warn" style="display:none;"></div>
        </div>
        <div class="ccore-slot-section ccore-slot-preview">
            <div class="ccore-slot-section-title">
                <span data-el="parse-status">解析预览</span>
            </div>
            <pre data-el="parse-preview"></pre>
        </div>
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
            defaultSize,
            resolvePresetId: (nameOrId) => resolvePreset(nameOrId, { fallbackToDefault: false }),
            resolveCharacterRef: resolveCharacterRefForParser,
            resolveOutfitRef: resolveOutfitRefForParser,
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
        okButton: '保存为新方案',
        cancelButton: '取消',
    });
    popup.dlg?.classList.add('ccore-st-popup', 'ccore-slot-popup-dlg');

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
