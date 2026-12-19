// src/features/image-studio/CharacterAiAssistant.js
// 角色库 AI 辅助建卡与改字段弹窗（原生 <dialog>.showModal()，零 backdrop-filter）：
//   1) 从「生图」提示词组读取角色库 AI 模板（支持自定义选择）
//   2) 动态注入当前 Schema 与角色现有/继承字段，解析 LLM 返回的 [char_meta|...] / [field|...]
//   3) 展示逐字段 Diff、支持勾选/切换覆盖或追加去重/就地微调后确认入库

import configManager from '../../singleton/configManager.js';
import { IMAGE_GEN_NAME } from '../../core/floorModuleStore.js';
import { resolveAsyncConfig } from '../../services/asyncConfigResolver.js';
import { aiCaller } from '../../services/aiCaller.js';
import {
    beginExternalGenerationRecord,
    finishExternalGenerationRecord,
} from '../../services/moduleAiGenerator.js';
import {
    ready as promptLibraryReady,
} from '../../singleton/promptLibraryStore.js';
import {
    IMAGE_PROMPT_PURPOSE_TAGS,
    collectImageGroupPromptCandidates,
    setImageFeatureDefaultPromptId,
    ensureDefaultCharacterAiPromptInImageGroup,
} from '../../services/promptLibraryService.js';
import {
    FIELD_GROUP_LABELS,
    createCharacterId,
    listCharacterGroups,
    normalizeCharacterEntry,
} from '../../services/image/imageCharacterModel.js';
import {
    DEFAULT_CHAR_AI_PROMPT_LABEL,
    buildDefaultCharacterAiPrompt,
    buildCharacterFieldSchemaText,
    buildCharacterCurrentContextText,
    expandCharacterAiPrompt,
    parseCharacterAiOutput,
    planCharacterAiApply,
    buildOutfitCompanionPromptAddon,
    parseCharacterAndOutfitAiOutput,
} from '../../services/image/characterAiPromptCore.js';
import {
    createOutfitId,
    normalizeOutfitEntry,
} from '../../services/image/imageOutfitModel.js';
import {
    ready as outfitStoreReady,
    getImageOutfitStoreError,
    upsertOutfit,
    saveImageOutfitStoreNow,
    getOutfitBindings,
    setOutfitCardDefaultBinding,
} from '../../singleton/imageOutfitStore.js';
import {
    getImageCharacterStore,
    getImageCharacterStoreError,
    upsertCharacter,
    saveImageCharacterStoreNow,
} from '../../singleton/imageCharacterStore.js';
import { listRealCharacters, getCurrentChatInfo, loadCharacterProfileSources } from '../../core/foreignChatData.js';
import { showToast } from '../../shared/Toast.js';
import { errorLog } from '../../utils/logger.js';

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function collectCharAiPromptCandidates() {
    const pinnedId = String(configManager.getImageConfig()?.prompt?.charAiPromptId || '').trim();
    return collectImageGroupPromptCandidates({
        purposeTag: IMAGE_PROMPT_PURPOSE_TAGS.character,
        pinnedPromptId: pinnedId,
        defaultLabel: DEFAULT_CHAR_AI_PROMPT_LABEL,
    });
}

/**
 * 打开角色库 AI 建卡 / 改字段弹窗
 * @param {Document} doc
 * @param {Object} [options]
 * @param {'create'|'edit'} [options.mode]
 * @param {Object|null} [options.character]
 * @param {string} [options.defaultGroup]
 * @param {(savedChar: Object) => void} [options.onApplied]
 */
