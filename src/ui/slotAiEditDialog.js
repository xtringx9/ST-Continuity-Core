// src/ui/slotAiEditDialog.js
// 槽位编辑弹窗内独立的「AI 修改」流程（原生 <dialog>.showModal()，兼容 ST 宿主页与 iframe，零 backdrop-filter）：
// 模板读取自「生图」提示词组（slotEditDefaultPromptId / 「槽位修改」标签），用户输入要求置于模板最前。

import configManager from '../singleton/configManager.js';
import { IMAGE_GEN_NAME } from '../core/floorModuleStore.js';
import { resolveAsyncConfig } from '../services/asyncConfigResolver.js';
import { aiCaller } from '../services/aiCaller.js';
import {
    beginExternalGenerationRecord,
    finishExternalGenerationRecord,
} from '../services/moduleAiGenerator.js';
import {
    ready as promptLibraryReady,
} from '../singleton/promptLibraryStore.js';
import {
    IMAGE_PROMPT_PURPOSE_TAGS,
    collectImageGroupPromptCandidates,
    setImageFeatureDefaultPromptId,
    ensureDefaultSlotEditPromptInImageGroup,
} from '../services/promptLibraryService.js';
import {
    DEFAULT_SLOT_EDIT_PROMPT_LABEL,
    buildDefaultSlotEditPrompt,
    expandSlotEditPrompt,
} from '../services/image/imagePlanPromptCore.js';
import { parseImagePlanText, serializeImagePlanToTags } from '../services/image/imagePlanParser.js';
import {
    buildActiveCharsOnlyText,
    buildActiveOutfitsOnlyText,
    resolveCharacterRefForParser,
    resolveOutfitRefForParser,
} from '../services/image/characterResolver.js';
import { resolvePreset } from '../services/image/presetResolver.js';
import { showToast } from '../shared/Toast.js';
import { errorLog } from '../utils/logger.js';

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function collectSlotEditPromptCandidates() {
    const pinnedId = String(configManager.getImageConfig()?.prompt?.slotEditDefaultPromptId || '').trim();
    return collectImageGroupPromptCandidates({
        purposeTag: IMAGE_PROMPT_PURPOSE_TAGS.slotEdit,
        pinnedPromptId: pinnedId,
        defaultLabel: DEFAULT_SLOT_EDIT_PROMPT_LABEL,
    });
}

function formatSlotBrief(slot) {
    if (!slot) return '(空)';
    const lines = [];
    lines.push(`画幅: ${slot.prompt?.size || '默认'}`);
    lines.push(`场景: ${slot.prompt?.scene || '(空)'}`);
    if (slot.prompt?.neg) lines.push(`负面: ${slot.prompt.neg}`);
    const chars = Array.isArray(slot.prompt?.characters) ? slot.prompt.characters : [];
    lines.push(`角色数: ${chars.length}`);
    chars.forEach((c, i) => {
        const refTxt = c.ref
            ? `ref:${c.ref.name || c.ref.charId}${c.ref.outfit ? ` [outfit:${c.ref.outfit}]` : ''} (${c.ref.view}/${c.ref.head}/${c.ref.upper}/${c.ref.lower})`
            : '普通标签';
        lines.push(`  #${i + 1} ${refTxt}${c.pos ? ` @${c.pos}` : ''}: ${(c.tags || '').slice(0, 90)}`);
    });
    return lines.join('\n');
}

/**
 * 打开独立「AI 修改当前槽位」弹窗
 * @param {Object} params
 * @param {Document} params.doc
 * @param {boolean} [params.isIframeMode=false]
 * @param {Object} params.slot 当前槽位草稿
 * @param {Array} [params.paragraphs=[]]
 * @param {string} [params.contextText=''] 当前楼层/番外正文
 * @param {string} [params.defaultSize='832x1216']
 * @param {(updatedSlot: Object, options: { keepAnchor: boolean }) => void} params.onApply
 */
