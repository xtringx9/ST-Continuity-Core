// src/features/chat-reader/ChatReader.js
// 图文阅读器（父窗口驱动，操作 iframe 的 doc）。
//
// 架构：与 module-editor / nai-preset-switcher 同构——iframe 只承载静态 HTML+CSS，
// 所有 JS 在本模块（父窗口）运行，EntryButton 打开抽屉后调用 initChatReader(doc)。
// 因此可直接 import ST 的 chat / characters / getThumbnailUrl /
// getPastCharacterChats / getRequestHeaders，渲染产物与酒馆聊天页一致。
//
// 双视图：
//   1) 首页：角色 → 聊天 两级选择（不依赖当前打开的聊天，可浏览任意历史聊天）；
//     角色排序支持「默认 / 按最近聊天时间」；顶部「当前聊天」快捷入口。
//   2) 阅读视图：分页阅读（每页 PAGE_SIZE 条），记忆每个聊天的阅读页（localStorage）。
//
// 正则说明：messageFormatting 内部用 ST 当前 chat 数组计算 placement / depth。
// 阅读历史聊天时若依赖它，会与阅读数组错位，带 minDepth/maxDepth 的正则被误跳过；
// 且用户明确「不要替换 chat 数组」（有覆盖原聊天风险）。
// 方案：当前聊天与历史聊天**共用同一条管线**（自己算 placement/depth → 应用正则
// → renderContent：整页 HTML 走沙盒 iframe，片段走 markdown + 消毒），
// 零 ST 全局状态修改；正文容器带 ccore-article，与 renderContent 的样式前缀一致。
//
// 主题：与其它编辑器一致，监听 storage 'st_continuity_theme' 同步 iframe data-theme。

import {
    chat,
    characters,
    user_avatar,
    getThumbnailUrl,
    getPastCharacterChats,
    getRequestHeaders,
    getCurrentChatDetails,
} from '../../../../../../../script.js';
import {
    getScriptsByType,
    SCRIPT_TYPES,
    runRegexScript,
    regex_placement,
    isScopedScriptsAllowed,
    isPresetScriptsAllowed,
    getCurrentPresetAPI,
    getCurrentPresetName,
} from '../../../../../regex/engine.js';
import { extension_settings } from '../../../../../../extensions.js';
import { timestampToMoment } from '../../../../../../utils.js';
import { debugLog, errorLog, infoLog } from '../../utils/logger.js';
import { initChatManager, setChatManagerDoc, refreshChatManager } from './ChatManager.js';
import { initGeneratorExtras, activateExtrasView, refreshExtrasOnOpen, openExtrasAtFloor } from './GeneratorExtras.js';
import { isInChatPage } from '../../core/contextBottomUI.js';
import { getAvatarThumbUrl, getAvatarFullUrl } from '../../shared/characterBridge.js';
import { getTheme, getNextTheme, applyTheme, saveTheme } from '../../shared/themeScheme.js';
import configManager from '../../singleton/configManager.js';
import { generateWithPromptDialog } from '../../ui/messageAiButton.js';
import { listGeneratorsAtFloor, isSpecialGenerator } from '../../core/floorModuleStore.js';
import externalChatStore from '../../singleton/externalChatStore.js';
import { syncStPanelTheme, watchStPanelTheme } from '../../shared/iframeThemeSync.js';
import { initProgressBar, progressStart, progressSet, progressAuto, progressDone } from './progress.js';
import { showToast } from '../../shared/Toast.js';
import { renderContent, installDocHeightBridge } from '../../shared/generatorContentRender.js';
import { enhanceArticleMediaLightbox } from '../../shared/articleMediaLightbox.js';
import { translate } from '../../../../../../i18n.js';
import { buildTimelineIndex } from './timelineIndex.js';

const LOG_TAG = '[ChatReader]';

// 分页大小：每页消息条数
const PAGE_SIZE = 2;
// 阅读位置记忆 key（localStorage）：{ [chatKey]: page(0-based) }
const POS_STORAGE_KEY = 'ccore_reader_pos';
// 上次停留的 tab 记忆 key（localStorage）：'extras' | 'read' | 'manage'
const TAB_STORAGE_KEY = 'ccore_reader_tab';
// 正文是否套用 ST 消息背景色（与番外独立记忆）
const ST_BG_KEY = 'ccore_reader_st_bg';
// 背景色所需的 ST 变量作用域（iframe 无法自动继承父文档变量，需从 ST 主文档读取后注入）
const ST_BG_STYLE_ID = 'ccore-reader-st-theme';
const ST_BG_VARS = ['--SmartThemeBotMesBlurTintColor'];
// 正文文本常驻继承 ST 主题（字体/字号/文字色等）
const READER_TEXT_STYLE_ID = 'ccore-reader-text-theme';

let doc = null;
let bodyEl = null;
let pageInput = null;
let prevPageBtn = null;
let nextPageBtn = null;
let pageIndicatorEl = null;
let footerEl = null;

// 阅读视图：左角色树 + 顶部聊天栏（与番外同构）
let splitEl = null;
let charListEl = null;
let charLabelEl = null;
let chatSelectEl = null;
let asideToggleBtn = null;
let charSearchEl = null;
let stBgBtn = null;
let stBgOn = false;
let stBgThemeDispose = null;
let readerTextThemeDispose = null;
let activeCharIdx = -1;

// 聊天选择弹窗（保留给旧导出，阅读页已改用下拉）
let chatModalEl = null;
let chatModalTitleEl = null;
let chatModalBodyEl = null;
let chatModalCloseBtn = null;

let currentPage = 0; // 当前页（0-based）
let lightboxEl = null;

// 时间线目录（阅读视图左侧栏）
let timelineToggleBtn = null;
let timelineDrawerEl = null;
let timelineListEl = null;
let timelineSearchEl = null;
let timelineOpen = false;
// 时间线索引缓存：{ chatKey, entries }，切换聊天/重新进入阅读时失效
let timelineCache = null;
// 时间线交互状态：当前页覆盖的楼层区间（页内浅高亮）/ 最近点击的楼层 / 展开详情的楼层
let timelinePageRange = { start: 0, end: 0 };
let timelineSelectedMesId = null;
let timelineExpandedMesId = null;
// 点击时间线跳转时优先滚到被点击的条目（翻页时清空，退回滚到页内第一条）
let timelineScrollTargetMesId = null;

// 沉浸模式改为顶栏按钮手动开合，不再依赖滚动判定



// 当前阅读的聊天（非当前打开会话时，缓存已加载的消息）
let activeChatMessages = null;
// 当前阅读的角色对象（历史聊天用其头像；当前聊天时从 ST 上下文取）
let activeChar = null;
// 当前聊天标识（用于记忆阅读位置）：历史聊天=文件名，当前聊天=sessionName
let activeChatKey = '';

/**
 * 初始化阅读器（入口，由 EntryButton 在 iframe 加载后调用，幂等）。
 * @param {Document} iframeDoc
 */
