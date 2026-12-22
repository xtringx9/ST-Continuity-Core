// 提示词库视图（module-editor 顶层导航「提示词库」）
// Master-Detail：左=提示词组列表（复用模块/生成内容列表样式，点击切换、拖拽排序、删除检查引用）；
// 右=组内容（组信息 + 旧版生成内容提示词页同款：标签/排序/分页/搜索/批量解析/卡片）。
// 数据直接读写 promptLibraryStore（独立文件，非 module_config 草稿）；配置引用通过 promptLibraryService 清理。

import * as store from '../../singleton/promptLibraryStore.js';
import configManager from '../../singleton/configManager.js';
import {
    collectPromptReferences,
    cleanupPromptReferences,
    inspectDefaultImagePromptsStatus,
    restoreDefaultImagePrompts,
    inspectDefaultVoicePromptsStatus,
    restoreDefaultVoicePrompts,
    inspectDefaultModulePromptsStatus,
    restoreDefaultModulePrompts,
    classifyPromptGroupKind,
    partitionPromptGroups,
} from '../../services/promptLibraryService.js';
import {
    handlePromptLibraryExport,
    handlePromptLibraryImport,
    mergeImportedPromptGroups,
} from './PromptLibraryImportExport.js';
import { openPromptEditDialog, parsePromptImportText, pasteIntoTextarea, canReadClipboard } from './PromptEditDialog.js';
import { openPostActionManagerDialog } from './PostActionManagerDialog.js';
import { normalizePromptPostAction, isDefaultPostAction } from '../../services/postActionCore.js';
import { normalizePromptPreAction, isDefaultPreAction } from '../../services/preActionCore.js';
import { openImagePresetEditDialog } from '../../shared/ImagePresetEditorDialog.js';
import {
    IMAGE_PRESET_PROVIDERS,
    collectTagsByGroupCategory,
    normalizeImagePresetPrompt,
} from '../../services/image/imagePresetCore.js';
import {
    resolvePresetPreviewSrc,
    cleanupOrphanPresetPreviews,
} from '../../services/image/imagePresetPreview.js';
import { handleDragStart, handleDragOver, handleDragEnter, handleDragLeave, handleDrop, handleDragEnd } from './DragHandler.js';
import { generatePromptLibraryChangesSummary } from './PromptLibraryChangesSummary.js';
import { IframeDialog, confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';
import { mountPromptSelectField } from '../../shared/PromptPicker.js';
import {
    PROMPT_FILTER_UNTAGGED,
    collectPromptTags,
    sortPromptTags,
    hasUntaggedPrompt,
    matchesPromptTag,
    matchesPromptKeyword,
    PROMPT_SORT_KEY,
    getPromptSortMode,
    sortPromptsForDisplay,
} from '../../shared/promptFilter.js';
import { translate } from '../../../../../../i18n.js';
import { errorLog } from '../../utils/logger.js';

const GROUP_TYPE_LABELS = { simple: '简单提示词', generator: '完整提示词', image: '图像预设' };
const PROMPT_ROW_HEIGHT = 43;
const PROMPTS_CHROME_HEIGHT = 170;

let doc = null;
let selectedGroupId = null;
let groupSearchTerm = '';
let promptSearchTerm = '';
let promptTagFilter = '';
let promptPage = 0;
let promptSortMode = getPromptSortMode();
let lastDetailGroupId = null;
let renderTimer = null;
let boundDoc = null;
let windowListenersBound = false;

// 提示词库草稿（显式保存 + ChangeSummary；未保存前不影响主运行时的生效库）
let draftLibrary = null;
let savedSnapshot = null;
let draftDirty = false;
let isSavingDraft = false;

// 批量移动模式（复用当前筛选/搜索，在底部页码栏左侧展开操作区）
let selectionMode = false;
const selectedPromptIds = new Set();
let moveTargetGroupId = '';
let promptDragEndAt = 0;

function cloneJson(value) {
    try { return JSON.parse(JSON.stringify(value)); } catch { return null; }
}

function loadDraftFromStore() {
    const live = store.getPromptLibrary();
    draftLibrary = cloneJson(live) || { schemaVersion: 1, updatedAt: 0, groups: [] };
    savedSnapshot = cloneJson(draftLibrary);
    draftDirty = false;
}

function getDraftLibrary() {
    if (!draftLibrary) draftLibrary = cloneJson(store.getPromptLibrary()) || { schemaVersion: 1, updatedAt: 0, groups: [] };
    return draftLibrary;
}

function getDraftGroups() {
    return getDraftLibrary().groups || [];
}

function getDraftGroupById(id) {
    if (!id) return null;
    return getDraftGroups().find(g => g.id === id) || null;
}

function mutateDraft(mutator) {
    if (store.getPromptLibraryError()) throw store.getPromptLibraryError();
    if (!store.isPromptLibraryLoaded()) throw new Error('提示词库尚未加载完成');
    const lib = getDraftLibrary();
    const result = mutator(lib);
    lib.updatedAt = Date.now();
    draftDirty = true;
    updateSaveButtonState();
    scheduleRender();
    return result;
}

function exitSelectionMode() {
    selectionMode = false;
    selectedPromptIds.clear();
    moveTargetGroupId = '';
}

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function scheduleRender() {
    if (renderTimer) clearTimeout(renderTimer);
    renderTimer = setTimeout(() => {
        renderTimer = null;
        renderAll();
    }, 0);
}

function countGroupReferences(groupId) {
    let n = configManager.getGenerators(true).filter(g => (g.promptGroupIds || []).includes(groupId)).length;
    const moduleAsync = configManager.getModuleAsyncConfig?.() || {};
    if ((moduleAsync.promptGroupIds || []).includes(groupId)) n++;
    const imgCfg = configManager.getImageConfig?.() || {};
    const imageEntryId = imgCfg?.prompt?.promptEntryId || '';
    const imgPromptGroups = Array.isArray(imgCfg?.prompt?.promptGroupIds) ? imgCfg.prompt.promptGroupIds : [];
    const defaultPresetId = imgCfg?.nai?.defaultPresetId || '';
    const g = store.getPromptGroupById(groupId);
    if (imgPromptGroups.includes(groupId)) n++;
    if (imageEntryId && (g?.prompts || []).some(p => p.id === imageEntryId)) n++;
    if (defaultPresetId && (g?.prompts || []).some(p => p.id === defaultPresetId)) n++;
    const voiceCfg = configManager.getVoiceConfig?.() || {};
    const voicePromptGroups = Array.isArray(voiceCfg?.prompt?.promptGroupIds) ? voiceCfg.prompt.promptGroupIds : [];
    const voiceEntryId = voiceCfg?.prompt?.promptEntryId || '';
    if (voicePromptGroups.includes(groupId)) n++;
    else if (voiceEntryId && (g?.prompts || []).some(p => p.id === voiceEntryId)) n++;
    return n;
}

function updateSaveButtonState() {
    const btn = doc?.getElementById('header-promptlib-save-btn');
    if (!btn) return;
    const disabled = !!store.getPromptLibraryError() || !draftDirty || isSavingDraft;
    btn.disabled = disabled;
    btn.classList.toggle('btn-primary', !disabled);
    btn.classList.toggle('btn-secondary', disabled);
}

function getGroupClassificationContext() {
    const imgCfg = configManager.getImageConfig?.() || {};
    const voiceCfg = configManager.getVoiceConfig?.() || {};
    const moduleAsyncCfg = configManager.getModuleAsyncConfig?.() || {};
    return {
        imageBoundGroupIds: Array.isArray(imgCfg?.prompt?.promptGroupIds) ? imgCfg.prompt.promptGroupIds : [],
        voiceBoundGroupIds: Array.isArray(voiceCfg?.prompt?.promptGroupIds) ? voiceCfg.prompt.promptGroupIds : [],
        moduleBoundGroupIds: Array.isArray(moduleAsyncCfg?.promptGroupIds) ? moduleAsyncCfg.promptGroupIds : [],
    };
}

function ensureGroupSelected() {
    const groups = getDraftGroups();
    if (!groups.length) {
        selectedGroupId = null;
        return;
    }
    if (!selectedGroupId || !groups.some(g => g.id === selectedGroupId)) {
        const { builtinGroups, customGroups } = partitionPromptGroups(groups, getGroupClassificationContext());
        selectedGroupId = builtinGroups[0]?.id || customGroups[0]?.id || groups[0].id;
    }
}

function renderAll() {
    if (!doc) return;
    ensureGroupSelected();
    renderGroupList();
    renderGroupDetail();
    updateSaveButtonState();
}

/* ===================== 左栏：提示词组列表 ===================== */

function renderGroupList() {
    const listEl = doc.getElementById('promptlib-group-list');
    if (!listEl) return;
    const err = store.getPromptLibraryError();
    if (err) {
        listEl.innerHTML = `<div style="padding:12px;color:var(--text-error,#f66);font-size:12px;">提示词库读取失败：${escapeHtml(err.message || err)}<br>为避免覆盖已有数据，已禁止保存。</div>`;
        return;
    }
    const allGroups = getDraftGroups();
    const kw = groupSearchTerm.trim().toLowerCase();
    const visible = kw
        ? allGroups.filter(g => `${g.name || ''} ${GROUP_TYPE_LABELS[g.type] || g.type || ''}`.toLowerCase().includes(kw))
        : allGroups;

    if (!visible.length) {
        listEl.innerHTML = `<div style="padding: 10px; text-align: center; color: var(--text-secondary); font-size: 12px;">${allGroups.length ? '无匹配提示词组' : '还没有提示词组，点击 + 新建'}</div>`;
        return;
    }

    listEl.innerHTML = '';
    const renderGroupItem = (group, kindInfo) => {
        const item = doc.createElement('div');
        item.className = 'module-list-item promptlib-group-item';
        if (group.id === selectedGroupId) item.classList.add('active');
        const index = allGroups.indexOf(group);
        item.dataset.index = String(index);
        item.draggable = true;
        const groupName = group.name || '未命名提示词组';
        const refs = countGroupReferences(group.id);
        const badgeHtml = kindInfo?.isBuiltin && kindInfo?.builtinBadge && kindInfo.builtinBadge !== groupName
            ? `<small class="promptlib-item-meta" style="opacity:0.7;">${escapeHtml(kindInfo.builtinBadge)}</small>`
            : '';
        item.innerHTML = `
            <div class="module-item-content">
                <div class="module-item-header">
                    <span class="module-item-name" title="${escapeHtml(groupName)}">${escapeHtml(groupName)}</span>
                    ${badgeHtml}
                    <small class="promptlib-item-meta">${(group.prompts || []).length}条 · 引用${refs}</small>
                </div>
            </div>
        `;
        item.addEventListener('click', () => {
            selectedGroupId = group.id;
            renderAll();
            const win = doc.defaultView || window;
            if (win.innerWidth <= 768) doc.body.classList.add('mobile-view-detail-module');
        });

        // 拖拽排序复用模块左栏的 DragHandler（半透明占位、上下插入线、拖拽图一致）
        item.addEventListener('dragstart', (e) => handleDragStart(e, item, 'module', item));
        item.addEventListener('dragenter', handleDragEnter);
        item.addEventListener('dragover', handleDragOver);
        item.addEventListener('dragleave', handleDragLeave);
        item.addEventListener('drop', (e) => {
            e.preventDefault();
            handleDrop(e, item, 'module', getDraftGroups(), () => {
                // DragHandler 已直接调整 groups 顺序；这里补齐草稿时间、脏状态与重渲
                mutateDraft(() => {});
            });
        });
        item.addEventListener('dragend', (e) => handleDragEnd(e, doc));
        listEl.appendChild(item);
    };

    const { builtinGroups, customGroups, kindById } = partitionPromptGroups(visible, getGroupClassificationContext());

    if (builtinGroups.length > 0) {
        const hdr = doc.createElement('div');
        hdr.className = 'gen-list-group-hdr';
        hdr.textContent = '内置提示词组';
        listEl.appendChild(hdr);
        builtinGroups.forEach(group => renderGroupItem(group, kindById.get(group.id) || classifyPromptGroupKind(group, getGroupClassificationContext())));
    }

    const customHdr = doc.createElement('div');
    customHdr.className = 'gen-list-group-hdr';
    customHdr.textContent = '自定义提示词组';
    listEl.appendChild(customHdr);

    if (customGroups.length === 0) {
        const empty = doc.createElement('div');
        empty.style.cssText = 'padding: 10px; text-align: center; color: var(--text-secondary); font-size: 12px;';
        empty.textContent = kw ? '无匹配自定义提示词组' : '暂无自定义提示词组，点击上方 + 新建';
        listEl.appendChild(empty);
    } else {
        customGroups.forEach(group => renderGroupItem(group, kindById.get(group.id)));
    }
}

/* ===================== 右栏：组详情 ===================== */

function renderGroupDetail() {
    const detailEl = doc.getElementById('promptlib-detail');
    if (!detailEl) return;
    if (store.getPromptLibraryError()) {
        detailEl.innerHTML = `<div style="text-align:center;margin-top:50px;color:var(--text-error,#f66);">提示词库读取失败，已禁止编辑与保存。</div>`;
        return;
    }
    const group = getDraftGroupById(selectedGroupId);
    if (!group) {
        detailEl.innerHTML = `<div style="text-align: center; margin-top: 50px; color: var(--text-muted);"><p>请从左侧选择一个提示词组进行编辑</p><p>或点击 + 新建提示词组</p></div>`;
        return;
    }
    if (lastDetailGroupId !== group.id) {
        promptSearchTerm = '';
        promptTagFilter = '';
        promptPage = 0;
        exitSelectionMode();
        lastDetailGroupId = group.id;
    }
    const isText = store.isTextGroupType(group.type);
    const isImage = store.isImageGroupType(group.type);
    const groupName = group.name || '未命名提示词组';

    detailEl.innerHTML = `
        <div class="settings-container module-detail-view">
            <div class="detail-tabs">
                <div class="sticky-title-group">
                    <button id="btn-promptlib-back" class="mobile-only btn-back-icon" title="${escapeHtml(translate('ccore_title_back_to_list'))}">❮</button>
                    <span class="sticky-module-name" title="${escapeHtml(groupName)}">${escapeHtml(groupName)}</span>
                    <button id="btn-delete-prompt-group" class="btn-delete-small" title="删除提示词组">🗑️</button>
                </div>
                <div class="detail-tab-item active">${isImage ? '图像预设' : '提示词'}</div>
            </div>
            <div class="promptlib-group-meta">
                <label class="promptlib-meta-field">
                    <span>组名</span>
                    <input type="text" id="promptlib-group-name" value="${escapeHtml(group.name || '')}" placeholder="提示词组名称">
                </label>
                ${isText ? `
                <label class="promptlib-meta-field">
                    <span>默认角色</span>
                    <select id="promptlib-group-role">
                        ${store.PROMPT_ROLES.map(r => `<option value="${r}" ${(group.role || 'user') === r ? 'selected' : ''}>${r}</option>`).join('')}
                    </select>
                </label>
                <div class="promptlib-meta-field promptlib-meta-field-default">
                    <span>默认提示词</span>
                    <div id="promptlib-group-default"></div>
                </div>` : ''}
                ${isImage ? `
                <label class="promptlib-meta-field">
                    <span>默认后端</span>
                    <select id="promptlib-group-provider">
                        ${IMAGE_PRESET_PROVIDERS.map(pv => `<option value="${pv}" ${(group.provider || 'nai') === pv ? 'selected' : ''}>${pv.toUpperCase()}</option>`).join('')}
                    </select>
                </label>` : ''}
            </div>
            ${isText ? `
            <div class="promptlib-qr-settings">
                <label class="promptlib-meta-field" title="${escapeHtml(translate('ccore_promptlib_qr_mode_title'))}">
                    <span>${escapeHtml(translate('ccore_promptlib_qr_mode'))}</span>
                    <select id="promptlib-group-qr-mode">
                        ${['none', 'items', 'group'].map(mode => `<option value="${mode}" ${(group.quickReplyMode || 'none') === mode ? 'selected' : ''}>${escapeHtml(translate(mode === 'none' ? 'ccore_promptlib_qr_none' : mode === 'items' ? 'ccore_promptlib_qr_items' : 'ccore_promptlib_qr_group'))}</option>`).join('')}
                    </select>
                </label>
                <label class="promptlib-meta-field" title="${escapeHtml(translate('ccore_promptlib_qr_action_title'))}">
                    <span>${escapeHtml(translate('ccore_promptlib_qr_action'))}</span>
                    <select id="promptlib-group-qr-action">
                        <option value="insert" ${(group.quickReplyClickAction || 'insert') === 'insert' ? 'selected' : ''}>${escapeHtml(translate('ccore_promptlib_qr_action_insert'))}</option>
                        <option value="send" ${(group.quickReplyClickAction || 'insert') === 'send' ? 'selected' : ''}>${escapeHtml(translate('ccore_promptlib_qr_action_send'))}</option>
                    </select>
                </label>
            </div>` : ''}
            <div class="prompts-section">
                <h3>
                    <span>${escapeHtml(isImage ? '预设列表' : translate('ccore_gen_title_prompts'))}</span>
                    <span class="variable-count" id="promptlib-prompt-count"></span>
                    <select class="cc-prompt-sort" id="promptlib-sort" title="${escapeHtml(translate('ccore_gen_sort_title'))}">
                        <option value="default" ${promptSortMode === 'default' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_sort_default'))}</option>
                        <option value="default-desc" ${promptSortMode === 'default-desc' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_sort_default_desc'))}</option>
                        <option value="name" ${promptSortMode === 'name' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_sort_name'))}</option>
                        <option value="name-desc" ${promptSortMode === 'name-desc' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_sort_name_desc'))}</option>
                    </select>
                    <button type="button" class="btn-secondary" id="promptlib-manage-tags">${escapeHtml(translate('ccore_gen_tag_manage_btn'))}</button>
                    ${isText ? `<button type="button" class="btn-secondary" id="promptlib-manage-post-actions" title="管理可复用返回后动作脚本">后置动作</button>` : ''}
                    <div class="cc-prompt-import-bar">
                        ${isImage ? '' : `<textarea id="promptlib-import-input" rows="1" placeholder="${escapeHtml(translate('ccore_gen_prompt_import_ph'))}"></textarea>`}
                        ${(!isImage && canReadClipboard()) ? `<button type="button" class="btn-secondary cc-prompt-parse-btn" id="promptlib-import-paste" title="${escapeHtml(translate('ccore_gen_prompt_paste_btn_title'))}">${escapeHtml(translate('ccore_gen_prompt_paste'))}</button>` : ''}
                        <button type="button" class="btn-secondary cc-prompt-add-btn" id="promptlib-add-prompt">+ ${escapeHtml(isImage ? '新增图像预设' : translate('ccore_gen_btn_add_prompt'))}</button>
                    </div>
                </h3>
                <div class="prompt-tag-filter" id="promptlib-tag-filter" hidden></div>
                <div class="cc-prompt-toolbar">
                    <div class="cc-prompt-search-wrap">
                        <input type="text" class="cc-prompt-search" id="promptlib-prompt-search" value="${escapeHtml(promptSearchTerm)}" placeholder="${escapeHtml(translate('ccore_gen_prompt_search_ph'))}">
                        <button type="button" class="cc-prompt-search-clear" id="promptlib-search-clear" title="${escapeHtml(translate('ccore_gen_prompt_search_clear'))}" hidden>×</button>
                    </div>
                    <div class="cc-prompt-pager" id="promptlib-pager-top"></div>
                </div>
                <div id="promptlib-prompt-list"></div>
                <div class="cc-prompt-bottom-bar">
                    <div class="cc-prompt-batch-controls" id="promptlib-batch-controls"></div>
                    <div class="cc-prompt-pager" id="promptlib-pager-bottom"></div>
                </div>
            </div>
        </div>
    `;

    // 组信息
    doc.getElementById('promptlib-group-name')?.addEventListener('change', (e) => {
        const name = (e.target.value || '').trim() || '未命名提示词组';
        try {
            mutateDraft((lib) => {
                const g = lib.groups.find(x => x.id === group.id);
                if (g) g.name = name;
            });
        } catch (err) { errorLog('[PromptLibrary] 改名失败:', err); }
    });
    doc.getElementById('promptlib-group-role')?.addEventListener('change', (e) => {
        const role = store.PROMPT_ROLES.includes(e.target.value) ? e.target.value : 'user';
        try {
            mutateDraft((lib) => {
                const g = lib.groups.find(x => x.id === group.id);
                if (g) g.role = role;
            });
        } catch (err) { errorLog('[PromptLibrary] 改角色失败:', err); }
    });
    doc.getElementById('promptlib-group-provider')?.addEventListener('change', (e) => {
        const provider = IMAGE_PRESET_PROVIDERS.includes(e.target.value) ? e.target.value : 'nai';
        try {
            mutateDraft((lib) => {
                const g = lib.groups.find(x => x.id === group.id);
                if (g) g.provider = provider;
            });
        } catch (err) { errorLog('[PromptLibrary] 改图像后端失败:', err); }
    });
    doc.getElementById('promptlib-group-qr-mode')?.addEventListener('change', (e) => {
        const mode = e.target.value === 'items' || e.target.value === 'group' ? e.target.value : 'none';
        try {
            mutateDraft((lib) => {
                const g = lib.groups.find(x => x.id === group.id);
                if (g) g.quickReplyMode = mode;
            });
        } catch (err) { errorLog('[PromptLibrary] 改快速回复栏模式失败:', err); }
    });
    doc.getElementById('promptlib-group-qr-action')?.addEventListener('change', (e) => {
        const clickAction = e.target.value === 'send' ? 'send' : 'insert';
        try {
            mutateDraft((lib) => {
                const g = lib.groups.find(x => x.id === group.id);
                if (g) g.quickReplyClickAction = clickAction;
            });
        } catch (err) { errorLog('[PromptLibrary] 改快速回复点击行为失败:', err); }
    });
    const defaultFieldEl = doc.getElementById('promptlib-group-default');
    if (defaultFieldEl) {
        mountPromptSelectField(doc, defaultFieldEl, {
            prompts: group.prompts || [],
            value: group.defaultPromptId || '',
            allowEmpty: true,
            emptyLabel: '自动：首条',
            title: '选择默认提示词',
            onChange: (value) => {
                try {
                    mutateDraft((lib) => {
                        const g = lib.groups.find(x => x.id === group.id);
                        if (g) g.defaultPromptId = value || '';
                    });
                } catch (err) { errorLog('[PromptLibrary] 设置默认提示词失败:', err); }
            },
        });
    }
    doc.getElementById('btn-promptlib-back')?.addEventListener('click', () => {
        doc.body.classList.remove('mobile-view-detail-module');
    });
    doc.getElementById('btn-delete-prompt-group')?.addEventListener('click', () => deletePromptGroup(group));

    // 提示词搜索
    const searchEl = doc.getElementById('promptlib-prompt-search');
    const clearEl = doc.getElementById('promptlib-search-clear');
    const syncSearchClear = () => {
        if (clearEl) clearEl.hidden = !searchEl?.value;
    };
    syncSearchClear();
    searchEl?.addEventListener('input', () => {
        promptSearchTerm = searchEl.value || '';
        promptPage = 0;
        syncSearchClear();
        renderPromptList(group);
    });
    clearEl?.addEventListener('click', () => {
        if (!searchEl) return;
        searchEl.value = '';
        searchEl.dispatchEvent(new Event('input', { bubbles: true }));
        searchEl.focus();
    });

    // 排序（localStorage 记忆）
    const sortEl = doc.getElementById('promptlib-sort');
    sortEl?.addEventListener('change', () => {
        promptSortMode = sortEl.value;
        try { localStorage.setItem(PROMPT_SORT_KEY, promptSortMode); } catch { /* localStorage 不可用时仅本次生效 */ }
        promptPage = 0;
        renderPromptList(group);
    });

    // 标签管理（严格按当前组大类隔离：文本组标签池 vs 图像预设标签池）
    doc.getElementById('promptlib-manage-tags')?.addEventListener('click', () => openTagManager(group));
    // 可复用返回后动作脚本管理
    doc.getElementById('promptlib-manage-post-actions')?.addEventListener('click', () => openPostActionManagerDialog(doc));

    // 导入框粘贴 + 新增提示词
    const importInput = doc.getElementById('promptlib-import-input');
    doc.getElementById('promptlib-import-paste')?.addEventListener('click', () => pasteIntoTextarea(importInput));
    doc.getElementById('promptlib-add-prompt')?.addEventListener('click', () => addPrompt(group));

    // 卡片点击 → 编辑弹窗（批量移动模式下改为勾选/取消勾选）
    const listEl = doc.getElementById('promptlib-prompt-list');
    if (listEl) {
        listEl.addEventListener('click', (e) => {
            if (e.target.closest('.promptlib-drag-handle')) return;
            if (Date.now() - promptDragEndAt < 200) return;
            const item = e.target.closest('.prompt-item');
            if (!item) return;
            const idx = parseInt(item.dataset.promptIndex, 10);
            const curGroup = getDraftGroupById(selectedGroupId);
            if (isNaN(idx) || !curGroup?.prompts?.[idx]) return;
            const prompt = curGroup.prompts[idx];
            if (selectionMode) {
                if (selectedPromptIds.has(prompt.id)) selectedPromptIds.delete(prompt.id);
                else selectedPromptIds.add(prompt.id);
                item.classList.toggle('selected', selectedPromptIds.has(prompt.id));
                const cb = item.querySelector('.prompt-select-chk');
                if (cb) cb.checked = selectedPromptIds.has(prompt.id);
                renderBatchControls(curGroup);
                return;
            }
            openEditPromptDialogFor(curGroup, prompt);
        });
    }

    renderBatchControls(group);
    renderPromptList(group);
}

/* ===================== 提示词列表：标签筛选 / 搜索 / 排序 / 分页 ===================== */

function promptCharsLabel(content) {
    return translate('ccore_gen_prompt_chars').replace('{{count}}', String(String(content || '').length));
}

function sortPromptRows(rows) {
    return sortPromptsForDisplay(rows, r => r.prompt?.label);
}

function computePromptsPageSize(cols = 1) {
    const scrollEl = doc?.getElementById('promptlib-detail');
    const viewportH = scrollEl?.clientHeight || 0;
    if (viewportH <= 0) return 20;
    const rowCount = Math.max(1, Math.floor((viewportH - PROMPTS_CHROME_HEIGHT) / PROMPT_ROW_HEIGHT));
    return Math.max(2, rowCount * Math.max(1, cols));
}

function buildPagerPageList(totalPages) {
    if (totalPages <= 7) {
        return Array.from({ length: totalPages }, (_, i) => i);
    }
    const cur = promptPage;
    let start = Math.max(1, cur - 1);
    let end = Math.min(totalPages - 2, cur + 1);
    if (cur <= 2) {
        start = 1;
        end = 4;
    } else if (cur >= totalPages - 3) {
        start = totalPages - 5;
        end = totalPages - 2;
    }
    const list = [0];
    if (start > 1) list.push('...');
    for (let i = start; i <= end; i++) list.push(i);
    if (end < totalPages - 2) list.push('...');
    list.push(totalPages - 1);
    return list;
}

function buildPromptsPager(group, totalPages) {
    const pager = doc.createElement('div');
    pager.className = 'cc-pager';
    const navBtn = (page, symbol, titleKey, disabled) =>
        `<button type="button" class="cc-pager-btn" data-page="${page}" title="${escapeHtml(translate(titleKey))}" ${disabled ? 'disabled' : ''}>${symbol}</button>`;
    const nums = buildPagerPageList(totalPages).map(p => p === '...'
        ? '<span class="cc-pager-ellipsis">…</span>'
        : `<button type="button" class="cc-pager-num${p === promptPage ? ' active' : ''}" data-page="${p}">${p + 1}</button>`
    ).join('');
    pager.innerHTML = `
        ${navBtn(0, '«', 'ccore_gen_page_first', promptPage <= 0)}
        ${navBtn(promptPage - 1, '‹', 'ccore_gen_page_prev', promptPage <= 0)}
        ${nums}
        ${navBtn(promptPage + 1, '›', 'ccore_gen_page_next', promptPage >= totalPages - 1)}
        ${navBtn(totalPages - 1, '»', 'ccore_gen_page_last', promptPage >= totalPages - 1)}
    `;
    pager.addEventListener('click', (e) => {
        const el = e.target.closest('[data-page]');
        if (!el || el.disabled) return;
        gotoPromptPage(group, Number(el.dataset.page));
    });
    return pager;
}

function gotoPromptPage(group, page) {
    if (page === promptPage) return;
    promptPage = page;
    renderPromptList(group);
    doc.getElementById('promptlib-prompt-list')?.querySelector('.prompt-item')?.scrollIntoView({ block: 'nearest' });
}

function renderPromptTagFilter(group) {
    const el = doc.getElementById('promptlib-tag-filter');
    if (!el) return;
    const prompts = Array.isArray(group.prompts) ? group.prompts : [];
    const tags = collectPromptTags(prompts);
    const hasUntagged = hasUntaggedPrompt(prompts);
    if (promptTagFilter && promptTagFilter !== PROMPT_FILTER_UNTAGGED && !tags.includes(promptTagFilter)) {
        promptTagFilter = '';
    }
    if (tags.length === 0) {
        el.hidden = true;
        el.innerHTML = '';
        return;
    }
    const chip = (value, text, active) =>
        `<button type="button" class="prompt-filter-chip${active ? ' active' : ''}" data-tag="${escapeHtml(value)}">${escapeHtml(text)}</button>`;
    el.hidden = false;
    el.innerHTML = chip('', translate('ccore_gen_prompt_filter_all'), !promptTagFilter)
        + (hasUntagged ? chip(PROMPT_FILTER_UNTAGGED, translate('ccore_gen_prompt_filter_untagged'), promptTagFilter === PROMPT_FILTER_UNTAGGED) : '')
        + tags.map(t => chip(t, t, promptTagFilter === t)).join('');
    el.querySelectorAll('.prompt-filter-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
            promptTagFilter = btn.dataset.tag || '';
            promptPage = 0;
            renderPromptList(group);
        });
    });
}

