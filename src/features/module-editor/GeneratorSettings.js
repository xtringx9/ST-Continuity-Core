// GeneratorSettings.js
// 统一「生成任务」配置编辑器（模块 / 正文配图 / 自定义番外生成内容）。
//   - 内置置顶任务：
//       1) 模块 (modules)：启用开关（module_config.async.enabled）、结尾自动生成、提示词组、按项异步覆写
//       2) 正文配图 (images)：启用开关（image_config.enabled）、结尾自动规划、规划提示词组、上下文楼层/模块注入、按项异步覆写
//   - 自定义任务：原 generator_config.generators[]，保持自由增删改排序。

import configManager from '../../singleton/configManager.js';
import moduleCacheManager from '../../singleton/moduleCacheManager.js';
import { setSmartFoldEnabled, setSmartFoldAllDetails } from '../../core/context-ui/smartFold.js';
import { setTabGroupEnabled } from '../../core/context-ui/tabGroup.js';
import { showToast } from '../../shared/Toast.js';
import { IframeDialog, confirmWithDialog } from '../../shared/IframeDialog.js';
import { infoLog, errorLog } from '../../utils/logger.js';
import { generateGeneratorChangesSummary } from './ChangesSummary.js';
import { generateChangesSummary } from './ChangesSummary.js';
import { renderGlobalSettings } from './GlobalSettings.js';
import {
    refreshOnModuleConfigChange,
    removeUIfromContextBottom,
    closeContextBottomModal,
} from '../../core/contextBottomUI.js';
import { syncMacroInjection } from '../../core/promptInjector.js';
import { registerContinuityRegexPattern } from '../../utils/regexUtils.js';
import { applyWorldBookDetach } from '../../utils/worldBookUtils.js';
import { renderAsyncSettings } from './AsyncSettings.js';
import { handleDragStart, handleDragOver, handleDragEnter, handleDragLeave, handleDrop, handleDragEnd } from './DragHandler.js';
import { translate } from '../../../../../../i18n.js';
import { isSpecialGenerator, IMAGE_GEN_NAME, VOICE_GEN_NAME } from '../../core/floorModuleStore.js';
import { isReservedGeneratorName } from '../../core/floorVersionModel.js';
import * as promptStore from '../../singleton/promptLibraryStore.js';
import {
    ensureDefaultImagePromptGroup,
    ensureDefaultCharacterAiPromptInImageGroup,
    ensureDefaultOutfitAiPromptInImageGroup,
    ensureDefaultSupplementImagePromptInImageGroup,
    ensureDefaultSlotEditPromptInImageGroup,
    ensureDefaultVoicePromptGroup,
} from '../../services/promptLibraryService.js';
import { mountPromptGroupPicker } from '../../shared/PromptGroupPicker.js';
import { mountModulePickList } from '../../shared/ModulePickList.js';
import {
    normalizeAsyncScopes,
    normalizeScopeAsyncEntry,
    getScopeOverriddenGroups,
} from '../../config/asyncConfigTemplate.js';
import { normalizeImageConfig, validateImageConfig } from '../../config/imageConfigTemplate.js';
import { normalizeVoiceConfig, validateVoiceConfig } from '../../config/voiceConfigTemplate.js';
import { VOICE_PROFILES_EVENT } from '../../singleton/voiceProfileStore.js';
import { listAvailablePresets } from '../../services/image/presetResolver.js';
import { generateImageConfigChangesSummary } from '../../services/image/imageConfigDiff.js';
import {
    buildImageTaskEngineHtml,
    bindImageTaskEnginePanel,
    collectImageTaskEngineFields,
    refreshImageTaskTestPresets,
} from './ImageTaskEnginePanel.js';
import {
    buildVoiceTaskEngineHtml,
    bindVoiceTaskEnginePanel,
    collectVoiceTaskEngineFields,
    refreshVoiceTaskTestVoices,
} from './VoiceTaskEnginePanel.js';

const BUILTIN_MODULES_ID = '__builtin_modules__';
const BUILTIN_IMAGES_ID = '__builtin_images__';
const BUILTIN_VOICES_ID = '__builtin_voices__';
const BUILTIN_PHONE_ID = '__builtin_phone__';

let doc = null;
let currentGenerators = [];
let currentModulesEnabled = true;
let currentModuleAsync = {};
let currentModuleGlobalSettings = {};
let currentModuleInject = {};
let currentModuleBehavior = {};
let currentImageTask = { enabled: false, prompt: {} };
let currentVoiceTask = { enabled: false, fish: {}, gptsovits: {}, prompt: {}, playback: {} };
let currentPhoneEnabled = false;
let currentAsyncScopes = {};

let savedGeneratorsJson = '[]';
let savedModulesEnabled = true;
let savedModuleAsyncJson = '{}';
let savedModuleGlobalSettingsJson = '{}';
let savedModuleInjectJson = '{}';
let savedModuleBehaviorJson = '{}';
let savedImageTaskJson = '{}';
let savedVoiceTaskJson = '{}';
let savedPhoneEnabled = false;
let savedAsyncScopesJson = '{}';

let selectedGenId = BUILTIN_MODULES_ID;
let genSearchTerm = '';
const expandedFilters = new Set();
let activeGenDetailTab = 'gen-tab-regex';
let imageModulePicker = null;
let voiceModulePicker = null;
let customGenModulePicker = null;
let _isSavingSelf = false;
let _eventsBound = false;

function isBuiltinId(id) {
    return id === BUILTIN_MODULES_ID || id === BUILTIN_IMAGES_ID || id === BUILTIN_VOICES_ID || id === BUILTIN_PHONE_ID;
}

function getScopeKeyForCustomGen(gen) {
    if (!gen) return '';
    return String(gen.name || '').trim() || `__draft_${gen.id}`;
}

function ensureScopeEntry(scopeKey) {
    if (!scopeKey) return { overrides: {} };
    if (!currentAsyncScopes[scopeKey] || typeof currentAsyncScopes[scopeKey] !== 'object') {
        currentAsyncScopes[scopeKey] = { overrides: {} };
    } else if (!currentAsyncScopes[scopeKey].overrides || typeof currentAsyncScopes[scopeKey].overrides !== 'object') {
        currentAsyncScopes[scopeKey].overrides = {};
    }
    return currentAsyncScopes[scopeKey];
}

function getCleanScopesForCompare() {
    const clean = {};
    for (const [k, v] of Object.entries(currentAsyncScopes || {})) {
        if (!k || k.startsWith('__draft_')) continue;
        const norm = normalizeScopeAsyncEntry(v);
        if (Object.keys(norm.overrides).length > 0) {
            clean[k] = norm;
        }
    }
    return normalizeAsyncScopes(clean);
}

function loadImageTaskDraft() {
    return normalizeImageConfig(JSON.parse(JSON.stringify(configManager.getImageConfig() || {})));
}

function loadVoiceTaskDraft() {
    return normalizeVoiceConfig(JSON.parse(JSON.stringify(configManager.getVoiceConfig() || {})));
}

function loadModuleBehaviorDraft() {
    const extCfg = configManager.getExtensionConfig() || {};
    return {
        buttonType: extCfg.module?.buttonType === 'floating' ? 'floating' : 'embedded',
        includeHiddenMessages: extCfg.module?.includeHiddenMessages?.enabled !== false,
        smartFold: configManager.isSmartFoldEnabled(),
        smartFoldAll: configManager.isSmartFoldOtherDetailsEnabled(),
        tabGroup: configManager.isTabGroupEnabled(),
    };
}

function updateSavedSnapshots() {
    savedGeneratorsJson = JSON.stringify(currentGenerators);
    savedModulesEnabled = Boolean(currentModulesEnabled);
    savedModuleAsyncJson = JSON.stringify(currentModuleAsync);
    savedModuleGlobalSettingsJson = JSON.stringify(currentModuleGlobalSettings);
    savedModuleInjectJson = JSON.stringify(currentModuleInject);
    savedModuleBehaviorJson = JSON.stringify(currentModuleBehavior);
    savedImageTaskJson = JSON.stringify(currentImageTask);
    savedVoiceTaskJson = JSON.stringify(currentVoiceTask);
    savedPhoneEnabled = Boolean(currentPhoneEnabled);
    savedAsyncScopesJson = JSON.stringify(getCleanScopesForCompare());
}

function hasAnyUnsavedChanges() {
    return JSON.stringify(currentGenerators) !== savedGeneratorsJson
        || Boolean(currentModulesEnabled) !== Boolean(savedModulesEnabled)
        || JSON.stringify(currentModuleAsync) !== savedModuleAsyncJson
        || JSON.stringify(currentModuleGlobalSettings) !== savedModuleGlobalSettingsJson
        || JSON.stringify(currentModuleInject) !== savedModuleInjectJson
        || JSON.stringify(currentModuleBehavior) !== savedModuleBehaviorJson
        || JSON.stringify(currentImageTask) !== savedImageTaskJson
        || JSON.stringify(currentVoiceTask) !== savedVoiceTaskJson
        || Boolean(currentPhoneEnabled) !== Boolean(savedPhoneEnabled)
        || JSON.stringify(getCleanScopesForCompare()) !== savedAsyncScopesJson;
}

function getContentTagsHint() {
    const rawContentTags = configManager.getGlobalSettings()?.contentTag;
    const contentTags = (Array.isArray(rawContentTags) ? rawContentTags : (rawContentTags ? [rawContentTags] : []))
        .map(t => String(t || '').trim()).filter(Boolean);
    const tagsText = contentTags.map(t => `&lt;/${escapeHtml(t)}&gt;`).join(' / ');
    const tailCheckLabel = contentTags.length
        ? translate('ccore_option_auto_generate_tail_check').replace('{{tags}}', tagsText)
        : translate('ccore_option_auto_generate_tail_check_nocfg');
    const triggerTitle = translate('ccore_settings_auto_generate_trigger_title').replace('{{tags}}', tagsText || '—');
    return { tailCheckLabel, triggerTitle };
}

/**
 * 初始化「生成任务」视图。由 ModuleEditor.initModuleEditor 调用。
 * @param {Document} iframeDocument iframe 的文档对象
 */
export function initGeneratorSettings(iframeDocument) {
    doc = iframeDocument;

    const genCfg = configManager.getGeneratorConfig();
    currentGenerators = JSON.parse(JSON.stringify(genCfg.generators || []));
    currentModulesEnabled = configManager.getModuleConfig()?.enabled !== false;
    currentModuleAsync = JSON.parse(JSON.stringify(configManager.getModuleAsyncConfig()));
    currentModuleGlobalSettings = JSON.parse(JSON.stringify(configManager.getGlobalSettings()));
    currentModuleInject = JSON.parse(JSON.stringify(configManager.getMacroInjectConfig()));
    currentModuleBehavior = loadModuleBehaviorDraft();
    currentImageTask = loadImageTaskDraft();
    currentVoiceTask = loadVoiceTaskDraft();
    currentPhoneEnabled = configManager.getPhoneConfig()?.enabled !== false;
    currentAsyncScopes = JSON.parse(JSON.stringify(configManager.getGlobalAsyncConfig().scopes || {}));
    updateSavedSnapshots();

    if (!isBuiltinId(selectedGenId) && !currentGenerators.some(g => g.id === selectedGenId)) {
        selectedGenId = BUILTIN_MODULES_ID;
    }

    renderGeneratorList();
    renderGeneratorDetail();

    doc.getElementById('btn-add-generator')?.addEventListener('click', addGenerator);

    const searchInput = doc.getElementById('gen-search');
    if (searchInput) {
        searchInput.addEventListener('input', () => {
            genSearchTerm = (searchInput.value || '').trim().toLowerCase();
            renderGeneratorList();
        });
    }

    doc.getElementById('header-gen-save-btn')?.addEventListener('click', onSaveClick);

    checkForChanges();

    if (!_eventsBound) {
        _eventsBound = true;
        window.addEventListener(promptStore.PROMPT_LIBRARY_EVENT, () => {
            if (!doc) return;
            refreshPromptPickerForCurrentSelection();
            if (selectedGenId === BUILTIN_IMAGES_ID) {
                refreshImageTaskTestPresets(doc);
            }
        });
        window.addEventListener(VOICE_PROFILES_EVENT, () => {
            if (!doc) return;
            if (selectedGenId === BUILTIN_VOICES_ID) {
                refreshVoiceTaskTestVoices(doc);
            }
        });
        window.addEventListener('ccore-voice-config-changed', () => {
            if (_isSavingSelf || !doc) return;
            if (hasAnyUnsavedChanges()) return;
            currentVoiceTask = loadVoiceTaskDraft();
            savedVoiceTaskJson = JSON.stringify(currentVoiceTask);
            renderGeneratorList();
            if (selectedGenId === BUILTIN_VOICES_ID) renderGeneratorDetail();
            checkForChanges();
        });
        window.addEventListener('ccore-async-config-changed', () => {
            if (_isSavingSelf || !doc) return;
            if (hasAnyUnsavedChanges()) return;
            currentAsyncScopes = JSON.parse(JSON.stringify(configManager.getGlobalAsyncConfig().scopes || {}));
            savedAsyncScopesJson = JSON.stringify(getCleanScopesForCompare());
            renderGeneratorDetail();
            checkForChanges();
        });
        window.addEventListener('ccore-module-settings-imported', (e) => {
            if (_isSavingSelf || !doc) return;
            const imported = e?.detail;
            if (!imported || typeof imported !== 'object') return;
            currentModuleGlobalSettings = { ...currentModuleGlobalSettings, ...imported };
            if (selectedGenId === BUILTIN_MODULES_ID) renderGeneratorDetail();
            checkForChanges();
        });
        window.addEventListener('ccore-image-config-changed', () => {
            if (_isSavingSelf || !doc) return;
            const liveCfg = loadImageTaskDraft();
            if (!hasAnyUnsavedChanges()) {
                currentImageTask = liveCfg;
                savedImageTaskJson = JSON.stringify(currentImageTask);
                renderGeneratorList();
                if (selectedGenId === BUILTIN_IMAGES_ID) renderGeneratorDetail();
                checkForChanges();
            } else {
                // 工作台切换了默认画风预设等外部改动时同步基准，避免误报未保存
                const liveDefaultId = String(liveCfg.nai?.defaultPresetId || '').trim();
                if (currentImageTask.nai) currentImageTask.nai.defaultPresetId = liveDefaultId;
                try {
                    const snap = JSON.parse(savedImageTaskJson || '{}');
                    if (snap.nai) snap.nai.defaultPresetId = liveDefaultId;
                    savedImageTaskJson = JSON.stringify(snap);
                } catch { /* 忽略 */ }
                if (selectedGenId === BUILTIN_IMAGES_ID) refreshImageTaskTestPresets(doc, liveDefaultId);
            }
        });
    }

    const scrollEl = doc.getElementById('gen-detail');
    if (scrollEl && typeof ResizeObserver !== 'undefined' && !scrollEl._ccoreResizeObserved) {
        scrollEl._ccoreResizeObserved = true;
        let refitTimer = null;
        const ro = new ResizeObserver(() => {
            if (!scrollEl.clientHeight) return;
            clearTimeout(refitTimer);
            refitTimer = setTimeout(() => {
                refreshPromptPickerForCurrentSelection();
            }, 120);
        });
        ro.observe(scrollEl);
    }
}

