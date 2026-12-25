/**
 * 模块编辑器主逻辑
 * 注意：此脚本现在运行在主窗口上下文中，直接操作 Iframe 的 DOM
 */

import { translate } from '../../../../../../i18n.js';
import configManager from '../../singleton/configManager.js';
import { debugLog, infoLog, errorLog } from '../../utils/logger.js';
import { renderAsyncSettings } from './AsyncSettings.js';
import { addAiButtonsToAllMessages } from '../../ui/messageAiButton.js';
import { refreshOnModuleConfigChange } from '../../core/contextBottomUI.js';
import { renderToolbox } from './Toolbox.js';
import { initCharacterBinding } from './CharacterBinding.js';
import { parseModuleString, validateModuleString } from '../../modules/moduleParser.js';
import { IframeDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';
import {
    isBuiltinModule,
    inspectBuiltinModulesStatus,
    mergeBuiltinModules,
} from '../../builtins/modules/index.js';
import {
    createModuleId,
    ensureModuleIds,
    isModuleArchived,
    getNextOrdersForNewModule,
} from '../../config/moduleIdentityCore.js';
import { openModuleOrderDialog } from './ModuleOrderDialog.js';
import { generateChangesSummary } from './ChangesSummary.js';
import { handleExport, handleImport } from './ImportExport.js';
import { renderModuleDetail } from './ModuleDetailRenderer.js';
import { initGeneratorSettings } from './GeneratorSettings.js';
import { initPromptLibraryView } from './PromptLibraryView.js';
import { generateModuleFormat } from '../../modules/promptGenerator.js';
import { handleDragStart, handleDragOver, handleDragEnter, handleDragLeave, handleDrop, handleDragEnd } from './DragHandler.js';
import { persistScroll, restoreScroll } from '../../shared/scrollPersistence.js';
import { getTheme, getNextTheme, applyTheme, saveTheme } from '../../shared/themeScheme.js';
import { applyVersionText, formatVersion } from '../../shared/version.js';
import { attachSearchClear } from '../../shared/searchClear.js';
import { initTextareaExpander } from '../../shared/textareaExpander.js';

// === 状态管理 ===
let originalModules = []; // 保存时用于比较的原始模块列表
let currentModules = []; // 当前编辑的模块列表副本
let originalGlobalAsyncConfig = {}; // 保存时用于比较的全局异步配置（async_config）
let currentGlobalAsyncConfig = {}; // 当前编辑的全局异步配置
let selectedModuleId = null; // 记录当前选中的模块稳定 ID
let archivedSectionExpanded = false; // 左栏「已归档」折叠区展开状态
let activeDetailTab = 'module-detail-settings'; // 记录当前详情页的活动Tab
let activeViewSectionId = 'view-modules'; // 当前主视图的活动ID
let searchTerm = ''; // 搜索关键词

// 模块列表滚动位置记忆：重新打开编辑器 / 重渲后还原，避免频繁编辑时列表跳回顶部
const MODULE_LIST_SCROLL_KEY = 'ccore_modulelist_scroll';
// 注意：本脚本运行在父窗口上下文，模块级变量跨编辑器开关不重置。
// 因此不能用"一次性首次渲染"标志来区分"重新打开"与"同会话内重渲"，
// 而要用 doc（iframe 的 document）对象身份：新 iframe 的 doc 是不同对象 → 还原存档；
// 同 iframe 内重渲 doc 不变 → 保留当前位置。
let lastRenderedDoc = null;

// 全局文档引用 (指向 Iframe 的 document)
let doc = null;

/**
 * 手动应用 iframe 内的 data-i18n 翻译
 * ST 的 MutationObserver 只监听主文档，不会处理 iframe 内的 data-i18n 属性
 */
function applyI18nToStaticElements(doc) {
    doc.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        const translated = translate(key);
        if (translated && translated !== key) {
            el.textContent = translated;
        }
    });
    doc.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
        const key = el.getAttribute('data-i18n-placeholder');
        const translated = translate(key);
        if (translated && translated !== key) {
            el.placeholder = translated;
        }
    });
}

/**
 * 顶栏版本号：优先读扩展根目录的 manifest.json（ST 唯一认的版本源），
 * 读不到时回退 shared/version.js 的 APP_VERSION（applyVersionText 内部处理）。
 * @param {Document} iframeDoc iframe 文档对象
 */
function syncHeaderVersion(iframeDoc) {
    const el = iframeDoc.getElementById('header-version');
    if (!el) return;

    try {
        applyVersionText(el, new URL('../../../manifest.json', iframeDoc.baseURI));
    } catch (err) {
        el.textContent = formatVersion(null);
        debugLog('[Version] manifest.json 地址解析失败，使用兜底版本', err);
    }
}

/**
 * 复制文本到剪贴板（兼容非安全上下文，如 HTTP 局域网）
 */
async function copyToClipboard(text) {
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
        } else {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
        }
    } catch (err) {
        console.error('[ModuleEditor] 复制失败:', err);
    }
}

/**
 * 初始化模块编辑器
 * @param {Document} iframeDocument Iframe 的文档对象
 */