function renderPromptList(group) {
    const container = doc.getElementById('promptlib-prompt-list');
    if (!container) return;
    const pagerTopEl = doc.getElementById('promptlib-pager-top');
    const pagerBottomEl = doc.getElementById('promptlib-pager-bottom');
    if (pagerTopEl) pagerTopEl.innerHTML = '';
    if (pagerBottomEl) pagerBottomEl.innerHTML = '';
    renderPromptTagFilter(group);

    const prompts = Array.isArray(group.prompts) ? group.prompts : [];
    const countEl = doc.getElementById('promptlib-prompt-count');
    if (countEl) countEl.textContent = `${prompts.length}${translate('ccore_gen_prompt_count')}`;
    if (prompts.length === 0) {
        container.innerHTML = `<div class="empty-hint">${escapeHtml(translate('ccore_gen_no_prompts'))}</div>`;
        return;
    }

    const kw = promptSearchTerm.trim().toLowerCase();
    let rows = prompts
        .map((prompt, index) => ({ prompt, index }))
        .filter(({ prompt }) => matchesPromptTag(prompt, promptTagFilter))
        .filter(({ prompt }) => matchesPromptKeyword(prompt, kw));
    rows = sortPromptRows(rows);
    if (rows.length === 0) {
        container.innerHTML = `<div class="empty-hint">${escapeHtml(translate(kw ? 'ccore_gen_prompt_search_empty' : 'ccore_gen_prompt_filter_empty'))}</div>`;
        return;
    }

    const scrollEl = doc.getElementById('promptlib-detail');
    const viewActive = !!doc.getElementById('view-prompt-library')?.classList.contains('active');
    const canMeasure = viewActive && !!scrollEl && scrollEl.clientHeight > 0;
    const fitsViewport = () => {
        if (!canMeasure) return true;
        return !scrollEl || scrollEl.scrollHeight <= scrollEl.clientHeight + 1;
    };
    const requestedPage = promptPage;

    const renderPage = (size, pageIdx) => {
        const totalPages = Math.max(1, Math.ceil(rows.length / size));
        const page = Math.min(Math.max(pageIdx ?? requestedPage, 0), totalPages - 1);
        promptPage = page;
        const start = page * size;
        const end = Math.min(start + size, rows.length);

        container.innerHTML = '';
        if (pagerTopEl) pagerTopEl.innerHTML = '';
        if (pagerBottomEl) pagerBottomEl.innerHTML = '';
        if (totalPages > 1) {
            if (pagerTopEl) pagerTopEl.appendChild(buildPromptsPager(group, totalPages));
            if (pagerBottomEl) pagerBottomEl.appendChild(buildPromptsPager(group, totalPages));
        }

        const effectiveDefaultId = (group.defaultPromptId && prompts.some(p => p.id === group.defaultPromptId))
            ? group.defaultPromptId
            : (prompts[0]?.id || '');
        // 仅「默认排序」下允许手动拖拽调整条目顺序（其它排序方式为只读展示顺序）
        const manualSortEnabled = promptSortMode === 'default' && !selectionMode;
        for (let i = start; i < end; i++) {
            const { prompt, index } = rows[i];
            const item = doc.createElement('div');
            const isSelected = !!prompt.id && selectedPromptIds.has(prompt.id);
            item.className = `prompt-item${selectionMode ? ' selection-mode' : ''}${isSelected ? ' selected' : ''}${manualSortEnabled ? ' promptlib-draggable' : ''}`;
            item.dataset.promptIndex = String(index);
            item.dataset.index = String(index);
            const tagsHtml = (prompt.tags || [])
                .map(t => `<span class="prompt-tag">${escapeHtml(t)}</span>`)
                .join('');
            const labelText = prompt.label || `#${index + 1}`;
            const isDefault = store.isTextGroupType(group.type) && !!prompt.id && prompt.id === effectiveDefaultId;
            const thumbSrc = store.isImageGroupType(group.type) ? resolvePresetPreviewSrc(prompt.previewImageRef) : '';
            const favMark = store.isImageGroupType(group.type) && prompt.favorite ? '<span class="prompt-default-badge" title="已收藏">♥</span>' : '';
            item.innerHTML = `
                <div class="prompt-header">
                    ${selectionMode ? `<input type="checkbox" class="prompt-select-chk" ${isSelected ? 'checked' : ''} tabindex="-1" aria-label="选择提示词">` : ''}
                    ${manualSortEnabled ? `<span class="drag-handle promptlib-drag-handle" title="拖拽调整顺序">⋮⋮</span>` : ''}
                    ${thumbSrc ? `<img src="${escapeHtml(thumbSrc)}" alt="" style="width:20px;height:20px;object-fit:cover;border-radius:3px;flex:0 0 auto;" />` : ''}
                    <span class="prompt-label-text" title="${escapeHtml(labelText)}">${escapeHtml(labelText)}</span>
                    ${isDefault ? `<span class="prompt-default-badge" title="组内默认提示词">默认</span>` : ''}
                    ${favMark}
                    ${tagsHtml ? `<span class="prompt-tags">${tagsHtml}</span>` : ''}
                    <span class="prompt-meta">${escapeHtml(promptCharsLabel(prompt.content))}</span>
                </div>
            `;
            if (manualSortEnabled) {
                item.draggable = true;
                item.addEventListener('dragstart', (e) => handleDragStart(e, item, 'prompt', item));
                item.addEventListener('dragenter', handleDragEnter);
                item.addEventListener('dragover', handleDragOver);
                item.addEventListener('dragleave', handleDragLeave);
                item.addEventListener('drop', (e) => {
                    e.preventDefault();
                    handleDrop(e, item, 'prompt', prompts, () => {
                        promptDragEndAt = Date.now();
                        mutateDraft(() => { /* DragHandler 已直接调整 group.prompts，这里补齐草稿标记与重渲 */ });
                    });
                });
                item.addEventListener('dragend', (e) => {
                    promptDragEndAt = Date.now();
                    handleDragEnd(e, doc);
                });
            }
            container.appendChild(item);
        }
    };

    const measuredRowH = () => {
        const h = container.querySelector('.prompt-item')?.getBoundingClientRect().height;
        return h && h > 0 ? h + 8 : PROMPT_ROW_HEIGHT;
    };
    const countColumns = () => {
        try {
            const view = container.ownerDocument?.defaultView;
            const tpl = view ? view.getComputedStyle(container).gridTemplateColumns : '';
            const n = String(tpl || '').split(' ').filter(Boolean).length;
            return n > 0 ? n : 1;
        } catch {
            return 1;
        }
    };
    const cols = countColumns();

    const measurePage = 0;
    let pageSize = Math.max(1, Math.min(rows.length, computePromptsPageSize(cols)));
    let bestFit = 0;
    let knownOverflow = Infinity;
    let lastRendered = 0;
    for (let attempt = 0; attempt < 12; attempt++) {
        renderPage(pageSize, measurePage);
        lastRendered = pageSize;
        if (!canMeasure) {
            bestFit = pageSize;
            break;
        }
        if (fitsViewport()) {
            bestFit = pageSize;
            if (pageSize >= rows.length) break;
            const next = pageSize + 1;
            if (next >= knownOverflow) break;
            pageSize = next;
            continue;
        }
        knownOverflow = Math.min(knownOverflow, pageSize);
        if (bestFit && pageSize - bestFit <= 1) break;
        const overflow = scrollEl ? (scrollEl.scrollHeight - scrollEl.clientHeight) : 0;
        const shrink = Math.max(1, Math.ceil(overflow / measuredRowH())) * cols;
        pageSize = Math.max(1, pageSize - shrink);
    }
    const finalSize = bestFit || lastRendered;
    renderPage(finalSize, requestedPage);
}