export function initChatReader(iframeDoc) {
    if (!iframeDoc || iframeDoc === doc) {
        // 同 doc 重复调用：保留上次阅读的聊天与位置（keepAlive 重开）
        if (iframeDoc && iframeDoc === doc) {
            // 抽屉重开：当前聊天可能已变化，实时聊天对应的文件缓存不再可信
            invalidateStaleCurrentChatCache();
            refreshReadViewOnOpen();
            // 抽屉常驻：保持上次停留的 tab（不再按是否在聊天页切换）。
            // 停在番外 tab 时重开：刷新角色/聊天与当前会话内容（会话 A→B 在这里纠正）
            refreshExtrasOnOpen();
            // 管理页角色列表也按当前角色重排（重开不重新 init，避免重复绑定事件）
            refreshChatManager();
        }
        return;
    }
    doc = iframeDoc;
    initProgressBar(doc);
    invalidateStaleCurrentChatCache();

    bodyEl = doc.getElementById('reader-body');
    footerEl = doc.getElementById('reader-footer');
    splitEl = doc.querySelector('#reader-view-read .md-split');
    pageInput = doc.getElementById('reader-page-input');
    prevPageBtn = doc.getElementById('reader-prev-page');
    nextPageBtn = doc.getElementById('reader-next-page');
    pageIndicatorEl = doc.getElementById('reader-page-current');
    charListEl = doc.getElementById('reader-char-list');
    charLabelEl = doc.getElementById('reader-char-label');
    chatSelectEl = doc.getElementById('reader-chat-select');
    asideToggleBtn = doc.getElementById('reader-aside-toggle');
    charSearchEl = doc.getElementById('reader-char-search');
    chatModalEl = doc.getElementById('reader-chat-modal');
    chatModalTitleEl = doc.getElementById('reader-chat-modal-title');
    chatModalBodyEl = doc.getElementById('reader-chat-modal-body');
    chatModalCloseBtn = doc.getElementById('reader-chat-modal-close');
    stBgBtn = doc.getElementById('reader-st-bg-btn');
    timelineToggleBtn = doc.getElementById('reader-timeline-toggle');
    timelineDrawerEl = doc.getElementById('reader-timeline');
    timelineListEl = doc.getElementById('reader-timeline-list');
    timelineSearchEl = doc.getElementById('reader-timeline-search');
    // 角色/聊天选择：左侧角色树 + 顶部下拉（与番外同构）

    if (!bodyEl || !prevPageBtn || !nextPageBtn || !charListEl) {
        errorLog(LOG_TAG, '阅读器 DOM 不完整，初始化失败');
        return;
    }

    // 翻页
    prevPageBtn.addEventListener('click', () => gotoPage(currentPage - 1));
    nextPageBtn.addEventListener('click', () => gotoPage(currentPage + 1));

    // 点击空白处关闭「生成番外」的生成内容选择菜单
    doc.addEventListener('click', closeGenMenu);

    // 页码跳转（底部翻页栏）
    const pageGoBtn = doc.getElementById('reader-page-go');
    if (pageGoBtn) {
        pageGoBtn.addEventListener('click', onPageJump);
        pageInput?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') onPageJump();
        });
    }

    // 角色搜索（实时过滤）
    if (charSearchEl) {
        charSearchEl.addEventListener('input', () => renderReaderCharList(charSearchEl.value));
    }

    // 聊天下拉：当前聊天 / 历史聊天
    if (chatSelectEl) {
        chatSelectEl.addEventListener('change', onReaderChatChange);
    }

    // 移动端：返回角色列表（移除单栏详情态）
    doc.getElementById('reader-back')?.addEventListener('click', () => {
        doc.body.classList.remove('mobile-view-detail-read');
    });

    // 切回阅读 tab：历史聊天→实时；当前聊天已被关闭→该聊天的历史只读
    doc.getElementById('reader-nav-read')?.addEventListener('click', () => {
        if (adoptCurrentChatForReader()) return;
        if (activeChatKey.startsWith('current:') && activeChar && !getCurrentChatDetails()?.sessionName) {
            void switchReaderToHistoryOfCurrentChat();
        }
    });

    // 桌面：收起/展开左角色栏
    if (asideToggleBtn) {
        asideToggleBtn.addEventListener('click', () => {
            const split = splitEl || doc.querySelector('#reader-view-read .md-split');
            applyReaderAsideState(!split?.classList.contains('aside-collapsed'));
        });
        applyReaderAsideState(false);
    }

    // 关闭按钮：由父窗口 EntryButton 在 onLoad 绑定（对齐其它编辑器惯例）。

    // 时间线目录
    if (timelineToggleBtn) {
        timelineToggleBtn.textContent = translate('ccore_timeline_title');
        timelineToggleBtn.title = translate('ccore_timeline_title');
        timelineToggleBtn.addEventListener('click', () => toggleTimeline());
    }

    // 背景：正文套用 ST 消息背景色（默认关，偏好本地记忆）
    if (stBgBtn) {
        stBgBtn.addEventListener('click', () => applyReaderStBg(!stBgOn));
        applyReaderStBg(readReaderStBg());
    }
    if (timelineSearchEl) {
        timelineSearchEl.placeholder = translate('ccore_timeline_search_placeholder');
        timelineSearchEl.addEventListener('input', renderTimeline);
    }
    if (timelineListEl) {
        timelineListEl.addEventListener('click', (e) => {
            const item = /** @type {HTMLElement} */ (e.target)?.closest?.('.reader-timeline-item');
            if (!item) return;
            const mesId = Number(item.getAttribute('data-mes-id'));
            if (!Number.isFinite(mesId)) return;

            // 再次点击当前页内的最近条目：展开/收起详情（与番外目录一致）
            if (mesId === timelineSelectedMesId && isOnTimelinePage(mesId)) {
                toggleTimelineDetail(item, mesId);
                return;
            }
            timelineSelectedMesId = mesId;
            timelineScrollTargetMesId = mesId;
            jumpToFloor(mesId);
        });
    }

    // 图片放大
    bodyEl.addEventListener('click', onBodyClick);

    // 主题同步（与其它编辑器一致）
    syncChatReaderTheme(doc);
    // 正文文本继承 ST 主题变量（字体/字号/文字色），与番外正文一致
    applyReaderTextTheme();

    // 聊天管理 tab（同为父窗口驱动，复用同一 doc）
    setChatManagerDoc(doc);
    initChatManager(doc);

    // 整页 HTML 消息（沙盒 iframe）的高度回传桥，与番外/生成内容总览共用
    installDocHeightBridge(doc.defaultView);

    // 沉浸阅读：顶栏按钮手动开合（右上角悬浮按钮退出）
    initImmersiveToggle();

    // 番外 tab（生成内容）：复用阅读器已加载的消息与聊天选择能力
    initGeneratorExtras(doc, {
        loadMessages: async (chatName, char) => {
            if (char?.name && chatName) {
                try {
                    const fastMsgs = await externalChatStore.tryLoadExternalExtrasOnly(char.name, chatName);
                    if (fastMsgs) {
                        infoLog(LOG_TAG, `番外页已直读外置分卷（跳过 .jsonl）：${char.name} / ${chatName}`);
                        return fastMsgs;
                    }
                } catch (err) {
                    debugLog(LOG_TAG, '番外直读外置分卷失败，回退常规加载:', err);
                }
            }
            return fetchChatByCharacter(chatName, char);
        },
        saveMessages: async (chatName, char, messages) => {
            if (await externalChatStore.trySaveExternalExtrasOnly(messages)) {
                return;
            }
            return saveChatByCharacter(chatName, char, messages);
        },
        jumpToMesId: (mesId) => {
            doc.getElementById('reader-nav-read')?.click();
            openCurrentChat();
            gotoPage(Math.floor(mesId / PAGE_SIZE));
        },
    });

    resetReadView();

    // 默认页：默认落「番外」，有上次选择的 tab 时按上次选择
    const lastTab = readLastReaderTab();
    const defaultTab = lastTab || 'extras';
    if (defaultTab === 'extras') {
        activateExtrasView();
    } else if (defaultTab === 'manage') {
        doc.getElementById('reader-nav-manage')?.click();
    } else {
        saveLastReaderTab('read');
    }
    infoLog(LOG_TAG, '阅读器初始化完成');
}

/**
 * 主题同步：继承父窗口的 st_continuity_theme，并监听 storage 事件。
 * @param {Document} iframeDoc
 */
export function syncChatReaderTheme(iframeDoc) {
    if (!iframeDoc) return;
    applyTheme(iframeDoc, getTheme());
    // 防重复注册（自定义属性，TS 断言绕过）
    const themeBound = /** @type {Document & {_ccReaderThemeBound?: boolean}} */ (iframeDoc);
    if (!themeBound._ccReaderThemeBound) {
        themeBound._ccReaderThemeBound = true;
        const iframeWin = iframeDoc.defaultView;
        iframeWin?.addEventListener('storage', (e) => {
            if (e.key === 'st_continuity_theme') {
                applyTheme(iframeDoc, e.newValue);
            }
        });

        // 标题点击切换主题（light → warm → dark 循环，顺序见 themeScheme）
        const headerTitle = iframeDoc.querySelector('.header-title');
        if (headerTitle) {
            const headerTitleEl = /** @type {HTMLElement} */ (headerTitle);
            headerTitleEl.style.cursor = 'pointer';
            headerTitleEl.title = '点击切换主题';
            headerTitleEl.addEventListener('click', () => {
                const current = iframeDoc.documentElement.getAttribute('data-theme');
                const next = saveTheme(getNextTheme(current));
                applyTheme(iframeDoc, next);
                iframeWin?.dispatchEvent(new CustomEvent('continuity-theme-change'));
            });
        }
    }
}

/* =====================================================
 * 首页：角色 → 聊天 选择
 * ===================================================== */

/* =====================================================
 * 阅读视图：角色树 + 聊天选择（与番外同构）
 * ===================================================== */

/** 应用阅读视图左角色栏收起状态 */
function applyReaderAsideState(collapsed) {
    if (!doc) return;
    const split = splitEl || doc.querySelector('#reader-view-read .md-split');
    if (!split) return;
    split.classList.toggle('aside-collapsed', !!collapsed);
    // 同步内联样式，避免样式表缓存导致规则未生效时按钮“没反应”
    const aside = split.querySelector('.md-aside');
    if (aside) aside.style.display = collapsed ? 'none' : '';
    if (asideToggleBtn) {
        asideToggleBtn.textContent = collapsed ? '❯' : '❮';
        asideToggleBtn.title = collapsed ? '展开角色栏' : '收起角色栏';
    }
}

/** 没有加载聊天时自动展示角色栏（桌面展开收起状态；手机退出详情单栏） */
function showReaderAsideWhenNoChat() {
    if (!doc || activeChatKey) return;
    doc.body.classList.remove('mobile-view-detail-read');
    if (!isNarrowScreen()) applyReaderAsideState(false);
}

/**
 * 清空阅读视图状态（正文、页码、时间线、聊天栏）。
 */
function clearReadView() {
    activeChatMessages = null;
    activeChar = null;
    activeChatKey = '';
    activeCharIdx = -1;
    timelineCache = null;
    timelinePageRange = { start: 0, end: 0 };
    timelineSelectedMesId = null;
    timelineExpandedMesId = null;
    timelineScrollTargetMesId = null;
    currentPage = 0;

    if (bodyEl) bodyEl.innerHTML = '';
    if (footerEl) footerEl.style.display = 'none';
    if (timelineToggleBtn) timelineToggleBtn.hidden = true;
    toggleTimeline(false);
    if (charLabelEl) charLabelEl.textContent = '';
    if (chatSelectEl) {
        chatSelectEl.innerHTML = '<option value="">请先在左侧选择角色…</option>';
        chatSelectEl.disabled = true;
    }
    // 移动端：清空后回到角色列表单栏
    doc?.body.classList.remove('mobile-view-detail-read');
    showReaderAsideWhenNoChat();
}

/**
 * 初始化阅读视图（首次打开）：清空后渲染角色树，聊天页内默认打开当前聊天。
 */
function resetReadView() {
    if (!doc) return;
    clearReadView();
    renderReaderCharList(charSearchEl?.value || '');

    const curName = isInChatPage() ? (getCurrentChatDetails()?.characterName || '') : '';
    const idx = curName ? (characters || []).findIndex((c) => c && c.name === curName) : -1;
    if (idx >= 0) {
        selectReaderCharacter(idx);
    } else if (bodyEl) {
        bodyEl.innerHTML = '<div class="reader-empty"><div class="reader-empty-icon">📖</div><div>在左侧选择角色，再选择聊天</div></div>';
    }
}

/**
 * 边界：正在看的历史聊天已被 ST 打开成当前聊天 → 自动切到实时模式。
 * 抽屉重开 / 切回阅读 tab 时调用，避免继续停留在旧文件快照上。
 * @param {{silent?: boolean}} [options] silent=true 不弹通知（视图不可见时用，避免与番外重复提示）
 * @returns {boolean} 是否发生了切换
 */
function adoptCurrentChatForReader({ silent = false } = {}) {
    if (!doc || !activeChar || !activeChatKey.startsWith('file:')) return false;
    const fileName = activeChatKey.slice('file:'.length);
    const cur = getCurrentChatDetails();
    const curName = String(cur?.sessionName || '').replace(/\.jsonl$/i, '');
    if (!cur?.characterName || !curName) return false;
    if (cur.characterName !== activeChar.name) return false;
    if (String(fileName).replace(/\.jsonl$/i, '') !== curName) return false;

    if (chatSelectEl) {
        let opt = Array.from(chatSelectEl.options).find(o => o.value === '__current__');
        if (!opt) {
            opt = doc.createElement('option');
            opt.value = '__current__';
            chatSelectEl.prepend(opt);
        }
        opt.textContent = `● 当前聊天：${cur.sessionName}`;
        // 去掉同名的历史项，避免出现两个一样的聊天
        Array.from(chatSelectEl.options).forEach(o => {
            if (o !== opt && o.value === fileName) o.remove();
        });
        chatSelectEl.value = '__current__';
    }
    openCurrentChat();
    if (!silent) showToast.info?.(`该聊天已是当前聊天，已切换到实时模式：${cur.sessionName}`);
    return true;
}

/**
 * keepAlive 重开：保留上次阅读的聊天与位置（与番外一致），不自动切到当前聊天。
 * 正在看的「当前聊天」被 ST 切走时按情况处理（见下），避免展示错误数据。
 */