function checkForChanges() {
    collectCurrentDetail();
    syncSelectedListItem();
    const saveBtn = doc?.getElementById('header-gen-save-btn');
    if (!saveBtn) return;
    const hasChanges = hasAnyUnsavedChanges();
    saveBtn.disabled = !hasChanges;
    if (hasChanges) {
        saveBtn.classList.remove('btn-secondary');
        saveBtn.classList.add('btn-primary');
    } else {
        saveBtn.classList.remove('btn-primary');
        saveBtn.classList.add('btn-secondary');
    }
}

function renderBuiltinItem(listEl, { id, displayName, codeName, enabled, onToggle }) {
    const item = doc.createElement('div');
    item.className = 'module-list-item gen-list-item';
    if (id === selectedGenId) item.classList.add('active');
    if (!enabled) item.classList.add('disabled');
    item.dataset.genId = id;

    item.innerHTML = `
        <div class="module-item-content">
            <div class="module-item-header">
                <span class="module-item-name gen-item-name">${escapeHtml(displayName)}</span>
                <small class="gen-item-id" style="opacity: 0.55; font-size: 0.8em;">#${escapeHtml(codeName)}</small>
            </div>
        </div>
        <div class="module-item-actions">
            <label class="toggle-switch" title="${escapeHtml(translate('ccore_title_toggle_enabled'))}">
                <input type="checkbox" class="gen-enable-toggle" ${enabled ? 'checked' : ''}>
                <span class="slider round"></span>
            </label>
        </div>
    `;

    item.addEventListener('click', () => {
        collectCurrentDetail();
        selectedGenId = id;
        renderGeneratorList();
        renderGeneratorDetail();
        if (window.innerWidth <= 768) {
            doc.body.classList.add('mobile-view-detail-module');
        }
    });

    const toggle = item.querySelector('.gen-enable-toggle');
    toggle?.addEventListener('click', (e) => {
        onToggle(Boolean(e.target.checked));
        item.classList.toggle('disabled', !e.target.checked);
        checkForChanges();
    });
    item.querySelector('.module-item-actions')?.addEventListener('click', (e) => e.stopPropagation());

    listEl.appendChild(item);
}

function renderGeneratorList() {
    const listEl = doc.getElementById('gen-list');
    if (!listEl) return;
    listEl.innerHTML = '';

    const builtins = [
        {
            id: BUILTIN_MODULES_ID,
            displayName: '模块',
            codeName: 'modules',
            enabled: currentModulesEnabled === true,
            onToggle: (v) => { currentModulesEnabled = v; },
        },
        {
            id: BUILTIN_IMAGES_ID,
            displayName: '配图',
            codeName: IMAGE_GEN_NAME,
            enabled: currentImageTask.enabled === true,
            onToggle: (v) => { currentImageTask.enabled = v; },
        },
        {
            id: BUILTIN_VOICES_ID,
            displayName: '配音',
            codeName: VOICE_GEN_NAME,
            enabled: currentVoiceTask.enabled === true,
            onToggle: (v) => { currentVoiceTask.enabled = v; },
        },
        {
            id: BUILTIN_PHONE_ID,
            displayName: '小手机',
            codeName: 'phone',
            enabled: currentPhoneEnabled === true,
            onToggle: (v) => { currentPhoneEnabled = v; },
        },
    ];

    const visibleBuiltins = genSearchTerm
        ? builtins.filter(b => `${b.displayName} ${b.codeName}`.toLowerCase().includes(genSearchTerm))
        : builtins;

    const visibleCustom = genSearchTerm
        ? currentGenerators.filter(gen => `${gen.displayName || ''} ${gen.name || ''}`.toLowerCase().includes(genSearchTerm))
        : currentGenerators;

    if (visibleBuiltins.length > 0) {
        const hdr = doc.createElement('div');
        hdr.className = 'gen-list-group-hdr';
        hdr.textContent = '内置任务';
        listEl.appendChild(hdr);
        visibleBuiltins.forEach(b => renderBuiltinItem(listEl, b));
    }

    const customHdr = doc.createElement('div');
    customHdr.className = 'gen-list-group-hdr';
    customHdr.textContent = '自定义任务';
    listEl.appendChild(customHdr);

    if (visibleCustom.length === 0) {
        const empty = doc.createElement('div');
        empty.style.cssText = 'padding: 10px; text-align: center; color: var(--text-secondary); font-size: 12px;';
        empty.textContent = translate('ccore_gen_empty');
        listEl.appendChild(empty);
        return;
    }

    visibleCustom.forEach(gen => {
        const item = doc.createElement('div');
        item.className = 'module-list-item gen-list-item';
        if (gen.id === selectedGenId) item.classList.add('active');
        if (gen.enabled === false) item.classList.add('disabled');
        item.dataset.genId = gen.id;

        item.innerHTML = `
            <div class="module-item-content">
                <div class="module-item-header">
                    <span class="module-item-name gen-item-name">${escapeHtml(gen.displayName || gen.name || translate('ccore_gen_msg_new'))}</span>
                    <small class="gen-item-id" style="opacity: 0.5; font-size: 0.8em;">#${escapeHtml(gen.name || '')}</small>
                </div>
            </div>
            <div class="module-item-actions">
                <label class="toggle-switch" title="${escapeHtml(translate('ccore_title_toggle_enabled'))}">
                    <input type="checkbox" class="gen-enable-toggle" ${gen.enabled !== false ? 'checked' : ''}>
                    <span class="slider round"></span>
                </label>
            </div>
        `;

        item.addEventListener('click', () => {
            collectCurrentDetail();
            selectedGenId = gen.id;
            renderGeneratorList();
            renderGeneratorDetail();
            if (window.innerWidth <= 768) {
                doc.body.classList.add('mobile-view-detail-module');
            }
        });

        const toggle = item.querySelector('.gen-enable-toggle');
        toggle.addEventListener('click', (e) => {
            gen.enabled = e.target.checked;
            if (gen.enabled === false) item.classList.add('disabled');
            else item.classList.remove('disabled');
            checkForChanges();
        });

        item.querySelector('.module-item-actions')?.addEventListener('click', (e) => e.stopPropagation());
        listEl.appendChild(item);
    });
}

function bindCommonDetailEvents(detailEl, scopeName) {
    detailEl.querySelectorAll('input, select, textarea').forEach(el => {
        el.addEventListener('input', checkForChanges);
        el.addEventListener('change', checkForChanges);
    });

    detailEl.querySelector('#btn-open-prompt-library')?.addEventListener('click', () => {
        collectCurrentDetail();
        doc.querySelector('.main-nav .nav-item[data-target="view-prompt-library"]')?.click();
    });

    detailEl.querySelector('#btn-back-to-list')?.addEventListener('click', () => {
        doc.body.classList.remove('mobile-view-detail-module');
    });

    detailEl.querySelectorAll('.detail-tab-item').forEach(tab => {
        tab.addEventListener('click', () => {
            activeGenDetailTab = tab.dataset.target;
            detailEl.querySelectorAll('.detail-tab-item').forEach(t => t.classList.toggle('active', t === tab));
            detailEl.querySelectorAll('.detail-tab-panel').forEach(p => p.classList.toggle('active', p.id === activeGenDetailTab));
        });
    });

    renderAsyncSettings(doc, {
        containerId: 'gen-tab-async',
        prefix: 'genasync',
        mode: 'scope',
        scopeName,
        scopeEntry: ensureScopeEntry(scopeName),
        globalConfig: configManager.getGlobalAsyncConfig(),
        compact: true,
        onChange: checkForChanges,
    });
}

function mountGroupPickerInto(groupIds, onUpdate, emptyText = '') {
    const container = doc.getElementById('prompt-refs-container');
    const countEl = doc.getElementById('prompts-count');
    if (!container) return;
    const groups = promptStore.getTextPromptGroups();

    const updateCount = () => {
        if (!countEl) return;
        const enabledGroupIds = Array.isArray(groupIds) ? groupIds : [];
        const enabledGroups = groups.filter(g => enabledGroupIds.includes(g.id));
        const count = enabledGroups.reduce((n, g) => n + (g.prompts || []).length, 0);
        countEl.textContent = `${enabledGroups.length} 组 / ${count} 条`;
    };
    updateCount();

    mountPromptGroupPicker(doc, container, {
        groups,
        promptGroupIds: groupIds || [],
        ...(emptyText ? { emptyText } : {}),
        onChange: (state) => {
            onUpdate(state.promptGroupIds || []);
            groupIds = state.promptGroupIds || [];
            updateCount();
            checkForChanges();
        },
    });
}

function refreshImageDefaultPromptSelects() {
    if (!doc || selectedGenId !== BUILTIN_IMAGES_ID) return;
    const p = currentImageTask.prompt = currentImageTask.prompt || {};
    const textGroups = promptStore.getTextPromptGroups() || [];
    const enabledGroupIds = Array.isArray(p.promptGroupIds) ? p.promptGroupIds : [];
    const enabledSet = new Set(enabledGroupIds);

    const enabledEntries = [];
    const allEntryMap = new Map();
    for (const g of textGroups) {
        for (const pr of (g.prompts || [])) {
            if (!pr?.id) continue;
            const tags = Array.isArray(pr.tags) && pr.tags.length > 0 ? ` [${pr.tags.join('/')}]` : '';
            const label = `[${g.name || '未命名组'}] ${pr.label || '(未命名)'}${tags}`;
            const entry = { id: pr.id, label, groupId: g.id };
            allEntryMap.set(pr.id, entry);
            if (enabledSet.has(g.id)) enabledEntries.push(entry);
        }
    }

    const slots = [
        { elId: 'gen-img-default-plan-prompt', key: 'planDefaultPromptId' },
        { elId: 'gen-img-default-char-prompt', key: 'charAiPromptId' },
        { elId: 'gen-img-default-outfit-prompt', key: 'outfitAiPromptId' },
        { elId: 'gen-img-default-slot-edit-prompt', key: 'slotEditDefaultPromptId' },
    ];

    for (const slot of slots) {
        const sel = doc.getElementById(slot.elId);
        if (!sel) continue;
        const curVal = String(p[slot.key] || '').trim();
        sel.innerHTML = '';

        const autoOpt = doc.createElement('option');
        autoOpt.value = '';
        autoOpt.textContent = '自动匹配（按用途标签 / 组默认）';
        sel.appendChild(autoOpt);

        for (const ent of enabledEntries) {
            const opt = doc.createElement('option');
            opt.value = ent.id;
            opt.textContent = ent.label;
            sel.appendChild(opt);
        }

        if (curVal && !enabledEntries.some(e => e.id === curVal)) {
            const ghost = doc.createElement('option');
            ghost.value = curVal;
            const known = allEntryMap.get(curVal);
            ghost.textContent = known ? `${known.label} (未在当前启用组)` : `${curVal} (已缺失)`;
            sel.appendChild(ghost);
        }
        sel.value = curVal;
    }
}

function refreshVoiceDefaultPromptSelect() {
    if (!doc || selectedGenId !== BUILTIN_VOICES_ID) return;
    const p = currentVoiceTask.prompt = currentVoiceTask.prompt || {};
    const textGroups = promptStore.getTextPromptGroups() || [];
    const enabledGroupIds = Array.isArray(p.promptGroupIds) ? p.promptGroupIds : [];
    const enabledSet = new Set(enabledGroupIds);

    const enabledEntries = [];
    const allEntryMap = new Map();
    for (const g of textGroups) {
        for (const pr of (g.prompts || [])) {
            if (!pr?.id) continue;
            const tags = Array.isArray(pr.tags) && pr.tags.length > 0 ? ` [${pr.tags.join('/')}]` : '';
            const label = `[${g.name || '未命名组'}] ${pr.label || '(未命名)'}${tags}`;
            const entry = { id: pr.id, label, groupId: g.id };
            allEntryMap.set(pr.id, entry);
            if (enabledSet.has(g.id)) enabledEntries.push(entry);
        }
    }

    const slots = [
        { elId: 'gen-voice-default-plan-prompt', key: 'planDefaultPromptId' },
        { elId: 'gen-voice-default-optimize-prompt', key: 'optimizeDefaultPromptId' },
        { elId: 'gen-voice-default-pronunciation-prompt', key: 'pronunciationDefaultPromptId' },
        { elId: 'gen-voice-default-slot-edit-prompt', key: 'slotEditDefaultPromptId' },
    ];

    for (const slot of slots) {
        const sel = doc.getElementById(slot.elId);
        if (!sel) continue;
        const curVal = String(p[slot.key] || '').trim();
        sel.innerHTML = '';

        const autoOpt = doc.createElement('option');
        autoOpt.value = '';
        autoOpt.textContent = '自动匹配（按用途标签 / 组默认）';
        sel.appendChild(autoOpt);

        for (const ent of enabledEntries) {
            const opt = doc.createElement('option');
            opt.value = ent.id;
            opt.textContent = ent.label;
            sel.appendChild(opt);
        }

        if (curVal && !enabledEntries.some(e => e.id === curVal)) {
            const ghost = doc.createElement('option');
            ghost.value = curVal;
            const known = allEntryMap.get(curVal);
            ghost.textContent = known ? `${known.label} (未在当前启用组)` : `${curVal} (已缺失)`;
            sel.appendChild(ghost);
        }
        sel.value = curVal;
    }
}