export async function openSlotAiEditDialog({
    doc = document,
    isIframeMode = false,
    slot,
    paragraphs = [],
    contextText = '',
    defaultSize = '832x1216',
    onApply,
} = {}) {
    if (!doc?.body || !slot) return;
    const notify = (msg, kind) => (isIframeMode ? showToast(doc, msg, kind) : showToast(msg, kind));
    const btnPrimary = isIframeMode ? 'btn-primary' : 'menu_button interactable';
    const btnSecondary = isIframeMode ? 'btn-secondary' : 'menu_button interactable';

    await promptLibraryReady().catch(() => {});
    await ensureDefaultSlotEditPromptInImageGroup().catch(() => {});

    doc.querySelector('dialog.ccore-slot-ai-edit-dlg')?.remove();

    const candidates = collectSlotEditPromptCandidates();
    let parsedSlot = null;
    let generating = false;

    const templateOpts = [
        ...candidates.map((p, idx) => (
            `<option value="${escapeHtml(p.id)}"${idx === 0 ? ' selected' : ''}>[${escapeHtml(p.groupName)}] ${escapeHtml(p.label)}${p.isPinnedDefault ? ' (默认)' : (p.isPurposeMatch ? ' ★' : '')}</option>`
        )),
        `<option value="__BUILTIN__"${candidates.length === 0 ? ' selected' : ''}>内置默认（${escapeHtml(DEFAULT_SLOT_EDIT_PROMPT_LABEL)}）</option>`,
    ].join('');

    const dlg = doc.createElement('dialog');
    dlg.className = `ccore-slot-ai-edit-dlg${isIframeMode ? ' np-field-dialog' : ' ccore-st-popup'}`;
    dlg.style.width = 'min(660px, 94vw)';
    dlg.style.maxHeight = '88vh';
    dlg.style.padding = '0';
    dlg.style.borderRadius = '8px';
    dlg.style.overflow = 'hidden';

    dlg.innerHTML = `
        <div style="display:flex;flex-direction:column;max-height:88vh;">
            <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid rgba(128,128,128,0.22);gap:8px;">
                <strong style="font-size:14px;">✨ AI 修改槽位 · ${escapeHtml(slot.slotId || '')}</strong>
                <button type="button" class="${btnSecondary}" data-act="close" style="padding:2px 8px;margin:0;width:auto;">✕</button>
            </div>
            <div style="padding:12px 14px;overflow-y:auto;display:flex;flex-direction:column;gap:10px;flex:1 1 auto;">
                <div style="display:flex;flex-direction:column;gap:4px;">
                    <label style="font-size:12px;font-weight:600;">修改要求</label>
                    <textarea data-el="request" rows="3" placeholder="例如：改成背影视角、加强夕阳逆光氛围、去掉眼镜、画幅改为横图 1216x832…" style="width:100%;box-sizing:border-box;resize:vertical;"></textarea>
                </div>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                    <label style="font-size:12px;white-space:nowrap;">提示词模板</label>
                    <select data-el="template" style="flex:1 1 200px;min-width:0;">${templateOpts}</select>
                    <button type="button" class="${btnSecondary}" data-act="pin" style="white-space:nowrap;font-size:11px;padding:3px 8px;margin:0;width:auto;">设为默认</button>
                </div>
                <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:12px;">
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                        <input type="checkbox" data-el="include-context" checked />
                        <span>附带当前楼层/番外正文参考</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                        <input type="checkbox" data-el="keep-anchor" checked />
                        <span>保留原段落定位</span>
                    </label>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                    <span data-el="status" style="font-size:12px;opacity:0.8;"></span>
                    <button type="button" class="${btnPrimary}" data-act="generate" style="white-space:nowrap;margin:0;width:auto;">生成修改</button>
                </div>
                <div data-el="diff-wrap" style="display:none;flex-direction:column;gap:8px;border-top:1px solid rgba(128,128,128,0.22);padding-top:10px;">
                    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                        <div style="display:flex;flex-direction:column;gap:4px;">
                            <span style="font-size:11px;font-weight:600;opacity:0.75;">修改前</span>
                            <pre data-el="before-pre" style="margin:0;padding:8px;font-size:11px;white-space:pre-wrap;word-break:break-word;border:1px solid rgba(128,128,128,0.25);border-radius:6px;max-height:180px;overflow:auto;"></pre>
                        </div>
                        <div style="display:flex;flex-direction:column;gap:4px;">
                            <span style="font-size:11px;font-weight:600;">修改后预览</span>
                            <pre data-el="after-pre" style="margin:0;padding:8px;font-size:11px;white-space:pre-wrap;word-break:break-word;border:1px solid rgba(128,128,128,0.35);border-radius:6px;max-height:180px;overflow:auto;"></pre>
                        </div>
                    </div>
                    <details style="font-size:11px;">
                        <summary style="cursor:pointer;opacity:0.8;">查看 LLM 原始返回</summary>
                        <pre data-el="raw-pre" style="margin:6px 0 0;padding:8px;white-space:pre-wrap;word-break:break-word;border:1px solid rgba(128,128,128,0.2);border-radius:6px;max-height:140px;overflow:auto;"></pre>
                    </details>
                </div>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px;padding:10px 14px;border-top:1px solid rgba(128,128,128,0.22);">
                <button type="button" class="${btnSecondary}" data-act="cancel" style="margin:0;width:auto;">取消</button>
                <button type="button" class="${btnPrimary}" data-act="apply" disabled style="margin:0;width:auto;">应用到当前槽位</button>
            </div>
        </div>
    `;

    const reqTa = dlg.querySelector('[data-el="request"]');
    const tplSel = dlg.querySelector('[data-el="template"]');
    const includeCtxCb = dlg.querySelector('[data-el="include-context"]');
    const keepAnchorCb = dlg.querySelector('[data-el="keep-anchor"]');
    const statusEl = dlg.querySelector('[data-el="status"]');
    const genBtn = dlg.querySelector('[data-act="generate"]');
    const applyBtn = dlg.querySelector('[data-act="apply"]');
    const diffWrap = dlg.querySelector('[data-el="diff-wrap"]');
    const beforePre = dlg.querySelector('[data-el="before-pre"]');
    const afterPre = dlg.querySelector('[data-el="after-pre"]');
    const rawPre = dlg.querySelector('[data-el="raw-pre"]');

    const close = () => {
        try { if (dlg.open) dlg.close(); } catch { /* 忽略 */ }
        dlg.remove();
    };

    dlg.querySelector('[data-act="pin"]')?.addEventListener('click', () => {
        const val = String(tplSel?.value || '').trim();
        if (!val || val === '__BUILTIN__') {
            notify('内置回退模板无需设为默认', 'info');
            return;
        }
        setImageFeatureDefaultPromptId('slotEditDefaultPromptId', val);
        notify('已设为「槽位修改默认提示词」', 'success');
    });

    genBtn?.addEventListener('click', async () => {
        if (generating) return;
        const userRequest = String(reqTa?.value || '').trim();
        if (!userRequest) {
            notify('请先填写修改要求', 'warning');
            reqTa?.focus();
            return;
        }

        generating = true;
        genBtn.disabled = true;
        if (applyBtn) applyBtn.disabled = true;
        if (statusEl) statusEl.textContent = '正在请求 LLM 生成槽位修改…';

        const chosenTplId = String(tplSel?.value || '');
        const hitTpl = candidates.find(c => c.id === chosenTplId) || null;
        const templateText = hitTpl?.content || buildDefaultSlotEditPrompt();
        const currentSlotText = serializeImagePlanToTags({ slots: [slot] });
        const charsOnlyText = buildActiveCharsOnlyText();
        const outfitsOnlyText = buildActiveOutfitsOnlyText();
        const charLibText = [charsOnlyText, outfitsOnlyText].filter(Boolean).join('\n');
        const safeContext = includeCtxCb?.checked ? String(contextText || '').slice(0, 6000) : '';

        const finalPrompt = expandSlotEditPrompt(templateText, {
            userRequest,
            currentSlotText,
            charLibText,
            charsOnlyText,
            outfitsOnlyText,
            contextText: safeContext,
            defaultSize,
        });

        const asyncCfg = resolveAsyncConfig(IMAGE_GEN_NAME);
        const runId = beginExternalGenerationRecord({
            generatorName: IMAGE_GEN_NAME,
            sourceLabel: `槽位AI修改::${slot.slotId || ''}`,
            kind: 'text',
            debugData: { prompt: finalPrompt },
        });

        try {
            const res = await aiCaller.call({
                mode: 'raw',
                prompt: [{ role: 'user', content: finalPrompt }],
                customApi: asyncCfg.useIndependentApi ? asyncCfg.customApi : null,
            });
            const replyText = String(res?.text || '');

            finishExternalGenerationRecord(runId, {
                status: 'saved',
                debugData: { prompt: res?.debug?.prompt || finalPrompt, response: replyText, apiUsed: res?.debug?.apiUsed },
            });

            const parsed = parseImagePlanText(replyText, {
                paragraphs,
                defaultSize,
                resolvePresetId: (nameOrId) => resolvePreset(nameOrId, { fallbackToDefault: false }),
                resolveCharacterRef: resolveCharacterRefForParser,
                resolveOutfitRef: resolveOutfitRefForParser,
            });

            if (!parsed.slots || parsed.slots.length === 0) {
                parsedSlot = null;
                if (statusEl) statusEl.textContent = `未解析到有效 <ccore_image> 槽位：${(parsed.errors || []).join('；') || '请调整修改要求重试'}`;
                if (rawPre) rawPre.textContent = replyText;
                if (diffWrap) diffWrap.style.display = 'flex';
                return;
            }

            parsedSlot = parsed.slots[0];
            if (beforePre) beforePre.textContent = formatSlotBrief(slot);
            if (afterPre) afterPre.textContent = formatSlotBrief(parsedSlot);
            if (rawPre) rawPre.textContent = replyText;
            if (diffWrap) diffWrap.style.display = 'flex';
            if (applyBtn) applyBtn.disabled = false;
            if (statusEl) statusEl.textContent = '已生成修改预览，确认无误后点击「应用到当前槽位」。';
        } catch (err) {
            errorLog('[SlotAiEditDialog]', err);
            finishExternalGenerationRecord(runId, {
                status: 'error',
                debugData: { prompt: err?.debugInfo?.prompt || finalPrompt, response: err?.debugInfo?.response || '' },
                note: err?.message || String(err),
            });
            if (statusEl) statusEl.textContent = `生成失败：${err?.message || err}`;
            notify(`AI 修改失败：${err?.message || err}`, 'error');
        } finally {
            generating = false;
            genBtn.disabled = false;
        }
    });

    applyBtn?.addEventListener('click', () => {
        if (!parsedSlot) return;
        onApply?.(parsedSlot, { keepAnchor: Boolean(keepAnchorCb?.checked) });
        close();
    });

    dlg.querySelectorAll('[data-act="close"], [data-act="cancel"]').forEach(b => b.addEventListener('click', close));
    dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });

    doc.body.appendChild(dlg);
    dlg.showModal();
    reqTa?.focus();
}