async function refreshReadViewOnOpen() {
    if (!doc) return;
    // 视图不可见时静默升级，避免与番外各自弹一条同样的通知
    adoptCurrentChatForReader({ silent: !isReadViewActive() });
    if (activeChatKey.startsWith('current:')) {
        const curKey = `current:${getCurrentChatDetails()?.sessionName || ''}`;
        if (curKey !== activeChatKey) {
            // 当前聊天被关闭（而非切到别的聊天）→ 像番外一样转成该聊天的历史只读副本
            if (!getCurrentChatDetails()?.sessionName) {
                const ok = await switchReaderToHistoryOfCurrentChat();
                if (ok) return;
            }
            clearReadView();
            renderReaderCharList(charSearchEl?.value || '');
            if (bodyEl) bodyEl.innerHTML = '<div class="reader-empty"><div class="reader-empty-icon">📖</div><div>在左侧选择角色，再选择聊天</div></div>';
            return;
        }
    }
    renderReaderCharList(charSearchEl?.value || '');
    // 当前聊天是内存引用，重开时刷新一次以包含新消息；历史聊天保持快照
    if (activeChatMessages) {
        const maxPage = Math.max(0, Math.ceil(activeChatMessages.length / PAGE_SIZE) - 1);
        if (currentPage > maxPage) currentPage = maxPage;
        renderPage();
    }
}

/** 阅读 tab 是否可见（决定转换时是否提示/静默） */
function isReadViewActive() {
    return !!doc?.getElementById('reader-view-read')?.classList.contains('active');
}

// 转为历史只读的进行中任务：重开抽屉 + 切回阅读 tab 可能在同一次操作里各触发一次，
// 用同一个 Promise 复用，避免重复拉文件、重复弹通知。
let historySwitchPromise = null;

/**
 * 当前聊天已关闭：把阅读视图切到该聊天的历史只读副本
 * （与番外「已退出当前聊天」行为一致，而不是直接清空）。
 * @returns {Promise<boolean>} 是否转换成功
 */
function switchReaderToHistoryOfCurrentChat() {
    if (historySwitchPromise) return historySwitchPromise;
    const sessionName = activeChatKey.slice('current:'.length).replace(/\.jsonl$/i, '');
    if (!sessionName || !activeChar) return Promise.resolve(false);
    historySwitchPromise = (async () => {
        // 下拉补回该历史项并选中（重开后下拉可能已重建）
        if (chatSelectEl) {
            let opt = Array.from(chatSelectEl.options).find(o => o.value === sessionName);
            if (!opt) {
                opt = doc.createElement('option');
                opt.value = sessionName;
                opt.textContent = sessionName;
                chatSelectEl.prepend(opt);
            }
            chatSelectEl.value = sessionName;
            chatSelectEl.disabled = false;
        }
        try {
            const messages = await fetchChatByCharacter(sessionName, activeChar);
            if (!Array.isArray(messages) || messages.length === 0) return false;
            activeChatMessages = messages;
            activeChatKey = `file:${sessionName}`;
            enterReadingView(messages);
            showToast.info?.(`已退出当前聊天，「${sessionName}」转为只读模式`);
            return true;
        } catch (e) {
            errorLog(LOG_TAG, '转为历史只读失败:', e);
            return false;
        } finally {
            historySwitchPromise = null;
        }
    })();
    return historySwitchPromise;
}

/**
 * 渲染角色选择列表（阅读/管理共用）。
 * 抽公共渲染器，避免阅读与管理各自维护一份几乎相同的角色网格。
 * 头像为主的大卡片 + 实时搜索过滤；点卡片由调用方决定后续（弹窗选聊天 / 进阅读 / 进分析）。
 *
 * @param {object} opts
 * @param {Document} opts.doc iframe 文档
 * @param {HTMLElement} opts.gridEl 角色列表容器
 * @param {HTMLElement} [opts.titleEl] 标题元素（显示「选择角色」/「含当前聊天」）
 * @param {string} [opts.query] 搜索词（按角色名过滤，大小写不敏感）
 * @param {(idx:number)=>void} opts.onPick 点角色行的回调（传入角色索引）
 * @param {()=>void} opts.onPickCurrent 点「当前聊天」快捷入口的回调
 */
export function renderCharPicker({ doc, gridEl, titleEl, query = '', onPick, onPickCurrent }) {
    if (!doc || !gridEl) return;
    const frag = doc.createDocumentFragment();
    const q = (query || '').trim().toLowerCase();

    // 快捷入口：当前打开的聊天
    const current = getCurrentChatDetails();
    const hasCurrent = !!current?.characterName && !!current?.sessionName;
    if (hasCurrent) {
        const card = doc.createElement('div');
        card.className = 'reader-char-card reader-char-current';
        const avatar = doc.createElement('img');
        avatar.className = 'reader-char-avatar';
        avatar.alt = '';
        // 列表用缩略图小方框（省流量）；失败回退 ST 默认图
        const curChid = getCurrentChid();
        const curAvatarFile = curChid !== undefined && characters[curChid] ? characters[curChid].avatar : '';
        avatar.src = (curAvatarFile && curAvatarFile !== 'none') ? getAvatarThumbUrl(curAvatarFile) : (current.avatarImgURL || '');
        if (curAvatarFile && curAvatarFile !== 'none') {
            const onErr = () => {
                avatar.removeEventListener('error', onErr);
                avatar.src = current.avatarImgURL || '';
            };
            avatar.addEventListener('error', onErr);
        }
        const info = doc.createElement('div');
        info.className = 'reader-char-info';
        const name = doc.createElement('div');
        name.className = 'reader-char-name';
        name.textContent = `${current.characterName}`;
        const sub = doc.createElement('div');
        sub.className = 'reader-char-sub';
        sub.textContent = `当前聊天：${current.sessionName}`;
        info.append(name, sub);
        card.append(avatar, info);
        card.addEventListener('click', onPickCurrent);
        frag.appendChild(card);
    }

    // 所有角色（按名字实时过滤）
    const chars = Array.isArray(characters) ? characters : [];
    let shown = 0;
    chars.forEach((char, idx) => {
        const name = char.name || `角色 ${idx}`;
        if (q && !name.toLowerCase().includes(q)) return;
        shown++;
        const card = doc.createElement('div');
        card.className = 'reader-char-card';
        const avatar = doc.createElement('img');
        avatar.className = 'reader-char-avatar';
        avatar.alt = '';
        avatar.loading = 'lazy';
        const avFile = (char.avatar && char.avatar !== 'none') ? char.avatar : '';
        // 列表用缩略图小方框（省流量）；失败回退 ST 默认图
        avatar.src = avFile ? getAvatarThumbUrl(avFile) : '';
        if (avFile) {
            const onErr = () => {
                avatar.removeEventListener('error', onErr);
                try { avatar.src = getThumbnailUrl('avatar', avFile); } catch (e) { /* ignore */ }
            };
            avatar.addEventListener('error', onErr);
        }
        // 无头像时显示首字母占位
        if (!avFile) {
            card.classList.add('reader-char-noimg');
            const ph = doc.createElement('div');
            ph.className = 'reader-char-ph';
            ph.textContent = (name[0] || '?').toUpperCase();
            card.appendChild(ph);
        }
        // 覆盖层仅显示角色名
        const info = doc.createElement('div');
        info.className = 'reader-char-info';
        const nameEl = doc.createElement('div');
        nameEl.className = 'reader-char-name';
        nameEl.textContent = name;
        info.append(nameEl);
        card.append(avatar, info);
        card.addEventListener('click', () => onPick(idx));
        frag.appendChild(card);
    });

    gridEl.innerHTML = '';
    if (shown === 0 && !hasCurrent) {
        gridEl.innerHTML = '<div class="reader-loading">没有匹配的角色</div>';
    } else {
        gridEl.appendChild(frag);
    }

    if (titleEl) titleEl.textContent = hasCurrent ? '选择角色（含当前聊天快捷入口）' : '选择角色';
}

/**
 * 渲染左栏角色树（与番外/管理同款 .binding-tree-* 样式）。
 * @param {string} query 搜索词
 */
function renderReaderCharList(query) {
    if (!charListEl) return;
    charListEl.innerHTML = '';
    const q = String(query || '').trim().toLowerCase();
    const curCharName = getCurrentChatDetails()?.characterName || '';

    let list = (characters || []).map((char, i) => ({ char, idx: i }));
    if (q) list = list.filter(({ char }) => String(char?.name || '').toLowerCase().includes(q));
    // 当前角色置顶
    if (curCharName) {
        const ci = list.findIndex(({ char }) => char && char.name === curCharName);
        if (ci > 0) {
            const [cur] = list.splice(ci, 1);
            list.unshift(cur);
        }
    }

    for (const { char, idx } of list) {
        if (!char) continue;
        const item = doc.createElement('div');
        item.className = 'binding-tree-char';
        const row = doc.createElement('div');
        row.className = 'binding-tree-row' + (idx === activeCharIdx ? ' active' : '');
        row.dataset.idx = String(idx);
        row.appendChild(makeReaderAvatar(char.avatar, char.name));
        const name = doc.createElement('span');
        name.className = 'binding-tree-name';
        name.textContent = char.name || '';
        row.appendChild(name);
        if (curCharName && char.name === curCharName) {
            const dot = doc.createElement('span');
            dot.className = 'binding-tree-current';
            dot.textContent = '●';
            dot.title = '当前角色';
            row.appendChild(dot);
        }
        row.addEventListener('click', () => {
            charListEl.querySelectorAll('.binding-tree-row.active').forEach((r) => r.classList.remove('active'));
            row.classList.add('active');
            selectReaderCharacter(idx);
        });
        item.appendChild(row);
        charListEl.appendChild(item);
    }
}

/**
 * 角色头像（缩略图，失败回退首字母占位）。
 * @param {string} avatarFile
 * @param {string} name
 * @returns {HTMLElement}
 */
function makeReaderAvatar(avatarFile, name) {
    const ph = String(name || '?').trim().charAt(0).toUpperCase();
    const url = (avatarFile && avatarFile !== 'none') ? getAvatarThumbUrl(avatarFile) : '';
    if (url) {
        const img = doc.createElement('img');
        img.className = 'binding-tree-avatar';
        img.src = url;
        img.dataset.ph = ph;
        img.onerror = () => {
            const s = doc.createElement('span');
            s.className = 'binding-tree-avatar';
            s.textContent = ph;
            img.replaceWith(s);
        };
        return img;
    }
    const span = doc.createElement('span');
    span.className = 'binding-tree-avatar';
    span.textContent = ph;
    return span;
}