function refreshPromptPickerForCurrentSelection() {
    if (!doc) return;
    if (selectedGenId === BUILTIN_MODULES_ID) {
        mountGroupPickerInto(currentModuleAsync.promptGroupIds, (ids) => {
            currentModuleAsync.promptGroupIds = ids;
        });
        return;
    }
    if (selectedGenId === BUILTIN_IMAGES_ID) {
        mountGroupPickerInto(
            currentImageTask.prompt.promptGroupIds,
            (ids) => {
                currentImageTask.prompt.promptGroupIds = ids;
                refreshImageDefaultPromptSelects();
            },
            '未选择提示词组（留空则使用内置默认配图规划规则）',
        );
        refreshImageDefaultPromptSelects();
        return;
    }
    if (selectedGenId === BUILTIN_VOICES_ID) {
        mountGroupPickerInto(
            currentVoiceTask.prompt.promptGroupIds,
            (ids) => {
                currentVoiceTask.prompt.promptGroupIds = ids;
                refreshVoiceDefaultPromptSelect();
            },
            '未选择提示词组（留空则使用内置默认配音规划规则）',
        );
        refreshVoiceDefaultPromptSelect();
        return;
    }
    const gen = currentGenerators.find(g => g.id === selectedGenId);
    if (gen) renderPromptRefs(gen);
}

function renderBuiltinModulesDetail(detailEl) {
    const { tailCheckLabel, triggerTitle } = getContentTagsHint();
    const isAsyncMode = currentModuleAsync.enabled === true;
    const autoOn = currentModuleAsync.autoGenerateOnMessageEnd !== false;
    const triggerVal = currentModuleAsync.autoGenerateTrigger === 'tailCheck' ? 'tailCheck' : 'always';
    const b = currentModuleBehavior || {};
    const btnType = b.buttonType === 'floating' ? 'floating' : 'embedded';
    const includeHidden = b.includeHiddenMessages !== false;
    const smartFold = Boolean(b.smartFold);
    const smartFoldAll = Boolean(b.smartFoldAll);
    const tabGroup = Boolean(b.tabGroup);

    detailEl.innerHTML = `
        <div class="settings-container module-detail-view">
            <div class="detail-tabs">
                <div class="sticky-title-group">
                    <button id="btn-back-to-list" class="mobile-only btn-back-icon" title="${escapeHtml(translate('ccore_title_back_to_list'))}">❮</button>
                    <span class="sticky-module-name">模块</span>
                </div>
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-regex' ? 'active' : ''}" data-target="gen-tab-regex">${escapeHtml(translate('ccore_gen_tab_general'))}</div>
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-mod-settings' ? 'active' : ''}" data-target="gen-tab-mod-settings">${escapeHtml(translate('ccore_nav_settings'))}</div>
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-async' ? 'active' : ''}" data-target="gen-tab-async">${escapeHtml(translate('ccore_gen_tab_async'))}</div>
            </div>
            <div id="gen-tab-regex" class="detail-tab-panel ${activeGenDetailTab === 'gen-tab-regex' ? 'active' : ''}">
                <div class="form-grid cc-form-section">
                    <div class="form-section-title">运行模式</div>
                    <div class="form-group form-full-width">
                        <label for="gen-mod-run-mode">模块运行方式</label>
                        <select id="gen-mod-run-mode">
                            <option value="sync" ${!isAsyncMode ? 'selected' : ''}>同步（跟随正文生成）</option>
                            <option value="async" ${isAsyncMode ? 'selected' : ''}>异步（正文后独立生成）</option>
                        </select>
                    </div>
                </div>
                <div class="form-grid cc-form-section" id="gen-mod-auto-section" style="display:${isAsyncMode ? '' : 'none'};">
                    <div class="form-section-title">自动生成（AI 消息结尾）</div>
                    <div class="form-group form-full-width">
                        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                            <input type="checkbox" id="gen-mod-auto-gen" ${autoOn ? 'checked' : ''}>
                            <span>${escapeHtml(translate('ccore_settings_auto_generate_on_message_end'))}</span>
                        </label>
                    </div>
                    <div class="form-group form-full-width" id="gen-mod-auto-trigger-wrap" style="display:${autoOn ? '' : 'none'};">
                        <label>触发校验条件</label>
                        <select id="gen-mod-auto-trigger" title="${triggerTitle}">
                            <option value="always" ${triggerVal === 'always' ? 'selected' : ''}>${escapeHtml(translate('ccore_option_auto_generate_always'))}</option>
                            <option value="tailCheck" ${triggerVal === 'tailCheck' ? 'selected' : ''}>${tailCheckLabel}</option>
                        </select>
                    </div>
                </div>
                <div class="form-grid cc-form-section">
                    <div class="form-section-title">${escapeHtml(translate('ccore_settings_tab_module_behavior') || '模块行为')}</div>
                    <div class="form-group form-full-width">
                        <label for="gen-mod-behavior-button-type">${escapeHtml(translate('ccore_settings_button_type') || '按钮类型')}</label>
                        <select id="gen-mod-behavior-button-type">
                            <option value="embedded" ${btnType === 'embedded' ? 'selected' : ''}>${escapeHtml(translate('ccore_settings_button_embedded') || '嵌入按钮')}</option>
                            <option value="floating" ${btnType === 'floating' ? 'selected' : ''}>${escapeHtml(translate('ccore_settings_button_floating') || '浮动按钮')}</option>
                        </select>
                    </div>
                    <div class="form-group form-full-width form-stacked">
                        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                            <input type="checkbox" id="gen-mod-behavior-include-hidden" ${includeHidden ? 'checked' : ''}>
                            <span>${escapeHtml(translate('ccore_settings_include_hidden_messages') || '包含隐藏消息的模块')}</span>
                        </label>
                        <div class="prompts-hint" style="padding-left:22px;margin-top:0;">${escapeHtml(translate('ccore_settings_include_hidden_messages_hint') || '开启时，被隐藏的楼层（is_system）中的模块数据也会被提取处理；关闭则跳过隐藏楼层。')}</div>
                    </div>
                    <div class="form-group form-full-width form-stacked">
                        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                            <input type="checkbox" id="gen-mod-behavior-smart-fold" ${smartFold ? 'checked' : ''}>
                            <span>${escapeHtml(translate('ccore_settings_smart_fold') || '智能折叠')}</span>
                        </label>
                        <div class="prompts-hint" style="padding-left:22px;margin-top:0;">${escapeHtml(translate('ccore_settings_smart_fold_hint') || '点击模块卡片空白处收起卡片（消息底部、汇总抽屉、正文内联均生效）。')}</div>
                        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;padding-left:22px;margin-top:2px;">
                            <input type="checkbox" id="gen-mod-behavior-smart-fold-all" ${smartFoldAll ? 'checked' : ''}>
                            <span>${escapeHtml(translate('ccore_settings_smart_fold_all') || '同时接管正文内其它折叠块')}</span>
                        </label>
                    </div>
                    <div class="form-group form-full-width form-stacked">
                        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                            <input type="checkbox" id="gen-mod-behavior-tab-group" ${tabGroup ? 'checked' : ''}>
                            <span>${escapeHtml(translate('ccore_settings_tab_group') || '页签运行时')}</span>
                        </label>
                        <div class="prompts-hint" style="padding-left:22px;margin-top:0;">${escapeHtml(translate('ccore_settings_tab_group_hint') || '多条条目折叠为页签栏（模板只需给外层容器加 data-cc-tabs）；关闭后退化为普通列表。')}</div>
                    </div>
                </div>
                <div class="form-grid cc-form-section" id="gen-mod-prompts-section" style="display:${isAsyncMode ? '' : 'none'};">
                    <div class="form-section-title cc-section-head">
                        <span>${escapeHtml(translate('ccore_async_prompt_groups_title'))}</span>
                        <span class="cc-section-head-actions">
                            <span class="variable-count" id="prompts-count"></span>
                            <button type="button" class="btn-secondary" id="btn-open-prompt-library">打开提示词库</button>
                        </span>
                    </div>
                    <div class="form-group form-full-width">
                        <div id="prompt-refs-container"></div>
                    </div>
                </div>
            </div>
            <div id="gen-tab-mod-settings" class="detail-tab-panel ${activeGenDetailTab === 'gen-tab-mod-settings' ? 'active' : ''}"></div>
            <div id="gen-tab-async" class="detail-tab-panel ${activeGenDetailTab === 'gen-tab-async' ? 'active' : ''}"></div>
        </div>
    `;

    const modSettingsEl = detailEl.querySelector('#gen-tab-mod-settings');
    if (modSettingsEl) {
        renderGlobalSettings(doc, currentModuleGlobalSettings, checkForChanges, currentModuleInject, modSettingsEl);
    }

    const syncBehavior = () => {
        const btnSel = doc.getElementById('gen-mod-behavior-button-type');
        const hidEl = doc.getElementById('gen-mod-behavior-include-hidden');
        const sfEl = doc.getElementById('gen-mod-behavior-smart-fold');
        const sfaEl = doc.getElementById('gen-mod-behavior-smart-fold-all');
        const tgEl = doc.getElementById('gen-mod-behavior-tab-group');
        if (btnSel) currentModuleBehavior.buttonType = btnSel.value === 'floating' ? 'floating' : 'embedded';
        if (hidEl) currentModuleBehavior.includeHiddenMessages = Boolean(hidEl.checked);
        if (sfEl) currentModuleBehavior.smartFold = Boolean(sfEl.checked);
        if (sfaEl) currentModuleBehavior.smartFoldAll = Boolean(sfaEl.checked);
        if (tgEl) currentModuleBehavior.tabGroup = Boolean(tgEl.checked);
        checkForChanges();
    };
    [
        'gen-mod-behavior-button-type',
        'gen-mod-behavior-include-hidden',
        'gen-mod-behavior-smart-fold',
        'gen-mod-behavior-smart-fold-all',
        'gen-mod-behavior-tab-group',
    ].forEach((id) => doc.getElementById(id)?.addEventListener('change', syncBehavior));

    const autoCb = doc.getElementById('gen-mod-auto-gen');
    const trigWrap = doc.getElementById('gen-mod-auto-trigger-wrap');
    autoCb?.addEventListener('change', () => {
        if (trigWrap) trigWrap.style.display = autoCb.checked ? '' : 'none';
    });
    const runModeSel = doc.getElementById('gen-mod-run-mode');
    const autoSection = doc.getElementById('gen-mod-auto-section');
    const promptsSection = doc.getElementById('gen-mod-prompts-section');
    runModeSel?.addEventListener('change', () => {
        const nextAsync = runModeSel.value === 'async';
        currentModuleAsync.enabled = nextAsync;
        if (autoSection) autoSection.style.display = nextAsync ? '' : 'none';
        if (promptsSection) promptsSection.style.display = nextAsync ? '' : 'none';
        checkForChanges();
    });

    mountGroupPickerInto(currentModuleAsync.promptGroupIds, (ids) => {
        currentModuleAsync.promptGroupIds = ids;
    });
    bindCommonDetailEvents(detailEl, 'modules');
}

