// src/features/image-studio/ImageStudio.js
// 文生图工作台 · 编辑器（画风预设切换 · 图片管理 · 生图设置）
// 运行在父窗口上下文，操作 iframe 的 document（与 module-editor / generator-editor 一致）。
// 预设本质 = 智绘姬 yushe 关联锚点（name）+ 自建标签；
// 提示词与预览图不在此存储，实时读智绘姬（yushe[name] / previewImageId）。

import configManager from '../../singleton/configManager.js';
import { errorLog, debugLog } from '../../utils/logger.js';
import { translate } from '../../../../../../i18n.js';
import { normalizeNaiPresetConfig } from '../../config/naiPresetConfigTemplate.js';
// ST 的 extension_settings / saveSettings / getRequestHeaders 都是 ES module 顶层导出，
// 不挂在 window 上，必须 import 直读（曾误用 window.extension_settings 导致读不到数据）。
import { extension_settings } from '../../../../../../extensions.js';
// ⚠️ script.js 位于 public/ 根（public/script.js），不在 public/scripts/，
// 从 src/features/xxx/ 需要 7 层；extensions.js / i18n.js 在 public/scripts/ 只需 6 层。
import { saveSettings, getRequestHeaders } from '../../../../../../../script.js';
import { handleTagExport, handleTagImport } from './TagImportExport.js';
import { initSortControl } from './SortControl.js';
import { showToast } from '../../shared/Toast.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { initImageInspect } from './ImageInspect.js';
import { getTheme, getNextTheme, applyTheme, saveTheme } from '../../shared/themeScheme.js';
import { initImageManager, renderImageManagerOnDemand, syncImageManager } from './ImageManager.js';
import { initImageFavorites, refreshImageFavorites } from './ImageFavorites.js';
import { initReadMode, refreshReadMode } from './ReadMode.js';
import { initImageCharacters, refreshImageCharacters, setImageCharacterDetailTab } from './ImageCharacters.js';
import { initImageOutfits, refreshImageOutfits } from './ImageOutfits.js';
import { initVoiceManager, refreshVoiceManager } from './VoiceManager.js';
import voiceIndexStore from '../../singleton/voiceIndexStore.js';
import { deleteAudio, listAudioFilesOnDisk } from '../../shared/audioBridge.js';
import { openChatu8CharacterImporter } from './Chatu8CharacterImporter.js';
import { openChatu8OutfitImporter } from './Chatu8OutfitImporter.js';
import { openChatu8PresetImporter } from './Chatu8PresetImporter.js';
import { openChatu8ChatMigrator, fetchHistoryChatWithMeta, saveHistoryChatWithMeta } from './Chatu8ChatMigrator.js';
import externalChatStore from '../../singleton/externalChatStore.js';
import { openChatu8DuplicateCleaner } from './Chatu8DuplicateCleaner.js';
import { openChatu8RemainingArchiver } from './Chatu8RemainingArchiver.js';
import { openChatu8PromptRemapper } from './Chatu8PromptRemapper.js';
import { openMediaIndexRebuilder } from './MediaIndexRebuilder.js';
import { openVoiceRefIdBackfillDialog, openImagePresetBackfillDialog } from './MediaMetadataBackfillDialogs.js';
import { openOutfitTryOnMapper } from './OutfitTryOnMapper.js';
import { upgradeChatImagePlansTagCore } from '../../services/image/imagePlanParser.js';
import {
    listRealCharacters,
    fetchChatListForCharacter,
    getCurrentChatInfo,
} from '../../core/foreignChatData.js';
import {
    hasChatu8MediaSource,
    getMediaSource,
    setMediaSource,
} from './mediaSourceState.js';
import { openImagePresetEditDialog } from '../../shared/ImagePresetEditorDialog.js';
import {
    ready as promptLibraryReady,
    PROMPT_LIBRARY_EVENT,
    getPromptLibrary,
    getImagePromptGroups,
    isImagePromptGroup,
    getImageTagCatalog,
    findPromptInLibrary,
    createLibraryPromptId,
    mutatePromptLibrary,
    savePromptLibraryNow,
} from '../../singleton/promptLibraryStore.js';
import { ensureDefaultImagePresetGroup } from '../../services/promptLibraryService.js';
import {
    DEFAULT_IMAGE_PRESET_GROUP_NAME,
    flattenLibraryImagePresets,
    normalizeImagePresetPrompt,
} from '../../services/image/imagePresetCore.js';
import {
    uploadPresetPreviewToCcore,
    resolvePresetPreviewSrc,
    cleanupOrphanPresetPreviews,
} from '../../services/image/imagePresetPreview.js';

let doc = null;
let presets = [];          // 当前预设列表（configManager.getNaiPresets() 的副本）
let tagLib = [];           // 独立标签库（configManager.getNaiTags() 的副本，可无关联预设存在）
let editorSession = 0;     // 编辑弹层会话标记，防止异步预览回调覆盖后续操作
let pendingImagePayload = null;  // 待保存的预览图 payload（拖图仅本地预览，点保存才上传）
let pendingRemoveImage = false;  // 是否要在保存时移除当前预览图
let lastParsed = null;     // 最近一次解析结果 { positive, negative, thumb, source, file }
let addPendingPayload = null; // 添加弹层中待上传的预览图 payload（覆盖解析图）
let activeTags = [];       // 当前多选标签筛选（空数组 = 全部）
let favOnly = false;       // 是否仅看收藏（独立维度，不与标签叠加）
let searchTerm = '';       // 当前搜索词
// 卡片排序方式：nameAsc/nameDesc/createdDesc/createdAsc/updatedDesc/updatedAsc
// 持久化到 localStorage，刷新页面后仍记住（keepAlive 抽屉不重建，整页刷新才重建）
const SORT_MODE_KEY = 'st_continuity_nai_sort_mode';
function loadSortMode() {
    try {
        const v = localStorage.getItem(SORT_MODE_KEY);
        const valid = ['nameAsc', 'nameDesc', 'createdDesc', 'createdAsc', 'updatedDesc', 'updatedAsc'];
        if (v && valid.includes(v)) return v;
    } catch (e) { /* iframe localStorage 不可用时退回默认 */ }
    return 'nameAsc';
}
let sortMode = loadSortMode();
let editingId = null;      // 正在编辑的预设 id（null = 新建/按 name 首次建）
let editingName = null;    // 编辑时的预设名（纯智绘姬预设首次建标签时用）
let editingTags = [];       // 编辑弹层内当前标签（芯片编辑器工作副本）

const PRESET_SOURCE_KEY = 'st_continuity_preset_source';
function hasChatu8PresetSource() {
    try {
        const chatu8 = extension_settings?.[CHATU8_SETTINGS_KEY];
        const hasYushe = Boolean(chatu8?.yushe && Object.keys(chatu8.yushe).length > 0);
        return hasYushe || Boolean(configManager.isChatu8LauncherEnabled?.());
    } catch {
        return false;
    }
}
function loadPresetSource() {
    try {
        const v = localStorage.getItem(PRESET_SOURCE_KEY);
        if (v === 'chatu8' && hasChatu8PresetSource()) return 'chatu8';
    } catch { /* 忽略 */ }
    return 'library';
}
let presetSource = 'library';
let activeGroupId = '';
let eventsWired = false;

/**
 * 初始化智绘姬NAI预设切换编辑器
 * 由 EntryButton 在 iframe onLoad 回调中调用。
 * @param {Document} iframeDocument Iframe 的文档对象
 */
export function initImageStudio(iframeDocument) {
    presetSource = loadPresetSource();
    wirePresetSourceSyncEvents();
    promptLibraryReady().then(() => { if (presetSource === 'library') renderAll(); });
    doc = iframeDocument;
    presets = configManager.getNaiPresets().map(p => ({ ...p }));
    tagLib = configManager.getNaiTags().map(t => ({ ...t }));

    applyI18nToStaticElements();
    bindThemeToggle();
    bindNavTabs();
    bindStaticControls();
    bindToolbox();
    initImageInspect(doc, onParsed);
    bindAddFromInspect();
    initImageManager(doc);
    initImageFavorites(doc);
    initReadMode(doc);
    initImageCharacters(doc);
    initImageOutfits(doc);
    initVoiceManager(doc);
    // 跨 tab 联动：图片管理红心切换 → 刷新收藏 tab；收藏 tab 取消 → 刷新图片管理红心
    window.__refreshImageFavTab = () => refreshImageFavorites(doc);
    window.__refreshImageManagerFavs = () => {
        try { renderImageManagerOnDemand(doc); } catch (e) { /* 图片管理未初始化则忽略 */ }
    };
    // 阅读模式刷新（lightbox「设为当前」后需重渲高亮）
    window.__refreshReadMode = () => { try { refreshReadMode(); } catch (e) { /* 忽略 */ } };
    renderAll();
}

/**
 * 每次打开抽屉时重新读取主题（keepAlive 模式下 onLoad 只跑一次，
 * 重开抽屉不会重新初始化，因此需在显示时补取一次 localStorage 主题）。
 * @param {Document} iframeDocument Iframe 的文档对象
 */
export function syncNaiTheme(iframeDocument) {
    if (!iframeDocument) return;
    applyTheme(iframeDocument, getTheme());
}

/**
 * 每次打开抽屉时从智绘姬数据层重新同步：
 * keepAlive 模式下 onLoad 只跑一次，重开抽屉不会重新初始化，
 * 但用户在智绘姬侧改了当前预设 / 增删预设后，本页需要反映最新状态。
 * 重读本地配置（presets/tagLib 可能也被其它入口改动），并强制 renderAll
 * （renderAll → mergePresetViews 实时读智绘姬 yushe，因此当前预设与列表都会刷新）。
 * @param {Document} iframeDocument Iframe 的文档对象
 */
export function syncNaiPresetData(iframeDocument) {
    presetSource = loadPresetSource();
    if (!iframeDocument) return;
    doc = iframeDocument;
    try {
        presets = configManager.getNaiPresets().map(p => ({ ...p }));
        tagLib = configManager.getNaiTags().map(t => ({ ...t }));
        // 打开时把本地预设 name 与智绘姬 yushe key 对齐（自愈失联：智绘姬侧改名导致本地指向旧名）
        if (hasChatu8PresetSource()) reconcilePresetNamesWithChatu8();
        // 打开时把智绘姬侧存在但本地无记录的预设自动纳入配置（含创建/更新日期）
        if (hasChatu8PresetSource()) ensureAllChatu8PresetsInConfig();
    } catch (e) {
        errorLog('[智绘姬NAI预设切换] 打开时重读配置失败:', e);
    }
    renderAll();
    applyNavVisibility();
    promptLibraryReady().then(() => { if (presetSource === 'library') renderAll(); });
    try { refreshImageCharacters(doc); } catch (e) { /* 忽略 */ }
    try { refreshImageOutfits(doc); } catch (e) { /* 忽略 */ }
    try {
        const active = doc.querySelector('.content-area .view-section.active');
        if (active?.id === 'view-voice-manager') refreshVoiceManager();
    } catch (e) { /* 忽略 */ }
    // 若抽屉上次停在「图片管理」tab（keepAlive 保持激活状态），打开抽屉时也要刷新一次，
    // 否则用户需手动再点一次 tab 才看到新图。refreshImageManagerIfActive 内部会判定
    // 当前激活 tab 不是 view-vibe 就直接跳过——非图片 tab 仍不渲染，不影响其他功能。
    refreshImageManagerIfActive();
}

/* ============ i18n ============ */

function applyI18nToStaticElements() {
    if (!doc) return;
    doc.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        const text = translate(key);
        if (text) el.textContent = text;
    });
    doc.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
        const key = el.getAttribute('data-i18n-placeholder');
        const text = translate(key);
        if (text) el.setAttribute('placeholder', text);
    });
}

/* ============ 主题切换（点击标题，复用 module-editor 模式） ============ */

function bindThemeToggle() {
    applyTheme(doc, getTheme());

    const headerTitle = doc.querySelector('.header-title') || doc.getElementById('header-title');
    if (headerTitle) {
        headerTitle.style.cursor = 'pointer';
        headerTitle.title = translate('ccore_title_toggle_theme') || '点击切换主题';
        headerTitle.addEventListener('click', () => {
            const current = doc.documentElement.getAttribute('data-theme');
            const next = saveTheme(getNextTheme(current));
            applyTheme(doc, next);
            // 通知本 iframe 内其他组件（如 modal 内嵌视图）
            window.dispatchEvent(new CustomEvent('continuity-theme-change'));
        });
    }
}

/* ============ 左侧导航 tab 切换 ============ */

// 根据当前激活的 view-section 显隐顶栏中带 data-nav 的按钮
function applyNavVisibility() {
    return applyNavVisibilityWithSource();
    const activeSection = doc.querySelector('.content-area .view-section.active');
    const target = activeSection ? activeSection.id.replace(/^view-/, '') : 'preset';
    doc.querySelectorAll('.app-header [data-nav]').forEach(b => {
        const nav = b.getAttribute('data-nav');
        b.style.display = (nav === target) ? 'inline-block' : 'none';
    });
}

const NAV_EXPANDED_KEY = 'ccore_studio_nav_expanded';
const NAV_GROUP_LAST_KEY = 'ccore_studio_group_last';
const STUDIO_MOBILE_NAV_BREAKPOINT = 768;

function isMobileNavLayout() {
    const win = doc?.defaultView || window;
    return win.innerWidth <= STUDIO_MOBILE_NAV_BREAKPOINT;
}

