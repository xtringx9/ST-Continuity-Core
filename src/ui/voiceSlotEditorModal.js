// src/ui/voiceSlotEditorModal.js
// 配音槽位编辑弹窗（兼容 ST 原生 Popup 与 iframe IframeDialog，支持正文与番外）：
// 布局与配图槽位编辑完全对齐：右上「改写」「保存并重合成」，左下「删除槽位」，右下「取消」「保存」（统一紧凑小按钮）。

import { chat } from '../../../../../../script.js';
import { Popup, POPUP_TYPE, POPUP_RESULT } from '../../../../../popup.js';
import { extensionFolderPath } from '../singleton/configManager.js';
import voiceProfileStore from '../singleton/voiceProfileStore.js';
import { extractDomParagraphs, splitPlainTextToParagraphs } from '../services/image/paragraphAnchor.js';
import { readVoicePlanVersion, updateSlotInPlan, removeSlotFromPlan } from '../services/voice/voicePlanStore.js';
import { synthesizeSlotVoice, deletePlanDiskAudios } from '../services/voice/slotVoiceService.js';
import {
    readExtraVoicePlanVersion,
    updateExtraVoiceSlot,
    removeSlotFromExtraVoicePlan,
} from '../services/voice/extraVoiceStore.js';
import {
    synthesizeExtraSlotVoice,
    deleteExtraPlanDiskAudios,
} from '../services/voice/extraVoiceService.js';
import { ensureHostUiCss } from '../shared/hostUiStyle.js';
import { IframeDialog, confirmWithDialog } from '../shared/IframeDialog.js';
import { showToast } from '../shared/Toast.js';
import { ensureInlineImageCss } from './imageSlotEditorModal.js';
import { openVoiceSlotEditDialog } from './slotAiEditDialog.js';

const INLINE_VOICE_CSS_ID = 'ccore-inline-voice-css';
const FISH_QUICK_TAGS = ['sigh', 'whisper', 'laugh', 'chuckle', 'gasp', 'sad', 'angry', 'excited'];

