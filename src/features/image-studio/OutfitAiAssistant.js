// src/features/image-studio/OutfitAiAssistant.js
// 服装库 AI 辅助建卡与改字段弹窗（原生 <dialog>.showModal()，零 backdrop-filter）：
//   1) 复用方案 A「生图」提示词组（按「服装库」标签与独立默认 outfitAiPromptId 置顶，支持设为默认）
//   2) 注入服装字段 Schema 与当前服装草稿，解析 [outfit_meta|...] / [field|id:...|mode:...|tags:...]
//   3) 逐字段 Diff 勾选、覆盖/追加去重合并、微调后写入服装库

import configManager from '../../singleton/configManager.js';
import { callImageTaskLlm } from '../../services/image/imageLlmCaller.js';
import { ready as promptLibraryReady } from '../../singleton/promptLibraryStore.js';
import {
    IMAGE_PROMPT_PURPOSE_TAGS,
    collectImageGroupPromptCandidates,
    setImageFeatureDefaultPromptId,
    ensureDefaultOutfitAiPromptInImageGroup,
    ensureDefaultCharOutfitComboPromptInImageGroup,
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
    buildCharacterFieldSchemaText,
    parseMixedCharacterAndOutfitAiOutput,
    planCharacterAiApply,
} from '../../services/image/characterAiPromptCore.js';
import {
    createCharacterId,
    normalizeCharacterEntry,
} from '../../services/image/imageCharacterModel.js';
import {
    ready as charStoreReady,
    getImageCharacterStore,
    getImageCharacterStoreError,
    upsertCharacter,
    saveImageCharacterStoreNow,
} from '../../singleton/imageCharacterStore.js';
import {
    getImageOutfitStore,
    getImageOutfitStoreError,
    upsertOutfit,
    saveImageOutfitStoreNow,
} from '../../singleton/imageOutfitStore.js';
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

const LAST_MODE_STORAGE_KEY = 'ccore_outfit_ai_last_mode';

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
    groupVal: '',
    groupCustom: '',
    statusText: '',
    rawReply: '',
    parsedResult: null,
    batchItems: [],
    selectionState: {},
    applyMetaState: null,
    activeView: null,
};