function readNavStore(key, fallback) {
    try {
        const raw = localStorage.getItem(key);
        const parsed = raw ? JSON.parse(raw) : null;
        return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch {
        return fallback;
    }
}

function writeNavStore(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch { /* 忽略 */ }
}

function getNavEntries() {
    return [...doc.querySelectorAll('.main-nav .nav-item[data-target]')].map(item => ({
        viewId: item.getAttribute('data-target'),
        item,
        group: item.closest('.nav-group'),
    }));
}

function getNavGroups() {
    return [...doc.querySelectorAll('.main-nav .nav-group')].map(group => ({
        group,
        id: group.getAttribute('data-group') || '',
        head: group.querySelector('.nav-group-head'),
        items: [...group.querySelectorAll('.nav-item[data-target]')],
    }));
}

function setGroupExpanded(group, expanded) {
    group.classList.toggle('expanded', expanded);
    const id = group.getAttribute('data-group');
    if (!id) return;
    const stored = readNavStore(NAV_EXPANDED_KEY, {});
    stored[id] = expanded;
    writeNavStore(NAV_EXPANDED_KEY, stored);
}

function rememberGroupLastView(groupId, viewId) {
    if (!groupId || !viewId) return;
    const stored = readNavStore(NAV_GROUP_LAST_KEY, {});
    stored[groupId] = viewId;
    writeNavStore(NAV_GROUP_LAST_KEY, stored);
}

function getStudioFeatureFlags() {
    const imageGenEnabled = Boolean(configManager.isImageGenerationEnabled?.());
    const chatu8Enabled = Boolean(configManager.isNaiPresetSwitcherEnabled?.() && configManager.isChatu8Present?.());
    const hasImageFeature = imageGenEnabled || chatu8Enabled;
    const hasVoiceFeature = Boolean(configManager.isVoiceEnabled?.());
    const showCharacters = imageGenEnabled || hasVoiceFeature;
    const showOutfits = imageGenEnabled;
    const showSettingsGroup = showCharacters || showOutfits;
    return {
        imageGenEnabled,
        chatu8Enabled,
        hasImageFeature,
        hasVoiceFeature,
        showCharacters,
        showOutfits,
        showSettingsGroup,
    };
}

function isNavEntryVisible(entry) {
    if (!entry?.item) return false;
    if (entry.item.style.display === 'none') return false;
    if (entry.group && entry.group.style.display === 'none') return false;
    return true;
}

function getGroupLastView(groupEntry) {
    const visibleItems = groupEntry.items.filter(i => i.style.display !== 'none');
    const stored = readNavStore(NAV_GROUP_LAST_KEY, {});
    const remembered = groupEntry.id ? stored[groupEntry.id] : null;
    if (remembered && visibleItems.some(i => i.getAttribute('data-target') === remembered)) {
        return remembered;
    }
    const first = visibleItems[0];
    return first ? first.getAttribute('data-target') : null;
}

function restoreNavState() {
    if (!doc) return;
    const stored = readNavStore(NAV_EXPANDED_KEY, null);
    getNavGroups().forEach(entry => {
        const saved = stored && typeof stored[entry.id] === 'boolean' ? stored[entry.id] : true;
        entry.group.classList.toggle('expanded', saved);
    });
}

function renderMobileSubbar(viewId) {
    const bar = doc.getElementById('nav-mobile-subbar');
    if (!bar) return;

    const entry = getNavEntries().find(e => e.viewId === viewId);
    const group = entry?.group;
    bar.innerHTML = '';

    if (!group || !isMobileNavLayout()) {
        bar.classList.remove('visible');
        return;
    }

    group.querySelectorAll('.nav-item[data-target]').forEach(item => {
        if (item.style.display === 'none') return;
        const itemViewId = item.getAttribute('data-target');
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'nav-subbar-item';
        if (itemViewId === viewId) btn.classList.add('active');
        const label = item.querySelector('.nav-text');
        btn.textContent = label ? label.textContent : itemViewId;
        btn.addEventListener('click', () => activateStudioView(itemViewId));
        bar.appendChild(btn);
    });
    bar.classList.add('visible');
}

function activateStudioView(viewId, { skipRefresh = false } = {}) {
    if (!doc) return;
    const entries = getNavEntries();
    let target = entries.find(e => e.viewId === viewId);
    let section = doc.getElementById(viewId);
    if (!target || !section || !isNavEntryVisible(target)) {
        target = entries.find(isNavEntryVisible) || entries[0];
        if (!target) return;
        viewId = target.viewId;
        section = doc.getElementById(viewId);
        if (!section) return;
    }

    entries.forEach(e => e.item.classList.toggle('active', e.item === target.item));
    doc.querySelectorAll('.main-nav .nav-group').forEach(g => g.classList.remove('active'));
    if (target.group) {
        target.group.classList.add('active');
        setGroupExpanded(target.group, true);
        rememberGroupLastView(target.group.getAttribute('data-group'), viewId);
    }

    doc.querySelectorAll('.content-area .view-section').forEach(s => s.classList.toggle('active', s === section));
    applyNavVisibility();
    renderMobileSubbar(viewId);

    if (skipRefresh) return;
    if (viewId === 'view-vibe') {
        try { renderImageManagerOnDemand(doc); } catch (e) {
            errorLog('[智绘姬NAI预设切换] 图片管理渲染失败:', e);
        }
    } else if (viewId === 'view-fav') {
        try { refreshImageFavorites(doc); } catch (e) {
            errorLog('[智绘姬NAI预设切换] 图片收藏渲染失败:', e);
        }
    } else if (viewId === 'view-read') {
        try { refreshReadMode(); } catch (e) {
            errorLog('[智绘姬NAI预设切换] 阅读模式渲染失败:', e);
        }
    } else if (viewId === 'view-characters') {
        try { refreshImageCharacters(doc); } catch (e) {
            errorLog('[智绘姬NAI预设切换] 角色库刷新失败:', e);
        }
    } else if (viewId === 'view-outfits') {
        try { refreshImageOutfits(doc); } catch (e) {
            errorLog('[智绘姬NAI预设切换] 服装库刷新失败:', e);
        }
    } else if (viewId === 'view-voice-manager') {
        try { refreshVoiceManager(); } catch (e) {
            errorLog('[智绘姬NAI预设切换] 音声管理刷新失败:', e);
        }
    }
}

function bindNavTabs() {
    const entries = getNavEntries();
    if (!entries.length) return;

    restoreNavState();

    getNavGroups().forEach(entry => {
        entry.head?.addEventListener('click', () => {
            if (isMobileNavLayout()) {
                const targetView = getGroupLastView(entry);
                if (targetView) activateStudioView(targetView);
                return;
            }
            setGroupExpanded(entry.group, !entry.group.classList.contains('expanded'));
        });
    });

    entries.forEach(({ item, viewId }) => {
        item.addEventListener('click', () => activateStudioView(viewId));
    });

    const win = doc.defaultView || window;
    win.addEventListener('resize', () => {
        const active = doc.querySelector('.content-area .view-section.active');
        if (active?.id) renderMobileSubbar(active.id);
    });

    applyNavVisibility();
    const active = doc.querySelector('.content-area .view-section.active');
    if (active?.id) renderMobileSubbar(active.id);
}

function bindStaticControls() {
    bindPresetSourceControls();
    const search = doc.getElementById('np-search');
    if (search) {
        search.addEventListener('input', () => {
            searchTerm = search.value.trim().toLowerCase();
            renderList();
        });
    }

    // 排序控件（图标按钮 + 下拉菜单）由 SortControl.js 独立管理
    initSortControl(doc, {
        getCurrentMode: () => sortMode,
        onModeChange: (mode) => {
            sortMode = mode;
            try { localStorage.setItem(SORT_MODE_KEY, mode); } catch (e) { /* 忽略持久化失败 */ }
            renderList();
        },
    });

    const newBtn = doc.getElementById('np-new');
    if (newBtn) newBtn.addEventListener('click', () => openEditor(null)); // 新建入口暂移除（无新建功能），保留备用

    const cancelBtn = doc.getElementById('np-cancel');
    if (cancelBtn) cancelBtn.addEventListener('click', closeEditor);

    const saveBtn = doc.getElementById('np-save');
    if (saveBtn) saveBtn.addEventListener('click', onSave);

    // 遮罩关闭：只有「直接在遮罩空白处按下并释放」才关，避免从弹层内拖选文字
    // 到遮罩上释放（mousedown 在输入框/弹层内）被误判为点遮罩而关闭弹层。
    const mask = doc.getElementById('np-modal-mask');
    if (mask) {
        let downOnMask = false;
        mask.addEventListener('mousedown', (e) => { downOnMask = (e.target === mask); });
        mask.addEventListener('click', (e) => {
            if (downOnMask && e.target === mask) closeEditor();
            downOnMask = false;
        });
    }

    const tagMask = doc.getElementById('np-tag-mask');
    if (tagMask) {
        let tagDownOnMask = false;
        tagMask.addEventListener('mousedown', (e) => { tagDownOnMask = (e.target === tagMask); });
        tagMask.addEventListener('click', (e) => {
            if (tagDownOnMask && e.target === tagMask) closeTagManager();
            tagDownOnMask = false;
        });
    }
    const manageTagsBtn = doc.getElementById('np-manage-tags');
    if (manageTagsBtn) manageTagsBtn.addEventListener('click', openTagManager);
    const tagClose = doc.getElementById('np-tag-close');
    if (tagClose) tagClose.addEventListener('click', closeTagManager);
    const tagNewAdd = doc.getElementById('np-tag-new-add');
    if (tagNewAdd) tagNewAdd.addEventListener('click', onTagCreate);

    // 回到顶部浮动按钮：手机端滚动容器是 #view-preset（标签+卡片一起滚），
    // 桌面端是 #np-list，按实际可滚动元素判断。
    const scrollTopBtn = doc.getElementById('np-scroll-top');
    if (scrollTopBtn) {
        const getScrollEl = () => {
            const vp = doc.getElementById('view-preset');
            if (vp && vp.scrollHeight > vp.clientHeight + 2) return vp;
            return doc.getElementById('np-list');
        };
        const toggleScrollTop = () => {
            const el = getScrollEl();
            scrollTopBtn.style.display = el && el.scrollTop > 120 ? 'block' : 'none';
        };
        doc.getElementById('np-list')?.addEventListener('scroll', toggleScrollTop);
        doc.getElementById('view-preset')?.addEventListener('scroll', toggleScrollTop);
        scrollTopBtn.addEventListener('click', () => {
            const el = getScrollEl();
            el?.scrollTo({ top: 0, behavior: 'smooth' });
        });
    }

    const randomBtn = doc.getElementById('np-random');
    if (randomBtn) randomBtn.addEventListener('click', randomApplyInRange);
}

/* ============ 工具箱 ============ */

function bindToolbox() {
    bindChatu8PresetImporterButton();
    const importBtn = doc.getElementById('np-import-legacy');
    if (importBtn) importBtn.addEventListener('click', importLegacyPresets);

    const syncBtn = doc.getElementById('np-sync-images');
    if (syncBtn) syncBtn.addEventListener('click', syncLegacyImagesToChatu8);

    const printBtn = doc.getElementById('np-print-config');
    if (printBtn) printBtn.addEventListener('click', printConfig);

    const printChatu8Btn = doc.getElementById('np-print-chatu8');
    if (printChatu8Btn) printChatu8Btn.addEventListener('click', printChatu8Presets);

    const importChatu8CharsBtn = doc.getElementById('np-import-chatu8-chars');
    if (importChatu8CharsBtn) {
        importChatu8CharsBtn.addEventListener('click', () => {
            openChatu8CharacterImporter(doc, {
                onImported: () => {
                    try { refreshImageCharacters(doc); } catch { /* 忽略 */ }
                },
                onSummary: (msg, isErr) => {
                    const resultEl = doc.getElementById('np-tools-result');
                    if (resultEl) showToolsResult(resultEl, msg, isErr);
                },
            });
        });
    }

    const importChatu8OutfitsBtn = doc.getElementById('np-import-chatu8-outfits');
    if (importChatu8OutfitsBtn) {
        importChatu8OutfitsBtn.addEventListener('click', () => {
            openChatu8OutfitImporter(doc, {
                onImported: () => {
                    try { refreshImageOutfits(doc); } catch { /* 忽略 */ }
                    try { refreshImageCharacters(doc); } catch { /* 忽略 */ }
                },
                onSummary: (msg, isErr) => {
                    const resultEl = doc.getElementById('np-tools-result');
                    if (resultEl) showToolsResult(resultEl, msg, isErr);
                },
            });
        });
    }

    const remapChatu8Btn = doc.getElementById('np-remap-chatu8-prompts');
    if (remapChatu8Btn) {
        remapChatu8Btn.addEventListener('click', () => {
            openChatu8PromptRemapper(doc, {
                onSummary: (msg, isErr) => {
                    const resultEl = doc.getElementById('np-tools-result');
                    if (resultEl) showToolsResult(resultEl, msg, isErr);
                },
            });
        });
    }

    const dedupChatu8Btn = doc.getElementById('np-dedup-chatu8-images');
    if (dedupChatu8Btn) {
        dedupChatu8Btn.addEventListener('click', () => {
            openChatu8DuplicateCleaner(doc, {
                onCleaned: () => {
                    try { syncImageManager(doc); } catch { /* 忽略 */ }
                },
                onSummary: (msg, isErr) => {
                    const resultEl = doc.getElementById('np-tools-result');
                    if (resultEl) showToolsResult(resultEl, msg, isErr);
                },
            });
        });
    }

    const archiveChatu8Btn = doc.getElementById('np-archive-chatu8-remaining');
    if (archiveChatu8Btn) {
        archiveChatu8Btn.addEventListener('click', () => {
            openChatu8RemainingArchiver(doc, {
                onArchived: () => {
                    try { syncImageManager(doc); } catch { /* 忽略 */ }
                },
                onSummary: (msg, isErr) => {
                    const resultEl = doc.getElementById('np-tools-result');
                    if (resultEl) showToolsResult(resultEl, msg, isErr);
                },
            });
        });
    }

    const backdateBtn = doc.getElementById('np-backdate-defaults');
    if (backdateBtn) backdateBtn.addEventListener('click', backdateDefaultPresets);

    const exportTagsBtn = doc.getElementById('np-export-tags');
    if (exportTagsBtn) exportTagsBtn.addEventListener('click', () => handleTagExport(doc));

    const importTagsBtn = doc.getElementById('np-import-tags');
    if (importTagsBtn) {
        importTagsBtn.addEventListener('click', () => handleTagImport(doc, () => {
            // 导入成功后同步内存并刷新列表
            presets = configManager.getNaiPresets().map(p => ({ ...p }));
            tagLib = configManager.getNaiTags().map(t => ({ ...t }));
            renderAll();
        }));
    }

    bindEditorDropzone();
    bindVoiceMaintenanceTools();
}

/* ============ 解析结果 → 添加为预设 ============ */

// 接收 ImageInspect 解析结果：缓存并启用「添加为预设」按钮
function onParsed(result) {
    lastParsed = result || null;
    const btn = doc.getElementById('np-add-from-inspect');
    if (btn) btn.disabled = !lastParsed;
}

// 打开「从解析结果添加预设」弹层，预填解析出的数据
function openAddFromInspect() {
    prepareAddFromInspectModal();
    if (!lastParsed) return;
    const mask = doc.getElementById('np-add-mask');
    const nameInput = doc.getElementById('np-add-name');
    const positive = doc.getElementById('np-add-positive');
    const negative = doc.getElementById('np-add-negative');
    const previewImg = doc.getElementById('np-add-preview-img');
    const hint = doc.getElementById('np-add-dropzone-hint');
    if (!mask || !nameInput) return;

    addPendingPayload = null; // 默认沿用解析图，除非用户在弹层重新拖图
    nameInput.value = '';
    positive.value = lastParsed.positive || '';
    negative.value = lastParsed.negative || '';
    if (previewImg) {
        if (lastParsed.thumb) {
            previewImg.src = lastParsed.thumb;
            previewImg.style.display = 'block';
            if (hint) hint.style.display = 'none';
        } else {
            previewImg.removeAttribute('src');
            previewImg.style.display = 'none';
            if (hint) hint.style.display = '';
        }
    }
    mask.style.display = 'flex';
    nameInput.focus();
}

// 压缩图片为上传 payload（复用编辑弹层的 compressImageFile：返回 {data,format}）
function bindAddFromInspect() {
    const addBtn = doc.getElementById('np-add-from-inspect');
    const mask = doc.getElementById('np-add-mask');
    const cancelBtn = doc.getElementById('np-add-cancel');
    const saveBtn = doc.getElementById('np-add-save');
    const zone = doc.getElementById('np-add-dropzone');
    const input = doc.getElementById('np-add-img-input');
    const previewImg = doc.getElementById('np-add-preview-img');
    const hint = doc.getElementById('np-add-dropzone-hint');
    if (!addBtn || !mask) return;

    addBtn.addEventListener('click', openAddFromInspect);

    // 遮罩关闭：与编辑弹层一致，只有「直接在遮罩空白处按下并释放」才关，
    // 避免从弹层内拖拽/框选文字到遮罩上释放被误判为点遮罩而关闭弹层。
    let addDownOnMask = false;
    mask.addEventListener('mousedown', (e) => { addDownOnMask = (e.target === mask); });
    mask.addEventListener('click', (e) => {
        if (addDownOnMask && e.target === mask) mask.style.display = 'none';
        addDownOnMask = false;
    });
    if (cancelBtn) cancelBtn.addEventListener('click', () => { mask.style.display = 'none'; });

    // 预览图拖拽重选（覆盖解析图）
    if (zone && input) {
        zone.addEventListener('click', (e) => {
            if (e.target === previewImg) return;
            input.click();
        });
        zone.addEventListener('dragover', (e) => { e.preventDefault(); });
        zone.addEventListener('drop', (e) => {
            e.preventDefault();
            const file = e.dataTransfer?.files?.[0];
            if (file && file.type.startsWith('image/')) handleAddImageFile(file);
        });
        input.addEventListener('change', () => {
            const file = input.files?.[0];
            if (file) handleAddImageFile(file);
            input.value = '';
        });
    }

    if (saveBtn) {
        saveBtn.addEventListener('click', async () => {
            const nameInput = doc.getElementById('np-add-name');
            const positive = doc.getElementById('np-add-positive');
            const negative = doc.getElementById('np-add-negative');
            const name = (nameInput?.value || '').trim();
            if (!name) {
                showToast('请填写预设名称');
                nameInput?.focus();
                return;
            }
            try {
                if (presetSource === 'library') {
                    await saveInspectPresetToLibrary(name, positive, negative, mask);
                    return;
                }
                // 1) 在智绘姬 yushe 创建条目
                const chatu8 = extension_settings[CHATU8_SETTINGS_KEY] || (extension_settings[CHATU8_SETTINGS_KEY] = {});
                if (!chatu8.yushe) chatu8.yushe = {};
                if (!chatu8.yushe[name]) chatu8.yushe[name] = {};
                const entry = chatu8.yushe[name];
                entry.fixedPrompt = (positive?.value || '').trim();
                entry.fixedPrompt_end = '';
                entry.negativePrompt = (negative?.value || '').trim();

                // 2) 上传预览图（弹层重选优先，否则用解析图 dataURL 转 {data,format}）
                let payload = addPendingPayload || null;
                if (!payload && lastParsed?.thumb && lastParsed.thumb.startsWith('data:')) {
                    const comma = lastParsed.thumb.indexOf(',');
                    payload = { data: lastParsed.thumb.slice(comma + 1), format: 'jpeg' };
                }
                if (payload) {
                    const res = await uploadPreviewImage(name, payload);
                    if (res) chatu8.yushe[name].previewImageId = res.id;
                }

                // 3) 本地预设库增加记录
                const now = Date.now();
                presets.push({
                    id: 'np_' + now + '_' + Math.random().toString(36).slice(2, 8),
                    name,
                    tags: [],
                    createdAt: now,
                    updatedAt: now,
                    sortOrder: presets.length
                });
                configManager.setNaiPresets(presets);
                saveSettings();
                // 刷新智绘姬预设下拉，让新预设即时出现在面板（与更名/应用同逻辑）
                refreshChatu8PresetSelectors();

                mask.style.display = 'none';
                renderAll();
                showToast('已添加到智绘姬：' + name);
            } catch (e) {
                errorLog('[NP] 添加为预设失败', e);
                showToast('添加失败：' + (e?.message || e));
            }
        });
    }

    async function handleAddImageFile(file) {
        try {
            const payload = await compressImageFile(file);
            if (!payload) return;
            addPendingPayload = payload;
            if (previewImg) {
                previewImg.src = 'data:image/jpeg;base64,' + payload.data;
                previewImg.style.display = 'block';
                if (hint) hint.style.display = 'none';
            }
        } catch (e) {
            errorLog('[NP] 添加弹层预览图压缩失败', e);
        }
    }
}

/* ============ 编辑弹层·预览图拖拽/选择 ============ */

function bindEditorDropzone() {
    const zone = doc.getElementById('np-f-dropzone');
    const input = doc.getElementById('np-f-img-input');
    const hint = doc.getElementById('np-f-dropzone-hint');
    const actions = doc.getElementById('np-f-dropzone-actions');
    const changeBtn = doc.getElementById('np-f-img-change');
    const removeBtn = doc.getElementById('np-f-img-remove');
    if (!zone || !input) return;

    // 打开弹层时刷新一次（显示已有预览图）；放在 openEditor 调用
    zone.addEventListener('click', (e) => {
        // 点击放置区（非按钮）触发选择
        if (e.target === changeBtn || e.target === removeBtn) return;
        input.click();
    });
    input.addEventListener('change', () => {
        if (input.files && input.files[0]) handleEditorImageFile(input.files[0]);
        input.value = '';
    });
    zone.addEventListener('dragover', (e) => {
        e.preventDefault();
        zone.classList.add('dragover');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
    zone.addEventListener('drop', (e) => {
        e.preventDefault();
        zone.classList.remove('dragover');
        const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (file) handleEditorImageFile(file);
    });
    if (changeBtn) changeBtn.addEventListener('click', () => input.click());
    if (removeBtn) removeBtn.addEventListener('click', () => {
        // 仅本地清除预览；真正的删除推迟到「保存」时（pendingRemoveImage 标记）
        pendingImagePayload = null;
        pendingRemoveImage = true;
        renderEditorDropzone(null);
    });
}

// 渲染放置区：给定预览图 URL（或 null 表示无图）
function renderEditorDropzone(url) {
    const img = doc.getElementById('np-f-preview-img');
    const hint = doc.getElementById('np-f-dropzone-hint');
    const actions = doc.getElementById('np-f-dropzone-actions');
    if (!img || !hint || !actions) return;
    if (url) {
        img.src = url;
        img.style.display = '';
        hint.style.display = 'none';
        actions.style.display = 'flex';
    } else {
        img.removeAttribute('src');
        img.style.display = 'none';
        hint.style.display = '';
        actions.style.display = 'none';
    }
}

async function handleEditorImageFile(file) {
    if (!file.type || !file.type.startsWith('image/')) {
        // 用通用 Toast？编辑器内用 alert 简化；此处仅 debug
        errorLog('[智绘姬NAI预设切换] 选择的不是图片文件');
        return;
    }
    if (file.size > MAX_RAW_IMAGE_BYTES) {
        errorLog('[智绘姬NAI预设切换] 图片过大（超过 20MB）');
        return;
    }
    const name = editingName;
    if (!name) {
        errorLog('[智绘姬NAI预设切换] 尚未确定预设名，无法设置预览图');
        return;
    }
    const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
    if (!chatu8?.yushe?.[name]) {
        errorLog(`[智绘姬NAI预设切换] 智绘姬中不存在预设「${name}」，无法设置预览图`);
        return;
    }

    // 会话守卫：连续换图时，只有最后一次拖入的异步链允许刷新预览，
    // 避免较早（较慢）的压缩完成时把较新的图覆盖回去。
    const mySession = ++editorSession;

    // 先本地预览（压缩前用原始 dataURL 即时显示，体验更顺）
    const localUrl = await new Promise(res => {
        const r = new FileReader();
        r.onload = () => res(String(r.result));
        r.onerror = () => res(null);
        r.readAsDataURL(file);
    });
    if (localUrl && mySession === editorSession) renderEditorDropzone(localUrl);

    const payload = await compressImageFile(file);
    if (!payload) {
        errorLog('[智绘姬NAI预设切换] 图片压缩失败');
        return;
    }
    // 压缩期间若已切换/重拖，放弃本次后续
    if (mySession !== editorSession) return;
    // 仅暂存，不立即上传——真正的上传/同步推迟到用户点「保存」时，
    // 避免拖图即时改动智绘姬，也彻底消除「拖图2被图1覆盖」的竞态。
    pendingImagePayload = payload;
    pendingRemoveImage = false;
}

// 旧版预设数据源的 extension_settings key（中性标识，不涉及任何插件名）
const LEGACY_PRESET_SOURCE_KEY = 'nai_preset_switcher';

// 智绘姬（st-chatu8）在 extension_settings 中的配置键
const CHATU8_SETTINGS_KEY = 'st-chatu8';

// 安全读取旧版数据源：extension_settings 是 extensions.js 的模块级导出（let），
// 不挂在 window 上，必须 import 直读。
function readLegacyPresetSource() {
    return extension_settings?.[LEGACY_PRESET_SOURCE_KEY] || null;
}

// 旧插件 entry.thumb 是内嵌 base64（data URL 或纯 base64），这里解析出 data 本体与格式
function parseThumbBase64(thumb) {
    const str = String(thumb || '');
    if (!str) return null;
    const commaIdx = str.indexOf(',');
    // 带 data:image/xxx;base64, 前缀
    if (commaIdx !== -1 && /^data:image\//i.test(str.slice(0, commaIdx))) {
        const head = str.slice(0, commaIdx);
        const match = head.match(/data:image\/(\w+)/i);
        return { data: str.slice(commaIdx + 1), format: match ? match[1].toLowerCase() : 'png' };
    }
    return { data: str, format: 'png' };
}

// 预览图压缩上限（原始文件，超过直接拒绝，避免内存爆）
const MAX_RAW_IMAGE_BYTES = 20 * 1024 * 1024; // 20MB
// 压缩后最长边像素与质量
const PREVIEW_MAX_EDGE = 1024;
const PREVIEW_QUALITY = 0.85;

/**
 * 将用户选择的图片文件压缩为适合做预设预览的小图：
 * 1) 限制最长边 PREVIEW_MAX_EDGE 等比缩放；
 * 2) 编码为 JPEG quality 0.85（预设预览无需透明通道）。
 * 返回 { data: base64(去前缀), format } 或 null（非图片/解析失败）。
 * @param {File} file
 * @returns {Promise<{data:string, format:string}|null>}
 */
function compressImageFile(file) {
    return new Promise(resolve => {
        if (!file || !file.type || !file.type.startsWith('image/')) return resolve(null);
        const reader = new FileReader();
        reader.onload = () => {
            const img = new Image();
            img.onload = () => {
                try {
                    const scale = Math.min(1, PREVIEW_MAX_EDGE / Math.max(img.width, img.height));
                    const w = Math.max(1, Math.round(img.width * scale));
                    const h = Math.max(1, Math.round(img.height * scale));
                    const canvas = doc.createElement('canvas');
                    canvas.width = w;
                    canvas.height = h;
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#fff'; // JPEG 无透明，填白底
                    ctx.fillRect(0, 0, w, h);
                    ctx.drawImage(img, 0, 0, w, h);
                    canvas.toBlob(blob => {
                        if (!blob) return resolve(null);
                        const fr = new FileReader();
                        fr.onload = () => {
                            const dataUrl = String(fr.result);
                            const comma = dataUrl.indexOf(',');
                            resolve({ data: dataUrl.slice(comma + 1), format: 'jpeg' });
                        };
                        fr.onerror = () => resolve(null);
                        fr.readAsDataURL(blob);
                    }, 'image/jpeg', PREVIEW_QUALITY);
                } catch (e) {
                    errorLog('[智绘姬NAI预设切换] 压缩图片失败:', e);
                    resolve(null);
                }
            };
            img.onerror = () => resolve(null);
            img.src = String(reader.result);
        };
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
    });
}

/**
 * 上传某预设的预览图到 ST 服务器，并写入智绘姬配置（与图片同步逻辑同源）：
 *   extension_settings["st-chatu8"].configImageStorage[id] = { path, date }
 *   yushe[name].previewImageId = id
 * 注意：调用方负责先确认 yushe[name] 存在。
 * @param {string} name 预设名（= 智绘姬 yushe key）
 * @param {{data:string, format:string}} payload 已压缩的 base64 图片（去 data: 前缀）
 * @returns {Promise<{id:string, path:string}|null>}
 */
async function uploadPreviewImage(name, payload) {
    try {
        const response = await fetch('/api/images/upload', {
            method: 'POST',
            headers: getRequestHeaders(window.token),
            body: JSON.stringify({
                image: payload.data,
                format: payload.format,
                ch_name: 'chatu8_config',
                filename: `preset_${name}_preview`,
            }),
        });
        if (!response.ok) throw new Error(`上传失败: ${response.statusText}`);
        const result = await response.json();
        const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
        if (!chatu8.configImageStorage || typeof chatu8.configImageStorage !== 'object') {
            chatu8.configImageStorage = {};
        }
        const id = `cfgimg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        chatu8.configImageStorage[id] = { path: result.path, date: Date.now() };
        if (chatu8.yushe && chatu8.yushe[name]) {
            chatu8.yushe[name].previewImageId = id;
        }
        return { id, path: result.path };
    } catch (e) {
        errorLog(`[智绘姬NAI预设切换] 上传预设「${name}」预览图失败:`, e);
        return null;
    }
}

/**
 * 在智绘姬侧真正重命名预设：把 yushe[oldName] 整条迁移到 yushe[newName]，
 * 并同步更新所有模式指针（yusheid_<mode> 指向 oldName 的改为 newName）。
 * 冲突检测：若 newName 已存在于 yushe（且不是 oldName 自己），返回 { conflict:true }。
 * 调用方负责在调用前确认本插件配置里的 name 也要相应更新。
 * @param {string} oldName
 * @param {string} newName
 * @returns {{ok:boolean, conflict?:boolean}}
 */
function renameChatu8Preset(oldName, newName) {
    const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
    if (!chatu8 || !chatu8.yushe || !chatu8.yushe[oldName]) {
        return { ok: false };
    }
    if (oldName === newName) return { ok: true };
    if (chatu8.yushe[newName]) {
        return { conflict: true };
    }
    // 迁移整条预设数据到新 key
    chatu8.yushe[newName] = chatu8.yushe[oldName];
    delete chatu8.yushe[oldName];
    // 同步所有模式指针：yusheid_<mode> === oldName 改为 newName
    for (const key in chatu8) {
        if (key.startsWith('yusheid_') && chatu8[key] === oldName) {
            chatu8[key] = newName;
        }
    }
    // 先刷新智绘姬预设下拉（让其 UI 反映新名），再 saveSettings，
    // 避免 saveSettings 用旧下拉状态覆盖我们刚迁移的 yushe key
    refreshChatu8PresetSelectors();
    try { saveSettings(); } catch (e) { errorLog('[智绘姬NAI预设切换] 重命名后保存失败', e); }
    return { ok: true };
}

/**
 * 重建智绘姬三个模式的预设下拉（novelai / sd / comfyui），让改名即时反映在 UI 上。
 * 仅重建 option 列表与选中值；若某个模式当前正指向被改名的预设，则触发 change
 * 让智绘姬重新载入该预设的提示词到面板。运行在父窗口上下文（document 即主 doc）。
 */
function refreshChatu8PresetSelectors() {
    try {
        const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
        if (!chatu8 || !chatu8.yushe) return;
        const modes = [
            { mode: 'novelai', id: 'yusheid_novelai' },
            { mode: 'sd', id: 'yusheid' },
            { mode: 'comfyui', id: 'yusheid_comfyui' },
        ];
        modes.forEach(({ mode, id }) => {
            const select = document.getElementById(id);
            if (!select) return;
            const current = chatu8['yusheid_' + mode] || '';
            select.innerHTML = '';
            Object.keys(chatu8.yushe).forEach(name => {
                const opt = document.createElement('option');
                opt.value = name;
                opt.textContent = name;
                if (name === current) opt.selected = true;
                select.appendChild(opt);
            });
            // 若当前选中项被改名，触发 change 让面板重载提示词
            if (current) {
                select.value = current;
                select.dispatchEvent(new Event('change', { bubbles: true }));
            }
        });
    } catch (e) {
        errorLog('[智绘姬NAI预设切换] 刷新智绘姬预设下拉失败:', e);
    }
}

/**
 * 读取智绘姬某预设的预览图 URL（与 st-chatu8 的 getConfigImage 语义一致）：
 * 1) configImageStorage[id].path 服务器存储路径，可直接作 img src；
 * 2) 服务器存储关闭时智绘姬把图存进 IndexedDB（chatu8_config_images / config_images），同构回退。
 */
async function getChatu8PreviewImageUrl(presetName) {
    try {
        const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
        const preset = chatu8?.yushe?.[presetName];
        const id = preset?.previewImageId;
        if (!id) return null;
        const serverEntry = chatu8?.configImageStorage?.[id];
        if (serverEntry?.path) return serverEntry.path;
        return await readChatu8IndexedDbImage(id);
    } catch (e) {
        errorLog(`[智绘姬NAI预设切换] 读取预设「${presetName}」预览图失败:`, e);
        return null;
    }
}

function readChatu8IndexedDbImage(id) {
    return new Promise(resolve => {
        try {
            const request = indexedDB.open('chatu8_config_images', 2);
            request.onupgradeneeded = () => { /* 只读场景，不创建 store */ };
            request.onsuccess = () => {
                try {
                    const db = request.result;
                    if (!db || !db.objectStoreNames.contains('config_images')) {
                        db?.close();
                        return resolve(null);
                    }
                    const getRequest = db.transaction('config_images', 'readonly')
                        .objectStore('config_images').get(id);
                    getRequest.onsuccess = () => {
                        const entry = getRequest.result;
                        db.close();
                        if (!entry || !entry.data) return resolve(null);
                        if (typeof entry.data === 'string') {
                            resolve('data:application/json;base64,' + utf8ToBase64(entry.data));
                        } else {
                            resolve('data:image/png;base64,' + arrayBufferToBase64(entry.data));
                        }
                    };
                    getRequest.onerror = () => { db.close(); resolve(null); };
                } catch (e) { resolve(null); }
            };
            request.onerror = () => resolve(null);
            request.onblocked = () => resolve(null);
        } catch (e) { resolve(null); }
    });
}

function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 32768;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return window.btoa(binary);
}

function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = '';
    const chunkSize = 32768;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return window.btoa(binary);
}

/**
 * 把旧配置里预设的图片（thumb base64）上传到 ST 服务器，
 * 并赋值给智绘姬对应预设的预览图（yushe[name].previewImageId）。
 * 完全复用智绘姬原生 ConfigDB 服务器存储结构：
 *   extension_settings["st-chatu8"].configImageStorage[id] = { path, date }
 *   yushe[name].previewImageId = id
 * 智绘姬 getConfigImage(id) 优先查 configImageStorage.path → 直接可读，
 * 与用户是否开启「服务器存储」无关。
 * 已带预览图的预设跳过（不覆盖）；智绘姬侧不存在的预设跳过并计数。
 */
async function syncLegacyImagesToChatu8() {
    const resultEl = doc.getElementById('np-tools-result');
    const src = readLegacyPresetSource();
    if (!src) {
        showToolsResult(resultEl, '未找到旧版预设数据源，无法同步图片。', true);
        return;
    }
    const entries = src.entries || {};
    const list = Object.values(entries).filter(e => e && e.name && e.thumb);
    if (list.length === 0) {
        showToolsResult(resultEl, '旧版数据源中没有带图片的预设。', true);
        return;
    }

    const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
    if (!chatu8 || typeof chatu8 !== 'object') {
        showToolsResult(resultEl, '未找到智绘姬（st-chatu8）配置。请先启用智绘姬并保存过其设置。', true);
        return;
    }
    if (!chatu8.yushe || typeof chatu8.yushe !== 'object') {
        showToolsResult(resultEl, '智绘姬预设列表（yushe）为空。', true);
        return;
    }

    let ok = 0;
    let skippedHasImage = 0;
    let skippedNoPreset = 0;
    let failed = 0;
    const failedNames = [];
    for (const entry of list) {
        const preset = chatu8.yushe[entry.name];
        if (!preset) { skippedNoPreset++; continue; }
        if (preset.previewImageId) { skippedHasImage++; continue; }
        const thumb = parseThumbBase64(entry.thumb);
        if (!thumb) { failed++; failedNames.push(entry.name); continue; }
        const res = await uploadPreviewImage(entry.name, thumb);
        if (res) ok++;
        else { failed++; failedNames.push(entry.name); }
    }

    if (ok > 0) saveSettings();

    let msg = `同步完成：成功 ${ok}`;
    if (skippedHasImage > 0) msg += `，跳过（已有预览图 ${skippedHasImage}）`;
    if (skippedNoPreset > 0) msg += `，跳过（智绘姬无此预设 ${skippedNoPreset}）`;
    if (failed > 0) msg += `，失败 ${failed}（${failedNames.join('、')}）`;
    msg += '。';
    showToolsResult(resultEl, msg, failed > 0 && ok === 0);
    debugLog(`[智绘姬NAI预设切换] ${msg}`);
    // 同步完成后刷新卡片，让新预览图立刻显示
    renderAll();
}

// 把旧版 entry 映射为 Continuity 预设结构
// 关联锚点就是 entry.name（与智绘姬 yushe[name] 对应，直接写进 st.yushe[name]），
// 故 name 即我们的关联 key；旧 category 数组 = 我们的 tags。
// 丢弃项（我们不存储）：positive/negative（实时读智绘姬 yushe[name]）、
// thumb（改用智绘姬原生 previewImageId）、naiParams/vibe*/source。
function mapLegacyEntryToPreset(entry) {
    if (!entry) return null;
    const name = entry.name || '';
    if (!name) return null;
    return {
        id: entry.id || `np_legacy_${name}`,
        name,
        tags: Array.isArray(entry.category) ? entry.category.map(t => String(t).trim()).filter(Boolean) : [],
        createdAt: entry.createdAt || Date.now(),
        updatedAt: entry.updatedAt || Date.now(),
        sortOrder: typeof entry.sortOrder === 'number' ? entry.sortOrder : 0,
    };
}

function importLegacyPresets() {
    const resultEl = doc.getElementById('np-tools-result');
    const src = readLegacyPresetSource();
    if (!src) {
        showToolsResult(resultEl, '未找到旧版预设数据源，无法导入。', true);
        return;
    }

    // 旧版预设存于 .entries（id → entry 映射）
    const entries = src.entries || {};
    const legacyList = Object.values(entries).map(mapLegacyEntryToPreset).filter(Boolean);

    if (legacyList.length === 0) {
        showToolsResult(resultEl, '旧版数据源中没有可导入的预设。', true);
        return;
    }

    // 经模板归一化（补全字段/去重/类型校正）
    const normalized = normalizeNaiPresetConfig({ presets: legacyList }).presets;

    // 按 name 合并：已存在的跳过，避免重复
    const existingNames = new Set(presets.map(p => p.name));
    const toAdd = normalized.filter(p => !existingNames.has(p.name));
    const skipped = normalized.length - toAdd.length;

    presets = presets.concat(toAdd);
    persist();
    reloadTagLib();
    renderAll();

    const msg = `成功导入 ${toAdd.length} 条预设` + (skipped > 0 ? `（跳过 ${skipped} 条重名）` : '') + '。';
    showToolsResult(resultEl, msg, false);
    debugLog(`[智绘姬NAI预设切换] ${msg}`);
}

function printConfig() {
    const resultEl = doc.getElementById('np-tools-result');
    // 打印的是我们自己的新配置结构（见 naiPresetConfigTemplate.js）：
    // 提示词（positive/negative）与预览图不在此存储，故不打印。
    const snapshot = {
        metadata: { source: 'ST-Continuity-Core', exportedAt: new Date().toISOString() },
        presets: presets.map(p => ({
            id: p.id,
            name: p.name,
            tags: p.tags || [],
            createdAt: p.createdAt,
            updatedAt: p.updatedAt,
            sortOrder: p.sortOrder,
        })),
    };
    const text = JSON.stringify(snapshot, null, 2);
    copyToClipboard(text);
    showToolsResult(resultEl, `已复制当前 ${presets.length} 条预设配置到剪贴板。`, false);
    debugLog(`[智绘姬NAI预设切换] 打印配置：${presets.length} 条`);
}

// 打印智绘姬原始预设数据（yushe + 各模式指针），便于对照「我们配置」与「智绘姬实际数据」是否一致
function printChatu8Presets() {
    const resultEl = doc.getElementById('np-tools-result');
    const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
    if (!chatu8) {
        showToolsResult(resultEl, '未找到智绘姬配置（extension_settings["st-chatu8"]）。', true);
        return;
    }
    const yushe = chatu8.yushe || {};
    // 各模式当前指针：novelai → yusheid_novelai / sd → yusheid / comfyui → yusheid_comfyui
    const pointers = {
        novelai: chatu8['yusheid_novelai'] || null,
        sd: chatu8['yusheid'] || null,
        comfyui: chatu8['yusheid_comfyui'] || null,
    };
    const snapshot = {
        exportedAt: new Date().toISOString(),
        mode: chatu8.mode || 'comfyui',
        currentPresetName: getChatu8CurrentPresetName(),
        pointers,
        presetCount: Object.keys(yushe).length,
        yushe,
    };
    const text = JSON.stringify(snapshot, null, 2);
    copyToClipboard(text);
    showToolsResult(resultEl, `已复制智绘姬 ${snapshot.presetCount} 条预设原始数据到剪贴板。`, false);
    debugLog(`[智绘姬NAI预设切换] 打印智绘姬预设：${snapshot.presetCount} 条`);
}

// 临时按钮：把「默认」「小马模型默认」两个预设在我们配置里的创建/更新日期拨早，
// 使按时间排序时它们稳定排在前面（便于整理）。仅影响本地配置，不动智绘姬。
function backdateDefaultPresets() {
    const resultEl = doc.getElementById('np-tools-result');
    const targets = ['默认', '小马模型默认'];
    const early = Date.parse('2020-01-01T00:00:00');
    let changed = 0;
    for (const name of targets) {
        const p = presets.find(x => x.name === name);
        if (p) {
            p.createdAt = early;
            p.updatedAt = early;
            changed++;
        }
    }
    if (changed > 0) {
        persist();
        renderAll();
        showToolsResult(resultEl, `已将 ${changed} 个默认预设的日期拨到 2020-01-01。`, false);
        debugLog(`[智绘姬NAI预设切换] 回填默认预设日期：${changed} 条`);
    } else {
        showToolsResult(resultEl, '未找到「默认」/「小马模型默认」的本地配置记录（可先打开窗口让其自动纳入）。', true);
    }
}

function showToolsResult(el, message, isError) {
    if (!el) return;
    el.textContent = message;
    el.className = 'np-tools-result' + (isError ? ' error' : '');
}

/**
 * 绑定「音声维护」工具按钮：补录音声索引角色ID / 扫描并清理磁盘未关联音声。
 */
function bindVoiceMaintenanceTools() {
    const backfillBtn = doc.getElementById('np-voice-backfill-charid');
    if (backfillBtn) {
        backfillBtn.addEventListener('click', async () => {
            const resultEl = doc.getElementById('np-tools-result');
            try {
                const res = await voiceIndexStore.backfillVoiceIndexCharIds();
                const msg = `已补录音声索引角色ID：更新 ${res.filled} 条引用（共 ${res.total} 条）。`;
                if (resultEl) showToolsResult(resultEl, msg, false);
                showToast(doc, msg, 'success');
            } catch (err) {
                const msg = `补录失败：${err?.message || err}`;
                if (resultEl) showToolsResult(resultEl, msg, true);
                showToast(doc, msg, 'error');
            }
        });
    }

    const backfillRefIdBtn = doc.getElementById('np-voice-backfill-refid');
    if (backfillRefIdBtn) {
        backfillRefIdBtn.addEventListener('click', () => {
            const resultEl = doc.getElementById('np-tools-result');
            openVoiceRefIdBackfillDialog(doc, {
                onDone: (res) => {
                    if (resultEl) showToolsResult(resultEl, `已手动补录 ${res.updated}/${res.matched} 条音声 referenceId。`, false);
                },
            });
        });
    }

    const scanBtn = doc.getElementById('np-voice-scan-orphans');
    if (scanBtn) {
        let scanAbort = null;
        const defaultLabel = scanBtn.textContent || '扫描未关联音声（磁盘）';
        scanBtn.addEventListener('click', async () => {
            const resultEl = doc.getElementById('np-tools-result');
            // 扫描进行中再次点击 = 停止
            if (scanAbort) {
                const controllerToStop = scanAbort;
                scanAbort = null;
                scanBtn.textContent = defaultLabel;
                controllerToStop.abort();
                return;
            }
            const controller = new AbortController();
            scanAbort = controller;
            scanBtn.textContent = '停止扫描';
            try {
                await voiceIndexStore.ready();
                const idxErr = voiceIndexStore.getVoiceIndexLoadError?.();
                if (idxErr) {
                    const msg = `音声索引读取失败，已阻止孤儿扫描以防误删：${idxErr?.message || idxErr}`;
                    if (resultEl) showToolsResult(resultEl, msg, true);
                    showToast(doc, msg, 'error');
                    return;
                }
                if (resultEl) showToolsResult(resultEl, '正在扫描 user/files 下的音声文件（ST Data Maid 需遍历聊天，可再次点击按钮停止）…', false);
                const diskFiles = await listAudioFilesOnDisk({ signal: controller.signal });
                if (controller.signal.aborted) return;
                const indexedItems = voiceIndexStore.getAllVoiceIndexItems();
                const indexed = new Set(indexedItems.map(it => String(it?.path || '').split('/').pop()));
                const orphans = diskFiles.filter(f => !indexed.has(String(f)));
                if (diskFiles.length === 0) {
                    const msg = `磁盘未发现 ccore_aud_* 音频文件；音声索引现有 ${indexedItems.length} 条。`;
                    if (resultEl) showToolsResult(resultEl, msg, false);
                    showToast(doc, '磁盘未发现音声文件', 'info');
                    return;
                }
                const summary = `磁盘 ccore_aud_* 共 ${diskFiles.length} 个，音声索引 ${indexedItems.length} 条`;
                if (orphans.length === 0) {
                    const msg = `${summary}；未发现磁盘未关联音声（磁盘文件均已在索引内）。`;
                    if (resultEl) showToolsResult(resultEl, msg, false);
                    showToast(doc, '未发现未关联音声', 'info');
                    return;
                }
                const escHtml = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
                const list = orphans.map(f => `user/files/${f}`).join('；');
                if (resultEl) showToolsResult(resultEl, `${summary}，发现 ${orphans.length} 个未关联音声：${list}`, false);
                const ok = await confirmWithDialog(doc, {
                    title: '删除未关联音声',
                    message: `${summary}。发现 ${orphans.length} 个未关联（磁盘上有但音声索引未记录）音频。建议先执行「全局重建索引」，避免误删未同步聊天或外部归档仍引用的音频。确定全部删除吗？`,
                    hint: escHtml(list),
                    confirmText: '全部删除',
                });
                if (!ok || controller.signal.aborted) return;
                let deleted = 0;
                let aborted = false;
                for (const f of orphans) {
                    if (controller.signal.aborted) {
                        aborted = true;
                        break;
                    }
                    try {
                        await deleteAudio(`user/files/${f}`);
                        deleted += 1;
                    } catch { /* 忽略 */ }
                }
                const msg = aborted
                    ? `已停止删除，已删除 ${deleted}/${orphans.length} 个未关联音声。`
                    : `已删除 ${deleted}/${orphans.length} 个未关联音声。`;
                if (resultEl) showToolsResult(resultEl, msg, !aborted && deleted < orphans.length);
                showToast(doc, msg, aborted ? 'info' : (deleted === orphans.length ? 'success' : 'warning'));
            } catch (err) {
                if (err?.name === 'AbortError') {
                    // 已有新扫描在跑时忽略旧的中断回调，避免覆盖新结果
                    if (scanAbort) return;
                    const msg = '已停止扫描。';
                    if (resultEl) showToolsResult(resultEl, msg, false);
                    showToast(doc, '已停止扫描', 'info');
                    return;
                }
                const msg = `扫描失败：${err?.message || err}`;
                if (resultEl) showToolsResult(resultEl, msg, true);
                showToast(doc, msg, 'error');
            } finally {
                if (scanAbort === controller) {
                    scanAbort = null;
                    scanBtn.textContent = defaultLabel;
                }
            }
        });
    }
}

/* ============ 渲染 ============ */

function renderAll() {
    renderGroupFilter();
    renderTagBar();
    renderList();
}

/**
 * 应用预设后局部刷新当前预设视图，避免全量重建（预设多时重建成本高、图片会重新加载）。
 * 仅做两件事：
 *  1) 在列表中找到旧当前卡、新当前卡，切换它们的 .np-card-active 高亮与「应用」按钮禁用态；
 *  2) 把列表最前的「当前预设」特殊副本卡替换为新当前预设的视图。
 * 若旧当前卡被标签/搜索过滤而不可见，则只处理可见部分（高亮本就不在视图里，无影响）。
 */
function refreshCurrentPresetUi(newName) {
    const list = doc.getElementById('np-list');
    if (!list) return;

    // 1) 切换新旧当前卡的高亮 + 应用按钮禁用态
    list.querySelectorAll('.np-card[data-name]').forEach(card => {
        const isNow = card.dataset.name === newName;
        const applyBtn = card.querySelector('.np-card-actions .btn-primary');
        if (isNow) {
            card.classList.add('np-card-active');
            if (applyBtn) applyBtn.disabled = true;
        } else if (card.classList.contains('np-card-active')) {
            card.classList.remove('np-card-active');
            if (applyBtn) applyBtn.disabled = false;
        }
    });

    // 2) 替换最前的特殊副本卡（第一个子节点固定为当前预设视图）
    const oldSpecial = list.querySelector(':scope > .np-card-current-special');
    if (oldSpecial && newName) {
        const fresh = buildCurrentSpecialCard(newName);
        list.replaceChild(fresh, oldSpecial);
    }
}

function collectTags() {
    if (presetSource === 'library') return collectLibraryImageTags();
    // 标签是一等概念（独立 tags 库），直接从标签库取，不依赖预设
    return (tagLib || []).map(t => t.name).sort((a, b) => a.localeCompare(b, 'zh'));
}

// 从 configManager 重新载入标签库到内存（导入/落盘后调用）
function reloadTagLib() {
    tagLib = configManager.getNaiTags().map(t => ({ ...t }));
}

/**
 * 渲染数据源：以智绘姬 yushe 的所有预设名为准（确保智绘姬里但还没建标签的预设也能显示），
 * 标签来自我们自己的配置（按 name 匹配）。返回视图对象 { name, id, tags, createdAt, updatedAt }：
 *   - id 为 null 表示纯智绘姬预设（不在我们配置里），只能「应用」，编辑时按 name 新建；
 *     时间戳同样为 null（排序时沉底）。
 */
function mergePresetViews() {
    const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
    const yushe = (chatu8 && chatu8.yushe) || {};
    const ownByName = new Map(presets.map(p => [p.name, p]));
    // 以「智绘姬 yushe」与「本地配置 presets」的并集为基准，确保两类都显示：
    //  - 仅智绘姬预设（yushe 有、本地无）：own 为 undefined，id=null
    //  - 仅我们配置（本地有、yushe 无，如智绘姬侧已删/改名）：仍要显示，inChatu8=false
    const names = new Set([...Object.keys(yushe), ...presets.map(p => p.name)]);
    return [...names].map(name => {
        const own = ownByName.get(name);
        const inChatu8 = !!yushe[name];
        return {
            name,
            id: own ? own.id : null,
            tags: own ? (own.tags || []) : [],
            favorite: own ? !!own.favorite : false,
            createdAt: own ? own.createdAt : null,
            updatedAt: own ? own.updatedAt : null,
            inChatu8,
        };
    });
}

function renderTagBar() {
    const bar = doc.getElementById('np-tag-bar');
    if (!bar) return;
    const tags = collectTags();
    // 特殊筛选：[全部]、[❤ 收藏]、[各标签]；标签可多选叠加，收藏为独立开关维度
    const chips = [
        { key: 'ALL', label: '全部' },
        { key: '__FAV__', label: '❤ 收藏' },
        ...tags.map(t => ({ key: t, label: t })),
    ];
    const noFilter = activeTags.length === 0 && !favOnly;
    bar.innerHTML = '';
    chips.forEach(({ key, label }) => {
        const chip = doc.createElement('span');
        const isFav = key === '__FAV__';
        let active = false;
        if (key === 'ALL') active = noFilter;
        else if (isFav) active = favOnly;
        else active = activeTags.includes(key);
        chip.className = 'np-tag-chip'
            + (isFav ? ' np-tag-chip-fav' : '')
            + (active ? ' active' : '');
        chip.textContent = label;
        chip.addEventListener('click', () => {
            if (key === 'ALL') {
                activeTags = [];
                favOnly = false;
            } else if (isFav) {
                favOnly = !favOnly;
            } else {
                // 标签多选：已选则取消，未选则加入
                if (activeTags.includes(key)) {
                    activeTags = activeTags.filter(t => t !== key);
                } else {
                    activeTags.push(key);
                }
            }
            renderTagBar();
            renderList();
        });
        bar.appendChild(chip);
    });
}

function filteredPresets() {
    if (presetSource === 'library') return filteredLibraryPresets();
    const items = mergePresetViews().filter(p => {
        // 收藏筛选（独立开关维度）
        if (favOnly && !p.favorite) return false;
        // 标签多选筛选：需同时包含所有选中标签（AND 语义）
        if (activeTags.length) {
            const tags = p.tags || [];
            if (!activeTags.every(t => tags.includes(t))) return false;
        }
        // 搜索（名称 + 标签）
        if (searchTerm) {
            const hay = [
                p.name || '',
                (p.tags || []).join(' '),
            ].join(' ').toLowerCase();
            if (!hay.includes(searchTerm)) return false;
        }
        return true;
    });
    // 排序（名称 / 创建时间 / 修改时间）
    const ts = v => {
        const n = typeof v === 'number' ? v : Date.parse(v || '');
        return Number.isFinite(n) ? n : 0;
    };
    const byName = (a, b) => (a.name || '').localeCompare(b.name || '', 'zh');
    switch (sortMode) {
        case 'nameDesc':
            items.sort((a, b) => byName(b, a));
            break;
        case 'createdDesc':
            items.sort((a, b) => ts(b.createdAt) - ts(a.createdAt) || byName(a, b));
            break;
        case 'createdAsc':
            items.sort((a, b) => ts(a.createdAt) - ts(b.createdAt) || byName(a, b));
            break;
        case 'updatedDesc':
            items.sort((a, b) => ts(b.updatedAt) - ts(a.updatedAt) || byName(a, b));
            break;
        case 'updatedAsc':
            items.sort((a, b) => ts(a.updatedAt) - ts(b.updatedAt) || byName(a, b));
            break;
        case 'nameAsc':
        default:
            items.sort(byName);
            break;
    }
    return items;
}

function renderList() {
    if (presetSource === 'library') return renderLibraryList();
    const list = doc.getElementById('np-list');
    if (!list) return;
    const items = filteredPresets();
    list.innerHTML = '';

    // 列表最前永远插入「当前预设」特殊副本卡片（实时反映智绘姬选中项，不参与筛选）
    const currentName = getChatu8CurrentPresetName();
    if (currentName) {
        list.appendChild(buildCurrentSpecialCard(currentName));
    }

    if (items.length === 0) {
        const empty = doc.createElement('div');
        empty.className = 'np-empty';
        empty.textContent = presets.length === 0
            ? '预设列表为空，可在工具箱中导入旧配置'
            : '没有匹配的预设';
        list.appendChild(empty);
        return;
    }

    items.forEach(p => list.appendChild(buildCard(p)));
}

// 解析智绘姬当前选中的预设名：settings.mode → yusheid_<mode>（默认 comfyui）
// 如 mode=comfyui 时键为 yusheid_comfyui，值为 yushe 的 key。
function getChatu8CurrentPresetName() {
    try {
        const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
        if (!chatu8) return null;
        const mode = chatu8.mode || 'comfyui';
        return chatu8['yusheid_' + mode] || null;
    } catch (e) {
        return null;
    }
}

// 智绘姬内置默认预设不可更名（与智绘姬自身判定一致：名为「默认」/「default」时禁止改名）
function isChatu8DefaultPreset(name) {
    return name === '默认' || name === 'default';
}

// 智绘姬 yushe 中是否只剩这一个预设（删了就无预设可选，需禁用删除）
function isOnlyPresetInChatu8(name) {
    try {
        const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
        if (!chatu8 || !chatu8.yushe || !chatu8.yushe[name]) return false;
        return Object.keys(chatu8.yushe).length <= 1;
    } catch (e) {
        return false;
    }
}

/**
 * 打开窗口时，将本地预设的 name 与智绘姬 yushe 的 key 做轻量对齐（自愈）。
 * 场景：用户在智绘姬侧直接改了预设名（绕开本插件），导致本地 presets[].name 失联
 * （指向 yushe 中已不存在的旧名）。若恰好只有一个「孤儿」yushe key 未被任何本地
 * 预设引用，则无歧义地自动重绑该本地预设的 name，使其重新对齐。
 * 多候选 / 无候选时不自动改动（避免误绑，留给未来的失联重绑 UI）。
 * 仅改本地 name，不动智绘姬 yushe。
 */
function reconcilePresetNamesWithChatu8() {
    try {
        const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
        const yushe = (chatu8 && chatu8.yushe) || {};
        const yusheKeys = Object.keys(yushe);
        if (!yusheKeys.length || !presets.length) return;

        // 已被本地预设有效引用的 key
        const referenced = new Set(
            presets.map(p => p.name).filter(n => yusheKeys.includes(n))
        );
        // 未被引用的 yushe key（可候选重绑）
        const orphans = yusheKeys.filter(k => !referenced.has(k));

        let changed = false;
        for (const p of presets) {
            if (yusheKeys.includes(p.name)) continue; // 仍有效，跳过
            if (orphans.length === 1) {
                // 唯一孤儿：无歧义，自动重绑
                p.name = orphans[0];
                p.updatedAt = Date.now();
                changed = true;
                debugLog(`[智绘姬NAI预设切换] 自动重绑失联预设 →「${orphans[0]}」`);
            }
            // 多候选或空：不自动处理
        }
        if (changed) persist();
    } catch (e) {
        errorLog('[智绘姬NAI预设切换] 打开时对齐预设名失败:', e);
    }
}

/**
 * 打开窗口时，确保智绘姬 yushe 里的每个预设在我们配置中都有对应记录：
 * 纯智绘姬预设（本地无记录）自动创建一条本地配置（含 createdAt / updatedAt），
 * 便于排序、收藏、打标签。已有记录的不动。
 */
function ensureAllChatu8PresetsInConfig() {
    try {
        const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
        const yushe = (chatu8 && chatu8.yushe) || {};
        const ownByName = new Map(presets.map(p => [p.name, p]));
        const now = Date.now();
        let added = 0;
        for (const name of Object.keys(yushe)) {
            if (ownByName.has(name)) continue;
            presets.push({
                id: genId(),
                name,
                tags: [],
                favorite: false,
                createdAt: now,
                updatedAt: now,
                sortOrder: presets.length,
            });
            added++;
        }
        if (added > 0) {
            persist();
            debugLog(`[智绘姬NAI预设切换] 自动纳入 ${added} 条纯智绘姬预设到本地配置`);
        }
    } catch (e) {
        errorLog('[智绘姬NAI预设切换] 自动纳入纯智绘姬预设失败:', e);
    }
}

function buildCard(p) {
    const card = doc.createElement('div');
    card.className = 'np-card';
    if (p.name) card.dataset.name = p.name;
    // 收藏预设：底部特殊样式让它更明显
    if (p.favorite) card.classList.add('np-card-fav');
    // 失联预设：本地有配置但智绘姬侧已无对应（已删/改名），加标记便于识别
    if (p.inChatu8 === false) card.classList.add('np-card-orphan');

    // 高亮智绘姬当前选中的预设
    if (p.name && p.name === getChatu8CurrentPresetName()) {
        card.classList.add('np-card-active');
    }

    // 预览图：实时读智绘姬 yushe[name].previewImageId（异步加载）
    const imgWrap = doc.createElement('div');
    imgWrap.className = 'np-card-image';
    card.appendChild(imgWrap);
    if (p.name) {
        getChatu8PreviewImageUrl(p.name).then(url => {
            if (url) {
                const img = doc.createElement('img');
                img.className = 'np-card-img';
                img.alt = p.name;
                img.src = url;
                imgWrap.appendChild(img);
            } else {
                imgWrap.classList.add('np-card-image-empty');
            }
        });
    } else {
        imgWrap.classList.add('np-card-image-empty');
    }

    const name = doc.createElement('div');
    name.className = 'np-card-name';
    name.textContent = p.name || '(未命名)';
    card.appendChild(name);

    if (p.tags && p.tags.length) {
        const tagWrap = doc.createElement('div');
        tagWrap.className = 'np-card-tags';
        p.tags.forEach(t => {
            const tEl = doc.createElement('span');
            tEl.className = 'np-card-tag';
            tEl.textContent = t;
            tagWrap.appendChild(tEl);
        });
        card.appendChild(tagWrap);
    }

    const actions = doc.createElement('div');
    actions.className = 'np-card-actions';

    const isCurrent = p.name && p.name === getChatu8CurrentPresetName();

    // 红心收藏：可独立筛选；纯智绘姬预设首次收藏即纳入我们配置
    const favBtn = doc.createElement('button');
    favBtn.className = 'np-fav-btn' + (p.favorite ? ' np-fav-on' : '');
    favBtn.textContent = p.favorite ? '♥' : '♡';
    favBtn.title = p.favorite ? '取消收藏' : '收藏';
    favBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleFavorite(p.id, p.name);
    });
    actions.appendChild(favBtn);

    const applyBtn = doc.createElement('button');
    applyBtn.className = 'btn-primary np-card-btn';
    applyBtn.textContent = '应用';
    // 当前预设无需应用；智绘姬侧已无此预设（失联）也无法应用
    const orphan = !p.inChatu8;
    applyBtn.disabled = isCurrent || orphan;
    if (orphan) applyBtn.title = '智绘姬中已无此预设，无法应用';
    // 始终绑定 click：当前预设靠 disabled 阻止点击，这样局部刷新切换 disabled 后
    // 旧当前卡即可立即响应，无需重新绑监听。
    applyBtn.addEventListener('click', () => applyPreset(p));
    actions.appendChild(applyBtn);

    // 编辑：始终提供（纯智绘姬预设按 name 首次建标签即纳入我们配置）
    const editBtn = doc.createElement('button');
    editBtn.className = 'btn-secondary np-card-btn';
    editBtn.textContent = '编辑';
    editBtn.addEventListener('click', () => openEditor(p.id, p.name));
    actions.appendChild(editBtn);

    // 删除：只要智绘姬 yushe 中存在该预设就提供（含纯智绘姬预设）
    // 仅剩一个预设时禁用（置灰），避免删空导致无预设可选
    if (p.name) {
        const delBtn = doc.createElement('button');
        delBtn.className = 'btn-secondary np-card-btn';
        delBtn.textContent = '删除';
        delBtn.disabled = isOnlyPresetInChatu8(p.name);
        delBtn.addEventListener('click', () => deletePreset(p.id, p.name));
        actions.appendChild(delBtn);
    }

    card.appendChild(actions);
    return card;
}

// 列表最前的「当前预设」特殊副本卡片：实时反映智绘姬选中项。
// 它独立于其余卡片——原当前预设卡片仍在列表中并保持高亮，本卡只是其副本视图。
// 本卡始终提供编辑/删除（按 name，含纯智绘姬预设）；仅剩一个预设时删除按钮置灰禁用。
function buildCurrentSpecialCard(currentName) {
    const card = doc.createElement('div');
    card.className = 'np-card np-card-current-special np-card-pinned';

    // 预览图（与 buildCard 同逻辑）
    const imgWrap = doc.createElement('div');
    imgWrap.className = 'np-card-image';
    card.appendChild(imgWrap);
    getChatu8PreviewImageUrl(currentName).then(url => {
        if (url) {
            const img = doc.createElement('img');
            img.className = 'np-card-img';
            img.alt = currentName;
            img.src = url;
            imgWrap.appendChild(img);
        } else {
            imgWrap.classList.add('np-card-image-empty');
        }
    });

    const name = doc.createElement('div');
    name.className = 'np-card-name';
    name.textContent = currentName;
    card.appendChild(name);

    // 若当前预设也在我们的库中，显示其标签
    const own = presets.find(p => p.name === currentName);
    // 当前预设若同时被收藏，叠加红底（与普通卡一致，fav 样式不占边框故可与 pinned 共存）
    if (own && own.favorite) card.classList.add('np-card-fav');
    if (own && own.tags && own.tags.length) {
        const tagWrap = doc.createElement('div');
        tagWrap.className = 'np-card-tags';
        own.tags.forEach(t => {
            const tEl = doc.createElement('span');
            tEl.className = 'np-card-tag';
            tEl.textContent = t;
            tagWrap.appendChild(tEl);
        });
        card.appendChild(tagWrap);
    }

    const actions = doc.createElement('div');
    actions.className = 'np-card-actions';

    // 红心收藏：与列表卡一致（纯智绘姬当前预设首次收藏即纳入我们配置）
    const favOn = !!(own && own.favorite);
    const favBtn = doc.createElement('button');
    favBtn.className = 'np-fav-btn' + (favOn ? ' np-fav-on' : '');
    favBtn.textContent = favOn ? '♥' : '♡';
    favBtn.title = favOn ? '取消收藏' : '收藏';
    favBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleFavorite(own ? own.id : null, currentName);
    });
    actions.appendChild(favBtn);

    // 应用：当前预设已是选中态，禁用（保持可见以表明其状态）
    const applyBtn = doc.createElement('button');
    applyBtn.className = 'btn-primary np-card-btn';
    applyBtn.textContent = '应用';
    applyBtn.disabled = true;
    actions.appendChild(applyBtn);

    // 编辑：始终提供（按 name；纯智绘姬预设首次编辑即纳入我们配置）
    const editBtn = doc.createElement('button');
    editBtn.className = 'btn-secondary np-card-btn';
    editBtn.textContent = '编辑';
    editBtn.addEventListener('click', () => openEditor(own ? own.id : null, currentName));
    actions.appendChild(editBtn);

    // 删除：始终提供（按 name，含纯智绘姬预设）；仅剩一个预设时禁用（置灰）
    const delBtn = doc.createElement('button');
    delBtn.className = 'btn-secondary np-card-btn';
    delBtn.textContent = '删除';
    delBtn.disabled = isOnlyPresetInChatu8(currentName);
    delBtn.addEventListener('click', () => deletePreset(own ? own.id : null, currentName));
    actions.appendChild(delBtn);

    card.appendChild(actions);
    return card;
}

/* ============ 编辑弹层 ============ */

function openEditor(id, name) {
    editingId = id;
    editingName = name || null;
    pendingImagePayload = null;
    pendingRemoveImage = false;
    const mask = doc.getElementById('np-modal-mask');
    const title = doc.getElementById('np-modal-title');
    const fName = doc.getElementById('np-f-name');

    const p = id ? presets.find(x => x.id === id) : null;
    title.textContent = p ? '编辑预设' : '编辑预设（首次建标签）';
    fName.value = p?.name || name || '';
    // 智绘姬内置默认预设不可更名：禁用名称输入框并提示（仍可编辑标签/收藏）
    const isDefault = isChatu8DefaultPreset(p?.name || name || '');
    fName.disabled = isDefault;
    fName.style.opacity = isDefault ? '0.6' : '';
    fName.title = isDefault ? '智绘姬默认预设不可更名' : '';
    editingTags = p?.tags ? [...p.tags] : [];
    renderTagEditor();
    // 显示已有预览图（实时读智绘姬 yushe[name].previewImageId）
    // 用会话标记守卫：避免异步读取晚于用户的更换/上传操作，把新图覆盖回旧图（闪回 bug）
    const session = ++editorSession;
    const existingUrl = (name && extension_settings[CHATU8_SETTINGS_KEY]?.yushe?.[name]?.previewImageId)
        ? getChatu8PreviewImageUrl(name)
        : null;
    if (existingUrl && typeof existingUrl.then === 'function') {
        existingUrl.then(url => { if (session === editorSession) renderEditorDropzone(url); });
    } else {
        renderEditorDropzone(existingUrl);
    }
    // 预填正/负提示词（实时读智绘姬 yushe[name]）
    const fPos = doc.getElementById('np-f-positive');
    const fNeg = doc.getElementById('np-f-negative');
    const yusheEntry = (name && extension_settings[CHATU8_SETTINGS_KEY]?.yushe?.[name]) || {};
    if (fPos) fPos.value = yusheEntry.fixedPrompt || '';
    if (fNeg) fNeg.value = yusheEntry.negativePrompt || '';
    mask.style.display = 'flex';
    fName.focus();
}

// 若当前停留在图片管理 tab，关闭弹层后顺带刷新（期间可能在别处生成了新图）
function refreshImageManagerIfActive() {
    const active = doc.querySelector('.content-area .view-section.active');
    if (active && active.id === 'view-vibe') {
        try { renderImageManagerOnDemand(doc); } catch (e) { /* 不影响主流程 */ }
    }
}

function closeEditor() {
    const mask = doc.getElementById('np-modal-mask');
    mask.style.display = 'none';
    editingId = null;
    editingTags = [];
    refreshImageManagerIfActive();
}

// 编辑弹层内的标签芯片编辑器：已选芯片区 + 可点选标签池（多选，横向流式）
function renderTagEditor() {
    const box = doc.getElementById('np-f-tags');
    const search = doc.getElementById('np-f-tag-search');
    const pool = doc.getElementById('np-f-tag-pool');
    const countEl = doc.getElementById('np-f-tag-count');
    if (!box || !pool) return;

    // 1) 已选标签芯片区（可移除）
    box.innerHTML = '';
    if (editingTags.length === 0) {
        const empty = doc.createElement('span');
        empty.className = 'np-tag-editor-empty';
        empty.textContent = '尚未选择标签';
        box.appendChild(empty);
    } else {
        editingTags.forEach((tag, idx) => {
            const chip = doc.createElement('span');
            chip.className = 'np-tag-chip';
            chip.textContent = tag;
            const x = doc.createElement('span');
            x.className = 'np-tag-chip-x';
            x.textContent = ' ×';
            x.addEventListener('click', () => {
                editingTags.splice(idx, 1);
                renderTagEditor();
            });
            chip.appendChild(x);
            box.appendChild(chip);
        });
    }

    // 2) 标签池：标签库全部标签，按搜索词过滤，点击切换选中
    const kw = (search && search.value || '').trim().toLowerCase();
    const poolTags = tagLib
        .filter(t => !kw || t.name.toLowerCase().includes(kw))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    pool.innerHTML = '';
    if (poolTags.length === 0) {
        const empty = doc.createElement('span');
        empty.className = 'np-tag-pool-empty';
        empty.textContent = kw ? '无匹配标签' : '暂无标签（可在下方新建）';
        pool.appendChild(empty);
    } else {
        poolTags.forEach(t => {
            const chip = doc.createElement('span');
            const selected = editingTags.includes(t.name);
            chip.className = 'np-tag-pool-chip' + (selected ? ' selected' : '');
            chip.textContent = t.name;
            chip.addEventListener('click', () => {
                const i = editingTags.indexOf(t.name);
                if (i >= 0) editingTags.splice(i, 1);
                else editingTags.push(t.name);
                renderTagEditor();
            });
            pool.appendChild(chip);
        });
    }

    if (countEl) {
        countEl.textContent = `已选 ${editingTags.length} / 共 ${tagLib.length}`;
    }

    // 搜索框：输入即过滤标签池
    if (search) {
        search.oninput = () => renderTagEditor();
    }
    // 全选：当前过滤结果全部纳入
    const allBtn = doc.getElementById('np-f-tag-all');
    if (allBtn) allBtn.onclick = () => {
        const kw2 = (search && search.value || '').trim().toLowerCase();
        tagLib
            .filter(t => !kw2 || t.name.toLowerCase().includes(kw2))
            .forEach(t => { if (!editingTags.includes(t.name)) editingTags.push(t.name); });
        renderTagEditor();
    };
    // 清空：移除全部已选
    const clearBtn = doc.getElementById('np-f-tag-clear');
    if (clearBtn) clearBtn.onclick = () => {
        editingTags = [];
        renderTagEditor();
    };
    // 新建并选中
    const addBtn = doc.getElementById('np-f-tag-add');
    if (addBtn) addBtn.onclick = addEditingTag;
    const input = doc.getElementById('np-f-tag-input');
    if (input) {
        input.onkeydown = (e) => {
            if (e.key === 'Enter') { e.preventDefault(); addEditingTag(); }
        };
    }
}

function addEditingTag() {
    const input = doc.getElementById('np-f-tag-input');
    if (!input) return;
    const tag = input.value.trim();
    if (!tag) return;
    if (!editingTags.includes(tag)) editingTags.push(tag);
    input.value = '';
    renderTagEditor();
    input.focus();
}

async function onSave() {
    const fName = doc.getElementById('np-f-name');

    let name = fName.value.trim();
    if (!name) {
        fName.focus();
        return;
    }
    const tags = [...editingTags];

    if (editingId) {
        const p = presets.find(x => x.id === editingId);
        if (p) {
            // 智绘姬内置默认预设不可更名：忽略名称改动，保持原名（仅允许编辑标签）
            if (isChatu8DefaultPreset(p.name)) {
                name = p.name;
            }
            const oldName = p.name;
            if (name !== oldName) {
                // 先把本地 name 更新并落盘（本地配置权威），避免改名后本地仍是旧名导致失联
                p.name = name;
                p.tags = tags;
                p.updatedAt = Date.now();
                persist();
                editingName = name; // 同步锚点，供预览图操作使用新 key
                // 再同步智绘姬侧：迁移 yushe key + 模式指针
                const res = renameChatu8Preset(oldName, name);
                if (res.conflict) {
                    // 目标名在智绘姬已存在：回滚本地 name 并提示，保留弹层让用户改
                    p.name = oldName;
                    p.updatedAt = Date.now();
                    persist();
                    showToast(doc, `智绘姬中已存在名为「${name}」的预设，请换一个名字。`, 'error');
                    fName.focus();
                    fName.select();
                    return;
                }
                if (!res.ok) {
                    // 智绘姬侧不存在该预设（纯本地残留），本地已更新即可，仅留日志
                    errorLog(`[智绘姬NAI预设切换] 智绘姬中不存在预设「${oldName}」，仅更新本地名称`);
                }
            } else {
                // 未改名：正常保存标签
                p.tags = tags;
                p.updatedAt = Date.now();
                persist();
            }
        }
    } else {
        // 按 name 查找：纯智绘姬预设首次建标签时复用已有配置项，避免重复
        const existing = presets.find(x => x.name === name);
        if (existing) {
            existing.tags = tags;
            existing.updatedAt = Date.now();
        } else {
            presets.push({
                id: genId(),
                name,
                tags,
                createdAt: Date.now(),
                updatedAt: Date.now(),
                sortOrder: presets.length,
            });
        }
    }

    persist();

    // 预览图同步：拖图/移除仅改本地预览，直到此处（点「保存」）才真正写入智绘姬。
    // 优先处理「上传新图」，覆盖「移除标记」；两者皆无则不动。
    try {
        // 正/负提示词写回智绘姬 yushe[name]（与预览图同一次 saveSettings 落盘）
        const fPos = doc.getElementById('np-f-positive');
        const fNeg = doc.getElementById('np-f-negative');
        const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
        if (chatu8 && chatu8.yushe) {
            chatu8.yushe[name] = chatu8.yushe[name] || {};
            if (fPos) chatu8.yushe[name].fixedPrompt = (fPos.value || '').trim();
            if (fNeg) chatu8.yushe[name].negativePrompt = (fNeg.value || '').trim();
            // 若编辑的正是当前应用预设，同步刷新智绘姬面板文本框（change 切指针 + 直接回填文本框）
            if (name && getChatu8CurrentPresetName() === name) {
                triggerChatu8PresetChange(name);
                syncChatu8PromptFields(name);
            }
        }
        if (pendingImagePayload) {
            const res = await uploadPreviewImage(name, pendingImagePayload);
            if (res) renderEditorDropzone(res.path);
        } else if (pendingRemoveImage) {
            const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
            if (chatu8?.yushe?.[name]) delete chatu8.yushe[name].previewImageId;
        }
        saveSettings();
    } catch (e) {
        errorLog('[智绘姬NAI预设切换] 保存预览图失败:', e);
    }
    pendingImagePayload = null;
    pendingRemoveImage = false;

    registerTags(tags); // 同步标签库：编辑弹层里手动新增的标签也纳入独立标签库
    closeEditor();
    renderAll();
}

async function deletePreset(id, name) {
    // 优先按 id 定位；纯智绘姬预设（未纳入我们配置）仅有 name，无 id
    let p = id ? presets.find(x => x.id === id) : null;
    if (!p && name) p = presets.find(x => x.name === name);
    const targetName = (p && p.name) || name;
    if (!targetName) return;
    const confirmed = await confirmWithDialog(doc, {
        title: '删除预设',
        message: `确定删除预设「${targetName}」？`,
        hint: '这会同时删除智绘姬中对应的预设条目，不可恢复。',
        confirmText: '删除',
    });
    if (!confirmed) return;

    // 若删除的是当前预设：先在删除前挑出下一个要应用的预设名（删除后 yushe 里就没它了）
    const wasCurrent = getChatu8CurrentPresetName() === targetName;
    const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
    const nextName = wasCurrent && chatu8 && chatu8.yushe
        ? Object.keys(chatu8.yushe)
            .filter(n => n !== targetName)
            .sort((a, b) => a.localeCompare(b, 'zh'))[0] || null
        : null;

    presets = presets.filter(x => x.id !== id && x.name !== targetName);
    // 真正删除智绘姬 yushe 里的关联条目（删除即真的删除，而非仅移除本地配置）
    deleteChatu8Preset(targetName);
    persist();

    if (nextName) {
        // 删除当前预设后手动应用下一个，避免智绘姬当前预设变空（它不会自动跳选）
        await applyPreset({ name: nextName });
    }
    // 无论是否当前预设，都重建本插件列表：列表以 mergePresetViews 为准，
    // 必须全量重建才能把已从 yushe/presets 移除的项从列表里清掉
    // （applyPreset 只做局部刷新，不会重建列表）。
    renderAll();
}

/**
 * 真正删除智绘姬 yushe 中的预设条目：
 * 1) 删除 yushe[name] 整条数据；
 * 2) 清空所有指向该名的模式指针（yusheid_*），避免下拉选中已不存在的预设；
 * 3) 若该条目有 previewImageId，顺带移除 configImageStorage 中对应的图片引用；
 * 4) saveSettings 落盘并即时刷新智绘姬预设下拉 UI。
 * 运行在父窗口上下文（document 即主 doc）。
 */
function deleteChatu8Preset(name) {
    try {
        const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
        if (!chatu8 || !chatu8.yushe || !chatu8.yushe[name]) {
            // 本地有记录但智绘姬侧已无对应条目，无需操作
            return;
        }
        const entry = chatu8.yushe[name] || {};
        const previewId = entry.previewImageId;
        delete chatu8.yushe[name];
        // 清空指向被删预设的模式指针
        for (const key in chatu8) {
            if (key.startsWith('yusheid_') && chatu8[key] === name) {
                chatu8[key] = '';
            }
        }
        // 清理配套预览图引用
        if (previewId && chatu8.configImageStorage && chatu8.configImageStorage[previewId]) {
            delete chatu8.configImageStorage[previewId];
        }
        saveSettings();
        refreshChatu8PresetSelectors();
    } catch (e) {
        errorLog('[智绘姬NAI预设切换] 删除智绘姬预设条目失败:', e);
    }
}

/* ============ 标签管理 ============ */

function tagUsageCount(tag) {
    if (presetSource === 'library') return libraryTagUsageCount(tag);
    return presets.filter(p => (p.tags || []).includes(tag)).length;
}

function openTagManager() {
    const mask = doc.getElementById('np-tag-mask');
    if (!mask) return;
    renderTagManager();
    mask.style.display = 'flex';
}

function closeTagManager() {
    const mask = doc.getElementById('np-tag-mask');
    if (mask) mask.style.display = 'none';
    refreshImageManagerIfActive();
}

function renderTagManager() {
    const list = doc.getElementById('np-tag-list');
    if (!list) return;

    const tags = collectTags();
    list.innerHTML = '';
    if (tags.length === 0) {
        const empty = doc.createElement('div');
        empty.className = 'np-empty';
        empty.textContent = '暂无标签，可在下方直接新建（无需关联预设）';
        list.appendChild(empty);
    } else {
        tags.forEach(tag => {
            const row = doc.createElement('div');
            row.className = 'np-tag-manage-row';

            const name = doc.createElement('span');
            name.className = 'np-tag-manage-name';
            name.textContent = `${tag}（${tagUsageCount(tag)}）`;
            row.appendChild(name);

            const renameBtn = doc.createElement('button');
            renameBtn.className = 'btn-secondary np-tag-manage-btn';
            renameBtn.textContent = '改名';
            renameBtn.addEventListener('click', () => onTagRename(tag));
            row.appendChild(renameBtn);

            const delBtn = doc.createElement('button');
            delBtn.className = 'btn-secondary np-tag-manage-btn';
            delBtn.textContent = '删除';
            delBtn.addEventListener('click', () => onTagDelete(tag));
            row.appendChild(delBtn);

            list.appendChild(row);
        });
    }
}

// 新建独立标签（无需关联任何预设，直接写入标签库）
function onTagCreate() {
    if (presetSource === 'library') return onLibraryTagCreate();
    const input = doc.getElementById('np-tag-new-name');
    if (!input) return;
    const tag = input.value.trim();
    if (!tag) { input.focus(); return; }
    if (tagLib.some(t => t.name === tag)) {
        input.value = '';
        input.focus();
        return; // 已存在则不重复添加
    }
    tagLib.push({ name: tag, createdAt: Date.now() });
    input.value = '';
    persistTags();
    renderTagManager();
    renderAll();
}

// 改名：同步更新标签库 + 所有预设中的引用（若 new 已存在则合并去重）
function onTagRename(oldTag) {
    if (presetSource === 'library') return onLibraryTagRename(oldTag);
    const next = prompt(`将标签「${oldTag}」改名为：`, oldTag);
    if (next === null) return;
    const newTag = next.trim();
    if (!newTag || newTag === oldTag) return;

    const oldEntry = tagLib.find(t => t.name === oldTag);
    const newExists = tagLib.some(t => t.name === newTag);
    if (newExists) {
        // 目标已存在：删除旧库项，并把所有预设引用重映射
        tagLib = tagLib.filter(t => t.name !== oldTag);
    } else if (oldEntry) {
        oldEntry.name = newTag;
    }

    for (const p of presets) {
        if (!p.tags) continue;
        if (p.tags.includes(oldTag)) {
            p.tags = p.tags
                .filter(t => t !== oldTag)
                .concat(p.tags.includes(newTag) ? [] : [newTag]);
            p.updatedAt = Date.now();
        }
    }
    persist();
    persistTags();
    renderTagManager();
    renderAll();
}

// 删除：从标签库移除，并从所有预设中移除该引用
async function onTagDelete(tag) {
    if (presetSource === 'library') return onLibraryTagDelete(tag);
    const confirmed = await confirmWithDialog(doc, {
        title: '删除标签',
        message: `删除标签「${tag}」？`,
        hint: `它将从所有 ${tagUsageCount(tag)} 个预设中移除。`,
        confirmText: '删除',
    });
    if (!confirmed) return;
    tagLib = tagLib.filter(t => t.name !== tag);
    for (const p of presets) {
        if (p.tags) p.tags = p.tags.filter(t => t !== tag);
    }
    persist();
    persistTags();
    renderTagManager();
    renderAll();
}

/* ============ 应用（真正落地：切换智绘姬当前预设） ============ */

// 在当前筛选范围内随机应用一个预设（排除智绘姬侧已失联的卡片）
function randomApplyInRange() {
    if (presetSource === 'library') return randomApplyLibraryInRange();
    // 复用当前筛选结果：标签 + 收藏 + 搜索 + 排序后的集合
    const pool = filteredPresets().filter(p => p.inChatu8 !== false && p.name);
    if (pool.length === 0) {
        showToast(doc, '当前筛选范围内没有可应用的预设');
        return;
    }
    const pick = pool[Math.floor(Math.random() * pool.length)];
    debugLog(`[智绘姬NAI预设切换] 随机应用：从 ${pool.length} 个候选中选中「${pick.name}」`);
    applyPreset(pick);
    showToast(doc, `已随机应用：${pick.name}`, 'success');
}

// 触发智绘姬预设下拉的 change：这是它内部切换/重载当前预设的唯一入口
// （智绘姬自己的可视化选择器也是 select.value=name + trigger('change')），
// 它会从 yushe[name] 重新读取并刷新面板里的提示词文本框。
// 应用预设、以及编辑保存了当前预设的提示词后，都需要它让面板即时反映最新数据。
function triggerChatu8PresetChange(name) {
    try {
        const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
        const mode = (chatu8 && chatu8.mode) || 'comfyui';
        const selectId = 'yusheid' + (mode === 'sd' ? '' : '_' + mode);
        const presetSelect = document.getElementById(selectId);
        if (presetSelect) {
            presetSelect.value = name;
            presetSelect.dispatchEvent(new Event('change', { bubbles: true }));
        }
    } catch (e) {
        errorLog('[智绘姬NAI预设切换] 触发智绘姬预设 change 失败:', e);
    }
}

// 把 yushe[name] 的提示词直接回填到智绘姬面板文本框（按 mode 拼 id 后缀），
// 并 dispatch input/change 让智绘姬内部监听（token 计数、unsaved 标记等）感知。
// 仅当对应面板元素存在时才填——面板未打开时静默跳过（开面板即见，无需回填）。
function syncChatu8PromptFields(name) {
    try {
        const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
        const entry = chatu8?.yushe?.[name];
        if (!entry) return;
        const mode = chatu8.mode || 'comfyui';
        const suffix = mode === 'sd' ? '' : '_' + mode; // sd 无后缀，其余加 _<mode>
        const map = [
            ['fixedPrompt' + suffix, entry.fixedPrompt || ''],
            ['fixedPrompt_end' + suffix, entry.fixedPrompt_end || ''],
            ['negativePrompt' + suffix, entry.negativePrompt || ''],
        ];
        map.forEach(([id, val]) => {
            const el = document.getElementById(id);
            if (!el) return;
            if (el.value === val) return; // 已一致则不触发事件，避免无谓刷新
            el.value = val;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
        });
    } catch (e) {
        errorLog('[智绘姬NAI预设切换] 回填智绘姬提示词文本框失败:', e);
    }
}

async function applyPreset(p) {
    if (!p || !p.name) return;
    const name = p.name;

    // 我们不存储提示词/图片，这些一直都在智绘姬 yushe[name] 里。
    // 应用 = 仅把「当前预设」指针切到该 name，不改动 yushe[name] 本身。
    const chatu8 = extension_settings[CHATU8_SETTINGS_KEY];
    if (!chatu8 || typeof chatu8 !== 'object' || !chatu8.yushe || !chatu8.yushe[name]) {
        errorLog(`[智绘姬NAI预设切换] 智绘姬中不存在预设「${name}」，无法应用。`);
        return;
    }

    const mode = chatu8.mode || 'comfyui';
    chatu8['yusheid_' + mode] = name;

    // 触发智绘姬预设下拉的 change + 直接回填面板文本框：
    // change 负责切指针，syncChatu8PromptFields 负责把最新提示词填进文本框，
    // 两者配合确保面板（若开着）即时显示切到的预设内容。
    triggerChatu8PresetChange(name);
    syncChatu8PromptFields(name);

    // 4) 持久化（避免刷新后丢失当前预设）
    try { saveSettings(); } catch (e) { errorLog('[智绘姬NAI预设切换] saveSettings 失败', e); }

    debugLog(`[智绘姬NAI预设切换] 已应用预设「${name}」到智绘姬`);
    refreshCurrentPresetUi(name); // 局部刷新：仅切换新旧当前卡高亮 + 替换最前特殊卡
}

function copyToClipboard(text) {
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
        } else {
            fallbackCopy(text);
        }
    } catch (e) {
        fallbackCopy(text);
    }
}

function fallbackCopy(text) {
    const ta = doc.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    doc.body.appendChild(ta);
    ta.select();
    try { doc.execCommand('copy'); } catch (e) { errorLog('复制失败', e); }
    ta.remove();
}

/* ============ 持久化 ============ */

// 切换收藏（红心）：纯智绘姬预设（无本地记录）首次收藏时纳入我们配置
function toggleFavorite(id, name) {
    if (!name) return;
    let target = id ? presets.find(x => x.id === id) : null;
    if (!target) target = presets.find(x => x.name === name);

    if (!target) {
        // 纯智绘姬预设：先建一条本地记录再收藏
        target = {
            id: `np_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            name,
            tags: [],
            favorite: true,
            createdAt: Date.now(),
            updatedAt: Date.now(),
        };
        presets.push(target);
    } else {
        target.favorite = !target.favorite;
        target.updatedAt = Date.now();
    }

    persist();
    // 局部刷新：收藏状态变化会影响「❤ 收藏」筛选与卡片底部样式，无需全量重建
    renderList();
}

function persist() {
    configManager.setNaiPresets(presets);
}

// 落盘标签库（独立顶层键 nai_preset_config.tags）
function persistTags() {
    configManager.setNaiTags(tagLib);
}

// 把一组标签名注册进标签库（去重），用于预设编辑/保存时同步标签来源
function registerTags(tagNames) {
    let changed = false;
    for (const name of tagNames) {
        if (name && !tagLib.some(t => t.name === name)) {
            tagLib.push({ name, createdAt: Date.now() });
            changed = true;
        }
    }
    if (changed) persistTags();
}

/* ============ 提示词库模式（type: 'image'）与双数据源切换 ============ */

function wirePresetSourceSyncEvents() {
    if (eventsWired) return;
    eventsWired = true;
    window.addEventListener(PROMPT_LIBRARY_EVENT, () => {
        if (!doc || !doc.body || presetSource !== 'library') return;
        renderAll();
    });
    window.addEventListener('ccore-image-config-changed', () => {
        if (!doc || !doc.body) return;
        applyNavVisibilityWithSource();
        if (presetSource === 'library') {
            refreshCurrentLibraryPresetUi(getLibraryDefaultPresetId());
        }
    });
    window.addEventListener('ccore-voice-config-changed', () => {
        if (!doc || !doc.body) return;
        applyNavVisibilityWithSource();
    });
}

export function switchImageStudioTab(iframeDocument, targetView, opts = {}) {
    const d = iframeDocument || doc;
    if (!d || !targetView) return;
    let resolvedView = targetView;
    let resolvedOpts = opts && typeof opts === 'object' ? { ...opts } : {};
    if (resolvedView === 'view-voices') {
        resolvedView = 'view-characters';
        resolvedOpts.charTab = 'voice';
    }
    if (d === doc) {
        if (resolvedView === 'view-characters' && resolvedOpts.charTab) {
            setImageCharacterDetailTab(resolvedOpts.charTab);
        }
        activateStudioView(resolvedView);
        return;
    }
    const navItem = d.querySelector(`.main-nav .nav-item[data-target="${resolvedView}"]`);
    const section = d.getElementById(resolvedView);
    if (!navItem || !section) return;
    d.querySelectorAll('.main-nav .nav-item').forEach(i => i.classList.toggle('active', i === navItem));
    d.querySelectorAll('.main-nav .nav-group').forEach(g => g.classList.remove('active'));
    const grp = navItem.closest('.nav-group');
    if (grp) {
        grp.classList.add('active');
        grp.classList.add('expanded');
    }
    d.querySelectorAll('.content-area .view-section').forEach(s => s.classList.toggle('active', s === section));
}

function applyNavVisibilityWithSource() {
    const {
        hasImageFeature,
        hasVoiceFeature,
        showCharacters,
        showOutfits,
        showSettingsGroup,
    } = getStudioFeatureFlags();

    const imageGroup = doc.querySelector('.main-nav .nav-group[data-group="image"]');
    if (imageGroup) {
        imageGroup.style.display = hasImageFeature ? '' : 'none';
    }
    const showReadTab = hasImageFeature && hasChatu8MediaSource() && getMediaSource() === 'chatu8';
    const readNavItem = doc.querySelector('.main-nav .nav-item[data-target="view-read"]');
    if (readNavItem) {
        readNavItem.style.display = showReadTab ? '' : 'none';
    }
    const voiceNavItem = doc.querySelector('.main-nav .nav-item[data-target="view-voice-manager"]');
    if (voiceNavItem) {
        voiceNavItem.style.display = hasVoiceFeature ? '' : 'none';
    }
    const charNavItem = doc.querySelector('.main-nav .nav-item[data-target="view-characters"]');
    if (charNavItem) {
        charNavItem.style.display = showCharacters ? '' : 'none';
    }
    const outfitNavItem = doc.querySelector('.main-nav .nav-item[data-target="view-outfits"]');
    if (outfitNavItem) {
        outfitNavItem.style.display = showOutfits ? '' : 'none';
    }
    const settingsGroup = doc.querySelector('.main-nav .nav-group[data-group="settings"]');
    if (settingsGroup) {
        settingsGroup.style.display = showSettingsGroup ? '' : 'none';
    }
    const divider = doc.querySelector('.main-nav .nav-divider');
    if (divider) {
        divider.style.display = hasVoiceFeature ? '' : 'none';
    }

    let activeSection = doc.querySelector('.content-area .view-section.active');
    const navEntries = getNavEntries();
    const activeEntry = activeSection ? navEntries.find(e => e.viewId === activeSection.id) : null;
    if (!activeEntry || !isNavEntryVisible(activeEntry)) {
        const vibeEntry = navEntries.find(e => e.viewId === 'view-vibe');
        const fallback = (activeSection?.id === 'view-read' && isNavEntryVisible(vibeEntry))
            ? vibeEntry
            : navEntries.find(isNavEntryVisible);
        if (fallback && fallback.viewId !== activeSection?.id) {
            activateStudioView(fallback.viewId);
            return;
        }
    }
    const target = activeSection ? activeSection.id.replace(/^view-/, '') : 'preset';
    const hasChatu8 = hasChatu8PresetSource();
    if (!hasChatu8 && presetSource === 'chatu8') {
        presetSource = 'library';
    }
    doc.querySelectorAll('.app-header [data-nav]').forEach(b => {
        const nav = b.getAttribute('data-nav');
        if (nav === 'media') {
            const onMediaTab = target === 'vibe' || target === 'fav' || target === 'read';
            const mediaSrc = getMediaSource();
            b.style.display = (onMediaTab && hasChatu8MediaSource()) ? 'inline-block' : 'none';
            b.textContent = mediaSrc === 'chatu8' ? '源：智绘姬' : '源：本插件';
            b.classList.toggle('btn-primary', mediaSrc === 'chatu8');
            b.classList.toggle('btn-secondary', mediaSrc !== 'chatu8');
            return;
        }
        if (nav !== target) {
            b.style.display = 'none';
            return;
        }
        if (nav === 'preset') {
            if (b.id === 'np-preset-source-toggle') {
                b.style.display = hasChatu8 ? 'inline-block' : 'none';
                b.textContent = presetSource === 'chatu8' ? '源：智绘姬' : '源：提示词库';
                b.classList.toggle('btn-primary', presetSource === 'chatu8');
                b.classList.toggle('btn-secondary', presetSource !== 'chatu8');
            } else if (b.id === 'np-preset-new') {
                b.style.display = presetSource === 'library' ? 'inline-block' : 'none';
            } else if (b.id === 'np-import-tags' || b.id === 'np-export-tags') {
                b.style.display = presetSource === 'chatu8' ? 'inline-block' : 'none';
            } else {
                b.style.display = 'inline-block';
            }
        } else if (nav === 'vibe' && b.id === 'np-chat-scan') {
            b.style.display = getMediaSource() === 'chatu8' ? 'inline-block' : 'none';
        } else {
            b.style.display = 'inline-block';
        }
    });
    const groupSel = doc.getElementById('np-preset-group-filter');
    if (groupSel) {
        groupSel.style.display = presetSource === 'library' ? '' : 'none';
    }
    renderMobileSubbar(activeSection?.id || '');
}

function bindPresetSourceControls() {
    const toggleBtn = doc.getElementById('np-preset-source-toggle');
    if (toggleBtn) {
        toggleBtn.addEventListener('click', () => {
            if (!hasChatu8PresetSource()) {
                presetSource = 'library';
                applyNavVisibilityWithSource();
                return;
            }
            presetSource = presetSource === 'library' ? 'chatu8' : 'library';
            try { localStorage.setItem(PRESET_SOURCE_KEY, presetSource); } catch { /* 忽略 */ }
            activeTags = [];
            favOnly = false;
            if (presetSource === 'chatu8') {
                presets = configManager.getNaiPresets().map(p => ({ ...p }));
                tagLib = configManager.getNaiTags().map(t => ({ ...t }));
                reconcilePresetNamesWithChatu8();
                ensureAllChatu8PresetsInConfig();
            }
            applyNavVisibilityWithSource();
            renderAll();
            showToast(doc, `已切换预设数据源：${presetSource === 'library' ? '提示词库' : '智绘姬'}`, 'info');
        });
    }

    const newPresetBtn = doc.getElementById('np-preset-new');
    if (newPresetBtn) {
        newPresetBtn.addEventListener('click', () => {
            openLibraryPresetEditor(null);
        });
    }

    const groupFilter = doc.getElementById('np-preset-group-filter');
    if (groupFilter) {
        groupFilter.addEventListener('change', () => {
            activeGroupId = groupFilter.value || '';
            renderList();
        });
    }

    const mediaToggleBtn = doc.getElementById('np-media-source-toggle');
    if (mediaToggleBtn) {
        mediaToggleBtn.addEventListener('click', () => {
            if (!hasChatu8MediaSource()) {
                setMediaSource('ccore');
                applyNavVisibilityWithSource();
                return;
            }
            const next = getMediaSource() === 'ccore' ? 'chatu8' : 'ccore';
            setMediaSource(next);
            applyNavVisibilityWithSource();
            try { refreshImageFavorites(doc); } catch { /* 忽略 */ }
            try { refreshReadMode(); } catch { /* 忽略 */ }
            try {
                const active = doc.querySelector('.content-area .view-section.active');
                if (active?.id === 'view-vibe') renderImageManagerOnDemand(doc);
            } catch { /* 忽略 */ }
            showToast(doc, `已切换媒体数据源：${next === 'ccore' ? '本插件' : '智绘姬'}`, 'info');
        });
    }
}

function bindChatu8PresetImporterButton() {
    const rebuildIdxBtn = doc.getElementById('np-rebuild-media-index');
    if (rebuildIdxBtn) {
        rebuildIdxBtn.addEventListener('click', () => {
            const resultEl = doc.getElementById('np-tools-result');
            openMediaIndexRebuilder(doc, {
                onSummary: (msg, isErr) => {
                    if (resultEl) showToolsResult(resultEl, msg, Boolean(isErr));
                },
                onRebuilt: () => {
                    try {
                        const active = doc.querySelector('.content-area .view-section.active');
                        if (active?.id === 'view-vibe') renderImageManagerOnDemand(doc);
                        if (active?.id === 'view-read') refreshReadMode();
                    } catch { /* 忽略 */ }
                },
            });
        });
    }

    const backfillImgPresetBtn = doc.getElementById('np-image-backfill-preset');
    if (backfillImgPresetBtn) {
        backfillImgPresetBtn.addEventListener('click', () => {
            const resultEl = doc.getElementById('np-tools-result');
            openImagePresetBackfillDialog(doc, {
                onDone: (res) => {
                    const catLabel = res.category === 'character' ? '角色头像' : (res.category === 'outfit' ? '服装预览' : '聊天配图');
                    if (resultEl) showToolsResult(resultEl, `已补录 ${res.updated} 张${catLabel}的预设 ID。`, false);
                    try {
                        const active = doc.querySelector('.content-area .view-section.active');
                        if (active?.id === 'view-vibe') renderImageManagerOnDemand(doc);
                    } catch { /* 忽略 */ }
                },
            });
        });
    }

    const rebuildVoiceIdxBtn = doc.getElementById('np-rebuild-voice-index');
    if (rebuildVoiceIdxBtn) {
        let voiceScanAbort = null;
        rebuildVoiceIdxBtn.addEventListener('click', async () => {
            const resultEl = doc.getElementById('np-tools-result');
            if (voiceScanAbort) {
                voiceScanAbort.abort();
                rebuildVoiceIdxBtn.textContent = '正在停止…';
                return;
            }
            const controller = new AbortController();
            voiceScanAbort = controller;
            const oldText = rebuildVoiceIdxBtn.textContent;
            rebuildVoiceIdxBtn.textContent = '停止扫描';
            try {
                const res = await voiceIndexStore.syncAllChatsVoices({
                    signal: controller.signal,
                    onProgress: (p) => {
                        if (!controller.signal.aborted) {
                            rebuildVoiceIdxBtn.textContent = `停止扫描 (${p.charIndex}/${p.charTotal})`;
                        }
                    },
                });
                const msg = res.aborted
                    ? `已停止扫描（已同步 ${res.scannedChats} 个聊天，索引共 ${res.totalItems} 条）`
                    : (`全局音声索引重建完成：扫描 ${res.scannedChars} 角色 / ${res.scannedChats} 聊天，新增引用 ${res.addedRefs}，移除失效引用 ${res.removedRefs}，索引共 ${res.totalItems} 条`
                        + (res.failedChats > 0 ? `（失败 ${res.failedChats} 个）` : ''));
                if (resultEl) showToolsResult(resultEl, msg, !res.aborted && res.failedChats > 0);
                showToast(doc, msg, res.aborted ? 'info' : (res.failedChats > 0 ? 'warning' : 'success'));
                const active = doc.querySelector('.content-area .view-section.active');
                if (active?.id === 'view-voice-manager') refreshVoiceManager();
            } catch (err) {
                const msg = `全局音声索引重建失败：${err?.message || err}`;
                if (resultEl) showToolsResult(resultEl, msg, true);
                showToast(doc, msg, 'error');
            } finally {
                voiceScanAbort = null;
                rebuildVoiceIdxBtn.textContent = oldText;
            }
        });
    }

    const mapOutfitTryOnBtn = doc.getElementById('np-map-outfit-tryon');
    if (mapOutfitTryOnBtn) {
        mapOutfitTryOnBtn.addEventListener('click', () => {
            const resultEl = doc.getElementById('np-tools-result');
            openOutfitTryOnMapper(doc, {
                onSummary: (msg, isErr) => {
                    if (resultEl) showToolsResult(resultEl, msg, Boolean(isErr));
                },
                onSaved: () => {
                    try { refreshImageOutfits(doc); } catch { /* 忽略 */ }
                    try { refreshImageCharacters(doc); } catch { /* 忽略 */ }
                    try {
                        const active = doc.querySelector('.content-area .view-section.active');
                        if (active?.id === 'view-vibe') renderImageManagerOnDemand(doc);
                    } catch { /* 忽略 */ }
                },
            });
        });
    }

    const upgradeTagCurBtn = doc.getElementById('np-upgrade-ccore-image-tag-current');
    if (upgradeTagCurBtn) {
        upgradeTagCurBtn.addEventListener('click', async () => {
            const resultEl = doc.getElementById('np-tools-result');
            const ctx = globalThis.SillyTavern?.getContext?.() || null;
            if (!Array.isArray(ctx?.chat) || ctx.chat.length === 0) {
                const warnMsg = '当前未打开包含消息的聊天，无法升级。';
                if (resultEl) showToolsResult(resultEl, warnMsg, true);
                showToast(doc, warnMsg, 'warning');
                return;
            }
            const defaultSize = configManager.getImageConfig()?.nai?.defaultSize || '832x1216';
            try {
                const isExtLive = externalChatStore.isCurrentChatExternal();
                const targetMsgs = isExtLive
                    ? externalChatStore.getHydratedCurrentChatMessages().map(m => (
                        m?.ccore?.generators ? { ...m, ccore: { ...m.ccore, generators: JSON.parse(JSON.stringify(m.ccore.generators)) } } : m
                    ))
                    : ctx.chat;
                const res = upgradeChatImagePlansTagCore(targetMsgs, { defaultSize });
                if (res.changedPlans > 0) {
                    if (isExtLive) {
                        await externalChatStore.commitHydratedCurrentChatDiff(targetMsgs);
                    } else {
                        try { await ctx?.saveChatConditional?.(); } catch { /* 忽略 */ }
                    }
                }
                const summary = res.changedPlans > 0
                    ? `当前聊天配图标签升级完成：更新 ${res.changedFloors} 个楼层 / ${res.changedPlans} 个方案。`
                    : '当前聊天没有需要升级的旧 <image> 配图方案。';
                if (resultEl) showToolsResult(resultEl, summary, false);
                showToast(doc, summary, res.changedPlans > 0 ? 'success' : 'info');
            } catch (err) {
                const errMsg = `当前聊天配图标签升级失败：${err?.message || err}`;
                if (resultEl) showToolsResult(resultEl, errMsg, true);
                showToast(doc, errMsg, 'error');
            }
        });
    }

    const upgradeTagBtn = doc.getElementById('np-upgrade-ccore-image-tag');
    if (upgradeTagBtn) {
        upgradeTagBtn.addEventListener('click', async () => {
            const ok = await confirmWithDialog(doc, {
                title: '升级全部聊天配图标签为 <ccore_image>',
                message: '将遍历当前聊天与全部角色卡的所有历史聊天文件，把本插件配图方案（正文与番外）中的旧 <image> 标签升级为 <ccore_image> 并补全槽位 ID。',
                hint: '仅修改配图方案文本并写回发生变更的聊天文件，不改动聊天正文、不删除图片；聊天较多时可能耗时较长。',
                confirmText: '确认扫描升级',
            });
            if (!ok) return;

            const resultEl = doc.getElementById('np-tools-result');
            upgradeTagBtn.disabled = true;
            const origText = upgradeTagBtn.textContent;
            upgradeTagBtn.textContent = '升级中…';
            const defaultSize = configManager.getImageConfig()?.nai?.defaultSize || '832x1216';

            let scannedChats = 0;
            let upgradedChats = 0;
            let upgradedPlans = 0;
            let failedChats = 0;

            try {
                const ctx = globalThis.SillyTavern?.getContext?.() || null;
                const curInfo = getCurrentChatInfo();
                const curKey = (curInfo?.charName && curInfo?.chatFile) ? `${curInfo.charName}::${curInfo.chatFile}` : '';

                // 1. 优先处理当前打开的聊天
                if (Array.isArray(ctx?.chat) && ctx.chat.length > 0) {
                    scannedChats += 1;
                    const isExtLive = externalChatStore.isCurrentChatExternal();
                    const targetMsgs = isExtLive
                        ? externalChatStore.getHydratedCurrentChatMessages().map(m => (
                            m?.ccore?.generators ? { ...m, ccore: { ...m.ccore, generators: JSON.parse(JSON.stringify(m.ccore.generators)) } } : m
                        ))
                        : ctx.chat;
                    const res = upgradeChatImagePlansTagCore(targetMsgs, { defaultSize });
                    if (res.changedPlans > 0) {
                        upgradedChats += 1;
                        upgradedPlans += res.changedPlans;
                        if (isExtLive) {
                            await externalChatStore.commitHydratedCurrentChatDiff(targetMsgs);
                        } else {
                            try { await ctx?.saveChatConditional?.(); } catch { /* 忽略 */ }
                        }
                    }
                }

                // 2. 遍历全部角色的历史聊天文件
                const chars = listRealCharacters();
                const jobs = [];
                for (const c of chars) {
                    try {
                        const list = await fetchChatListForCharacter(c.name);
                        for (const item of list) {
                            if (!item?.name) continue;
                            if (curKey && `${c.name}::${item.name}` === curKey) continue;
                            jobs.push({ charObj: c, chatFile: item.name });
                        }
                    } catch {
                        failedChats += 1;
                    }
                }

                for (let i = 0; i < jobs.length; i++) {
                    const { charObj, chatFile } = jobs[i];
                    upgradeTagBtn.textContent = `升级 ${i + 1}/${jobs.length}…`;
                    if (resultEl) {
                        showToolsResult(resultEl, `正在升级配图标签：${i + 1}/${jobs.length}（已升级 ${upgradedPlans} 个方案）…`, false);
                    }
                    try {
                        const { meta, messages } = await fetchHistoryChatWithMeta(charObj, chatFile);
                        scannedChats += 1;

                        const res = upgradeChatImagePlansTagCore(messages, { defaultSize });
                        if (res.changedPlans > 0) {
                            await saveHistoryChatWithMeta(charObj, chatFile, meta, messages);
                            upgradedChats += 1;
                            upgradedPlans += res.changedPlans;
                        }
                    } catch {
                        failedChats += 1;
                    }
                }

                const summary = `配图标签升级完成：扫描 ${scannedChats} 个聊天，更新 ${upgradedChats} 个聊天 / ${upgradedPlans} 个方案`
                    + (failedChats > 0 ? `（失败 ${failedChats} 个聊天）` : '。');
                if (resultEl) showToolsResult(resultEl, summary, false);
                showToast(doc, summary, failedChats > 0 ? 'warning' : 'success');
            } catch (err) {
                const errMsg = `配图标签升级失败：${err?.message || err}`;
                if (resultEl) showToolsResult(resultEl, errMsg, true);
                showToast(doc, errMsg, 'error');
            } finally {
                upgradeTagBtn.disabled = false;
                upgradeTagBtn.textContent = origText;
            }
        });
    }

    const migrateChatBtn = doc.getElementById('np-migrate-chatu8-chat');
    if (migrateChatBtn) {
        migrateChatBtn.addEventListener('click', () => {
            openChatu8ChatMigrator(doc, {
                onMigrated: () => {
                    try {
                        const active = doc.querySelector('.content-area .view-section.active');
                        if (active?.id === 'view-vibe') renderImageManagerOnDemand(doc);
                        if (active?.id === 'view-read') refreshReadMode();
                    } catch { /* 忽略 */ }
                },
                onSummary: (msg, isErr) => {
                    const resultEl = doc.getElementById('np-tools-result');
                    if (resultEl) showToolsResult(resultEl, msg, isErr);
                },
            });
        });
    }
    const importChatu8PresetsBtn = doc.getElementById('np-import-chatu8-presets');
    if (!importChatu8PresetsBtn) return;
    importChatu8PresetsBtn.addEventListener('click', () => {
        openChatu8PresetImporter(doc, {
            onImported: () => {
                renderAll();
            },
            onSummary: (msg, isErr) => {
                const resultEl = doc.getElementById('np-tools-result');
                if (resultEl) showToolsResult(resultEl, msg, isErr);
            },
        });
    });
}

function prepareAddFromInspectModal() {
    const row = doc.getElementById('np-add-group-row');
    const sel = doc.getElementById('np-add-group');
    const saveBtn = doc.getElementById('np-add-save');
    if (row) row.style.display = presetSource === 'library' ? '' : 'none';
    if (saveBtn) saveBtn.textContent = presetSource === 'library' ? '添加到提示词库' : '添加到智绘姬';
    if (sel && presetSource === 'library') {
        const groups = getImagePromptGroups();
        sel.innerHTML = '';
        if (groups.length === 0) {
            const opt = doc.createElement('option');
            opt.value = '__AUTO__';
            opt.textContent = `自动创建「${DEFAULT_IMAGE_PRESET_GROUP_NAME}」生图预设组`;
            sel.appendChild(opt);
        } else {
            const preferred = activeGroupId
                || groups.find(g => g.name === DEFAULT_IMAGE_PRESET_GROUP_NAME)?.id
                || groups[0].id;
            groups.forEach(g => {
                const opt = doc.createElement('option');
                opt.value = g.id;
                opt.textContent = `${g.name} (${g.prompts?.length || 0} 条)`;
                if (g.id === preferred) opt.selected = true;
                sel.appendChild(opt);
            });
        }
    }
}

async function saveInspectPresetToLibrary(name, positiveEl, negativeEl, mask) {
    await promptLibraryReady();
    const sel = doc.getElementById('np-add-group');
    const chosenGroup = sel?.value || '__AUTO__';
    let targetGroupId = chosenGroup;
    if (!targetGroupId || targetGroupId === '__AUTO__') {
        const defGrp = await ensureDefaultImagePresetGroup();
        targetGroupId = defGrp?.id || '';
    }
    if (!targetGroupId) {
        throw new Error('未能定位目标生图预设组');
    }

    let payload = addPendingPayload || null;
    if (!payload && lastParsed?.thumb && lastParsed.thumb.startsWith('data:')) {
        const comma = lastParsed.thumb.indexOf(',');
        const head = lastParsed.thumb.slice(0, comma);
        const m = head.match(/data:image\/(\w+)/i);
        payload = {
            data: lastParsed.thumb.slice(comma + 1),
            format: m ? m[1].toLowerCase() : 'jpeg',
        };
    }
    let previewImageRef = null;
    if (payload) {
        previewImageRef = await uploadPresetPreviewToCcore(payload);
    }

    const now = Date.now();
    mutatePromptLibrary((lib) => {
        const grp = (lib.groups || []).find(g => g.id === targetGroupId && isImagePromptGroup(g));
        if (!grp) return;
        if (!Array.isArray(grp.prompts)) grp.prompts = [];
        grp.prompts.push(normalizeImagePresetPrompt({
            id: createLibraryPromptId(),
            label: name,
            provider: 'nai',
            content: String(positiveEl?.value || '').trim(),
            fixedPromptEnd: '',
            negativePrompt: String(negativeEl?.value || '').trim(),
            tags: [],
            previewImageRef,
            favorite: false,
            createdAt: now,
            updatedAt: now,
            sortOrder: grp.prompts.length,
        }, { createIdFn: createLibraryPromptId }));
    });
    await savePromptLibraryNow();

    addPendingPayload = null;
    mask.style.display = 'none';
    renderAll();
    showToast(doc, '已添加到提示词库：' + name, 'success');
}

function getLibraryDefaultPresetId() {
    try {
        return String(configManager.getImageConfig()?.nai?.defaultPresetId || '').trim();
    } catch {
        return '';
    }
}

function renderGroupFilter() {
    const sel = doc.getElementById('np-preset-group-filter');
    if (!sel) return;
    if (presetSource !== 'library') {
        sel.style.display = 'none';
        return;
    }
    sel.style.display = '';
    const groups = getImagePromptGroups();
    if (activeGroupId && !groups.some(g => g.id === activeGroupId)) {
        activeGroupId = '';
    }
    sel.innerHTML = '';
    const allOpt = doc.createElement('option');
    allOpt.value = '';
    allOpt.textContent = '全部预设组';
    if (!activeGroupId) allOpt.selected = true;
    sel.appendChild(allOpt);
    groups.forEach(g => {
        const opt = doc.createElement('option');
        opt.value = g.id;
        opt.textContent = `${g.name} (${g.prompts?.length || 0})`;
        if (g.id === activeGroupId) opt.selected = true;
        sel.appendChild(opt);
    });
}

function collectLibraryImageTags() {
    return getImageTagCatalog().sort((a, b) => a.localeCompare(b, 'zh'));
}

function filteredLibraryPresets() {
    const items = flattenLibraryImagePresets(getPromptLibrary()).filter(p => {
        if (activeGroupId && p.groupId !== activeGroupId) return false;
        if (favOnly && !p.favorite) return false;
        if (activeTags.length) {
            const tags = p.tags || [];
            if (!activeTags.every(t => tags.includes(t))) return false;
        }
        if (searchTerm) {
            const hay = [
                p.label || '',
                p.groupName || '',
                (p.tags || []).join(' '),
            ].join(' ').toLowerCase();
            if (!hay.includes(searchTerm)) return false;
        }
        return true;
    });

    const ts = v => {
        const n = typeof v === 'number' ? v : Date.parse(v || '');
        return Number.isFinite(n) ? n : 0;
    };
    const byName = (a, b) => (a.label || '').localeCompare(b.label || '', 'zh');
    switch (sortMode) {
        case 'nameDesc':
            items.sort((a, b) => byName(b, a));
            break;
        case 'createdDesc':
            items.sort((a, b) => ts(b.createdAt) - ts(a.createdAt) || byName(a, b));
            break;
        case 'createdAsc':
            items.sort((a, b) => ts(a.createdAt) - ts(b.createdAt) || byName(a, b));
            break;
        case 'updatedDesc':
            items.sort((a, b) => ts(b.updatedAt) - ts(a.updatedAt) || byName(a, b));
            break;
        case 'updatedAsc':
            items.sort((a, b) => ts(a.updatedAt) - ts(b.updatedAt) || byName(a, b));
            break;
        case 'nameAsc':
        default:
            items.sort(byName);
            break;
    }
    return items;
}

function renderLibraryList() {
    const list = doc.getElementById('np-list');
    if (!list) return;
    const allItems = flattenLibraryImagePresets(getPromptLibrary());
    const currentId = getLibraryDefaultPresetId();
    const currentItem = currentId ? allItems.find(p => p.id === currentId) : null;
    const items = filteredLibraryPresets();
    const showGroupBadge = getImagePromptGroups().length > 1;

    list.innerHTML = '';
    if (currentItem) {
        list.appendChild(buildCurrentLibrarySpecialCard(currentItem, showGroupBadge));
    }

    if (items.length === 0) {
        const empty = doc.createElement('div');
        empty.className = 'np-empty';
        empty.textContent = allItems.length === 0
            ? '提示词库暂无画风预设，可点击顶栏「+ 新建预设」或在工具箱导入'
            : '没有匹配的预设';
        list.appendChild(empty);
        return;
    }

    items.forEach(p => list.appendChild(buildLibraryCard(p, currentId, showGroupBadge)));
}

function refreshCurrentLibraryPresetUi(newId) {
    const list = doc.getElementById('np-list');
    if (!list) return;
    const showGroupBadge = getImagePromptGroups().length > 1;

    list.querySelectorAll('.np-card[data-id]').forEach(card => {
        const isNow = card.dataset.id === newId;
        const applyBtn = card.querySelector('.np-card-actions .btn-primary');
        if (isNow) {
            card.classList.add('np-card-active');
            if (applyBtn) applyBtn.disabled = true;
        } else if (card.classList.contains('np-card-active')) {
            card.classList.remove('np-card-active');
            if (applyBtn) applyBtn.disabled = false;
        }
    });

    const oldSpecial = list.querySelector(':scope > .np-card-current-special');
    const currentItem = newId
        ? flattenLibraryImagePresets(getPromptLibrary()).find(p => p.id === newId)
        : null;
    if (oldSpecial && currentItem) {
        list.replaceChild(buildCurrentLibrarySpecialCard(currentItem, showGroupBadge), oldSpecial);
    } else if (oldSpecial && !currentItem) {
        oldSpecial.remove();
    } else if (!oldSpecial && currentItem) {
        list.insertBefore(buildCurrentLibrarySpecialCard(currentItem, showGroupBadge), list.firstChild);
    }
}

function appendLibraryCardImage(card, previewImageRef, altText) {
    const imgWrap = doc.createElement('div');
    imgWrap.className = 'np-card-image';
    const src = resolvePresetPreviewSrc(previewImageRef);
    if (src) {
        const img = doc.createElement('img');
        img.className = 'np-card-img';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.alt = altText || '';
        img.src = src;
        img.addEventListener('error', () => {
            img.remove();
            imgWrap.classList.add('np-card-image-empty');
        });
        imgWrap.appendChild(img);
    } else {
        imgWrap.classList.add('np-card-image-empty');
    }
    card.appendChild(imgWrap);
}

function buildLibraryCard(p, currentId, showGroupBadge) {
    const card = doc.createElement('div');
    card.className = 'np-card';
    card.dataset.id = p.id;
    if (p.favorite) card.classList.add('np-card-fav');
    const isCurrent = Boolean(currentId && p.id === currentId);
    if (isCurrent) card.classList.add('np-card-active');

    appendLibraryCardImage(card, p.previewImageRef, p.label);

    const name = doc.createElement('div');
    name.className = 'np-card-name';
    name.textContent = p.label || '(未命名)';
    card.appendChild(name);

    if (showGroupBadge && p.groupName) {
        const grpEl = doc.createElement('div');
        grpEl.className = 'np-card-group-badge';
        grpEl.textContent = p.groupName;
        card.appendChild(grpEl);
    }

    if (p.tags && p.tags.length) {
        const tagWrap = doc.createElement('div');
        tagWrap.className = 'np-card-tags';
        p.tags.forEach(t => {
            const tEl = doc.createElement('span');
            tEl.className = 'np-card-tag';
            tEl.textContent = t;
            tagWrap.appendChild(tEl);
        });
        card.appendChild(tagWrap);
    }

    const actions = doc.createElement('div');
    actions.className = 'np-card-actions';

    const favBtn = doc.createElement('button');
    favBtn.className = 'np-fav-btn' + (p.favorite ? ' np-fav-on' : '');
    favBtn.textContent = p.favorite ? '♥' : '♡';
    favBtn.title = p.favorite ? '取消收藏' : '收藏';
    favBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleLibraryFavorite(p.id);
    });
    actions.appendChild(favBtn);

    const applyBtn = doc.createElement('button');
    applyBtn.className = 'btn-primary np-card-btn';
    applyBtn.textContent = '应用';
    applyBtn.disabled = isCurrent;
    applyBtn.addEventListener('click', () => applyLibraryPreset(p));
    actions.appendChild(applyBtn);

    const editBtn = doc.createElement('button');
    editBtn.className = 'btn-secondary np-card-btn';
    editBtn.textContent = '编辑';
    editBtn.addEventListener('click', () => openLibraryPresetEditor(p.id));
    actions.appendChild(editBtn);

    const delBtn = doc.createElement('button');
    delBtn.className = 'btn-secondary np-card-btn';
    delBtn.textContent = '删除';
    delBtn.addEventListener('click', () => deleteLibraryPreset(p));
    actions.appendChild(delBtn);

    card.appendChild(actions);
    return card;
}