function renderBuiltinImagesDetail(detailEl) {
    const p = currentImageTask.prompt || {};
    const { tailCheckLabel, triggerTitle } = getContentTagsHint();
    const autoOn = p.autoGenerateOnMessageEnd === true;
    const triggerVal = p.autoGenerateTrigger === 'tailCheck' ? 'tailCheck' : 'always';
    const filterMode = ['none', 'selected', 'all'].includes(p.moduleFilterMode) ? p.moduleFilterMode : 'selected';

    detailEl.innerHTML = `
        <div class="settings-container module-detail-view">
            <div class="detail-tabs">
                <div class="sticky-title-group">
                    <button id="btn-back-to-list" class="mobile-only btn-back-icon" title="${escapeHtml(translate('ccore_title_back_to_list'))}">❮</button>
                    <span class="sticky-module-name">配图</span>
                </div>
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-regex' ? 'active' : ''}" data-target="gen-tab-regex">${escapeHtml(translate('ccore_gen_tab_general'))}</div>
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-img-engine' ? 'active' : ''}" data-target="gen-tab-img-engine">引擎</div>
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-async' ? 'active' : ''}" data-target="gen-tab-async">${escapeHtml(translate('ccore_gen_tab_async'))}</div>
            </div>
            <div id="gen-tab-regex" class="detail-tab-panel ${activeGenDetailTab === 'gen-tab-regex' ? 'active' : ''}">
                <div class="form-grid cc-form-section">
                    <div class="form-section-title">自动规划（AI 消息结尾）</div>
                    <div class="form-group form-full-width">
                        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                            <input type="checkbox" id="gen-img-auto-gen" ${autoOn ? 'checked' : ''}>
                            <span>开启 AI 消息结束后自动生成配图规划（仅配图开启且本楼层尚未规划时触发）</span>
                        </label>
                    </div>
                    <div class="form-group form-full-width" id="gen-img-auto-trigger-wrap" style="display:${autoOn ? '' : 'none'};">
                        <label>触发校验条件</label>
                        <select id="gen-img-auto-trigger" title="${triggerTitle}">
                            <option value="always" ${triggerVal === 'always' ? 'selected' : ''}>${escapeHtml(translate('ccore_option_auto_generate_always'))}</option>
                            <option value="tailCheck" ${triggerVal === 'tailCheck' ? 'selected' : ''}>${tailCheckLabel}</option>
                        </select>
                    </div>
                </div>

                <div class="form-grid cc-form-section">
                    <div class="form-section-title">${escapeHtml(translate('ccore_gen_title_wrappers'))}</div>
                    <div class="form-group form-full-width form-stacked">
                        <label for="gen-img-prefix-prompt">${escapeHtml(translate('ccore_gen_label_prefix_prompt'))}</label>
                        <textarea id="gen-img-prefix-prompt" rows="3" placeholder="${escapeHtml(translate('ccore_gen_prefix_prompt_ph'))}">${escapeHtml(p.prefixPrompt || '')}</textarea>
                    </div>
                    <div class="form-group form-full-width form-stacked">
                        <label for="gen-img-suffix-prompt">${escapeHtml(translate('ccore_gen_label_suffix_prompt'))}</label>
                        <textarea id="gen-img-suffix-prompt" rows="3" placeholder="${escapeHtml(translate('ccore_gen_suffix_prompt_ph'))}">${escapeHtml(p.suffixPrompt || '')}</textarea>
                    </div>
                </div>

                <div class="form-grid cc-form-section">
                    <div class="form-section-title cc-section-head">
                        <span>规划提示词组</span>
                        <span class="cc-section-head-actions">
                            <span class="variable-count" id="prompts-count"></span>
                            <button type="button" class="btn-secondary" id="btn-open-prompt-library">打开提示词库</button>
                        </span>
                    </div>
                    <div class="form-group form-full-width">
                        <div id="prompt-refs-container"></div>
                    </div>
                    <div class="form-group">
                        <label for="gen-img-default-plan-prompt">配图规划默认提示词</label>
                        <select id="gen-img-default-plan-prompt"></select>
                    </div>
                    <div class="form-group">
                        <label for="gen-img-default-char-prompt">角色库默认提示词</label>
                        <select id="gen-img-default-char-prompt"></select>
                    </div>
                    <div class="form-group">
                        <label for="gen-img-default-outfit-prompt">服装库默认提示词</label>
                        <select id="gen-img-default-outfit-prompt"></select>
                    </div>
                    <div class="form-group">
                        <label for="gen-img-default-slot-edit-prompt">槽位修改默认提示词</label>
                        <select id="gen-img-default-slot-edit-prompt"></select>
                    </div>
                </div>

                <div class="form-grid cc-form-section">
                    <div class="form-section-title">上下文与模块快照注入</div>
                    <div class="form-group">
                        <label for="gen-img-recent-floors">注入正文楼层数</label>
                        <input type="number" id="gen-img-recent-floors" min="0" max="20" step="1" value="${escapeHtml(String(p.recentFloors ?? 1))}" title="1=仅当前目标楼层，0=全部历史">
                    </div>
                    <div class="form-group">
                        <label for="gen-img-module-filter-mode">模块快照注入</label>
                        <select id="gen-img-module-filter-mode">
                            <option value="selected" ${filterMode === 'selected' ? 'selected' : ''}>仅注入指定模块（推荐）</option>
                            <option value="none" ${filterMode === 'none' ? 'selected' : ''}>不注入任何模块</option>
                            <option value="all" ${filterMode === 'all' ? 'selected' : ''}>全部模块（跟随常规配置）</option>
                        </select>
                    </div>
                    <div class="form-group form-full-width">
                        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;" title="生图规划期屏蔽 CONTINUITY_PROMPT/ORDER/GUIDE，避免模块输出规则干扰 <ccore_image> 格式">
                            <input type="checkbox" id="gen-img-suppress-module-prompt" ${p.suppressModulePrompt !== false ? 'checked' : ''}>
                            <span>规划期屏蔽模块写作规则（推荐）</span>
                        </label>
                    </div>
                    <div class="form-full-width" id="gen-img-module-pick-wrap" style="display:${filterMode === 'selected' ? '' : 'none'};"></div>
                </div>
            </div>
            <div id="gen-tab-img-engine" class="detail-tab-panel ${activeGenDetailTab === 'gen-tab-img-engine' ? 'active' : ''}">
                ${buildImageTaskEngineHtml()}
            </div>
            <div id="gen-tab-async" class="detail-tab-panel ${activeGenDetailTab === 'gen-tab-async' ? 'active' : ''}"></div>
        </div>
    `;

    // 首次进入正文配图时确保默认「配图」提示词组与建卡默认条目存在，并在尚未保存前同步显示
    promptStore.ready()
        .then(() => ensureDefaultImagePromptGroup())
        .then(async (res) => {
            await ensureDefaultCharacterAiPromptInImageGroup().catch(() => {});
            await ensureDefaultOutfitAiPromptInImageGroup().catch(() => {});
            await ensureDefaultSupplementImagePromptInImageGroup().catch(() => {});
            await ensureDefaultSlotEditPromptInImageGroup().catch(() => {});
            if (selectedGenId !== BUILTIN_IMAGES_ID) return;
            const latestPrompt = configManager.getImageConfig()?.prompt;
            if (!hasAnyUnsavedChanges() && latestPrompt) {
                if (res?.seeded && Array.isArray(latestPrompt.promptGroupIds)) {
                    currentImageTask.prompt.promptGroupIds = [...latestPrompt.promptGroupIds];
                }
                if (latestPrompt.planDefaultPromptId && !currentImageTask.prompt.planDefaultPromptId) {
                    currentImageTask.prompt.planDefaultPromptId = latestPrompt.planDefaultPromptId;
                }
                if (latestPrompt.charAiPromptId && !currentImageTask.prompt.charAiPromptId) {
                    currentImageTask.prompt.charAiPromptId = latestPrompt.charAiPromptId;
                }
                if (latestPrompt.outfitAiPromptId && !currentImageTask.prompt.outfitAiPromptId) {
                    currentImageTask.prompt.outfitAiPromptId = latestPrompt.outfitAiPromptId;
                }
                if (latestPrompt.slotEditDefaultPromptId && !currentImageTask.prompt.slotEditDefaultPromptId) {
                    currentImageTask.prompt.slotEditDefaultPromptId = latestPrompt.slotEditDefaultPromptId;
                }
                savedImageTaskJson = JSON.stringify(currentImageTask);
                refreshPromptPickerForCurrentSelection();
            } else {
                refreshImageDefaultPromptSelects();
            }
        })
        .catch(() => { /* 忽略 */ });

    const autoCb = doc.getElementById('gen-img-auto-gen');
    const trigWrap = doc.getElementById('gen-img-auto-trigger-wrap');
    autoCb?.addEventListener('change', () => {
        if (trigWrap) trigWrap.style.display = autoCb.checked ? '' : 'none';
    });

    const filterSel = doc.getElementById('gen-img-module-filter-mode');
    const pickWrap = doc.getElementById('gen-img-module-pick-wrap');
    const modules = configManager.getModules(true) || [];
    const selectedSet = new Set(Array.isArray(p.selectedModules) ? p.selectedModules : []);
    const items = modules.map(m => ({
        name: m.name,
        displayName: m.displayName || m.name,
        enabled: m.enabled !== false,
        checked: selectedSet.has(m.name),
    }));
    for (const name of selectedSet) {
        if (!items.some(it => it.name === name)) {
            items.push({ name, displayName: name, enabled: false, checked: true });
        }
    }

    if (pickWrap) {
        imageModulePicker = mountModulePickList(doc, pickWrap, {
            title: '选择要注入的模块快照',
            items,
            search: true,
            showEnabledButton: true,
            emptyText: '当前未配置任何模块（可直接调大上方注入楼层数补充前情）',
        });
        pickWrap.addEventListener('change', checkForChanges);
        pickWrap.addEventListener('click', (e) => {
            if (e.target.closest?.('[data-act]')) {
                setTimeout(checkForChanges, 0);
            }
        });
    }

    filterSel?.addEventListener('change', () => {
        if (pickWrap) pickWrap.style.display = filterSel.value === 'selected' ? '' : 'none';
    });

    mountGroupPickerInto(
        currentImageTask.prompt.promptGroupIds,
        (ids) => {
            currentImageTask.prompt.promptGroupIds = ids;
            refreshImageDefaultPromptSelects();
        },
        '未选择提示词组（留空则使用内置默认配图规划规则）',
    );
    refreshImageDefaultPromptSelects();
    bindImageTaskEnginePanel(doc, currentImageTask, { hasUnsavedChanges: hasAnyUnsavedChanges });
    bindCommonDetailEvents(detailEl, IMAGE_GEN_NAME);
}

function renderBuiltinVoicesDetail(detailEl) {
    const p = currentVoiceTask.prompt || {};
    const targetLang = p.targetLanguage || 'same';
    const filterMode = ['all', 'none', 'selected'].includes(p.moduleFilterMode) ? p.moduleFilterMode : 'all';

    detailEl.innerHTML = `
        <div class="settings-container module-detail-view">
            <div class="detail-tabs">
                <div class="sticky-title-group">
                    <button id="btn-back-to-list" class="mobile-only btn-back-icon" title="${escapeHtml(translate('ccore_title_back_to_list'))}">❮</button>
                    <span class="sticky-module-name">配音</span>
                </div>
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-regex' ? 'active' : ''}" data-target="gen-tab-regex">${escapeHtml(translate('ccore_gen_tab_general'))}</div>
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-voice-engine' ? 'active' : ''}" data-target="gen-tab-voice-engine">引擎</div>
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-async' ? 'active' : ''}" data-target="gen-tab-async">${escapeHtml(translate('ccore_gen_tab_async'))}</div>
            </div>
            <div id="gen-tab-regex" class="detail-tab-panel ${activeGenDetailTab === 'gen-tab-regex' ? 'active' : ''}">
                <div class="form-grid cc-form-section">
                    <div class="form-section-title cc-section-head">
                        <span>配音规划与声线库</span>
                        <button type="button" id="btn-open-voice-profiles" class="btn-secondary" style="width:auto;">前往多媒体工作台 · 角色库（声线）</button>
                    </div>
                    <div class="form-group">
                        <label for="gen-voice-target-lang">规划目标语种</label>
                        <select id="gen-voice-target-lang">
                            <option value="same" ${targetLang === 'same' ? 'selected' : ''}>与正文相同语种</option>
                            <option value="zh" ${targetLang === 'zh' ? 'selected' : ''}>中文 (zh)</option>
                            <option value="ja" ${targetLang === 'ja' ? 'selected' : ''}>日文 (ja，支持中译日)</option>
                            <option value="en" ${targetLang === 'en' ? 'selected' : ''}>英文 (en)</option>
                        </select>
                    </div>
                    <div class="form-group form-full-width">
                        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                            <input type="checkbox" id="gen-voice-include-narration" ${p.includeNarration ? 'checked' : ''}>
                            <span>包含关键旁白叙述（默认仅提取角色对话台词）</span>
                        </label>
                    </div>
                </div>

                <div class="form-grid cc-form-section">
                    <div class="form-section-title">${escapeHtml(translate('ccore_gen_title_wrappers'))}</div>
                    <div class="form-group form-full-width form-stacked">
                        <label for="gen-voice-prefix-prompt">${escapeHtml(translate('ccore_gen_label_prefix_prompt'))}</label>
                        <textarea id="gen-voice-prefix-prompt" rows="3" placeholder="${escapeHtml(translate('ccore_gen_prefix_prompt_ph'))}">${escapeHtml(p.prefixPrompt || '')}</textarea>
                    </div>
                    <div class="form-group form-full-width form-stacked">
                        <label for="gen-voice-suffix-prompt">${escapeHtml(translate('ccore_gen_label_suffix_prompt'))}</label>
                        <textarea id="gen-voice-suffix-prompt" rows="3" placeholder="${escapeHtml(translate('ccore_gen_suffix_prompt_ph'))}">${escapeHtml(p.suffixPrompt || '')}</textarea>
                    </div>
                </div>

                <div class="form-grid cc-form-section">
                    <div class="form-section-title cc-section-head">
                        <span>规划提示词组</span>
                        <span class="cc-section-head-actions">
                            <span class="variable-count" id="prompts-count"></span>
                            <button type="button" class="btn-secondary" id="btn-open-prompt-library">打开提示词库</button>
                        </span>
                    </div>
                    <div class="form-group form-full-width">
                        <div id="prompt-refs-container"></div>
                    </div>
                    <div class="form-group">
                        <label for="gen-voice-default-plan-prompt">配音规划默认提示词</label>
                        <select id="gen-voice-default-plan-prompt"></select>
                    </div>
                    <div class="form-group">
                        <label for="gen-voice-default-optimize-prompt">方案优化默认提示词</label>
                        <select id="gen-voice-default-optimize-prompt"></select>
                    </div>
                    <div class="form-group">
                        <label for="gen-voice-default-pronunciation-prompt">读音优化默认提示词</label>
                        <select id="gen-voice-default-pronunciation-prompt"></select>
                    </div>
                    <div class="form-group">
                        <label for="gen-voice-default-slot-edit-prompt">槽位修改默认提示词</label>
                        <select id="gen-voice-default-slot-edit-prompt"></select>
                    </div>
                </div>

                <div class="form-grid cc-form-section">
                    <div class="form-section-title">上下文与模块快照注入</div>
                    <div class="form-group">
                        <label for="gen-voice-recent-floors">注入正文楼层数</label>
                        <input type="number" id="gen-voice-recent-floors" min="0" max="20" step="1" value="${escapeHtml(String(p.recentFloors ?? 1))}" title="1=仅当前目标楼层，0=全部历史">
                    </div>
                    <div class="form-group">
                        <label for="gen-voice-module-filter-mode">模块快照注入</label>
                        <select id="gen-voice-module-filter-mode">
                            <option value="all" ${filterMode === 'all' ? 'selected' : ''}>全部模块（跟随常规配置）</option>
                            <option value="none" ${filterMode === 'none' ? 'selected' : ''}>不注入任何模块</option>
                            <option value="selected" ${filterMode === 'selected' ? 'selected' : ''}>仅注入指定模块</option>
                        </select>
                    </div>
                    <div class="form-group form-full-width">
                        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                            <input type="checkbox" id="gen-voice-suppress-module-prompt" ${p.suppressModulePrompt !== false ? 'checked' : ''}>
                            <span>规划期屏蔽模块写作规则（推荐）</span>
                        </label>
                    </div>
                    <div class="form-full-width" id="gen-voice-module-pick-wrap" style="display:${filterMode === 'selected' ? '' : 'none'};"></div>
                </div>
            </div>
            <div id="gen-tab-voice-engine" class="detail-tab-panel ${activeGenDetailTab === 'gen-tab-voice-engine' ? 'active' : ''}">
                ${buildVoiceTaskEngineHtml()}
            </div>
            <div id="gen-tab-async" class="detail-tab-panel ${activeGenDetailTab === 'gen-tab-async' ? 'active' : ''}"></div>
        </div>
    `;

    // 首次进入配音时自动创建并绑定默认「配音」提示词组（已播种或用户显式删除后不重复创建）
    promptStore.ready()
        .then(() => ensureDefaultVoicePromptGroup())
        .then((res) => {
            if (selectedGenId !== BUILTIN_VOICES_ID) return;
            const latestPrompt = configManager.getVoiceConfig()?.prompt;
            if (!hasAnyUnsavedChanges() && latestPrompt) {
                if (res?.seeded || (Array.isArray(latestPrompt.promptGroupIds) && latestPrompt.promptGroupIds.length > 0 && !(currentVoiceTask.prompt?.promptGroupIds || []).length)) {
                    currentVoiceTask.prompt.promptGroupIds = [...latestPrompt.promptGroupIds];
                }
                if (latestPrompt.planDefaultPromptId && !currentVoiceTask.prompt.planDefaultPromptId) {
                    currentVoiceTask.prompt.planDefaultPromptId = latestPrompt.planDefaultPromptId;
                }
                if (latestPrompt.optimizeDefaultPromptId && !currentVoiceTask.prompt.optimizeDefaultPromptId) {
                    currentVoiceTask.prompt.optimizeDefaultPromptId = latestPrompt.optimizeDefaultPromptId;
                }
                if (latestPrompt.pronunciationDefaultPromptId && !currentVoiceTask.prompt.pronunciationDefaultPromptId) {
                    currentVoiceTask.prompt.pronunciationDefaultPromptId = latestPrompt.pronunciationDefaultPromptId;
                }
                if (latestPrompt.slotEditDefaultPromptId && !currentVoiceTask.prompt.slotEditDefaultPromptId) {
                    currentVoiceTask.prompt.slotEditDefaultPromptId = latestPrompt.slotEditDefaultPromptId;
                }
                if (latestPrompt.defaultGroupSeeded) {
                    currentVoiceTask.prompt.defaultGroupSeeded = true;
                }
                savedVoiceTaskJson = JSON.stringify(currentVoiceTask);
                refreshPromptPickerForCurrentSelection();
            } else {
                refreshVoiceDefaultPromptSelect();
            }
        })
        .catch(() => { /* 忽略 */ });

    mountGroupPickerInto(
        currentVoiceTask.prompt.promptGroupIds,
        (ids) => {
            currentVoiceTask.prompt.promptGroupIds = ids;
            refreshVoiceDefaultPromptSelect();
        },
        '未选择提示词组（留空则使用内置默认配音规划规则）',
    );
    refreshVoiceDefaultPromptSelect();

    const filterSel = doc.getElementById('gen-voice-module-filter-mode');
    const pickWrap = doc.getElementById('gen-voice-module-pick-wrap');
    const modules = configManager.getModules(true) || [];
    const selectedSet = new Set(Array.isArray(p.selectedModules) ? p.selectedModules : []);
    const items = modules.map(m => ({
        name: m.name,
        displayName: m.displayName || m.name,
        enabled: m.enabled !== false,
        checked: selectedSet.has(m.name),
    }));
    for (const name of selectedSet) {
        if (!items.some(it => it.name === name)) {
            items.push({ name, displayName: name, enabled: false, checked: true });
        }
    }
    if (pickWrap) {
        voiceModulePicker = mountModulePickList(doc, pickWrap, {
            title: '选择要注入的模块快照',
            items,
            search: true,
            showEnabledButton: true,
            emptyText: '当前未配置任何模块',
        });
        pickWrap.addEventListener('change', checkForChanges);
        pickWrap.addEventListener('click', (e) => {
            if (e.target.closest?.('[data-act]')) {
                setTimeout(checkForChanges, 0);
            }
        });
    }
    filterSel?.addEventListener('change', () => {
        if (pickWrap) pickWrap.style.display = filterSel.value === 'selected' ? '' : 'none';
    });

    detailEl.querySelector('#btn-open-voice-profiles')?.addEventListener('click', () => {
        if (typeof window.ccoreOpenMediaStudio === 'function') {
            window.ccoreOpenMediaStudio('view-characters', { charTab: 'voice' });
        } else if (typeof window.ccoreOpenVoiceStudio === 'function') {
            window.ccoreOpenVoiceStudio();
        } else {
            showToast(doc, '请先保存开启配音并确认插件已初始化', 'info');
        }
    });

    bindVoiceTaskEnginePanel(doc, currentVoiceTask, {
        hasUnsavedChanges: hasAnyUnsavedChanges,
        onChange: checkForChanges,
    });
    bindCommonDetailEvents(detailEl, VOICE_GEN_NAME);
}