export function initModuleEditor(iframeDocument) {
    doc = iframeDocument;
    debugLog("ModuleEditor initialized with document context");

    // 应用静态文本翻译 — iframe 内 ST 的 MutationObserver 不会运行，需手动遍历
    applyI18nToStaticElements(doc);

    // 顶栏版本号（以 manifest.json 为准，异步补写；失败时保持常量兜底）
    syncHeaderVersion(doc);

    // 从 localStorage 加载上次打开的页面（旧 view-settings 已并入「生成任务 → 模块」）
    const savedTab = localStorage.getItem('continuity_editor_last_tab') || 'view-modules';
    activeViewSectionId = savedTab === 'view-settings' ? 'view-generators' : savedTab;

    // 加载真实数据 (深拷贝以避免直接修改引用，直到保存)
    const modules = configManager.getModules(true); // true 表示获取所有模块(包括禁用的)
    currentModules = JSON.parse(JSON.stringify(modules));
    ensureModuleIds(currentModules);
    resyncModuleOrders(); // 让 order 与数组 index 保持一致（不影响独立 promptOrder / displayOrder）
    originalModules = JSON.parse(JSON.stringify(currentModules));

    // 全局异步（顶层 async_config）加载；模块设置与任务级异步已统一迁至 GeneratorSettings
    originalGlobalAsyncConfig = JSON.parse(JSON.stringify(configManager.getGlobalAsyncConfig()));
    currentGlobalAsyncConfig = JSON.parse(JSON.stringify(originalGlobalAsyncConfig));

    // 初始化视图
    renderModuleList();

    // 实时记忆模块列表滚动位置（关闭/重新打开编辑器时还原）
    const mlEl = doc.getElementById('module-list');
    if (mlEl) {
        mlEl.addEventListener('scroll', () => persistScroll(mlEl, MODULE_LIST_SCROLL_KEY));
    }

    // 恢复上次选中的模块详情
    if (selectedModuleId) {
        const selectedIndex = currentModules.findIndex(m => m.id === selectedModuleId);
        if (selectedIndex !== -1) {
            renderModuleDetail(currentModules[selectedIndex], selectedIndex, doc, checkForChanges, deleteModule, renderModuleList, activeDetailTab, (tabId) => { activeDetailTab = tabId; }, currentModules, renderModuleList, (id) => { selectedModuleId = id; }, toggleArchiveModule);
        }
    }

    renderToolbox(doc, currentModules);
    renderAsyncSettings(doc, {
        containerId: 'view-global-async', prefix: 'gasync', mode: 'global',
        config: currentGlobalAsyncConfig, onChange: checkForChanges,
    });

    // 若「生成任务」页保存了 scopes 覆写且当前全局异步页无未保存修改，则静默同步视图
    if (!window._ccoreModuleEditorAsyncSyncBound) {
        window._ccoreModuleEditorAsyncSyncBound = true;
        window.addEventListener('ccore-async-config-changed', () => {
            if (!doc || JSON.stringify(originalGlobalAsyncConfig) !== JSON.stringify(currentGlobalAsyncConfig)) return;
            originalGlobalAsyncConfig = JSON.parse(JSON.stringify(configManager.getGlobalAsyncConfig()));
            currentGlobalAsyncConfig = JSON.parse(JSON.stringify(originalGlobalAsyncConfig));
            renderAsyncSettings(doc, {
                containerId: 'view-global-async', prefix: 'gasync', mode: 'global',
                config: currentGlobalAsyncConfig, onChange: checkForChanges,
            });
            checkForChanges();
        });
    }

    // 生成内容视图（合并自 generator-editor）
    initGeneratorSettings(doc);

    // 提示词库视图（独立文件 prompt-library）
    initPromptLibraryView(doc);

    // 初始化角色绑定页（左栏角色树 + 右栏编辑器骨架）
    initCharacterBinding(doc);

    // 绑定调试按钮 (打印当前编辑器状态)
    bindDebugStateButton();

    // 绑定顶部栏事件 (主题切换等)
    bindHeaderEvents();

    // 绑定导航事件
    bindNavigationEvents();

    // 绑定侧边栏事件 (搜索和添加)
    bindSidebarEvents();

    // 左栏搜索框统一补清空 ×（有内容才显示）
    attachSearchClear(doc.querySelector('#view-modules .list-toolbar input'));
    attachSearchClear(doc.getElementById('gen-search'));
    attachSearchClear(doc.getElementById('binding-tree-search'));
    attachSearchClear(doc.getElementById('promptlib-group-search'));

    // ---- 设置初始活动页面（分组折叠导航：还原分组展开态后再激活视图） ----
    restoreNavState();
    activateView(activeViewSectionId, { persist: false });

    // 多行文本框统一补「展开编辑」角标（弹窗内大号编辑，写回原框）
    initTextareaExpander(doc);

    // 初始化保存按钮状态
    checkForChanges();
}

function bindHeaderEvents() {
    const saveBtn = doc.getElementById('header-save-btn');
    if (saveBtn) {
        // 移除旧的监听器（如果有）
        saveBtn.replaceWith(saveBtn.cloneNode(true));
        doc.getElementById('header-save-btn').addEventListener('click', confirmAndSave);
    }

    const exportBtn = doc.getElementById('header-export-btn');
    if (exportBtn) {
        exportBtn.addEventListener('click', () => {
            // 直接导出 configManager 中的数据，不强制保存
            handleExport(doc);
        });
    }

    const importBtn = doc.getElementById('header-import-btn');
    if (importBtn) {
        importBtn.addEventListener('click', onImportClick);
    }

    // 动态注入清空按钮 (放在导入按钮左边)
    let clearBtn = doc.getElementById('header-clear-btn');
    if (!clearBtn && importBtn) {
        clearBtn = doc.createElement('button');
        clearBtn.id = 'header-clear-btn';
        clearBtn.className = 'btn-secondary';
        clearBtn.style.marginRight = '5px';
        clearBtn.style.color = 'var(--text-error, #ff6b6b)';

        // 插入到导入按钮之前
        importBtn.parentNode.insertBefore(clearBtn, importBtn);
    }

    if (clearBtn) {
        clearBtn.textContent = translate('ccore_btn_clear_modules');
        clearBtn.addEventListener('click', clearAllModules);
    }

    // 绑定点击标题切换主题（light → warm → dark 循环，顺序由 themeScheme 统一维护）
    const headerTitle = doc.querySelector('.header-title') || doc.getElementById('header-title');
    if (headerTitle) {
        // 初始化主题 (读取本地存储)
        applyTheme(doc, getTheme());

        headerTitle.style.cursor = 'pointer';
        headerTitle.title = translate('ccore_title_toggle_theme');

        headerTitle.addEventListener('click', () => {
            const current = doc.documentElement.getAttribute('data-theme');
            const next = saveTheme(getNextTheme(current));
            applyTheme(doc, next);
            // 派发自定义事件，通知同一窗口下的其他组件（如 EntryButton）
            window.dispatchEvent(new CustomEvent('continuity-theme-change'));
        });
    }
}

/**
 * 每次打开抽屉时重新读取主题（keepAlive 模式下 onLoad 只跑一次，
 * 重开抽屉不会重新初始化，因此需在显示时补取一次 localStorage 主题）。
 * @param {Document} iframeDocument Iframe 的文档对象
 */
export function syncModuleTheme(iframeDocument) {
    if (!iframeDocument) return;
    applyTheme(iframeDocument, getTheme());
}

/* ===== 导航：单列 + 分组折叠 ===== */
// 分组展开态 / 组内上次视图（纯 UI 记忆，不入扩展配置）
const NAV_EXPANDED_KEY = 'continuity_editor_nav_expanded';
const NAV_GROUP_LAST_KEY = 'continuity_editor_group_last';
const MOBILE_NAV_BREAKPOINT = 768;

/** 当前是否为移动端布局（以 iframe 自身窗口宽度为准） */
function isMobileNavLayout() {
    const win = doc?.defaultView || window;
    return win.innerWidth <= MOBILE_NAV_BREAKPOINT;
}

function readNavStore(key, fallback) {
    try {
        const raw = localStorage.getItem(key);
        const parsed = raw ? JSON.parse(raw) : null;
        return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch (e) {
        return fallback;
    }
}

function writeNavStore(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
        debugLog('[NAV] 导航记忆写入失败:', e);
    }
}

/** 所有可切换的导航项（分组子项 + 顶层项），附所属 .nav-group（无则 null） */
function getNavEntries() {
    return [...doc.querySelectorAll('.main-nav .nav-item[data-target]')].map(item => ({
        viewId: item.getAttribute('data-target'),
        item,
        group: item.closest('.nav-group'),
    }));
}

/** 所有分组（.nav-group），附组头与子项 */
function getNavGroups() {
    return [...doc.querySelectorAll('.main-nav .nav-group')].map(group => ({
        group,
        id: group.getAttribute('data-group') || '',
        head: group.querySelector('.nav-group-head'),
        items: [...group.querySelectorAll('.nav-item[data-target]')],
    }));
}