function buildCurrentLibrarySpecialCard(p, showGroupBadge) {
    const card = doc.createElement('div');
    card.className = 'np-card np-card-current-special np-card-pinned';
    if (p.favorite) card.classList.add('np-card-fav');

    appendLibraryCardImage(card, p.previewImageRef, p.label);

    const name = doc.createElement('div');
    name.className = 'np-card-name';
    name.textContent = p.label || '(未命名)';
    card.appendChild(name);

    if (showGroupBadge && p.groupName) {
        const grpEl = doc.createElement('div');
        grpEl.className = 'np-card-group-badge';
        grpEl.textContent = p.groupName;
        card.appendChild(grpEl);
    }

    if (p.tags && p.tags.length) {
        const tagWrap = doc.createElement('div');
        tagWrap.className = 'np-card-tags';
        p.tags.forEach(t => {
            const tEl = doc.createElement('span');
            tEl.className = 'np-card-tag';
            tEl.textContent = t;
            tagWrap.appendChild(tEl);
        });
        card.appendChild(tagWrap);
    }

    const actions = doc.createElement('div');
    actions.className = 'np-card-actions';

    const favBtn = doc.createElement('button');
    favBtn.className = 'np-fav-btn' + (p.favorite ? ' np-fav-on' : '');
    favBtn.textContent = p.favorite ? '♥' : '♡';
    favBtn.title = p.favorite ? '取消收藏' : '收藏';
    favBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleLibraryFavorite(p.id);
    });
    actions.appendChild(favBtn);

    const disableBtn = doc.createElement('button');
    disableBtn.className = 'btn-secondary np-card-btn';
    disableBtn.textContent = '停用';
    disableBtn.title = '取消默认画风预设（生图时不使用画风预设）';
    disableBtn.addEventListener('click', clearLibraryDefaultPreset);
    actions.appendChild(disableBtn);

    const editBtn = doc.createElement('button');
    editBtn.className = 'btn-secondary np-card-btn';
    editBtn.textContent = '编辑';
    editBtn.addEventListener('click', () => openLibraryPresetEditor(p.id));
    actions.appendChild(editBtn);

    const delBtn = doc.createElement('button');
    delBtn.className = 'btn-secondary np-card-btn';
    delBtn.textContent = '删除';
    delBtn.addEventListener('click', () => deleteLibraryPreset(p));
    actions.appendChild(delBtn);

    card.appendChild(actions);
    return card;
}

