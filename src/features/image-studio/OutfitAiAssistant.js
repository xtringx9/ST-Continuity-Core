// src/features/image-studio/OutfitAiAssistant.js
// 服装库 AI 辅助建卡与改字段弹窗（原生 <dialog>.showModal()，零 backdrop-filter）：
//   1) 复用方案 A「生图」提示词组（按「服装库」标签与独立默认 outfitAiPromptId 置顶，支持设为默认）
//   2) 注入服装字段 Schema 与当前服装草稿，解析 [outfit_meta|...] / [field|id:...|mode:...|tags:...]
//   3) 逐字段 Diff 勾选、覆盖/追加去重合并、微调后写入服装库

import configManager from '../../singleton/configManager.js';
import { IMAGE_GEN_NAME } from '../../core/floorModuleStore.js';
import { resolveAsyncConfig } from '../../services/asyncConfigResolver.js';
import { aiCaller } from '../../services/aiCaller.js';
import {
    beginExternalGenerationRecord,
    finishExternalGenerationRecord,
} from '../../services/moduleAiGenerator.js';
import { ready as promptLibraryReady } from '../../singleton/promptLibraryStore.js';
import {
    IMAGE_PROMPT_PURPOSE_TAGS,
    collectImageGroupPromptCandidates,
    setImageFeatureDefaultPromptId,
    ensureDefaultOutfitAiPromptInImageGroup,
} from '../../services/promptLibraryService.js';
import {
    OUTFIT_GROUP_LABELS,
    createOutfitId,
    listOutfitGroups,
    normalizeOutfitEntry,
} from '../../services/image/imageOutfitModel.js';
import {
    DEFAULT_OUTFIT_AI_PROMPT_LABEL,
    buildDefaultOutfitAiPrompt,
    buildOutfitFieldSchemaText,
    buildOutfitCurrentContextText,
    expandOutfitAiPrompt,
    parseOutfitAiOutput,
    planOutfitAiApply,
} from '../../services/image/outfitAiPromptCore.js';
import {
    getImageOutfitStore,
    getImageOutfitStoreError,
    upsertOutfit,
    saveImageOutfitStoreNow,
} from '../../singleton/imageOutfitStore.js';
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

function collectOutfitAiPromptCandidates() {
    const pinnedId = String(configManager.getImageConfig()?.prompt?.outfitAiPromptId || '').trim();
    return collectImageGroupPromptCandidates({
        purposeTag: IMAGE_PROMPT_PURPOSE_TAGS.outfit,
        pinnedPromptId: pinnedId,
        defaultLabel: DEFAULT_OUTFIT_AI_PROMPT_LABEL,
    });
}

/**
 * 打开服装库 AI 建卡 / 改字段弹窗
 * @param {Document} doc
 * @param {Object} [options]
 * @param {'create'|'edit'} [options.mode]
 * @param {Object|null} [options.outfit]
 * @param {string} [options.defaultGroup]
 * @param {(savedOutfit: Object) => void} [options.onApplied]
 */