/* ===================== 提示词增删改 ===================== */

function collectAllLibraryTags(groupType = 'simple') {
    const category = store.isImageGroupType(groupType) ? 'image' : 'text';
    return collectTagsByGroupCategory(getDraftGroups(), category);
}

function createPromptObject(groupType, data, existing = null) {
    if (store.isImageGroupType(groupType)) {
        const now = Date.now();
        return normalizeImagePresetPrompt({
            ...(existing || {}),
            ...data,
            id: existing?.id || store.createLibraryPromptId(),
            createdAt: existing?.createdAt || data?.createdAt || now,
            updatedAt: now,
        }, { createIdFn: store.createLibraryPromptId });
    }
    const base = {
        ...(existing || {}),
        id: existing?.id || store.createLibraryPromptId(),
        label: data.label || '',
        content: data.content || '',
        tags: Array.isArray(data.tags) ? data.tags : [],
    };
    if (store.isTextGroupType(groupType)) {
        base.role = store.PROMPT_ROLES.includes(data.role) ? data.role : '';
        if (data.preAction && !isDefaultPreAction(data.preAction)) {
            base.preAction = normalizePromptPreAction(data.preAction);
        } else if (data.preAction === null || isDefaultPreAction(data.preAction)) {
            delete base.preAction;
        }
        if (data.postAction && !isDefaultPostAction(data.postAction)) {
            base.postAction = normalizePromptPostAction(data.postAction);
        } else if (data.postAction === null || isDefaultPostAction(data.postAction)) {
            delete base.postAction;
        }
    }
    if (groupType === 'generator') {
        base.source = data.source || '';
        base.sourceUrl = data.sourceUrl || '';
        base.floorMode = data.floorMode === 'latest' || data.floorMode === 'range' ? data.floorMode : 'current';
        base.floorRange = data.floorRange || { start: 0, end: 100, startBase: 'first', endBase: 'latest' };
        base.refsMode = data.refsMode === 'custom' ? 'custom' : 'none';
        base.refsPrefix = data.refsPrefix || '';
        base.refsSuffix = data.refsSuffix || '';
    } else if (store.isTextGroupType(groupType)) {
        // simple 组不保留 generator 专属字段
        for (const key of ['source', 'sourceUrl', 'floorMode', 'floorRange', 'refsMode', 'refsPrefix', 'refsSuffix']) {
            delete base[key];
        }
    }
    return base;
}