function applyLibraryPreset(p) {
    if (!p || !p.id) return;
    const currentCfg = configManager.getImageConfig();
    const ok = configManager.setImageConfig({
        ...currentCfg,
        nai: {
            ...(currentCfg?.nai || {}),
            defaultPresetId: p.id,
        },
    });
    if (!ok) {
        showToast(doc, '开发模式下无法保存默认画风预设', 'warning');
        return;
    }
    refreshCurrentLibraryPresetUi(p.id);
    showToast(doc, `已设为默认画风预设：${p.label}`, 'success');
}

function clearLibraryDefaultPreset() {
    const currentCfg = configManager.getImageConfig();
    const ok = configManager.setImageConfig({
        ...currentCfg,
        nai: {
            ...(currentCfg?.nai || {}),
            defaultPresetId: '',
        },
    });
    if (!ok) {
        showToast(doc, '开发模式下无法取消默认画风预设', 'warning');
        return;
    }
    refreshCurrentLibraryPresetUi('');
    showToast(doc, '已取消默认画风预设', 'info');
}

async function toggleLibraryFavorite(id) {
    if (!id) return;
    await promptLibraryReady();
    let found = false;
    mutatePromptLibrary((lib) => {
        for (const grp of (lib.groups || [])) {
            if (!isImagePromptGroup(grp)) continue;
            const target = (grp.prompts || []).find(p => p.id === id);
            if (target) {
                target.favorite = !target.favorite;
                target.updatedAt = Date.now();
                found = true;
                break;
            }
        }
    });
    if (found) {
        await savePromptLibraryNow();
        renderList();
    }
}