/**
 * 选中角色：填充聊天下拉并打开默认聊天。
 * @param {number} idx
 */
function selectReaderCharacter(idx) {
    if (!characters[idx]) return;
    activeCharIdx = idx;
    activeChar = characters[idx];
    if (charLabelEl) charLabelEl.textContent = activeChar.name || '';
    // 移动端：选中角色后切到右侧单栏
    doc?.body.classList.add('mobile-view-detail-read');
    populateReaderChatSelect();
}

/**
 * 填充聊天下拉：当前角色置顶「● 当前聊天」，其余为历史聊天文件。
 * 有当前聊天时立即用内存 chat 渲染，不等历史列表接口。
 */
async function populateReaderChatSelect() {
    if (!chatSelectEl) return;
    invalidateStaleCurrentChatCache();
    const char = activeChar;
    const charIdx = activeCharIdx;
    const cur = getCurrentChatDetails();
    const isCurChar = !!char && !!cur?.characterName && char.name === cur.characterName;

    chatSelectEl.innerHTML = '';
    chatSelectEl.disabled = true;

    let hasCurrent = false;
    if (isCurChar && cur?.sessionName) {
        const opt = doc.createElement('option');
        opt.value = '__current__';
        opt.textContent = `● 当前聊天：${cur.sessionName}`;
        chatSelectEl.appendChild(opt);
        chatSelectEl.disabled = false;
        chatSelectEl.value = '__current__';
        hasCurrent = true;
        openCurrentChat();
    } else {
        chatSelectEl.innerHTML = '<option value="">正在加载聊天列表…</option>';
    }

    let chats = [];
    try {
        chats = (await getCharacterChatsCached(charIdx, char)) || [];
    } catch (e) {
        chats = [];
    }
    // 等待期间切换了角色：丢弃过期结果
    if (activeCharIdx !== charIdx) return;

    chats.sort((a, b) => chatTimeValue(b.last_mes) - chatTimeValue(a.last_mes));
    // 没有当前聊天时先清掉「加载中」占位项，否则占位项会被当成第一个聊天
    if (!hasCurrent) chatSelectEl.innerHTML = '';
    const frag = doc.createDocumentFragment();
    for (const meta of chats) {
        const fileName = String(meta.file_name || '').replace(/\.jsonl$/i, '');
        if (!fileName) continue;
        if (isCurChar && fileName === String(cur?.sessionName || '')) continue;
        const opt = doc.createElement('option');
        opt.value = fileName;
        opt.textContent = `${fileName}（${meta.chat_items ?? 0} 层）`;
        frag.appendChild(opt);
    }
    chatSelectEl.appendChild(frag);

    if (hasCurrent) return;
    const first = chatSelectEl.options[0];
    if (first) {
        chatSelectEl.disabled = false;
        chatSelectEl.value = first.value;
        openChatFromFiles(first.value, activeChar);
    } else {
        chatSelectEl.innerHTML = '<option value="">该角色暂无聊天记录</option>';
        if (bodyEl) bodyEl.innerHTML = '<div class="reader-empty"><div>该角色暂无聊天记录</div></div>';
        showReaderAsideWhenNoChat();
    }
}

/**
 * 聊天下拉变化：当前聊天走内存，历史聊天按文件名加载。
 */
function onReaderChatChange() {
    const value = chatSelectEl?.value || '';
    if (!value) return;
    if (value === '__current__') {
        openCurrentChat();
        return;
    }
    openChatFromFiles(value, activeChar);
}

/**
 * 聊天选择弹窗：阅读/管理共用壳。
 * 点击角色卡片后弹出，列出该角色的聊天文件；关闭即回到角色列表（天然可返回）。
 * 弹窗顶部显示角色**原图**头像（高清，与 ST 聊天大图同源），列表用缩略图的小方框在卡片上。
 *
 * @param {object} opts
 * @param {string} opts.title 弹窗标题
 * @param {string} [opts.avatarFile] 角色 avatar 文件名；提供则在弹窗顶部拉取原图显示
 * @param {() => (Array|Promise<Array>)} opts.getChats 返回聊天元数据数组（可异步）
 * @param {(chatMeta:object)=>void} opts.onPick 点某聊天条目的回调
 */
export function openChatModal({ title, avatarFile, getChats, onPick }) {
    if (!chatModalEl || !chatModalBodyEl) return;
    if (chatModalTitleEl) chatModalTitleEl.textContent = title || '选择聊天';
    // 弹窗顶部角色原图（高清）；无图则不显示头部
    const headerEl = chatModalEl.querySelector('.reader-chat-modal-header');
    if (headerEl) {
        if (avatarFile && avatarFile !== 'none') {
            headerEl.style.display = 'flex';
            const img = headerEl.querySelector('.reader-chat-modal-avatar');
            if (img) {
                img.src = getAvatarFullUrl(avatarFile);
                img.onerror = () => { headerEl.style.display = 'none'; };
            }
        } else {
            headerEl.style.display = 'none';
        }
    }
    chatModalBodyEl.innerHTML = '<div class="reader-loading">加载聊天列表…</div>';
    chatModalEl.style.display = 'flex';

    Promise.resolve()
        .then(() => getChats())
        .then((chats) => renderChatModalList(chats, onPick))
        .catch((e) => {
            errorLog(LOG_TAG, '加载聊天列表失败:', e);
            if (chatModalBodyEl) chatModalBodyEl.innerHTML = '<div class="reader-loading reader-loading-error">加载失败，请重试</div>';
        });
}

/**
 * 渲染弹窗内的聊天列表。
 * @param {Array} chats 聊天元数据数组
 * @param {(chatMeta:object)=>void} onPick
 */
function renderChatModalList(chats, onPick) {
    if (!chatModalBodyEl) return;
    if (!Array.isArray(chats) || chats.length === 0) {
        chatModalBodyEl.innerHTML = '<div class="reader-loading">该角色暂无聊天记录</div>';
        return;
    }
    // 按最后消息时间倒序（新 → 旧）。用副本排序，避免改动调用方可能缓存/复用的数组。
    const sorted = chats.slice().sort((a, b) => chatTimeValue(b.last_mes) - chatTimeValue(a.last_mes));
    const frag = doc.createDocumentFragment();
    sorted.forEach((chatMeta) => {
        const item = doc.createElement('div');
        item.className = 'reader-chat-item interactable';
        item.title = `file: ${chatMeta.file_name}`;

        const name = doc.createElement('div');
        name.className = 'reader-chat-name';
        const fileName = String(chatMeta.file_name || '').replace(/\.jsonl$/i, '');
        name.textContent = fileName;

        const meta = doc.createElement('div');
        meta.className = 'reader-chat-meta';
        meta.textContent = [
            `楼层 ${chatMeta.chat_items ?? 0}`,
            formatChatTime(chatMeta.last_mes),
            chatMeta.file_size ? chatMeta.file_size : '',
        ].filter(Boolean).join(' · ');

        item.append(name, meta);
        item.addEventListener('click', () => {
            closeChatModal();
            onPick(chatMeta);
        });
        frag.appendChild(item);
    });
    chatModalBodyEl.innerHTML = '';
    chatModalBodyEl.appendChild(frag);
}

/**
 * 关闭聊天选择弹窗（回到角色列表）。
 */
export function closeChatModal() {
    if (chatModalEl) chatModalEl.style.display = 'none';
    if (chatModalBodyEl) chatModalBodyEl.innerHTML = '';
}

/**
 * 绑定弹窗关闭交互（关闭按钮 / 点遮罩 / ESC），init 时调用一次。
 */
function bindChatModal() {
    if (!chatModalEl) return;
    const close = () => closeChatModal();
    chatModalCloseBtn?.addEventListener('click', close);
    // 点遮罩（modal-mask 本身，而非内部 modal）关闭
    chatModalEl.addEventListener('click', (e) => {
        if (e.target === chatModalEl) close();
    });
    doc.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && chatModalEl.style.display !== 'none') close();
    });
}

/**
 * 打开非当前聊天（从文件加载消息）。
 * ⚠️ 不能用 ST 的 getChatsFromFiles（它内部写死用当前打开角色 characters[context.characterId]
 *    请求，加载别的角色聊天会取错数据）；这里直接 fetch /api/chats/get，用目标角色参数。
 * @param {string} chatName 聊天文件名（不含扩展名）
 * @param {object} char 角色对象
 */
async function openChatFromFiles(chatName, char) {
    if (!chatName) return;
    // 边界：选中的历史聊天恰好就是 ST 正在打开的聊天 → 直接用内存 chat，
    // 不读文件副本（否则会看到旧快照，且与 live 数据不一致）。
    const cur = getCurrentChatDetails();
    const curName = String(cur?.sessionName || '').replace(/\.jsonl$/i, '');
    if (cur?.characterName && curName
        && char?.name === cur.characterName
        && String(chatName).replace(/\.jsonl$/i, '') === curName) {
        openCurrentChat();
        return;
    }
    try {
        const messages = await fetchChatByCharacter(chatName, char);
        if (!Array.isArray(messages)) {
            if (bodyEl) bodyEl.innerHTML = '<div class="reader-loading reader-loading-error">加载失败，请重试</div>';
            return;
        }
        activeChatMessages = messages;
        activeChar = char;
        activeChatKey = `file:${chatName}`;
        enterReadingView(messages);
    } catch (e) {
        errorLog(LOG_TAG, '加载聊天消息失败:', e);
        if (bodyEl) bodyEl.innerHTML = '<div class="reader-loading reader-loading-error">加载失败，请重试</div>';
    }
}

/**
 * 聊天文件缓存 + 并发去重：阅读与番外共用（番外经 ctx.loadMessages 调到这里），
 * 同一聊天不会重复请求；保存后更新缓存。
 */
const CHAT_FILE_TTL = 5 * 60 * 1000;
const CHAT_FILE_CACHE_MAX = 1;
const chatFileCache = new Map(); // key -> { messages, meta, ts }
const chatFileInflight = new Map(); // key -> Promise

function getCachedChatFile(key) {
    const item = chatFileCache.get(key);
    if (!item) return null;
    if (Date.now() - item.ts > CHAT_FILE_TTL) {
        chatFileCache.delete(key);
        return null;
    }
    // 命中后挪到末尾（Map 插入序做简易 LRU）
    chatFileCache.delete(key);
    chatFileCache.set(key, item);
    return item.messages;
}

/** 取缓存中的首行元数据（与消息同源、同 TTL），未命中返回 null */
function getCachedChatMeta(key) {
    const item = chatFileCache.get(key);
    if (!item) return null;
    if (Date.now() - item.ts > CHAT_FILE_TTL) {
        chatFileCache.delete(key);
        return null;
    }
    return item.meta || null;
}