/** 展开/折叠分组并记忆（移动端只记忆状态，子项由横条承载） */
function setGroupExpanded(group, expanded) {
    group.classList.toggle('expanded', expanded);
    const id = group.getAttribute('data-group');
    if (!id) return;
    const stored = readNavStore(NAV_EXPANDED_KEY, {});
    stored[id] = expanded;
    writeNavStore(NAV_EXPANDED_KEY, stored);
}

/** 记忆某分组最后停留的子视图 */
function rememberGroupLastView(groupId, viewId) {
    if (!groupId || !viewId) return;
    const stored = readNavStore(NAV_GROUP_LAST_KEY, {});
    stored[groupId] = viewId;
    writeNavStore(NAV_GROUP_LAST_KEY, stored);
}

/** 取某分组最后停留的子视图（无记忆/记忆失效时取第一个子项） */
function getGroupLastView(groupEntry) {
    const stored = readNavStore(NAV_GROUP_LAST_KEY, {});
    const remembered = groupEntry.id ? stored[groupEntry.id] : null;
    if (remembered && groupEntry.items.some(i => i.getAttribute('data-target') === remembered)) {
        return remembered;
    }
    const first = groupEntry.items[0];
    return first ? first.getAttribute('data-target') : null;
}

/** 还原分组展开态（首次进入时全部折叠，之后由 activateView 展开当前视图所在组） */
function restoreNavState() {
    if (!doc) return;
    const stored = readNavStore(NAV_EXPANDED_KEY, null);
    getNavGroups().forEach(entry => {
        const saved = stored && typeof stored[entry.id] === 'boolean' ? stored[entry.id] : false;
        entry.group.classList.toggle('expanded', saved);
    });
}

/** 移动端：把当前分组子项渲染为顶部横向子 tab 条；非分组视图则隐藏 */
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
        const itemViewId = item.getAttribute('data-target');
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'nav-subbar-item';
        if (itemViewId === viewId) btn.classList.add('active');
        const label = item.querySelector('.nav-text');
        btn.textContent = label ? label.textContent : itemViewId;
        btn.addEventListener('click', () => activateView(itemViewId));
        bar.appendChild(btn);
    });
    bar.classList.add('visible');
}

/**
 * 切换到指定视图（桌面/移动通用入口）。
 * 统一处理：导航高亮、分组展开、视图显隐、顶栏按钮组、清空按钮、滚动还原、持久化。
 * @param {string} viewId 视图 id（如 'view-generators'）
 * @param {{persist?: boolean}} [options] persist=false 时不在初始化阶段重写 localStorage
 */
function activateView(viewId, { persist = true } = {}) {
    if (!doc || !doc.getElementById) return;

    // 兼容旧版持久化的已移除视图：异步已并入 生成任务 / 异步配置
    if (viewId === 'view-async' || viewId === 'view-generator-async') viewId = 'view-generators';

    const entries = getNavEntries();
    let target = entries.find(e => e.viewId === viewId);
    let section = doc.getElementById(viewId);

    // 视图 id 失效（改名/删除）→ 回退到第一个可用视图
    if (!target || !section) {
        target = entries[0];
        if (!target) return;
        viewId = target.viewId;
        section = doc.getElementById(viewId);
        if (!section) return;
    }

    entries.forEach(e => e.item.classList.remove('active'));
    doc.querySelectorAll('.main-nav .nav-group').forEach(g => g.classList.remove('active'));

    target.item.classList.add('active');
    if (target.group) {
        target.group.classList.add('active');
        setGroupExpanded(target.group, true);
        rememberGroupLastView(target.group.getAttribute('data-group'), viewId);
    }

    doc.querySelectorAll('.view-section').forEach(s => s.classList.remove('active'));
    section.classList.add('active');

    activeViewSectionId = viewId;
    if (persist) localStorage.setItem('continuity_editor_last_tab', viewId);

    // 控制"清空模块"按钮的显示/隐藏
    const clearBtn = doc.getElementById('header-clear-btn');
    if (clearBtn) clearBtn.style.display = (viewId === 'view-modules') ? 'inline-block' : 'none';

    // 按当前视图切换顶部按钮组：模块三键仅 模块配置/设置；生成保存仅 生成内容
    updateHeaderActionsForView(viewId);

    // 进入模块视图时还原上次滚动位置（重新打开编辑器/切回本视图后不再跳回顶部）
    if (viewId === 'view-modules') restoreModuleListScroll();

    renderMobileSubbar(viewId);
}

/**
 * 强制把主编辑器切换到指定导航视图（供入口菜单直达某视图，如「生成内容」）。
 * @param {string} viewId 视图 id（如 'view-generators'）
 */
export function focusModuleEditorView(viewId) {
    activateView(viewId);
}

function bindDebugStateButton() {
    const btn = doc.getElementById('btn-debug-state');
    if (btn) {
        // 应用翻译
        btn.textContent = translate('ccore_btn_debug_state');

        // 绑定点击事件
        btn.addEventListener('click', () => {
            infoLog("[Debug] === Editor State Dump ===");
            infoLog("[Debug] Original Modules (Saved):", originalModules);
            infoLog("[Debug] Current Modules (Editing):", currentModules);
            infoLog("[Debug] =========================");
        });
    }
}

function bindNavigationEvents() {
    // 分组头：桌面点击折叠/展开；移动端点击切到该组上次停留的子视图（子项在顶部横条）
    getNavGroups().forEach(entry => {
        if (!entry.head) return;
        entry.head.addEventListener('click', () => {
            if (isMobileNavLayout()) {
                const lastView = getGroupLastView(entry);
                if (lastView) activateView(lastView);
                return;
            }
            setGroupExpanded(entry.group, !entry.group.classList.contains('expanded'));
        });
    });

    // 子项 / 顶层项：切换视图
    getNavEntries().forEach(({ item, viewId }) => {
        item.addEventListener('click', () => activateView(viewId));
    });

    // 宽度变化（横竖屏/窗口缩放）：重算移动端子 tab 条的显隐；每个 iframe doc 只绑一次
    const win = doc.defaultView;
    if (win && !doc.__ccoreNavResizeBound) {
        doc.__ccoreNavResizeBound = true;
        win.addEventListener('resize', () => renderMobileSubbar(activeViewSectionId));
    }
}

/** 模块三键（导入/导出/保存）仅在这些视图显示 */
// 模块分组内的页面（导入/导出只适用于这些页面）
const MODULE_GROUP_VIEWS = new Set(['view-modules']);
// 顶栏「保存」适用的页面（全局异步也走模块保存流程，但不带导入导出）
const MODULE_HEADER_VIEWS = new Set([...MODULE_GROUP_VIEWS, 'view-global-async']);

/**
 * 按当前激活视图切换顶栏按钮组显隐。
 * @param {string} viewId 目标视图 id
 */