async function openLibraryPresetEditor(promptId = null) {
    await promptLibraryReady();
    let groups = getImagePromptGroups();
    if (groups.length === 0) {
        await ensureDefaultImagePresetGroup();
        groups = getImagePromptGroups();
    }
    if (groups.length === 0) {
        showToast(doc, '未能初始化生图预设组', 'error');
        return;
    }

    const found = promptId ? findPromptInLibrary(promptId) : null;
    if (promptId && (!found || !isImagePromptGroup(found.group))) {
        showToast(doc, '未找到对应的画风预设', 'warning');
        return;
    }

    const originGroupId = found?.group?.id
        || (activeGroupId && groups.some(g => g.id === activeGroupId) ? activeGroupId : '')
        || groups.find(g => g.name === DEFAULT_IMAGE_PRESET_GROUP_NAME)?.id
        || groups[0].id;

    const allTags = getImageTagCatalog();
    await openImagePresetEditDialog(doc, {
        prompt: found?.prompt || {},
        groupId: originGroupId,
        groupOptions: groups.map(g => ({ id: g.id, name: g.name })),
        allTags,
        isEdit: Boolean(found),
        onSave: async ({
            label,
            provider,
            groupId: nextGroupId,
            content,
            fixedPromptEnd,
            negativePrompt,
            tags,
            previewImageRef,
            replacedOldPreviewPath,
        }) => {
            const targetGroupId = groups.some(g => g.id === nextGroupId) ? nextGroupId : originGroupId;
            const now = Date.now();
            mutatePromptLibrary((lib) => {
                const targetGrp = (lib.groups || []).find(g => g.id === targetGroupId && isImagePromptGroup(g));
                if (!targetGrp) return;
                if (!Array.isArray(targetGrp.prompts)) targetGrp.prompts = [];
                if (!Array.isArray(targetGrp.tagCatalog)) targetGrp.tagCatalog = [];

                if (found) {
                    let oldEntry = null;
                    for (const grp of (lib.groups || [])) {
                        if (!isImagePromptGroup(grp) || !Array.isArray(grp.prompts)) continue;
                        const idx = grp.prompts.findIndex(p => p.id === promptId);
                        if (idx >= 0) {
                            oldEntry = grp.prompts[idx];
                            if (grp.id !== targetGroupId) {
                                grp.prompts.splice(idx, 1);
                            }
                            break;
                        }
                    }
                    const nextEntry = normalizeImagePresetPrompt({
                        ...(oldEntry || found.prompt),
                        id: promptId,
                        label,
                        provider,
                        content,
                        fixedPromptEnd,
                        negativePrompt,
                        tags,
                        previewImageRef,
                        updatedAt: now,
                    }, { createIdFn: createLibraryPromptId });

                    const idxInTarget = targetGrp.prompts.findIndex(p => p.id === promptId);
                    if (idxInTarget >= 0) {
                        targetGrp.prompts[idxInTarget] = nextEntry;
                    } else {
                        targetGrp.prompts.push(nextEntry);
                    }
                } else {
                    targetGrp.prompts.push(normalizeImagePresetPrompt({
                        id: createLibraryPromptId(),
                        label,
                        provider,
                        content,
                        fixedPromptEnd,
                        negativePrompt,
                        tags,
                        previewImageRef,
                        favorite: false,
                        createdAt: now,
                        updatedAt: now,
                        sortOrder: targetGrp.prompts.length,
                    }, { createIdFn: createLibraryPromptId }));
                }

                const catSet = new Set(targetGrp.tagCatalog);
                for (const t of (Array.isArray(tags) ? tags : [])) {
                    if (t) catSet.add(t);
                }
                targetGrp.tagCatalog = [...catSet];
            });

            await savePromptLibraryNow();
            if (replacedOldPreviewPath) {
                await cleanupOrphanPresetPreviews([replacedOldPreviewPath], getPromptLibrary()).catch(() => {});
            }
            renderAll();
            showToast(doc, found ? `已更新画风预设：${label}` : `已新建画风预设：${label}`, 'success');
        },
        onDelete: found ? async () => {
            await deleteLibraryPreset({
                id: promptId,
                label: found.prompt?.label || '',
                groupId: originGroupId,
                previewImageRef: found.prompt?.previewImageRef || null,
            });
        } : undefined,
    });
}