function addPrompt(group) {
    if (store.isImageGroupType(group.type)) {
        openImagePresetEditDialog(doc, {
            prompt: { label: '', content: '', fixedPromptEnd: '', negativePrompt: '', tags: [], provider: group.provider || 'nai' },
            groupId: group.id,
            groupOptions: [{ id: group.id, name: group.name || '画风预设' }],
            allTags: collectAllLibraryTags('image'),
            isEdit: false,
            onSave: (data) => {
                try {
                    mutateDraft((lib) => {
                        const g = lib.groups.find(x => x.id === group.id);
                        if (!g) return;
                        g.prompts = Array.isArray(g.prompts) ? g.prompts : [];
                        const created = createPromptObject(g.type, data);
                        g.prompts.push(created);
                        g.tagCatalog = [...new Set([...(g.tagCatalog || []), ...(data.tags || [])])];
                    });
                    promptTagFilter = '';
                    showToast('已新增图像预设', 'success');
                } catch (err) {
                    showToast(`新增失败：${err.message || err}`, 'error');
                }
            },
        });
        return;
    }

    const importInput = doc.getElementById('promptlib-import-input');
    const parsed = parsePromptImportText(importInput?.value || '');
    if (parsed && importInput) importInput.value = '';
    openPromptEditDialog(doc, {
        groupType: group.type,
        groupRole: group.role || 'user',
        prompt: parsed || { label: '', content: '', tags: [] },
        allTags: collectAllLibraryTags(group.type),
        isEdit: false,
        onSave: (data) => {
            try {
                mutateDraft((lib) => {
                    const g = lib.groups.find(x => x.id === group.id);
                    if (!g) return;
                    g.prompts = Array.isArray(g.prompts) ? g.prompts : [];
                    const created = createPromptObject(g.type, data);
                    g.prompts.push(created);
                    if (store.isTextGroupType(g.type) && !g.defaultPromptId) {
                        g.defaultPromptId = created.id;
                    }
                });
                promptTagFilter = '';
                showToast('已新增提示词', 'success');
            } catch (err) {
                showToast(`新增失败：${err.message || err}`, 'error');
            }
        },
    });
}