function updateHeaderActionsForView(viewId) {
    const moduleActions = doc.getElementById('module-header-actions');
    const genActions = doc.getElementById('generator-header-actions');
    const bindingActions = doc.getElementById('binding-header-actions');
    const promptLibActions = doc.getElementById('promptlib-header-actions');
    if (moduleActions) moduleActions.style.display = MODULE_HEADER_VIEWS.has(viewId) ? 'inline-flex' : 'none';
    if (genActions) genActions.style.display = viewId === 'view-generators' ? 'inline-flex' : 'none';
    if (bindingActions) bindingActions.style.display = viewId === 'view-profiles' ? 'inline-flex' : 'none';
    if (promptLibActions) promptLibActions.style.display = viewId === 'view-prompt-library' ? 'inline-flex' : 'none';

    // 导入/导出仅属于模块分组内的页面
    const showImportExport = MODULE_GROUP_VIEWS.has(viewId);
    const importBtn = doc.getElementById('header-import-btn');
    const exportBtn = doc.getElementById('header-export-btn');
    if (importBtn) importBtn.style.display = showImportExport ? '' : 'none';
    if (exportBtn) exportBtn.style.display = showImportExport ? '' : 'none';
}

function bindSidebarEvents() {
    const toolbar = doc.querySelector('.module-list-panel .list-toolbar');
    if (!toolbar) return;

    const searchInput = toolbar.querySelector('input');
    const addBtn = doc.getElementById('btn-add-module') || toolbar.querySelector('button:not(#btn-module-sort-order)');
    const sortOrderBtn = doc.getElementById('btn-module-sort-order');

    if (sortOrderBtn) {
        sortOrderBtn.addEventListener('click', () => {
            openModuleOrderDialog(doc, {
                modules: currentModules,
                onApply: () => {
                    checkForChanges();
                    showToast(doc, '已更新排序（请点击右上角「保存」生效）', 'success');
                },
            });
        });
    }

    if (searchInput) {
        // 更新 placeholder
        searchInput.placeholder = translate('ccore_search_add_placeholder');

        // 绑定搜索输入
        searchInput.addEventListener('input', (e) => {
            searchTerm = e.target.value.trim().toLowerCase();
            renderModuleList();
        });

        // 绑定回车键添加
        searchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && addBtn) {
                addBtn.click();
            }
        });
    }

    if (addBtn) {
        addBtn.addEventListener('click', () => {
            const inputValue = searchInput ? searchInput.value.trim() : '';
            if (searchInput) {
                searchInput.value = '';
                searchTerm = '';
            }
            handleSmartAdd(inputValue);
        });
    }

    const fillDefaultsBtn = doc.getElementById('btn-modules-fill-defaults');
    if (fillDefaultsBtn) {
        fillDefaultsBtn.addEventListener('click', () => handleFillDefaultModules());
    }
}

function applyFillDefaultModules(overwriteExisting) {
    const res = mergeBuiltinModules(currentModules, { overwriteExisting });
    currentModules = res.modules;
    renderModuleList();

    if (selectedModuleId) {
        const idx = currentModules.findIndex(m => m.id === selectedModuleId);
        if (idx !== -1) {
            renderModuleDetail(currentModules[idx], idx, doc, checkForChanges, deleteModule, renderModuleList, activeDetailTab, (tabId) => { activeDetailTab = tabId; }, currentModules, renderModuleList, (id) => { selectedModuleId = id; }, toggleArchiveModule);
        }
    }

    checkForChanges();
    showToast(
        doc,
        `已填入默认模块：新增 ${res.addedCount}，更新 ${res.updatedCount}，跳过 ${res.skippedCount}（请点击右上角「保存」生效）`,
        'success',
    );
}

function handleFillDefaultModules() {
    const status = inspectBuiltinModulesStatus(currentModules);
    if (status.existingCount === 0) {
        applyFillDefaultModules(false);
        return;
    }

    const dlg = new IframeDialog(doc);
    dlg.open({
        title: '填入默认基础模块',
        content: `<div style="line-height:1.6;">
            <p style="margin:0 0 6px;">内置基础模块共 <strong>${status.totalCount}</strong> 个（sum / item / msg / world / env / task / event / fog）。</p>
            <p style="margin:0 0 4px;">已存在：<strong>${status.existingCount}</strong> 个（${status.existingNames.join('、') || '无'}）</p>
            <p style="margin:0;">缺失：<strong>${status.missingCount}</strong> 个（${status.missingNames.join('、') || '无'}）</p>
        </div>`,
        buttons: [
            { text: translate('ccore_btn_cancel') || '取消', className: 'btn-secondary', onClick: (d) => d.close() },
            {
                text: '仅补全缺失',
                className: 'btn-secondary',
                onClick: (d) => {
                    d.close();
                    applyFillDefaultModules(false);
                },
            },
            {
                text: '覆盖更新内置模块',
                className: 'btn-primary',
                onClick: (d) => {
                    d.close();
                    applyFillDefaultModules(true);
                },
            },
        ],
    });
}

/**
 * 将 currentModules 中每个模块的 order 同步为其当前数组 index
 * 在 renderModuleList 开头调用，保证拖拽/新建/删除/导入后 order 与显示顺序一致
 */
function resyncModuleOrders() {
    currentModules.forEach((mod, index) => {
        mod.order = index;
    });
}

function toggleArchiveModule(mod) {
    if (!mod) return;
    mod.archived = !isModuleArchived(mod);
    renderModuleList();
    const idx = currentModules.indexOf(mod);
    if (idx !== -1) {
        selectedModuleId = mod.id || mod.name;
        renderModuleDetail(mod, idx, doc, checkForChanges, deleteModule, renderModuleList, activeDetailTab, (tabId) => { activeDetailTab = tabId; }, currentModules, renderModuleList, (id) => { selectedModuleId = id; }, toggleArchiveModule);
    }
    checkForChanges();
    showToast(
        doc,
        mod.archived
            ? `已归档「${mod.displayName || mod.name}」（保存后生效；老聊天历史条目仍按样式渲染）`
            : `已取消归档「${mod.displayName || mod.name}」（保存后生效）`,
        'info',
    );
}

/**
 * 渲染模块列表
 */