async function deleteLibraryPreset(p) {
    if (!p || !p.id) return;
    const confirmed = await confirmWithDialog(doc, {
        title: '删除预设',
        message: `确定删除预设「${p.label || p.id}」？`,
        hint: '将从提示词库移除，并回收未被其他预设引用的预览图。',
        confirmText: '删除',
    });
    if (!confirmed) return;

    await promptLibraryReady();
    const oldPreviewPath = p.previewImageRef?.path || '';
    mutatePromptLibrary((lib) => {
        for (const grp of (lib.groups || [])) {
            if (!isImagePromptGroup(grp) || !Array.isArray(grp.prompts)) continue;
            grp.prompts = grp.prompts.filter(item => item.id !== p.id);
        }
    });
    await savePromptLibraryNow();

    if (getLibraryDefaultPresetId() === p.id) {
        const cur = configManager.getImageConfig();
        configManager.setImageConfig({
            ...cur,
            nai: { ...(cur?.nai || {}), defaultPresetId: '' },
        });
    }
    if (oldPreviewPath) {
        await cleanupOrphanPresetPreviews([oldPreviewPath], getPromptLibrary()).catch(() => {});
    }
    renderAll();
    showToast(doc, `已删除预设：${p.label || p.id}`, 'success');
}

function libraryTagUsageCount(tag) {
    return flattenLibraryImagePresets(getPromptLibrary()).filter(p => (p.tags || []).includes(tag)).length;
}