export function ensureInlineVoiceCss(targetDoc = null) {
    ensureHostUiCss(targetDoc);
    const d = targetDoc || (typeof document !== 'undefined' ? document : null);
    if (!d || !d.head) return;
    if (d.getElementById(INLINE_VOICE_CSS_ID)) return;
    const link = d.createElement('link');
    link.id = INLINE_VOICE_CSS_ID;
    link.rel = 'stylesheet';
    const baseHref = typeof document !== 'undefined' ? document.baseURI : d.baseURI;
    link.href = new URL(`${extensionFolderPath}/assets/css/inline-voice-cards.css?v=5`, baseHref).href;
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
 * 打开配音槽位编辑弹窗（正文与番外通用，布局对齐配图槽位编辑弹窗）
 */
export async function openVoiceSlotEditor({ mesId, outerSwipeId, planSwipeId, slotId, extraTarget = null, hostDoc = null }) {
    const d = hostDoc || document;
    const isIframeMode = Boolean(hostDoc && hostDoc !== document);
    const btnCls = isIframeMode ? 'btn-secondary' : 'menu_button interactable';
    const notify = (msg, kind) => (isIframeMode ? showToast(d, msg, kind) : showToast(msg, kind));

    ensureInlineImageCss(d);
    ensureInlineVoiceCss(d);
    await voiceProfileStore.ready().catch(() => {});

    const isExtra = Boolean(extraTarget && extraTarget.genName && extraTarget.extraVersionId !== undefined && extraTarget.extraVersionId !== null);
    const readTargetPlan = () => (isExtra
        ? readExtraVoicePlanVersion(mesId, extraTarget.genName, outerSwipeId, extraTarget.extraVersionId, planSwipeId)
        : readVoicePlanVersion(mesId, outerSwipeId, planSwipeId));

    const plan = readTargetPlan();
    const slot = plan?.slots?.find(s => s && s.slotId === slotId);
    if (!slot) {
        notify(`未找到配音槽位 ${slotId}`, 'error');
        return;
    }

    const paragraphs = (isExtra && typeof extraTarget.sourceText === 'string')
        ? splitPlainTextToParagraphs(extraTarget.sourceText)
        : getParagraphsForMessage(mesId);
    const voices = voiceProfileStore.getVoices();
    const utt = slot.utterance || {};
    const anchor = slot.anchor || {};
    const curVoiceId = utt.speakerRef?.voiceId || '';
    const curSpeakerName = utt.speakerRef?.name || '';

    const paraOptions = paragraphs.map(p => {
        const snippet = String(p.text || '').replace(/\s+/g, ' ').slice(0, 36);
        const sel = Number(anchor.para) === p.index ? 'selected' : '';
        return `<option value="${p.index}" ${sel}>#${p.index + 1} · ${escapeHtml(snippet)}</option>`;
    }).join('');

    const voiceOptions = [
        '<option value="">（手动填写 / 默认声线）</option>',
        ...voices.map(v => {
            const sel = v.id === curVoiceId ? 'selected' : '';
            return `<option value="${escapeHtml(v.id)}" data-name="${escapeHtml(v.name)}" ${sel}>${escapeHtml(v.name)}</option>`;
        }),
    ].join('');

    const titleText = isExtra
        ? `编辑番外配音槽位「${escapeHtml(extraTarget.genName)}」· ${escapeHtml(slotId)}`
        : `编辑配音槽位 #${escapeHtml(String(mesId))} · ${escapeHtml(slotId)}`;

    const root = d.createElement('div');
    root.className = isIframeMode ? 'ccore-slot-popup-root ccore-slot-iframe-mode ccore-voice-editor' : 'ccore-slot-popup-root ccore-voice-editor';
    root.innerHTML = `
        <div class="ccore-slot-popup-head">
            <h3>${titleText}</h3>
            <div class="ccore-slot-popup-quick">
                <button type="button" class="${btnCls}" data-act="voice-edit-slot" title="根据要求改写当前配音槽位">✎ 改写</button>
                <button type="button" class="${btnCls}" data-act="save-generate" title="保存设置并立即重新合成">🔊 保存并重合成</button>
            </div>
        </div>
        <div class="ccore-slot-popup-scroll">
            <div class="ccore-voice-editor-grid">
                <label class="ccore-voice-editor-full">
                    <span>锚点段落</span>
                    <select id="ve-para">${paraOptions || '<option value="0">#1</option>'}</select>
                </label>
                <label class="ccore-voice-editor-full">
                    <span>原语言锚点片段（quote）</span>
                    <input type="text" id="ve-quote" value="${escapeHtml(anchor.quote || '')}" placeholder="跨语种配音（如中译日）时请保留正文原语言片段">
                </label>
                <label>
                    <span>插入位置</span>
                    <select id="ve-at">
                        <option value="inside" ${anchor.at === 'inside' ? 'selected' : ''}>当段 / 句内（inside）</option>
                        <option value="after" ${anchor.at !== 'before' && anchor.at !== 'inside' ? 'selected' : ''}>段后（after）</option>
                        <option value="before" ${anchor.at === 'before' ? 'selected' : ''}>段前（before）</option>
                    </select>
                </label>
                <label>
                    <span>同句第几次出现（occurrence，从 0 起）</span>
                    <input type="number" id="ve-occ" min="0" step="1" value="${escapeHtml(String(anchor.occurrence ?? 0))}">
                </label>
                <label>
                    <span>声线库选择</span>
                    <select id="ve-voice-id">${voiceOptions}</select>
                </label>
                <label>
                    <span>说话人展示名</span>
                    <input type="text" id="ve-speaker-name" value="${escapeHtml(curSpeakerName)}" placeholder="如：角色A / 旁白">
                </label>
                <label class="ccore-voice-editor-full">
                    <span>配音台词（可直接微调译文/假名与 Fish 情绪标签）</span>
                    <textarea id="ve-text" rows="4">${escapeHtml(utt.text || '')}</textarea>
                    <div class="ccore-voice-tag-chips">
                        ${FISH_QUICK_TAGS.map(t => `<button type="button" class="ccore-voice-tag-chip" data-tag="${t}">[${t}]</button>`).join('')}
                    </div>
                </label>
                <label>
                    <span>主情绪（emotion）</span>
                    <input type="text" id="ve-emotion" value="${escapeHtml(utt.emotion || 'neutral')}" placeholder="neutral / sad / happy …">
                </label>
                <label>
                    <span>附加标签（tags，逗号分隔）</span>
                    <input type="text" id="ve-tags" value="${escapeHtml((utt.tags || []).join(', '))}" placeholder="sigh, whisper">
                </label>
                <label>
                    <span>目标语种（lang）</span>
                    <select id="ve-lang">
                        <option value="auto" ${utt.lang === 'auto' ? 'selected' : ''}>auto（自动）</option>
                        <option value="zh" ${utt.lang === 'zh' ? 'selected' : ''}>zh（中文）</option>
                        <option value="ja" ${utt.lang === 'ja' ? 'selected' : ''}>ja（日文）</option>
                        <option value="en" ${utt.lang === 'en' ? 'selected' : ''}>en（英文）</option>
                    </select>
                </label>
                <label>
                    <span>语速倍率（0.5 ~ 2.0）</span>
                    <input type="number" id="ve-speed" min="0.5" max="2.0" step="0.05" value="${escapeHtml(String(utt.speed ?? 1.0))}">
                </label>
                <label class="ccore-voice-editor-full">
                    <span>TTS 后端覆写（留空跟随全局）</span>
                    <select id="ve-provider">
                        <option value="" ${!utt.providerOverride ? 'selected' : ''}>跟随全局默认</option>
                        <option value="fish" ${utt.providerOverride === 'fish' ? 'selected' : ''}>Fish Audio</option>
                        <option value="gptsovits" ${utt.providerOverride === 'gptsovits' ? 'selected' : ''}>GPT-SoVITS</option>
                    </select>
                </label>
            </div>
            <div class="ccore-voice-editor-hint">提示：跨语种配音时，<code>quote</code> 保持原语言用于定位正文，台词框可自由修改目标语种内容后点「保存并重合成」。</div>
        </div>
    `;

    let popup = null;
    let iframeDlg = null;

    const closeModal = () => {
        if (isIframeMode) {
            iframeDlg?.close();
        } else {
            closeNativePopup(popup);
        }
    };

    const handleSaveVoice = () => {
        if (saveDraft()) {
            notify(`已保存槽位 ${slotId}`, 'success');
            closeModal();
        } else {
            notify('保存槽位失败', 'error');
        }
    };

    const handleDeleteVoice = async () => {
        const confirmed = isIframeMode
            ? await confirmWithDialog(d, {
                title: '删除槽位',
                message: `确定删除配音槽位 <b>${escapeHtml(slotId)}</b> 吗？`,
                confirmText: '删除槽位',
            })
            : window.confirm(`确定删除配音槽位 ${slotId} 吗？`);
        if (!confirmed) return;
        const excludeScope = {
            mesId,
            outerSwipeId,
            planSwipeId,
            slotId,
            extraGenName: isExtra ? extraTarget.genName : '',
            ...(isExtra ? { extraVersionId: extraTarget.extraVersionId } : {}),
        };
        if (isExtra) {
            await deleteExtraPlanDiskAudios([slot], excludeScope);
            removeSlotFromExtraVoicePlan(mesId, extraTarget.genName, outerSwipeId, extraTarget.extraVersionId, planSwipeId, slotId);
            extraTarget.onChanged?.();
        } else {
            await deletePlanDiskAudios([slot], excludeScope);
            removeSlotFromPlan(mesId, outerSwipeId, planSwipeId, slotId);
        }
        notify(`已删除槽位 ${slotId}`, 'info');
        closeModal();
    };

    if (isIframeMode) {
        iframeDlg = new IframeDialog(d);
        iframeDlg.open({
            title: titleText,
            content: '<div data-ccore-slot-mount="1" style="display:flex;flex-direction:column;flex:1 1 auto;min-height:0;overflow:hidden;"></div>',
            buttons: [
                {
                    text: '🗑 删除槽位',
                    className: 'btn-secondary ccore-slot-btn-danger',
                    align: 'left',
                    onClick: handleDeleteVoice,
                },
                {
                    text: '取消',
                    className: 'btn-secondary',
                    onClick: () => closeModal(),
                },
                {
                    text: '保存',
                    className: 'btn-primary',
                    onClick: handleSaveVoice,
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
                <button type="button" class="menu_button interactable ccore-slot-btn-danger" data-act="delete-slot" title="删除此配音槽位">🗑 删除槽位</button>
                <div class="ccore-slot-controls-right">
                    <button type="button" class="menu_button interactable" data-act="cancel">取消</button>
                    <button type="button" class="menu_button interactable" data-act="save">保存</button>
                </div>
            `;
            controls.querySelector('[data-act="delete-slot"]')?.addEventListener('click', handleDeleteVoice);
            controls.querySelector('[data-act="cancel"]')?.addEventListener('click', closeModal);
            controls.querySelector('[data-act="save"]')?.addEventListener('click', handleSaveVoice);
        } else {
            const fallbackFooter = d.createElement('div');
            fallbackFooter.className = 'ccore-slot-popup-footer';
            fallbackFooter.innerHTML = `
                <button type="button" class="${btnCls} ccore-slot-btn-danger" data-act="delete-slot" title="删除此配音槽位">🗑 删除槽位</button>
                <div class="ccore-slot-popup-footer-right">
                    <button type="button" class="${btnCls}" data-act="cancel">取消</button>
                    <button type="button" class="${btnCls}" data-act="save">保存</button>
                </div>
            `;
            fallbackFooter.querySelector('[data-act="delete-slot"]')?.addEventListener('click', handleDeleteVoice);
            fallbackFooter.querySelector('[data-act="cancel"]')?.addEventListener('click', closeModal);
            fallbackFooter.querySelector('[data-act="save"]')?.addEventListener('click', handleSaveVoice);
            root.appendChild(fallbackFooter);
        }
    }

    const actionScope = isIframeMode ? (iframeDlg?.dialogElement || root) : root;
    const $q = (sel) => root.querySelector(sel);

    const voiceSel = $q('#ve-voice-id');
    const speakerInp = $q('#ve-speaker-name');
    voiceSel?.addEventListener('change', () => {
        const opt = voiceSel.selectedOptions?.[0];
        if (opt && opt.value && opt.dataset.name && speakerInp) {
            speakerInp.value = opt.dataset.name;
        }
    });

    const ta = $q('#ve-text');
    root.querySelectorAll('.ccore-voice-tag-chip').forEach(chip => {
        chip.addEventListener('click', () => {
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

    const readDraftFromForm = () => {
        const nextVoiceId = String(voiceSel?.value || '').trim();
        const nextName = String(speakerInp?.value || '').trim();
        const speakerRef = (nextVoiceId || nextName) ? { voiceId: nextVoiceId, name: nextName } : null;
        const nextTags = String($q('#ve-tags')?.value || '')
            .split(/[,，]/)
            .map(s => s.replace(/[\[\]()]/g, '').trim())
            .filter(Boolean);
        const atRaw = $q('#ve-at')?.value;
        return {
            slotId,
            anchor: {
                quote: String($q('#ve-quote')?.value || '').trim(),
                para: Math.max(0, Math.trunc(Number($q('#ve-para')?.value || 0))),
                occurrence: Math.max(0, Math.trunc(Number($q('#ve-occ')?.value || 0))),
                at: atRaw === 'before' ? 'before' : (atRaw === 'inside' ? 'inside' : 'after'),
            },
            utterance: {
                speakerRef,
                text: String(ta?.value || '').trim(),
                emotion: String($q('#ve-emotion')?.value || 'neutral').trim().toLowerCase() || 'neutral',
                tags: nextTags,
                lang: $q('#ve-lang')?.value || 'auto',
                speed: Number($q('#ve-speed')?.value ?? 1.0),
                providerOverride: $q('#ve-provider')?.value || '',
            },
        };
    };

    const applyEditedVoiceSlot = (nextSlot, { keepAnchor = true } = {}) => {
        if (!nextSlot?.utterance) return;
        const nextUtt = nextSlot.utterance;
        if (!keepAnchor && nextSlot.anchor) {
            const paraSel = $q('#ve-para');
            const quoteInp = $q('#ve-quote');
            const atSel = $q('#ve-at');
            const occInp = $q('#ve-occ');
            if (paraSel) paraSel.value = String(Math.max(0, Math.min(nextSlot.anchor.para || 0, Math.max(0, paragraphs.length - 1))));
            if (quoteInp) quoteInp.value = nextSlot.anchor.quote || '';
            if (atSel) atSel.value = nextSlot.anchor.at === 'before' ? 'before' : (nextSlot.anchor.at === 'inside' ? 'inside' : 'after');
            if (occInp) occInp.value = String(nextSlot.anchor.occurrence ?? 0);
        }
        if (nextUtt.speakerRef) {
            if (voiceSel && nextUtt.speakerRef.voiceId) voiceSel.value = nextUtt.speakerRef.voiceId;
            if (speakerInp && nextUtt.speakerRef.name) speakerInp.value = nextUtt.speakerRef.name;
        }
        if (ta) ta.value = nextUtt.text ?? ta.value;
        const emoInp = $q('#ve-emotion');
        if (emoInp) emoInp.value = nextUtt.emotion || 'neutral';
        const tagsInp = $q('#ve-tags');
        if (tagsInp) tagsInp.value = Array.isArray(nextUtt.tags) ? nextUtt.tags.join(', ') : '';
        const langSel = $q('#ve-lang');
        if (langSel && ['auto', 'zh', 'ja', 'en'].includes(nextUtt.lang)) langSel.value = nextUtt.lang;
        const speedInp = $q('#ve-speed');
        if (speedInp && Number.isFinite(Number(nextUtt.speed))) speedInp.value = String(nextUtt.speed);
        const provSel = $q('#ve-provider');
        if (provSel && nextUtt.providerOverride !== undefined) provSel.value = nextUtt.providerOverride || '';
        notify('已将改写应用到草稿，点击「保存」或「保存并重合成」生效', 'success');
    };

    const saveDraft = () => {
        const next = readDraftFromForm();
        const updater = (draft) => {
            draft.anchor = next.anchor;
            draft.utterance = next.utterance;
            return draft;
        };
        const updated = isExtra
            ? updateExtraVoiceSlot(mesId, extraTarget.genName, outerSwipeId, extraTarget.extraVersionId, planSwipeId, slotId, updater)
            : updateSlotInPlan(mesId, outerSwipeId, planSwipeId, slotId, updater);
        if (updated && isExtra) extraTarget.onChanged?.();
        return Boolean(updated);
    };

    actionScope.querySelector('[data-act="voice-edit-slot"]')?.addEventListener('click', () => {
        const draftSnap = readDraftFromForm();
        const contextText = (isExtra && typeof extraTarget?.sourceText === 'string')
            ? extraTarget.sourceText
            : String(chat?.[mesId]?.extra?.display_text || chat?.[mesId]?.mes || '');
        openVoiceSlotEditDialog({
            doc: d,
            isIframeMode,
            slot: draftSnap,
            paragraphs,
            contextText,
            defaultLang: draftSnap.utterance.lang || 'auto',
            onApply: applyEditedVoiceSlot,
        });
    });

    actionScope.querySelector('[data-act="save-generate"]')?.addEventListener('click', async () => {
        if (!saveDraft()) {
            notify('保存槽位失败', 'error');
            return;
        }
        closeModal();
        if (isExtra) {
            await synthesizeExtraSlotVoice(mesId, extraTarget.genName, outerSwipeId, extraTarget.extraVersionId, planSwipeId, slotId, { autoPlay: true });
        } else {
            await synthesizeSlotVoice(mesId, outerSwipeId, planSwipeId, slotId, { autoPlay: true });
        }
    });

    if (!isIframeMode && popup) {
        await popup.show();
    }
}