function renderBuiltinPhoneDetail(detailEl) {
    detailEl.innerHTML = `
        <div class="settings-container module-detail-view">
            <div class="detail-tabs">
                <div class="sticky-title-group">
                    <button id="btn-back-to-list" class="mobile-only btn-back-icon" title="${escapeHtml(translate('ccore_title_back_to_list'))}">❮</button>
                    <span class="sticky-module-name">小手机</span>
                </div>
                <div class="detail-tab-item active" data-target="gen-tab-phone">${escapeHtml(translate('ccore_gen_tab_general'))}</div>
            </div>
            <div id="gen-tab-phone" class="detail-tab-panel active">
                <div class="form-grid cc-form-section">
                    <div class="form-section-title">说明</div>
                    <div class="prompts-hint form-full-width">使用左侧任务列表中的开关启用或停用「小手机」（在 Cc 菜单中显示「手机模式」入口）。小手机依赖模块数据，目前会随插件总开关一并关闭。</div>
                </div>
            </div>
        </div>
    `;
    detailEl.querySelector('#btn-back-to-list')?.addEventListener('click', () => {
        doc.body.classList.remove('mobile-view-detail-module');
    });
}

function renderGeneratorDetail() {
    const detailEl = doc.getElementById('gen-detail');
    if (!detailEl) return;

    if (selectedGenId !== BUILTIN_IMAGES_ID && activeGenDetailTab === 'gen-tab-img-engine') {
        activeGenDetailTab = 'gen-tab-regex';
    }
    if (selectedGenId !== BUILTIN_VOICES_ID && activeGenDetailTab === 'gen-tab-voice-engine') {
        activeGenDetailTab = 'gen-tab-regex';
    }
    if (selectedGenId !== BUILTIN_MODULES_ID && activeGenDetailTab === 'gen-tab-mod-settings') {
        activeGenDetailTab = 'gen-tab-regex';
    }

    if (selectedGenId === BUILTIN_MODULES_ID) {
        imageModulePicker = null;
        customGenModulePicker = null;
        renderBuiltinModulesDetail(detailEl);
        return;
    }
    if (selectedGenId === BUILTIN_IMAGES_ID) {
        customGenModulePicker = null;
        renderBuiltinImagesDetail(detailEl);
        return;
    }
    if (selectedGenId === BUILTIN_VOICES_ID) {
        imageModulePicker = null;
        customGenModulePicker = null;
        renderBuiltinVoicesDetail(detailEl);
        return;
    }
    if (selectedGenId === BUILTIN_PHONE_ID) {
        imageModulePicker = null;
        customGenModulePicker = null;
        renderBuiltinPhoneDetail(detailEl);
        return;
    }

    imageModulePicker = null;
    customGenModulePicker = null;
    const gen = currentGenerators.find(g => g.id === selectedGenId);
    if (!gen) {
        detailEl.innerHTML = `<div style="text-align: center; margin-top: 50px; color: var(--text-muted);"><p>${escapeHtml(translate('ccore_gen_select_prompt'))}</p><p>${escapeHtml(translate('ccore_gen_or_create'))}</p></div>`;
        return;
    }

    const displayName = gen.displayName || gen.name || translate('ccore_gen_msg_new');
    const promptMode = (gen.promptMode === 'all' || gen.promptMode === 'select') ? 'all'
        : (gen.promptMode === 'fixed' ? 'fixed' : 'random');
    detailEl.innerHTML = `
        <div class="settings-container module-detail-view">
            <div class="detail-tabs">
                <div class="sticky-title-group">
                    <button id="btn-back-to-list" class="mobile-only btn-back-icon" title="${escapeHtml(translate('ccore_title_back_to_list'))}">❮</button>
                    <span class="sticky-module-name" title="${escapeHtml(displayName)}">${escapeHtml(displayName)}</span>
                    <button id="btn-delete-gen" class="btn-delete-small" title="${escapeHtml(translate('ccore_gen_title_delete'))}">🗑️</button>
                </div>
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-regex' ? 'active' : ''}" data-target="gen-tab-regex">${escapeHtml(translate('ccore_gen_tab_general'))}</div>
                <div class="detail-tab-item ${activeGenDetailTab === 'gen-tab-async' ? 'active' : ''}" data-target="gen-tab-async">${escapeHtml(translate('ccore_gen_tab_async'))}</div>
            </div>
            <div id="gen-tab-regex" class="detail-tab-panel ${activeGenDetailTab === 'gen-tab-regex' ? 'active' : ''}">
                <div class="form-grid cc-form-section">
                    <div class="form-section-title">${escapeHtml(translate('ccore_gen_title_basic'))}</div>

                    <div class="form-group">
                        <label>${escapeHtml(translate('ccore_gen_label_name'))}</label>
                        <input type="text" id="gen-name" value="${escapeHtml(gen.name || '')}" placeholder="side_scene">
                    </div>
                    <div class="form-group">
                        <label>${escapeHtml(translate('ccore_label_display_name'))}</label>
                        <input type="text" id="gen-display-name" value="${escapeHtml(gen.displayName || '')}" placeholder="${escapeHtml(translate('ccore_gen_msg_new'))}">
                    </div>
                </div>
                <div class="form-grid cc-form-section">
                    <div class="form-section-title">${escapeHtml(translate('ccore_gen_title_wrappers'))}</div>
                    <div class="form-group form-full-width form-stacked">
                        <label>${escapeHtml(translate('ccore_gen_label_prefix_prompt'))}</label>
                        <textarea id="gen-prefix-prompt" rows="3" placeholder="${escapeHtml(translate('ccore_gen_prefix_prompt_ph'))}">${escapeHtml(gen.prefixPrompt || '')}</textarea>
                    </div>
                    <div class="form-group form-full-width form-stacked">
                        <label>${escapeHtml(translate('ccore_gen_label_suffix_prompt'))}</label>
                        <textarea id="gen-suffix-prompt" rows="3" placeholder="${escapeHtml(translate('ccore_gen_suffix_prompt_ph'))}">${escapeHtml(gen.suffixPrompt || '')}</textarea>
                    </div>
                </div>
                <div class="form-grid cc-form-section">
                    <div class="form-section-title cc-section-head">
                        <span>${escapeHtml(translate('ccore_async_prompt_groups_title'))}</span>
                        <span class="cc-section-head-actions">
                            <span class="variable-count" id="prompts-count"></span>
                            <select id="gen-prompt-mode" class="cc-prompt-mode" title="${escapeHtml(translate('ccore_gen_label_prompt_mode'))}">
                                <option value="random" ${promptMode === 'random' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_option_random'))}</option>
                                <option value="all" ${promptMode === 'all' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_option_all'))}</option>
                                <option value="fixed" ${promptMode === 'fixed' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_option_fixed'))}</option>
                            </select>
                            <button type="button" class="btn-secondary" id="btn-open-prompt-library">打开提示词库</button>
                        </span>
                    </div>
                    <div class="form-group form-full-width">
                        <div id="prompt-refs-container"></div>
                    </div>
                </div>
                <div class="form-grid cc-form-section">
                    <div class="form-section-title">模块提示词与快照注入</div>
                    <div class="form-group">
                        <label for="gen-mod-ctx-mode">模块注入范围</label>
                        <select id="gen-mod-ctx-mode">
                            <option value="all" ${(gen.moduleContext?.moduleFilterMode || 'all') === 'all' ? 'selected' : ''}>全部启用模块（默认）</option>
                            <option value="selected" ${gen.moduleContext?.moduleFilterMode === 'selected' ? 'selected' : ''}>仅指定模块</option>
                            <option value="none" ${gen.moduleContext?.moduleFilterMode === 'none' ? 'selected' : ''}>不注入模块</option>
                        </select>
                    </div>
                    <div class="form-group" style="display:flex;flex-direction:column;justify-content:center;gap:6px;">
                        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;">
                            <input type="checkbox" id="gen-mod-ctx-suppress" ${gen.moduleContext?.suppressModulePrompt ? 'checked' : ''}>
                            <span>屏蔽模块写作规则（仅保留数据快照）</span>
                        </label>
                        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;">
                            <input type="checkbox" id="gen-mod-ctx-raw" ${gen.moduleContext?.injectInRaw ? 'checked' : ''}>
                            <span>Raw 模式自动前置注入所选模块</span>
                        </label>
                    </div>
                    <div class="form-group form-full-width" id="gen-mod-ctx-pick-wrap" style="display:${gen.moduleContext?.moduleFilterMode === 'selected' ? '' : 'none'};"></div>
                </div>
                <div class="form-grid cc-form-section">
                    <div class="form-section-title">${escapeHtml(translate('ccore_gen_title_filters'))}</div>
                    <div class="prompts-hint form-full-width">${escapeHtml(translate('ccore_gen_regex_hint'))}</div>
                    <div id="gen-filters-container" class="form-full-width"></div>
                    <div class="btn-add-prompt form-full-width" id="btn-add-filter">${escapeHtml(translate('ccore_gen_btn_add_filter'))}</div>
                </div>
            </div>
            <div id="gen-tab-async" class="detail-tab-panel ${activeGenDetailTab === 'gen-tab-async' ? 'active' : ''}"></div>
        </div>
    `;

    const modCtxModeSel = doc.getElementById('gen-mod-ctx-mode');
    const modCtxPickWrap = doc.getElementById('gen-mod-ctx-pick-wrap');
    if (modCtxPickWrap) {
        const allMods = configManager.getModules(true) || [];
        const selSet = new Set(Array.isArray(gen.moduleContext?.selectedModules) ? gen.moduleContext.selectedModules : []);
        const modItems = allMods.map(m => ({
            name: m.name,
            displayName: m.displayName || m.name,
            enabled: m.enabled !== false,
            checked: selSet.has(m.name),
        }));
        for (const n of selSet) {
            if (!modItems.some(it => it.name === n)) modItems.push({ name: n, displayName: n, enabled: false, checked: true });
        }
        customGenModulePicker = mountModulePickList(doc, modCtxPickWrap, {
            title: '选择要注入的模块',
            items: modItems,
            search: true,
            showEnabledButton: true,
            emptyText: '当前未配置任何模块',
        });
        modCtxPickWrap.addEventListener('change', checkForChanges);
        modCtxPickWrap.addEventListener('click', (e) => {
            if (e.target.closest?.('[data-act]')) setTimeout(checkForChanges, 0);
        });
    }
    modCtxModeSel?.addEventListener('change', () => {
        if (modCtxPickWrap) modCtxPickWrap.style.display = modCtxModeSel.value === 'selected' ? '' : 'none';
    });

    renderPromptRefs(gen);
    renderFilterList(gen);

    const modeEl = doc.getElementById('gen-prompt-mode');
    modeEl?.addEventListener('change', () => {
        collectCurrentDetail();
        renderPromptRefs(gen);
        checkForChanges();
    });

    doc.getElementById('btn-add-filter')?.addEventListener('click', addFilter);
    doc.getElementById('btn-delete-gen')?.addEventListener('click', () => deleteGenerator(gen.id));

    bindCommonDetailEvents(detailEl, getScopeKeyForCustomGen(gen));
}