function setCachedChatFile(key, messages, meta) {
    chatFileCache.delete(key);
    chatFileCache.set(key, { messages, meta: meta || null, ts: Date.now() });
    while (chatFileCache.size > CHAT_FILE_CACHE_MAX) {
        chatFileCache.delete(chatFileCache.keys().next().value);
    }
}

/** 让某聊天的文件缓存失效（其它路径写回聊天文件后调用）。 */
export function invalidateChatFileCache(chatName, char) {
    if (!char) return;
    chatFileCache.delete(`${char.name}::${chatName}`);
}

// 上次见到的当前聊天（角色名::会话名）：用于检测「历史聊天变成当前聊天 / 当前聊天变回历史」，
// 切换瞬间失效该聊天的文件缓存，避免把旧快照当成实时内容。
let lastCurrentChatKey = '';

/** 当前聊天标识（拿不到返回空串） */
function currentChatKey() {
    const cur = getCurrentChatDetails();
    return cur?.characterName && cur?.sessionName ? `${cur.characterName}::${cur.sessionName}` : '';
}

/**
 * 当前聊天的文件副本已失效（实时内容与磁盘/缓存可能不一致）：
 * 只要检测到当前聊天和上次不同，就丢掉新旧两个聊天的文件缓存。
 */
export function invalidateStaleCurrentChatCache() {
    const key = currentChatKey();
    if (key === lastCurrentChatKey) return;
    if (lastCurrentChatKey) chatFileCache.delete(lastCurrentChatKey);
    if (key) chatFileCache.delete(key);
    lastCurrentChatKey = key;
}

/**
 * 按 Content-Length 流式读取响应，边读边推进进度条；无长度信息时退回 json()。
 * @param {Response} response
 */
async function readJsonWithProgress(response) {
    const total = Number(response.headers.get('content-length') || 0);
    // 必须先判断再取 reader：getReader 会锁定响应体，之后 response.json() 会抛错
    if (!total || !response.body) {
        // 无真实总量（酒馆默认 gzip 压缩响应，不返回 Content-Length）：按时间推进
        progressAuto();
        return response.json();
    }
    const reader = response.body.getReader();
    const chunks = [];
    let loaded = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
            chunks.push(value);
            loaded += value.byteLength;
            progressSet(loaded / total);
        }
    }
    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder().decode(merged));
}

/**
 * 聊天列表缓存 + 并发去重：阅读 / 番外 / 管理三个视图共用，
 * 一个视图拉过之后，其它视图切过去不再重复请求。
 */
const CHAT_LIST_TTL = 30 * 1000;
const chatListCache = new Map(); // charKey -> { chats, ts }
const chatListInflight = new Map(); // charKey -> Promise

function chatListKey(char, charIdx) {
    return char?.avatar || char?.name || `idx:${charIdx}`;
}

/**
 * 取某角色的聊天文件列表（带缓存与并发去重，进度条也在这里统一处理）。
 * @param {number} charIdx 角色索引
 * @param {object} [char] 角色对象（用于缓存 key，缺省时退回索引）
 * @returns {Promise<Array>}
 */
export async function getCharacterChatsCached(charIdx, char) {
    if (!Number.isInteger(charIdx) || charIdx < 0) return [];
    const key = chatListKey(char, charIdx);
    const cached = chatListCache.get(key);
    if (cached && Date.now() - cached.ts < CHAT_LIST_TTL) return cached.chats;
    const inflight = chatListInflight.get(key);
    if (inflight) return inflight;

    const task = (async () => {
        progressStart({ auto: true });
        try {
            const chats = (await getPastCharacterChats(charIdx)) || [];
            chatListCache.set(key, { chats, ts: Date.now() });
            return chats;
        } finally {
            progressDone();
        }
    })();
    chatListInflight.set(key, task);
    try {
        return await task;
    } finally {
        chatListInflight.delete(key);
    }
}

/**
 * 按目标角色加载指定聊天消息（等价 ST 的 getChatsFromFiles，但指定角色而非当前打开角色）。
 * @param {string} chatName 聊天文件名（不含扩展名）
 * @param {object} char 角色对象
 * @returns {Promise<Array|null>} 消息数组（首条元数据已移除）；失败返回 null
 */
async function fetchChatByCharacter(chatName, char) {
    if (!char) return null;
    const key = `${char.name}::${chatName}`;
    const cached = getCachedChatFile(key);
    if (cached) return cached;
    const inflight = chatFileInflight.get(key);
    if (inflight) return inflight;

    const task = (async () => {
        progressStart({ delay: 0 });
        try {
            const response = await fetch('/api/chats/get', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({
                    ch_name: char.name,
                    file_name: chatName,
                    avatar_url: char.avatar,
                }),
                cache: 'no-cache',
            });
            if (!response.ok) return null;
            const data = await readJsonWithProgress(response);
            if (!Array.isArray(data)) return null;
            // 首行是聊天元数据（user_name / create_date / chat_metadata），
            // 消息数组按 ST getChatsFromFiles 的语义切掉它，但元数据要留着给保存用
            const meta = data[0] || null;
            const rawMessages = data.slice(1);
            const hydrated = await externalChatStore.hydrateChatData(rawMessages, meta?.chat_metadata || {});
            setCachedChatFile(key, hydrated.messages, meta);
            return hydrated.messages;
        } finally {
            progressDone();
        }
    })();
    chatFileInflight.set(key, task);
    try {
        return await task;
    } finally {
        chatFileInflight.delete(key);
    }
}

/**
 * 写回指定角色的历史聊天文件（保留首行元数据；与 ChatManager 的保存路径一致）。
 * @param {string} chatName 聊天文件名（不含扩展名）
 * @param {object} char 角色对象
 * @param {Array} messages 不含元数据的消息数组
 */
async function saveChatByCharacter(chatName, char, messages) {
    if (!char || !Array.isArray(messages)) throw new Error('参数不完整');
    const cacheKey = `${char.name}::${chatName}`;
    // 首行元数据优先用加载时缓存的（与消息同一个响应），未命中才重新拉取整份文件
    let meta = getCachedChatMeta(cacheKey);
    if (!meta) {
        try {
            const rawResp = await fetch('/api/chats/get', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ ch_name: char.name, file_name: chatName, avatar_url: char.avatar }),
                cache: 'no-cache',
            });
            if (rawResp.ok) {
                const data = await rawResp.json();
                if (Array.isArray(data) && data.length > 0) meta = data[0];
            }
        } catch (e) {
            // 元数据读取失败时按无元数据写回
        }
    }
    const prep = await externalChatStore.prepareHistorySave(meta, messages, {
        charName: char.name,
        chatName,
    });
    const saveMeta = prep.meta;
    const saveMessagesPayload = prep.messagesToSave;
    const response = await fetch('/api/chats/save', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            file_name: chatName,
            avatar_url: char.avatar,
            chat: saveMeta ? [saveMeta, ...saveMessagesPayload] : saveMessagesPayload,
            force: true,
        }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result = await response.json().catch(() => ({}));
    if (result?.error) throw new Error(result.error);
    // 保存成功：同步缓存（保留 hydrated 消息与剥离后的首行元数据），另一视图再打开同一聊天时直接命中
    setCachedChatFile(cacheKey, messages, saveMeta);
    // 列表里的层数/最后消息时间已变，失效该角色的列表缓存
    chatListCache.delete(chatListKey(char, -1));
}

/**
 * 打开当前打开的聊天（直接用 ST 的 chat live binding）。
 */
function openCurrentChat() {
    // 切到实时聊天：丢掉该聊天的文件快照缓存
    invalidateStaleCurrentChatCache();
    if (!Array.isArray(chat) || chat.length === 0) {
        if (bodyEl) bodyEl.innerHTML = '<div class="reader-loading">当前聊天为空</div>';
        showReaderAsideWhenNoChat();
        return;
    }
    activeChatMessages = chat;
    // 保留 activeChar：同一角色下可随时切回历史聊天
    const details = getCurrentChatDetails();
    activeChatKey = `current:${details?.sessionName || ''}`;
    enterReadingView(chat);
}

/* =====================================================
 * 阅读视图（分页）
 * ===================================================== */

/**
 * 进入阅读视图。
 * @param {Array} messages 聊天消息数组
 */
function enterReadingView(messages) {
    if (!doc) return;
    if (footerEl) footerEl.style.display = '';
    if (pageInput) pageInput.style.display = '';
    const pageGoBtn = doc.getElementById('reader-page-go');
    if (pageGoBtn) pageGoBtn.style.display = '';

    // 时间线：进入阅读视图显示入口；切换聊天/重新进入时索引失效
    if (timelineToggleBtn) timelineToggleBtn.hidden = false;
    timelineCache = null;
    timelinePageRange = { start: 0, end: 0 };
    timelineSelectedMesId = null;
    timelineExpandedMesId = null;
    timelineScrollTargetMesId = null;
    // 手机：目录默认收起（浮层覆盖正文），桌面保持展开
    toggleTimeline(!isNarrowScreen());

    // 恢复阅读位置（记忆页；无记录则第一页）
    currentPage = getSavedPage(activeChatKey, messages.length);
    renderPage();
}

/**
 * 读取当前应渲染的消息源（当前聊天或已加载的历史聊天）。
 */
function getMessages() {
    return activeChatMessages && activeChatMessages.length > 0 ? activeChatMessages : chat;
}

/**
 * 渲染当前页（PAGE_SIZE 条消息）。
 */
function renderPage() {
    if (!doc) return;
    const messages = getMessages();
    if (!messages || messages.length === 0) {
        bodyEl.innerHTML = '<div class="reader-empty"><div class="reader-empty-icon">📖</div><div>当前聊天没有消息</div></div>';
        updatePageControls();
        return;
    }

    // 移动端：有内容即切到右侧单栏
    doc.body.classList.add('mobile-view-detail-read');

    const total = messages.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    // 夹取页码
    if (currentPage < 0) currentPage = 0;
    if (currentPage > totalPages - 1) currentPage = totalPages - 1;

    const start = currentPage * PAGE_SIZE;
    const end = Math.min(total, start + PAGE_SIZE);

    const frag = doc.createDocumentFragment();
    for (let i = start; i < end; i++) {
        frag.appendChild(renderMessage(i));
    }
    bodyEl.innerHTML = '';
    bodyEl.appendChild(frag);
    // 重渲后旧菜单节点已被移除，清掉引用
    genMenuEl = null;

    // 翻页后回到页首，并恢复被沉浸阅读收起的顶栏/底栏
    bodyEl.scrollTop = 0;
    doc.body.classList.remove('reader-immersive');

    updatePageControls();
    syncTimelineToPage();
    debugLog(LOG_TAG, `渲染第 ${currentPage + 1} 页（楼层 ${start}-${end - 1}）`);
}