function renderModuleList() {
    resyncModuleOrders();
    const listContainer = doc.getElementById('module-list');
    const prevScroll = listContainer.scrollTop; // 重渲前记录（刷新 iframe 后此处为 0）
    listContainer.innerHTML = ''; // 清空

    const renderModuleItem = (mod, index, { archived = false } = {}) => {
        const item = doc.createElement('div');
        item.className = 'module-list-item';
        if (!archived) item.setAttribute('draggable', 'true'); // 归档区不参与拖拽
        item.dataset.index = String(index); // 存储索引（指向 currentModules 真实下标）
        item.dataset.moduleId = mod.id || '';
        item.dataset.moduleName = mod.name; // 存储模块名，便于复制后精准定位
        item.__moduleRef = mod; // 存储模块对象引用，供改名后稳定定位列表项
        if (!mod.enabled || archived) item.classList.add('disabled');
        if (archived) item.style.opacity = '0.68';
        // 使用稳定 id 判断选中态
        if ((mod.id && mod.id === selectedModuleId) || (!mod.id && mod.name === selectedModuleId)) {
            item.classList.add('active');
        }

        // 列表项简化：只显示名字、英文名与变量数
        item.innerHTML = `
            <div class="module-item-content">
                <div class="module-item-header">
                    <span class="module-item-name">${mod.displayName || mod.name}</span>
                    <small style="opacity: 0.5; font-size: 0.8em;">#${mod.name}${mod.variables && mod.variables.length ? ` · ${mod.variables.length}` : ''}${archived ? ' · 已归档' : ''}</small>
                </div>
            </div>
            <div class="module-item-actions">
                <span class="module-copy-module-btn" title="${translate('ccore_title_copy_module')}">⧈</span>
                <span class="module-copy-format-btn" title="${translate('ccore_title_copy_format')}">⧉</span>
                ${archived ? '' : `<label class="toggle-switch" title="${translate('ccore_title_toggle_enabled')}">
                    <input type="checkbox" class="module-enable-toggle" ${mod.enabled ? 'checked' : ''}>
                    <span class="slider round"></span>
                </label>`}
            </div>
        `;

        // 点击事件
        item.addEventListener('click', () => {
            // 移除其他选中状态
            doc.querySelectorAll('.module-list-item').forEach(i => i.classList.remove('active'));
            item.classList.add('active');

            selectedModuleId = mod.id || mod.name;
            renderModuleDetail(mod, index, doc, checkForChanges, deleteModule, renderModuleList, activeDetailTab, (tabId) => { activeDetailTab = tabId; }, currentModules, renderModuleList, (id) => { selectedModuleId = id; }, toggleArchiveModule);

            // 移动端适配：点击后切换到详情视图
            if (window.innerWidth <= 768) {
                doc.body.classList.add('mobile-view-detail-module');
            }
        });

        // 绑定启用/禁用开关事件
        const toggle = item.querySelector('.module-enable-toggle');
        if (toggle) {
            toggle.addEventListener('click', (e) => {
                mod.enabled = e.target.checked;
                if (!mod.enabled) item.classList.add('disabled');
                else item.classList.remove('disabled');

                checkForChanges(); // 检查变更
            });
        }

        // 绑定复制格式按钮事件
        const copyBtn = item.querySelector('.module-copy-format-btn');
        if (copyBtn) {
            copyBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                const formatStr = generateModuleFormat(mod, true, true).trim();
                copyToClipboard(formatStr);
                // 短暂反馈
                copyBtn.textContent = '✓';
                setTimeout(() => { copyBtn.textContent = '⧉'; }, 1000);
            });
        }

        // 绑定复制整个模块按钮事件
        const copyModuleBtn = item.querySelector('.module-copy-module-btn');
        if (copyModuleBtn) {
            copyModuleBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                duplicateModule(mod);
            });
        }

        // 阻止开关容器的点击冒泡，防止触发列表项选中 (特别是点击 label/span 时)
        const actions = item.querySelector('.module-item-actions');
        if (actions) {
            actions.addEventListener('click', (e) => {
                e.stopPropagation();
            });
        }

        if (!archived) {
            // 绑定拖拽事件
            item.addEventListener('dragstart', (e) => handleDragStart(e, item, 'module', item));
            item.addEventListener('dragenter', handleDragEnter);
            item.addEventListener('dragover', handleDragOver);
            item.addEventListener('dragleave', handleDragLeave);
            item.addEventListener('drop', (e) => handleDrop(e, item, 'module', currentModules, () => {
                renderModuleList();
                checkForChanges(); // 检查变更
            }));
            item.addEventListener('dragend', (e) => handleDragEnd(e, doc));
        }

        listContainer.appendChild(item);
    };

    const visibleItems = [];
    currentModules.forEach((mod, index) => {
        if (searchTerm) {
            const name = (mod.name || '').toLowerCase();
            const displayName = (mod.displayName || '').toLowerCase();
            if (!name.includes(searchTerm) && !displayName.includes(searchTerm)) {
                return;
            }
        }
        visibleItems.push({ mod, index });
    });

    if (visibleItems.length === 0) {
        const empty = doc.createElement('div');
        empty.style.cssText = 'padding: 10px; text-align: center; color: var(--text-secondary); font-size: 12px;';
        empty.textContent = currentModules.length ? '无匹配模块' : '暂无模块，可点击 + 新建或点击下方「填入默认模块」';
        listContainer.appendChild(empty);
    } else {
        const activeItems = visibleItems.filter(entry => !isModuleArchived(entry.mod));
        const archivedItems = visibleItems.filter(entry => isModuleArchived(entry.mod));
        const builtinItems = activeItems.filter(entry => isBuiltinModule(entry.mod));
        const customItems = activeItems.filter(entry => !isBuiltinModule(entry.mod));

        if (builtinItems.length > 0) {
            const builtinHdr = doc.createElement('div');
            builtinHdr.className = 'gen-list-group-hdr';
            builtinHdr.textContent = '内置模块';
            listContainer.appendChild(builtinHdr);
            builtinItems.forEach(({ mod, index }) => renderModuleItem(mod, index));

            const customHdr = doc.createElement('div');
            customHdr.className = 'gen-list-group-hdr';
            customHdr.textContent = '自定义模块';
            listContainer.appendChild(customHdr);
            if (customItems.length === 0) {
                const empty = doc.createElement('div');
                empty.style.cssText = 'padding: 10px; text-align: center; color: var(--text-secondary); font-size: 12px;';
                empty.textContent = searchTerm ? '无匹配自定义模块' : '暂无自定义模块，点击上方 + 新建';
                listContainer.appendChild(empty);
            } else {
                customItems.forEach(({ mod, index }) => renderModuleItem(mod, index));
            }
        } else {
            customItems.forEach(({ mod, index }) => renderModuleItem(mod, index));
        }

        if (archivedItems.length > 0) {
            const isExpanded = archivedSectionExpanded || Boolean(searchTerm);
            const archHdr = doc.createElement('div');
            archHdr.className = 'gen-list-group-hdr';
            archHdr.style.cssText = 'cursor:pointer;display:flex;align-items:center;justify-content:space-between;user-select:none;';
            archHdr.innerHTML = `<span>已归档 (${archivedItems.length})</span><span style="opacity:0.7;">${isExpanded ? '▾' : '▸'}</span>`;
            archHdr.addEventListener('click', () => {
                archivedSectionExpanded = !archivedSectionExpanded;
                renderModuleList();
            });
            listContainer.appendChild(archHdr);
            if (isExpanded) {
                archivedItems.forEach(({ mod, index }) => renderModuleItem(mod, index, { archived: true }));
            }
        }
    }

    // 还原滚动位置：
    // - 新 iframe（重新打开编辑器，doc 为不同对象）从 localStorage 读取上次位置；
    // - 否则（同 iframe 内重渲：搜索/保存/拖拽）沿用本次重渲前的位置，避免跳回顶部。
    if (doc !== lastRenderedDoc) {
        lastRenderedDoc = doc;
        restoreModuleListScroll();
    } else {
        listContainer.scrollTop = prevScroll;
    }
}