function getMoveTargetGroups(currentGroupId, sourceType = 'simple') {
    const isImg = store.isImageGroupType(sourceType);
    return getDraftGroups()
        .filter(g => g.id !== currentGroupId && (isImg ? store.isImageGroupType(g.type) : store.isTextGroupType(g.type)))
        .map(g => ({ id: g.id, name: g.name || '未命名提示词组', type: g.type }));
}

function openEditPromptDialogFor(group, prompt) {
    const isImg = store.isImageGroupType(group.type);
    const groupOptions = [{ id: group.id, name: group.name || '未命名提示词组', type: group.type }, ...getMoveTargetGroups(group.id, group.type)];

    if (isImg) {
        openImagePresetEditDialog(doc, {
            prompt,
            groupId: group.id,
            groupOptions,
            allTags: collectAllLibraryTags('image'),
            isEdit: true,
            onSave: (data) => {
                let movedToName = '';
                try {
                    mutateDraft((lib) => {
                        const src = lib.groups.find(x => x.id === group.id);
                        const p = src?.prompts?.find(x => x.id === prompt.id);
                        if (!src || !p) return;
                        const targetGroupId = data.groupId || src.id;
                        if (targetGroupId === src.id) {
                            Object.assign(p, createPromptObject(src.type, data, p));
                            src.tagCatalog = [...new Set([...(src.tagCatalog || []), ...(data.tags || [])])];
                            return;
                        }
                        const target = lib.groups.find(x => x.id === targetGroupId && store.isImageGroupType(x.type));
                        if (!target) return;
                        const moved = createPromptObject(target.type, data, p);
                        src.prompts = (src.prompts || []).filter(x => x.id !== prompt.id);
                        target.prompts = Array.isArray(target.prompts) ? target.prompts : [];
                        target.prompts.push(moved);
                        target.tagCatalog = [...new Set([...(target.tagCatalog || []), ...(data.tags || [])])];
                        movedToName = target.name || '未命名图像预设组';
                    });
                    if (movedToName) showToast(`已移动到「${movedToName}」`, 'success');
                } catch (err) {
                    showToast(`保存失败：${err.message || err}`, 'error');
                }
            },
            onDelete: () => deletePrompt(group, prompt),
        });
        return;
    }

    openPromptEditDialog(doc, {
        groupType: group.type,
        groupRole: group.role || 'user',
        groupId: group.id,
        groupOptions,
        prompt,
        allTags: collectAllLibraryTags(group.type),
        isEdit: true,
        onSave: (data) => {
            let movedToName = '';
            try {
                mutateDraft((lib) => {
                    const src = lib.groups.find(x => x.id === group.id);
                    const p = src?.prompts?.find(x => x.id === prompt.id);
                    if (!src || !p) return;
                    const targetGroupId = data.groupId || src.id;
                    if (targetGroupId === src.id) {
                        Object.assign(p, createPromptObject(src.type, data, p));
                        return;
                    }
                    const target = lib.groups.find(x => x.id === targetGroupId && store.isTextGroupType(x.type));
                    if (!target) return;
                    const moved = createPromptObject(target.type, data, p);
                    src.prompts = (src.prompts || []).filter(x => x.id !== prompt.id);
                    if (src.defaultPromptId === prompt.id) src.defaultPromptId = '';
                    const targetWasEmpty = !(Array.isArray(target.prompts) && target.prompts.length);
                    target.prompts = Array.isArray(target.prompts) ? target.prompts : [];
                    target.prompts.push(moved);
                    if (store.isTextGroupType(target.type) && targetWasEmpty && !target.defaultPromptId) {
                        target.defaultPromptId = moved.id;
                    }
                    movedToName = target.name || '未命名提示词组';
                });
                if (movedToName) showToast(`已移动到「${movedToName}」`, 'success');
            } catch (err) {
                showToast(`保存失败：${err.message || err}`, 'error');
            }
        },
        onDelete: () => deletePrompt(group, prompt),
    });
}

/** 当前筛选（标签 + 搜索）命中的提示词 id 列表（用于批量移动的全选） */
function getFilteredPromptIds(group) {
    const kw = promptSearchTerm.trim().toLowerCase();
    return [...new Set((group?.prompts || [])
        .filter(p => matchesPromptTag(p, promptTagFilter))
        .filter(p => matchesPromptKeyword(p, kw))
        .map(p => p.id)
        .filter(Boolean))];
}