export async function openOutfitAiAssistant(doc, {
    mode = 'create',
    outfit = null,
    defaultGroup = '',
    onApplied,
} = {}) {
    if (!doc || !doc.body) return;
    if (getImageOutfitStoreError()) {
        showToast(doc, '服装库读取失败，当前处于防误覆盖保护态。', 'error');
        return;
    }

    await promptLibraryReady().catch(() => {});
    await ensureDefaultOutfitAiPromptInImageGroup().catch(() => {});

    doc.querySelector('dialog.np-outfit-ai-dialog')?.remove();

    const store = getImageOutfitStore();
    const allOutfits = Array.isArray(store.outfits) ? store.outfits : [];
    const existingGroups = listOutfitGroups(allOutfits);
    const hasTargetOutfit = Boolean(outfit && outfit.id);
    let currentMode = (mode === 'edit' && hasTargetOutfit) ? 'edit' : 'create';

    const promptCandidates = collectOutfitAiPromptCandidates();
    let parsedResult = null;
    let selectionState = {};
    let applyMetaState = { name: !hasTargetOutfit || currentMode === 'create', aliases: true, group: currentMode === 'create' };
    let generating = false;

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-chatu8-import-dialog np-char-ai-dialog np-outfit-ai-dialog';

    const templateOpts = [
        ...promptCandidates.map((p, idx) => (
            `<option value="${escapeHtml(p.id)}"${idx === 0 ? ' selected' : ''}>[${escapeHtml(p.groupName)}] ${escapeHtml(p.label)}${p.isPinnedDefault ? ' (默认)' : (p.isPurposeMatch ? ' ★' : '')}</option>`
        )),
        `<option value="__BUILTIN__"${promptCandidates.length === 0 ? ' selected' : ''}>内置默认（服装库默认提示词）</option>`,
    ].join('');

    const groupOpts = [
        '<option value="">未分组</option>',
        ...existingGroups.map(g => (
            `<option value="${escapeHtml(g)}"${g === defaultGroup ? ' selected' : ''}>${escapeHtml(g)}</option>`
        )),
        '<option value="__NEW__">+ 新建分组…</option>',
    ].join('');

    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>AI 辅助生成 / 修改服装字段</h3>
            </div>
            <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="np-field-dialog-body">
            <div class="np-char-ai-top-bar">
                <div class="np-char-ai-mode-tabs">
                    <button type="button" class="btn-secondary" data-mode="create">AI 新建服装</button>
                    <button type="button" class="btn-secondary" data-mode="edit" ${hasTargetOutfit ? '' : 'disabled title="当前未选中服装"'}>修改当前服装${hasTargetOutfit ? `（${escapeHtml(outfit.name || '')}）` : ''}</button>
                </div>
                <div class="form-group form-stacked" style="flex:1 1 220px;min-width:0;">
                    <label>提示词模板（来自「生图」组 · 可单独设默认）</label>
                    <div style="display:flex;gap:6px;align-items:center;">
                        <select data-el="template" style="flex:1;min-width:0;">${templateOpts}</select>
                        <button type="button" class="btn-secondary" data-act="pin-template" title="将所选条目设为服装库 AI 建卡的默认提示词" style="white-space:nowrap;padding:4px 8px;font-size:11px;">设为默认</button>
                    </div>
                </div>
            </div>

            <div class="np-chatu8-import-controls np-char-ai-create-opts" data-el="create-opts">
                <div class="form-group form-stacked">
                    <label>目标分组</label>
                    <select data-opt="group-select">${groupOpts}</select>
                    <input type="text" data-opt="group-custom" placeholder="输入新分组名…" style="display:none;margin-top:4px;" />
                </div>
                <div class="form-group form-stacked" style="justify-content:flex-end;">
                    <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;">
                        <input type="checkbox" data-opt="only-empty" />
                        <span>仅补全当前空字段（保留已有值）</span>
                    </label>
                </div>
            </div>

            <div class="form-group form-stacked">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
                    <label style="margin:0;">服装描述与参考资料</label>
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
                <textarea rows="5" data-el="request" placeholder="例如：夏季白色短袖水手服，深蓝领巾，百褶裙配白色中筒袜和乐福鞋，背面有大蝴蝶结…"></textarea>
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
                <button type="button" class="btn-primary" data-act="apply" disabled>确认写入服装库</button>
            </div>
        </div>
    `;

    const requestEl = dialog.querySelector('[data-el="request"]');
    const templateSel = dialog.querySelector('[data-el="template"]');
    const groupSel = dialog.querySelector('[data-opt="group-select"]');
    const groupCustom = dialog.querySelector('[data-opt="group-custom"]');
    const onlyEmptyCb = dialog.querySelector('[data-opt="only-empty"]');
    const genBtn = dialog.querySelector('[data-act="generate"]');
    const statusEl = dialog.querySelector('[data-el="status"]');
    const diffWrap = dialog.querySelector('[data-el="diff-wrap"]');
    const rawWrap = dialog.querySelector('[data-el="raw-wrap"]');
    const rawTextEl = dialog.querySelector('[data-el="raw-text"]');
    const summaryEl = dialog.querySelector('[data-el="summary"]');
    const applyBtn = dialog.querySelector('[data-act="apply"]');

    dialog.querySelector('[data-act="pin-template"]')?.addEventListener('click', () => {
        const val = templateSel?.value || '';
        if (!val || val === '__BUILTIN__') {
            setImageFeatureDefaultPromptId('outfitAiPromptId', '');
            showToast(doc, '已恢复使用服装库内置/标签默认提示词', 'info');
            return;
        }
        setImageFeatureDefaultPromptId('outfitAiPromptId', val);
        const picked = promptCandidates.find(p => p.id === val);
        showToast(doc, `已设为服装库默认提示词：${picked?.label || val}`, 'success');
    });

    const syncModeUi = () => {
        dialog.querySelectorAll('[data-mode]').forEach(btn => {
            const active = btn.getAttribute('data-mode') === currentMode;
            btn.classList.toggle('btn-primary', active);
            btn.classList.toggle('btn-secondary', !active);
        });
        if (groupSel?.closest('.form-group')) {
            groupSel.closest('.form-group').style.display = currentMode === 'create' ? '' : 'none';
        }
        applyMetaState.name = currentMode === 'create';
        applyMetaState.group = currentMode === 'create';
    };

    const getWorkingBaseOutfit = () => (currentMode === 'edit' && hasTargetOutfit ? outfit : null);
    const getChosenGroupName = () => {
        const val = groupSel?.value || '';
        return val === '__NEW__' ? String(groupCustom?.value || '').trim() : val;
    };

    const renderDiffPreview = () => {
        if (!diffWrap || !parsedResult) return;
        const plan = planOutfitAiApply(getWorkingBaseOutfit(), parsedResult, selectionState, {
            applyMeta: applyMetaState,
            fallbackGroup: getChosenGroupName(),
        });
        const meta = parsedResult.meta || {};
        const unmapped = parsedResult.unmapped || [];

        const metaParts = [];
        if (meta.name) {
            metaParts.push(`<label class="np-char-ai-meta-chip"><input type="checkbox" data-meta="name" ${applyMetaState.name ? 'checked' : ''} /><span>服装名: <b>${escapeHtml(meta.name)}</b></span></label>`);
        }
        if (meta.aliases?.length) {
            metaParts.push(`<label class="np-char-ai-meta-chip"><input type="checkbox" data-meta="aliases" ${applyMetaState.aliases ? 'checked' : ''} /><span>别称: <b>${escapeHtml(meta.aliases.join(', '))}</b></span></label>`);
        }
        if (meta.group) {
            metaParts.push(`<label class="np-char-ai-meta-chip"><input type="checkbox" data-meta="group" ${applyMetaState.group ? 'checked' : ''} /><span>分组: <b>${escapeHtml(meta.group)}</b></span></label>`);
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
                                <span class="np-bind-badge">${escapeHtml(OUTFIT_GROUP_LABELS[r.group] || r.group)}</span>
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
            : '<div class="np-char-list-empty">未解析出有效服装字段，可展开下方原始输出排查。</div>';

        const unmappedHtml = unmapped.length > 0
            ? `<div class="np-imgcfg-warn">未识别字段（已跳过）：${unmapped.map(u => `${escapeHtml(u.rawId)}: ${escapeHtml(u.tags)}`).join('；')}</div>`
            : '';

        diffWrap.style.display = '';
        diffWrap.innerHTML = `
            ${meta.notes ? `<div class="np-char-ai-note"><b>AI 说明：</b>${escapeHtml(meta.notes)}</div>` : ''}
            ${metaParts.length ? `<div class="np-char-ai-meta-bar">${metaParts.join('')}</div>` : ''}
            ${unmappedHtml}
            <div class="np-chatu8-import-list">${rowsHtml}</div>
        `;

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
        const plan = planOutfitAiApply(getWorkingBaseOutfit(), parsedResult, selectionState, {
            applyMeta: applyMetaState,
            fallbackGroup: getChosenGroupName(),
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
            if (nextMode === 'edit' && !hasTargetOutfit) return;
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

    // 导入角色卡/世界书参考资料（复用 CharacterAiAssistant 交互）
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
            errorLog('[OutfitAiAssistant] 加载角色资料失败:', err);
            if (profileStatusEl) profileStatusEl.textContent = `加载失败：${err?.message || err}`;
        } finally {
            profileLoadBtn.disabled = false;
        }
    });
    profileInsertBtn?.addEventListener('click', () => {
        const picked = profileEntryDefs.filter(d => d.cb.checked && d.content);
        if (picked.length === 0) return;
        const blocks = picked.map(d => `【${d.label.replace(/（\d+字）$/, '')}】\n${d.content}`);
        const header = profileLoadedCharName ? `=== 参考资料：${profileLoadedCharName} ===\n` : '';
        const snippet = `${header}${blocks.join('\n\n')}`;
        const cur = String(requestEl?.value || '').trim();
        requestEl.value = cur ? `${cur}\n\n${snippet}` : snippet;
        if (profilePanel) profilePanel.style.display = 'none';
    });

    onlyEmptyCb?.addEventListener('change', () => {
        if (!parsedResult) return;
        const baseFields = getWorkingBaseOutfit()?.fields || {};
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
            showToast(doc, '请先填写服装描述或导入参考资料', 'warning');
            requestEl?.focus();
            return;
        }

        const chosenTplId = templateSel?.value || '__BUILTIN__';
        const chosenTpl = promptCandidates.find(p => p.id === chosenTplId)?.content || buildDefaultOutfitAiPrompt();
        const baseOutfit = getWorkingBaseOutfit();
        const reqWithConstraint = onlyEmptyCb?.checked
            ? `${rawReq}\n\n（重要要求：仅补全当前空缺字段，不要修改已有非空字段）`
            : rawReq;

        const schemaText = buildOutfitFieldSchemaText();
        const currentText = buildOutfitCurrentContextText(baseOutfit);
        const finalPrompt = expandOutfitAiPrompt(chosenTpl, { schemaText, currentText, requestText: reqWithConstraint });

        generating = true;
        genBtn.disabled = true;
        genBtn.textContent = '生成中…';
        if (statusEl) statusEl.textContent = '正在调用 AI 分析并拆解服装字段…';

        const asyncCfg = resolveAsyncConfig(IMAGE_GEN_NAME);
        const runId = beginExternalGenerationRecord({
            generatorName: IMAGE_GEN_NAME,
            sourceLabel: '工作台::服装库AI',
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

            parsedResult = parseOutfitAiOutput(rawReply);
            selectionState = {};
            const baseFields = baseOutfit?.fields || {};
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
            errorLog('[OutfitAiAssistant]', err);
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
        const plan = planOutfitAiApply(getWorkingBaseOutfit(), parsedResult, selectionState, {
            applyMeta: applyMetaState,
            fallbackGroup: getChosenGroupName(),
            createIdFn: createOutfitId,
        });
        const toSave = normalizeOutfitEntry(plan.nextOutfit);
        if (!toSave.name) {
            showToast(doc, '服装名称不能为空', 'warning');
            return;
        }
        try {
            const saved = upsertOutfit(toSave);
            await saveImageOutfitStoreNow();
            showToast(doc, `已写入服装「${saved.name}」（变更 ${plan.appliedCount} 个字段）`, 'success');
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