function renderPromptRefs(gen) {
    mountGroupPickerInto(gen?.promptGroupIds || [], (ids) => {
        if (!gen) return;
        gen.promptGroupIds = ids;
        gen.promptIds = [];
    });
}

function renderFilterList(gen) {
    const container = doc.getElementById('gen-filters-container');
    if (!container) return;
    const filters = gen.filters || [];
    const filterKey = idx => `${gen.id}::${idx}`;
    if (filters.length === 0) {
        container.innerHTML = `<div class="empty-hint">${escapeHtml(translate('ccore_gen_no_filters'))}</div>`;
    } else {
        container.innerHTML = filters.map((f, index) => {
            const expanded = expandedFilters.has(filterKey(index));
            const title = (f.name || '').trim() || (f.pattern || '').trim() || translate('ccore_gen_filter_untitled');
            return `
            <div class="gen-filter-row" data-filter-idx="${index}" data-index="${index}">
                <div class="gen-filter-header">
                    <span class="drag-handle" draggable="true" title="${escapeHtml(translate('ccore_title_drag_sort'))}">⋮⋮</span>
                    <span class="gen-filter-caret">${expanded ? '▾' : '▸'}</span>
                    <span class="gen-filter-title">${escapeHtml(title)}</span>
                    <label class="toggle-switch" title="${escapeHtml(translate('ccore_gen_filter_enabled_title'))}">
                        <input type="checkbox" class="gen-filter-enabled-box" ${f.enabled === false ? '' : 'checked'}>
                        <span class="slider round"></span>
                    </label>
                    <button class="btn-secondary gen-filter-del" data-filter-idx="${index}">✕</button>
                </div>
                <div class="gen-filter-body" ${expanded ? '' : 'hidden'}>
                    <div class="gen-filter-fields">
                        <input type="text" class="gen-filter-name" value="${escapeHtml(f.name || '')}" placeholder="${escapeHtml(translate('ccore_gen_filter_name_ph'))}">
                        <select class="gen-filter-mode" data-filter-idx="${index}" title="${escapeHtml(translate('ccore_gen_filter_mode_title'))}">
                            <option value="filter" ${f.mode === 'style' ? '' : 'selected'}>${escapeHtml(translate('ccore_gen_filter_mode_filter'))}</option>
                            <option value="style" ${f.mode === 'style' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_filter_mode_style'))}</option>
                        </select>
                        <input type="text" class="gen-filter-pattern" value="${escapeHtml(f.pattern || '')}" placeholder="${escapeHtml(translate('ccore_gen_filter_pattern_ph'))}">
                        <input type="text" class="gen-filter-flags" value="${escapeHtml(f.flags || '')}" placeholder="${escapeHtml(translate('ccore_gen_filter_flags_ph'))}">
                    </div>
                    <textarea class="gen-filter-replacement" rows="2" placeholder="${escapeHtml(translate('ccore_gen_filter_replacement_ph'))}">${escapeHtml(f.replacement || '')}</textarea>
                </div>
            </div>
        `;
        }).join('');
    }

    container.querySelectorAll('.gen-filter-mode, .gen-filter-name, .gen-filter-pattern, .gen-filter-flags, .gen-filter-replacement, .gen-filter-enabled-box').forEach(el => {
        el.addEventListener('input', checkForChanges);
        el.addEventListener('change', checkForChanges);
    });

    container.querySelectorAll('.gen-filter-del').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const idx = parseInt(e.target.dataset.filterIdx, 10);
            deleteFilter(idx);
        });
    });

    container.querySelectorAll('.gen-filter-header').forEach(header => {
        header.addEventListener('click', (e) => {
            if (e.target.closest('.toggle-switch, .gen-filter-del, .drag-handle')) return;
            const row = header.closest('.gen-filter-row');
            const idx = parseInt(row?.dataset.filterIdx, 10);
            if (isNaN(idx)) return;
            const body = row.querySelector('.gen-filter-body');
            const caret = header.querySelector('.gen-filter-caret');
            const willExpand = body.hidden;
            body.hidden = !willExpand;
            if (caret) caret.textContent = willExpand ? '▾' : '▸';
            if (willExpand) expandedFilters.add(filterKey(idx));
            else expandedFilters.delete(filterKey(idx));
        });
    });

    container.querySelectorAll('.gen-filter-row').forEach(row => {
        const nameEl = row.querySelector('.gen-filter-name');
        const patternEl = row.querySelector('.gen-filter-pattern');
        const titleEl = row.querySelector('.gen-filter-title');
        const syncTitle = () => {
            if (!titleEl) return;
            titleEl.textContent = (nameEl?.value || '').trim()
                || (patternEl?.value || '').trim()
                || translate('ccore_gen_filter_untitled');
        };
        nameEl?.addEventListener('input', syncTitle);
        patternEl?.addEventListener('input', syncTitle);

        const handle = row.querySelector('.drag-handle');
        if (!handle) return;
        handle.addEventListener('dragstart', (e) => handleDragStart(e, row, 'filter', row));
        row.addEventListener('dragover', handleDragOver);
        row.addEventListener('dragenter', handleDragEnter);
        row.addEventListener('dragleave', handleDragLeave);
        row.addEventListener('drop', (e) => handleDrop(e, row, 'filter', gen.filters, () => {
            renderFilterList(gen);
            checkForChanges();
        }));
        row.addEventListener('dragend', (e) => handleDragEnd(e, doc));
    });
}

function syncSelectedListItem() {
    if (isBuiltinId(selectedGenId)) return;
    const gen = currentGenerators.find(g => g.id === selectedGenId);
    if (!gen) return;
    const item = doc.querySelector(`#gen-list .gen-list-item[data-gen-id="${gen.id}"]`);
    if (!item) return;
    const nameEl = item.querySelector('.gen-item-name');
    const idEl = item.querySelector('.gen-item-id');
    if (nameEl) nameEl.textContent = gen.displayName || gen.name || translate('ccore_gen_msg_new');
    if (idEl) idEl.textContent = `#${gen.name || ''}`;
}

function collectCurrentDetail() {
    if (!doc) return;
    if (selectedGenId === BUILTIN_MODULES_ID) {
        const runModeSel = doc.getElementById('gen-mod-run-mode');
        if (runModeSel) currentModuleAsync.enabled = runModeSel.value === 'async';
        const autoCb = doc.getElementById('gen-mod-auto-gen');
        const trigSel = doc.getElementById('gen-mod-auto-trigger');
        if (autoCb) currentModuleAsync.autoGenerateOnMessageEnd = autoCb.checked;
        if (trigSel) currentModuleAsync.autoGenerateTrigger = trigSel.value === 'tailCheck' ? 'tailCheck' : 'always';
        const btnSel = doc.getElementById('gen-mod-behavior-button-type');
        const hidEl = doc.getElementById('gen-mod-behavior-include-hidden');
        const sfEl = doc.getElementById('gen-mod-behavior-smart-fold');
        const sfaEl = doc.getElementById('gen-mod-behavior-smart-fold-all');
        const tgEl = doc.getElementById('gen-mod-behavior-tab-group');
        if (btnSel) currentModuleBehavior.buttonType = btnSel.value === 'floating' ? 'floating' : 'embedded';
        if (hidEl) currentModuleBehavior.includeHiddenMessages = Boolean(hidEl.checked);
        if (sfEl) currentModuleBehavior.smartFold = Boolean(sfEl.checked);
        if (sfaEl) currentModuleBehavior.smartFoldAll = Boolean(sfaEl.checked);
        if (tgEl) currentModuleBehavior.tabGroup = Boolean(tgEl.checked);
        return;
    }

    if (selectedGenId === BUILTIN_IMAGES_ID) {
        const p = currentImageTask.prompt = currentImageTask.prompt || {};
        const autoCb = doc.getElementById('gen-img-auto-gen');
        const trigSel = doc.getElementById('gen-img-auto-trigger');
        const floorsEl = doc.getElementById('gen-img-recent-floors');
        const modeEl = doc.getElementById('gen-img-module-filter-mode');
        const suppressEl = doc.getElementById('gen-img-suppress-module-prompt');
        const planDefEl = doc.getElementById('gen-img-default-plan-prompt');
        const prefixEl = doc.getElementById('gen-img-prefix-prompt');
        const suffixEl = doc.getElementById('gen-img-suffix-prompt');
        const charDefEl = doc.getElementById('gen-img-default-char-prompt');
        const outfitDefEl = doc.getElementById('gen-img-default-outfit-prompt');
        const slotEditDefEl = doc.getElementById('gen-img-default-slot-edit-prompt');
        if (autoCb) p.autoGenerateOnMessageEnd = autoCb.checked;
        if (trigSel) p.autoGenerateTrigger = trigSel.value === 'tailCheck' ? 'tailCheck' : 'always';
        if (prefixEl) p.prefixPrompt = prefixEl.value;
        if (suffixEl) p.suffixPrompt = suffixEl.value;
        if (planDefEl) p.planDefaultPromptId = String(planDefEl.value || '').trim();
        if (charDefEl) p.charAiPromptId = String(charDefEl.value || '').trim();
        if (outfitDefEl) p.outfitAiPromptId = String(outfitDefEl.value || '').trim();
        if (slotEditDefEl) p.slotEditDefaultPromptId = String(slotEditDefEl.value || '').trim();
        if (floorsEl) {
            const n = parseInt(floorsEl.value, 10);
            p.recentFloors = Number.isFinite(n) ? Math.max(0, Math.min(20, n)) : 1;
        }
        if (modeEl) {
            p.moduleFilterMode = ['none', 'selected', 'all'].includes(modeEl.value) ? modeEl.value : 'selected';
        }
        if (suppressEl) p.suppressModulePrompt = suppressEl.checked;
        if (p.moduleFilterMode === 'selected' && imageModulePicker) {
            p.selectedModules = imageModulePicker.getSelected();
        }
        collectImageTaskEngineFields(doc, currentImageTask);
        return;
    }

    if (selectedGenId === BUILTIN_VOICES_ID) {
        currentVoiceTask.prompt ||= {};
        const p = currentVoiceTask.prompt;
        const langEl = doc.getElementById('gen-voice-target-lang');
        if (langEl) p.targetLanguage = langEl.value;
        const planDefEl = doc.getElementById('gen-voice-default-plan-prompt');
        const prefixEl = doc.getElementById('gen-voice-prefix-prompt');
        const suffixEl = doc.getElementById('gen-voice-suffix-prompt');
        const optDefEl = doc.getElementById('gen-voice-default-optimize-prompt');
        const pronDefEl = doc.getElementById('gen-voice-default-pronunciation-prompt');
        const slotEditDefEl = doc.getElementById('gen-voice-default-slot-edit-prompt');
        if (prefixEl) p.prefixPrompt = prefixEl.value;
        if (suffixEl) p.suffixPrompt = suffixEl.value;
        if (planDefEl) p.planDefaultPromptId = String(planDefEl.value || '').trim();
        if (optDefEl) p.optimizeDefaultPromptId = String(optDefEl.value || '').trim();
        if (pronDefEl) p.pronunciationDefaultPromptId = String(pronDefEl.value || '').trim();
        if (slotEditDefEl) p.slotEditDefaultPromptId = String(slotEditDefEl.value || '').trim();
        const narrEl = doc.getElementById('gen-voice-include-narration');
        if (narrEl) p.includeNarration = Boolean(narrEl.checked);
        const recentEl = doc.getElementById('gen-voice-recent-floors');
        if (recentEl) {
            const n = Number(recentEl.value);
            p.recentFloors = Number.isFinite(n) ? Math.max(0, Math.min(20, Math.round(n))) : 1;
        }
        const filterEl = doc.getElementById('gen-voice-module-filter-mode');
        if (filterEl) p.moduleFilterMode = filterEl.value;
        const supEl = doc.getElementById('gen-voice-suppress-module-prompt');
        if (supEl) p.suppressModulePrompt = Boolean(supEl.checked);
        if (p.moduleFilterMode === 'selected' && voiceModulePicker) {
            p.selectedModules = voiceModulePicker.getSelected();
        }
        collectVoiceTaskEngineFields(doc, currentVoiceTask);
        return;
    }

    if (selectedGenId === BUILTIN_PHONE_ID) {
        return;
    }

    const gen = currentGenerators.find(g => g.id === selectedGenId);
    if (!gen) return;

    const oldScopeKey = getScopeKeyForCustomGen(gen);
    const nameEl = doc.getElementById('gen-name');
    const displayNameEl = doc.getElementById('gen-display-name');
    const promptModeEl = doc.getElementById('gen-prompt-mode');
    const prefixPromptEl = doc.getElementById('gen-prefix-prompt');
    const suffixPromptEl = doc.getElementById('gen-suffix-prompt');

    if (nameEl) gen.name = nameEl.value.trim();
    if (displayNameEl) gen.displayName = displayNameEl.value.trim();
    if (promptModeEl) gen.promptMode = promptModeEl.value;
    if (prefixPromptEl) gen.prefixPrompt = prefixPromptEl.value;
    if (suffixPromptEl) gen.suffixPrompt = suffixPromptEl.value;

    const modCtxModeEl = doc.getElementById('gen-mod-ctx-mode');
    const modCtxSuppressEl = doc.getElementById('gen-mod-ctx-suppress');
    const modCtxRawEl = doc.getElementById('gen-mod-ctx-raw');
    if (modCtxModeEl || modCtxSuppressEl || modCtxRawEl) {
        const prevMc = gen.moduleContext && typeof gen.moduleContext === 'object' ? gen.moduleContext : {};
        const nextMode = ['all', 'selected', 'none'].includes(modCtxModeEl?.value) ? modCtxModeEl.value : (prevMc.moduleFilterMode || 'all');
        gen.moduleContext = {
            moduleFilterMode: nextMode,
            selectedModules: (nextMode === 'selected' && customGenModulePicker)
                ? customGenModulePicker.getSelected()
                : (Array.isArray(prevMc.selectedModules) ? [...prevMc.selectedModules] : []),
            suppressModulePrompt: modCtxSuppressEl ? Boolean(modCtxSuppressEl.checked) : Boolean(prevMc.suppressModulePrompt),
            injectInRaw: modCtxRawEl ? Boolean(modCtxRawEl.checked) : Boolean(prevMc.injectInRaw),
        };
    }

    const newScopeKey = getScopeKeyForCustomGen(gen);
    if (oldScopeKey && newScopeKey && oldScopeKey !== newScopeKey && currentAsyncScopes[oldScopeKey]) {
        currentAsyncScopes[newScopeKey] = currentAsyncScopes[oldScopeKey];
        delete currentAsyncScopes[oldScopeKey];
    }

    const patternInputs = doc.querySelectorAll('.gen-filter-pattern');
    if (patternInputs.length > 0 || doc.getElementById('gen-filters-container')) {
        const modeSelects = doc.querySelectorAll('.gen-filter-mode');
        const nameInputs = doc.querySelectorAll('.gen-filter-name');
        const flagsInputs = doc.querySelectorAll('.gen-filter-flags');
        const replacementInputs = doc.querySelectorAll('.gen-filter-replacement');
        const enabledBoxes = doc.querySelectorAll('.gen-filter-enabled-box');
        gen.filters = [];
        for (let i = 0; i < patternInputs.length; i++) {
            const pattern = (patternInputs[i].value || '').trim();
            if (!pattern) continue;
            gen.filters.push({
                name: (nameInputs[i]?.value || '').trim(),
                pattern,
                flags: (flagsInputs[i]?.value || '').trim(),
                replacement: replacementInputs[i] ? replacementInputs[i].value : '',
                mode: modeSelects[i]?.value === 'style' ? 'style' : 'filter',
                enabled: enabledBoxes[i] ? !!enabledBoxes[i].checked : true,
            });
        }
    }
}