function moveSelectedPrompts(group) {
    if (!selectedPromptIds.size) {
        showToast('请先选择要移动的提示词', 'warning');
        return;
    }
    const targets = getMoveTargetGroups(group.id, group.type);
    if (!targets.some(t => t.id === moveTargetGroupId)) moveTargetGroupId = targets[0]?.id || '';
    const ids = new Set(selectedPromptIds);
    let movedCount = 0;
    let targetName = '';
    const isImg = store.isImageGroupType(group.type);
    try {
        mutateDraft((lib) => {
            const src = lib.groups.find(x => x.id === group.id);
            const target = lib.groups.find(x => x.id === moveTargetGroupId && (isImg ? store.isImageGroupType(x.type) : store.isTextGroupType(x.type)));
            if (!src || !target || src.id === target.id) return;
            const sourcePrompts = Array.isArray(src.prompts) ? src.prompts : [];
            const moving = sourcePrompts.filter(p => ids.has(p.id));
            if (!moving.length) return;
            src.prompts = sourcePrompts.filter(p => !ids.has(p.id));
            if (src.defaultPromptId && ids.has(src.defaultPromptId)) src.defaultPromptId = '';
            const targetWasEmpty = !(Array.isArray(target.prompts) && target.prompts.length);
            target.prompts = Array.isArray(target.prompts) ? target.prompts : [];
            const prepared = moving.map(p => createPromptObject(target.type, p, p));
            target.prompts.push(...prepared);
            if (store.isTextGroupType(target.type) && targetWasEmpty && !target.defaultPromptId) {
                target.defaultPromptId = prepared[0].id;
            }
            movedCount = prepared.length;
            targetName = target.name || '未命名提示词组';
        });
        if (movedCount) {
            exitSelectionMode();
            showToast(`已移动 ${movedCount} 条提示词到「${targetName}」`, 'success');
            renderAll();
        }
    } catch (err) {
        showToast(`移动失败：${err.message || err}`, 'error');
    }
}

/** 底部页码栏左侧的批量移动操作区（普通态：批量移动；选择态：全选/清空/目标组/转移/取消） */
function renderBatchControls(group) {
    const el = doc?.getElementById('promptlib-batch-controls');
    if (!el) return;
    if (!group || (!store.isTextGroupType(group.type) && !store.isImageGroupType(group.type))) {
        el.innerHTML = '';
        return;
    }
    const targets = getMoveTargetGroups(group.id, group.type);
    if (!selectionMode) {
        el.innerHTML = `<button type="button" class="btn-secondary cc-prompt-batch-btn" id="promptlib-batch-move">批量移动</button>`;
        el.querySelector('#promptlib-batch-move')?.addEventListener('click', () => {
            const freshGroup = getDraftGroupById(group.id);
            if (!freshGroup || !(freshGroup.prompts || []).length) {
                showToast('当前提示词组没有可移动的提示词', 'warning');
                return;
            }
            const freshTargets = getMoveTargetGroups(group.id, freshGroup.type);
            if (!freshTargets.length) {
                showToast('没有其他可移动到的提示词组', 'warning');
                return;
            }
            selectionMode = true;
            selectedPromptIds.clear();
            moveTargetGroupId = freshTargets[0].id;
            renderBatchControls(freshGroup);
            renderPromptList(freshGroup);
        });
        return;
    }
    if (!targets.length) {
        exitSelectionMode();
        renderBatchControls(group);
        renderPromptList(group);
        return;
    }
    if (!targets.some(t => t.id === moveTargetGroupId)) moveTargetGroupId = targets[0].id;
    el.innerHTML = `
        <div class="cc-batch-actions">
            <button type="button" class="btn-secondary" id="promptlib-move-select-all">全选</button>
            <button type="button" class="btn-secondary" id="promptlib-move-clear">清空</button>
            <select id="promptlib-move-target" title="目标提示词组">
                ${targets.map(t => `<option value="${escapeHtml(t.id)}" ${t.id === moveTargetGroupId ? 'selected' : ''} title="${escapeHtml(t.name)}">${escapeHtml(t.name)}</option>`).join('')}
            </select>
            <button type="button" class="btn-primary" id="promptlib-move-confirm">转移${selectedPromptIds.size ? `(${selectedPromptIds.size})` : ''}</button>
            <button type="button" class="btn-secondary" id="promptlib-move-cancel">取消</button>
        </div>
    `;
    el.querySelector('#promptlib-move-select-all')?.addEventListener('click', () => {
        const freshGroup = getDraftGroupById(group.id);
        if (!freshGroup) return;
        getFilteredPromptIds(freshGroup).forEach(id => selectedPromptIds.add(id));
        renderBatchControls(freshGroup);
        renderPromptList(freshGroup);
    });
    el.querySelector('#promptlib-move-clear')?.addEventListener('click', () => {
        selectedPromptIds.clear();
        const freshGroup = getDraftGroupById(group.id);
        if (!freshGroup) return;
        renderBatchControls(freshGroup);
        renderPromptList(freshGroup);
    });
    el.querySelector('#promptlib-move-target')?.addEventListener('change', (e) => {
        moveTargetGroupId = e.target.value || '';
    });
    el.querySelector('#promptlib-move-confirm')?.addEventListener('click', () => {
        const freshGroup = getDraftGroupById(group.id);
        if (freshGroup) moveSelectedPrompts(freshGroup);
    });
    el.querySelector('#promptlib-move-cancel')?.addEventListener('click', () => {
        exitSelectionMode();
        const freshGroup = getDraftGroupById(group.id);
        if (freshGroup) {
            renderBatchControls(freshGroup);
            renderPromptList(freshGroup);
        }
    });
}

async function deletePrompt(group, prompt) {
    const refs = collectPromptReferences({ promptIds: [prompt.id] });
    const affected = describeAffected(refs);
    const message = affected
        ? `该提示词正被以下配置引用：<br>${affected.replace(/\n/g, '<br>')}<br><br>保存后将清理这些引用，是否继续？`
        : translate('ccore_gen_prompt_confirm_delete');
    const ok = await confirmWithDialog(doc, {
        title: '删除提示词',
        message,
        confirmText: '删除',
        cancelText: '取消',
    });
    if (!ok) return;
    try {
        mutateDraft((lib) => {
            const g = lib.groups.find(x => x.id === group.id);
            if (!g) return;
            g.prompts = (g.prompts || []).filter(p => p.id !== prompt.id);
            if (g.defaultPromptId === prompt.id) g.defaultPromptId = '';
        });
        selectedPromptIds.delete(prompt.id);
        showToast('已删除提示词（保存后生效）', 'info');
    } catch (err) {
        showToast(`删除失败：${err.message || err}`, 'error');
    }
}

async function deletePromptGroup(group) {
    const refs = collectPromptReferences({ groupIds: [group.id] });
    const affected = describeAffected(refs);
    const message = affected
        ? `该提示词组正被以下配置引用：<br>${affected.replace(/\n/g, '<br>')}<br><br>保存后将清理这些引用，是否继续？`
        : `确定删除提示词组「${escapeHtml(group.name || '未命名')}」吗？`;
    const ok = await confirmWithDialog(doc, {
        title: '删除提示词组',
        message,
        confirmText: '删除',
        cancelText: '取消',
    });
    if (!ok) return;
    try {
        mutateDraft((lib) => {
            lib.groups = lib.groups.filter(g => g.id !== group.id);
        });
        if (selectedGroupId === group.id) {
            selectedGroupId = null;
            exitSelectionMode();
        }
        showToast('已删除提示词组（保存后生效）', 'info');
    } catch (err) {
        showToast(`删除失败：${err.message || err}`, 'error');
    }
}

function describeAffected(refs) {
    const lines = [];
    for (const g of refs.affectedGenerators || []) {
        lines.push(`- 生成内容「${escapeHtml(g.displayName || g.name)}」：${escapeHtml(g.hits.join('、'))}`);
    }
    if (refs.moduleAffected) lines.push(`- 模块异步：${escapeHtml(refs.moduleHits.join('、'))}`);
    if (refs.imageConfigAffected) lines.push('- 文生图设置：规划提示词库条目');
    return lines.join('\n');
}

/* ===================== 标签管理（按文本 / 图像预设大类隔离） ===================== */