async function onLibraryTagCreate() {
    const input = doc.getElementById('np-tag-new-name');
    if (!input) return;
    const tag = input.value.trim();
    if (!tag) { input.focus(); return; }

    await promptLibraryReady();
    if (getImageTagCatalog().includes(tag)) {
        input.value = '';
        input.focus();
        return;
    }

    let groups = getImagePromptGroups();
    if (groups.length === 0) {
        await ensureDefaultImagePresetGroup();
        groups = getImagePromptGroups();
    }
    const targetGrpId = (activeGroupId && groups.some(g => g.id === activeGroupId) ? activeGroupId : '')
        || groups.find(g => g.name === DEFAULT_IMAGE_PRESET_GROUP_NAME)?.id
        || groups[0]?.id;
    if (!targetGrpId) return;

    mutatePromptLibrary((lib) => {
        const grp = (lib.groups || []).find(g => g.id === targetGrpId && isImagePromptGroup(g));
        if (!grp) return;
        const set = new Set(Array.isArray(grp.tagCatalog) ? grp.tagCatalog : []);
        set.add(tag);
        grp.tagCatalog = [...set];
    });
    await savePromptLibraryNow();

    input.value = '';
    renderTagManager();
    renderAll();
}

async function onLibraryTagRename(oldTag) {
    const next = prompt(`将标签「${oldTag}」改名为：`, oldTag);
    if (next === null) return;
    const newTag = next.trim();
    if (!newTag || newTag === oldTag) return;

    await promptLibraryReady();
    mutatePromptLibrary((lib) => {
        for (const grp of (lib.groups || [])) {
            if (!isImagePromptGroup(grp)) continue;
            if (Array.isArray(grp.tagCatalog)) {
                const nextCat = new Set(grp.tagCatalog.map(t => (t === oldTag ? newTag : t)).filter(Boolean));
                grp.tagCatalog = [...nextCat];
            }
            for (const p of (grp.prompts || [])) {
                if (Array.isArray(p.tags) && p.tags.includes(oldTag)) {
                    const nextTags = new Set(p.tags.map(t => (t === oldTag ? newTag : t)).filter(Boolean));
                    p.tags = [...nextTags];
                    p.updatedAt = Date.now();
                }
            }
        }
    });
    await savePromptLibraryNow();

    activeTags = activeTags.map(t => (t === oldTag ? newTag : t));
    renderTagManager();
    renderAll();
}