function addFilter() {
    const gen = currentGenerators.find(g => g.id === selectedGenId);
    if (!gen) return;
    collectCurrentDetail();
    gen.filters = gen.filters || [];
    gen.filters.push({ name: '', pattern: '', flags: '', replacement: '', mode: 'filter', enabled: true });
    expandedFilters.add(`${gen.id}::${gen.filters.length - 1}`);
    renderFilterList(gen);
    checkForChanges();
}

function deleteFilter(index) {
    const gen = currentGenerators.find(g => g.id === selectedGenId);
    if (!gen) return;
    collectCurrentDetail();
    if (!gen.filters) return;
    gen.filters.splice(index, 1);
    const prefix = `${gen.id}::`;
    [...expandedFilters].filter(k => k.startsWith(prefix)).forEach(k => {
        expandedFilters.delete(k);
        const i = Number(k.slice(prefix.length));
        if (i < index) expandedFilters.add(k);
        else if (i > index) expandedFilters.add(`${prefix}${i - 1}`);
    });
    renderFilterList(gen);
    checkForChanges();
}

function addGenerator() {
    collectCurrentDetail();

    const maxId = currentGenerators.reduce((max, g) => Math.max(max, g.id || 0), 0);
    const newGen = {
        id: maxId + 1,
        name: '',
        displayName: '',
        enabled: true,
        prompts: [],
        prefixPrompt: '',
        suffixPrompt: '',
        promptMode: 'random',
        activePromptId: '',
        promptGroupIds: [],
        promptIds: [],
        fixedPromptId: '',
        async: {},
        customStyles: '',
        multiContainerStyles: '',
        filters: [],
    };
    currentGenerators.push(newGen);
    selectedGenId = newGen.id;

    genSearchTerm = '';
    const searchInput = doc.getElementById('gen-search');
    if (searchInput) searchInput.value = '';

    renderGeneratorList();
    renderGeneratorDetail();
    checkForChanges();
}

async function deleteGenerator(genId) {
    if (isBuiltinId(genId)) return;
    const confirmed = await confirmWithDialog(doc, {
        title: translate('ccore_binding_delete'),
        message: translate('ccore_gen_confirm_delete'),
        confirmText: translate('ccore_btn_confirm'),
        cancelText: translate('ccore_btn_cancel'),
    });
    if (!confirmed) return;
    const target = currentGenerators.find(g => g.id === genId);
    if (target) {
        const key = getScopeKeyForCustomGen(target);
        if (key) delete currentAsyncScopes[key];
    }
    currentGenerators = currentGenerators.filter(g => g.id !== genId);
    selectedGenId = currentGenerators.length > 0 ? currentGenerators[0].id : BUILTIN_MODULES_ID;
    renderGeneratorList();
    renderGeneratorDetail();
    checkForChanges();
    doc.body.classList.remove('mobile-view-detail-module');
}

function buildBuiltinAndScopeSummaryHtml() {
    const sections = [];

    let oldMod = {};
    try { oldMod = JSON.parse(savedModuleAsyncJson || '{}'); } catch { oldMod = {}; }
    if (Boolean(savedModulesEnabled) !== Boolean(currentModulesEnabled) || JSON.stringify(oldMod) !== JSON.stringify(currentModuleAsync)) {
        const items = [];
        if (Boolean(savedModulesEnabled) !== Boolean(currentModulesEnabled)) {
            items.push(`模块系统总开关：${savedModulesEnabled ? '开启' : '关闭'} → ${currentModulesEnabled ? '开启' : '关闭'}`);
        }
        if (Boolean(oldMod.enabled) !== Boolean(currentModuleAsync.enabled)) {
            items.push(`运行模式：${oldMod.enabled ? '异步' : '同步'} → ${currentModuleAsync.enabled ? '异步' : '同步'}`);
        }
        if ((oldMod.autoGenerateOnMessageEnd !== false) !== (currentModuleAsync.autoGenerateOnMessageEnd !== false)) {
            items.push(`结尾自动生成：${currentModuleAsync.autoGenerateOnMessageEnd !== false ? '开启' : '关闭'}`);
        }
        if ((oldMod.autoGenerateTrigger || 'always') !== (currentModuleAsync.autoGenerateTrigger || 'always')) {
            items.push(`自动生成触发：${currentModuleAsync.autoGenerateTrigger || 'always'}`);
        }
        if (JSON.stringify(oldMod.promptGroupIds || []) !== JSON.stringify(currentModuleAsync.promptGroupIds || [])) {
            items.push(`提示词组：${(currentModuleAsync.promptGroupIds || []).length} 组`);
        }
        if (items.length) sections.push(`<h4>内置任务：模块 (modules)</h4><ul>${items.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul>`);
    }

    let oldModSettings = {};
    let oldModInject = {};
    try { oldModSettings = JSON.parse(savedModuleGlobalSettingsJson || '{}'); } catch { oldModSettings = {}; }
    try { oldModInject = JSON.parse(savedModuleInjectJson || '{}'); } catch { oldModInject = {}; }
    if (
        JSON.stringify(oldModSettings) !== JSON.stringify(currentModuleGlobalSettings)
        || JSON.stringify(oldModInject) !== JSON.stringify(currentModuleInject)
    ) {
        const modSetDiff = generateChangesSummary(
            [], [],
            oldModSettings, currentModuleGlobalSettings,
            null, null, null, null,
            null, null,
            oldModInject, currentModuleInject,
        );
        if (modSetDiff.hasChanges) {
            sections.push(modSetDiff.html);
        }
    }

    let oldBehavior = {};
    try { oldBehavior = JSON.parse(savedModuleBehaviorJson || '{}'); } catch { oldBehavior = {}; }
    if (JSON.stringify(oldBehavior) !== JSON.stringify(currentModuleBehavior)) {
        const items = [];
        if (oldBehavior.buttonType !== currentModuleBehavior.buttonType) {
            items.push(`按钮类型：${oldBehavior.buttonType === 'floating' ? '浮动按钮' : '嵌入按钮'} → ${currentModuleBehavior.buttonType === 'floating' ? '浮动按钮' : '嵌入按钮'}`);
        }
        if (Boolean(oldBehavior.includeHiddenMessages) !== Boolean(currentModuleBehavior.includeHiddenMessages)) {
            items.push(`包含隐藏消息模块：${currentModuleBehavior.includeHiddenMessages ? '开启' : '关闭'}`);
        }
        if (Boolean(oldBehavior.smartFold) !== Boolean(currentModuleBehavior.smartFold)) {
            items.push(`智能折叠：${currentModuleBehavior.smartFold ? '开启' : '关闭'}`);
        }
        if (Boolean(oldBehavior.smartFoldAll) !== Boolean(currentModuleBehavior.smartFoldAll)) {
            items.push(`接管正文内其它折叠块：${currentModuleBehavior.smartFoldAll ? '开启' : '关闭'}`);
        }
        if (Boolean(oldBehavior.tabGroup) !== Boolean(currentModuleBehavior.tabGroup)) {
            items.push(`页签运行时：${currentModuleBehavior.tabGroup ? '开启' : '关闭'}`);
        }
        if (items.length) sections.push(`<h4>模块行为</h4><ul>${items.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul>`);
    }

    let oldImg = {};
    try { oldImg = normalizeImageConfig(JSON.parse(savedImageTaskJson || '{}')); } catch { oldImg = normalizeImageConfig({}); }
    const newImg = normalizeImageConfig(currentImageTask);
    if (JSON.stringify(oldImg) !== JSON.stringify(newImg)) {
        const presetNameById = new Map();
        for (const pr of listAvailablePresets()) presetNameById.set(pr.id, pr.name);
        const promptGroupNameById = new Map();
        const promptNameById = new Map();
        for (const g of (promptStore.getTextPromptGroups() || [])) {
            promptGroupNameById.set(g.id, g.name);
            for (const pr of (g.prompts || [])) {
                if (pr?.id) promptNameById.set(pr.id, pr.label || pr.id);
            }
        }
        const imgDiff = generateImageConfigChangesSummary(oldImg, newImg, { presetNameById, promptGroupNameById, promptNameById });
        if (imgDiff.hasChanges) {
            sections.push(`<h4>内置任务：配图 (images)</h4>${imgDiff.html}`);
        }
    }

    if (JSON.stringify(currentVoiceTask) !== savedVoiceTaskJson) {
        let oldV = {};
        try { oldV = normalizeVoiceConfig(JSON.parse(savedVoiceTaskJson || '{}')); } catch { oldV = normalizeVoiceConfig({}); }
        const newV = normalizeVoiceConfig(currentVoiceTask);
        const changes = [];
        if (oldV.enabled !== newV.enabled) changes.push(`启用状态：${oldV.enabled ? '开启' : '关闭'} → ${newV.enabled ? '开启' : '关闭'}`);
        if (oldV.provider !== newV.provider) changes.push(`默认后端：${oldV.provider} → ${newV.provider}`);
        if (oldV.fish.mode !== newV.fish.mode) changes.push(`请求模式：${oldV.fish.mode} → ${newV.fish.mode}`);
        if (oldV.fish.endpoint !== newV.fish.endpoint) changes.push(`接口地址：${oldV.fish.endpoint} → ${newV.fish.endpoint}`);
        if (oldV.fish.apiKey !== newV.fish.apiKey) changes.push('API Key 已更新');
        if (oldV.fish.model !== newV.fish.model) changes.push(`模型：${oldV.fish.model} → ${newV.fish.model}`);
        if (oldV.fish.format !== newV.fish.format) changes.push(`输出格式：${oldV.fish.format} → ${newV.fish.format}`);
        if (oldV.fish.defaultReferenceId !== newV.fish.defaultReferenceId) changes.push('默认 reference_id 已更新');
        if (oldV.prompt.targetLanguage !== newV.prompt.targetLanguage) changes.push(`目标语种：${oldV.prompt.targetLanguage} → ${newV.prompt.targetLanguage}`);
        if (oldV.playback.autoSynthesizeOnPlan !== newV.playback.autoSynthesizeOnPlan) changes.push(`规划后自动合成：${newV.playback.autoSynthesizeOnPlan ? '开启' : '关闭'}`);
        if (changes.length === 0) changes.push('配音参数或提示词已更新');
        sections.push(`<h4>内置任务：配音 (${VOICE_GEN_NAME})</h4><ul>${changes.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul>`);
    }

    if (Boolean(currentPhoneEnabled) !== Boolean(savedPhoneEnabled)) {
        sections.push(`<h4>内置任务：小手机 (phone)</h4><ul><li>启用状态：${savedPhoneEnabled ? '开启' : '关闭'} → ${currentPhoneEnabled ? '开启' : '关闭'}</li></ul>`);
    }

    let oldScopes = {};
    try { oldScopes = JSON.parse(savedAsyncScopesJson || '{}'); } catch { oldScopes = {}; }
    const newScopes = getCleanScopesForCompare();
    if (JSON.stringify(oldScopes) !== JSON.stringify(newScopes)) {
        const allKeys = new Set([...Object.keys(oldScopes), ...Object.keys(newScopes)]);
        const items = [];
        for (const k of allKeys) {
            if (JSON.stringify(oldScopes[k] || null) === JSON.stringify(newScopes[k] || null)) continue;
            const ov = getScopeOverriddenGroups(newScopes[k]);
            items.push(`<code>${escapeHtml(k)}</code>：${ov.length ? `覆写 [${ov.join(', ')}]` : '恢复全部跟随全局'}`);
        }
        if (items.length) sections.push(`<h4>任务按项异步覆写</h4><ul>${items.map(x => `<li>${x}</li>`).join('')}</ul>`);
    }

    return sections.join('');
}