function openTagManager(group = null) {
    const isImgCat = store.isImageGroupType(group?.type);
    const sameCategory = (g) => (isImgCat ? store.isImageGroupType(g?.type) : store.isTextGroupType(g?.type));

    const countUsages = () => {
        const map = new Map();
        getDraftGroups().filter(sameCategory).forEach((g) => {
            if (isImgCat && Array.isArray(g.tagCatalog)) {
                g.tagCatalog.forEach((t) => {
                    const clean = String(t ?? '').trim();
                    if (clean && !map.has(clean)) map.set(clean, 0);
                });
            }
            (g.prompts || []).forEach((p) => {
                [...new Set(p.tags || [])].forEach(t => map.set(t, (map.get(t) || 0) + 1));
            });
        });
        return map;
    };

    const dlg = new IframeDialog(doc);
    const LIST_ID = 'cc-tag-manage-list';
    const renderRows = () => {
        const listEl = dlg.dialogElement?.querySelector(`#${LIST_ID}`);
        if (!listEl) return;
        const usageMap = countUsages();
        const usage = sortPromptTags(usageMap.keys()).map(tag => [tag, usageMap.get(tag)]);
        listEl.innerHTML = usage.length
            ? usage.map(([tag, count]) => `
                <div class="cc-tag-manage-row" data-tag="${escapeHtml(tag)}">
                    <span class="cc-tag-manage-name" title="${escapeHtml(tag)}">${escapeHtml(tag)}</span>
                    <span class="cc-tag-manage-usage">${escapeHtml((translate('ccore_gen_tag_manage_usage') || '{{count}} 处使用').replace('{{count}}', String(count)))}</span>
                    <button type="button" class="btn-secondary cc-tag-manage-btn" data-act="rename">${escapeHtml(translate('ccore_gen_tag_manage_rename'))}</button>
                    <button type="button" class="btn-secondary cc-tag-manage-btn" data-act="delete">${escapeHtml(translate('ccore_gen_title_delete'))}</button>
                </div>
            `).join('')
            : `<div class="cc-tag-manage-empty">${escapeHtml(translate('ccore_gen_tag_manage_empty'))}</div>`;
    };

    dlg.open({
        title: `${translate('ccore_gen_tag_manage_title')}（${isImgCat ? '图像预设' : '文本提示词'}）`,
        content: `<div class="cc-tag-manage"><div class="cc-tag-manage-list" id="${LIST_ID}"></div></div>`,
        buttons: [
            { text: translate('ccore_btn_close'), className: 'btn-secondary', onClick: (d) => d.close() },
        ],
    });

    const root = dlg.dialogElement;
    if (!root) return;

    const refreshAfterChange = () => {
        renderRows();
        renderGroupList();
        renderGroupDetail();
        updateSaveButtonState();
    };

    root.querySelector(`#${LIST_ID}`)?.addEventListener('click', async (e) => {
        const row = e.target.closest('.cc-tag-manage-row');
        const act = e.target.closest('button')?.dataset.act;
        const tag = row?.dataset.tag;
        if (!row || !act || !tag) return;

        if (act === 'delete') {
            const confirmed = await confirmWithDialog(doc, {
                title: translate('ccore_gen_tag_manage_title'),
                message: (translate('ccore_gen_tag_manage_confirm_delete') || '确定删除标签「{{tag}}」？将从所有提示词中移除。').replace('{{tag}}', tag),
                confirmText: translate('ccore_gen_title_delete'),
                cancelText: translate('ccore_btn_cancel'),
            });
            if (!confirmed) return;
            try {
                mutateDraft((lib) => {
                    lib.groups.filter(sameCategory).forEach((g) => {
                        if (isImgCat && Array.isArray(g.tagCatalog)) {
                            g.tagCatalog = g.tagCatalog.filter(t => t !== tag);
                        }
                        (g.prompts || []).forEach((p) => {
                            if (Array.isArray(p.tags)) p.tags = p.tags.filter(t => t !== tag);
                        });
                    });
                });
            } catch (err) { errorLog('[PromptLibrary] 删除标签失败:', err); }
            if (promptTagFilter === tag) promptTagFilter = '';
            refreshAfterChange();
            return;
        }

        // 重命名：行内输入
        if (row.querySelector('.cc-tag-manage-input')) return;
        const nameEl = row.querySelector('.cc-tag-manage-name');
        if (!nameEl) return;
        const input = doc.createElement('input');
        input.type = 'text';
        input.className = 'cc-tag-manage-input';
        input.value = tag;
        nameEl.replaceWith(input);
        row.querySelector('.cc-tag-manage-usage')?.remove();
        row.querySelectorAll('.cc-tag-manage-btn').forEach(b => b.remove());

        const okBtn = doc.createElement('button');
        okBtn.type = 'button';
        okBtn.className = 'btn-secondary cc-tag-manage-btn';
        okBtn.textContent = translate('ccore_btn_confirm');
        const cancelBtn = doc.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn-secondary cc-tag-manage-btn';
        cancelBtn.textContent = translate('ccore_btn_cancel');
        row.appendChild(okBtn);
        row.appendChild(cancelBtn);
        input.focus();
        input.select();

        const applyRename = () => {
            const newTag = String(input.value || '').trim();
            if (!newTag || newTag === tag) {
                refreshAfterChange();
                return;
            }
            try {
                mutateDraft((lib) => {
                    lib.groups.filter(sameCategory).forEach((g) => {
                        if (isImgCat && Array.isArray(g.tagCatalog) && g.tagCatalog.includes(tag)) {
                            g.tagCatalog = [...new Set(g.tagCatalog.map(t => (t === tag ? newTag : t)))];
                        }
                        (g.prompts || []).forEach((p) => {
                            if (Array.isArray(p.tags) && p.tags.includes(tag)) {
                                p.tags = [...new Set(p.tags.map(t => (t === tag ? newTag : t)))];
                            }
                        });
                    });
                });
            } catch (err) { errorLog('[PromptLibrary] 重命名标签失败:', err); }
            if (promptTagFilter === tag) promptTagFilter = newTag;
            refreshAfterChange();
        };
        okBtn.addEventListener('click', applyRename);
        cancelBtn.addEventListener('click', () => refreshAfterChange());
        input.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
                ev.preventDefault();
                applyRename();
            } else if (ev.key === 'Escape') {
                ev.preventDefault();
                refreshAfterChange();
            }
        });
    });

    renderRows();
}

/* ===================== 新增提示词组 ===================== */

function openAddGroupDialog() {
    const dlg = new IframeDialog(doc);
    dlg.open({
        title: '新增提示词组',
        content: `
            <div style="display:flex;flex-direction:column;gap:10px;">
                <div class="form-group">
                    <label>组类型</label>
                    <select id="promptlib-new-group-type">
                        <option value="generator" selected>完整提示词（含来源/楼层记忆/引用）</option>
                        <option value="simple">简单提示词（文本 + 角色/标签）</option>
                        <option value="image">图像预设（NAI / SD / ComfyUI）</option>
                    </select>
                </div>
                <div class="form-group">
                    <label>组名</label>
                    <input type="text" id="promptlib-new-group-name" placeholder="新建提示词组">
                </div>
            </div>
        `,
        buttons: [
            { text: '取消', className: 'btn-secondary', onClick: () => dlg.close() },
            {
                text: '创建',
                className: 'btn-primary',
                onClick: () => {
                    const rawType = dlg.dialogElement?.querySelector('#promptlib-new-group-type')?.value;
                    const type = rawType === 'generator' || rawType === 'image' ? rawType : 'simple';
                    const name = (dlg.dialogElement?.querySelector('#promptlib-new-group-name')?.value || '').trim() || '新建提示词组';
                    let newId = '';
                    try {
                        mutateDraft((lib) => {
                            newId = store.createPromptGroupId();
                            if (type === 'image') {
                                lib.groups.push({
                                    id: newId,
                                    name,
                                    type: 'image',
                                    provider: 'nai',
                                    tagCatalog: [],
                                    prompts: [],
                                });
                            } else {
                                lib.groups.push({
                                    id: newId,
                                    name,
                                    type,
                                    role: 'user',
                                    defaultPromptId: '',
                                    quickReplyMode: 'none',
                                    quickReplyClickAction: 'insert',
                                    prompts: [],
                                });
                            }
                        });
                        selectedGroupId = newId;
                        dlg.close();
                        renderAll();
                        showToast('已创建提示词组', 'success');
                    } catch (err) {
                        showToast(`创建失败：${err.message || err}`, 'error');
                    }
                },
            },
        ],
    });
}

/** 保存确认：先展示 ChangeSummary，确认后才写入文件；弹窗内可撤销全部未保存修改 */
function confirmAndSavePromptLibrary() {
    if (store.getPromptLibraryError()) {
        showToast('提示词库读取失败，已禁止保存', 'error');
        return;
    }
    if (!draftDirty) return;
    const summary = generatePromptLibraryChangesSummary(savedSnapshot || { groups: [] }, getDraftLibrary());
    if (!summary.hasChanges) {
        draftDirty = false;
        updateSaveButtonState();
        showToast('没有需要保存的修改', 'info');
        return;
    }
    const dlg = new IframeDialog(doc);
    dlg.open({
        title: translate('ccore_title_confirm_save'),
        content: summary.html,
        buttons: [
            {
                text: translate('ccore_btn_undo_changes'),
                className: 'btn-secondary',
                align: 'left',
                onClick: (d) => {
                    d.close();
                    revertPromptLibraryDraft();
                },
            },
            { text: translate('ccore_btn_cancel'), className: 'btn-secondary', onClick: (d) => d.close() },
            {
                text: translate('ccore_btn_confirm_save'),
                className: 'btn-primary',
                onClick: (d) => {
                    d.close();
                    doSavePromptLibraryDraft(summary);
                },
            },
        ],
    });
}

function collectPreviewPathsFromLib(lib) {
    const paths = [];
    for (const g of (lib?.groups || [])) {
        if (!store.isImageGroupType(g?.type)) continue;
        for (const p of (g.prompts || [])) {
            const path = String(p?.previewImageRef?.path || '').trim();
            if (path) paths.push(path);
        }
    }
    return paths;
}