async function onLibraryTagDelete(tag) {
    const confirmed = await confirmWithDialog(doc, {
        title: '删除标签',
        message: `删除标签「${tag}」？`,
        hint: `将从所有 ${libraryTagUsageCount(tag)} 个生图预设与生图标签池中移除。`,
        confirmText: '删除',
    });
    if (!confirmed) return;

    await promptLibraryReady();
    mutatePromptLibrary((lib) => {
        for (const grp of (lib.groups || [])) {
            if (!isImagePromptGroup(grp)) continue;
            if (Array.isArray(grp.tagCatalog)) {
                grp.tagCatalog = grp.tagCatalog.filter(t => t !== tag);
            }
            for (const p of (grp.prompts || [])) {
                if (Array.isArray(p.tags)) {
                    p.tags = p.tags.filter(t => t !== tag);
                }
            }
        }
    });
    await savePromptLibraryNow();

    activeTags = activeTags.filter(t => t !== tag);
    renderTagManager();
    renderAll();
}

function randomApplyLibraryInRange() {
    const pool = filteredLibraryPresets();
    if (pool.length === 0) {
        showToast(doc, '当前筛选范围内没有可应用的预设', 'warning');
        return;
    }
    const pick = pool[Math.floor(Math.random() * pool.length)];
    applyLibraryPreset(pick);
}

function genId() {
    return 'np_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