export async function openCharacterAiAssistant(doc, {
    mode = 'create',
    character = null,
    defaultGroup = '',
    activeCardKey = '',
    onApplied,
} = {}) {
    if (!doc || !doc.body) return;
    if (getImageCharacterStoreError()) {
        showToast(doc, '角色库读取失败，当前处于防误覆盖保护态。', 'error');
        return;
    }

    await promptLibraryReady().catch(() => {});
    await ensureDefaultCharacterAiPromptInImageGroup().catch(() => {});

    doc.querySelector('dialog.np-char-ai-dialog')?.remove();

    const store = getImageCharacterStore();
    const fields = Array.isArray(store.fields) ? store.fields : [];
    const allChars = Array.isArray(store.characters) ? store.characters : [];
    const existingGroups = listCharacterGroups(allChars);
    const hasTargetChar = Boolean(character && character.id);
    let currentMode = (mode === 'edit' && hasTargetChar) ? 'edit' : 'create';

    const promptCandidates = collectCharAiPromptCandidates();
    let parsedResult = null;
    let selectionState = {};
    let applyMetaState = { name: !hasTargetChar || currentMode === 'create', aliases: true, group: currentMode === 'create' };
    let companionOutfitState = { enabled: true, name: '' };
    let generating = false;

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-chatu8-import-dialog np-char-ai-dialog';

    const templateOpts = [
        ...promptCandidates.map((p, idx) => (
            `<option value="${escapeHtml(p.id)}"${idx === 0 ? ' selected' : ''}>[${escapeHtml(p.groupName)}] ${escapeHtml(p.label)}${p.isPinnedDefault ? ' (默认)' : (p.isPurposeMatch ? ' ★' : '')}</option>`
        )),
        `<option value="__BUILTIN__"${promptCandidates.length === 0 ? ' selected' : ''}>内置默认（角色库默认提示词）</option>`,
    ].join('');

    const groupOpts = [
        '<option value="">未分组</option>',
        ...existingGroups.map(g => (
            `<option value="${escapeHtml(g)}"${g === defaultGroup ? ' selected' : ''}>${escapeHtml(g)}</option>`
        )),
        '<option value="__NEW__">+ 新建分组…</option>',
    ].join('');

    const baseOpts = [
        '<option value="">独立角色（不继承基底）</option>',
        ...allChars.map(c => (
            `<option value="${escapeHtml(c.id)}">${escapeHtml(c.group ? `[${c.group}] ` : '')}${escapeHtml(c.name)}</option>`
        )),
    ].join('');

    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>AI 辅助建卡 / 修改角色字段</h3>
            </div>
            <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="np-field-dialog-body">
            <div class="np-char-ai-top-bar">
                <div class="np-char-ai-mode-tabs">
                    <button type="button" class="btn-secondary" data-mode="create">AI 新建角色</button>
                    <button type="button" class="btn-secondary" data-mode="edit" ${hasTargetChar ? '' : 'disabled title="当前未选中角色"'}>修改当前角色${hasTargetChar ? `（${escapeHtml(character.name || '')}）` : ''}</button>
                </div>
                <div class="form-group form-stacked" style="flex:1 1 220px;min-width:0;">
                    <label>提示词模板（来自「生图」组 · 可单独设默认）</label>
                    <div style="display:flex;gap:6px;align-items:center;">
                        <select data-el="template" style="flex:1;min-width:0;">${templateOpts}</select>
                        <button type="button" class="btn-secondary" data-act="pin-template" title="将所选条目设为角色库 AI 建卡的默认提示词" style="white-space:nowrap;padding:4px 8px;font-size:11px;">设为默认</button>
                    </div>
                </div>
            </div>

            <div class="np-chatu8-import-controls np-char-ai-create-opts" data-el="create-opts">
                <div class="form-group form-stacked">
                    <label>目标分组 / 世界观</label>
                    <select data-opt="group-select">${groupOpts}</select>
                    <input type="text" data-opt="group-custom" placeholder="输入新分组名…" style="display:none;margin-top:4px;" />
                </div>
                <div class="form-group form-stacked">
                    <label>继承基底角色（可选）</label>
                    <select data-opt="extends-select">${baseOpts}</select>
                </div>
                <div class="form-group form-stacked" style="justify-content:flex-end;gap:4px;">
                    <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;">
                        <input type="checkbox" data-opt="only-empty" />
                        <span>仅补全当前空字段（保留已有值）</span>
                    </label>
                    <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;">
                        <input type="checkbox" data-opt="with-outfit"${currentMode === 'create' ? ' checked' : ''} />
                        <span>同时生成一套默认服装</span>
                    </label>
                </div>
            </div>

            <div class="form-group form-stacked">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
                    <label style="margin:0;">需求说明与角色参考资料</label>
                    <button type="button" class="btn-secondary" data-act="toggle-profile" style="height:24px;padding:0 8px;font-size:11px;">+ 导入角色资料</button>
                </div>
                <div class="np-char-ai-profile-panel" data-el="profile-panel" style="display:none;margin-bottom:6px;">
                    <div class="np-char-ai-profile-row">
                        <select data-el="profile-char"></select>
                        <button type="button" class="btn-secondary" data-act="profile-load">加载资料</button>
                    </div>
                    <input type="text" data-el="profile-filter" placeholder="筛选条目…" style="display:none;font-size:12px;height:26px;" />
                    <div class="np-char-ai-profile-list" data-el="profile-list" style="display:none;"></div>
                    <div class="np-char-ai-profile-foot">
                        <span class="np-char-ai-profile-status" data-el="profile-status">选择角色卡后点击「加载资料」</span>
                        <button type="button" class="btn-secondary" data-act="profile-cancel">取消</button>
                        <button type="button" class="btn-primary" data-act="profile-insert" disabled>插入所选资料</button>
                    </div>
                </div>
                <textarea rows="5" data-el="request" placeholder="例如：把日常服改为冬季深蓝校服配红围巾；补充背面双马尾发饰；若为新建角色请贴入外貌与性格设定…"></textarea>
            </div>

            <div class="np-avatar-gen-run-bar">
                <span data-el="status" style="font-size:12px;color:var(--text-secondary,#6b7280);"></span>
                <button type="button" class="btn-primary" data-act="generate">✨ 生成字段建议</button>
            </div>

            <div data-el="diff-wrap" style="display:none;" class="np-char-ai-diff-wrap"></div>

            <details class="np-avatar-gen-debug" data-el="raw-wrap" style="display:none;">
                <summary>查看 AI 原始输出</summary>
                <pre data-el="raw-text"></pre>
            </details>
        </div>
        <div class="np-field-dialog-foot">
            <div class="np-field-dialog-foot-left">
                <span data-el="summary" style="font-size:12px;color:var(--text-secondary,#4b5563);">等待生成字段建议…</span>
            </div>
            <div class="np-field-dialog-foot-right">
                <button type="button" class="btn-secondary" data-act="cancel">取消</button>
                <button type="button" class="btn-primary" data-act="apply" disabled>确认写入角色库</button>
            </div>
        </div>
    `;

    const requestEl = dialog.querySelector('[data-el="request"]');
    const templateSel = dialog.querySelector('[data-el="template"]');
    const pinTemplateBtn = dialog.querySelector('[data-act="pin-template"]');
    pinTemplateBtn?.addEventListener('click', () => {
        const val = templateSel?.value || '';
        if (!val || val === '__BUILTIN__') {
            setImageFeatureDefaultPromptId('charAiPromptId', '');
            showToast(doc, '已恢复使用角色库内置/标签默认提示词', 'info');
            return;
        }
        setImageFeatureDefaultPromptId('charAiPromptId', val);
        const picked = promptCandidates.find(p => p.id === val);
        showToast(doc, `已设为角色库默认提示词：${picked?.label || val}`, 'success');
    });
    const createOptsEl = dialog.querySelector('[data-el="create-opts"]');
    const groupSel = dialog.querySelector('[data-opt="group-select"]');
    const groupCustom = dialog.querySelector('[data-opt="group-custom"]');
    const extendsSel = dialog.querySelector('[data-opt="extends-select"]');
    const onlyEmptyCb = dialog.querySelector('[data-opt="only-empty"]');
    const withOutfitCb = dialog.querySelector('[data-opt="with-outfit"]');
    const genBtn = dialog.querySelector('[data-act="generate"]');
    const statusEl = dialog.querySelector('[data-el="status"]');
    const diffWrap = dialog.querySelector('[data-el="diff-wrap"]');
    const rawWrap = dialog.querySelector('[data-el="raw-wrap"]');
    const rawTextEl = dialog.querySelector('[data-el="raw-text"]');
    const summaryEl = dialog.querySelector('[data-el="summary"]');
    const applyBtn = dialog.querySelector('[data-act="apply"]');

    const syncModeUi = () => {
        dialog.querySelectorAll('[data-mode]').forEach(btn => {
            const active = btn.getAttribute('data-mode') === currentMode;
            btn.classList.toggle('btn-primary', active);
            btn.classList.toggle('btn-secondary', !active);
        });
        if (createOptsEl) {
            const showGroupAndBase = currentMode === 'create';
            if (groupSel?.closest('.form-group')) groupSel.closest('.form-group').style.display = showGroupAndBase ? '' : 'none';
            if (extendsSel?.closest('.form-group')) extendsSel.closest('.form-group').style.display = showGroupAndBase ? '' : 'none';
        }
        applyMetaState.name = currentMode === 'create';
        applyMetaState.group = currentMode === 'create';
        if (withOutfitCb) withOutfitCb.checked = currentMode === 'create';
    };

    const getWorkingBaseChar = () => {
        if (currentMode === 'edit' && hasTargetChar) return character;
        return null;
    };

    const getChosenGroupName = () => {
        const val = groupSel?.value || '';
        return val === '__NEW__' ? String(groupCustom?.value || '').trim() : val;
    };

    const renderDiffPreview = () => {
        if (!diffWrap || !parsedResult) return;
        const baseChar = getWorkingBaseChar();
        const plan = planCharacterAiApply(baseChar, parsedResult, selectionState, {
            fields,
            applyMeta: applyMetaState,
            fallbackGroup: getChosenGroupName(),
            fallbackExtendsCharId: currentMode === 'create' ? (extendsSel?.value || '') : '',
        });

        const meta = parsedResult.meta || {};
        const unmapped = parsedResult.unmapped || [];

        const metaParts = [];
        if (meta.name) {
            metaParts.push(`
                <label class="np-char-ai-meta-chip">
                    <input type="checkbox" data-meta="name" ${applyMetaState.name ? 'checked' : ''} />
                    <span>角色名: <b>${escapeHtml(meta.name)}</b></span>
                </label>
            `);
        }
        if (meta.aliases?.length) {
            metaParts.push(`
                <label class="np-char-ai-meta-chip">
                    <input type="checkbox" data-meta="aliases" ${applyMetaState.aliases ? 'checked' : ''} />
                    <span>别称: <b>${escapeHtml(meta.aliases.join(', '))}</b></span>
                </label>
            `);
        }
        if (meta.group) {
            metaParts.push(`
                <label class="np-char-ai-meta-chip">
                    <input type="checkbox" data-meta="group" ${applyMetaState.group ? 'checked' : ''} />
                    <span>分组: <b>${escapeHtml(meta.group)}</b></span>
                </label>
            `);
        }

        const rowsHtml = plan.rows.length > 0
            ? plan.rows.map(r => {
                const badgeText = r.status === 'added' ? '新增' : (r.status === 'changed' ? '修改' : '未变');
                const badgeCls = r.status === 'added' ? 'is-added' : (r.status === 'changed' ? 'is-changed' : '');
                return `
                    <div class="np-chatu8-import-item np-char-ai-diff-row" data-diff-fid="${escapeHtml(r.fieldId)}">
                        <input type="checkbox" data-diff-check="${escapeHtml(r.fieldId)}" ${r.selected ? 'checked' : ''} style="margin-top:4px;" />
                        <div class="np-chatu8-import-main">
                            <div class="np-chatu8-import-head">
                                <strong>${escapeHtml(r.label)}</strong>
                                <code class="np-char-field-key">${escapeHtml(r.fieldId)}</code>
                                <span class="np-bind-badge">${escapeHtml(FIELD_GROUP_LABELS[r.group] || r.group)}</span>
                                <span class="np-bind-badge ${badgeCls}">${badgeText}</span>
                                <select data-diff-mode="${escapeHtml(r.fieldId)}" style="margin-left:auto;font-size:11px;padding:2px 6px;">
                                    <option value="replace"${r.mode === 'replace' ? ' selected' : ''}>覆盖原值</option>
                                    <option value="append"${r.mode === 'append' ? ' selected' : ''}>追加去重</option>
                                </select>
                            </div>
                            ${r.oldVal ? `<div class="np-chatu8-import-tags"><b>原值:</b> ${escapeHtml(r.oldVal)}</div>` : ''}
                            <textarea rows="2" class="np-char-field-input" data-diff-tags="${escapeHtml(r.fieldId)}">${escapeHtml(r.suggestedVal)}</textarea>
                        </div>
                    </div>
                `;
            }).join('')
            : '<div class="np-char-list-empty">未从 AI 输出中解析出有效 `[field|id:...|tags:...]` 字段，可展开下方原始输出排查。</div>';

        const unmappedHtml = unmapped.length > 0
            ? `<div class="np-imgcfg-warn">未识别字段（已跳过，可手动复制）：${unmapped.map(u => `${escapeHtml(u.rawId)}: ${escapeHtml(u.tags)}`).join('；')}</div>`
            : '';

        const outfitDraft = parsedResult.outfitDraft || null;
        let companionOutfitHtml = '';
        if (outfitDraft) {
            const fieldEntries = Object.entries(outfitDraft.fields || {}).filter(([, v]) => Boolean(v));
            const previewSummary = fieldEntries.map(([k, v]) => `${k}: ${v}`).join('\n');
            companionOutfitHtml = `
                <div class="np-char-ai-companion-outfit" style="margin-top:8px;padding:8px 10px;border:1px solid rgba(128,128,128,0.28);border-radius:6px;display:flex;flex-direction:column;gap:6px;">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;font-weight:600;">
                            <input type="checkbox" data-outfit-opt="enable"${companionOutfitState.enabled ? ' checked' : ''} />
                            <span>同步新建并设为默认服装</span>
                        </label>
                        <input type="text" class="np-char-field-input" data-outfit-opt="name" value="${escapeHtml(companionOutfitState.name || outfitDraft.name || '')}" placeholder="服装名称…" style="flex:1 1 160px;min-width:120px;font-size:12px;height:26px;" />
                        <span class="np-bind-badge">${fieldEntries.length} 个服装字段</span>
                    </div>
                    <pre style="margin:0;padding:6px 8px;font-size:11px;white-space:pre-wrap;word-break:break-word;opacity:0.85;border-radius:4px;background:rgba(128,128,128,0.08);max-height:110px;overflow:auto;">${escapeHtml(previewSummary || '（无有效字段）')}</pre>
                </div>
            `;
        }

        diffWrap.style.display = '';
        diffWrap.innerHTML = `
            ${meta.notes ? `<div class="np-char-ai-note"><b>AI 说明：</b>${escapeHtml(meta.notes)}</div>` : ''}
            ${metaParts.length ? `<div class="np-char-ai-meta-bar">${metaParts.join('')}</div>` : ''}
            ${unmappedHtml}
            <div class="np-chatu8-import-list">${rowsHtml}</div>
            ${companionOutfitHtml}
        `;

        diffWrap.querySelector('[data-outfit-opt="enable"]')?.addEventListener('change', (e) => {
            companionOutfitState.enabled = Boolean(e.target.checked);
        });
        diffWrap.querySelector('[data-outfit-opt="name"]')?.addEventListener('input', (e) => {
            companionOutfitState.name = String(e.target.value || '');
        });

        diffWrap.querySelectorAll('[data-meta]').forEach(cb => {
            cb.addEventListener('change', () => {
                applyMetaState[cb.getAttribute('data-meta')] = cb.checked;
            });
        });
        diffWrap.querySelectorAll('[data-diff-check]').forEach(cb => {
            cb.addEventListener('change', () => {
                const fid = cb.getAttribute('data-diff-check');
                selectionState[fid] = { ...(selectionState[fid] || {}), selected: cb.checked };
                updateApplySummary();
            });
        });
        diffWrap.querySelectorAll('[data-diff-mode]').forEach(sel => {
            sel.addEventListener('change', () => {
                const fid = sel.getAttribute('data-diff-mode');
                selectionState[fid] = { ...(selectionState[fid] || {}), mode: sel.value };
                updateApplySummary();
            });
        });
        diffWrap.querySelectorAll('[data-diff-tags]').forEach(ta => {
            ta.addEventListener('input', () => {
                const fid = ta.getAttribute('data-diff-tags');
                selectionState[fid] = { ...(selectionState[fid] || {}), tags: ta.value };
                updateApplySummary();
            });
        });

        updateApplySummary();
    };

    const updateApplySummary = () => {
        if (!parsedResult) {
            if (summaryEl) summaryEl.textContent = '等待生成字段建议…';
            if (applyBtn) applyBtn.disabled = true;
            return;
        }
        const plan = planCharacterAiApply(getWorkingBaseChar(), parsedResult, selectionState, {
            fields,
            applyMeta: applyMetaState,
            fallbackGroup: getChosenGroupName(),
            fallbackExtendsCharId: currentMode === 'create' ? (extendsSel?.value || '') : '',
        });
        const checkedRows = plan.rows.filter(r => r.selected).length;
        if (summaryEl) {
            summaryEl.textContent = `解析 ${plan.rows.length} 个字段，已勾选 ${checkedRows} 个（将实际变更 ${plan.appliedCount} 个）`;
        }
        if (applyBtn) {
            applyBtn.disabled = currentMode === 'edit' ? (plan.appliedCount === 0 && !applyMetaState.name && !applyMetaState.aliases) : (checkedRows === 0);
        }
    };

    dialog.querySelectorAll('[data-mode]').forEach(btn => {
        btn.addEventListener('click', () => {
            const nextMode = btn.getAttribute('data-mode');
            if (nextMode === 'edit' && !hasTargetChar) return;
            currentMode = nextMode;
            syncModeUi();
            if (parsedResult) renderDiffPreview();
        });
    });

    groupSel?.addEventListener('change', (e) => {
        const isNew = e.target.value === '__NEW__';
        if (groupCustom) groupCustom.style.display = isNew ? '' : 'none';
        if (isNew) groupCustom?.focus();
    });

    const profilePanel = dialog.querySelector('[data-el="profile-panel"]');
    const profileCharSel = dialog.querySelector('[data-el="profile-char"]');
    const profileFilterEl = dialog.querySelector('[data-el="profile-filter"]');
    const profileListEl = dialog.querySelector('[data-el="profile-list"]');
    const profileStatusEl = dialog.querySelector('[data-el="profile-status"]');
    const profileLoadBtn = dialog.querySelector('[data-act="profile-load"]');
    const profileInsertBtn = dialog.querySelector('[data-act="profile-insert"]');
    let profileEntryDefs = [];
    let profileLoadedCharName = '';

    const populateProfileChars = () => {
        if (!profileCharSel) return;
        const chars = listRealCharacters();
        const cur = getCurrentChatInfo();
        profileCharSel.innerHTML = '';
        if (chars.length === 0) {
            const opt = doc.createElement('option');
            opt.value = '';
            opt.textContent = '（未检测到可用角色卡）';
            profileCharSel.appendChild(opt);
            return;
        }
        for (const c of chars) {
            const opt = doc.createElement('option');
            opt.value = c.name;
            opt.textContent = c.name;
            profileCharSel.appendChild(opt);
        }
        if (cur?.charName && chars.some(c => c.name === cur.charName)) {
            profileCharSel.value = cur.charName;
        }
    };

    const syncProfileInsertBtn = () => {
        if (!profileInsertBtn) return;
        const cnt = profileListEl ? profileListEl.querySelectorAll('input[type="checkbox"]:checked').length : 0;
        profileInsertBtn.disabled = cnt === 0;
        profileInsertBtn.textContent = cnt > 0 ? `插入所选 (${cnt})` : '插入所选资料';
    };

    dialog.querySelector('[data-act="toggle-profile"]')?.addEventListener('click', () => {
        if (!profilePanel) return;
        const willOpen = profilePanel.style.display === 'none';
        profilePanel.style.display = willOpen ? '' : 'none';
        if (willOpen && profileCharSel && profileCharSel.options.length === 0) {
            populateProfileChars();
        }
    });

    dialog.querySelector('[data-act="profile-cancel"]')?.addEventListener('click', () => {
        if (profilePanel) profilePanel.style.display = 'none';
    });

    profileFilterEl?.addEventListener('input', () => {
        const kw = String(profileFilterEl.value || '').trim().toLowerCase();
        for (const def of profileEntryDefs) {
            def.rowEl.style.display = !kw || def.searchText.includes(kw) ? '' : 'none';
        }
    });

    profileLoadBtn?.addEventListener('click', async () => {
        const charName = String(profileCharSel?.value || '').trim();
        if (!charName) {
            showToast(doc, '请先选择角色卡', 'warning');
            return;
        }
        profileLoadBtn.disabled = true;
        if (profileStatusEl) profileStatusEl.textContent = '加载中…';
        try {
            const sources = await loadCharacterProfileSources(charName);
            profileLoadedCharName = charName;
            profileEntryDefs = [];
            if (profileListEl) profileListEl.innerHTML = '';

            const addEntryRow = (label, content, searchExtra = '') => {
                if (!profileListEl) return;
                const row = doc.createElement('label');
                row.className = 'np-char-ai-profile-item';
                row.title = String(content || '').slice(0, 300);
                const cb = doc.createElement('input');
                cb.type = 'checkbox';
                cb.addEventListener('change', syncProfileInsertBtn);
                const span = doc.createElement('span');
                span.textContent = label;
                row.append(cb, span);
                profileListEl.appendChild(row);
                profileEntryDefs.push({
                    label,
                    content: String(content || '').trim(),
                    cb,
                    rowEl: row,
                    searchText: `${label} ${searchExtra}`.toLowerCase(),
                });
            };

            for (const f of (sources.fields || [])) {
                addEntryRow(`卡片 · ${f.label}（${f.text.length}字）`, f.text, f.text.slice(0, 120));
            }
            for (const book of (sources.books || [])) {
                const bookLabel = book.isEmbedded ? '内嵌世界书' : `${book.role} · ${book.bookName}`;
                for (const entry of (book.entries || [])) {
                    const entryName = entry.comment || `条目 ${entry.uid}`;
                    addEntryRow(
                        `${bookLabel} · ${entryName}（${entry.content.length}字）`,
                        entry.content,
                        `${(entry.keys || []).join(' ')} ${entry.content.slice(0, 120)}`,
                    );
                }
            }

            const total = profileEntryDefs.length;
            if (profileListEl) profileListEl.style.display = total > 0 ? '' : 'none';
            if (profileFilterEl) {
                profileFilterEl.value = '';
                profileFilterEl.style.display = total > 0 ? '' : 'none';
            }
            if (profileStatusEl) profileStatusEl.textContent = total > 0 ? `已加载 ${total} 项` : '没有可用资料条目';
            syncProfileInsertBtn();
        } catch (err) {
            errorLog('[CharacterAiAssistant] 加载角色资料失败:', err);
            if (profileStatusEl) profileStatusEl.textContent = `加载失败：${err?.message || err}`;
            showToast(doc, `加载角色资料失败：${err?.message || err}`, 'error');
        } finally {
            profileLoadBtn.disabled = false;
        }
    });

    profileInsertBtn?.addEventListener('click', () => {
        const picked = profileEntryDefs.filter(d => d.cb.checked && d.content);
        if (picked.length === 0) return;
        const blocks = picked.map(d => `【${d.label.replace(/（\d+字）$/, '')}】\n${d.content}`);
        const header = profileLoadedCharName ? `=== 角色资料：${profileLoadedCharName} ===\n` : '';
        const snippet = `${header}${blocks.join('\n\n')}`;
        const cur = String(requestEl?.value || '').trim();
        requestEl.value = cur ? `${cur}\n\n${snippet}` : snippet;
        if (profilePanel) profilePanel.style.display = 'none';
        showToast(doc, `已插入 ${picked.length} 条角色资料`, 'success');
    });

    onlyEmptyCb?.addEventListener('change', () => {
        if (!parsedResult) return;
        const baseFields = getWorkingBaseChar()?.fields || {};
        for (const sug of parsedResult.fieldSuggestions) {
            const alreadyFilled = Boolean(String(baseFields[sug.fieldId] || '').trim());
            const prev = selectionState[sug.fieldId] || { mode: sug.mode, tags: sug.tags };
            selectionState[sug.fieldId] = {
                ...prev,
                selected: onlyEmptyCb.checked ? !alreadyFilled : true,
            };
        }
        renderDiffPreview();
    });

    genBtn?.addEventListener('click', async () => {
        if (generating) return;
        const rawReq = String(requestEl?.value || '').trim();
        if (!rawReq) {
            showToast(doc, '请先填写需求说明或抓取角色资料', 'warning');
            requestEl?.focus();
            return;
        }

        const chosenTplId = templateSel?.value || '__BUILTIN__';
        const chosenTpl = promptCandidates.find(p => p.id === chosenTplId)?.content || buildDefaultCharacterAiPrompt();

        const baseChar = getWorkingBaseChar();
        const requestWithConstraint = onlyEmptyCb?.checked
            ? `${rawReq}\n\n（重要要求：仅补全当前空缺字段，不要修改已有非空字段）`
            : rawReq;

        const effectiveBaseForCreate = currentMode === 'create' && extendsSel?.value
            ? { id: 'draft_new', name: '新建变体', group: getChosenGroupName(), extendsCharId: extendsSel.value, fields: {}, aliases: [] }
            : baseChar;

        const schemaText = buildCharacterFieldSchemaText(fields);
        const currentText = buildCharacterCurrentContextText(effectiveBaseForCreate, fields, allChars);
        const wantsOutfit = Boolean(withOutfitCb?.checked);
        const basePrompt = expandCharacterAiPrompt(chosenTpl, { schemaText, currentText, requestText: requestWithConstraint });
        const finalPrompt = wantsOutfit ? `${basePrompt}\n${buildOutfitCompanionPromptAddon()}` : basePrompt;

        generating = true;
        genBtn.disabled = true;
        genBtn.textContent = '生成中…';
        if (statusEl) statusEl.textContent = '正在调用 AI 分析并拆分字段标签…';

        const asyncCfg = resolveAsyncConfig(IMAGE_GEN_NAME);
        const runId = beginExternalGenerationRecord({
            generatorName: IMAGE_GEN_NAME,
            sourceLabel: '工作台::角色库AI',
            kind: 'text',
            debugData: { prompt: finalPrompt },
        });

        try {
            const res = await aiCaller.call({
                mode: 'raw',
                prompt: [{ role: 'user', content: finalPrompt }],
                customApi: asyncCfg.useIndependentApi ? asyncCfg.customApi : null,
            });
            const rawReply = String(res?.text || '');
            finishExternalGenerationRecord(runId, {
                status: 'saved',
                debugData: { prompt: res?.debug?.prompt || finalPrompt, response: rawReply, apiUsed: res?.debug?.apiUsed },
            });

            if (rawWrap && rawTextEl) {
                rawWrap.style.display = '';
                rawTextEl.textContent = rawReply;
            }

            parsedResult = wantsOutfit
                ? parseCharacterAndOutfitAiOutput(rawReply, fields)
                : { ...parseCharacterAiOutput(rawReply, fields), outfitDraft: null };
            companionOutfitState = {
                enabled: Boolean(parsedResult.outfitDraft),
                name: parsedResult.outfitDraft?.name || '',
            };
            selectionState = {};
            const baseFields = baseChar?.fields || {};
            for (const sug of parsedResult.fieldSuggestions) {
                const alreadyFilled = Boolean(String(baseFields[sug.fieldId] || '').trim());
                selectionState[sug.fieldId] = {
                    selected: !(onlyEmptyCb?.checked && alreadyFilled),
                    mode: sug.mode,
                    tags: sug.tags,
                };
            }

            renderDiffPreview();
            if (statusEl) statusEl.textContent = `已完成解析（识别 ${parsedResult.fieldSuggestions.length} 个字段）`;
        } catch (err) {
            errorLog('[CharacterAiAssistant]', err);
            finishExternalGenerationRecord(runId, {
                status: 'error',
                debugData: { prompt: err?.debugInfo?.prompt || finalPrompt, response: err?.debugInfo?.response || '' },
                note: err?.message || String(err),
            });
            if (statusEl) statusEl.textContent = `生成失败：${err?.message || err}`;
            showToast(doc, `生成失败：${err?.message || err}`, 'error');
        } finally {
            generating = false;
            genBtn.disabled = false;
            genBtn.textContent = '✨ 重新生成建议';
        }
    });

    const close = () => {
        try { if (dialog.open) dialog.close(); } catch { /* 忽略 */ }
        dialog.remove();
    };

    applyBtn?.addEventListener('click', async () => {
        if (!parsedResult) return;
        const plan = planCharacterAiApply(getWorkingBaseChar(), parsedResult, selectionState, {
            fields,
            applyMeta: applyMetaState,
            fallbackGroup: getChosenGroupName(),
            fallbackExtendsCharId: currentMode === 'create' ? (extendsSel?.value || '') : '',
            createIdFn: createCharacterId,
        });

        const toSave = normalizeCharacterEntry(plan.nextChar);
        if (!toSave.name) {
            showToast(doc, '角色名称不能为空', 'warning');
            return;
        }
        try {
            let createdOutfitMsg = '';
            if (parsedResult.outfitDraft && companionOutfitState.enabled) {
                await outfitStoreReady().catch(() => {});
                if (!getImageOutfitStoreError()) {
                    const outfitName = String(companionOutfitState.name || parsedResult.outfitDraft.name || `${toSave.name}默认服装`).trim();
                    const newOutfit = normalizeOutfitEntry({
                        id: createOutfitId(),
                        name: outfitName,
                        aliases: parsedResult.outfitDraft.aliases || [],
                        group: parsedResult.outfitDraft.group || toSave.group || '',
                        fields: parsedResult.outfitDraft.fields || {},
                    });
                    const savedOutfit = upsertOutfit(newOutfit);
                    await saveImageOutfitStoreNow();
                    if (activeCardKey) {
                        const binds = getOutfitBindings();
                        const prevIds = Array.isArray(binds?.cardDefaults?.[activeCardKey])
                            ? binds.cardDefaults[activeCardKey]
                            : [];
                        if (!prevIds.includes(savedOutfit.id)) {
                            setOutfitCardDefaultBinding(activeCardKey, [...prevIds, savedOutfit.id]);
                            await saveImageOutfitStoreNow();
                        }
                    }
                    const nextOutfitIds = new Set(Array.isArray(toSave.outfitIds) ? toSave.outfitIds : []);
                    nextOutfitIds.add(savedOutfit.id);
                    toSave.outfitIds = [...nextOutfitIds];
                    toSave.defaultOutfitId = savedOutfit.id;
                    createdOutfitMsg = `，并新建默认服装「${savedOutfit.name}」`;
                }
            }
            const saved = upsertCharacter(toSave);
            await saveImageCharacterStoreNow();
            showToast(doc, `已写入角色「${saved.name}」（变更 ${plan.appliedCount} 个字段${createdOutfitMsg}）`, 'success');
            onApplied?.(saved);
            close();
        } catch (err) {
            showToast(doc, `保存失败：${err?.message || err}`, 'error');
        }
    });

    dialog.querySelectorAll('[data-act="close"], [data-act="cancel"]').forEach(btn => btn.addEventListener('click', close));
    dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });

    syncModeUi();
    doc.body.appendChild(dialog);
    dialog.showModal();
}