async function doSavePromptLibraryDraft(summary) {
    if (isSavingDraft) return;
    isSavingDraft = true;
    updateSaveButtonState();
    const prevPreviewPaths = collectPreviewPathsFromLib(savedSnapshot);
    try {
        const saved = await store.commitPromptLibraryDocument(getDraftLibrary());
        draftLibrary = cloneJson(saved);
        savedSnapshot = cloneJson(saved);
        draftDirty = false;
        cleanupOrphanPresetPreviews(prevPreviewPaths, saved).catch(() => {});
        if ((summary.deletedGroupIds || []).length || (summary.deletedPromptIds || []).length) {
            try {
                cleanupPromptReferences({ groupIds: summary.deletedGroupIds || [], promptIds: summary.deletedPromptIds || [] });
            } catch (err) {
                errorLog('[PromptLibrary] 清理配置引用失败:', err);
            }
        }
        exitSelectionMode();
        showToast('提示词库已保存', 'success');
    } catch (err) {
        showToast(`保存失败：${err.message || err}`, 'error');
    } finally {
        isSavingDraft = false;
        updateSaveButtonState();
        renderAll();
    }
}

/** 撤销所有未保存的提示词库修改：恢复为上次保存的快照（并回收本次新建但未保存的临时预览图） */
function revertPromptLibraryDraft() {
    const tempDraftPaths = collectPreviewPathsFromLib(draftLibrary);
    draftLibrary = cloneJson(savedSnapshot) || { schemaVersion: 1, updatedAt: 0, groups: [] };
    draftDirty = false;
    cleanupOrphanPresetPreviews(tempDraftPaths, store.getPromptLibrary()).catch(() => {});
    exitSelectionMode();
    updateSaveButtonState();
    renderAll();
    showToast(translate('ccore_gen_msg_reverted'), 'info');
}

async function handleFillDefaultImagePrompts() {
    if (store.getPromptLibraryError()) {
        showToast('提示词库读取失败，无法填入默认提示词', 'error');
        return;
    }
    if (draftDirty) {
        showToast('当前有未保存修改，请先保存或撤销后再填入默认提示词', 'warning');
        return;
    }

    const runRestore = async (overwriteExisting) => {
        try {
            const imgRes = await restoreDefaultImagePrompts({ overwriteExisting });
            const voiceRes = await restoreDefaultVoicePrompts({ overwriteExisting });
            const moduleRes = await restoreDefaultModulePrompts({ overwriteExisting });
            if (!imgRes?.ok && !voiceRes?.ok && !moduleRes?.ok) {
                showToast('填入默认提示词失败，请查看控制台', 'error');
                return;
            }
            loadDraftFromStore();
            selectedGroupId = imgRes?.groupId || voiceRes?.groupId || moduleRes?.groupId || selectedGroupId;
            renderAll();
            const fmtSummary = (res) => {
                if (!res?.ok) return `${res?.groupName || ''}失败`;
                const segs = [];
                if (res.createdGroup) segs.push(`新建「${res.groupName}」`);
                if (res.addedCount) segs.push(`+${res.addedCount}`);
                if (res.updatedCount) segs.push(`更新${res.updatedCount}`);
                if (res.skippedCount) segs.push(`保留${res.skippedCount}`);
                return segs.length ? `${res.groupName}(${segs.join('，')})` : `${res.groupName}(无改动)`;
            };
            showToast(`已填入默认提示词：${fmtSummary(imgRes)}；${fmtSummary(voiceRes)}；${fmtSummary(moduleRes)}`, 'success');
        } catch (err) {
            showToast(`填入默认提示词失败：${err?.message || err}`, 'error');
        }
    };

    const imgStatus = inspectDefaultImagePromptsStatus();
    const voiceStatus = inspectDefaultVoicePromptsStatus();
    const moduleStatus = inspectDefaultModulePromptsStatus();
    if (imgStatus.existingCount === 0 && voiceStatus.existingCount === 0 && moduleStatus.existingCount === 0) {
        await runRestore(false);
        return;
    }

    const dlg = new IframeDialog(doc);
    dlg.open({
        title: '填入默认提示词',
        content: `<div style="line-height:1.6;">
            <p style="margin:0 0 6px;"><strong>${escapeHtml(imgStatus.groupName)}</strong>：共 ${imgStatus.totalCount} 条，已存在 ${imgStatus.existingCount} 条，缺失 ${imgStatus.missingCount} 条。</p>
            <p style="margin:0 0 6px;"><strong>${escapeHtml(voiceStatus.groupName)}</strong>：共 ${voiceStatus.totalCount} 条，已存在 ${voiceStatus.existingCount} 条，缺失 ${voiceStatus.missingCount} 条。</p>
            <p style="margin:0;"><strong>${escapeHtml(moduleStatus.groupName)}</strong>：共 ${moduleStatus.totalCount} 条，已存在 ${moduleStatus.existingCount} 条，缺失 ${moduleStatus.missingCount} 条。</p>
        </div>`,
        buttons: [
            { text: translate('ccore_btn_cancel') || '取消', className: 'btn-secondary', onClick: (d) => d.close() },
            {
                text: '仅补全缺失',
                className: 'btn-secondary',
                onClick: async (d) => {
                    d.close();
                    await runRestore(false);
                },
            },
            {
                text: '覆盖更新默认条',
                className: 'btn-primary',
                onClick: async (d) => {
                    d.close();
                    await runRestore(true);
                },
            },
        ],
    });
}

/**
 * 初始化提示词库视图（由 ModuleEditor.initModuleEditor 调用一次）
 * @param {Document} iframeDocument
 */
export function initPromptLibraryView(iframeDocument) {
    doc = iframeDocument;
    if (!doc) return;

    if (boundDoc !== doc) {
        boundDoc = doc;
        doc.getElementById('btn-add-prompt-group')?.addEventListener('click', openAddGroupDialog);
        doc.getElementById('btn-promptlib-fill-defaults')?.addEventListener('click', () => handleFillDefaultImagePrompts());

        const searchInput = doc.getElementById('promptlib-group-search');
        searchInput?.addEventListener('input', () => {
            groupSearchTerm = searchInput.value || '';
            renderGroupList();
        });

        const saveBtn = doc.getElementById('header-promptlib-save-btn');
        saveBtn?.addEventListener('click', () => confirmAndSavePromptLibrary());

        const exportBtn = doc.getElementById('header-promptlib-export-btn');
        exportBtn?.addEventListener('click', () => {
            if (store.getPromptLibraryError()) {
                showToast('提示词库读取失败，无法导出', 'error');
                return;
            }
            handlePromptLibraryExport(doc, {
                groups: store.getPromptLibrary().groups || [],
                hasUnsavedChanges: draftDirty,
            });
        });

        const importBtn = doc.getElementById('header-promptlib-import-btn');
        importBtn?.addEventListener('click', () => {
            if (store.getPromptLibraryError()) {
                showToast('提示词库读取失败，无法导入', 'error');
                return;
            }
            handlePromptLibraryImport(doc, {
                existingGroups: getDraftGroups(),
                onApply: (picked, mode) => {
                    const beforeDirty = draftDirty;
                    try {
                        let result = null;
                        mutateDraft((lib) => {
                            result = mergeImportedPromptGroups(lib, picked, mode);
                            return result;
                        });
                        if (!result || (!result.added && !result.replaced)) {
                            if (!beforeDirty) {
                                draftDirty = false;
                                updateSaveButtonState();
                            }
                            showToast(translate('ccore_promptlib_import_all_skipped') || '没有可导入的提示词组（均已跳过）', 'info');
                            return;
                        }
                        if (!selectedGroupId || !getDraftGroupById(selectedGroupId)) selectedGroupId = null;
                        const msg = (translate('ccore_promptlib_import_done') || '导入完成：新增 {{added}}，覆盖 {{replaced}}，跳过 {{skipped}}（保存后生效）')
                            .replace('{{added}}', String(result.added))
                            .replace('{{replaced}}', String(result.replaced))
                            .replace('{{skipped}}', String(result.skipped));
                        showToast(msg, 'success');
                    } catch (err) {
                        showToast(`导入失败：${err.message || err}`, 'error');
                    }
                },
            });
        });

        // 视图从隐藏变为可见 / 尺寸变化时重排提示词列表（分页按可见高度计算）
        const detailEl = doc.getElementById('promptlib-detail');
        if (detailEl && typeof ResizeObserver !== 'undefined' && !detailEl._ccorePromptlibResizeObserved) {
            detailEl._ccorePromptlibResizeObserved = true;
            let refitTimer = null;
            const ro = new ResizeObserver(() => {
                if (!detailEl.clientHeight) return;
                clearTimeout(refitTimer);
                refitTimer = setTimeout(() => {
                    const group = getDraftGroupById(selectedGroupId);
                    if (group && doc.getElementById('view-prompt-library')?.classList.contains('active')) {
                        renderPromptList(group);
                    }
                }, 120);
            });
            ro.observe(detailEl);
        }
    }

    if (!windowListenersBound) {
        windowListenersBound = true;
        const onChanged = () => {
            // 外部（如迁移）更新了生效库且当前没有本地草稿修改时，同步最新数据
            if (!draftDirty) {
                loadDraftFromStore();
                exitSelectionMode();
            }
            updateSaveButtonState();
            scheduleRender();
        };
        const onSaved = () => updateSaveButtonState();
        window.addEventListener(store.PROMPT_LIBRARY_EVENT, onChanged);
        window.addEventListener(store.PROMPT_LIBRARY_SAVED_EVENT, onSaved);
    }

    if (store.isPromptLibraryLoaded()) {
        if (!draftDirty) loadDraftFromStore();
        renderAll();
    } else {
        store.ready().then(() => {
            if (!draftDirty) loadDraftFromStore();
            renderAll();
        }).catch(() => {
            renderAll();
        });
    }
}