/**
 * 更新页码控件。
 */
function updatePageControls() {
    const messages = getMessages();
    const total = messages?.length || 0;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

    if (pageIndicatorEl) pageIndicatorEl.textContent = `第 ${currentPage + 1} / ${totalPages} 页`;
    if (pageInput) pageInput.value = String(currentPage + 1);

    if (prevPageBtn) prevPageBtn.disabled = currentPage <= 0;
    if (nextPageBtn) nextPageBtn.disabled = currentPage >= totalPages - 1;
}

/**
 * 跳转到指定页（0-based，自动夹取）。
 * @param {number} page
 */
function gotoPage(page) {
    const messages = getMessages();
    const total = messages?.length || 0;
    if (total === 0) return;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const clamped = Math.max(0, Math.min(totalPages - 1, page));
    if (clamped === currentPage) return;
    currentPage = clamped;
    renderPage();
    // 记忆阅读位置
    saveCurrentPage();
    // 回到顶部
    if (bodyEl) bodyEl.scrollTop = 0;
}

/**
 * 页码跳转（顶部输入）。
 */
function onPageJump() {
    if (!pageInput) return;
    const val = parseInt(pageInput.value, 10);
    if (isNaN(val)) return;
    gotoPage(val - 1);
}

/* =====================================================
 * 时间线抽屉（阅读视图）
 * ===================================================== */

/**
 * 展开/收起时间线抽屉。
 * @param {boolean} [force] 不传则切换
 */
function toggleTimeline(force) {
    const open = force === undefined ? !timelineOpen : !!force;
    timelineOpen = open;
    if (timelineDrawerEl) timelineDrawerEl.hidden = !open;
    if (timelineToggleBtn) timelineToggleBtn.classList.toggle('active', open);
    if (open) renderTimeline(true);
}

/**
 * 应用「正文 ST 消息背景色」开关（只切 class，颜色由 CSS 变量提供）。
 * @param {boolean} on
 */
function applyReaderStBg(on) {
    stBgOn = !!on;
    bodyEl?.classList.toggle('st-bg', stBgOn);
    stBgBtn?.classList.toggle('active', stBgOn);
    applyReaderStBgVars();
    try {
        localStorage.setItem(ST_BG_KEY, stBgOn ? '1' : '0');
    } catch (e) {
        // 隐私模式等写入失败：忽略，仅本次会话生效
    }
}

/**
 * 把 ST 的 --SmartThemeBotMesBlurTintColor 注入 iframe 的正文容器。
 * iframe 是独立 document，不注入时 var() 取不到值，只能落到灰色兜底（颜色不对）。
 * 只在背景开关打开时注入；关闭时移除并停止监听。
 */
function applyReaderStBgVars() {
    const iframe = doc?.defaultView?.frameElement;
    if (!iframe) return;

    if (!stBgOn) {
        stBgThemeDispose?.();
        stBgThemeDispose = null;
        doc.getElementById(ST_BG_STYLE_ID)?.remove();
        return;
    }

    const opts = {
        // 项目 token 映射用一个不存在的选择器，避免把 ST 变量映射外扩到阅读区其他元素
        scopeSelector: '.ccore-reader-st-scope',
        styleId: ST_BG_STYLE_ID,
        extraScope: '#reader-body',
        extraVars: ST_BG_VARS,
    };
    syncStPanelTheme(iframe, opts);
    if (!stBgThemeDispose) stBgThemeDispose = watchStPanelTheme(iframe, opts);
}

/**
 * 把 ST 主题变量注入到阅读正文（.reader-msg-text）。
 * 与番外正文同理：iframe 拿不到父文档变量，需读取后写入作用域。
 * 注意只作用于文本内容，消息头/目录等仍用项目 token。
 */
function applyReaderTextTheme() {
    const iframe = doc?.defaultView?.frameElement;
    if (!iframe) return;
    const opts = {
        scopeSelector: '#reader-body .reader-msg-text',
        styleId: READER_TEXT_STYLE_ID,
    };
    syncStPanelTheme(iframe, opts);
    if (!readerTextThemeDispose) readerTextThemeDispose = watchStPanelTheme(iframe, opts);
}

/** 读取阅读页背景开关偏好。 */
function readReaderStBg() {
    try {
        return localStorage.getItem(ST_BG_KEY) === '1';
    } catch (e) {
        return false;
    }
}

/**
 * 取时间线条目（按聊天缓存，只在需要时构建）。
 * @returns {Array}
 */
function getTimelineEntries() {
    if (timelineCache && timelineCache.chatKey === activeChatKey) return timelineCache.entries;
    let entries;
    try {
        entries = buildTimelineIndex(getMessages());
    } catch (e) {
        errorLog(LOG_TAG, '时间线索引构建失败:', e);
        entries = [];
    }
    timelineCache = { chatKey: activeChatKey, entries };
    return entries;
}

/**
 * 渲染时间线目录（按日期折叠 + 搜索过滤）。索引按聊天缓存，只在需要时构建。
 */
function renderTimeline(autoScroll = false) {
    if (!doc || !timelineListEl) return;

    const entries = getTimelineEntries();
    timelinePageRange = getTimelinePageRange();
    const query = (timelineSearchEl?.value || '').trim().toLowerCase();
    const filtered = query
        ? entries.filter(entry => [
            entry.timeText, entry.loc, entry.char, entry.key, entry.event, `#${entry.mesId}`,
        ].join(' ').toLowerCase().includes(query))
        : entries;

    timelineListEl.innerHTML = '';
    if (filtered.length === 0) {
        const empty = doc.createElement('div');
        empty.className = 'reader-timeline-empty';
        empty.textContent = translate(query ? 'ccore_timeline_no_match' : 'ccore_timeline_empty');
        timelineListEl.appendChild(empty);
        return;
    }

    // 按日期分组（条目已按楼层顺序，同日期自然相邻）
    const groups = new Map();
    for (const entry of filtered) {
        const key = entry.dayKey || '';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(entry);
    }

    for (const [dayKey, items] of groups) {
        const details = doc.createElement('details');
        details.className = 'reader-timeline-day';
        if (query) details.open = true; // 搜索时直接展开命中组

        const summary = doc.createElement('summary');
        summary.className = 'reader-timeline-day-head';
        const label = doc.createElement('span');
        label.className = 'reader-timeline-day-label';
        label.textContent = dayKey || '—';
        const count = doc.createElement('span');
        count.className = 'reader-timeline-day-count';
        count.textContent = String(items.length);
        summary.append(label, count);
        details.appendChild(summary);

        for (const entry of items) details.appendChild(buildTimelineItem(entry, dayKey));
        timelineListEl.appendChild(details);
    }

    applyTimelinePageHighlight(autoScroll);
}

/** 当前页覆盖的楼层区间（不依赖时间线索引，索引未构建时也能算） */
function getTimelinePageRange() {
    const start = currentPage * PAGE_SIZE;
    return { start, end: start + PAGE_SIZE };
}

/** 楼层是否落在当前页区间内 */
function isOnTimelinePage(mesId) {
    return mesId >= timelinePageRange.start && mesId < timelinePageRange.end;
}

/**
 * 把「页内高亮」应用到时间线 DOM：标 active、展开所在日期组、滚动到第一条。
 * 目录收起时只保留状态，等打开渲染时再应用。
 */
function applyTimelinePageHighlight(autoScroll = false) {
    if (!timelineListEl) return;
    const items = [];
    timelineListEl.querySelectorAll('.reader-timeline-item').forEach((el) => {
        const on = isOnTimelinePage(Number(el.getAttribute('data-mes-id')));
        el.classList.toggle('active', on);
        if (on) items.push(el);
    });
    if (items.length === 0 || !timelineOpen) return;

    // 优先滚到用户刚点击的条目，其次页内第一条
    const target = (timelineScrollTargetMesId != null
        ? items.find((el) => Number(el.getAttribute('data-mes-id')) === timelineScrollTargetMesId)
        : null) || items[0];
    const group = target.closest('.reader-timeline-day');
    if (group && !group.open) group.open = true;
    if (autoScroll) {
        scrollTimelineItemIntoView(target);
        timelineScrollTargetMesId = null;
    }
}

/** 只滚动时间线目录自身，避免连带滚动正文 */
function scrollTimelineItemIntoView(item) {
    const list = timelineListEl;
    if (!list || !item) return;
    const listRect = list.getBoundingClientRect();
    const rect = item.getBoundingClientRect();
    const pad = 8;
    if (rect.top < listRect.top + pad) {
        list.scrollTop -= (listRect.top + pad - rect.top);
    } else if (rect.bottom > listRect.bottom - pad) {
        list.scrollTop += rect.bottom - (listRect.bottom - pad);
    }
}

/** 翻页后同步时间线高亮（只更新页区间 + 已渲染 DOM，不触发索引构建） */
function syncTimelineToPage() {
    timelinePageRange = getTimelinePageRange();
    applyTimelinePageHighlight(true);
}

/**
 * 时间线时间显示：与日期分组同一天时省略重复日期；跨日（时间文本日期与分组不同）保留完整日期。
 * @param {string} timeText 原始时间文本（可能含日期 + 星期 + 时段）
 * @param {string} groupDayKey 日期分组 key（'YYYY-MM-DD 周X'）
 * @returns {string}
 */
function formatTimelineTime(timeText, groupDayKey) {
    const text = String(timeText || '').trim();
    if (!text) return '';
    const match = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\s*(周[一二三四五六日天])?\s*/);
    if (!match) return text; // 无日期（如「深夜」）原样显示
    const rest = text.slice(match[0].length).trim();
    if (!rest) return text;
    const date = `${match[1]}-${String(match[2]).padStart(2, '0')}-${String(match[3]).padStart(2, '0')}`;
    const groupDate = String(groupDayKey || '').split(' ')[0];
    return !groupDate || groupDate === date ? rest : text;
}

/** 折叠态摘要：有 key 优先 key，否则退到事件/地点/在场 */
function timelineSummary(entry) {
    return entry.key || entry.event || entry.loc || entry.char || '';
}

/**
 * 展开/收起条目详情（同时只展开一条，与番外目录一致）。
 * @param {HTMLElement} item
 * @param {number} mesId
 */
function toggleTimelineDetail(item, mesId) {
    const expand = timelineExpandedMesId !== mesId;
    timelineExpandedMesId = expand ? mesId : null;
    timelineListEl?.querySelectorAll('.reader-timeline-item.expanded')
        .forEach((el) => {
            if (el !== item) el.classList.remove('expanded');
        });
    item.classList.toggle('expanded', expand);
}