// 从 localStorage 还原模块列表滚动位置（仅在模块视图可见时有效，隐藏元素设置 scrollTop 无效）
function restoreModuleListScroll() {
    const el = doc.getElementById('module-list');
    if (!el) return;
    if (!doc.getElementById('view-modules')?.classList.contains('active')) return;
    restoreScroll(el, MODULE_LIST_SCROLL_KEY);
}

/**
 * 复制整个模块（深拷贝）
 * 生成唯一 name（name_copy / name_copy_2 ... 自动去重），displayName 保持原名，
 * 追加到列表末尾，并自动跳转选中新模块（与"新建模块"行为一致）
 * @param {object} sourceMod 源模块对象（currentModules 中的引用）
 */
function duplicateModule(sourceMod) {
    const copy = JSON.parse(JSON.stringify(sourceMod)); // 深拷贝（含全部属性与变量）
    delete copy.builtinKey; // 复制副本视为自定义模块
    copy.id = createModuleId();
    copy.archived = false;
    const { promptOrder, displayOrder } = getNextOrdersForNewModule(currentModules);
    copy.promptOrder = promptOrder;
    copy.displayOrder = displayOrder;

    // 生成唯一活跃模块名，避免与现有活跃模块冲突
    const existingNames = currentModules.filter(m => !isModuleArchived(m)).map(m => m.name);
    let newName = `${sourceMod.name}_copy`;
    let suffix = 2;
    while (existingNames.includes(newName)) {
        newName = `${sourceMod.name}_copy_${suffix}`;
        suffix++;
    }
    copy.name = newName;
    // displayName 保持原名，不改写

    copy.order = currentModules.length;
    currentModules.push(copy);

    renderModuleList();

    // 自动选中并打开新模块详情，方便立即改名
    selectedModuleId = copy.id;
    const newItem = doc.querySelector(`.module-list-item[data-module-id="${CSS.escape(copy.id)}"]`);
    if (newItem) newItem.click();

    // 移动端适配：切换到详情视图
    if (window.innerWidth <= 768) {
        doc.body.classList.add('mobile-view-detail-module');
    }

    checkForChanges(); // 标记变更
}

/**
 * 创建新模块
 * @param {string} name 可选的模块名称
 */
function createNewModule(name) {
    const { promptOrder, displayOrder } = getNextOrdersForNewModule(currentModules);
    const newModule = {
        id: createModuleId(),
        name: name || `new_module_${Date.now()}`,
        displayName: name || translate('ccore_msg_new_module'),
        compatibleModuleNames: '',
        order: currentModules.length,
        promptOrder,
        displayOrder,
        enabled: true,
        archived: false,
        prompt: '',
        timingPrompt: '',
        contentPrompt: '',
        positionPrompt: '',
        outputPosition: 'after_body',
        outputMode: 'full',
        retainLayers: -1,
        retainMode: 'floor',
        retainCount: -1,
        retainGroupBy: '',
        retainLayerBasis: 'chat',
        sortPriority: 'auto',
        rangeMode: 'specified',
        itemMin: 0,
        itemMax: 1,
        timeReferenceStandard: false,
        isExternalDisplay: false,
        includeInModuleData: true,
        summaryMode: false,
        externalStyles: '',
        containerStyles: '',
        customStyles: '',
        variables: []
    };
    currentModules.push(newModule);
    renderModuleList();
    // 自动选中新模块
    selectedModuleId = newModule.id;
    renderModuleList();
    // 触发点击以显示详情
    const newEl = doc.querySelector(`.module-list-item[data-module-id="${CSS.escape(newModule.id)}"]`);
    if (newEl) newEl.click();

    // 自动保存
    checkForChanges(); // 检查变更
}

/**
 * 智能添加模块：根据输入内容决定是解析还是新建
 * @param {string} inputValue 输入框内容
 */
function handleSmartAdd(inputValue) {
    if (!inputValue) {
        createNewModule();
        return;
    }

    // 尝试解析为模块字符串
    const moduleMatches = parseNestedModules(inputValue);

    if (moduleMatches && moduleMatches.length > 0) {
        // 是模块格式字符串，执行解析添加逻辑
        let createdCount = 0;
        let updatedCount = 0;

        moduleMatches.forEach(match => {
            if (validateModuleString(match)) {
                const parsedModule = parseModuleString(match);
                if (parsedModule) {
                    // 查找现有活跃模块
                    const existingModule = currentModules.find(m => !isModuleArchived(m) && m.name === parsedModule.name);

                    if (existingModule) {
                        // 更新现有模块：合并变量
                        if (!existingModule.variables) existingModule.variables = [];

                        parsedModule.variables.forEach(newVar => {
                            const existingVar = existingModule.variables.find(v => v.name === newVar.name);
                            if (existingVar) {
                                // 更新描述
                                if (newVar.description) existingVar.description = newVar.description;
                            } else {
                                // 添加新变量
                                existingModule.variables.push({
                                    name: newVar.name,
                                    displayName: newVar.displayName || newVar.name, // 优先使用解析出的显示名
                                    description: newVar.description || '',
                                    enabled: true,
                                    isIdentifier: false
                                });
                            }
                        });
                        updatedCount++;
                    } else {
                        // 创建新模块
                        const nextOrders = getNextOrdersForNewModule(currentModules);
                        const newModule = {
                            id: createModuleId(),
                            name: parsedModule.name,
                            displayName: parsedModule.displayName || parsedModule.name,
                            compatibleModuleNames: '',
                            order: currentModules.length,
                            promptOrder: nextOrders.promptOrder,
                            displayOrder: nextOrders.displayOrder,
                            enabled: true,
                            archived: false,
                            prompt: '',
                            timingPrompt: '',
                            contentPrompt: '',
                            positionPrompt: '',
                            outputPosition: 'after_body',
                            outputMode: 'full',
                            retainLayers: -1,
                            retainMode: 'floor',
                            retainCount: -1,
                            retainGroupBy: '',
                            retainLayerBasis: 'chat',
                            sortPriority: 'auto',
                            rangeMode: 'specified',
                            itemMin: 0,
                            itemMax: 1,
                            timeReferenceStandard: false,
                            isExternalDisplay: false,
                            includeInModuleData: true,
                            summaryMode: false,
                            externalStyles: '',
                            containerStyles: '',
                            customStyles: '',
                            variables: parsedModule.variables.map(v => ({
                                name: v.name,
                                displayName: v.displayName || v.name,
                                description: v.description || '',
                                enabled: true,
                                isIdentifier: false,
                                keepFull: false
                            }))
                        };
                        currentModules.push(newModule);
                        createdCount++;
                    }
                }
            }
        });

        infoLog(`智能添加: 新建 ${createdCount} 个, 更新 ${updatedCount} 个`);
        renderModuleList();
        checkForChanges(); // 检查变更
    } else {
        // 不是模块格式，直接作为名称新建
        createNewModule(inputValue);
    }
}

/**
 * 解析嵌套的模块字符串 (简单的栈解析)
 */
