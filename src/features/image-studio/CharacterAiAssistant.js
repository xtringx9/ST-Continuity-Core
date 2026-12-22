// src/features/image-studio/CharacterAiAssistant.js
// 角色库 AI 辅助建卡与改字段弹窗（原生 <dialog>.showModal()，零 backdrop-filter）：
//   1) 从「生图」提示词组读取角色库 AI 模板（支持自定义选择）
//   2) 动态注入当前 Schema 与角色现有/继承字段，解析 LLM 返回的 [char_meta|...] / [field|...]
//   3) 展示逐字段 Diff、支持勾选/切换覆盖或追加去重/就地微调后确认入库

import configManager from '../../singleton/configManager.js';
import { callImageTaskLlm } from '../../services/image/imageLlmCaller.js';
import {
    ready as promptLibraryReady,
} from '../../singleton/promptLibraryStore.js';
import {
    IMAGE_PROMPT_PURPOSE_TAGS,
    collectImageGroupPromptCandidates,
    setImageFeatureDefaultPromptId,
    ensureDefaultCharacterAiPromptInImageGroup,
    ensureDefaultCharOutfitComboPromptInImageGroup,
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
    parseMixedCharacterAndOutfitAiOutput,
} from '../../services/image/characterAiPromptCore.js';
import {
    buildOutfitFieldSchemaText,
    planOutfitAiApply,
} from '../../services/image/outfitAiPromptCore.js';
import {
    createOutfitId,
    normalizeOutfitEntry,
} from '../../services/image/imageOutfitModel.js';
import {
    ready as outfitStoreReady,
    getImageOutfitStore,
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

function notifySafe(targetDoc, msg, type = 'info') {
    if (targetDoc?.body?.isConnected) {
        showToast(targetDoc, msg, type);
    } else {
        showToast(msg, type);
    }
}

const LAST_MODE_STORAGE_KEY = 'ccore_char_ai_last_mode';

function loadLastMode() {
    try {
        return localStorage.getItem(LAST_MODE_STORAGE_KEY) === 'edit' ? 'edit' : 'create';
    } catch {
        return 'create';
    }
}

function saveLastMode(mode) {
    try {
        localStorage.setItem(LAST_MODE_STORAGE_KEY, mode === 'edit' ? 'edit' : 'create');
    } catch { /* ignore */ }
}

const sessionState = {
    running: false,
    mode: loadLastMode(),
    targetId: '',
    requestText: '',
    templateId: '',
    onlyEmpty: false,
    withOutfit: true,
    groupVal: '',
    groupCustom: '',
    extendsVal: '',
    statusText: '',
    rawReply: '',
    parsedResult: null,
    batchItems: [],
    selectionState: {},
    applyMetaState: null,
    companionOutfitState: { enabled: true, name: '' },
    activeView: null,
};

function resetSessionResult({ clearRequest = false } = {}) {
    sessionState.statusText = '';
    sessionState.rawReply = '';
    sessionState.parsedResult = null;
    sessionState.batchItems = [];
    sessionState.selectionState = {};
    sessionState.applyMetaState = null;
    sessionState.companionOutfitState = { enabled: true, name: '' };
    if (clearRequest) {
        sessionState.requestText = '';
        sessionState.targetId = '';
        sessionState.mode = loadLastMode();
    }
}

function findMatchingEntryId(list, name, aliases = [], fallbackId = '') {
    const candidates = [String(name || '').trim(), ...(Array.isArray(aliases) ? aliases.map(a => String(a || '').trim()) : [])]
        .filter(Boolean)
        .map(s => s.toLowerCase());
    if (candidates.length > 0) {
        for (const item of (Array.isArray(list) ? list : [])) {
            if (!item?.id) continue;
            const itemName = String(item.name || '').trim().toLowerCase();
            if (itemName && candidates.includes(itemName)) return item.id;
            const itemAliases = Array.isArray(item.aliases) ? item.aliases.map(a => String(a || '').trim().toLowerCase()) : [];
            if (itemAliases.some(a => a && candidates.includes(a))) return item.id;
        }
    }
    if (fallbackId && (Array.isArray(list) ? list : []).some(item => item?.id === fallbackId)) {
        return fallbackId;
    }
    return '';
}

function buildOutfitDraftFromParsed(firstOutfit, fallbackCharName = '', fallbackGroup = '') {
    if (!firstOutfit) return null;
    const fieldsObj = firstOutfit.fields || {};
    if (!firstOutfit.meta?.name && Object.keys(fieldsObj).length === 0) return null;
    return {
        name: firstOutfit.meta?.name || (fallbackCharName ? `${fallbackCharName}默认服装` : '默认服装'),
        aliases: firstOutfit.meta?.aliases || [],
        group: firstOutfit.meta?.group || fallbackGroup || '',
        fields: fieldsObj,
    };
}

function storeParsedOutput(rawReply, { fields, baseFields = {}, wantsOutfit = false, onlyEmpty = false, currentMode = 'create', targetCharId = '' }) {
    const safeRaw = String(rawReply || '');
    sessionState.rawReply = safeRaw;
    const mixed = parseMixedCharacterAndOutfitAiOutput(safeRaw, fields, { defaultKind: 'character' });
    const charCount = mixed.characters.length;
    const outfitCount = mixed.outfits.length;

    const useSingleMode = (charCount === 1 && outfitCount <= 1) || (charCount === 0 && outfitCount === 0);
    if (useSingleMode) {
        const firstChar = mixed.characters[0] || parseCharacterAiOutput('', fields);
        const outfitDraft = (wantsOutfit || outfitCount === 1)
            ? buildOutfitDraftFromParsed(mixed.outfits[0], firstChar.meta?.name || '', firstChar.meta?.group || '')
            : null;
        const parsed = { ...firstChar, outfitDraft };
        sessionState.parsedResult = parsed;
        sessionState.batchItems = [];
        sessionState.companionOutfitState = {
            enabled: Boolean(parsed.outfitDraft),
            name: parsed.outfitDraft?.name || '',
        };
        const nextSel = {};
        for (const sug of parsed.fieldSuggestions) {
            const alreadyFilled = Boolean(String(baseFields[sug.fieldId] || '').trim());
            nextSel[sug.fieldId] = {
                selected: !(onlyEmpty && alreadyFilled),
                mode: sug.mode,
                tags: sug.tags,
            };
        }
        sessionState.selectionState = nextSel;
        sessionState.statusText = `已完成解析（识别 ${parsed.fieldSuggestions.length} 个字段${outfitDraft ? ' + 1 套服装' : ''}）`;
        return parsed;
    }

    const existingChars = Array.isArray(getImageCharacterStore()?.characters) ? getImageCharacterStore().characters : [];
    const existingOutfits = Array.isArray(getImageOutfitStore()?.outfits) ? getImageOutfitStore().outfits : [];
    const batchItems = [];
    mixed.characters.forEach((c, idx) => {
        const fallbackId = (currentMode === 'edit' && idx === 0) ? targetCharId : '';
        batchItems.push({
            key: `char_${idx}`,
            kind: 'character',
            selected: true,
            name: String(c.meta?.name || '').trim() || `AI 新建角色 ${idx + 1}`,
            targetId: findMatchingEntryId(existingChars, c.meta?.name, c.meta?.aliases, fallbackId),
            raw: c,
        });
    });
    mixed.outfits.forEach((o, idx) => {
        batchItems.push({
            key: `outfit_${idx}`,
            kind: 'outfit',
            selected: true,
            name: String(o.meta?.name || '').trim() || `AI 新建服装 ${idx + 1}`,
            targetId: findMatchingEntryId(existingOutfits, o.meta?.name, o.meta?.aliases),
            raw: o,
        });
    });
    const parsed = {
        isBatch: true,
        characters: mixed.characters,
        outfits: mixed.outfits,
        fieldSuggestions: [],
    };
    sessionState.parsedResult = parsed;
    sessionState.batchItems = batchItems;
    sessionState.selectionState = {};
    sessionState.companionOutfitState = { enabled: false, name: '' };
    sessionState.statusText = `已解析 ${charCount} 个角色、${outfitCount} 套服装`;
    return parsed;
}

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
    mode = null,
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
    await outfitStoreReady().catch(() => {});
    await ensureDefaultCharacterAiPromptInImageGroup().catch(() => {});
    await ensureDefaultCharOutfitComboPromptInImageGroup().catch(() => {});

    doc.querySelector('dialog.np-char-ai-dialog')?.remove();

    const store = getImageCharacterStore();
    const fields = Array.isArray(store.fields) ? store.fields : [];
    const allChars = Array.isArray(store.characters) ? store.characters : [];
    const existingGroups = listCharacterGroups(allChars);
    const hasTargetChar = Boolean(character && character.id);
    const hasSessionData = sessionState.running || Boolean(sessionState.parsedResult) || Boolean(sessionState.rawReply);
    const preferredMode = (mode === 'create' || mode === 'edit') ? mode : loadLastMode();
    let currentMode = (hasSessionData && sessionState.mode === 'edit' && hasTargetChar && sessionState.targetId === character.id)
        ? 'edit'
        : ((preferredMode === 'edit' && hasTargetChar) ? 'edit' : 'create');

    const promptCandidates = collectCharAiPromptCandidates();
    if (!sessionState.applyMetaState) {
        sessionState.applyMetaState = { name: !hasTargetChar || currentMode === 'create', aliases: true, group: false };
    } else {
        sessionState.applyMetaState.group = false;
    }
    let parsedResult = sessionState.parsedResult;
    let selectionState = sessionState.selectionState;
    let applyMetaState = sessionState.applyMetaState;
    let companionOutfitState = sessionState.companionOutfitState;
    let generating = sessionState.running;

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-chatu8-import-dialog np-char-ai-dialog';

    const preferredTplId = hasSessionData && sessionState.templateId ? sessionState.templateId : '';
    const templateOpts = [
        ...promptCandidates.map((p, idx) => {
            const isSel = preferredTplId ? p.id === preferredTplId : idx === 0;
            return `<option value="${escapeHtml(p.id)}"${isSel ? ' selected' : ''}>[${escapeHtml(p.groupName)}] ${escapeHtml(p.label)}${p.isPinnedDefault ? ' (默认)' : (p.isPurposeMatch ? ' ★' : '')}</option>`;
        }),
        `<option value="__BUILTIN__"${(promptCandidates.length === 0 || preferredTplId === '__BUILTIN__') ? ' selected' : ''}>内置默认（角色库默认提示词）</option>`,
    ].join('');

    const initGroupVal = hasSessionData ? (sessionState.groupVal || defaultGroup) : defaultGroup;
    const groupOpts = [
        '<option value="">未分组</option>',
        ...existingGroups.map(g => (
            `<option value="${escapeHtml(g)}"${g === initGroupVal ? ' selected' : ''}>${escapeHtml(g)}</option>`
        )),
        `<option value="__NEW__"${initGroupVal === '__NEW__' ? ' selected' : ''}>+ 新建分组…</option>`,
    ].join('');

    const baseOpts = [
        '<option value="">独立角色（不继承基底）</option>',
        ...allChars.map(c => (
            `<option value="${escapeHtml(c.id)}"${hasSessionData && sessionState.extendsVal === c.id ? ' selected' : ''}>${escapeHtml(c.group ? `[${c.group}] ` : '')}${escapeHtml(c.name)}</option>`
        )),
    ].join('');

    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>生成角色 / 修改角色字段</h3>
            </div>
            <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="np-field-dialog-body">
            <div class="np-char-ai-top-section">
                <label class="np-char-ai-top-label">提示词模板（来自「生图」组 · 可单独设默认）</label>
                <div class="np-char-ai-top-bar">
                    <div class="np-char-ai-tpl-wrap">
                        <select data-el="template">${templateOpts}</select>
                        <button type="button" class="btn-secondary" data-act="pin-template" title="将所选条目设为角色库默认提示词">设为默认</button>
                    </div>
                    <div class="np-char-ai-mode-tabs">
                        <button type="button" class="btn-secondary" data-mode="create">新建角色</button>
                        <button type="button" class="btn-secondary" data-mode="edit" ${hasTargetChar ? '' : 'disabled title="当前未选中角色"'}>修改当前角色${hasTargetChar ? `（${escapeHtml(character.name || '')}）` : ''}</button>
                    </div>
                </div>
            </div>

            <div class="np-chatu8-import-controls np-char-ai-create-opts np-char-ai-create-opts-2col" data-el="create-opts">
                <div class="form-group form-stacked">
                    <label>目标分组 / 世界观</label>
                    <select data-opt="group-select">${groupOpts}</select>
                    <input type="text" data-opt="group-custom" placeholder="输入新分组名…" style="display:none;margin-top:4px;" />
                </div>
                <div class="form-group form-stacked">
                    <label>继承基底角色（可选）</label>
                    <select data-opt="extends-select">${baseOpts}</select>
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

            <div class="np-avatar-gen-run-bar np-char-ai-run-bar">
                <div class="np-char-ai-run-opts">
                    <label class="np-char-ai-inline-check">
                        <input type="checkbox" data-opt="only-empty" />
                        <span>仅补全空字段</span>
                    </label>
                    <label class="np-char-ai-inline-check">
                        <input type="checkbox" data-opt="with-outfit"${currentMode === 'create' ? ' checked' : ''} />
                        <span>同时生成默认服装</span>
                    </label>
                </div>
                <div class="np-char-ai-run-actions">
                    <button type="button" class="btn-secondary" data-act="clear-result" style="display:none;">清空结果</button>
                    <button type="button" class="btn-secondary" data-act="toggle-paste">粘贴输出解析</button>
                    <button type="button" class="btn-primary" data-act="generate">生成字段建议</button>
                </div>
            </div>
            <div class="np-char-ai-status-line" data-el="status"></div>
            <div class="np-char-ai-paste-panel" data-el="paste-panel" style="display:none;">
                <textarea rows="5" data-el="paste-input" placeholder="从生成记录面板复制模型返回的原始文本粘贴到此处，点击下方「解析并预览」即可勾选入库…"></textarea>
                <div class="np-char-ai-paste-foot">
                    <button type="button" class="btn-secondary" data-act="paste-clip">从剪贴板粘贴</button>
                    <button type="button" class="btn-secondary" data-act="paste-close">收起</button>
                    <button type="button" class="btn-primary" data-act="paste-parse">解析并预览</button>
                </div>
            </div>

            <div data-el="diff-wrap" style="display:none;" class="np-char-ai-diff-wrap"></div>

            <details class="np-avatar-gen-debug" data-el="raw-wrap" style="display:none;">
                <summary>查看原始输出</summary>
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
    const clearResultBtn = dialog.querySelector('[data-act="clear-result"]');
    const pastePanel = dialog.querySelector('[data-el="paste-panel"]');
    const pasteInput = dialog.querySelector('[data-el="paste-input"]');
    const statusEl = dialog.querySelector('[data-el="status"]');
    const diffWrap = dialog.querySelector('[data-el="diff-wrap"]');
    const rawWrap = dialog.querySelector('[data-el="raw-wrap"]');
    const rawTextEl = dialog.querySelector('[data-el="raw-text"]');
    const summaryEl = dialog.querySelector('[data-el="summary"]');
    const applyBtn = dialog.querySelector('[data-act="apply"]');

    const syncFromSession = () => {
        generating = sessionState.running;
        parsedResult = sessionState.parsedResult;
        selectionState = sessionState.selectionState;
        if (sessionState.applyMetaState) applyMetaState = sessionState.applyMetaState;
        companionOutfitState = sessionState.companionOutfitState;
        if (genBtn) {
            genBtn.disabled = generating;
            genBtn.textContent = generating ? '生成中…' : (parsedResult || sessionState.rawReply ? '重新生成建议' : '生成字段建议');
        }
        if (statusEl) statusEl.textContent = sessionState.statusText || '';
        if (clearResultBtn) {
            clearResultBtn.style.display = (!generating && (parsedResult || sessionState.rawReply)) ? '' : 'none';
        }
        if (rawWrap && rawTextEl) {
            if (sessionState.rawReply) {
                rawWrap.style.display = '';
                rawTextEl.textContent = sessionState.rawReply;
            } else {
                rawWrap.style.display = 'none';
                rawTextEl.textContent = '';
            }
        }
        if (diffWrap) {
            if (parsedResult) {
                renderDiffPreview();
            } else {
                diffWrap.style.display = 'none';
                diffWrap.innerHTML = '';
                updateApplySummary();
            }
        }
    };

    const syncModeUi = () => {
        dialog.querySelectorAll('[data-mode]').forEach(btn => {
            const active = btn.getAttribute('data-mode') === currentMode;
            btn.classList.toggle('btn-primary', active);
            btn.classList.toggle('btn-secondary', !active);
        });
        if (createOptsEl) {
            createOptsEl.style.display = currentMode === 'create' ? '' : 'none';
        }
        if (!hasSessionData || !sessionState.parsedResult) {
            applyMetaState.name = currentMode === 'create';
            applyMetaState.group = false;
            if (withOutfitCb && !hasSessionData) withOutfitCb.checked = currentMode === 'create';
        }
    };

    const getWorkingBaseChar = () => {
        if (currentMode === 'edit' && hasTargetChar) return character;
        return null;
    };

    const getChosenGroupName = () => {
        const val = groupSel?.value || '';
        return val === '__NEW__' ? String(groupCustom?.value || '').trim() : val;
    };

    const renderBatchPreview = () => {
        if (!diffWrap || !parsedResult?.isBatch) return;
        const items = Array.isArray(sessionState.batchItems) ? sessionState.batchItems : [];
        const latestChars = Array.isArray(getImageCharacterStore()?.characters) ? getImageCharacterStore().characters : [];
        const latestOutfits = Array.isArray(getImageOutfitStore()?.outfits) ? getImageOutfitStore().outfits : [];
        const charCount = items.filter(it => it.kind === 'character').length;
        const outfitCount = items.filter(it => it.kind === 'outfit').length;

        const rowsHtml = items.map(it => {
            const isChar = it.kind === 'character';
            const pool = isChar ? latestChars : latestOutfits;
            const badgeText = isChar ? '角色' : '服装';
            const badgeCls = isChar ? 'is-added' : 'is-changed';
            const fieldEntries = (it.raw?.fieldSuggestions || []).filter(s => s.tags);
            const targetOpts = [
                `<option value=""${!it.targetId ? ' selected' : ''}>新建${badgeText}</option>`,
                ...pool.map(p => `<option value="${escapeHtml(p.id)}"${it.targetId === p.id ? ' selected' : ''}>更新：${escapeHtml(p.name || p.id)}</option>`),
            ].join('');
            const summaryText = fieldEntries.map(s => `${s.fieldId}: ${s.tags}`).join('\n');
            return `
                <div class="np-chatu8-import-item np-char-ai-diff-row" data-batch-key="${escapeHtml(it.key)}">
                    <input type="checkbox" data-batch-check="${escapeHtml(it.key)}" ${it.selected ? 'checked' : ''} style="margin-top:6px;" />
                    <div class="np-chatu8-import-main" style="display:flex;flex-direction:column;gap:6px;">
                        <div class="np-chatu8-import-head" style="gap:6px;flex-wrap:wrap;">
                            <span class="np-bind-badge ${badgeCls}">${badgeText}</span>
                            <input type="text" class="np-char-field-input" data-batch-name="${escapeHtml(it.key)}" value="${escapeHtml(it.name)}" placeholder="${badgeText}名称…" style="flex:1 1 140px;min-width:120px;font-size:12px;height:26px;" />
                            <select data-batch-target="${escapeHtml(it.key)}" style="font-size:11px;padding:2px 6px;height:26px;">${targetOpts}</select>
                            <span class="np-bind-badge">${fieldEntries.length} 字段</span>
                        </div>
                        <details>
                            <summary style="font-size:11px;opacity:0.8;cursor:pointer;">查看字段明细（${fieldEntries.length}）</summary>
                            <pre style="margin:4px 0 0;padding:6px 8px;font-size:11px;white-space:pre-wrap;word-break:break-word;opacity:0.88;border-radius:4px;background:rgba(128,128,128,0.08);max-height:120px;overflow:auto;">${escapeHtml(summaryText || '（无有效字段）')}</pre>
                        </details>
                    </div>
                </div>
            `;
        }).join('');

        diffWrap.style.display = '';
        diffWrap.innerHTML = `
            <div class="np-char-ai-note"><b>批量 / 混合入库预览：</b>识别到 ${charCount} 个角色、${outfitCount} 套服装，可分别勾选并选择「新建」或「更新」已有条目。</div>
            <div class="np-chatu8-import-list">${rowsHtml}</div>
        `;

        diffWrap.querySelectorAll('[data-batch-check]').forEach(cb => {
            cb.addEventListener('change', () => {
                const key = cb.getAttribute('data-batch-check');
                const item = sessionState.batchItems.find(x => x.key === key);
                if (item) item.selected = Boolean(cb.checked);
                updateApplySummary();
            });
        });
        diffWrap.querySelectorAll('[data-batch-name]').forEach(inp => {
            inp.addEventListener('input', () => {
                const key = inp.getAttribute('data-batch-name');
                const item = sessionState.batchItems.find(x => x.key === key);
                if (item) item.name = String(inp.value || '');
                updateApplySummary();
            });
        });
        diffWrap.querySelectorAll('[data-batch-target]').forEach(sel => {
            sel.addEventListener('change', () => {
                const key = sel.getAttribute('data-batch-target');
                const item = sessionState.batchItems.find(x => x.key === key);
                if (item) item.targetId = String(sel.value || '');
                updateApplySummary();
            });
        });

        updateApplySummary();
    };

    const renderDiffPreview = () => {
        if (!diffWrap || !parsedResult) return;
        if (parsedResult.isBatch) {
            renderBatchPreview();
            return;
        }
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
            : '<div class="np-char-list-empty">未从输出中解析出有效 `[field|id:...|tags:...]` 字段，可展开下方原始输出排查。</div>';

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
            ${meta.notes ? `<div class="np-char-ai-note"><b>说明：</b>${escapeHtml(meta.notes)}</div>` : ''}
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
        if (parsedResult.isBatch) {
            const picked = (sessionState.batchItems || []).filter(it => it.selected && String(it.name || '').trim());
            const cCnt = picked.filter(it => it.kind === 'character').length;
            const oCnt = picked.filter(it => it.kind === 'outfit').length;
            if (summaryEl) summaryEl.textContent = `批量模式：已勾选 ${cCnt} 个角色、${oCnt} 套服装`;
            if (applyBtn) {
                applyBtn.disabled = picked.length === 0;
                applyBtn.textContent = picked.length > 0 ? `确认入库（${picked.length} 项）` : '确认入库';
            }
            return;
        }
        if (applyBtn) applyBtn.textContent = '确认写入角色库';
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
            sessionState.mode = nextMode;
            saveLastMode(nextMode);
            sessionState.targetId = nextMode === 'edit' ? (character?.id || '') : '';
            applyMetaState.name = currentMode === 'create';
            applyMetaState.group = false;
            if (withOutfitCb) {
                withOutfitCb.checked = currentMode === 'create';
                sessionState.withOutfit = withOutfitCb.checked;
            }
            syncModeUi();
            if (parsedResult) renderDiffPreview();
        });
    });

    requestEl?.addEventListener('input', () => { sessionState.requestText = requestEl.value; });
    templateSel?.addEventListener('change', () => { sessionState.templateId = templateSel.value; });
    withOutfitCb?.addEventListener('change', () => { sessionState.withOutfit = withOutfitCb.checked; });
    extendsSel?.addEventListener('change', () => { sessionState.extendsVal = extendsSel.value; });
    groupCustom?.addEventListener('input', () => { sessionState.groupCustom = groupCustom.value; });

    groupSel?.addEventListener('change', (e) => {
        const isNew = e.target.value === '__NEW__';
        sessionState.groupVal = e.target.value;
        if (groupCustom) groupCustom.style.display = isNew ? '' : 'none';
        if (isNew) groupCustom?.focus();
    });

    dialog.querySelector('[data-act="toggle-paste"]')?.addEventListener('click', () => {
        if (!pastePanel) return;
        const willOpen = pastePanel.style.display === 'none';
        pastePanel.style.display = willOpen ? 'flex' : 'none';
        if (willOpen) pasteInput?.focus();
    });
    dialog.querySelector('[data-act="paste-close"]')?.addEventListener('click', () => {
        if (pastePanel) pastePanel.style.display = 'none';
    });
    dialog.querySelector('[data-act="paste-clip"]')?.addEventListener('click', async () => {
        try {
            const text = await navigator.clipboard.readText();
            if (pasteInput && text) {
                pasteInput.value = text;
                showToast(doc, '已从剪贴板填入', 'success');
            }
        } catch {
            showToast(doc, '无法读取剪贴板，请直接按 Ctrl+V 粘贴到文本框中', 'warning');
        }
    });
    dialog.querySelector('[data-act="paste-parse"]')?.addEventListener('click', () => {
        const rawText = String(pasteInput?.value || '').trim();
        if (!rawText) {
            showToast(doc, '请先粘贴模型返回的文本', 'warning');
            pasteInput?.focus();
            return;
        }
        const wantsOutfit = Boolean(withOutfitCb?.checked);
        const parsed = storeParsedOutput(rawText, {
            fields,
            baseFields: getWorkingBaseChar()?.fields || {},
            wantsOutfit,
            onlyEmpty: Boolean(onlyEmptyCb?.checked),
            currentMode,
            targetCharId: currentMode === 'edit' ? (character?.id || '') : '',
        });
        if (pastePanel) pastePanel.style.display = 'none';
        syncFromSession();
        if (parsed.isBatch) {
            showToast(doc, `已解析 ${parsed.characters.length} 个角色、${parsed.outfits.length} 套服装`, 'success');
        } else if (parsed.fieldSuggestions.length === 0) {
            showToast(doc, '未解析出有效角色字段，可展开下方「查看原始输出」排查', 'warning');
        } else {
            showToast(doc, `已解析 ${parsed.fieldSuggestions.length} 个字段`, 'success');
        }
    });
    clearResultBtn?.addEventListener('click', () => {
        resetSessionResult({ clearRequest: false });
        syncFromSession();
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
        sessionState.onlyEmpty = onlyEmptyCb.checked;
        if (!parsedResult || parsedResult.isBatch) return;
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
        if (sessionState.running) return;
        const rawReq = String(requestEl?.value || '').trim();
        if (!rawReq) {
            showToast(doc, '请先填写需求说明或导入角色资料', 'warning');
            requestEl?.focus();
            return;
        }

        const chosenTplId = templateSel?.value || '__BUILTIN__';
        const chosenTplObj = promptCandidates.find(p => p.id === chosenTplId);
        const chosenTpl = chosenTplObj?.content || buildDefaultCharacterAiPrompt();

        const baseChar = getWorkingBaseChar();
        const requestWithConstraint = onlyEmptyCb?.checked
            ? `${rawReq}\n\n（重要要求：仅补全当前空缺字段，不要修改已有非空字段）`
            : rawReq;

        const effectiveBaseForCreate = currentMode === 'create' && extendsSel?.value
            ? { id: 'draft_new', name: '新建变体', group: getChosenGroupName(), extendsCharId: extendsSel.value, fields: {}, aliases: [] }
            : baseChar;

        const schemaText = buildCharacterFieldSchemaText(fields);
        const outfitSchemaText = buildOutfitFieldSchemaText();
        const currentText = buildCharacterCurrentContextText(effectiveBaseForCreate, fields, allChars);
        const wantsOutfit = Boolean(withOutfitCb?.checked);
        const tplAlreadyCoversOutfit = /<ccore_outfit>|outfit_schema/i.test(String(chosenTpl || ''));
        const basePrompt = expandCharacterAiPrompt(chosenTpl, { schemaText, outfitSchemaText, currentText, requestText: requestWithConstraint });
        const finalPrompt = (wantsOutfit && !tplAlreadyCoversOutfit) ? `${basePrompt}\n${buildOutfitCompanionPromptAddon()}` : basePrompt;

        sessionState.running = true;
        sessionState.mode = currentMode;
        sessionState.targetId = currentMode === 'edit' ? (baseChar?.id || '') : '';
        sessionState.requestText = requestEl?.value || '';
        sessionState.templateId = chosenTplId;
        sessionState.onlyEmpty = Boolean(onlyEmptyCb?.checked);
        sessionState.withOutfit = wantsOutfit;
        sessionState.groupVal = groupSel?.value || '';
        sessionState.groupCustom = groupCustom?.value || '';
        sessionState.extendsVal = extendsSel?.value || '';
        sessionState.statusText = '正在分析并拆分角色字段标签…';
        const runBaseFields = { ...(baseChar?.fields || {}) };
        syncFromSession();

        try {
            const res = await callImageTaskLlm({
                promptText: finalPrompt,
                sourceLabel: '工作台::角色库',
                promptRole: chosenTplObj?.role || '',
                hideAllChat: false,
            });
            const parsed = storeParsedOutput(res?.text || '', {
                fields,
                baseFields: runBaseFields,
                wantsOutfit,
                onlyEmpty: sessionState.onlyEmpty,
                currentMode: sessionState.mode,
                targetCharId: sessionState.targetId,
            });
            sessionState.running = false;
            if (sessionState.activeView?.isConnected()) {
                sessionState.activeView.syncFromSession();
            } else {
                const msg = parsed.isBatch
                    ? `已解析 ${parsed.characters.length} 个角色、${parsed.outfits.length} 套服装，重新打开「生成角色」即可查看并入库`
                    : `角色字段已生成完毕（识别 ${parsed.fieldSuggestions.length} 个字段），重新打开「生成角色」即可查看并入库`;
                notifySafe(null, msg, 'success');
            }
        } catch (err) {
            errorLog('[CharacterAiAssistant]', err);
            sessionState.running = false;
            sessionState.statusText = `生成失败：${err?.message || err}`;
            if (sessionState.activeView?.isConnected()) {
                sessionState.activeView.syncFromSession();
                showToast(doc, `生成失败：${err?.message || err}`, 'error');
            } else {
                notifySafe(null, `角色生成失败：${err?.message || err}`, 'error');
            }
        }
    });

    const close = () => {
        if (sessionState.activeView && sessionState.activeView.dlg === dialog) {
            sessionState.activeView = null;
        }
        if (sessionState.running) {
            notifySafe(doc, '后台仍在生成中，稍后重新打开弹窗或到生成记录查看', 'info');
        }
        try { if (dialog.open) dialog.close(); } catch { /* 忽略 */ }
        dialog.remove();
    };

    applyBtn?.addEventListener('click', async () => {
        if (!parsedResult) return;
        if (parsedResult.isBatch) {
            const picked = (sessionState.batchItems || []).filter(it => it.selected && String(it.name || '').trim());
            if (picked.length === 0) {
                showToast(doc, '请至少勾选一项并填写名称', 'warning');
                return;
            }
            const charItems = picked.filter(it => it.kind === 'character');
            const outfitItems = picked.filter(it => it.kind === 'outfit');
            const onlyEmpty = Boolean(onlyEmptyCb?.checked);
            const chosenGroup = getChosenGroupName();
            try {
                const latestChars = Array.isArray(getImageCharacterStore()?.characters) ? getImageCharacterStore().characters : [];
                let savedOutfits = [];
                let outfitStoreTouched = false;
                if (outfitItems.length > 0) {
                    await outfitStoreReady().catch(() => {});
                    if (getImageOutfitStoreError()) {
                        showToast(doc, '服装库读取失败，无法写入服装条目', 'error');
                        return;
                    }
                    const latestOutfits = Array.isArray(getImageOutfitStore()?.outfits) ? getImageOutfitStore().outfits : [];
                    for (const it of outfitItems) {
                        const base = it.targetId ? (latestOutfits.find(o => o.id === it.targetId) || null) : null;
                        const selMap = {};
                        for (const s of (it.raw?.fieldSuggestions || [])) {
                            const filled = Boolean(String(base?.fields?.[s.fieldId] || '').trim());
                            selMap[s.fieldId] = { selected: !(onlyEmpty && filled), mode: s.mode, tags: s.tags };
                        }
                        const rawWithName = { ...it.raw, meta: { ...(it.raw?.meta || {}), name: it.name.trim() } };
                        const plan = planOutfitAiApply(base, rawWithName, selMap, {
                            applyMeta: { name: true, aliases: true, group: false },
                            fallbackGroup: chosenGroup,
                            createIdFn: createOutfitId,
                        });
                        const toSave = normalizeOutfitEntry({ ...plan.nextOutfit, name: it.name.trim() });
                        const saved = upsertOutfit(toSave);
                        savedOutfits.push({ saved, isNew: !base });
                        outfitStoreTouched = true;
                        if (!base && activeCardKey) {
                            const binds = getOutfitBindings();
                            const prevIds = Array.isArray(binds?.cardDefaults?.[activeCardKey]) ? binds.cardDefaults[activeCardKey] : [];
                            if (!prevIds.includes(saved.id)) {
                                setOutfitCardDefaultBinding(activeCardKey, [...prevIds, saved.id]);
                            }
                        }
                    }
                    if (outfitStoreTouched) await saveImageOutfitStoreNow();
                }

                let savedChars = [];
                let charStoreTouched = false;
                const linkOutfitsToSingleChar = charItems.length === 1 && savedOutfits.length > 0;
                for (const it of charItems) {
                    const base = it.targetId ? (latestChars.find(c => c.id === it.targetId) || null) : null;
                    const selMap = {};
                    for (const s of (it.raw?.fieldSuggestions || [])) {
                        const filled = Boolean(String(base?.fields?.[s.fieldId] || '').trim());
                        selMap[s.fieldId] = { selected: !(onlyEmpty && filled), mode: s.mode, tags: s.tags };
                    }
                    const rawWithName = { ...it.raw, meta: { ...(it.raw?.meta || {}), name: it.name.trim() } };
                    const plan = planCharacterAiApply(base, rawWithName, selMap, {
                        fields,
                        applyMeta: { name: true, aliases: true, group: false },
                        fallbackGroup: chosenGroup,
                        fallbackExtendsCharId: !base && currentMode === 'create' ? (extendsSel?.value || '') : '',
                        createIdFn: createCharacterId,
                    });
                    const toSave = normalizeCharacterEntry({ ...plan.nextChar, name: it.name.trim() });
                    if (linkOutfitsToSingleChar) {
                        const ids = new Set(Array.isArray(toSave.outfitIds) ? toSave.outfitIds : []);
                        for (const entry of savedOutfits) ids.add(entry.saved.id);
                        toSave.outfitIds = [...ids];
                        if (!toSave.defaultOutfitId) toSave.defaultOutfitId = savedOutfits[0].saved.id;
                    }
                    const saved = upsertCharacter(toSave);
                    savedChars.push(saved);
                    charStoreTouched = true;
                }
                if (charStoreTouched) await saveImageCharacterStoreNow();

                showToast(doc, `已入库 ${savedChars.length} 个角色、${savedOutfits.length} 套服装`, 'success');
                resetSessionResult({ clearRequest: true });
                onApplied?.(savedChars[savedChars.length - 1] || savedOutfits[savedOutfits.length - 1]?.saved || null);
                close();
            } catch (err) {
                showToast(doc, `保存失败：${err?.message || err}`, 'error');
            }
            return;
        }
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
                        group: toSave.group || '',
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
            resetSessionResult({ clearRequest: true });
            onApplied?.(saved);
            close();
        } catch (err) {
            showToast(doc, `保存失败：${err?.message || err}`, 'error');
        }
    });

    dialog.querySelectorAll('[data-act="close"], [data-act="cancel"]').forEach(btn => btn.addEventListener('click', close));
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
    dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });

    if (hasSessionData) {
        if (requestEl && sessionState.requestText) requestEl.value = sessionState.requestText;
        if (onlyEmptyCb) onlyEmptyCb.checked = Boolean(sessionState.onlyEmpty);
        if (withOutfitCb) withOutfitCb.checked = Boolean(sessionState.withOutfit);
        if (groupCustom && sessionState.groupVal === '__NEW__') {
            groupCustom.style.display = '';
            groupCustom.value = sessionState.groupCustom || '';
        }
    }
    sessionState.activeView = {
        dlg: dialog,
        syncFromSession,
        isConnected: () => dialog.isConnected,
    };
    syncModeUi();
    syncFromSession();
    doc.body.appendChild(dialog);
    dialog.showModal();
}