/**
 * 单个时间线条目（折叠态只显示楼层/时间/摘要，选中后再点展开详情）。
 * @param {object} entry
 * @param {string} groupDayKey
 * @returns {HTMLElement}
 */
function buildTimelineItem(entry, groupDayKey) {
    const item = doc.createElement('div');
    item.className = 'reader-timeline-item';
    if (isOnTimelinePage(entry.mesId)) item.classList.add('active');
    if (entry.mesId === timelineExpandedMesId) item.classList.add('expanded');
    item.setAttribute('data-mes-id', String(entry.mesId));

    const head = doc.createElement('div');
    head.className = 'reader-timeline-item-head';

    const floor = doc.createElement('span');
    floor.className = 'reader-timeline-floor';
    floor.textContent = `#${entry.mesId}`;

    const time = doc.createElement('span');
    time.className = 'reader-timeline-time';
    time.textContent = formatTimelineTime(entry.timeText, groupDayKey) || '—';

    const summary = doc.createElement('span');
    summary.className = 'reader-timeline-sum';
    summary.textContent = timelineSummary(entry);
    summary.title = entry.event || summary.textContent;

    const caret = doc.createElement('span');
    caret.className = 'reader-timeline-caret';
    caret.textContent = '▸';

    head.append(floor, time, summary, caret);
    item.appendChild(head);

    const detail = doc.createElement('div');
    detail.className = 'reader-timeline-detail';
    const addRow = (labelKey, text, className) => {
        if (!text) return;
        const row = doc.createElement('div');
        row.className = `reader-timeline-row ${className || ''}`.trim();
        const label = doc.createElement('span');
        label.className = 'reader-timeline-label';
        label.textContent = translate(labelKey);
        const value = doc.createElement('span');
        value.className = 'reader-timeline-value';
        value.textContent = text;
        row.append(label, value);
        detail.appendChild(row);
    };
    addRow('ccore_timeline_key', entry.key, 'reader-timeline-key');
    addRow('ccore_timeline_char', entry.char, 'reader-timeline-char');
    addRow('ccore_timeline_loc', entry.loc, 'reader-timeline-loc');
    addRow('ccore_timeline_event', entry.event, 'reader-timeline-event');
    item.appendChild(detail);

    return item;
}

/** 窄屏（手机）判定：目录改为覆盖式浮层 */
function isNarrowScreen() {
    return (doc?.defaultView?.innerWidth || 0) <= 768;
}

/**
 * 沉浸阅读：顶栏按钮手动开合（不再按滚动方向自动切换）。
 * 收起顶栏 / 底栏 / 桌面侧栏；退出入口是右上角悬浮的半透明按钮。
 * 只切 body class，具体收起哪些元素由 CSS 决定（手机不收起侧栏）。
 */
function initImmersiveToggle() {
    if (!doc) return;
    doc.getElementById('reader-immersive-btn')?.addEventListener('click', () => {
        setImmersive(!doc.body.classList.contains('reader-immersive'));
    });
    doc.getElementById('reader-immersive-exit')?.addEventListener('click', () => setImmersive(false));
}

/** 开关沉浸阅读（只切 body class，收起哪些元素由 CSS 决定） */
function setImmersive(on) {
    if (!doc) return;
    doc.body.classList.toggle('reader-immersive', !!on);
}

/**
 * 跳到指定楼层：先把包含该楼层的页渲染出来，再滚动到该消息。
 * @param {number} mesId
 */
function jumpToFloor(mesId) {
    const messages = getMessages();
    if (!messages || messages.length === 0) return;
    gotoPage(Math.floor(mesId / PAGE_SIZE));
    const target = bodyEl?.querySelector?.(`[data-mes-id="${mesId}"]`);
    if (!target) return;
    // 只让目标「露出来」，不再强制居中（居中会把页码滚到中间，页面一开就是半截）
    target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    // 手机：跳完把覆盖在正文上的目录收起
    if (isNarrowScreen()) toggleTimeline(false);
}

/**
 * 渲染单条消息。
 * @param {number} index
 * @returns {HTMLElement}
 */
function renderMessage(index) {
    const messages = getMessages();
    const mes = messages[index];
    if (!mes) return doc.createElement('div');

    const card = doc.createElement('div');
    card.className = 'reader-message';
    card.setAttribute('data-mes-id', String(index));

    // ---- 头部：头像 + 名字 + 时间 ----
    const header = doc.createElement('div');
    header.className = 'reader-message-header';

    const avatar = doc.createElement('img');
    avatar.className = 'reader-avatar';
    avatar.alt = '';
    avatar.loading = 'lazy';
    avatar.src = getAvatarUrl(mes);

    const name = doc.createElement('span');
    name.className = 'reader-msg-name';
    name.textContent = mes.name || (mes.is_user ? 'User' : 'Assistant');

    const meta = doc.createElement('span');
    meta.className = 'reader-msg-meta';
    meta.textContent = `#${index}`;

    header.append(avatar, name, meta);

    // 生成番外 / 查看番外按钮：仅当前聊天可用（历史聊天是只读聊天文件，与番外视图的禁用规则一致）
    if (activeChatKey.startsWith('current:')) {
        const outerSwipe = Number(mes?.swipe_id ?? 0) || 0;
        // 该层已有番外 → 提供跳转入口（先于生成按钮，生成按钮保持在最右）
        if (listGeneratorsAtFloor(index, outerSwipe).length) header.appendChild(createExtrasButton(index));
        const generators = getEnabledGenerators();
        if (generators.length) header.appendChild(createGenButton(index, generators));
    }
    card.appendChild(header);

    // ---- 正文 ----
    // 统一管线（当前/历史聊天共用）：正则 → 引号包裹 → markdown/整页 iframe → 消毒。
    // 不再依赖 messageFormatting：它以 ST 当前 chat 算 depth，浏览其它聊天时会错位。
    const text = doc.createElement('div');
    // ccore-article：正文统一走 renderContent，<style> 前缀固定为 .ccore-article，
    // 容器必须带同名 class 才能让消息自带的美化样式命中（与番外一致）
    text.className = 'reader-msg-text ccore-article';
    let rawText = mes.extra?.display_text || mes.mes || '';    try {
        text.innerHTML = renderMessageText(rawText, mes, index);
        enhanceArticleMediaLightbox(doc, text);
    } catch (e) {
        errorLog(LOG_TAG, `楼层 ${index} 渲染失败:`, e);
        text.textContent = rawText;
    }
    card.appendChild(text);

    // ---- 图片（非内嵌图时单独展示）----
    const imgUrl = mes.extra?.image;
    if (imgUrl && !mes.extra?.inline_image) {
        const imgWrap = doc.createElement('div');
        imgWrap.className = 'reader-msg-image';
        const img = doc.createElement('img');
        img.src = imgUrl;
        img.alt = '';
        img.loading = 'lazy';
        img.addEventListener('click', (e) => {
            e.stopPropagation();
            openLightbox(imgUrl);
        });
        imgWrap.appendChild(img);
        card.appendChild(imgWrap);
    }

    return card;
}

/* =====================================================
 * 正文内「生成番外」（作用层 = 该条消息的 mesId，与 Cc 按钮一致）
 * ===================================================== */

/** 当前展开的生成内容选择菜单（同屏只允许一个） */
let genMenuEl = null;

/** 启用的生成内容列表（按配置顺序，排除模块） */
function getEnabledGenerators() {
    const cfg = configManager.getGeneratorConfig?.();
    const list = Array.isArray(cfg?.generators) ? cfg.generators : [];
    return list.filter(g => g && g.enabled !== false && g.name && !isSpecialGenerator(g.name));
}

function closeGenMenu() {
    if (!genMenuEl) return;
    genMenuEl.remove();
    genMenuEl = null;
}

/**
 * 该层已有番外时的「番外」跳转按钮：切到番外视图并选中该层条目。
 * @param {number} mesId 楼层
 * @returns {HTMLButtonElement}
 */
function createExtrasButton(mesId) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'reader-msg-gen';
    btn.textContent = '番外';
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeGenMenu();
        if (!openExtrasAtFloor(mesId)) showToast.info?.('未找到该楼层的番外');
    });
    return btn;
}

/**
 * 消息头右上角的「生成」按钮。
 * @param {number} mesId 楼层
 * @param {Array} generators 启用的生成内容
 * @returns {HTMLButtonElement}
 */
function createGenButton(mesId, generators) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'reader-msg-gen';
    btn.textContent = '生成';
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        // 只有一个生成内容时直接弹提示词弹窗；多个则先选生成内容
        if (generators.length === 1) {
            runPromptGenerate(mesId, generators[0], btn);
            return;
        }
        toggleGenMenu(btn, mesId, generators);
    });
    return btn;
}

/**
 * 展开生成内容选择菜单（定位在该条消息右上角）。
 */
function toggleGenMenu(anchor, mesId, generators) {
    if (genMenuEl && genMenuEl._anchor === anchor) {
        closeGenMenu();
        return;
    }
    closeGenMenu();
    const card = anchor.closest('.reader-message');
    if (!card) return;

    const menu = doc.createElement('div');
    menu.className = 'reader-gen-menu';
    menu._anchor = anchor;
    generators.forEach((gen) => {
        const item = doc.createElement('button');
        item.type = 'button';
        item.textContent = gen.displayName || gen.name;
        item.addEventListener('click', (e) => {
            e.stopPropagation();
            closeGenMenu();
            runPromptGenerate(mesId, gen, anchor);
        });
        menu.appendChild(item);
    });
    card.appendChild(menu);
    // 定位：右缘对齐按钮右缘，顶边贴按钮底部（相对消息卡片）
    const cardRect = card.getBoundingClientRect();
    const btnRect = anchor.getBoundingClientRect();
    menu.style.top = `${Math.round(btnRect.bottom - cardRect.top + 4)}px`;
    menu.style.right = `${Math.round(Math.max(0, cardRect.right - btnRect.right))}px`;
    genMenuEl = menu;
}

/**
 * 打开提示词弹窗并生成（与 Cc「弹窗生成」同一逻辑，iframe 宿主用阅读器样式）。
 */
async function runPromptGenerate(mesId, generator, btn) {
    try {
        btn.disabled = true;
        await generateWithPromptDialog(mesId, generator.name, { hostDoc: doc, notify: true });
    } catch (err) {
        errorLog(LOG_TAG, `楼层 ${mesId} 生成 ${generator.name} 失败:`, err);
    } finally {
        btn.disabled = false;
    }
}