function parseNestedModules(inputText) {
    const results = [];
    // 简单正则匹配所有 [xxx] 格式，不处理嵌套，因为 moduleParser.js 的 parseModuleString 也不支持复杂嵌套解析
    // 但为了支持 [mod1][mod2] 这种连写，我们用正则
    const regex = /\[[^\]]+\]/g;
    let match;
    while ((match = regex.exec(inputText)) !== null) {
        results.push(match[0]);
    }
    return results;
}

/**
 * 删除模块（通用弹窗确认，重点色在取消）
 * @param {number} index 索引
 */
function deleteModule(index) {
    const dlg = new IframeDialog(doc);
    dlg.open({
        title: '删除模块',
        content: `<p>${translate('ccore_msg_confirm_delete_module')}</p><p style="opacity:0.7">此操作不可恢复。</p>`,
        buttons: [
            { text: '取消', className: 'btn-primary', onClick: () => dlg.close() },
            {
                text: '删除',
                className: 'btn-secondary',
                onClick: (d) => {
                    d.close();
                    currentModules.splice(index, 1);
                    selectedModuleId = null;
                    // 清空详情页或显示占位符
                    doc.querySelector('.module-detail-panel .detail-content').innerHTML = `
                        <div style="text-align: center; margin-top: 50px; color: var(--text-muted);">
                            <p>模块已删除</p>
                        </div>
                    `;
                    renderModuleList();
                    checkForChanges(); // 检查变更
                    // 如果在移动端，返回列表
                    doc.body.classList.remove('mobile-view-detail-module');
                },
            },
        ],
    });
}

// === 初始化 ===
// 移除 DOMContentLoaded 监听，改为由 initModuleEditor 显式调用

function checkForChanges() {
    const modulesChanged = JSON.stringify(originalModules) !== JSON.stringify(currentModules);
    const asyncChanged = JSON.stringify(originalGlobalAsyncConfig) !== JSON.stringify(currentGlobalAsyncConfig);
    const hasChanges = modulesChanged || asyncChanged;

    const saveBtn = doc.getElementById('header-save-btn');
    if (saveBtn) {
        saveBtn.disabled = !hasChanges;
        if (hasChanges) {
            saveBtn.classList.remove('btn-secondary');
            saveBtn.classList.add('btn-primary');
            saveBtn.textContent = translate('ccore_btn_save');
        } else {
            saveBtn.classList.remove('btn-primary');
            saveBtn.classList.add('btn-secondary');
            saveBtn.textContent = translate('ccore_btn_save');
        }
    }
}

async function onImportClick() {
    const importData = await handleImport(doc);
    if (!importData) return;

    let changesMade = false;

    // 1. 导入全局设置（转发给「生成任务 → 模块 → 设置」）
    if (importData.globalSettings) {
        window.dispatchEvent(new CustomEvent('ccore-module-settings-imported', { detail: importData.globalSettings }));
        changesMade = true;
    }

    // 2. 导入模块
    if (importData.modules && importData.modules.length > 0) {
        const newModules = importData.modules;
        const overrideEnabled = importData.overrideEnabled;

        newModules.forEach(newMod => {
            let existingIndex = newMod.id ? currentModules.findIndex(m => m.id === newMod.id) : -1;
            if (existingIndex === -1) {
                existingIndex = currentModules.findIndex(m => !isModuleArchived(m) && m.name === newMod.name);
            }
            if (existingIndex !== -1) {
                // 存在同 ID 或同名活跃模块：合并/覆盖（保留原有稳定 id）
                const existingMod = currentModules[existingIndex];
                newMod.id = existingMod.id || newMod.id || createModuleId();

                // 如果不覆盖启用状态，则保留原状态
                if (!overrideEnabled) {
                    newMod.enabled = existingMod.enabled;
                }

                // 替换模块
                currentModules[existingIndex] = newMod;
            } else {
                // 新模块：确保有唯一 id
                if (!newMod.id || currentModules.some(m => m.id === newMod.id)) {
                    newMod.id = createModuleId();
                }
                currentModules.push(newMod);
            }
        });

        renderModuleList();
        renderToolbox(doc, currentModules);
        changesMade = true;
    }

    if (changesMade) {
        infoLog("[ModuleEditor] 导入成功，已更新编辑器状态");

        // 如果有模块被选中，需要重新渲染详情视图以反映导入的更改
        if (selectedModuleId) {
            const updatedModuleIndex = currentModules.findIndex(m => m.id === selectedModuleId);
            if (updatedModuleIndex !== -1) {
                // 模块仍然存在（可能已被覆盖），重新渲染其详情
                renderModuleDetail(currentModules[updatedModuleIndex], updatedModuleIndex, doc, checkForChanges, deleteModule, renderModuleList, activeDetailTab, (tabId) => { activeDetailTab = tabId; }, currentModules, renderModuleList, (id) => { selectedModuleId = id; }, toggleArchiveModule);
            }
        }

        checkForChanges(); // 检查变更
    }
}

function clearAllModules() {
    const dialog = new IframeDialog(doc);
    dialog.open({
        title: translate('ccore_title_clear_all'),
        content: `
            <div style="margin-bottom: 10px; color: var(--text-error, #ff4444); font-weight: bold;">${translate('ccore_msg_clear_warning')}</div>
            <div>${translate('ccore_msg_clear_confirm')}</div>
        `,
        buttons: [
            {
                text: translate('ccore_btn_confirm_clear'),
                className: 'btn-secondary',
                style: 'background-color: var(--red, #ff4444); color: white;',
                onClick: (d) => {
                    currentModules = [];
                    selectedModuleId = null;

                    // 清空详情页
                    const detailContainer = doc.querySelector('.module-detail-panel .detail-content');
                    if (detailContainer) detailContainer.innerHTML = '';

                    renderModuleList();
                    renderToolbox(doc, currentModules);
                    checkForChanges(); // 检查变更
                    d.close();
                }
            },
            { text: translate('ccore_btn_cancel'), className: 'btn-primary', onClick: (d) => d.close() }
        ]
    });
}

function confirmAndSave() {
    // 仅传模块配置与全局异步配置 diff（模块设置与宏注入已迁入「生成任务 → 模块」独立保存）
    const summary = generateChangesSummary(originalModules, currentModules, {}, {}, null, null, null, null, originalGlobalAsyncConfig, currentGlobalAsyncConfig, {}, {});
    const { html, hasChanges } = summary;

    const dialog = new IframeDialog(doc);

    if (!hasChanges) {
        // If no changes, just show the "Saved" feedback without actually saving.
        showSavedFeedback();
        infoLog(`[ModuleEditor] ${translate('ccore_msg_no_changes')}`);
        return;
    }

    dialog.open({
        title: translate('ccore_title_confirm_save'),
        content: html,
        buttons: [
            {
                text: translate('ccore_btn_undo_changes'),
                id: 'restore-button',
                className: 'btn-secondary',
                align: 'left', // 放在左下角
                onClick: (d) => {
                    restoreAll();
                    d.close();
                }
            },
            {
                text: translate('ccore_btn_cancel'),
                className: 'btn-secondary',
                onClick: (d) => d.close(),
            },
            {
                text: translate('ccore_btn_confirm_save'),
                className: 'btn-primary',
                onClick: (d) => {
                    d.close();
                    saveAll();
                }
            }
        ]
    });
}