function onSaveClick() {
    collectCurrentDetail();

    const errors = validateGenerators();
    const imgValidation = validateImageConfig(normalizeImageConfig(currentImageTask));
    if (!imgValidation.isValid) {
        errors.push(...imgValidation.errors.map(e => `配图: ${e}`));
    }
    const voiceValidation = validateVoiceConfig(normalizeVoiceConfig(currentVoiceTask));
    if (!voiceValidation.isValid) {
        errors.push(...voiceValidation.errors.map(e => `配音: ${e}`));
    }
    if (errors.length > 0) {
        showToast(doc, translate('ccore_gen_error_save_failed') + '\n' + errors.join('\n'), 'error');
        return false;
    }

    let oldGens = [];
    try { oldGens = JSON.parse(savedGeneratorsJson || '[]'); } catch { oldGens = []; }
    const genSummary = generateGeneratorChangesSummary(oldGens, currentGenerators);
    const extraHtml = buildBuiltinAndScopeSummaryHtml();

    if (!genSummary.hasChanges && !extraHtml) {
        showSavedFeedback();
        return true;
    }

    const html = `${genSummary.hasChanges ? genSummary.html : ''}${extraHtml}`;
    const dlg = new IframeDialog(doc);
    dlg.open({
        title: translate('ccore_title_confirm_save'),
        content: html,
        buttons: [
            {
                text: translate('ccore_btn_undo_changes'),
                className: 'btn-secondary',
                align: 'left',
                onClick: (dialog) => {
                    dialog.close();
                    revertGenerators();
                },
            },
            { text: translate('ccore_btn_cancel'), className: 'btn-secondary', onClick: (dialog) => dialog.close() },
            {
                text: translate('ccore_btn_confirm_save'),
                className: 'btn-primary',
                onClick: () => {
                    dlg.close();
                    doSaveGenerators();
                },
            },
        ],
    });
    return true;
}

function revertGenerators() {
    try { currentGenerators = JSON.parse(savedGeneratorsJson || '[]'); } catch { currentGenerators = []; }
    currentModulesEnabled = Boolean(savedModulesEnabled);
    try { currentModuleAsync = JSON.parse(savedModuleAsyncJson || '{}'); } catch { currentModuleAsync = {}; }
    try { currentModuleGlobalSettings = JSON.parse(savedModuleGlobalSettingsJson || '{}'); } catch { currentModuleGlobalSettings = JSON.parse(JSON.stringify(configManager.getGlobalSettings())); }
    try { currentModuleInject = JSON.parse(savedModuleInjectJson || '{}'); } catch { currentModuleInject = JSON.parse(JSON.stringify(configManager.getMacroInjectConfig())); }
    try { currentModuleBehavior = JSON.parse(savedModuleBehaviorJson || '{}'); } catch { currentModuleBehavior = loadModuleBehaviorDraft(); }
    try { currentImageTask = JSON.parse(savedImageTaskJson || '{}'); } catch { currentImageTask = loadImageTaskDraft(); }
    try { currentVoiceTask = JSON.parse(savedVoiceTaskJson || '{}'); } catch { currentVoiceTask = loadVoiceTaskDraft(); }
    currentPhoneEnabled = Boolean(savedPhoneEnabled);
    try { currentAsyncScopes = JSON.parse(savedAsyncScopesJson || '{}'); } catch { currentAsyncScopes = {}; }

    if (!isBuiltinId(selectedGenId) && !currentGenerators.some(g => g.id === selectedGenId)) {
        selectedGenId = currentGenerators.length > 0 ? currentGenerators[0].id : BUILTIN_MODULES_ID;
    }
    renderGeneratorList();
    renderGeneratorDetail();
    checkForChanges();
    showToast(translate('ccore_gen_msg_reverted'), 'info');
}

function validateGenerators() {
    const errors = [];
    const names = new Set();
    currentGenerators.forEach((gen, index) => {
        const prefix = translate('ccore_gen_error_prefix').replace('{n}', index + 1);
        if (!gen.name) {
            errors.push(`${prefix}: ${translate('ccore_gen_error_name_empty')}`);
        } else if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(gen.name)) {
            errors.push(`${prefix}: "${gen.name}" ${translate('ccore_gen_error_name_format')}`);
        } else if (isSpecialGenerator(gen.name) || isReservedGeneratorName(gen.name)) {
            errors.push(`${prefix}: "${gen.name}" ${translate('ccore_gen_error_name_reserved') || '为系统保留名称，不能用作生成内容标识'}`);
        } else if (names.has(gen.name)) {
            errors.push(`${prefix}: "${gen.name}" ${translate('ccore_gen_error_name_duplicate')}`);
        } else {
            names.add(gen.name);
        }
        if (!gen.displayName) {
            errors.push(`${prefix}: ${translate('ccore_gen_error_display_name_empty')}`);
        }
    });
    return errors;
}

function doSaveGenerators() {
    collectCurrentDetail();
    _isSavingSelf = true;
    try {
        const gensChanged = JSON.stringify(currentGenerators) !== savedGeneratorsJson;
        const modEnabledChanged = Boolean(currentModulesEnabled) !== Boolean(savedModulesEnabled);
        const modAsyncChanged = JSON.stringify(currentModuleAsync) !== savedModuleAsyncJson;
        const modSettingsChanged = JSON.stringify(currentModuleGlobalSettings) !== savedModuleGlobalSettingsJson;
        const modInjectChanged = JSON.stringify(currentModuleInject) !== savedModuleInjectJson;
        const modAnyChanged = modEnabledChanged || modAsyncChanged || modSettingsChanged || modInjectChanged;

        let oldBehavior = {};
        try { oldBehavior = JSON.parse(savedModuleBehaviorJson || '{}'); } catch { oldBehavior = {}; }
        const behaviorChanged = JSON.stringify(oldBehavior) !== JSON.stringify(currentModuleBehavior);

        const imgChanged = JSON.stringify(currentImageTask) !== savedImageTaskJson;
        const voiceChanged = JSON.stringify(currentVoiceTask) !== savedVoiceTaskJson;
        const phoneChanged = Boolean(currentPhoneEnabled) !== Boolean(savedPhoneEnabled);
        const cleanScopes = getCleanScopesForCompare();
        const scopesChanged = JSON.stringify(cleanScopes) !== savedAsyncScopesJson;

        configManager.withBatchedSave(() => {
            // 1. 自定义生成器配置
            if (gensChanged) {
                const config = configManager.getGeneratorConfig();
                config.generators = currentGenerators;
                configManager.setGeneratorConfig(config);
                configManager.saveGeneratorConfigNow();
            }

            // 2. 内置模块任务配置（总开关 / 运行模式 / autoGenerate / promptGroupIds / 全局设置 / 宏注入）
            if (modAnyChanged) {
                if (modEnabledChanged) {
                    configManager.setModulesEnabled(currentModulesEnabled);
                }
                if (modAsyncChanged) {
                    configManager.setModuleAsyncConfig(currentModuleAsync);
                }
                if (modSettingsChanged) {
                    configManager.setGlobalSettings(currentModuleGlobalSettings);
                }
                if (modInjectChanged) {
                    configManager.setMacroInjectConfig(currentModuleInject);
                }
                configManager.saveModuleConfigNow();
            }

            // 2.5 模块行为（按钮类型 / 隐藏消息 / 智能折叠 / 页签运行时）
            if (behaviorChanged) {
                const extCfg = configManager.getExtensionConfig() || {};
                extCfg.module ||= {};
                extCfg.module.buttonType = currentModuleBehavior.buttonType === 'floating' ? 'floating' : 'embedded';
                extCfg.module.includeHiddenMessages = {
                    ...(extCfg.module.includeHiddenMessages || {}),
                    enabled: Boolean(currentModuleBehavior.includeHiddenMessages),
                };
                extCfg.stFeatureEnhance ||= {};
                extCfg.stFeatureEnhance.smartFold = {
                    ...(extCfg.stFeatureEnhance.smartFold || {}),
                    enabled: Boolean(currentModuleBehavior.smartFold),
                    includeOtherDetails: Boolean(currentModuleBehavior.smartFoldAll),
                };
                extCfg.stFeatureEnhance.tabGroup = {
                    ...(extCfg.stFeatureEnhance.tabGroup || {}),
                    enabled: Boolean(currentModuleBehavior.tabGroup),
                };
                configManager.setExtensionConfig(extCfg);
            }

            // 3. 内置配图任务完整配置（保留工作台设定的 defaultPresetId 与既有 profiles）
            if (imgChanged) {
                const latestImg = normalizeImageConfig(configManager.getImageConfig());
                const mergedImg = normalizeImageConfig({
                    ...latestImg,
                    ...currentImageTask,
                    enabled: Boolean(currentImageTask.enabled),
                    nai: {
                        ...(latestImg.nai || {}),
                        ...(currentImageTask.nai || {}),
                        defaultPresetId: String(latestImg.nai?.defaultPresetId || '').trim(),
                        profiles: Array.isArray(latestImg.nai?.profiles) ? latestImg.nai.profiles.map(p => ({ ...p })) : [],
                    },
                    prompt: {
                        ...(latestImg.prompt || {}),
                        ...(currentImageTask.prompt || {}),
                    },
                    display: {
                        ...(latestImg.display || {}),
                        ...(currentImageTask.display || {}),
                    },
                });
                configManager.setImageConfig(mergedImg);
                currentImageTask = normalizeImageConfig(configManager.getImageConfig());
            }

            // 3.4 配音完整配置（保留既有 fish.profiles）
            if (voiceChanged) {
                const latestVoice = normalizeVoiceConfig(configManager.getVoiceConfig());
                const mergedVoice = normalizeVoiceConfig({
                    ...latestVoice,
                    ...currentVoiceTask,
                    enabled: Boolean(currentVoiceTask.enabled),
                    fish: {
                        ...(latestVoice.fish || {}),
                        ...(currentVoiceTask.fish || {}),
                        profiles: Array.isArray(latestVoice.fish?.profiles) ? latestVoice.fish.profiles.map(p => ({ ...p })) : [],
                    },
                    gptsovits: {
                        ...(latestVoice.gptsovits || {}),
                        ...(currentVoiceTask.gptsovits || {}),
                    },
                    prompt: {
                        ...(latestVoice.prompt || {}),
                        ...(currentVoiceTask.prompt || {}),
                    },
                    playback: {
                        ...(latestVoice.playback || {}),
                        ...(currentVoiceTask.playback || {}),
                    },
                });
                configManager.setVoiceConfig(mergedVoice);
                currentVoiceTask = normalizeVoiceConfig(configManager.getVoiceConfig());
            }

            // 3.5 小手机开关
            if (phoneChanged) {
                configManager.setPhoneModeEnabled(Boolean(currentPhoneEnabled));
            }

            // 4. 统一写入 async_config.scopes
            if (scopesChanged) {
                const latestGlobalAsync = configManager.getGlobalAsyncConfig();
                configManager.setGlobalAsyncConfig({
                    ...latestGlobalAsync,
                    scopes: cleanScopes,
                });
                currentAsyncScopes = JSON.parse(JSON.stringify(cleanScopes));
            }
        });

        // 轻量立即通知，重 DOM 刷新异步让出主线程确保保存按钮与 toast 即时反馈
        if (modEnabledChanged) {
            try { syncMacroInjection(); } catch (err) { errorLog('[GeneratorSettings] 同步宏注入失败:', err); }
            try { registerContinuityRegexPattern(); } catch (err) { errorLog('[GeneratorSettings] 同步正则失败:', err); }
            try { applyWorldBookDetach(currentModuleInject.injectMode === 'extension' || !currentModulesEnabled); } catch (err) { errorLog('[GeneratorSettings] 同步世界书失败:', err); }
            if (!currentModulesEnabled) {
                try { removeUIfromContextBottom(); } catch { /* 忽略 */ }
                try { closeContextBottomModal(); } catch { /* 忽略 */ }
            }
            try { window.dispatchEvent(new CustomEvent('ccore-modules-enabled-changed')); } catch { /* 忽略 */ }
        }
        if (behaviorChanged) {
            if (oldBehavior.buttonType !== currentModuleBehavior.buttonType) {
                try { window.dispatchEvent(new CustomEvent('ccore-button-type-changed')); } catch { /* 忽略 */ }
            }
            if (Boolean(oldBehavior.smartFold) !== Boolean(currentModuleBehavior.smartFold)) {
                try { setSmartFoldEnabled(Boolean(currentModuleBehavior.smartFold)); } catch { /* 忽略 */ }
            }
            if (Boolean(oldBehavior.smartFoldAll) !== Boolean(currentModuleBehavior.smartFoldAll)) {
                try { setSmartFoldAllDetails(Boolean(currentModuleBehavior.smartFoldAll)); } catch { /* 忽略 */ }
            }
            if (Boolean(oldBehavior.tabGroup) !== Boolean(currentModuleBehavior.tabGroup)) {
                try { setTabGroupEnabled(Boolean(currentModuleBehavior.tabGroup)); } catch { /* 忽略 */ }
            }
        }
        if (phoneChanged) {
            try { window.dispatchEvent(new CustomEvent('ccore-phone-mode-changed')); } catch { /* 忽略 */ }
        }

        const needModuleRefresh = (modEnabledChanged && currentModulesEnabled) || (!modEnabledChanged && modSettingsChanged);
        const needCacheForce = behaviorChanged && (Boolean(oldBehavior.includeHiddenMessages) !== Boolean(currentModuleBehavior.includeHiddenMessages));
        const needAiBtnRefresh = gensChanged || modEnabledChanged || modAsyncChanged || imgChanged;

        updateSavedSnapshots();
        checkForChanges();
        showSavedFeedback();

        if (needModuleRefresh || needCacheForce || needAiBtnRefresh) {
            setTimeout(() => {
                if (needCacheForce) {
                    try { moduleCacheManager.updateModuleCacheForce(); } catch (err) { errorLog('[GeneratorSettings] 刷新模块缓存失败:', err); }
                }
                if (needModuleRefresh) {
                    try { refreshOnModuleConfigChange(); } catch (err) { errorLog('[GeneratorSettings] 模块配置变化刷新失败:', err); }
                }
                if (needAiBtnRefresh) {
                    try { window.parent?.ccoreRefreshAiButtons?.(); } catch { /* 忽略 */ }
                }
            }, 0);
        }
        infoLog('[GeneratorSettings] 生成任务配置保存成功，自定义任务共', currentGenerators.length, '个');
    } catch (err) {
        errorLog('[GeneratorSettings] 保存失败:', err);
        showToast(translate('ccore_gen_error_save_failed') + ': ' + err.message, 'error');
    } finally {
        _isSavingSelf = false;
    }
}

function showSavedFeedback() {
    const btn = doc.getElementById('header-gen-save-btn');
    if (!btn) return;
    btn.textContent = translate('ccore_msg_saved');
    btn.classList.add('saved');
    setTimeout(() => {
        btn.textContent = translate('ccore_btn_save');
        btn.classList.remove('saved');
        checkForChanges();
    }, 1000);
}

function escapeHtml(text) {
    if (text === undefined || text === null) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