/**
 * 统一的正文渲染管线（当前聊天 / 历史聊天共用，与番外正文同源）。 * 步骤：自己算 placement/depth → 自己组装并应用正则（全局 + 阅读角色 SCOPED + 当前预设）
 * → 若为整页 HTML 则走沙盒 iframe；否则引号包裹 + markdown + 消毒（renderContent）。
 * ⚠️ 零 ST 全局状态修改（不替换 chat）；正则集含「正在阅读的角色」的角色正则，
 *    而非当前打开角色（getRegexedString 的 getRegexScripts 用 this_chid 会拿错角色）。
 * @param {string} rawText 原始正文
 * @param {object} mes 消息对象
 * @param {number} index 楼层索引
 * @returns {string} 渲染后的 HTML
 */
function renderMessageText(rawText, mes, index) {
    // 1. placement：is_user → USER_INPUT；narrator → SLASH_COMMAND；否则 AI_OUTPUT
    let placement = regex_placement.AI_OUTPUT;
    if (mes.is_user) {
        placement = regex_placement.USER_INPUT;
    } else if (mes.extra?.type === 'narrator') {
        placement = regex_placement.SLASH_COMMAND;
    }

    // 2. depth：基于正在阅读的数组计算（当前页视为最新一层，向上翻页 depth 递增）
    const messages = getMessages();
    const usable = Array.isArray(messages)
        ? messages.map((x, i) => ({ message: x, index: i })).filter(x => !x.message?.is_system)
        : [];
    const indexOf = usable.findIndex(x => x.index === index);
    const depth = indexOf !== -1 ? (usable.length - indexOf - 1) : undefined;

    // 3. 正则（自己组装 + 自己应用，复刻 getRegexedString 的过滤逻辑）
    const out = applyRegexToText(rawText, mes, placement, depth);

    // 4. 共用番外正文管线：整页 HTML → 沙盒 iframe；片段 → 引号包裹 + markdown + 消毒
    return renderContent(out, []);
}

/**
 * 对历史聊天文本应用正则（复刻 getRegexedString 的过滤逻辑）。
 * 正则集 = 全局(extension_settings.regex) + 正在阅读角色的 SCOPED + 当前预设 PRESET。
 * 不用 getRegexedString 的原因：它内部 getRegexScripts 用 this_chid（当前打开角色）
 * 且带 allowedOnly 白名单过滤，历史角色/预设会被漏掉。
 * @param {string} rawText 原始文本
 * @param {object} mes 消息对象
 * @param {number} placement regex_placement 值
 * @param {number|undefined} depth
 * @returns {string} 应用正则后的文本
 */
function applyRegexToText(rawText, mes, placement, depth) {
    // 组装正则集
    const scripts = [];
    // 全局正则（无条件，直读 extension_settings.regex）
    if (Array.isArray(extension_settings.regex)) scripts.push(...extension_settings.regex);
    // 正在阅读角色的 SCOPED 正则（阅读角色，而非当前打开角色）
    // ⚠️ 判断用户是否允许该角色正则（character_allowed_regex 白名单）：
    //    用户关掉则与 ST 原生行为一致不应用。
    const char = activeChar || characters[getCurrentChid()];
    if (char) {
        const scoped = char.data?.extensions?.regex_scripts;
        if (Array.isArray(scoped) && isScopedScriptsAllowed(char)) {
            scripts.push(...scoped);
        }
    }
    // 当前预设的 PRESET 正则（同样判断用户是否允许该预设正则）
    const apiId = getCurrentPresetAPI();
    const presetName = getCurrentPresetName();
    if (isPresetScriptsAllowed(apiId, presetName)) {
        scripts.push(...getScriptsByType(SCRIPT_TYPES.PRESET));
    }

    let out = rawText;
    const isMarkdown = true;
    const isPrompt = false;

    for (const script of scripts) {
        if (!script || script.disabled || !script.findRegex || !out) continue;

        // 类型条件（复刻 getRegexedString）：
        //   markdownOnly 仅 isMarkdown 应用；promptOnly 仅 isPrompt 应用；
        //   普通正则需「非 markdown 且非 prompt」才应用（markdown 场景跳过）。
        const isMarkdownOnly = script.markdownOnly === true;
        const isPromptOnly = script.promptOnly === true;
        if (isMarkdownOnly) {
            if (!isMarkdown) continue;
        } else if (isPromptOnly) {
            if (!isPrompt) continue;
        } else {
            continue; // 普通正则：isMarkdown=true 场景跳过（与 getRegexedString 一致）
        }

        // depth 检查
        if (typeof depth === 'number') {
            if (!isNaN(script.minDepth) && script.minDepth !== null && script.minDepth >= -1 && depth < script.minDepth) continue;
            if (!isNaN(script.maxDepth) && script.maxDepth !== null && script.maxDepth >= 0 && depth > script.maxDepth) continue;
        }

        // placement 检查
        if (Array.isArray(script.placement) && script.placement.includes(placement)) {
            out = runRegexScript(script, out, { characterOverride: mes.name });
        }
    }

    return out;
}

/**
 * 取消息头像 URL。
 * @param {object} mes
 * @returns {string}
 */
function getAvatarUrl(mes) {
    try {
        if (mes.force_avatar) return mes.force_avatar;
        if (mes.is_user) {
            return user_avatar ? getThumbnailUrl('persona', user_avatar) : '';
        }
        // 历史聊天：用当前阅读角色 activeChar 的头像；当前聊天：用 ST 当前角色
        if (activeChar) {
            if (activeChar.avatar && activeChar.avatar !== 'none') return getThumbnailUrl('avatar', activeChar.avatar);
            return '';
        }
        const chid = getCurrentChid();
        if (chid !== undefined && characters[chid]) {
            const av = characters[chid].avatar;
            if (av && av !== 'none') return getThumbnailUrl('avatar', av);
        }
        return '';
    } catch (e) {
        return '';
    }
}

/**
 * 取当前角色索引。
 * @returns {string|undefined}
 */
function getCurrentChid() {
    try {
        const st = /** @type {any} */ (globalThis).SillyTavern;
        if (st && typeof st.getContext === 'function') {
            const ctx = st.getContext();
            if (ctx && typeof ctx.chid === 'string') return ctx.chid;
        }
    } catch (e) { /* ignore */ }
    return undefined;
}

/**
 * 点击 body：图片放大 / 放大后点击关闭。
 */
function onBodyClick(e) {
    const img = e.target.closest && e.target.closest('.reader-msg-image img');
    if (img) {
        openLightbox(img.src);
        return;
    }
    if (lightboxEl && lightboxEl.classList.contains('open')) {
        closeLightbox();
    }
}

function openLightbox(src) {
    if (!doc) return;
    if (!lightboxEl) {
        lightboxEl = doc.createElement('div');
        lightboxEl.className = 'reader-lightbox';
        lightboxEl.innerHTML = '<img alt="" />';
        lightboxEl.addEventListener('click', closeLightbox);
        doc.body.appendChild(lightboxEl);
    }
    lightboxEl.querySelector('img').src = src;
    lightboxEl.classList.add('open');
}

function closeLightbox() {
    if (lightboxEl) lightboxEl.classList.remove('open');
}

/**
 * 格式化聊天时间 → 统一「YYYY-MM-DD HH:mm」（24 小时制，纯数字，无英文月份）。
 *
 * 数据源：本扩展走 getPastCharacterChats → /api/characters/chats → getChatInfo，
 * 其 last_mes = jsonData['send_date'] || stats.mtimeMs（src/endpoints/chats.js:415），
 * 即可能是 Unix 时间戳，也可能是历史遗留的 send_date 字符串（ISO 8601 /
 * meridiem 如 "June 19, 2023 2:20pm" / ST humanized 如 "2024-7-12@01h31m37s"），
 * 直接 new Date() 解析不稳定。
 * 故复用 ST 自身的 timestampToMoment（public/scripts/utils.js），其 parseTimestamp
 * 专门消化上述所有格式（与 ST 原生「聊天记录」面板同源），再格式化为 24h 纯数字。
 * @param {string|number} ts
 * @returns {string} 解析失败返回空串
 */
function formatChatTime(ts) {
    if (ts === undefined || ts === null || ts === '') return '';
    try {
        const m = timestampToMoment(ts);
        return m && m.isValid() ? m.format('YYYY-MM-DD HH:mm') : '';
    } catch (e) {
        return '';
    }
}

/**
 * 取聊天时间的可比较数值（毫秒），用于排序。与 formatChatTime 同源解析，
 * 兼容 last_mes 的各种历史格式；解析失败返回 0（排序时落到最后）。
 * @param {string|number} ts
 * @returns {number}
 */
export function chatTimeValue(ts) {
    if (ts === undefined || ts === null || ts === '') return 0;
    try {
        const m = timestampToMoment(ts);
        return m && m.isValid() ? m.valueOf() : 0;
    } catch (e) {
        return 0;
    }
}

/* =====================================================
 * 上次 tab 记忆（localStorage）
 * ===================================================== */

/**
 * 读取上次停留的 tab；无记录返回空串（调用方回退默认判定）。
 * @returns {'extras'|'read'|'manage'|''}
 */
export function readLastReaderTab() {
    try {
        const v = localStorage.getItem(TAB_STORAGE_KEY);
        return v === 'extras' || v === 'read' || v === 'manage' ? v : '';
    } catch (e) { /* ignore */ }
    return '';
}

/**
 * 记忆当前 tab（切换 tab / 初始化落位时调用）。
 * @param {'extras'|'read'|'manage'} tab
 */
export function saveLastReaderTab(tab) {
    if (tab !== 'extras' && tab !== 'read' && tab !== 'manage') return;
    try {
        localStorage.setItem(TAB_STORAGE_KEY, tab);
    } catch (e) { /* ignore */ }
}

/* =====================================================
 * 阅读位置记忆（localStorage）
 * ===================================================== */

/**
 * 读取某聊天的记忆页（0-based；无记录返回 0，越界夹取）。
 * @param {string} chatKey 聊天标识
 * @param {number} totalMessages 消息总数（用于夹取页码）
 * @returns {number}
 */
function getSavedPage(chatKey, totalMessages) {
    if (!chatKey) return 0;
    try {
        const raw = localStorage.getItem(POS_STORAGE_KEY);
        const posMap = raw ? JSON.parse(raw) : {};
        const page = Number(posMap[chatKey]);
        if (!isNaN(page) && page >= 0) {
            const totalPages = Math.max(1, Math.ceil(totalMessages / PAGE_SIZE));
            return Math.min(page, totalPages - 1);
        }
    } catch (e) { /* ignore */ }
    return 0;
}

/**
 * 记忆当前页（0-based）。
 */
function saveCurrentPage() {
    if (!activeChatKey) return;
    try {
        const raw = localStorage.getItem(POS_STORAGE_KEY);
        const posMap = raw ? JSON.parse(raw) : {};
        posMap[activeChatKey] = currentPage;
        localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(posMap));
    } catch (e) { /* ignore */ }
}