function showSavedFeedback() {
    const btn = doc.getElementById('header-save-btn');
    if (btn) {
        if (btn.dataset.saving === 'true') return;
        btn.dataset.saving = 'true';
        btn.textContent = translate('ccore_msg_saved');
        btn.classList.add('saved'); // 添加绿色样式

        setTimeout(() => {
            // 恢复按钮状态（此时应该已保存，所以是禁用状态）
            btn.textContent = translate('ccore_btn_save');
            btn.dataset.saving = 'false';
            btn.classList.remove('saved'); // 移除绿色样式
        }, 1000);
    }
}

/**
 * 比对保存前后模块定义，推导「改名」迁移计划。
 * 仅处理真正改名（旧名消失 + 新名出现）的情况，避免把纯重排/增删误判为改名。
 * @param {Array} original 保存前模块副本
 * @param {Array} current 保存后模块
 * @returns {{moduleRenames: Array, variableRenames: Array}}
 */
function computeRenameMigrations(original, current) {
    const origNames = new Set(original.map(m => m.name));
    const curNames = new Set(current.map(m => m.name));
    const moduleRenames = [];
    const n = Math.max(original.length, current.length);
    for (let i = 0; i < n; i++) {
        const oMod = original[i];
        const cMod = current[i];
        if (!oMod || !cMod || oMod.name === cMod.name) continue;
        // 真正改名：旧名已不在当前列表，新名不在原列表
        if (!curNames.has(oMod.name) && !origNames.has(cMod.name)) {
            moduleRenames.push({ oldName: oMod.name, newName: cMod.name });
        }
    }

    // 变量改名：按模块名对齐（含模块改名后的新名映射），逐变量按 index + 名集合判定
    const modNewName = new Map(moduleRenames.map(r => [r.oldName, r.newName]));
    const curByName = new Map(current.map(m => [m.name, m]));
    const variableRenames = [];
    for (const oMod of original) {
        const newModName = modNewName.get(oMod.name) || oMod.name;
        const cMod = curByName.get(newModName);
        if (!cMod) continue; // 模块已删或改名未命中（模块级已整体迁移）
        const oVars = oMod.variables || [];
        const cVars = cMod.variables || [];
        const oVarNames = new Set(oVars.map(v => v.name));
        const cVarNames = new Set(cVars.map(v => v.name));
        const vn = Math.max(oVars.length, cVars.length);
        for (let i = 0; i < vn; i++) {
            const oV = oVars[i];
            const cV = cVars[i];
            if (!oV || !cV || oV.name === cV.name) continue;
            if (!cVarNames.has(oV.name) && !oVarNames.has(cV.name)) {
                variableRenames.push({ moduleName: newModName, oldVar: oV.name, newVar: cV.name });
            }
        }
    }
    return { moduleRenames, variableRenames };
}

function saveAll() {
    // 只有模块定义 / 全局设置会改变模块数据与正文样式，才需要清缓存 + 全量重刷；
    // 仅改异步配置（全局异步 / 模块异步，含独立 API 配置）不影响渲染，跳过重刷，
    // 避免 resetModuleStylePool 后已渲染楼层不再注入 CSS 导致正文丢样式。
    const renderAffectingChanges = JSON.stringify(originalModules) !== JSON.stringify(currentModules);

    configManager.setModules(currentModules);
    configManager.setGlobalAsyncConfig(currentGlobalAsyncConfig);

    // 取消 setModules/setGlobalSettings/setAsyncConfig 触发的延迟自动保存，直接立即保存
    if (configManager.autoSaveTimeout) {
        clearTimeout(configManager.autoSaveTimeout);
        configManager.autoSaveTimeout = null;
    }
    configManager.saveModuleConfigNow();
    infoLog("[ModuleEditor] 所有配置已保存");

    // ⚠️ 模块配置变化（全局）：清全部数据缓存 + 全量刷新渲染（消息底部 + 正文内）。
    // 提前到保存完成后立即执行 + try-catch，避免后续 UI 操作（改名迁移/重渲列表）异常中断导致不刷新
    if (renderAffectingChanges) {
        try {
            refreshOnModuleConfigChange();
        } catch (err) {
            errorLog('[ModuleEditor] 配置变化刷新失败:', err);
        }
    }

    // 模块/变量改名：迁移绑定覆盖（按名保留旧 override）
    const { moduleRenames, variableRenames } = computeRenameMigrations(originalModules, currentModules);
    if (moduleRenames.length || variableRenames.length) {
        configManager.applyBindingRenames(moduleRenames, variableRenames);
    }

    // 保存后同步选中态与左侧列表（模块改名后侧栏需刷新）
    const renamed = moduleRenames.find(r => r.oldName === selectedModuleId);
    if (renamed) selectedModuleId = renamed.newName;
    renderModuleList();

    // 保存后，将当前状态设为新的"原始"状态
    originalModules = JSON.parse(JSON.stringify(currentModules));
    originalGlobalAsyncConfig = JSON.parse(JSON.stringify(currentGlobalAsyncConfig));

    checkForChanges(); // 更新按钮状态（应变为禁用）
    showSavedFeedback();
}

function restoreAll() {
    currentModules = JSON.parse(JSON.stringify(originalModules));
    currentGlobalAsyncConfig = JSON.parse(JSON.stringify(originalGlobalAsyncConfig));
    renderModuleList();
    renderAsyncSettings(doc, {
        containerId: 'view-global-async', prefix: 'gasync', mode: 'global',
        config: currentGlobalAsyncConfig, onChange: checkForChanges,
    });
    renderToolbox(doc, currentModules);

    // 如果有模块被选中，需要重新渲染详情视图以反映撤销的更改
    if (selectedModuleId) {
        const restoredModuleIndex = currentModules.findIndex(m => m.name === selectedModuleId);
        if (restoredModuleIndex !== -1) {
            // 模块仍然存在，重新渲染其详情
            renderModuleDetail(currentModules[restoredModuleIndex], restoredModuleIndex, doc, checkForChanges, deleteModule, renderModuleList, activeDetailTab, (tabId) => { activeDetailTab = tabId; }, currentModules, renderModuleList, (name) => { selectedModuleId = name; });
        } else {
            // 选中的模块在撤销后被删除了（例如，一个新添加的模块），清空详情面板
            selectedModuleId = null;
            const detailContainer = doc.querySelector('.module-detail-panel .detail-content');
            if (detailContainer) {
                detailContainer.innerHTML = `
                    <div style="text-align: center; margin-top: 50px; color: var(--text-muted);">
                        <p>请从左侧选择一个模块进行编辑</p>
                    </div>
                `;
            }
        }
    }

    infoLog("[ModuleEditor] 所有配置已恢复");

    checkForChanges(); // 更新按钮状态（应变为禁用）
}