function resetSessionResult({ clearRequest = false } = {}) {
    sessionState.statusText = '';
    sessionState.rawReply = '';
    sessionState.parsedResult = null;
    sessionState.batchItems = [];
    sessionState.selectionState = {};
    sessionState.applyMetaState = null;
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

function storeParsedOutput(rawReply, { baseFields = {}, onlyEmpty = false, currentMode = 'create', targetOutfitId = '' }) {
    const safeRaw = String(rawReply || '');
    sessionState.rawReply = safeRaw;
    const charStore = getImageCharacterStore();
    const charFields = Array.isArray(charStore?.fields) ? charStore.fields : [];
    const mixed = parseMixedCharacterAndOutfitAiOutput(safeRaw, charFields, { defaultKind: 'outfit' });
    const outfitCount = mixed.outfits.length;
    const charCount = mixed.characters.length;

    const useSingleMode = (outfitCount === 1 && charCount === 0) || (outfitCount === 0 && charCount === 0);
    if (useSingleMode) {
        const parsed = mixed.outfits[0] || parseOutfitAiOutput('');
        sessionState.parsedResult = parsed;
        sessionState.batchItems = [];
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
        sessionState.statusText = `已完成解析（识别 ${parsed.fieldSuggestions.length} 个字段）`;
        return parsed;
    }

    const existingOutfits = Array.isArray(getImageOutfitStore()?.outfits) ? getImageOutfitStore().outfits : [];
    const existingChars = Array.isArray(charStore?.characters) ? charStore.characters : [];
    const batchItems = [];
    mixed.outfits.forEach((o, idx) => {
        const fallbackId = (currentMode === 'edit' && idx === 0) ? targetOutfitId : '';
        batchItems.push({
            key: `outfit_${idx}`,
            kind: 'outfit',
            selected: true,
            name: String(o.meta?.name || '').trim() || `AI 新建服装 ${idx + 1}`,
            targetId: findMatchingEntryId(existingOutfits, o.meta?.name, o.meta?.aliases, fallbackId),
            raw: o,
        });
    });
    mixed.characters.forEach((c, idx) => {
        batchItems.push({
            key: `char_${idx}`,
            kind: 'character',
            selected: true,
            name: String(c.meta?.name || '').trim() || `AI 新建角色 ${idx + 1}`,
            targetId: findMatchingEntryId(existingChars, c.meta?.name, c.meta?.aliases),
            raw: c,
        });
    });
    const parsed = {
        isBatch: true,
        outfits: mixed.outfits,
        characters: mixed.characters,
        fieldSuggestions: [],
    };
    sessionState.parsedResult = parsed;
    sessionState.batchItems = batchItems;
    sessionState.selectionState = {};
    sessionState.statusText = `已解析 ${outfitCount} 套服装、${charCount} 个角色`;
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
    mode = null,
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
    await charStoreReady().catch(() => {});
    await ensureDefaultOutfitAiPromptInImageGroup().catch(() => {});
    await ensureDefaultCharOutfitComboPromptInImageGroup().catch(() => {});

    doc.querySelector('dialog.np-outfit-ai-dialog')?.remove();

    const store = getImageOutfitStore();
    const allOutfits = Array.isArray(store.outfits) ? store.outfits : [];
    const existingGroups = listOutfitGroups(allOutfits);
    const hasTargetOutfit = Boolean(outfit && outfit.id);
    const hasSessionData = sessionState.running || Boolean(sessionState.parsedResult) || Boolean(sessionState.rawReply);
    const preferredMode = (mode === 'create' || mode === 'edit') ? mode : loadLastMode();
    let currentMode = (hasSessionData && sessionState.mode === 'edit' && hasTargetOutfit && sessionState.targetId === outfit.id)
        ? 'edit'
        : ((preferredMode === 'edit' && hasTargetOutfit) ? 'edit' : 'create');

    const promptCandidates = collectOutfitAiPromptCandidates();
    if (!sessionState.applyMetaState) {
        sessionState.applyMetaState = { name: !hasTargetOutfit || currentMode === 'create', aliases: true, group: false };
    } else {
        sessionState.applyMetaState.group = false;
    }
    let parsedResult = sessionState.parsedResult;
    let selectionState = sessionState.selectionState;
    let applyMetaState = sessionState.applyMetaState;
    let generating = sessionState.running;

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-chatu8-import-dialog np-char-ai-dialog np-outfit-ai-dialog';

    const preferredTplId = hasSessionData && sessionState.templateId ? sessionState.templateId : '';
    const templateOpts = [
        ...promptCandidates.map((p, idx) => {
            const isSel = preferredTplId ? p.id === preferredTplId : idx === 0;
            return `<option value="${escapeHtml(p.id)}"${isSel ? ' selected' : ''}>[${escapeHtml(p.groupName)}] ${escapeHtml(p.label)}${p.isPinnedDefault ? ' (默认)' : (p.isPurposeMatch ? ' ★' : '')}</option>`;
        }),
        `<option value="__BUILTIN__"${(promptCandidates.length === 0 || preferredTplId === '__BUILTIN__') ? ' selected' : ''}>内置默认（服装库默认提示词）</option>`,
    ].join('');

    const initGroupVal = hasSessionData ? (sessionState.groupVal || defaultGroup) : defaultGroup;
    const groupOpts = [
        '<option value="">未分组</option>',
        ...existingGroups.map(g => (
            `<option value="${escapeHtml(g)}"${g === initGroupVal ? ' selected' : ''}>${escapeHtml(g)}</option>`
        )),
        `<option value="__NEW__"${initGroupVal === '__NEW__' ? ' selected' : ''}>+ 新建分组…</option>`,
    ].join('');

    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>生成服装 / 修改服装字段</h3>
            </div>
            <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="np-field-dialog-body">
            <div class="np-char-ai-top-section">
                <label class="np-char-ai-top-label">提示词模板（来自「生图」组 · 可单独设默认）</label>
                <div class="np-char-ai-top-bar">
                    <div class="np-char-ai-tpl-wrap">
                        <select data-el="template">${templateOpts}</select>
                        <button type="button" class="btn-secondary" data-act="pin-template" title="将所选条目设为服装库默认提示词">设为默认</button>
                    </div>
                    <div class="np-char-ai-mode-tabs">
                        <button type="button" class="btn-secondary" data-mode="create">新建服装</button>
                        <button type="button" class="btn-secondary" data-mode="edit" ${hasTargetOutfit ? '' : 'disabled title="当前未选中服装"'}>修改当前服装${hasTargetOutfit ? `（${escapeHtml(outfit.name || '')}）` : ''}</button>
                    </div>
                </div>
            </div>

            <div class="np-chatu8-import-controls np-char-ai-create-opts np-char-ai-create-opts-1col" data-el="create-opts">
                <div class="form-group form-stacked">
                    <label>目标分组</label>
                    <select data-opt="group-select">${groupOpts}</select>
                    <input type="text" data-opt="group-custom" placeholder="输入新分组名…" style="display:none;margin-top:4px;" />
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

            <div class="np-avatar-gen-run-bar np-char-ai-run-bar">
                <div class="np-char-ai-run-opts">
                    <label class="np-char-ai-inline-check">
                        <input type="checkbox" data-opt="only-empty" />
                        <span>仅补全空字段</span>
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
                <button type="button" class="btn-primary" data-act="apply" disabled>确认写入服装库</button>
            </div>
        </div>
    `;

    const requestEl = dialog.querySelector('[data-el="request"]');
    const templateSel = dialog.querySelector('[data-el="template"]');
    const createOptsEl = dialog.querySelector('[data-el="create-opts"]');
    const groupSel = dialog.querySelector('[data-opt="group-select"]');
    const groupCustom = dialog.querySelector('[data-opt="group-custom"]');
    const onlyEmptyCb = dialog.querySelector('[data-opt="only-empty"]');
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
        if (createOptsEl) {
            createOptsEl.style.display = currentMode === 'create' ? '' : 'none';
        }
        if (!hasSessionData || !sessionState.parsedResult) {
            applyMetaState.name = currentMode === 'create';
            applyMetaState.group = false;
        }
    };

    const getWorkingBaseOutfit = () => (currentMode === 'edit' && hasTargetOutfit ? outfit : null);
    const getChosenGroupName = () => {
        const val = groupSel?.value || '';
        return val === '__NEW__' ? String(groupCustom?.value || '').trim() : val;
    };

    const renderBatchPreview = () => {
        if (!diffWrap || !parsedResult?.isBatch) return;
        const items = Array.isArray(sessionState.batchItems) ? sessionState.batchItems : [];
        const latestOutfits = Array.isArray(getImageOutfitStore()?.outfits) ? getImageOutfitStore().outfits : [];
        const latestChars = Array.isArray(getImageCharacterStore()?.characters) ? getImageCharacterStore().characters : [];
        const outfitCount = items.filter(it => it.kind === 'outfit').length;
        const charCount = items.filter(it => it.kind === 'character').length;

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
            <div class="np-char-ai-note"><b>批量 / 混合入库预览：</b>识别到 ${outfitCount} 套服装、${charCount} 个角色，可分别勾选并选择「新建」或「更新」已有条目。</div>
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
            ${meta.notes ? `<div class="np-char-ai-note"><b>说明：</b>${escapeHtml(meta.notes)}</div>` : ''}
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
        if (parsedResult.isBatch) {
            const picked = (sessionState.batchItems || []).filter(it => it.selected && String(it.name || '').trim());
            const oCnt = picked.filter(it => it.kind === 'outfit').length;
            const cCnt = picked.filter(it => it.kind === 'character').length;
            if (summaryEl) summaryEl.textContent = `批量模式：已勾选 ${oCnt} 套服装、${cCnt} 个角色`;
            if (applyBtn) {
                applyBtn.disabled = picked.length === 0;
                applyBtn.textContent = picked.length > 0 ? `确认入库（${picked.length} 项）` : '确认入库';
            }
            return;
        }
        if (applyBtn) applyBtn.textContent = '确认写入服装库';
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
            sessionState.mode = nextMode;
            saveLastMode(nextMode);
            sessionState.targetId = nextMode === 'edit' ? (outfit?.id || '') : '';
            applyMetaState.name = currentMode === 'create';
            applyMetaState.group = false;
            syncModeUi();
            if (parsedResult) renderDiffPreview();
        });
    });

    requestEl?.addEventListener('input', () => { sessionState.requestText = requestEl.value; });
    templateSel?.addEventListener('change', () => { sessionState.templateId = templateSel.value; });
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
        const parsed = storeParsedOutput(rawText, {
            baseFields: getWorkingBaseOutfit()?.fields || {},
            onlyEmpty: Boolean(onlyEmptyCb?.checked),
            currentMode,
            targetOutfitId: currentMode === 'edit' ? (outfit?.id || '') : '',
        });
        if (pastePanel) pastePanel.style.display = 'none';
        syncFromSession();
        if (parsed.isBatch) {
            showToast(doc, `已解析 ${parsed.outfits.length} 套服装、${parsed.characters.length} 个角色`, 'success');
        } else if (parsed.fieldSuggestions.length === 0) {
            showToast(doc, '未解析出有效服装字段，可展开下方「查看原始输出」排查', 'warning');
        } else {
            showToast(doc, `已解析 ${parsed.fieldSuggestions.length} 个字段`, 'success');
        }
    });
    clearResultBtn?.addEventListener('click', () => {
        resetSessionResult({ clearRequest: false });
        syncFromSession();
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
        sessionState.onlyEmpty = onlyEmptyCb.checked;
        if (!parsedResult || parsedResult.isBatch) return;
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
        if (sessionState.running) return;
        const rawReq = String(requestEl?.value || '').trim();
        if (!rawReq) {
            showToast(doc, '请先填写服装描述或导入参考资料', 'warning');
            requestEl?.focus();
            return;
        }

        const chosenTplId = templateSel?.value || '__BUILTIN__';
        const chosenTplObj = promptCandidates.find(p => p.id === chosenTplId);
        const chosenTpl = chosenTplObj?.content || buildDefaultOutfitAiPrompt();
        const baseOutfit = getWorkingBaseOutfit();
        const reqWithConstraint = onlyEmptyCb?.checked
            ? `${rawReq}\n\n（重要要求：仅补全当前空缺字段，不要修改已有非空字段）`
            : rawReq;

        const schemaText = buildOutfitFieldSchemaText();
        const charFields = Array.isArray(getImageCharacterStore()?.fields) ? getImageCharacterStore().fields : [];
        const charSchemaText = buildCharacterFieldSchemaText(charFields);
        const currentText = buildOutfitCurrentContextText(baseOutfit);
        const finalPrompt = expandOutfitAiPrompt(chosenTpl, { schemaText, charSchemaText, currentText, requestText: reqWithConstraint });

        sessionState.running = true;
        sessionState.mode = currentMode;
        sessionState.targetId = currentMode === 'edit' ? (baseOutfit?.id || '') : '';
        sessionState.requestText = requestEl?.value || '';
        sessionState.templateId = chosenTplId;
        sessionState.onlyEmpty = Boolean(onlyEmptyCb?.checked);
        sessionState.groupVal = groupSel?.value || '';
        sessionState.groupCustom = groupCustom?.value || '';
        sessionState.statusText = '正在分析并拆解服装字段…';
        const runBaseFields = { ...(baseOutfit?.fields || {}) };
        syncFromSession();

        try {
            const res = await callImageTaskLlm({
                promptText: finalPrompt,
                sourceLabel: '工作台::服装库',
                promptRole: chosenTplObj?.role || '',
                hideAllChat: false,
            });
            const parsed = storeParsedOutput(res?.text || '', {
                baseFields: runBaseFields,
                onlyEmpty: sessionState.onlyEmpty,
                currentMode: sessionState.mode,
                targetOutfitId: sessionState.targetId,
            });
            sessionState.running = false;
            if (sessionState.activeView?.isConnected()) {
                sessionState.activeView.syncFromSession();
            } else {
                const msg = parsed.isBatch
                    ? `已解析 ${parsed.outfits.length} 套服装、${parsed.characters.length} 个角色，重新打开「生成服装」即可查看并入库`
                    : `服装字段已生成完毕（识别 ${parsed.fieldSuggestions.length} 个字段），重新打开「生成服装」即可查看并入库`;
                notifySafe(null, msg, 'success');
            }
        } catch (err) {
            errorLog('[OutfitAiAssistant]', err);
            sessionState.running = false;
            sessionState.statusText = `生成失败：${err?.message || err}`;
            if (sessionState.activeView?.isConnected()) {
                sessionState.activeView.syncFromSession();
                showToast(doc, `生成失败：${err?.message || err}`, 'error');
            } else {
                notifySafe(null, `服装生成失败：${err?.message || err}`, 'error');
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
            const outfitItems = picked.filter(it => it.kind === 'outfit');
            const charItems = picked.filter(it => it.kind === 'character');
            const onlyEmpty = Boolean(onlyEmptyCb?.checked);
            const chosenGroup = getChosenGroupName();
            try {
                const latestOutfits = Array.isArray(getImageOutfitStore()?.outfits) ? getImageOutfitStore().outfits : [];
                let savedOutfits = [];
                let outfitStoreTouched = false;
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
                    savedOutfits.push(saved);
                    outfitStoreTouched = true;
                }
                if (outfitStoreTouched) await saveImageOutfitStoreNow();

                let savedChars = [];
                let charStoreTouched = false;
                if (charItems.length > 0) {
                    await charStoreReady().catch(() => {});
                    if (getImageCharacterStoreError()) {
                        showToast(doc, '角色库读取失败，无法写入角色条目', 'error');
                        return;
                    }
                    const charStore = getImageCharacterStore();
                    const charFields = Array.isArray(charStore?.fields) ? charStore.fields : [];
                    const latestChars = Array.isArray(charStore?.characters) ? charStore.characters : [];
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
                            fields: charFields,
                            applyMeta: { name: true, aliases: true, group: false },
                            fallbackGroup: chosenGroup,
                            createIdFn: createCharacterId,
                        });
                        const toSave = normalizeCharacterEntry({ ...plan.nextChar, name: it.name.trim() });
                        if (linkOutfitsToSingleChar) {
                            const ids = new Set(Array.isArray(toSave.outfitIds) ? toSave.outfitIds : []);
                            for (const savedOutfit of savedOutfits) ids.add(savedOutfit.id);
                            toSave.outfitIds = [...ids];
                            if (!toSave.defaultOutfitId) toSave.defaultOutfitId = savedOutfits[0].id;
                        }
                        const saved = upsertCharacter(toSave);
                        savedChars.push(saved);
                        charStoreTouched = true;
                    }
                    if (charStoreTouched) await saveImageCharacterStoreNow();
                }

                showToast(doc, `已入库 ${savedOutfits.length} 套服装、${savedChars.length} 个角色`, 'success');
                resetSessionResult({ clearRequest: true });
                onApplied?.(savedOutfits[savedOutfits.length - 1] || savedChars[savedChars.length - 1] || null);
                close();
            } catch (err) {
                showToast(doc, `保存失败：${err?.message || err}`, 'error');
            }
            return;
        }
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
