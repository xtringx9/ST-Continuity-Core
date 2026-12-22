// src/features/chat-reader/GeneratorExtras.js
// 图文阅读器「番外」视图（父窗口驱动，操作 iframe doc，与 ChatReader / ChatManager 同构）。
//
// 布局参考「聊天管理」与「角色绑定」：左栏角色树 + 右栏聊天下拉；
// 右侧再分「目录 / 阅读」两栏（书籍式，与生成内容总览面板一致）。
//
// 数据来源：
//   - 当前聊天：直接用 ST 的 chat（内存，含尚未落盘的最新生成内容），支持「重新映射」与「跳转」
//   - 历史聊天：ctx.loadMessages(chatName, char) → /api/chats/get，消息顶层自带 ccore
//
// 主题：只有正文容器（.extras-article）注入 ST 主题变量；左栏/工具栏/目录仍用阅读器自己的 data-theme。

import { characters, chat, getCurrentChatDetails } from '../../../../../../../script.js';
import { timestampToMoment } from '../../../../../../utils.js';
import { errorLog, infoLog } from '../../utils/logger.js';
import configManager from '../../singleton/configManager.js';
import {
    resolveGeneratorPromptCandidates,
    findPromptCandidateById,
} from '../../services/promptLibraryService.js';
import { parseImagePlanText, mergeImagePlansCore, preserveImagesOnEditedSlots } from '../../services/image/imagePlanParser.js';
import { splitPlainTextToParagraphs } from '../../services/image/paragraphAnchor.js';
import { resolvePreset } from '../../services/image/presetResolver.js';
import { resolveCharacterRefForParser, resolveOutfitRefForParser } from '../../services/image/characterResolver.js';
import { deletePlanDiskImages, IMAGE_SLOT_STATE_EVENT } from '../../services/image/slotImageService.js';
import { syncCurrentOpenChatToImageIndex } from '../../singleton/imageIndexStore.js';
import { ensureInlineImageCss, openImageSlotEditor } from '../../ui/imageSlotEditorModal.js';
import { getActiveExtraImagePlanFromVersion } from '../../services/image/extraImageBucketCore.js';
import {
    EXTRA_IMAGE_UPDATED_EVENT,
    getExtraActiveImagePlan,
    readExtraImagePlanVersion,
    saveExtraImagePlan,
    setActiveExtraImagePlanSwipe,
    writeExtraImagePlanVersion,
    deleteExtraImagePlanVersion,
    addSlotToExtraPlan,
} from '../../services/image/extraImageStore.js';
import { renderExtraInlineImagesInContainer } from '../../services/image/extraInlineImageRenderer.js';
import {
    EXTRA_VOICE_UPDATED_EVENT,
    getExtraActiveVoicePlan,
    readExtraVoicePlanVersion,
    saveExtraVoicePlan,
    setActiveExtraVoicePlanSwipe,
    writeExtraVoicePlanVersion,
    deleteExtraVoicePlanVersion,
    addSlotToExtraVoicePlan,
} from '../../services/voice/extraVoiceStore.js';
import { mergeVoicePlansAppendCore, mergeVoicePlansBySlotIdCore } from '../../services/postActionCore.js';
import {
    EXTRA_VOICE_STATE_EVENT,
    deleteExtraPlanDiskAudios,
    getExtraVoiceBatchState,
    abortExtraVoiceBatch,
    synthesizeEmptyExtraVoiceSlots,
    playExtraVoicePlanSequence,
    isExtraVoiceSequencePlaying,
    stopExtraVoiceSequence,
} from '../../services/voice/extraVoiceService.js';
import { isSlotVoiceConfigured } from '../../services/voice/slotVoiceService.js';
import { renderExtraInlineVoicesInContainer } from '../../services/voice/extraInlineVoiceRenderer.js';
import { VOICE_PLAYBACK_EVENT } from '../../services/voice/voicePlayer.js';
import { parseVoicePlanText, preserveAudiosOnEditedSlots } from '../../services/voice/voicePlanParser.js';
import { openVoiceSlotEditor } from '../../ui/voiceSlotEditorModal.js';
import voiceProfileStore from '../../singleton/voiceProfileStore.js';
import { resolveEffectiveVoiceTargetLanguage } from '../../config/voiceConfigTemplate.js';
import { VOICE_GEN_NAME } from '../../core/floorModuleStore.js';
import {
    getExtraBatchGenState,
    abortExtraBatchGeneration,
    generateEmptyExtraSlots,
} from '../../services/image/extraImageService.js';
import { getAvatarThumbUrl } from '../../shared/characterBridge.js';
import { showToast } from '../../shared/Toast.js';
import { confirmWithDialog, IframeDialog } from '../../shared/IframeDialog.js';
import { PROMPT_FILTER_UNTAGGED, collectPromptTags, hasUntaggedPrompt, matchesPromptTag, matchesPromptKeyword } from '../../shared/promptFilter.js';
import { syncStPanelTheme, watchStPanelTheme } from '../../shared/iframeThemeSync.js';
import { splitHtmlDocument } from '../../shared/htmlDocument.js';
import {
    renderContent,
    getFiltersFor,
    resolveGeneratorConfig,
    installDocHeightBridge,
    toRegExp,
    applyFilters,
} from '../../shared/generatorContentRender.js';
import { enhanceArticleMediaLightbox } from '../../shared/articleMediaLightbox.js';
import {
    renameGeneratorKey,
    FLOOR_MODULES_UPDATED_EVENT,
    writeGeneratorContent,
    deleteGeneratorContent,
    writeGeneratorMeta,
    appendGeneratorContent,
    isSpecialGenerator,
    IMAGE_GEN_NAME,
    extractVersionText,
    extractVersionMeta,
    writeVersionTextOnNode,
    writeVersionMetaOnNode,
    deleteVersionOnNode,
} from '../../core/floorModuleStore.js';
import { isInChatPage } from '../../core/contextBottomUI.js';
import { generateWithPromptDialog, continueGeneratorContent } from '../../ui/messageAiButton.js';
import { getCharacterChatsCached, invalidateStaleCurrentChatCache, saveLastReaderTab } from './ChatReader.js';
import externalChatStore from '../../singleton/externalChatStore.js';

const LOG_TAG = '[ReaderExtras]';

/** 正文容器的 ST 变量注入目标（只有它继承 ST 主题） */
// ST 变量只注入正文内容容器：作用域若落在滚动容器本身，会把 --border-color 等
// 覆盖成 ST 的值，导致该区域滚动条与阅读/管理页不一致。
const ST_SCOPE_SELECTOR = '.extras-article .ccore-article';
const ST_SCOPE_STYLE_ID = 'ccore-st-extras-theme';

/** 角色栏收缩状态（localStorage 记忆） */
const ASIDE_COLLAPSED_KEY = 'ccore_reader_extras_aside_collapsed';
// 正文是否套用 ST 消息背景色（默认关，避免与阅读器底色冲突）
const ST_BG_KEY = 'ccore_reader_extras_st_bg';

let doc = null;
let ctx = null;
let themeDispose = null;

// 左栏：角色树
let charListEl = null;
let charSearchEl = null;
let asideToggleBtn = null;
let asideCollapsed = false;
let stBgOn = false;
// 右栏头部：角色名 + 聊天下拉
let charLabelEl = null;
let chatSelectEl = null;
// 目录 / 阅读
let tocEl = null;
// 目录面板（aside 容器）与顶栏目录开关状态
let tocPanelEl = null;
let tocToggleBtn = null;
let tocOpen = true;
let headEl = null;
let genEl = null;
let metaEl = null;
let readerSrcEl = null;
let readerRefsEl = null;
let verLabelEl = null;
let prevVerBtn = null;
let nextVerBtn = null;
let tocSearchEl = null;
let tocSearchTerm = '';
let editBtn = null;
let newBtn = null;
let genBtn = null;
let continueBtn = null;
let srcBtn = null;
let metaBtn = null;
let refsBtn = null;
let delBtn = null;
let imgMenuEl = null;
let imgVerRowEl = null;
let imgVerPrevBtn = null;
let imgVerLabelEl = null;
let imgVerNextBtn = null;
let imgPlanBtn = null;
let imgManageBtn = null;
let imgGenEmptyBtn = null;
let voiceMenuEl = null;
let voiceVerRowEl = null;
let voiceVerPrevBtn = null;
let voiceVerLabelEl = null;
let voiceVerNextBtn = null;
let voicePlanBtn = null;
let voiceManageBtn = null;
let voiceGenEmptyBtn = null;
let voiceSeqBtn = null;
let remapBarEl = null;
let remapLabelEl = null;
let remapSelectEl = null;
let bodyEl = null;

let entries = [];
let selectedKey = null;
let filterTestOpen = false;
// 目录里已展开版本的楼层（key = mesId::genName）
// 默认展开所有多版本条目；这里只记录用户主动收起的 key
const collapsedKeys = new Set();
// 目录里已展开「版本详情」的版本（key = mesId::genName::v版本id），重渲染后保持展开
const expandedVersionKeys = new Set();
// 正文滚动位置记忆（内存，仅本次会话）：key = `角色:聊天:条目::v版本`
const scrollMap = new Map();
// 滚动保存防抖 / 恢复令牌（避免旧内容的延迟回调覆盖新版本位置）
let scrollSaveTimer = null;
let restoreToken = 0;
let pendingRestore = null;
// 角色列表渲染签名（用于跳过无变化的重建）
let lastCharListSig = '';
// 正在编辑当前版本（期间忽略后台刷新，避免覆盖 textarea）
let isEditing = false;
let floorRefreshTimer = null;
let floorListenerBound = false;
// 当前正在阅读的「当前聊天」标识（角色::会话），用于检测聊天 A→B 切换
let currentChatSignature = '';
// 实时模式下当前聊天的会话名（退出聊天后转为只读历史模式时用它定位文件）
let currentSessionName = '';

/** 过滤测试结果预览上限：超大整页文档避免纯文本预览卡顿 */
const FILTER_TEST_PREVIEW_LIMIT = 20000;

// 当前选择的聊天
let activeChar = null;
let activeCharIdx = -1;
let isCurrentChat = false;
// 历史聊天消息数组（编辑/删除/重映射后写回聊天文件；当前聊天为 null）
let historyMessages = null;
let loadToken = 0;

/**
 * 初始化番外视图（由 initChatReader 调用，幂等）。
 * @param {Document} iframeDoc 阅读器 iframe 文档
 * @param {{loadMessages?: (chatName: string, char: object) => Promise<Array|null>,
 *          jumpToMesId?: (mesId: number) => void}} context
 */
export function initGeneratorExtras(iframeDoc, context) {
    if (!iframeDoc) return;
    if (iframeDoc !== doc) {
        // 换 iframe（抽屉重建）：先断开旧主题监听，避免 MutationObserver 泄漏
        themeDispose?.();
        themeDispose = null;
        entries = [];
        selectedKey = null;
        activeChar = null;
        activeCharIdx = -1;
        isCurrentChat = false;
        currentChatSignature = '';

        doc = iframeDoc;
        ctx = context || {};
        bindDom();
        installDocHeightBridge(doc.defaultView);
        applyStScopeTheme();
        applyAsideCollapsed(isNarrowScreen() ? false : readAsideCollapsed());
        toggleExtrasToc(!isNarrowScreen());
        applyStBg(readStBg());
        bindFloorUpdates();
        infoLog(LOG_TAG, '番外视图初始化完成');
    } else if (context) {
        ctx = context;
    }
    renderCharList('');
}

/**
 * 监听写侧事件（生成内容落库 / 编辑），轻量刷新目录。
 * 仅在「当前聊天 + 番外可见」时生效，防抖 300ms，避免频繁重建列表。
 */
function bindFloorUpdates() {
    if (floorListenerBound) return;
    floorListenerBound = true;
    window.addEventListener(FLOOR_MODULES_UPDATED_EVENT, onFloorModulesUpdated);
    window.addEventListener(EXTRA_IMAGE_UPDATED_EVENT, onExtraImageUpdated);
    window.addEventListener(IMAGE_SLOT_STATE_EVENT, onExtraImageSlotState);
    window.addEventListener(EXTRA_VOICE_UPDATED_EVENT, onExtraVoiceUpdated);
    window.addEventListener(EXTRA_VOICE_STATE_EVENT, onExtraVoiceStateChanged);
    window.addEventListener(VOICE_PLAYBACK_EVENT, onExtraVoicePlaybackChanged);
}

function getActiveEntryAndVersion() {
    const entry = getCurrentEntry();
    const version = entry?.versions?.[entry.index] || null;
    return { entry, version };
}

const READONLY_TITLE = '历史聊天不可修改，请先切换到该聊天';

function setModifyBtn(btn, title) {
    if (!btn) return;
    btn.hidden = false;
    btn.disabled = !isCurrentChat;
    btn.title = isCurrentChat ? title : READONLY_TITLE;
}

function syncExtraImageHeaderControls(entry, version, activePlan) {
    const slots = Array.isArray(activePlan?.plan?.slots) ? activePlan.plan.slots : [];
    const hasExtraImages = Boolean(slots.length);
    const emptyCount = slots.filter(s => s && s.slotId && (!Array.isArray(s.images) || s.images.length === 0)).length;
    const batchState = (isCurrentChat && activePlan)
        ? getExtraBatchGenState(entry.mesId, entry.genName, entry.outer, version.id, activePlan.planSwipeId)
        : null;
    const imageFeatureEnabled = Boolean(configManager.getImageConfig()?.enabled);
    if (imgMenuEl) {
        imgMenuEl.hidden = !(imageFeatureEnabled || hasExtraImages);
    }
    const imgSummaryEl = imgMenuEl?.querySelector('summary');
    if (imgSummaryEl) {
        imgSummaryEl.textContent = batchState?.running ? `配图 ${batchState.done}/${batchState.total}` : '配图';
    }
    const planIds = Array.isArray(activePlan?.planIds) ? activePlan.planIds : [];
    if (imgVerRowEl) {
        const showVerRow = isCurrentChat && planIds.length > 0;
        imgVerRowEl.hidden = !showVerRow;
        if (showVerRow && imgVerLabelEl) {
            const curIdx = Math.max(0, planIds.indexOf(activePlan.planSwipeId));
            imgVerLabelEl.textContent = `${curIdx + 1}/${planIds.length}`;
        }
        if (imgVerPrevBtn) imgVerPrevBtn.disabled = !isCurrentChat || planIds.length <= 1;
        if (imgVerNextBtn) imgVerNextBtn.disabled = !isCurrentChat || planIds.length <= 1;
    }
    setModifyBtn(imgPlanBtn, '使用「配图」提示词组为当前番外规划配图');
    setModifyBtn(imgManageBtn, '切换方案版本或直接编辑 [scene]/[char] 原始标签');
    if (imgGenEmptyBtn) {
        if (batchState?.running) {
            imgGenEmptyBtn.hidden = false;
            imgGenEmptyBtn.disabled = false;
            imgGenEmptyBtn.textContent = `停止出图 (${batchState.done}/${batchState.total})`;
            imgGenEmptyBtn.title = '停止当前番外剩余空槽位的批量出图';
        } else if (isCurrentChat && slots.length > 0) {
            imgGenEmptyBtn.hidden = false;
            imgGenEmptyBtn.disabled = emptyCount === 0;
            imgGenEmptyBtn.textContent = `生成未出图 (${emptyCount})`;
            imgGenEmptyBtn.title = emptyCount > 0
                ? `依次为当前番外 ${emptyCount} 个未出图槽位生成图片`
                : '当前配图方案的所有槽位均已有图';
        } else {
            imgGenEmptyBtn.hidden = true;
        }
    }
}

function rerenderActiveExtraReader() {
    if (!doc || isEditing) return;
    if (!doc.getElementById('reader-view-extras')?.classList.contains('active')) return;
    const { entry } = getActiveEntryAndVersion();
    if (!entry) return;
    saveScrollPos();
    renderReader(entry);
}

function refreshActiveExtraInlineImagesOnly() {
    if (!doc || isEditing) return;
    if (!doc.getElementById('reader-view-extras')?.classList.contains('active')) return;
    const { entry, version } = getActiveEntryAndVersion();
    if (!entry || !version) return;
    const articleEl = bodyEl?.querySelector('.ccore-article');
    if (!articleEl) {
        rerenderActiveExtraReader();
        return;
    }
    const activePlan = isCurrentChat
        ? getExtraActiveImagePlan(entry.mesId, entry.genName, entry.outer, version.id)
        : getActiveExtraImagePlanFromVersion(version);
    syncExtraImageHeaderControls(entry, version, activePlan);
    renderExtraInlineImagesInContainer(doc, articleEl, {
        mesId: entry.mesId,
        genName: entry.genName,
        outerSwipeId: entry.outer,
        extraVersionId: version.id,
        plan: activePlan?.plan || { slots: [] },
        planSwipeId: activePlan?.planSwipeId ?? 0,
        sourceText: version.text,
        readOnly: !isCurrentChat,
        onRefresh: () => refreshActiveExtraInlineImagesOnly(),
    });
}

function onExtraImageUpdated(ev) {
    if (!doc || !isCurrentChat || isEditing) return;
    if (!doc.getElementById('reader-view-extras')?.classList.contains('active')) return;
    const d = ev?.detail;
    const { entry, version } = getActiveEntryAndVersion();
    if (!entry || !version || !d) return;
    if (d.mesId === entry.mesId && d.genName === entry.genName && String(d.extraVersionId) === String(version.id)) {
        refreshActiveExtraInlineImagesOnly();
    }
}

function onExtraImageSlotState(ev) {
    if (!doc || !isCurrentChat || isEditing) return;
    if (!doc.getElementById('reader-view-extras')?.classList.contains('active')) return;
    const d = ev?.detail;
    if (!d?.extraTarget) return;
    const { entry, version } = getActiveEntryAndVersion();
    if (!entry || !version) return;
    if (
        d.mesId === entry.mesId
        && d.extraTarget.genName === entry.genName
        && String(d.extraTarget.extraVersionId) === String(version.id)
    ) {
        refreshActiveExtraInlineImagesOnly();
    }
}

function onExtraVoiceUpdated(ev) {
    if (!doc || !isCurrentChat || isEditing) return;
    if (!doc.getElementById('reader-view-extras')?.classList.contains('active')) return;
    const d = ev?.detail;
    const { entry, version } = getActiveEntryAndVersion();
    if (!entry || !version || !d) return;
    if (d.mesId === entry.mesId && d.genName === entry.genName && String(d.extraVersionId) === String(version.id)) {
        rerenderActiveExtraReader();
    }
}

function onExtraVoiceStateChanged(ev) {
    if (!doc || !isCurrentChat || isEditing) return;
    if (!doc.getElementById('reader-view-extras')?.classList.contains('active')) return;
    const d = ev?.detail;
    if (!d) return;
    const { entry, version } = getActiveEntryAndVersion();
    if (!entry || !version) return;
    if (d.mesId === entry.mesId && d.genName === entry.genName && String(d.extraVersionId) === String(version.id)) {
        rerenderActiveExtraReader();
    }
}

function onExtraVoicePlaybackChanged() {
    if (!doc || !isCurrentChat || isEditing) return;
    if (!doc.getElementById('reader-view-extras')?.classList.contains('active')) return;
    const { entry, version } = getActiveEntryAndVersion();
    if (!entry || !version) return;
    const articleEl = bodyEl?.querySelector('.ccore-article');
    if (articleEl && getExtraActiveVoicePlan(entry.mesId, entry.genName, entry.outer, version.id)?.plan?.slots?.length) {
        renderExtraInlineVoicesInContainer(doc, articleEl, {
            mesId: entry.mesId,
            genName: entry.genName,
            outerSwipeId: entry.outer,
            extraVersionId: version.id,
            sourceText: version.text,
            onPlanChanged: () => rerenderActiveExtraReader(),
        });
    }
}

function onFloorModulesUpdated() {
    if (!doc || !isCurrentChat) return;
    // 编辑中不打断：避免后台刷新覆盖 textarea
    if (isEditing) return;
    if (!doc.getElementById('reader-view-extras')?.classList.contains('active')) return;
    if (floorRefreshTimer) clearTimeout(floorRefreshTimer);
    floorRefreshTimer = setTimeout(() => {
        floorRefreshTimer = null;
        refreshCurrentChatEntries({ rerenderBody: false });
    }, 300);
}

/** 正文区继承 ST 主题变量（作用域限定，不外溢到其它视图） */
function applyStScopeTheme() {
    const iframe = doc?.defaultView?.frameElement;
    if (!iframe) return;
    // extraScope：背景色开关直接作用在滚动容器上，它本身也要拿到该 ST 变量
    // （只补这一个原始变量，项目 token 映射仍留在正文容器，避免滚动条等样式被改写）
    const opts = {
        scopeSelector: ST_SCOPE_SELECTOR,
        styleId: ST_SCOPE_STYLE_ID,
        extraScope: '.extras-article',
        extraVars: ['--SmartThemeBotMesBlurTintColor'],
    };
    syncStPanelTheme(iframe, opts);
    if (!themeDispose) themeDispose = watchStPanelTheme(iframe, opts);
}

function bindDom() {
    charListEl = doc.getElementById('extras-char-list');
    charSearchEl = doc.getElementById('extras-char-search');
    asideToggleBtn = doc.getElementById('extras-aside-toggle');
    charLabelEl = doc.getElementById('extras-char-label');
    chatSelectEl = doc.getElementById('extras-chat-select');
    tocEl = doc.getElementById('extras-toc');
    tocPanelEl = doc.querySelector('#reader-view-extras .extras-toc');
    tocToggleBtn = doc.getElementById('extras-toc-toggle');
    tocSearchEl = doc.getElementById('extras-toc-search');
    headEl = doc.getElementById('extras-reader-head');
    genEl = doc.getElementById('extras-reader-gen');
    metaEl = doc.getElementById('extras-reader-meta');
    readerSrcEl = doc.getElementById('extras-reader-src');
    readerRefsEl = doc.getElementById('extras-reader-refs');
    verLabelEl = doc.getElementById('extras-ver-label');
    prevVerBtn = doc.getElementById('extras-ver-prev');
    nextVerBtn = doc.getElementById('extras-ver-next');
    editBtn = doc.getElementById('extras-edit-btn');
    newBtn = doc.getElementById('extras-new-btn');
    genBtn = doc.getElementById('extras-gen-btn');
    continueBtn = doc.getElementById('extras-continue-btn');
    srcBtn = doc.getElementById('extras-src-btn');
    metaBtn = doc.getElementById('extras-meta-btn');
    refsBtn = doc.getElementById('extras-refs-btn');
    delBtn = doc.getElementById('extras-del-btn');
    imgMenuEl = doc.getElementById('extras-img-menu');
    imgVerRowEl = doc.getElementById('extras-img-ver-row');
    imgVerPrevBtn = doc.getElementById('extras-img-ver-prev');
    imgVerLabelEl = doc.getElementById('extras-img-ver-label');
    imgVerNextBtn = doc.getElementById('extras-img-ver-next');
    imgPlanBtn = doc.getElementById('extras-img-plan-btn');
    imgManageBtn = doc.getElementById('extras-img-manage-btn');
    imgGenEmptyBtn = doc.getElementById('extras-img-gen-empty-btn');
    voiceMenuEl = doc.getElementById('extras-voice-menu');
    voiceVerRowEl = doc.getElementById('extras-voice-ver-row');
    voiceVerPrevBtn = doc.getElementById('extras-voice-ver-prev');
    voiceVerLabelEl = doc.getElementById('extras-voice-ver-label');
    voiceVerNextBtn = doc.getElementById('extras-voice-ver-next');
    voicePlanBtn = doc.getElementById('extras-voice-plan-btn');
    voiceManageBtn = doc.getElementById('extras-voice-manage-btn');
    voiceGenEmptyBtn = doc.getElementById('extras-voice-gen-empty-btn');
    voiceSeqBtn = doc.getElementById('extras-voice-seq-btn');
    remapBarEl = doc.getElementById('extras-remap');
    remapLabelEl = doc.getElementById('extras-remap-label');
    remapSelectEl = doc.getElementById('extras-remap-target');
    bodyEl = doc.getElementById('extras-reader-body');

    doc.getElementById('reader-nav-extras')?.addEventListener('click', activateExtrasView);
    doc.getElementById('extras-back')?.addEventListener('click', () => {
        doc.body.classList.remove('mobile-view-detail-extras');
    });
    asideToggleBtn?.addEventListener('click', () => {
        if (isNarrowScreen()) return;
        const next = !asideCollapsed;
        applyAsideCollapsed(next);
        writeAsideCollapsed(next);
    });
    tocToggleBtn?.addEventListener('click', () => toggleExtrasToc());
    charSearchEl?.addEventListener('input', () => renderCharList(charSearchEl.value));
    tocSearchEl?.addEventListener('input', () => {
        tocSearchTerm = tocSearchEl.value || '';
        renderToc();
    });
    chatSelectEl?.addEventListener('change', onChatChange);
    prevVerBtn?.addEventListener('click', () => switchVersion(-1));
    nextVerBtn?.addEventListener('click', () => switchVersion(1));
    doc.getElementById('extras-remap-btn')?.addEventListener('click', doRemap);
    editBtn?.addEventListener('click', startVersionEdit);
    newBtn?.addEventListener('click', startNewVersionDraft);
    genBtn?.addEventListener('click', onGenerateClick);
    continueBtn?.addEventListener('click', onContinueClick);
    srcBtn?.addEventListener('click', openSourceRemapForCurrent);
    genEl?.addEventListener('click', openCurrentPromptViewer);
    readerSrcEl?.addEventListener('click', openCurrentPromptViewer);
    metaBtn?.addEventListener('click', openVersionMetaEdit);
    refsBtn?.addEventListener('click', openVersionRefsEdit);
    delBtn?.addEventListener('click', deleteCurrentVersion);
    imgVerPrevBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        stepActiveExtraImagePlanVersion(-1);
    });
    imgVerNextBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        stepActiveExtraImagePlanVersion(1);
    });
    imgPlanBtn?.addEventListener('click', openExtraImagePlanDialog);
    imgManageBtn?.addEventListener('click', openExtraImageManageDialog);
    imgGenEmptyBtn?.addEventListener('click', onExtraGenerateEmptyImagesClick);
    voiceVerPrevBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        stepActiveExtraVoicePlanVersion(-1);
    });
    voiceVerNextBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        stepActiveExtraVoicePlanVersion(1);
    });
    voicePlanBtn?.addEventListener('click', openExtraVoicePlanDialog);
    voiceManageBtn?.addEventListener('click', openExtraVoiceManageDialog);
    voiceGenEmptyBtn?.addEventListener('click', onExtraGenerateEmptyVoicesClick);
    voiceSeqBtn?.addEventListener('click', onExtraVoiceSequenceClick);

    // 「⋯」更多操作菜单：点菜单内按钮后收起（版本切换按钮除外）；点外部也收起
    doc.querySelectorAll('.extras-more-menu button').forEach((btn) => {
        btn.addEventListener('click', () => {
            if (btn.closest('.extras-img-ver-row')) return;
            const box = btn.closest('details.extras-more');
            if (box) box.open = false;
        });
    });
    // summary 自己管理开合（避免与全局「点外部收起」互相干扰导致点 ⋯ 收不回）
    doc.querySelectorAll('details.extras-more > summary').forEach((sum) => {
        sum.addEventListener('click', (ev) => {
            ev.preventDefault();
            const box = sum.closest('details.extras-more');
            if (box) box.open = !box.open;
        });
    });
    // 冒泡阶段监听（临时回退版，用于验证文章内部点击是否会被拦截）
    doc.addEventListener('click', (e) => {
        // ⚠️ 本模块运行在父窗口，e.target 来自 iframe 文档，不能用父窗口的 Element 做 instanceof 判断
        const target = e.target;
        if (!target?.closest?.('.extras-more')) {
            doc.querySelectorAll('details.extras-more[open]').forEach((d) => { d.open = false; });
        }
        // 引用下拉：点外部收起
        if (!target?.closest?.('.extras-refs-menu')) {
            doc.querySelectorAll('details.extras-refs-menu[open]').forEach((d) => { d.open = false; });
        }
    });

    // 记录正文滚动位置（抽屉开关 / 切条目 / 切版本返回时恢复）
    bodyEl?.addEventListener('scroll', () => {
        if (scrollSaveTimer) clearTimeout(scrollSaveTimer);
        scrollSaveTimer = setTimeout(saveScrollPos, 200);
    }, { passive: true });

    // 过滤正则测试：只读预览，不改落库原文；手动点「测试」才跑
    doc.getElementById('extras-st-bg-btn')?.addEventListener('click', () => applyStBg(!stBgOn));
    doc.getElementById('extras-filter-test-btn')?.addEventListener('click', () => setFilterTestVisible(!filterTestOpen));
    doc.getElementById('extras-ft-run')?.addEventListener('click', runFilterTest);
    for (const id of ['extras-ft-pattern', 'extras-ft-flags', 'extras-ft-replacement', 'extras-ft-text']) {
        doc.getElementById(id)?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                runFilterTest();
            }
        });
    }
}

/** 切到番外视图（与 ChatManager.switchView 的激活样式保持一致；也供 ChatReader 设默认页调用） */
export function activateExtrasView() {
    saveLastReaderTab('extras');
    doc.querySelectorAll('#reader-nav .nav-item').forEach((el) => {
        el.classList.toggle('active', el.id === 'reader-nav-extras');
    });
    for (const view of ['read', 'manage', 'extras']) {
        doc.getElementById(`reader-view-${view}`)?.classList.toggle('active', view === 'extras');
    }
    doc.body.classList.remove('mobile-view-detail-extras');
    // 切回番外 tab：若正在看的历史聊天已成为 ST 当前聊天 → 自动转实时
    adoptCurrentChatIfSelected();
    renderCharList(charSearchEl?.value || '');
    ensureDefaultSelection();
    // 移动端：已有选中的聊天时直接回到详情单栏；没有加载聊天时自动展示角色栏
    if (chatSelectEl?.value) doc.body.classList.add('mobile-view-detail-extras');
    else showExtrasAsideWhenNoChat();
    // 当前聊天读的是内存 chat：重新进入番外时重收集一次，拿到新楼层/新版本（选中项与版本号尽量保留）
    if (isCurrentChat) refreshCurrentChatEntries();
}

/**
 * 从正文阅读跳到番外：切到番外视图并选中指定楼层的条目。
 * @param {number} mesId 楼层
 * @param {string} [genName] 指定生成内容；缺省用该层第一条
 * @returns {boolean} 是否找到并选中
 */
export function openExtrasAtFloor(mesId, genName = '') {
    if (!doc) return false;
    activateExtrasView();
    // 番外当前停在历史聊天时，先切回「当前聊天」，保证条目来自内存 chat
    if (!isCurrentChat) {
        const cur = getCurrentChatDetails();
        const idx = cur?.characterName
            ? characters.findIndex(c => c && c.name === cur.characterName)
            : -1;
        if (idx >= 0 && idx !== activeCharIdx) selectCharacter(idx);
        const curOpt = chatSelectEl?.querySelector('option[value="__current__"]');
        if (curOpt) {
            chatSelectEl.value = '__current__';
            onChatChange();
        }
    }
    const entry = entries.find(e => e.mesId === mesId && (!genName || e.genName === genName))
        || entries.find(e => e.mesId === mesId);
    if (!entry) return false;
    selectEntry(entry.key);
    return true;
}

/** 当前聊天标识（角色::会话）；拿不到时返回空串 */
function getCurrentSignature() {
    const cur = getCurrentChatDetails();
    return cur?.characterName && cur?.sessionName ? `${cur.characterName}::${cur.sessionName}` : '';
}

/**
 * 检测「当前聊天」是否已从 A 换成 B；换了就整块重置并重新落到新的当前聊天。
 * 只跟随「正在看当前聊天」的情况；用户主动停留在历史聊天时不动（那些聊天与当前会话无关）。
 * @returns {boolean} true = 已重置，调用方应中止本次旧状态刷新
 */
function syncCurrentChatIdentity() {
    if (!isCurrentChat) return false;
    const sig = getCurrentSignature();
    if (!sig) {
        // 已退出当前聊天（回到角色列表/关闭聊天）：转为该聊天的历史只读模式，
        // 避免继续把内存 chat 当实时数据（生成/编辑写错地方）。
        leaveCurrentChatMode();
        return true;
    }
    if (sig === currentChatSignature) return false;
    currentChatSignature = sig;
    currentSessionName = getCurrentChatDetails()?.sessionName || '';

    activeCharIdx = -1;
    activeChar = null;
    selectedKey = null;
    entries = [];
    if (charLabelEl) charLabelEl.textContent = '';
    if (chatSelectEl) {
        chatSelectEl.innerHTML = '';
        chatSelectEl.disabled = true;
    }
    if (headEl) headEl.hidden = true;
    if (remapBarEl) remapBarEl.hidden = true;
    renderToc();
    renderCharList(charSearchEl?.value || '');
    ensureDefaultSelection();
    showExtrasAsideWhenNoChat();
    return true;
}

/**
 * 退出当前聊天 → 番外转为该聊天的历史只读模式（按会话名重新加载聊天文件）。
 * 拿不到会话名/角色时退回空态，等用户重新选择。
 */
function leaveCurrentChatMode() {
    const sessionName = currentSessionName;
    isCurrentChat = false;
    currentChatSignature = '';
    currentSessionName = '';

    if (!activeChar || !chatSelectEl || !sessionName) {
        // 无法定位原会话：清掉失效的「当前聊天」项，避免再被选中后误用旧内存 chat
        const staleOpt = Array.from(chatSelectEl?.options || []).find(o => o.value === '__current__');
        if (staleOpt) staleOpt.remove();
        entries = [];
        selectedKey = null;
        if (headEl) headEl.hidden = true;
        if (remapBarEl) remapBarEl.hidden = true;
        renderToc();
        showEmpty('已退出当前聊天，请在左侧重新选择聊天');
        showExtrasAsideWhenNoChat(true);
        return;
    }

    // 移除已失效的「当前聊天」项
    const staleOpt = Array.from(chatSelectEl.options).find(o => o.value === '__current__');
    if (staleOpt) staleOpt.remove();

    // 实时模式下聊天列表会排除当前聊天，这里补回它的历史项
    let opt = Array.from(chatSelectEl.options).find(o => o.value === sessionName);
    if (!opt) {
        opt = doc.createElement('option');
        opt.value = sessionName;
        opt.textContent = sessionName;
        chatSelectEl.prepend(opt);
    }
    chatSelectEl.disabled = false;
    chatSelectEl.value = sessionName;
    onChatChange();
    showToast.info?.(`已退出当前聊天，「${sessionName}」转为只读模式`);
}

/**
 * 抽屉重开时刷新番外视图（tab 已是激活态，不会触发 click）。
 * 会话变了由 refreshCurrentChatEntries 内部检测并整块重置。
 */
export function refreshExtrasOnOpen() {
    if (!doc) return;
    if (!doc.getElementById('reader-view-extras')?.classList.contains('active')) return;
    // 边界：正在看的历史聊天已变成 ST 的当前聊天 → 自动切到「当前聊天」（live），
    // 避免继续停留在旧快照（旧快照只读，且生成/编辑不可用）。
    if (adoptCurrentChatIfSelected()) return;
    renderCharList(charSearchEl?.value || '');
    // rerenderBody:false —— 内容未变则保留现有 DOM，避免重开时重跑 markdown/过滤/消毒
    if (isCurrentChat) refreshCurrentChatEntries({ rerenderBody: false });
    showExtrasAsideWhenNoChat();
}

/**
 * 若当前选中的历史聊天恰好就是 ST 正在打开的聊天，自动把下拉切到「当前聊天」。
 * 抽屉重开时调用（此时 ST 可能已在别处把该聊天打开成当前聊天）。
 * @returns {boolean} 是否发生了切换
 */
function adoptCurrentChatIfSelected() {
    if (isCurrentChat || !activeChar || !chatSelectEl) return false;
    const selected = String(chatSelectEl.value || '').replace(/\.jsonl$/i, '');
    if (!selected) return false;
    const cur = getCurrentChatDetails();
    const curName = String(cur?.sessionName || '').replace(/\.jsonl$/i, '');
    if (!cur?.characterName || !curName) return false;
    if (cur.characterName !== activeChar.name || selected !== curName) return false;

    // 选择该角色时它还不是当前角色 → 下拉里没有 __current__ 选项，补一个
    let curOpt = Array.from(chatSelectEl.options).find(o => o.value === '__current__');
    if (!curOpt) {
        curOpt = doc.createElement('option');
        curOpt.value = '__current__';
        chatSelectEl.prepend(curOpt);
    }
    curOpt.textContent = `● 当前聊天：${cur.sessionName}`;
    // 去掉同名的历史项，避免出现两个一样的聊天
    Array.from(chatSelectEl.options).forEach(o => {
        if (o !== curOpt && o.value === selected) o.remove();
    });

    chatSelectEl.value = '__current__';
    onChatChange();
    showToast.info?.(`该聊天已是当前聊天，已切换到实时模式：${cur.sessionName}`);
    return true;
}

/** 重读当前聊天（内存 chat）的生成内容，保留当前选中项与版本位置 */
function refreshCurrentChatEntries({ rerenderBody = true } = {}) {
    // 聊天已切到另一会话：先按新会话重置，旧状态作废
    if (syncCurrentChatIdentity()) return;

    const prev = getCurrentEntry();
    const prevKey = selectedKey;
    const prevIndex = prev ? prev.index : 0;
    const prevVersionCount = prev ? prev.versions.length : -1;
    const prevText = prev ? prev.versions[prev.index]?.text : null;

    entries = collectEntries(Array.isArray(chat) ? chat : []);

    if (!entries.length) {
        renderToc();
        selectedKey = null;
        if (headEl) headEl.hidden = true;
        if (remapBarEl) remapBarEl.hidden = true;
        showEmpty('该聊天还没有生成内容');
        return;
    }
    const target = entries.find((e) => e.key === prevKey)
        || entries.find((e) => e.key === readLastEntryKey())
        || entries[0];
    // 先保留「正在阅读的版本位置」，再渲染目录：
    // 新番外生成只会新增按钮，不应把当前高亮/阅读位置挪到新版本上。
    if (target.key === prevKey) target.index = Math.min(prevIndex, target.versions.length - 1);
    renderToc();

    // 后台刷新：当前条目、版本、正文都没变时才不动正文（续写是覆盖同版本，条数不变但正文会变）
    if (!rerenderBody && target.key === prevKey
        && target.versions.length === prevVersionCount
        && target.index === prevIndex
        && target.versions[target.index]?.text === prevText) {
        return;
    }
    selectEntry(target.key);
}

/**
 * 首次进入且尚未选择角色时，自动落到「当前聊天」。
 * 已经选好（哪怕选的是历史聊天）就不动，避免覆盖用户选择。
 */
function ensureDefaultSelection() {
    if (activeCharIdx >= 0) return;
    if (!isInChatPage()) return;
    const cur = getCurrentChatDetails();
    if (!cur?.characterName) return;
    const idx = characters.findIndex((c) => c && c.name === cur.characterName);
    if (idx < 0) return;
    selectCharacter(idx);
}

/** 窄屏（手机）判定：目录改为覆盖式浮层 */
function isNarrowScreen() {
    return (doc?.defaultView?.innerWidth || 0) <= 768;
}

/** 目录显隐：桌面折叠/展开，手机浮层开合；默认手机收起 */
function toggleExtrasToc(force) {
    const open = force === undefined ? !tocOpen : !!force;
    tocOpen = open;
    if (tocPanelEl) tocPanelEl.hidden = !open;
    tocToggleBtn?.classList.toggle('active', open);
}

/** 应用角色栏收缩状态（只切 class，不重渲列表） */
function applyAsideCollapsed(collapsed) {
    asideCollapsed = !!collapsed;
    doc.querySelector('#reader-view-extras .md-split')?.classList.toggle('aside-collapsed', asideCollapsed);
    if (asideToggleBtn) {
        asideToggleBtn.textContent = asideCollapsed ? '❯' : '❮';
        asideToggleBtn.title = asideCollapsed ? '展开角色栏' : '收起角色栏';
    }
}

/** 没有加载聊天时自动展示角色栏（桌面展开收起状态；手机退出详情单栏） */
function showExtrasAsideWhenNoChat(force = false) {
    if (!doc) return;
    if (!force && chatSelectEl?.value) return;
    doc.body.classList.remove('mobile-view-detail-extras');
    if (!isNarrowScreen() && asideCollapsed) applyAsideCollapsed(false);
}

function readAsideCollapsed() {
    try {
        return localStorage.getItem(ASIDE_COLLAPSED_KEY) === '1';
    } catch (e) {
        return false;
    }
}

function writeAsideCollapsed(collapsed) {
    try {
        localStorage.setItem(ASIDE_COLLAPSED_KEY, collapsed ? '1' : '0');
    } catch (e) {
        // 隐私模式等写入失败：忽略，仅本次会话生效
    }
}

/** 应用「正文 ST 消息背景色」开关（只切 class，主题变量由作用域注入提供） */
function applyStBg(on) {
    stBgOn = !!on;
    bodyEl?.classList.toggle('st-bg', stBgOn);
    doc?.getElementById('extras-st-bg-btn')?.classList.toggle('active', stBgOn);
    try {
        localStorage.setItem(ST_BG_KEY, stBgOn ? '1' : '0');
    } catch (e) {
        // 同上：写入失败不影响本次生效
    }
}

function readStBg() {
    try {
        return localStorage.getItem(ST_BG_KEY) === '1';
    } catch (e) {
        return false;
    }
}

/* =====================================================
 * 左栏：角色树（与聊天管理/角色绑定同款）
 * ===================================================== */

function renderCharList(query) {
    if (!charListEl) return;
    // 角色列表未变化时跳过重建（重开抽屉时避免重复创建头像元素）
    const sig = `${query || ''}|${activeCharIdx}|${getCurrentChatDetails()?.characterName || ''}|`
        + characters.map((c) => `${c?.name || ''}:${c?.avatar || ''}`).join(',');
    if (sig === lastCharListSig && charListEl.childElementCount > 0) return;
    lastCharListSig = sig;

    charListEl.innerHTML = '';
    const q = String(query || '').trim().toLowerCase();
    const curCharName = getCurrentChatDetails()?.characterName || '';

    let list = characters.map((char, i) => ({ char, idx: i }));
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
        row.appendChild(makeAvatar(char.avatar, char.name));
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
            selectCharacter(idx);
        });
        item.appendChild(row);
        charListEl.appendChild(item);
    }
}

function makeAvatar(avatarFile, name) {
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

function selectCharacter(idx) {
    if (!characters[idx]) return;
    stopExtraVoiceSequence();
    activeCharIdx = idx;
    activeChar = characters[idx];
    if (charLabelEl) charLabelEl.textContent = activeChar.name || '';
    // 移动端：选中角色后切到右侧单栏
    doc.body.classList.add('mobile-view-detail-extras');
    populateChatSelect();
}

/* =====================================================
 * 右栏：聊天下拉
 * ===================================================== */

async function populateChatSelect() {
    if (!chatSelectEl) return;
    // 当前聊天可能与上次不同：实时聊天对应的文件缓存不再可信
    invalidateStaleCurrentChatCache();
    const char = activeChar;
    const cur = getCurrentChatDetails();
    const isCurChar = !!char && !!cur?.characterName && char.name === cur.characterName;

    chatSelectEl.innerHTML = '';
    chatSelectEl.disabled = true;

    // 当前角色：先给「当前聊天」并立即用内存 chat 渲染，不等历史聊天列表
    // （角色聊天多 / 接口慢时，也不会出现「请先选择角色/聊天」的空状态）
    let hasCurrentOpt = false;
    if (isCurChar && cur?.sessionName) {
        const opt = doc.createElement('option');
        opt.value = '__current__';
        opt.textContent = `● 当前聊天：${cur.sessionName}`;
        chatSelectEl.appendChild(opt);
        chatSelectEl.disabled = false;
        chatSelectEl.value = '__current__';
        hasCurrentOpt = true;
        onChatChange();
    } else {
        const opt = doc.createElement('option');
        opt.value = '';
        opt.textContent = '正在加载聊天列表…';
        chatSelectEl.appendChild(opt);
        showEmpty('正在加载聊天列表…');
    }

    let chats = [];
    try {
        chats = (await getCharacterChatsCached(activeCharIdx, activeChar)) || [];
    } catch (e) {
        chats = [];
    }
    // 等待期间用户可能又点了别的角色，丢弃过期结果
    if (char !== activeChar) return;
    // 按最后消息时间从新到旧（兼容 last_mes 的各种历史格式）
    chats.sort((a, b) => timeValue(b.last_mes) - timeValue(a.last_mes));

    if (!hasCurrentOpt) chatSelectEl.innerHTML = '';

    let appended = 0;
    for (const c of chats) {
        const fn = String(c.file_name || '').replace(/\.jsonl$/i, '');
        if (!fn) continue;
        // 当前聊天已由上面的快捷项代表，避免重复
        if (isCurChar && fn === cur?.sessionName) continue;
        const parts = [];
        if (c.chat_items != null) parts.push(`${c.chat_items}楼`);
        if (c.file_size) parts.push(String(c.file_size));
        if (c.last_mes) parts.push(formatTime(c.last_mes));
        const opt = doc.createElement('option');
        opt.value = fn;
        opt.textContent = parts.length ? `${fn}　(${parts.join(' · ')})` : fn;
        chatSelectEl.appendChild(opt);
        appended += 1;
    }

    if (!appended && !hasCurrentOpt) {
        const opt = doc.createElement('option');
        opt.value = '';
        opt.textContent = '该角色没有聊天记录';
        chatSelectEl.innerHTML = '';
        chatSelectEl.appendChild(opt);
        chatSelectEl.disabled = true;
        showEmpty('该角色没有聊天记录');
        showExtrasAsideWhenNoChat();
        return;
    }

    chatSelectEl.disabled = false;
    // 没有「当前聊天」快捷项时，默认落到最新一个聊天
    if (!hasCurrentOpt) {
        chatSelectEl.value = chatSelectEl.options[0].value;
        onChatChange();
    }
}

async function onChatChange() {
    const value = chatSelectEl?.value || '';
    if (!value) return;
    stopExtraVoiceSequence();
    const token = ++loadToken;
    showEmpty('加载中…');

    let messages = null;
    if (value === '__current__') {
        messages = Array.isArray(chat) ? chat : [];
        isCurrentChat = true;
        historyMessages = null;
        currentChatSignature = getCurrentSignature();
        currentSessionName = getCurrentChatDetails()?.sessionName || '';
    } else {
        isCurrentChat = false;
        currentSessionName = '';
        try {
            messages = await ctx.loadMessages?.(value, activeChar);
        } catch (e) {
            errorLog(LOG_TAG, '加载聊天消息失败:', e);
        }
    }
    if (token !== loadToken) return;
    if (!Array.isArray(messages)) {
        showEmpty('聊天加载失败，请重试');
        return;
    }
    historyMessages = isCurrentChat ? null : messages;
    doc.body.classList.add('mobile-view-detail-extras');

    entries = collectEntries(messages);
    selectedKey = null;
    collapsedKeys.clear();
    expandedVersionKeys.clear();
    renderToc();
    if (!entries.length) {
        if (headEl) headEl.hidden = true;
        if (remapBarEl) remapBarEl.hidden = true;
        showEmpty('该聊天还没有生成内容');
        return;
    }
    if (!restoreLastEntry()) selectEntry(entries[0].key);
}

/* =====================================================
 * 目录 / 阅读
 * ===================================================== */

/**
 * 收集目录：从最新楼层到最旧楼层，每个楼层每个 generator 一条，内含全部版本。
 * 结构来源：msg.ccore.generators[genName][outerSwipeId] = { swipe_id, swipes }
 * （'modules' 是模块专用，不在此视图展示）
 * @param {Array} messages
 */
function collectEntries(messages) {
    const out = [];
    const genConfigs = new Map();
    for (const g of configManager.getGenerators(true)) genConfigs.set(g.name, g);
    const list = (messages === chat && externalChatStore.isCurrentChatExternal())
        ? externalChatStore.getHydratedCurrentChatMessages()
        : (Array.isArray(messages) ? messages : []);

    for (let mesId = list.length - 1; mesId >= 0; mesId--) {
        const msg = list[mesId];
        const bag = msg && typeof msg === 'object' ? msg.ccore?.generators : null;
        if (!bag || typeof bag !== 'object') continue;
        const outer = String(msg.swipe_id ?? 0);
        for (const genName of Object.keys(bag)) {
            if (isSpecialGenerator(genName)) continue;
            const node = bag[genName]?.[outer];
            const versions = node?.swipes;
            if (!versions || typeof versions !== 'object') continue;
            const ids = Object.keys(versions)
                .map(Number)
                .filter(Number.isFinite)
                .sort((a, b) => a - b)
                // 空字符串也是有效版本（Cc「新建版本」会留空），不能按 falsy 过滤
                .filter((id) => versions[String(id)] !== undefined && versions[String(id)] !== null);
            if (!ids.length) continue;

            // 激活版本：指针指向的版本优先；指针不在可见版本里则回退到最新一版
            let index = ids.indexOf(Number(node.swipe_id));
            if (index < 0) index = ids.length - 1;

            const cfg = genConfigs.get(genName);
            out.push({
                key: `${mesId}::${genName}`,
                mesId,
                genName,
                outer: Number(outer),
                displayName: cfg?.displayName || genName,
                filters: cfg?.filters || [],
                // 来源标签靠「提示词 id → 当前 label」现算（配置改名/删除即时反映）
                // 提示词正文已迁入提示词库：优先取库候选，旧数据回退 generator.prompts
                prompts: cfg ? resolveGeneratorPromptCandidates(cfg) : [],
                versions: ids.map((id) => ({
                    id,
                    text: extractVersionText(versions[String(id)]),
                    meta: extractVersionMeta(node, id),
                    images: (versions[String(id)] && typeof versions[String(id)] === 'object')
                        ? (versions[String(id)].images || null)
                        : null,
                })),
                index,
            });
        }
    }
    return out;
}

/**
 * 版本摘要：去掉 HTML 标签与 markdown 记号，压平空白后取开头 40 字。
 * 用途只是让目录能辨认内容，不参与渲染。
 * @param {string} text
 * @returns {string}
 */
function summarizeVersion(text) {
    const plain = String(text ?? '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/[#*`>_~]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!plain) return '(空版本)';
    return plain.length > 40 ? `${plain.slice(0, 40)}…` : plain;
}

/**
 * 目录搜索匹配：生成内容名 / 楼层号 / 当前版本摘要 / **所有版本正文** / 各版本来源提示词标题。
 * @param {Object} entry
 * @param {string} kw 小写关键词
 */
function matchesTocSearch(entry, kw) {
    const srcTexts = entry.versions.map((v) => getVersionSource(entry, v)?.text || '');
    const headParts = [entry.displayName, `#${entry.mesId}`, getVersionSummary(entry, entry.index), ...srcTexts];
    if (headParts.some((p) => String(p || '').toLowerCase().includes(kw))) return true;
    return entry.versions.some((v) => String(v.text || '').toLowerCase().includes(kw));
}

// 版本摘要缓存：collectEntries 每次都重建 version 对象，挂在对象上的缓存会随之失效，
// 这里用稳定 key 跨重建复用；正文长度/开头变化视为已改，重新计算。
const versionSummaryCache = new Map();

/**
 * 版本摘要（缓存）：先跑该 generator 的过滤正则，再取开头一段文字。
 * 摘要只用于辨认内容，不影响渲染。
 */
function getVersionSummary(entry, index) {
    const v = entry?.versions?.[index];
    if (!v) return '';
    const text = String(v.text ?? '');
    const key = `${entry.mesId}::${entry.genName}::${v.id}`;
    const head = text.slice(0, 64);
    const cached = versionSummaryCache.get(key);
    if (cached && cached.len === text.length && cached.head === head) return cached.summary;

    const filtered = applyFilters(text, getFiltersFor(entry.genName, entry.filters), 'filter');
    const summary = summarizeVersion(filtered);
    versionSummaryCache.set(key, { len: text.length, head, summary });
    return summary;
}

/**
 * 版本来源：meta.promptIds → 当前配置里的提示词标题（只存 id，标题现算）。
 * @returns {{text:string, missing:boolean}|null} null = 该版本没有记录来源
 */
function getVersionSource(entry, version) {
    const ids = version?.meta?.promptIds;
    if (!Array.isArray(ids) || ids.length === 0) return null;
    const prompts = entry.prompts || [];
    const gen = configManager.getGeneratorByName(entry.genName);
    const labels = [];
    let missing = false;
    for (const id of ids) {
        const p = prompts.find(x => x.id === id) || findPromptCandidateById(id, gen);
        if (p) labels.push(p.label || p.name || id);
        else missing = true;
    }
    if (labels.length === 0) return { text: '来源未映射', missing: true };
    return { text: labels.join('、') + (missing ? ' …' : ''), missing };
}

/**
 * 版本详情（目录里点版本 ▸ 展开）：摘要 / 来源 / 字数。
 * 只取前 4000 字符跑过滤，控制长文正则开销；展开时才调用。
 */
function buildVersionDetailHtml(entry, index) {
    const v = entry?.versions?.[index];
    if (!v) return '';
    const filtered = applyFilters(
        String(v.text ?? '').slice(0, 4000),
        getFiltersFor(entry.genName, entry.filters),
        'filter',
    );
    const plain = filtered
        .replace(/<[^>]+>/g, ' ')
        .replace(/[#*`>_~]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const excerpt = plain
        ? (plain.length > 240 ? `${plain.slice(0, 240)}…` : plain)
        : '(空版本)';
    const src = getVersionSource(entry, v);
    const rows = [
        ['摘要', excerpt],
        ['来源', src ? src.text : '未记录'],
        ['字数', `${plain.length} 字`],
    ];
    return rows.map(([label, value]) =>
        `<div class="extras-toc-ver-row"><span class="extras-toc-ver-label">${label}</span>`
        + `<span class="extras-toc-ver-value">${escapeHtml(value)}</span></div>`
    ).join('');
}

/**
 * 头部「#楼层」标签：番外所在楼层 + 本版楼层记忆（meta.floorAnchorFloor），都可点击跳回阅读视图。
 * 楼层记忆没记录（老版本）时不显示，保持头部干净。
 * @param {Object|null} entry
 */
function renderReaderMetaLabel(entry) {
    if (!metaEl) return;
    metaEl.textContent = '';
    const appendFloorLink = (mesId, text, title) => {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'extras-floor-link';
        btn.textContent = text;
        btn.title = title;
        btn.addEventListener('click', () => ctx?.jumpToMesId?.(mesId));
        metaEl.appendChild(btn);
    };
    appendFloorLink(entry.mesId, `#${entry.mesId}`, '在阅读中打开该楼层');
    const memFloor = entry?.versions?.[entry.index]?.meta?.floorAnchorFloor;
    // 记忆楼层与番外所在楼层相同时不重复显示（#1 · 记忆 #1 → #1）
    if (typeof memFloor === 'number' && Number.isFinite(memFloor) && Math.trunc(memFloor) !== entry.mesId) {
        const floor = Math.trunc(memFloor);
        metaEl.append(doc.createTextNode(' · '));
        appendFloorLink(floor, `记忆 #${floor}`, `本版生成时使用的楼层记忆，在阅读中打开第 ${floor} 层`);
    }
    const usedModel = String(entry?.versions?.[entry.index]?.meta?.model || '').trim();
    if (usedModel) {
        metaEl.append(doc.createTextNode(' · '));
        const modelSpan = doc.createElement('span');
        modelSpan.className = 'extras-model-tag';
        modelSpan.textContent = usedModel;
        modelSpan.title = `生成时使用的 LLM 模型：${usedModel}`;
        metaEl.appendChild(modelSpan);
    }
}

/**
 * 只刷新头部「标题右侧」的本版来源标签（不重渲正文）。
 * 用于来源重映射后 meta 变了、但正文没变（refreshCurrentChatEntries 会提前返回）的场景。
 * @param {Object|null} entry
 */
function renderReaderSourceLabel(entry) {
    if (!readerSrcEl) return;
    const version = entry?.versions?.[entry.index];
    const src = version ? getVersionSource(entry, version) : null;
    readerSrcEl.textContent = src ? src.text : '';
    readerSrcEl.hidden = !src;
    readerSrcEl.classList.toggle('unmapped', !!src?.missing);
    readerSrcEl.title = src ? `本版来源：${src.text}（点击查看提示词）` : '';
}

/**
 * 版本引用：meta.refs → 被引用番外的展示项（生成内容显示名 + 第几版 + 跳转目标）。
 * 版本序号按目标 generator 的版本列表现算（定位不到时退回原始版本 id）。
 * @returns {Array<{entryKey:string, versionIndex:number|null, text:string, title:string}>}
 */
function getVersionRefs(version) {
    const refs = version?.meta?.refs;
    if (!Array.isArray(refs) || refs.length === 0) return [];
    const out = [];
    for (const ref of refs) {
        const name = ref?.generatorName || '';
        if (!name) continue;
        const displayName = configManager.getGeneratorByName?.(name)?.displayName || name;
        const candidate = entries.find(e => e.genName === name && e.mesId === ref.mesId);
        // 版本列表按正文 swipe 分开：外层 swipe 不一致时不解析，避免指到另一分支的同 id 版本
        const refOuter = Number(ref?.outerSwipeId);
        const otherBranch = !!candidate && Number.isFinite(refOuter) && Number(candidate.outer) !== refOuter;
        const target = otherBranch ? null : candidate;
        const idx = target?.versions?.findIndex(v => String(v.id) === String(ref.versionId)) ?? -1;
        const hint = Number(ref?.versionIndex);
        let verText;
        if (otherBranch) {
            // 正文 swipe 显示按消息那边习惯从 1 开始
            verText = `另一 swipe 分支（Swipe ${refOuter + 1}）`;
        } else if (idx >= 0) {
            verText = `${idx + 1}/${target.versions.length}`;
        } else {
            verText = Number.isFinite(hint) && hint > 0 ? `已删除（原第 ${hint} 版）` : `已删除（v${ref.versionId}）`;
        }
        out.push({
            entryKey: target?.key || '',
            versionIndex: idx >= 0 ? idx : null,
            text: `${displayName} #${ref.mesId} ${verText}`,
            title: `${displayName} · 楼层 #${ref.mesId} · 版本 ${verText}`,
        });
    }
    return out;
}

/** 只刷新头部「本版引用的番外」标签（不重渲正文）；可点击跳转到对应番外版本。 */
/** 追加一条引用节点：可解析时是可点击跳转按钮，否则只显示文本 */
function appendRefNode(container, ref, afterClick) {
    if (!ref.entryKey || ref.versionIndex === null) {
        container.append(doc.createTextNode(ref.text));
        return;
    }
    const link = doc.createElement('button');
    link.type = 'button';
    link.className = 'extras-ref-link';
    link.textContent = ref.text;
    link.title = `跳转：${ref.title}`;
    link.addEventListener('click', () => {
        afterClick?.();
        selectEntry(ref.entryKey, ref.versionIndex);
    });
    container.append(link);
}

function renderReaderRefsLabel(entry) {
    if (!readerRefsEl) return;
    const version = entry?.versions?.[entry.index];
    const refs = version ? getVersionRefs(version) : [];
    readerRefsEl.textContent = '';
    readerRefsEl.classList.remove('has-menu');
    if (refs.length === 0) {
        readerRefsEl.hidden = true;
        readerRefsEl.title = '';
        return;
    }
    readerRefsEl.hidden = false;
    readerRefsEl.title = `本版引用：\n${refs.map(r => r.title).join('\n')}`;
    // 单条直接显示，避免为了一个按钮多一次点击
    if (refs.length === 1) {
        readerRefsEl.append(doc.createTextNode('↳ 来自 '));
        appendRefNode(readerRefsEl, refs[0]);
        return;
    }
    // 多条：折叠成「↳ 来自 N 条」，点击展开下拉逐条跳转
    readerRefsEl.classList.add('has-menu');
    const details = doc.createElement('details');
    details.className = 'extras-refs-menu';
    const summary = doc.createElement('summary');
    summary.textContent = `↳ 来自 ${refs.length} 条`;
    const dropdown = doc.createElement('div');
    dropdown.className = 'extras-refs-dropdown';
    refs.forEach((r) => {
        const item = doc.createElement('div');
        item.className = 'extras-refs-item';
        appendRefNode(item, r, () => { details.open = false; });
        dropdown.append(item);
    });
    details.append(summary, dropdown);
    readerRefsEl.append(details);
}

/**
 * 目录搜索命中的版本序号：正文或来源标题命中的版本才列出。
 * 返回 null 表示「楼层级命中」（生成内容名 / 楼层号 / 全部版本都命中），按原样列出全部版本。
 * @param {Object} entry
 * @param {string} kw 小写关键词
 * @returns {number[]|null}
 */
function matchedVersionIndexes(entry, kw) {
    const hit = [];
    entry.versions.forEach((v, i) => {
        const src = getVersionSource(entry, v);
        if (String(v.text || '').toLowerCase().includes(kw)
            || String(src?.text || '').toLowerCase().includes(kw)) hit.push(i);
    });
    return hit.length && hit.length < entry.versions.length ? hit : null;
}

function renderToc() {
    if (!tocEl) return;
    tocEl.innerHTML = '';
    pruneScrollMap();
    if (!entries.length) {
        tocEl.innerHTML = '<div class="extras-toc-empty">暂无生成内容</div>';
        return;
    }
    const kw = tocSearchTerm.trim().toLowerCase();
    const list = kw ? entries.filter((e) => matchesTocSearch(e, kw)) : entries;
    if (!list.length) {
        tocEl.innerHTML = '<div class="extras-toc-empty">没有匹配的番外</div>';
        return;
    }
    for (const e of list) {
        const group = doc.createElement('div');
        group.className = 'extras-toc-group';

        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'extras-toc-item' + (e.key === selectedKey ? ' active' : '');
        btn.dataset.key = e.key;
        const src = getVersionSource(e, e.versions[e.index]);
        // 有来源时把提示词标题直接并进摘要；解析不到才单独显示可点击的「未映射」标签
        const sumText = src && !src.missing
            ? `${src.text} · ${getVersionSummary(e, e.index)}`
            : getVersionSummary(e, e.index);
        // 楼层号用 span（父级是 button，不能嵌套 button），点击跳到阅读对应楼层
        btn.innerHTML = `<span class="extras-toc-floor extras-floor-link" title="在阅读中打开该楼层">#${e.mesId}</span>`
            + `<span class="extras-toc-name">${escapeHtml(e.displayName)}</span>`
            + (src?.missing ? `<span class="extras-toc-src unmapped" title="点击重映射提示词来源">${escapeHtml(src.text)}</span>` : '')
            + (e.versions.length > 1 ? `<span class="extras-toc-count">${e.versions.length}</span>` : '')
            + `<span class="extras-toc-sum">${escapeHtml(sumText)}</span>`;
        btn.querySelector('.extras-floor-link')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            ctx?.jumpToMesId?.(e.mesId);
        });
        btn.querySelector('.extras-toc-src.unmapped')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            openSourceRemap(e, e.versions[e.index]);
        });
        btn.addEventListener('click', () => {
            if (e.key === selectedKey) {
                // 再点已选中楼层：展开/收起版本列表
                toggleExpanded(e.key);
                return;
            }
            collapsedKeys.delete(e.key);
            selectEntry(e.key);
        });
        group.appendChild(btn);

        // 版本列表：单版本也渲染，保持「楼层按钮 + 版本按钮」的统一层级
        // 搜索命中具体版本时只列命中的版本（并忽略折叠）；楼层级命中仍列全部
        const hitVersions = kw ? matchedVersionIndexes(e, kw) : null;
        if (hitVersions || !collapsedKeys.has(e.key)) {
            const wrap = doc.createElement('div');
            wrap.className = 'extras-toc-versions';
            (hitVersions || e.versions.map((_, i) => i)).forEach((i) => {
                const v = e.versions[i];
                const vb = doc.createElement('button');
                vb.type = 'button';
                // 选中楼层：当前版本用强调色；未选中楼层：仅用弱高亮标出「指针所在版本」
                const isSel = e.key === selectedKey;
                vb.className = 'extras-toc-ver'
                    + (i === e.index ? (isSel ? ' active' : ' current') : '');
                vb.dataset.key = e.key;
                vb.dataset.versionIndex = String(i);
                const src = getVersionSource(e, v);
                const vSumText = src && !src.missing
                    ? `${src.text} · ${getVersionSummary(e, i)}`
                    : getVersionSummary(e, i);
                vb.innerHTML = `<span class="extras-toc-ver-idx">${i + 1}</span>`
                    + (src?.missing ? `<span class="extras-toc-ver-src unmapped" title="点击重映射提示词来源">${escapeHtml(src.text)}</span>` : '')
                    + `<span class="extras-toc-ver-sum">${escapeHtml(vSumText)}</span>`
                    + `<span class="extras-toc-ver-caret" title="展开/收起版本详情">▸</span>`;
                vb.querySelector('.extras-toc-ver-src.unmapped')?.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    openSourceRemap(e, v);
                });
                vb.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    // ⚠️ 不要把 e.index 改在 selectEntry 之前：selectEntry 内部才保存滚动位置，
                    //   先改 index 会把旧版本的滚动位置记到新版本 key 上（‹ › 按钮走 switchVersion 先存后改，无此问题）
                    selectEntry(e.key, i);
                });

                // 版本详情（摘要/来源/字数）：首次展开时才计算，避免长文正则重复跑；
                // 展开状态存 Set，目录因选中楼层重渲染后仍保持
                const vKey = `${e.key}::v${v.id}`;
                const isOpen = expandedVersionKeys.has(vKey);
                vb.classList.toggle('expanded', isOpen);
                const detail = doc.createElement('div');
                detail.className = 'extras-toc-ver-detail';
                detail.hidden = !isOpen;
                if (isOpen) {
                    detail.innerHTML = buildVersionDetailHtml(e, i);
                    detail.dataset.built = '1';
                }
                vb.querySelector('.extras-toc-ver-caret')?.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    if (!detail.dataset.built) {
                        detail.innerHTML = buildVersionDetailHtml(e, i);
                        detail.dataset.built = '1';
                    }
                    const open = detail.hidden;
                    detail.hidden = !open;
                    vb.classList.toggle('expanded', open);
                    if (open) expandedVersionKeys.add(vKey);
                    else expandedVersionKeys.delete(vKey);
                });

                wrap.appendChild(vb);
                wrap.appendChild(detail);
            });
            group.appendChild(wrap);
        }
        tocEl.appendChild(group);
    }
}

function toggleExpanded(key) {
    if (collapsedKeys.has(key)) collapsedKeys.delete(key);
    else collapsedKeys.add(key);
    renderToc();
}

function getCurrentEntry() {
    return entries.find((e) => e.key === selectedKey) || null;
}

/** 滚动记忆 key：角色 + 聊天 + 条目 + 版本（跨聊天/条目隔离） */
function currentScrollKey() {
    const entry = getCurrentEntry();
    const version = entry?.versions[entry.index];
    if (!entry || !version) return null;
    const chatId = chatSelectEl?.value || '';
    return `${activeCharIdx}:${chatId}:${entry.key}::v${version.id}`;
}

/** 记住当前版本正文的滚动位置（编辑态内容不同，不记录） */
function saveScrollPos() {
    // 手动保存时取消未到期的滚动防抖，避免把旧内容的位置写到新版本 key 上
    if (scrollSaveTimer) {
        clearTimeout(scrollSaveTimer);
        scrollSaveTimer = null;
    }
    if (!bodyEl || isEditing) return;
    const key = currentScrollKey();
    if (!key) return;
    scrollMap.set(key, bodyEl.scrollTop);
}

/** 恢复当前版本正文的滚动位置（无记录则回到顶部） */
function restoreScrollPos() {
    if (!bodyEl) return;
    const key = currentScrollKey();
    const pos = (key && scrollMap.get(key)) || 0;
    const token = ++restoreToken;
    // 无记录也必须持续对齐 0：浏览器滚动锚定 / 迟到的布局会把旧偏移带回来
    pendingRestore = { pos, token };
    bodyEl.scrollTop = pos;

    const reapply = () => {
        if (!pendingRestore || pendingRestore.token !== token) return;
        if (bodyEl && !isEditing) bodyEl.scrollTop = pendingRestore.pos;
    };
    const win = doc?.defaultView;
    win?.requestAnimationFrame(reapply);
    if (pos > 0) {
        // 图片加载完会撑高内容，逐个对齐
        bodyEl.querySelectorAll('img').forEach((img) => {
            if (!img.complete) img.addEventListener('load', reapply, { once: true });
        });
    }
    // 整页 HTML iframe 高度回填较晚，延迟再对齐几次
    win?.setTimeout(reapply, 120);
    win?.setTimeout(reapply, 400);
    // 用户一旦主动滚动/操作，就不再抢位置
    const cancel = () => { pendingRestore = null; };
    for (const type of ['wheel', 'touchstart', 'keydown', 'mousedown']) {
        bodyEl.addEventListener(type, cancel, { passive: true, once: true });
    }
}

/**
 * 清理失效的滚动记忆。
 * 版本 id 是「当前最大值 + 1」，删掉最大版本后新增会复用同一个 id，
 * 若不清理，新版本会继承被删版本的滚动位置。
 */
function pruneScrollMap() {
    const prefix = `${activeCharIdx}:${chatSelectEl?.value || ''}:`;
    const live = new Set();
    for (const e of entries) {
        for (const v of e.versions) live.add(`${prefix}${e.key}::v${v.id}`);
    }
    for (const k of [...scrollMap.keys()]) {
        if (k.startsWith(prefix) && !live.has(k)) scrollMap.delete(k);
    }
}

/**
 * 选中条目（可同时指定版本）。
 * ⚠️ 必须先 saveScrollPos 再改 entry.index：滚动记忆 key 含版本号，
 *   顺序反了会把旧版本的滚动位置写到新版本名下。
 * @param {string} key 条目 key
 * @param {number|null} [versionIndex] 目标版本下标（null=保持当前版本）
 */
function selectEntry(key, versionIndex = null) {
    const entry = entries.find((e) => e.key === key);
    if (!entry) return;
    stopExtraVoiceSequence();
    saveScrollPos();
    if (versionIndex !== null) entry.index = versionIndex;
    selectedKey = key;
    isEditing = false;
    rememberLastEntry(entry);
    renderToc();
    renderReader(entry);
    // 手机：目录是覆盖在正文上的浮层，选中条目后自动收起
    if (isNarrowScreen()) toggleExtrasToc(false);
    // 目录当前版本按钮不在可视范围内时才滚动居中（版本列表折叠时退回楼层按钮）
    doc?.defaultView?.requestAnimationFrame(() => {
        if (!tocEl) return;
        const item = Array.from(tocEl.querySelectorAll('.extras-toc-item') || [])
            .find((el) => el.dataset.key === key);
        if (!item) return;
        const targetVersion = versionIndex !== null ? versionIndex : entry.index;
        const versionBtn = Array.from(tocEl.querySelectorAll('.extras-toc-ver') || [])
            .find((el) => el.dataset.key === key && el.dataset.versionIndex === String(targetVersion));
        const target = versionBtn || item;
        const listRect = tocEl.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        // 目标已在可视范围内就不滚动，避免每次点击都跳位置
        const visible = targetRect.top >= listRect.top && targetRect.bottom <= listRect.bottom;
        if (visible) return;
        const delta = (targetRect.top - listRect.top) - (tocEl.clientHeight - targetRect.height) / 2;
        if (Math.abs(delta) > 2) tocEl.scrollTop += delta;
    });
}

/** 上次阅读位置（localStorage，按 角色下标 + 聊天下拉值 隔离） */
const LAST_ENTRY_KEY_PREFIX = 'ccore_reader_extras_last_entry_';

function lastEntryStorageKey() {
    return `${LAST_ENTRY_KEY_PREFIX}${activeCharIdx}:${chatSelectEl?.value || ''}`;
}

/** 记住当前条目与版本，刷新/重进后恢复 */
function rememberLastEntry(entry) {
    if (!entry || !selectedKey) return;
    try {
        localStorage.setItem(lastEntryStorageKey(), JSON.stringify({
            key: entry.key,
            versionId: entry.versions[entry.index]?.id,
        }));
    } catch (e) {
        // localStorage 不可用时静默忽略
    }
}

/** 读取上次阅读位置保存的条目 key（无则空串） */
function readLastEntryKey() {
    try {
        return JSON.parse(localStorage.getItem(lastEntryStorageKey()) || 'null')?.key || '';
    } catch (e) {
        return '';
    }
}

/** 恢复上次阅读位置；成功选中返回 true */
function restoreLastEntry() {
    let saved = null;
    try {
        saved = JSON.parse(localStorage.getItem(lastEntryStorageKey()) || 'null');
    } catch (e) {
        saved = null;
    }
    const key = saved?.key;
    if (!key) return false;
    const entry = entries.find((e) => e.key === key);
    if (!entry) return false;
    const idx = entry.versions.findIndex((v) => v.id === saved.versionId);
    selectEntry(entry.key, idx >= 0 ? idx : null);
    return true;
}

function renderReader(entry) {
    if (!doc || !bodyEl) return;
    const version = entry.versions[entry.index];
    if (!version) return;

    if (headEl) headEl.hidden = false;
    if (genEl) genEl.textContent = entry.displayName;
    renderReaderMetaLabel(entry);
    renderReaderSourceLabel(entry);
    renderReaderRefsLabel(entry);
    if (verLabelEl) verLabelEl.textContent = `${entry.index + 1}/${entry.versions.length}`;
    if (prevVerBtn) prevVerBtn.disabled = entry.index <= 0;
    if (nextVerBtn) nextVerBtn.disabled = entry.index >= entry.versions.length - 1;
    // 历史聊天只读：所有修改类按钮统一置灰（避免旧快照写回覆盖聊天文件）；生成/续写仅当前聊天可用
    setModifyBtn(editBtn, '编辑当前版本');
    setModifyBtn(newBtn, '新增版本（点保存后才真正写入）');
    setModifyBtn(srcBtn, '设置/重映射提示词来源');
    setModifyBtn(metaBtn, '补录/修改该版本的楼层记忆记录（floorAnchor / 解析楼层）');
    setModifyBtn(refsBtn, '补录/修改该版本引用的番外（套娃番外指向）');
    setModifyBtn(delBtn, '删除当前版本');
    if (genBtn) {
        genBtn.hidden = false;
        genBtn.disabled = !isCurrentChat;
        genBtn.title = isCurrentChat ? '弹窗生成（同消息底部 Cc）' : '历史聊天不可生成，请先切换到该聊天';
    }
    if (continueBtn) {
        continueBtn.hidden = false;
        continueBtn.disabled = !isCurrentChat;
        continueBtn.title = isCurrentChat ? '续写当前版本（结果覆盖该版本）' : '历史聊天不可续写，请先切换到该聊天';
    }

    const activePlan = isCurrentChat
        ? getExtraActiveImagePlan(entry.mesId, entry.genName, entry.outer, version.id)
        : getActiveExtraImagePlanFromVersion(version);
    syncExtraImageHeaderControls(entry, version, activePlan);
    renderRemapBar(entry);

    bodyEl.innerHTML = `<div class="ccore-article">${renderContent(version.text, getFiltersFor(entry.genName, entry.filters))}</div>`;
    const articleEl = bodyEl.querySelector('.ccore-article');
    if (articleEl) {
        enhanceArticleMediaLightbox(doc, articleEl);
    }
    if (articleEl && activePlan?.plan?.slots?.length) {
        renderExtraInlineImagesInContainer(doc, articleEl, {
            mesId: entry.mesId,
            genName: entry.genName,
            outerSwipeId: entry.outer,
            extraVersionId: version.id,
            plan: activePlan.plan,
            planSwipeId: activePlan.planSwipeId ?? 0,
            sourceText: version.text,
            readOnly: !isCurrentChat,
            onRefresh: () => refreshActiveExtraInlineImagesOnly(),
        });
    }
    const activeVoicePlan = isCurrentChat
        ? getExtraActiveVoicePlan(entry.mesId, entry.genName, entry.outer, version.id)
        : null;
    const voiceSlots = Array.isArray(activeVoicePlan?.plan?.slots) ? activeVoicePlan.plan.slots : [];
    const voiceCfgNow = configManager.getVoiceConfig();
    const voiceEmptyCount = voiceSlots.filter(s => s && s.slotId && (!Array.isArray(s.audios) || s.audios.length === 0) && isSlotVoiceConfigured(s, voiceCfgNow)).length;
    const voiceSynthCount = voiceSlots.filter(s => Array.isArray(s?.audios) && s.audios.length > 0).length;
    const voiceBatchState = (isCurrentChat && activeVoicePlan)
        ? getExtraVoiceBatchState(entry.mesId, entry.genName, entry.outer, version.id, activeVoicePlan.planSwipeId)
        : null;
    const voiceSeqActive = (isCurrentChat && activeVoicePlan)
        ? isExtraVoiceSequencePlaying(entry.mesId, entry.genName, entry.outer, version.id, activeVoicePlan.planSwipeId)
        : false;
    const voiceFeatureEnabled = Boolean(configManager.isVoiceEnabled());
    if (voiceMenuEl) {
        voiceMenuEl.hidden = !(voiceFeatureEnabled || voiceSlots.length > 0);
    }
    const voiceSummaryEl = voiceMenuEl?.querySelector('summary');
    if (voiceSummaryEl) {
        voiceSummaryEl.textContent = voiceBatchState?.running
            ? `配音 ${voiceBatchState.done}/${voiceBatchState.total}`
            : '配音';
    }
    const voicePlanIds = Array.isArray(activeVoicePlan?.planIds) ? activeVoicePlan.planIds : [];
    if (voiceVerRowEl) {
        const showVoiceVer = isCurrentChat && voicePlanIds.length > 0;
        voiceVerRowEl.hidden = !showVoiceVer;
        if (showVoiceVer && voiceVerLabelEl) {
            const vIdx = Math.max(0, voicePlanIds.indexOf(activeVoicePlan.planSwipeId));
            voiceVerLabelEl.textContent = `${vIdx + 1}/${voicePlanIds.length}`;
        }
        if (voiceVerPrevBtn) voiceVerPrevBtn.disabled = !isCurrentChat || voicePlanIds.length <= 1;
        if (voiceVerNextBtn) voiceVerNextBtn.disabled = !isCurrentChat || voicePlanIds.length <= 1;
    }
    setModifyBtn(voicePlanBtn, '使用「配音」提示词组为当前番外规划配音');
    setModifyBtn(voiceManageBtn, '切换配音方案版本或编辑 <ccore_voice> 原始标签');
    if (voiceGenEmptyBtn) {
        if (voiceBatchState?.running) {
            voiceGenEmptyBtn.hidden = false;
            voiceGenEmptyBtn.disabled = false;
            voiceGenEmptyBtn.textContent = `停止合成 (${voiceBatchState.done}/${voiceBatchState.total})`;
            voiceGenEmptyBtn.title = '停止当前番外剩余未合成槽位的排队配音';
        } else if (isCurrentChat && voiceSlots.length > 0) {
            voiceGenEmptyBtn.hidden = false;
            voiceGenEmptyBtn.disabled = voiceEmptyCount === 0;
            voiceGenEmptyBtn.textContent = `全部排队生成 (${voiceEmptyCount})`;
            voiceGenEmptyBtn.title = voiceEmptyCount > 0
                ? `依次为当前番外 ${voiceEmptyCount} 个未合成且已配声线的槽位生成配音`
                : '当前配音方案的已配声线槽位均已合成';
        } else {
            voiceGenEmptyBtn.hidden = true;
        }
    }
    if (voiceSeqBtn) {
        if (voiceSeqActive) {
            voiceSeqBtn.hidden = false;
            voiceSeqBtn.disabled = false;
            voiceSeqBtn.textContent = '停止连播';
            voiceSeqBtn.title = '停止当前番外顺序连播';
        } else if (isCurrentChat && voiceSlots.length > 0) {
            const canStreamPlay = voiceSynthCount === 0 && Boolean(voiceBatchState?.running);
            voiceSeqBtn.hidden = false;
            voiceSeqBtn.disabled = voiceSynthCount === 0 && !voiceBatchState?.running;
            voiceSeqBtn.textContent = canStreamPlay ? '视口连播 (生成中)' : `视口连播 (${voiceSynthCount})`;
            voiceSeqBtn.title = canStreamPlay
                ? '边生成边按视口连播当前番外配音'
                : (voiceSynthCount > 0
                    ? `按视口连播当前番外已生成的 ${voiceSynthCount} 句配音（滚动到对应段落自动继续）`
                    : '当前配音方案暂无已合成的音频，请先点击「全部排队生成」或单句播放');
        } else {
            voiceSeqBtn.hidden = true;
        }
    }
    if (articleEl && voiceSlots.length > 0 && isCurrentChat) {
        renderExtraInlineVoicesInContainer(doc, articleEl, {
            mesId: entry.mesId,
            genName: entry.genName,
            outerSwipeId: entry.outer,
            extraVersionId: version.id,
            sourceText: version.text,
            onPlanChanged: () => rerenderActiveExtraReader(),
        });
    }
    bodyEl.classList.remove('extras-editing');
    restoreScrollPos();

    // 测试区打开时，切换条目/版本后同步测试文本（不自动执行，避免大文本卡顿）
    if (filterTestOpen) {
        const textEl = doc.getElementById('extras-ft-text');
        if (textEl) textEl.value = version.text;
        resetFilterTestResult();
    }
}

/* =====================================================
 * 历史聊天写回（编辑/删除/来源重映射）
 * ===================================================== */

/** 取/建历史聊天某楼层某 generator 的外层节点（结构同 chat[mesId].ccore.generators） */
function historyNode(mesId, genName, outerSwipeId, { create = false } = {}) {
    const msg = historyMessages?.[mesId];
    if (!msg || typeof msg !== 'object') return null;
    if (!msg.ccore || typeof msg.ccore !== 'object') {
        if (!create) return null;
        msg.ccore = {};
    }
    if (!msg.ccore.generators || typeof msg.ccore.generators !== 'object') {
        if (!create) return null;
        msg.ccore.generators = {};
    }
    const bag = msg.ccore.generators;
    if (!bag[genName] || typeof bag[genName] !== 'object') {
        if (!create) return null;
        bag[genName] = {};
    }
    const key = String(outerSwipeId);
    let node = bag[genName][key];
    if (!node || typeof node !== 'object') {
        if (!create) return null;
        node = { swipe_id: 0, swipes: {} };
        bag[genName][key] = node;
    }
    if (!node.swipes || typeof node.swipes !== 'object') node.swipes = {};
    return node;
}

/** 把历史聊天消息数组写回聊天文件 */
async function persistHistory() {
    if (isCurrentChat || !historyMessages) return true;
    if (typeof ctx?.saveMessages !== 'function') {
        showToast('当前视图不支持写回历史聊天', 'error');
        return false;
    }
    try {
        await ctx.saveMessages(chatSelectEl?.value || '', activeChar, historyMessages);
        return true;
    } catch (e) {
        errorLog(LOG_TAG, '写回历史聊天失败:', e);
        showToast(`写回历史聊天失败：${e?.message || '未知错误'}`, 'error');
        return false;
    }
}

/** 历史聊天改动后重建目录并保持当前选择 */
function refreshHistoryEntries() {
    const prev = selectedKey;
    entries = collectEntries(historyMessages || []);
    renderToc();
    const target = entries.find((e) => e.key === prev) || entries[0];
    if (target) {
        selectEntry(target.key);
    } else {
        if (headEl) headEl.hidden = true;
        if (remapBarEl) remapBarEl.hidden = true;
        showEmpty('该聊天还没有生成内容');
    }
}

/** 可写目标：当前条目 + 当前版本（仅当前聊天可写） */
function writableTarget() {
    const entry = getCurrentEntry();
    if (!entry) return null;
    const version = entry.versions[entry.index];
    return version ? { entry, version } : null;
}

/** 历史聊天只读：修改类操作入口统一拦截（避免旧快照写回覆盖聊天文件） */
function requireCurrentChat() {
    if (isCurrentChat) return true;
    showToast.info('历史聊天不可修改，请先切换到该聊天');
    return false;
}

/** 就地编辑当前版本文本（保存即覆盖该版本，不重新生成） */
function startVersionEdit() {
    if (!requireCurrentChat()) return;
    const t = writableTarget();
    if (!t || !bodyEl) return;
    saveScrollPos();
    isEditing = true;
    bodyEl.classList.add('extras-editing');
    bodyEl.innerHTML = '<textarea class="extras-edit-text" spellcheck="false"></textarea>'
        + '<div class="extras-edit-actions">'
        + '<button type="button" class="btn-secondary" data-act="cancel">取消</button>'
        + '<button type="button" class="btn-primary" data-act="save">保存</button>'
        + '</div>';
    const ta = bodyEl.querySelector('.extras-edit-text');
    if (!ta) return;
    ta.value = t.version.text;
    ta.focus();

    bodyEl.querySelector('[data-act="save"]')?.addEventListener('click', async () => {
        const text = ta.value;
        if (isCurrentChat) {
            writeGeneratorContent(t.entry.mesId, t.entry.genName, t.entry.outer, t.version.id, ta.value);
            isEditing = false;
            refreshCurrentChatEntries({ rerenderBody: true });
            showToast('已保存当前版本', 'success');
            return;
        }
        const node = historyNode(t.entry.mesId, t.entry.genName, t.entry.outer, { create: true });
        if (!node) {
            showToast('保存失败：楼层数据异常', 'error');
            return;
        }
        writeVersionTextOnNode(node, t.version.id, text);
        const ok = await persistHistory();
        if (!ok) return;
        isEditing = false;
        refreshHistoryEntries();
        showToast('已保存当前版本', 'success');
    });
    bodyEl.querySelector('[data-act="cancel"]')?.addEventListener('click', () => {
        isEditing = false;
        bodyEl.classList.remove('extras-editing');
        const entry = getCurrentEntry();
        if (entry) renderReader(entry);
    });
}

/** 删除当前版本（若删的是激活版本，存储层会把指针顺移到剩余最大版本） */
async function deleteCurrentVersion() {
    if (!requireCurrentChat()) return;
    const t = writableTarget();
    if (!t) return;
    const label = `${t.entry.displayName} #${t.entry.mesId} 第 ${t.entry.index + 1} 版`;
    const confirmed = await confirmWithDialog(doc, {
        title: '删除版本',
        message: `确定删除「${escapeHtml(label)}」？`,
        hint: '此操作不可恢复。',
        confirmText: '删除',
    });
    if (!confirmed) return;
    if (isCurrentChat) {
        const ok = deleteGeneratorContent(t.entry.mesId, t.entry.genName, t.entry.outer, t.version.id);
        if (!ok) {
            showToast('删除失败：版本不存在', 'error');
            return;
        }
        showToast('已删除该版本', 'success');
        refreshCurrentChatEntries({ rerenderBody: true });
        return;
    }
    // 历史聊天：就地删除并写回聊天文件
    const node = historyNode(t.entry.mesId, t.entry.genName, t.entry.outer);
    if (!deleteVersionOnNode(node, t.version.id)) {
        showToast('删除失败：版本不存在', 'error');
        return;
    }
    if (!await persistHistory()) return;
    showToast('已删除该版本', 'success');
    refreshHistoryEntries();
}

/** 头部「来源」按钮：给当前阅读的版本设置/重映射提示词来源 */
function openSourceRemapForCurrent() {
    if (!requireCurrentChat()) return;
    const entry = getCurrentEntry();
    const version = entry?.versions?.[entry.index];
    if (!entry || !version) return;
    openSourceRemap(entry, version);
}

/**
 * 只读查看提示词：头部标题 / 来源标签点击 → 弹出当前版本所用提示词全文。
 * 来源只存 meta.promptIds，标题与正文都从当前生成内容配置现算；不写任何数据，历史聊天同样可看。
 */
function openPromptViewer(entry, version) {
    const ids = version?.meta?.promptIds;
    if (!Array.isArray(ids) || ids.length === 0) {
        showToast('本版未记录提示词来源', 'warning');
        return;
    }
    const prompts = Array.isArray(entry?.prompts) ? entry.prompts : [];
    const gen = configManager.getGeneratorByName(entry?.genName);
    const hits = ids.map((id) => prompts.find((p) => p.id === id) || findPromptCandidateById(id, gen)).filter(Boolean);
    if (hits.length === 0) {
        showToast('提示词已删除，无法查看', 'warning');
        return;
    }
    const versionNo = entry.versions.findIndex((v) => v.id === version.id) + 1;
    const tags = [...new Set(hits.flatMap((p) => (Array.isArray(p.tags) ? p.tags : [])))];
    const hint = `楼层 #${entry.mesId} · ${entry.displayName} · 第 ${versionNo} 版${tags.length ? ` · 标签：${tags.join('、')}` : ''}`;
    const blocks = hits.map((p) => `
        ${hits.length > 1 ? `<div class="extras-prompt-name">${escapeHtml(p.label || p.id)}</div>` : ''}
        <pre class="extras-prompt-text">${escapeHtml(String(p.content ?? ''))}</pre>`).join('');
    const dlg = new IframeDialog(doc);
    dlg.open({
        title: `提示词：${hits[0].label || hits[0].id}`,
        content: `
            <div class="extras-prompt-view">
                <div class="extras-prompt-hint">${escapeHtml(hint)}</div>
                ${blocks}
            </div>`,
        buttons: [{ text: '关闭', className: 'btn-secondary', onClick: () => dlg.close() }],
    });
}

/** 头部标题 / 来源标签点击入口：取当前阅读的条目与版本 */
function openCurrentPromptViewer() {
    const entry = getCurrentEntry();
    const version = entry?.versions?.[entry.index];
    if (!entry || !version) return;
    openPromptViewer(entry, version);
}

/**
 * 来源重映射：把某版本的 meta.promptIds 指到当前配置里的某条提示词。
 * 当前聊天写内存存储，历史聊天写回聊天文件；写入后所有渲染按 id 重新解析标题。
 */
function openSourceRemap(entry, version) {
    // 历史聊天只读：重映射会把 meta 写回聊天文件，和编辑/删除一样统一拦截
    if (!requireCurrentChat()) return;
    const prompts = Array.isArray(entry.prompts) ? entry.prompts : [];
    if (prompts.length === 0) {
        showToast('该生成内容没有可选的提示词', 'warning');
        return;
    }
    const tags = collectPromptTags(prompts);
    const hasUntagged = hasUntaggedPrompt(prompts);
    const currentId = version?.meta?.promptIds?.[0] || '';
    let selectedId = currentId;
    let activeTag = '';
    let keyword = '';

    // 标签单选 + 搜索（与生成内容编辑器同一口径：AND 关系，字段 label/source/content/tags）
    const visiblePrompts = () => prompts.filter(p => matchesPromptTag(p, activeTag) && matchesPromptKeyword(p, keyword));

    // 复用生成内容配置里的提示词卡片（.prompt-item / .prompt-grid，宽屏双列）
    const cardHtml = (p) => `
        <label class="prompt-item ${p.id === selectedId ? 'selected' : ''}">
            <div class="prompt-header">
                <input type="radio" class="prompt-active-radio" name="dlg-src-prompt" value="${escapeHtml(p.id)}" ${p.id === selectedId ? 'checked' : ''}>
                <span class="prompt-label-text" title="${escapeHtml(p.label || p.id)}">${escapeHtml(p.label || p.id)}</span>
                ${(p.tags || []).length
                    ? `<span class="prompt-tags">${p.tags.map(t => `<span class="prompt-tag">${escapeHtml(t)}</span>`).join('')}</span>`
                    : ''}
            </div>
        </label>`;

    const tagbarHtml = () => [
        `<button type="button" class="cc-tag-pool-chip ${activeTag ? '' : 'selected'}" data-tag="">全部</button>`,
        ...(hasUntagged ? [`<button type="button" class="cc-tag-pool-chip ${activeTag === PROMPT_FILTER_UNTAGGED ? 'selected' : ''}" data-tag="${PROMPT_FILTER_UNTAGGED}">未打标签</button>`] : []),
        ...tags.map(t => `<button type="button" class="cc-tag-pool-chip ${activeTag === t ? 'selected' : ''}" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`),
    ].join('');

    const versionNo = entry.versions.findIndex(v => v.id === version?.id) + 1;
    const curSrc = getVersionSource(entry, version);
    const dlg = new IframeDialog(doc);
    dlg.open({
        title: '重映射提示词来源',
        content: `
            <div class="extras-src-dialog">
                <div class="extras-src-hint">楼层 #${entry.mesId} · ${escapeHtml(entry.displayName)} · 第 ${versionNo} 版 · 当前来源：${curSrc ? escapeHtml(curSrc.text) : '未记录'}</div>
                <input type="search" id="dlg-src-search" class="extras-src-search" placeholder="搜索提示词…" spellcheck="false">
                ${tags.length ? `<div class="extras-src-tagbar" id="dlg-src-tagbar">${tagbarHtml()}</div>` : ''}
                <div id="dlg-src-list" class="extras-src-list prompt-grid"></div>
            </div>`,
        buttons: [
            { text: '取消', className: 'btn-secondary', onClick: () => dlg.close() },
            {
                text: '应用',
                className: 'btn-primary',
                onClick: async () => {
                    const checked = dlg.dialogElement?.querySelector('input[name="dlg-src-prompt"]:checked');
                    if (!checked) {
                        showToast('请选择一条提示词', 'warning');
                        return;
                    }
                    if (isCurrentChat) {
                        // 保留 meta 里的楼层记录等其他字段，只替换 promptIds
                        const prevMeta = (version.meta && typeof version.meta === 'object') ? version.meta : {};
                        const ok = writeGeneratorMeta(
                            entry.mesId, entry.genName, entry.outer, version.id,
                            { ...prevMeta, promptIds: [checked.value] },
                        );
                        if (!ok) {
                            showToast('重映射失败：版本不存在', 'error');
                            return;
                        }
                        dlg.close();
                        showToast('已更新来源', 'success');
                        refreshCurrentChatEntries({ rerenderBody: false });
                        // 正文没变时上面会提前返回，头部来源标签需单独刷一次
                        renderReaderSourceLabel(getCurrentEntry());
                        renderReaderRefsLabel(getCurrentEntry());
                        return;
                    }
                    // 历史聊天：写回聊天文件
                    const node = historyNode(entry.mesId, entry.genName, entry.outer);
                    const prevMeta = extractVersionMeta(node, version.id) || {};
                    if (!writeVersionMetaOnNode(node, version.id, { ...prevMeta, promptIds: [checked.value] })) {
                        showToast('重映射失败：版本不存在', 'error');
                        return;
                    }
                    if (!await persistHistory()) return;
                    dlg.close();
                    showToast('已更新来源', 'success');
                    refreshHistoryEntries();
                },
            },
        ],
    });

    const listEl = dlg.dialogElement?.querySelector('#dlg-src-list');
    const tagbarEl = dlg.dialogElement?.querySelector('#dlg-src-tagbar');

    const renderList = () => {
        if (!listEl) return;
        const items = visiblePrompts();
        listEl.innerHTML = items.length
            ? items.map(cardHtml).join('')
            : '<div class="extras-src-empty">没有匹配的提示词</div>';
    };
    renderList();

    // 标签筛选：点击胶囊切换，列表重渲但保留已选提示词
    tagbarEl?.addEventListener('click', (e) => {
        const btn = e.target.closest('.cc-tag-pool-chip');
        if (!btn) return;
        activeTag = btn.dataset.tag || '';
        tagbarEl.querySelectorAll('.cc-tag-pool-chip').forEach(el => {
            el.classList.toggle('selected', (el.dataset.tag || '') === activeTag);
        });
        renderList();
    });

    dlg.dialogElement?.querySelector('#dlg-src-search')?.addEventListener('input', (e) => {
        keyword = String(e.target.value || '').trim().toLowerCase();
        renderList();
    });

    listEl?.addEventListener('change', (e) => {
        const radio = e.target.closest('input[name="dlg-src-prompt"]');
        if (!radio) return;
        selectedId = radio.value;
        listEl.querySelectorAll('.prompt-item').forEach(card => {
            card.classList.toggle('selected', card.querySelector('input')?.checked === true);
        });
    });
}

/**
 * 头部「⋯ → 楼层」：手动补录/修改当前版本的楼层记忆记录。
 * 只改 meta.floorAnchor / meta.floorAnchorFloor，保留 promptIds 等既有字段；
 * 当前聊天写内存存储，历史聊天写回聊天文件。旧版本没记录时也能补。
 */
function openVersionMetaEdit() {
    if (!requireCurrentChat()) return;
    const t = writableTarget();
    if (!t) return;
    const { entry, version } = t;
    const meta = (version.meta && typeof version.meta === 'object') ? version.meta : {};
    const rawAnchor = meta.floorAnchor;
    const mode = rawAnchor === 'current' || rawAnchor === 'latest'
        ? rawAnchor
        : (typeof rawAnchor === 'number' && Number.isFinite(rawAnchor) ? 'custom' : 'default');
    const customFloor = mode === 'custom' ? Math.trunc(rawAnchor) : '';
    const resolvedFloor = typeof meta.floorAnchorFloor === 'number' && Number.isFinite(meta.floorAnchorFloor)
        ? Math.trunc(meta.floorAnchorFloor)
        : '';
    const versionNo = entry.versions.findIndex(v => v.id === version.id) + 1;

    const dlg = new IframeDialog(doc);
    dlg.open({
        title: '补录版本楼层',
        content: `
            <div class="extras-meta-dialog">
                <div class="extras-src-hint">楼层 #${entry.mesId} · ${escapeHtml(entry.displayName)} · 第 ${versionNo} 版</div>
                <label class="extras-meta-row">
                    <span>楼层记忆</span>
                    <select id="dlg-meta-anchor">
                        <option value="default" ${mode === 'default' ? 'selected' : ''}>默认（目标层前一楼）</option>
                        <option value="current" ${mode === 'current' ? 'selected' : ''}>当前（含目标层）</option>
                        <option value="latest" ${mode === 'latest' ? 'selected' : ''}>最新楼层</option>
                        <option value="custom" ${mode === 'custom' ? 'selected' : ''}>指定楼层</option>
                    </select>
                </label>
                <label class="extras-meta-row">
                    <span>指定楼层</span>
                    <input type="number" id="dlg-meta-custom" min="0" step="1" value="${customFloor}" ${mode === 'custom' ? '' : 'disabled'}>
                </label>
                <label class="extras-meta-row">
                    <span>解析楼层</span>
                    <input type="number" id="dlg-meta-resolved" min="0" step="1" value="${resolvedFloor}" placeholder="留空=不记录">
                </label>
                <div class="extras-src-hint">这里只改楼层记录；来源提示词请用 ⋯ → 来源。</div>
            </div>`,
        buttons: [
            { text: '取消', className: 'btn-secondary', onClick: () => dlg.close() },
            {
                text: '应用',
                className: 'btn-primary',
                onClick: async () => {
                    const modeVal = dlg.dialogElement?.querySelector('#dlg-meta-anchor')?.value || 'default';
                    const customEl = dlg.dialogElement?.querySelector('#dlg-meta-custom');
                    const resolvedEl = dlg.dialogElement?.querySelector('#dlg-meta-resolved');

                    let floorAnchor = null;
                    if (modeVal === 'current' || modeVal === 'latest') {
                        floorAnchor = modeVal;
                    } else if (modeVal === 'custom') {
                        const n = Number(customEl?.value);
                        if (!customEl || customEl.value === '' || !Number.isFinite(n) || n < 0) {
                            showToast('请填写有效的指定楼层', 'warning');
                            return;
                        }
                        floorAnchor = Math.trunc(n);
                    }
                    const resolvedNum = Number(resolvedEl?.value);
                    const hasResolved = !!resolvedEl && resolvedEl.value.trim() !== '' && Number.isFinite(resolvedNum);

                    // 保留 promptIds 等既有字段，只替换楼层相关字段
                    const nextMeta = { ...meta };
                    delete nextMeta.floorAnchor;
                    delete nextMeta.floorAnchorFloor;
                    if (floorAnchor !== null) nextMeta.floorAnchor = floorAnchor;
                    // 「默认」也允许单独记录解析楼层（比如补录旧版本）
                    if (hasResolved) nextMeta.floorAnchorFloor = Math.trunc(resolvedNum);

                    if (isCurrentChat) {
                        const ok = writeGeneratorMeta(entry.mesId, entry.genName, entry.outer, version.id, nextMeta);
                        if (!ok) {
                            showToast('写入失败：版本不存在', 'error');
                            return;
                        }
                        dlg.close();
                        showToast('已更新楼层记录', 'success');
                        refreshCurrentChatEntries({ rerenderBody: false });
                        renderReaderMetaLabel(getCurrentEntry());
                        renderReaderSourceLabel(getCurrentEntry());
                        renderReaderRefsLabel(getCurrentEntry());
                        return;
                    }
                    const node = historyNode(entry.mesId, entry.genName, entry.outer);
                    if (!writeVersionMetaOnNode(node, version.id, nextMeta)) {
                        showToast('写入失败：版本不存在', 'error');
                        return;
                    }
                    if (!await persistHistory()) return;
                    dlg.close();
                    showToast('已更新楼层记录', 'success');
                    refreshHistoryEntries();
                },
            },
        ],
    });

    const anchorEl = dlg.dialogElement?.querySelector('#dlg-meta-anchor');
    const customInput = dlg.dialogElement?.querySelector('#dlg-meta-custom');
    anchorEl?.addEventListener('change', () => {
        if (customInput) customInput.disabled = anchorEl.value !== 'custom';
    });
}

/**
 * 头部「⋯ → 指向」：手动补录/修改当前版本引用的番外（meta.refs）。
 * 只做记录，不改变 {{ccore_msg_gen}} 的取数行为；保留 promptIds / 楼层记录等既有字段。
 * 当前聊天写内存存储，历史聊天写回聊天文件；旧版本没记录时也能补。
 */
function openVersionRefsEdit() {
    if (!requireCurrentChat()) return;
    const t = writableTarget();
    if (!t) return;
    const { entry, version } = t;
    const meta = (version.meta && typeof version.meta === 'object') ? version.meta : {};
    const existing = Array.isArray(meta.refs) ? meta.refs : [];
    const versionNo = entry.versions.findIndex(v => v.id === version.id) + 1;
    const gens = configManager.getGenerators(true).filter(g => g?.name && !isSpecialGenerator(g.name));

    const dlg = new IframeDialog(doc);

    const genOptions = (selected) => gens
        .map(g => `<option value="${escapeHtml(g.name)}" ${g.name === selected ? 'selected' : ''}>${escapeHtml(g.displayName || g.name)}</option>`)
        .join('');

    /** 取某楼层当前正文分支（外层 swipe） */
    const currentOuterOf = (mesId) => {
        const msg = isCurrentChat ? chat?.[mesId] : historyMessages?.[mesId];
        return Number(msg?.swipe_id ?? 0);
    };

    /** 读取指定分支的版本 id（升序）与激活 id；该分支不存在返回 null */
    const branchInfo = (mesId, genName, outer) => {
        const msg = isCurrentChat ? chat?.[mesId] : historyMessages?.[mesId];
        const bag = (isCurrentChat && externalChatStore.isFloorExternal(mesId))
            ? externalChatStore.getFloorGenerators(mesId)
            : msg?.ccore?.generators;
        const node = bag?.[genName]?.[String(outer)];
        const versions = node?.swipes;
        if (!versions || typeof versions !== 'object') return null;
        const ids = Object.keys(versions)
            .map(Number)
            .filter(Number.isFinite)
            .sort((a, b) => a - b)
            .filter(id => !!extractVersionText(versions[String(id)]));
        if (ids.length === 0) return null;
        const activeId = ids.includes(Number(node.swipe_id)) ? Number(node.swipe_id) : ids[ids.length - 1];
        return { ids, activeId };
    };

    /** 版本下拉：指定楼层 + 指定外层 swipe 分支的所有版本（空值=激活版本） */
    const verOptions = (genName, mesId, outer, selectedId) => {
        const info = branchInfo(mesId, genName, outer);
        if (!info) return '<option value="">（此分支无版本）</option>';
        const opts = info.ids.map((id, i) => {
            const sel = selectedId !== undefined && selectedId !== null && String(selectedId) === String(id) ? ' selected' : '';
            const cur = id === info.activeId ? '（当前）' : '';
            return `<option value="${escapeHtml(String(id))}"${sel}>第 ${i + 1} 版${cur}</option>`;
        }).join('');
        return `<option value=""${selectedId === undefined || selectedId === null ? ' selected' : ''}>激活版本</option>${opts}`;
    };

    /** 行 HTML：生成内容 + 楼层 + 正文 swipe（按消息那边的习惯，从 1 开始显示） + 版本下拉 + 移除 */
    const rowHtml = (ref) => {
        const genName = ref?.generatorName || gens[0]?.name || '';
        const mesId = Number.isFinite(Number(ref?.mesId)) ? Number(ref.mesId) : entry.mesId;
        const outer = Number.isFinite(Number(ref?.outerSwipeId)) ? Number(ref.outerSwipeId) : currentOuterOf(mesId);
        return `
            <div class="extras-ref-row">
                <select class="extras-ref-gen">${genOptions(genName)}</select>
                <input type="number" class="extras-ref-mesid" min="0" step="1" title="楼层" value="${mesId}">
                <input type="number" class="extras-ref-outer" min="1" step="1" title="正文 swipe（从 1 开始，与消息右上角显示一致）" value="${outer + 1}">
                <select class="extras-ref-ver">${verOptions(genName, mesId, outer, ref?.versionId ?? null)}</select>
                <button type="button" class="btn-secondary extras-ref-del" title="移除这条指向">✕</button>
            </div>`;
    };

    dlg.open({
        title: '补录版本指向',
        content: `
            <div class="extras-meta-dialog">
                <div class="extras-src-hint">楼层 #${entry.mesId} · ${escapeHtml(entry.displayName)} · 第 ${versionNo} 版</div>
                <div id="dlg-refs-list"></div>
                <div>
                    <button type="button" class="btn-secondary" id="dlg-refs-add">+ 添加指向</button>
                </div>
                <div class="extras-src-hint">楼层默认当前版所在层；正文 swipe 从 1 开始（与消息那边一致），默认当前分支；版本下拉的「激活版本」= 该分支当前激活版本。指向只做记录，不影响取数（取数仍由 {{ccore_msg_gen}} 决定）。</div>
            </div>`,
        buttons: [
            { text: '取消', className: 'btn-secondary', onClick: () => dlg.close() },
            {
                text: '应用',
                className: 'btn-primary',
                onClick: async () => {
                    const rows = [...(dlg.dialogElement?.querySelectorAll('#dlg-refs-list .extras-ref-row') || [])];
                    const refs = [];
                    for (const row of rows) {
                        const genName = row.querySelector('.extras-ref-gen')?.value || '';
                        if (!genName) continue;
                        const mesIdRaw = row.querySelector('.extras-ref-mesid')?.value ?? '';
                        const mesIdNum = Number(mesIdRaw);
                        if (mesIdRaw === '' || !Number.isFinite(mesIdNum) || mesIdNum < 0) {
                            showToast('请填写有效的楼层', 'warning');
                            return;
                        }
                        const mesId = Math.trunc(mesIdNum);
                        const outerRaw = row.querySelector('.extras-ref-outer')?.value ?? '';
                        const outerNum = Number(outerRaw);
                        if (outerRaw === '' || !Number.isFinite(outerNum) || outerNum < 1) {
                            showToast('正文 swipe 需从 1 开始填写', 'warning');
                            return;
                        }
                        const outer = Math.trunc(outerNum) - 1;
                        const info = branchInfo(mesId, genName, outer);
                        const verVal = row.querySelector('.extras-ref-ver')?.value || '';
                        let versionId;
                        if (verVal === '') {
                            versionId = info?.activeId;
                            if (versionId === undefined) {
                                showToast(`「${genName}」在楼层 #${mesId} 分支 ${outer} 没有版本`, 'warning');
                                return;
                            }
                        } else {
                            versionId = info?.ids.find(id => String(id) === String(verVal));
                            if (versionId === undefined) {
                                showToast(`「${genName}」在楼层 #${mesId} 分支 ${outer} 的所选版本已不存在`, 'warning');
                                return;
                            }
                        }
                        if (!refs.some(r => r.generatorName === genName && r.mesId === mesId
                            && Number(r.outerSwipeId) === outer && String(r.versionId) === String(versionId))) {
                            const idx = info?.ids.findIndex(id => String(id) === String(versionId)) ?? -1;
                            refs.push({
                                generatorName: genName,
                                mesId,
                                outerSwipeId: outer,
                                versionId,
                                ...(idx >= 0 ? { versionIndex: idx + 1 } : {}),
                            });
                        }
                    }

                    // 保留 promptIds / 楼层记录等既有字段，只替换 refs
                    const nextMeta = { ...meta };
                    delete nextMeta.refs;
                    if (refs.length > 0) nextMeta.refs = refs;

                    if (isCurrentChat) {
                        const ok = writeGeneratorMeta(entry.mesId, entry.genName, entry.outer, version.id, nextMeta);
                        if (!ok) {
                            showToast('写入失败：版本不存在', 'error');
                            return;
                        }
                        dlg.close();
                        showToast(refs.length > 0 ? '已更新版本指向' : '已清除版本指向', 'success');
                        refreshCurrentChatEntries({ rerenderBody: false });
                        renderReaderSourceLabel(getCurrentEntry());
                        renderReaderRefsLabel(getCurrentEntry());
                        return;
                    }
                    const node = historyNode(entry.mesId, entry.genName, entry.outer);
                    if (!writeVersionMetaOnNode(node, version.id, nextMeta)) {
                        showToast('写入失败：版本不存在', 'error');
                        return;
                    }
                    if (!await persistHistory()) return;
                    dlg.close();
                    showToast(refs.length > 0 ? '已更新版本指向' : '已清除版本指向', 'success');
                    refreshHistoryEntries();
                },
            },
        ],
    });

    const listEl = dlg.dialogElement?.querySelector('#dlg-refs-list');
    const bindRow = (row) => {
        row.querySelector('.extras-ref-del')?.addEventListener('click', () => row.remove());
        // 切换生成内容 / 楼层 / 外层 swipe → 版本下拉换成对应分支的版本
        const syncVer = () => {
            const verEl = row.querySelector('.extras-ref-ver');
            const genName = row.querySelector('.extras-ref-gen')?.value || '';
            const n = Number(row.querySelector('.extras-ref-mesid')?.value);
            const o = Number(row.querySelector('.extras-ref-outer')?.value);
            if (!verEl) return;
            const mesId = Number.isFinite(n) ? Math.trunc(n) : entry.mesId;
            // 输入框从 1 开始显示，转回存储用的 0 基
            const outer = Number.isFinite(o) && o >= 1 ? Math.trunc(o) - 1 : currentOuterOf(mesId);
            verEl.innerHTML = verOptions(genName, mesId, outer, null);
        };
        row.querySelector('.extras-ref-gen')?.addEventListener('change', syncVer);
        row.querySelector('.extras-ref-mesid')?.addEventListener('change', syncVer);
        row.querySelector('.extras-ref-outer')?.addEventListener('change', syncVer);
    };
    if (listEl) {
        listEl.innerHTML = existing.map(rowHtml).join('');
        listEl.querySelectorAll('.extras-ref-row').forEach(bindRow);
    }
    dlg.dialogElement?.querySelector('#dlg-refs-add')?.addEventListener('click', () => {
        if (!listEl) return;
        const wrap = doc.createElement('div');
        wrap.innerHTML = rowHtml(null);
        const row = wrap.firstElementChild;
        bindRow(row);
        listEl.appendChild(row);
    });
}

/* =====================================================
 * 过滤正则测试（与生成内容总览面板同一套流程）
 * ===================================================== */

/**
 * 显示/隐藏过滤测试区。打开时用当前版本原文填充测试文本，
 * 并把当前 generator 的第一条过滤配置带出来，方便直接改。
 */
function setFilterTestVisible(visible) {
    if (!doc) return;
    filterTestOpen = !!visible;
    const box = doc.getElementById('extras-filter-test');
    const btn = doc.getElementById('extras-filter-test-btn');
    if (box) box.hidden = !filterTestOpen;
    if (btn) btn.classList.toggle('active', filterTestOpen);
    if (!filterTestOpen) return;

    const entry = getCurrentEntry();
    const version = entry ? entry.versions[entry.index] : null;
    const textEl = doc.getElementById('extras-ft-text');
    if (textEl && version) textEl.value = version.text;

    const first = getFiltersFor(entry?.genName, entry?.filters)[0];
    const patternEl = doc.getElementById('extras-ft-pattern');
    const flagsEl = doc.getElementById('extras-ft-flags');
    const replEl = doc.getElementById('extras-ft-replacement');
    if (first && patternEl && !patternEl.value.trim()) {
        patternEl.value = first.pattern || '';
        if (flagsEl) flagsEl.value = first.flags || '';
        if (replEl) replEl.value = first.replacement || '';
    }

    resetFilterTestResult();
}

/** 清空测试结果，提示等待手动执行 */
function resetFilterTestResult() {
    if (!doc) return;
    const resultEl = doc.getElementById('extras-ft-result');
    const hintEl = doc.getElementById('extras-ft-hint');
    if (resultEl) resultEl.textContent = '';
    if (hintEl) hintEl.textContent = `${getFilterTestPrefix()} · 点击「测试」运行`;
}

/** 测试区提示前缀（当前 generator + 过滤条数） */
function getFilterTestPrefix() {
    const entry = getCurrentEntry();
    const configCount = getFiltersFor(entry?.genName, entry?.filters).length;
    // 找不到同名配置时明确提示，便于发现「存储 key 与配置 name 不一致」
    const missing = entry && !resolveGeneratorConfig(entry.genName);
    return entry
        ? `当前 generator「${entry.genName}」配置 ${configCount} 条过滤${missing ? '（配置里没有同名项）' : ''}`
        : `当前 generator 配置 ${configCount} 条过滤`;
}

/** 统计命中次数（非全局时临时补 g，只用于统计，不影响替换语义） */
function countMatches(text, re) {
    if (!text) return 0;
    const countFlags = re.flags.includes('g') ? re.flags : re.flags + 'g';
    return (text.match(new RegExp(re.source, countFlags)) || []).length;
}

/**
 * 按当前输入跑一次过滤并展示结果（只读预览，不改动原文）。
 * 勾选「按正式流程」时与阅读区一致：先识别整页 HTML，
 * doc 段原样保留，只过滤文档前后的文字。
 */
function runFilterTest() {
    if (!doc) return;

    const pattern = doc.getElementById('extras-ft-pattern')?.value || '';
    const flags = doc.getElementById('extras-ft-flags')?.value || '';
    const replacement = doc.getElementById('extras-ft-replacement')?.value || '';
    const text = doc.getElementById('extras-ft-text')?.value || '';
    const pipeline = doc.getElementById('extras-ft-pipeline')?.checked !== false;
    const resultEl = doc.getElementById('extras-ft-result');
    const hintEl = doc.getElementById('extras-ft-hint');
    if (!resultEl) return;

    const prefix = getFilterTestPrefix();

    if (!pattern.trim()) {
        resultEl.textContent = '';
        if (hintEl) hintEl.textContent = prefix;
        return;
    }

    let re;
    try {
        re = toRegExp(pattern, flags);
    } catch (e) {
        resultEl.textContent = `正则无效：${e.message}`;
        if (hintEl) hintEl.textContent = prefix;
        return;
    }
    if (!re) return;

    const filter = { pattern, flags, replacement };
    const started = performance.now();
    let branch = '';
    let count = 0;
    let result = '';

    try {
        if (pipeline) {
            const split = splitHtmlDocument(text);
            if (split) {
                branch = `识别为整页 HTML（before ${split.before.length} / doc ${split.doc.length} / after ${split.after.length}），doc 不过滤`;
                count = countMatches(split.before, re) + countMatches(split.after, re);
                result = applyFilters(split.before, [filter]) + split.doc + applyFilters(split.after, [filter]);
            } else {
                branch = '未识别为整页 HTML，整段过滤';
                count = countMatches(text, re);
                result = applyFilters(text, [filter]);
            }
        } else {
            branch = '不识别 HTML，整段过滤';
            count = countMatches(text, re);
            result = applyFilters(text, [filter]);
        }
    } catch (e) {
        resultEl.textContent = `测试失败：${e.message}`;
        return;
    }

    const cost = performance.now() - started;
    const truncated = result.length > FILTER_TEST_PREVIEW_LIMIT;
    resultEl.textContent = truncated
        ? `${result.slice(0, FILTER_TEST_PREVIEW_LIMIT)}\n…（预览已截断，完整输出 ${result.length} 字符）`
        : result;
    if (hintEl) {
        hintEl.textContent = `${prefix} · ${branch} · 命中 ${count} 处 · 耗时 ${cost.toFixed(1)}ms`;
    }
}

function switchVersion(delta) {
    const entry = getCurrentEntry();
    if (!entry) return;
    stopExtraVoiceSequence();
    const next = entry.index + delta;
    if (next < 0 || next >= entry.versions.length) return;
    saveScrollPos();
    entry.index = next;
    renderReader(entry);
}

/**
 * 新增版本（草稿态）：先进入空编辑器，点「保存」才真正追加到楼层；
 * 取消则什么都不写入（避免只点一下就多出一个空版本）。
 */
function startNewVersionDraft() {
    if (!requireCurrentChat()) return;
    const entry = getCurrentEntry();
    if (!entry || !bodyEl) return;
    const { mesId, genName, outer } = entry;
    saveScrollPos();
    isEditing = true;
    bodyEl.classList.add('extras-editing');
    bodyEl.innerHTML = '<textarea class="extras-edit-text" spellcheck="false"></textarea>'
        + '<div class="extras-edit-actions">'
        + '<button type="button" class="btn-secondary" data-act="cancel">取消</button>'
        + '<button type="button" class="btn-primary" data-act="save">保存</button>'
        + '</div>';
    const ta = bodyEl.querySelector('.extras-edit-text');
    if (!ta) return;
    ta.focus();

    bodyEl.querySelector('[data-act="save"]')?.addEventListener('click', () => {
        const newId = appendGeneratorContent(mesId, genName, outer, ta.value);
        if (newId < 0) {
            showToast('新增版本失败', 'error');
            return;
        }
        isEditing = false;
        refreshCurrentChatEntries({ rerenderBody: false });
        const target = entries.find((e) => e.key === `${mesId}::${genName}`);
        if (target) {
            const idx = target.versions.findIndex((v) => v.id === newId);
            selectEntry(target.key, idx >= 0 ? idx : target.versions.length - 1);
        }
        showToast('已新增版本', 'success');
    });

    bodyEl.querySelector('[data-act="cancel"]')?.addEventListener('click', () => {
        isEditing = false;
        bodyEl.classList.remove('extras-editing');
        const cur = getCurrentEntry();
        if (cur) renderReader(cur);
    });
}

/** 存储 key 在配置里找不到同名项时，允许把历史数据迁移到某个已配置的 generator（仅当前聊天） */
function renderRemapBar(entry) {
    if (!remapBarEl || !remapSelectEl || !remapLabelEl) return;
    if (!isCurrentChat || !entry || resolveGeneratorConfig(entry.genName)) {
        remapBarEl.hidden = true;
        return;
    }
    remapBarEl.hidden = false;
    remapLabelEl.textContent = `未匹配配置：${entry.genName} →`;
    remapSelectEl.innerHTML = '';
    for (const g of configManager.getGenerators(true)) {
        if (g.name === entry.genName) continue;
        const opt = doc.createElement('option');
        opt.value = g.name;
        opt.textContent = `${g.displayName || g.name}（${g.name}）`;
        remapSelectEl.appendChild(opt);
    }
    remapSelectEl.dataset.from = entry.genName;
    remapSelectEl.dataset.mesId = String(entry.mesId);
}

async function doRemap() {
    if (!requireCurrentChat()) return;
    const from = remapSelectEl?.dataset.from;
    const to = remapSelectEl?.value;
    const mesId = Number(remapSelectEl?.dataset.mesId);
    if (!from || !to) {
        showToast('没有可映射的目标 generator', 'error');
        return;
    }
    const confirmed = await confirmWithDialog(doc, {
        title: '重新映射',
        message: `把「${from}」在全部楼层的生成内容迁移到「${to}」？`,
        hint: '目标已有数据时会合并，不覆盖已有内容。',
        confirmText: '迁移',
    });
    if (!confirmed) {
        return;
    }
    try {
        const { floors, merged } = renameGeneratorKey(from, to);
        entries = collectEntries(Array.isArray(chat) ? chat : []);
        selectedKey = Number.isFinite(mesId) ? `${mesId}::${to}` : null;
        renderToc();
        const target = entries.find((e) => e.key === selectedKey) || entries[0];
        if (target) {
            selectEntry(target.key);
        } else {
            if (headEl) headEl.hidden = true;
            showEmpty('该聊天还没有生成内容');
        }
        showToast(`已迁移 ${floors} 个楼层${merged ? `（其中 ${merged} 个合并）` : ''}`, 'success');
    } catch (e) {
        errorLog(LOG_TAG, '重新映射失败:', e);
        showToast(`重新映射失败：${e.message}`, 'error');
    }
}

/**
 * 续写当前版本：与消息底部 Cc 菜单的「继续」同一逻辑（以该版本已存文本为前缀续写，结果覆盖回该版本）。
 */
async function onContinueClick() {
    if (!isCurrentChat) return;
    if (isEditing) {
        showToast.info('请先完成或取消当前编辑');
        return;
    }
    const entry = getCurrentEntry();
    const version = entry?.versions?.[entry.index];
    if (!entry || !version) return;
    const prefix = String(version.text || '');
    if (!prefix.trim()) {
        showToast.info('该版本内容为空，无法续写');
        return;
    }
    try {
        // 立即反馈（续写走 setTimeout 异步发起，番外页本身没有明显的生成中状态）
        showToast.info(`正在续写 ${entry.displayName}`);
        await continueGeneratorContent(entry.mesId, entry.genName, prefix, version.id);
    } catch (err) {
        errorLog(LOG_TAG, '番外续写失败:', err);
    }
}

/**
 * 弹窗生成：与消息底部 Cc 菜单的「弹窗生成」完全同一逻辑。
 * 打开提示词编辑弹窗 → 确认后生成 → 结果按常规流程写入该楼层生成内容（追加新版本），
 * 番外通过 FLOOR_MODULES_UPDATED_EVENT 自动刷新。
 */
async function onGenerateClick() {
    if (!isCurrentChat) return;
    const entry = getCurrentEntry();
    if (!entry || !Number.isFinite(entry.mesId)) return;
    try {
        // 带上当前阅读的版本：{{ccore_msg_gen}} 宏按该版本取值，而非激活版本
        await generateWithPromptDialog(entry.mesId, entry.genName, {
            sourceInnerSwipeId: entry.versions[entry.index]?.id,
            notify: true,
            // 番外在 iframe 内：弹窗跟随阅读器样式（Cc 内仍用 ST 原生 Popup）
            hostDoc: doc,
        });
    } catch (err) {
        errorLog(LOG_TAG, '番外弹窗生成失败:', err);
    }
}

/* =====================================================
 * 番外配图操作（AI 规划 / 新增槽位 / 方案与标签管理）
 * ===================================================== */

function stepActiveExtraImagePlanVersion(delta) {
    if (!requireCurrentChat()) return;
    const t = writableTarget();
    if (!t) return;
    const { entry, version } = t;
    const active = getExtraActiveImagePlan(entry.mesId, entry.genName, entry.outer, version.id);
    const ids = Array.isArray(active?.planIds) ? active.planIds : [];
    if (ids.length <= 1) return;
    const curIdx = Math.max(0, ids.indexOf(active.planSwipeId));
    const nextId = ids[(curIdx + delta + ids.length) % ids.length];
    setActiveExtraImagePlanSwipe(entry.mesId, entry.genName, entry.outer, version.id, nextId);
    rerenderActiveExtraReader();
}

async function openExtraImagePlanDialog() {
    if (!requireCurrentChat()) return;
    const t = writableTarget();
    if (!t) return;
    const { entry, version } = t;

    if (!String(version.text || '').trim()) {
        showToast('当前番外版本正文为空，无法规划配图', 'warning');
        return;
    }

    try {
        await generateWithPromptDialog(entry.mesId, IMAGE_GEN_NAME, {
            notify: true,
            // 番外在 iframe 内：弹窗跟随阅读器样式，与「生成」同一路径与弹窗
            hostDoc: doc,
            extraImageTarget: {
                mesId: entry.mesId,
                outerSwipeId: entry.outer,
                genName: entry.genName,
                extraVersionId: version.id,
                sourceText: version.text,
                displayName: entry.displayName,
            },
        });
    } catch (err) {
        errorLog(LOG_TAG, '番外 AI 配图规划失败:', err);
    }
}

function stepActiveExtraVoicePlanVersion(delta) {
    if (!requireCurrentChat()) return;
    const t = writableTarget();
    if (!t) return;
    const { entry, version } = t;
    const active = getExtraActiveVoicePlan(entry.mesId, entry.genName, entry.outer, version.id);
    const ids = Array.isArray(active?.planIds) ? active.planIds : [];
    if (ids.length <= 1) return;
    const curIdx = Math.max(0, ids.indexOf(active.planSwipeId));
    const nextId = ids[(curIdx + delta + ids.length) % ids.length];
    stopExtraVoiceSequence();
    setActiveExtraVoicePlanSwipe(entry.mesId, entry.genName, entry.outer, version.id, nextId);
    rerenderActiveExtraReader();
}

async function openExtraVoicePlanDialog() {
    if (!requireCurrentChat()) return;
    const t = writableTarget();
    if (!t) return;
    const { entry, version } = t;
    if (!String(version.text || '').trim()) {
        showToast(doc, '当前番外版本正文为空，无法规划配音', 'warning');
        return;
    }
    try {
        await generateWithPromptDialog(entry.mesId, VOICE_GEN_NAME, {
            notify: true,
            hostDoc: doc,
            extraVoiceTarget: {
                mesId: entry.mesId,
                outerSwipeId: entry.outer,
                genName: entry.genName,
                extraVersionId: version.id,
                sourceText: version.text,
                displayName: entry.displayName,
            },
        });
    } catch (err) {
        errorLog(LOG_TAG, '番外配音规划失败:', err);
    }
}

function openExtraVoiceManageDialog() {
    if (!requireCurrentChat()) return;
    const t = writableTarget();
    if (!t) return;
    const { entry, version } = t;

    let active = getExtraActiveVoicePlan(entry.mesId, entry.genName, entry.outer, version.id);
    const dlg = new IframeDialog(doc);

    const buildPlanOptions = (curActive) => {
        const ids = Array.isArray(curActive?.planIds) ? curActive.planIds : [];
        if (ids.length === 0) return '<option value="">（尚无方案，保存下方标签将自动新建）</option>';
        return ids.map((id, idx) => `<option value="${id}" ${id === curActive.planSwipeId ? 'selected' : ''}>方案 ${idx + 1}/${ids.length}</option>`).join('');
    };

    const parseRawPreview = (rawText) => {
        const trimmed = String(rawText || '').trim();
        if (!trimmed) return { ok: true, count: 0, text: '标签为空（可点击「+ 新增槽位」直接添加，或粘贴 <ccore_voice> 标签）' };
        const tl = resolveEffectiveVoiceTargetLanguage(
            configManager.getVoiceConfig(),
            voiceProfileStore.getCurrentBindingContext()?.cardKey,
        );
        const defaultLang = tl === 'same' ? 'auto' : tl;
        const paragraphs = splitPlainTextToParagraphs(version.text);
        const parsed = parseVoicePlanText(trimmed, {
            paragraphs,
            defaultLang,
            resolveVoiceRef: (name) => voiceProfileStore.resolveVoiceRef(name),
        });
        if (!Array.isArray(parsed?.slots) || parsed.slots.length === 0) {
            return { ok: false, count: 0, text: `解析失败：${parsed?.errors?.[0] || '未识别到有效的 <ccore_voice> 标签'}` };
        }
        const warnPart = parsed.errors?.length ? ` · 提示：${parsed.errors[0]}` : '';
        return { ok: true, count: parsed.slots.length, text: `已识别 ${parsed.slots.length} 个配音槽位${warnPart}`, parsed };
    };

    dlg.open({
        title: '配音编辑',
        content: `
            <div class="ccore-extra-plan-editor">
                <div class="ccore-extra-plan-bar">
                    <button type="button" class="btn-secondary" id="dlg-evp-prev" title="上一个方案">‹</button>
                    <select id="dlg-evp-ver">${buildPlanOptions(active)}</select>
                    <button type="button" class="btn-secondary" id="dlg-evp-next" title="下一个方案">›</button>
                    <button type="button" class="btn-secondary" id="dlg-evp-new">+ 新建方案</button>
                    <button type="button" class="btn-secondary" id="dlg-evp-merge" title="将另一个版本的配音槽位合并到当前方案" disabled>合并方案</button>
                    <button type="button" class="btn-secondary" id="dlg-evp-del" ${active ? '' : 'disabled'}>删除方案</button>
                </div>
                <div class="ccore-extra-plan-slots" id="dlg-evp-slots"></div>
                <textarea id="dlg-evp-raw" class="ccore-extra-plan-raw" rows="10" spellcheck="false" placeholder="在此编写 <ccore_voice> 标签，保存后解析更新槽位">${escapeHtml(active?.plan?.text || '')}</textarea>
                <div id="dlg-evp-msg" class="ccore-extra-plan-status"></div>
            </div>`,
        buttons: [
            { text: '取消', className: 'btn-secondary', onClick: () => dlg.close() },
            {
                text: '解析并保存',
                className: 'btn-primary',
                onClick: () => {
                    const ta = dlg.dialogElement?.querySelector('#dlg-evp-raw');
                    const msgEl = dlg.dialogElement?.querySelector('#dlg-evp-msg');
                    const rawText = String(ta?.value || '').trim();
                    if (!rawText) {
                        if (msgEl) {
                            msgEl.textContent = '标签内容为空，如要清空请点击「删除方案」';
                            msgEl.classList.add('is-error');
                        }
                        return;
                    }
                    const check = parseRawPreview(rawText);
                    if (!check.ok || !check.parsed) {
                        if (msgEl) {
                            msgEl.textContent = check.text;
                            msgEl.classList.add('is-error');
                        }
                        return;
                    }
                    const prevSlots = Array.isArray(active?.plan?.slots) ? active.plan.slots : [];
                    const mergedSlots = preserveAudiosOnEditedSlots(check.parsed.slots, prevSlots, {
                        explicitSlotIds: check.parsed.explicitSlotIds,
                    });
                    const nextPlan = {
                        text: rawText,
                        source: active?.plan?.source || 'manual',
                        createdAt: active?.plan?.createdAt || Date.now(),
                        slots: mergedSlots,
                    };
                    const ok = (active && Number.isFinite(active.planSwipeId))
                        ? writeExtraVoicePlanVersion(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId, nextPlan)
                        : saveExtraVoicePlan(entry.mesId, entry.genName, entry.outer, version.id, nextPlan, { mode: 'append' }) >= 0;
                    if (!ok) {
                        showToast(doc, '保存番外配音方案失败', 'error');
                        return;
                    }
                    dlg.close();
                    showToast(doc, `已保存 ${mergedSlots.length} 个配音槽位`, 'success');
                    rerenderActiveExtraReader();
                },
            },
        ],
    });
    dlg.dialogElement?.classList.add('ccore-extra-plan-dlg');

    const prevBtn = dlg.dialogElement?.querySelector('#dlg-evp-prev');
    const nextBtn = dlg.dialogElement?.querySelector('#dlg-evp-next');
    const verSel = dlg.dialogElement?.querySelector('#dlg-evp-ver');
    const newBtn = dlg.dialogElement?.querySelector('#dlg-evp-new');
    const mergeBtn = dlg.dialogElement?.querySelector('#dlg-evp-merge');
    const delBtn = dlg.dialogElement?.querySelector('#dlg-evp-del');
    const slotsWrap = dlg.dialogElement?.querySelector('#dlg-evp-slots');
    const rawTa = dlg.dialogElement?.querySelector('#dlg-evp-raw');
    const msgEl = dlg.dialogElement?.querySelector('#dlg-evp-msg');

    const updateStatus = () => {
        if (!msgEl || !rawTa) return;
        const res = parseRawPreview(rawTa.value);
        msgEl.textContent = res.text;
        msgEl.classList.toggle('is-error', !res.ok);
    };

    const renderSlots = () => {
        if (!slotsWrap) return;
        slotsWrap.innerHTML = '';
        const slots = Array.isArray(active?.plan?.slots) ? active.plan.slots : [];
        const label = doc.createElement('span');
        label.className = 'ccore-extra-plan-slots-label';
        label.textContent = `槽位 (${slots.length})`;
        slotsWrap.appendChild(label);

        slots.forEach((s) => {
            const chip = doc.createElement('button');
            chip.type = 'button';
            chip.className = 'ccore-extra-plan-chip';
            const audCnt = Array.isArray(s.audios) ? s.audios.length : 0;
            chip.textContent = `${s.slotId}${audCnt > 0 ? ` (${audCnt}音)` : ''} ✎`;
            chip.title = s.utterance?.text || `编辑槽位 ${s.slotId}`;
            chip.addEventListener('click', () => {
                if (!active || !Number.isFinite(active.planSwipeId)) return;
                openVoiceSlotEditor({
                    mesId: entry.mesId,
                    outerSwipeId: entry.outer,
                    planSwipeId: active.planSwipeId,
                    slotId: s.slotId,
                    hostDoc: doc,
                    extraTarget: {
                        genName: entry.genName,
                        extraVersionId: version.id,
                        sourceText: version.text,
                        onChanged: () => {
                            refreshDlg();
                            rerenderActiveExtraReader();
                        },
                    },
                });
            });
            slotsWrap.appendChild(chip);
        });

        const addBtn = doc.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'btn-secondary';
        addBtn.style.cssText = 'padding:3px 9px;font-size:12px;';
        addBtn.textContent = '+ 新增槽位';
        addBtn.addEventListener('click', () => {
            const added = addSlotToExtraVoicePlan(entry.mesId, entry.genName, entry.outer, version.id, {});
            if (!added?.slot) {
                showToast(doc, '新增番外配音槽位失败', 'error');
                return;
            }
            refreshDlg();
            rerenderActiveExtraReader();
            openVoiceSlotEditor({
                mesId: entry.mesId,
                outerSwipeId: entry.outer,
                planSwipeId: added.planSwipeId,
                slotId: added.slot.slotId,
                hostDoc: doc,
                extraTarget: {
                    genName: entry.genName,
                    extraVersionId: version.id,
                    sourceText: version.text,
                    onChanged: () => {
                        refreshDlg();
                        rerenderActiveExtraReader();
                    },
                },
            });
        });
        slotsWrap.appendChild(addBtn);
    };

    const refreshDlg = () => {
        active = getExtraActiveVoicePlan(entry.mesId, entry.genName, entry.outer, version.id);
        const ids = Array.isArray(active?.planIds) ? active.planIds : [];
        if (verSel) verSel.innerHTML = buildPlanOptions(active);
        if (prevBtn) prevBtn.disabled = ids.length <= 1;
        if (nextBtn) nextBtn.disabled = ids.length <= 1;
        if (mergeBtn) mergeBtn.disabled = ids.length < 2;
        if (delBtn) delBtn.disabled = !active;
        if (rawTa) rawTa.value = active?.plan?.text || '';
        renderSlots();
        updateStatus();
    };

    prevBtn?.addEventListener('click', () => { stepActiveExtraVoicePlanVersion(-1); refreshDlg(); });
    nextBtn?.addEventListener('click', () => { stepActiveExtraVoicePlanVersion(1); refreshDlg(); });
    verSel?.addEventListener('change', () => {
        const nextId = Number(verSel.value);
        if (Number.isFinite(nextId)) {
            setActiveExtraVoicePlanSwipe(entry.mesId, entry.genName, entry.outer, version.id, nextId);
            refreshDlg();
            rerenderActiveExtraReader();
        }
    });
    newBtn?.addEventListener('click', () => {
        const newPlan = { text: '', source: 'manual', createdAt: Date.now(), slots: [] };
        saveExtraVoicePlan(entry.mesId, entry.genName, entry.outer, version.id, newPlan, { mode: 'append' });
        refreshDlg();
        rerenderActiveExtraReader();
    });
    mergeBtn?.addEventListener('click', () => {
        if (!active || !Number.isFinite(active.planSwipeId)) return;
        const ids = Array.isArray(active?.planIds) ? active.planIds : [];
        const otherEntries = ids
            .map((sid, idx) => ({ sid, idx, plan: readExtraVoicePlanVersion(entry.mesId, entry.genName, entry.outer, version.id, sid) }))
            .filter(item => item.sid !== active.planSwipeId && item.plan);
        if (otherEntries.length === 0) return;

        const curIdx = Math.max(0, ids.indexOf(active.planSwipeId));
        const targetLabel = `方案 ${curIdx + 1}/${ids.length}`;
        const curPlanNow = readExtraVoicePlanVersion(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId);
        const curSlotCnt = Array.isArray(curPlanNow?.slots) ? curPlanNow.slots.length : 0;
        const curAudCnt = (curPlanNow?.slots || []).reduce((sum, s) => sum + (Array.isArray(s?.audios) ? s.audios.length : 0), 0);

        const optsHtml = otherEntries.map((item) => {
            const cnt = Array.isArray(item.plan.slots) ? item.plan.slots.length : 0;
            const audCnt = (item.plan.slots || []).reduce((sum, s) => sum + (Array.isArray(s?.audios) ? s.audios.length : 0), 0);
            const label = `方案 ${item.idx + 1}/${ids.length}`;
            return `<option value="${item.sid}" data-ver-label="${label}">${label}（${cnt} 个槽位，${audCnt} 条音）</option>`;
        }).join('');

        const mergeDlg = new IframeDialog(doc);
        mergeDlg.open({
            title: '合并配音方案',
            content: `
                <div style="display:flex;flex-direction:column;gap:8px;font-size:13px;">
                    <div style="padding:6px 8px;border-radius:6px;border:1px solid var(--border-color);background:var(--bg-panel,rgba(128,128,128,0.08));font-size:12px;">保留当前方案：${targetLabel}（${curSlotCnt} 个槽位，${curAudCnt} 条音）</div>
                    <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
                        <span>选择要并入的源方案：</span>
                        <select id="dlg-evp-merge-src" style="width:100%;padding:5px 8px;border-radius:6px;border:1px solid var(--border-color);background:var(--bg-input);color:var(--text-input);">${optsHtml}</select>
                    </label>
                    <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
                        <span>合并方式：</span>
                        <select id="dlg-evp-merge-mode" style="width:100%;padding:5px 8px;border-radius:6px;border:1px solid var(--border-color);background:var(--bg-input);color:var(--text-input);">
                            <option value="append">追加不重复槽位：保留「${targetLabel}」现有槽位与语音，追加源方案新槽位及源语音</option>
                            <option value="replace_by_id">按槽位 ID 覆盖合并：同 ID 槽位用源方案内容更新「${targetLabel}」，保留「${targetLabel}」已合成语音</option>
                        </select>
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
                        <input type="checkbox" id="dlg-evp-merge-del-src" />
                        <span id="dlg-evp-merge-del-text">合并后删除源方案（保留「${targetLabel}」及磁盘音频文件）</span>
                    </label>
                </div>`,
            buttons: [
                { text: '取消', className: 'btn-secondary', onClick: () => mergeDlg.close() },
                {
                    text: '确认合并',
                    className: 'btn-primary',
                    onClick: () => {
                        const srcId = Number(mergeDlg.dialogElement?.querySelector('#dlg-evp-merge-src')?.value);
                        const mergeMode = String(mergeDlg.dialogElement?.querySelector('#dlg-evp-merge-mode')?.value || 'append');
                        const delSrc = Boolean(mergeDlg.dialogElement?.querySelector('#dlg-evp-merge-del-src')?.checked);
                        const targetPlan = readExtraVoicePlanVersion(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId);
                        const sourcePlan = readExtraVoicePlanVersion(entry.mesId, entry.genName, entry.outer, version.id, srcId);
                        if (!targetPlan || !sourcePlan) { mergeDlg.close(); return; }
                        const tl = resolveEffectiveVoiceTargetLanguage(
                            configManager.getVoiceConfig(),
                            voiceProfileStore.getCurrentBindingContext()?.cardKey,
                        );
                        const defaultLang = tl === 'same' ? 'auto' : tl;
                        let mergedPlan = null;
                        let msg = '';
                        if (mergeMode === 'replace_by_id') {
                            const res = mergeVoicePlansBySlotIdCore(targetPlan, sourcePlan, { defaultLang });
                            mergedPlan = res.plan;
                            msg = `已按 ID 合并：更新 ${res.updatedCount} 个、新增 ${res.addedCount} 个槽位`;
                        } else {
                            const res = mergeVoicePlansAppendCore(targetPlan, sourcePlan, { defaultLang, preserveSourceAudios: true });
                            mergedPlan = res.plan;
                            const dupMsg = res.skippedCount > 0 ? `（跳过 ${res.skippedCount} 个重复）` : '';
                            msg = `已追加合并 ${res.addedCount} 个槽位${dupMsg}`;
                        }
                        writeExtraVoicePlanVersion(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId, mergedPlan);
                        if (delSrc) {
                            deleteExtraVoicePlanVersion(entry.mesId, entry.genName, entry.outer, version.id, srcId);
                        }
                        mergeDlg.close();
                        refreshDlg();
                        rerenderActiveExtraReader();
                        showToast(doc, msg, 'success');
                    },
                },
            ],
        });
        const evpSrcSel = mergeDlg.dialogElement?.querySelector('#dlg-evp-merge-src');
        const evpDelText = mergeDlg.dialogElement?.querySelector('#dlg-evp-merge-del-text');
        const syncEvpDelText = () => {
            const srcLabel = evpSrcSel?.selectedOptions?.[0]?.getAttribute('data-ver-label') || '所选源方案';
            if (evpDelText) evpDelText.textContent = `合并后删除源方案「${srcLabel}」（保留「${targetLabel}」及磁盘音频文件）`;
        };
        evpSrcSel?.addEventListener('change', syncEvpDelText);
        syncEvpDelText();
    });
    delBtn?.addEventListener('click', async () => {
        if (!active || !Number.isFinite(active.planSwipeId)) return;
        const ok = await confirmWithDialog(doc, {
            title: '删除配音方案',
            message: '确定删除当前番外配音方案版本吗？',
            confirmText: '删除方案',
        });
        if (!ok) return;
        const oldSlots = Array.isArray(active.plan?.slots) ? active.plan.slots : [];
        await deleteExtraPlanDiskAudios(oldSlots, {
            mesId: entry.mesId,
            outerSwipeId: entry.outer,
            planSwipeId: active.planSwipeId,
            extraGenName: entry.genName,
            extraVersionId: version.id,
        });
        deleteExtraVoicePlanVersion(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId);
        refreshDlg();
        rerenderActiveExtraReader();
    });
    rawTa?.addEventListener('input', updateStatus);

    refreshDlg();
}

async function onExtraGenerateEmptyVoicesClick() {
    if (!requireCurrentChat()) return;
    const t = writableTarget();
    if (!t) return;
    const { entry, version } = t;
    const active = getExtraActiveVoicePlan(entry.mesId, entry.genName, entry.outer, version.id);
    if (!active?.plan?.slots?.length) {
        showToast('当前番外尚无配音方案，请先执行「配音规划」', 'info');
        return;
    }
    if (getExtraVoiceBatchState(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId)?.running) {
        abortExtraVoiceBatch(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId);
        return;
    }
    try {
        await synthesizeEmptyExtraVoiceSlots(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId, { sourceText: version.text });
    } catch (err) {
        errorLog(LOG_TAG, '番外排队配音失败:', err);
    }
}

function onExtraVoiceSequenceClick() {
    if (!requireCurrentChat()) return;
    const t = writableTarget();
    if (!t) return;
    const { entry, version } = t;
    const active = getExtraActiveVoicePlan(entry.mesId, entry.genName, entry.outer, version.id);
    if (!active?.plan?.slots?.length) {
        showToast('当前番外尚无配音方案，请先执行「配音规划」', 'info');
        return;
    }
    if (isExtraVoiceSequencePlaying(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId)) {
        stopExtraVoiceSequence();
        return;
    }
    playExtraVoicePlanSequence(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId, {
        sourceText: version.text,
        viewport: { targetDoc: doc, containerEl: bodyEl },
    });
}

async function onExtraGenerateEmptyImagesClick() {
    if (!requireCurrentChat()) return;
    const t = writableTarget();
    if (!t) return;
    const { entry, version } = t;
    const active = getExtraActiveImagePlan(entry.mesId, entry.genName, entry.outer, version.id);
    if (!active?.plan?.slots?.length) {
        showToast('当前番外尚无配图方案，请先执行「配图规划」', 'info');
        return;
    }
    if (getExtraBatchGenState(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId)?.running) {
        abortExtraBatchGeneration(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId);
        return;
    }
    try {
        await generateEmptyExtraSlots(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId);
    } catch (err) {
        errorLog(LOG_TAG, '番外空槽位批量出图失败:', err);
    }
}

function openExtraImageManageDialog() {
    if (!requireCurrentChat()) return;
    const t = writableTarget();
    if (!t) return;
    const { entry, version } = t;

    ensureInlineImageCss(doc);
    let active = getExtraActiveImagePlan(entry.mesId, entry.genName, entry.outer, version.id);
    const dlg = new IframeDialog(doc);

    const buildPlanOptions = (curActive) => {
        const ids = Array.isArray(curActive?.planIds) ? curActive.planIds : [];
        if (ids.length === 0) return '<option value="">（尚无方案，保存下方标签将自动新建）</option>';
        return ids.map((id, idx) => `<option value="${id}" ${id === curActive.planSwipeId ? 'selected' : ''}>方案 ${idx + 1}/${ids.length}</option>`).join('');
    };

    const parseRawPreview = (rawText) => {
        const trimmed = String(rawText || '').trim();
        if (!trimmed) return { ok: true, count: 0, text: '标签为空（可点击「+ 新增槽位」直接添加，或粘贴 <ccore_image> 标签）' };
        const defaultSize = configManager.getImageConfig()?.nai?.defaultSize || '832x1216';
        const paragraphs = splitPlainTextToParagraphs(version.text);
        const parsed = parseImagePlanText(trimmed, {
            paragraphs,
            defaultSize,
            resolvePresetId: (nameOrId) => resolvePreset(nameOrId, { fallbackToDefault: false }),
            resolveCharacterRef: resolveCharacterRefForParser,
            resolveOutfitRef: resolveOutfitRefForParser,
        });
        if (!Array.isArray(parsed?.slots) || parsed.slots.length === 0) {
            return { ok: false, count: 0, text: `解析失败：${parsed?.errors?.[0] || '未识别到有效的 <ccore_image> / [scene] 标签'}` };
        }
        const warnPart = parsed.errors?.length ? ` · 提示：${parsed.errors[0]}` : '';
        return { ok: true, count: parsed.slots.length, text: `已识别 ${parsed.slots.length} 个配图槽位${warnPart}`, parsed };
    };

    dlg.open({
        title: '配图编辑',
        content: `
            <div class="ccore-extra-plan-editor">
                <div class="ccore-extra-plan-bar">
                    <button type="button" class="btn-secondary" id="dlg-extra-plan-prev" title="上一个方案">‹</button>
                    <select id="dlg-extra-plan-ver">${buildPlanOptions(active)}</select>
                    <button type="button" class="btn-secondary" id="dlg-extra-plan-next" title="下一个方案">›</button>
                    <button type="button" class="btn-secondary" id="dlg-extra-plan-new" title="新建空白配图方案">+ 新建方案</button>
                    <button type="button" class="btn-secondary" id="dlg-extra-plan-merge" title="将另一个版本的配图槽位追加合并到当前方案" disabled>合并方案</button>
                    <button type="button" class="btn-secondary" id="dlg-extra-plan-del" ${active ? '' : 'disabled'}>删除方案</button>
                </div>
                <div class="ccore-extra-plan-slots" id="dlg-extra-plan-slots"></div>
                <textarea id="dlg-extra-plan-raw" class="ccore-extra-plan-raw" rows="10" spellcheck="false" placeholder="在此编写 <ccore_image>[scene|...] [char|...]</ccore_image> 标签，保存后解析更新槽位">${escapeHtml(active?.plan?.text || '')}</textarea>
                <div id="dlg-extra-plan-msg" class="ccore-extra-plan-status"></div>
            </div>`,
        buttons: [
            { text: '取消', className: 'btn-secondary', onClick: () => dlg.close() },
            {
                text: '解析并保存',
                className: 'btn-primary',
                onClick: () => {
                    const ta = dlg.dialogElement?.querySelector('#dlg-extra-plan-raw');
                    const msgEl = dlg.dialogElement?.querySelector('#dlg-extra-plan-msg');
                    const rawText = String(ta?.value || '').trim();
                    if (!rawText) {
                        if (msgEl) {
                            msgEl.textContent = '标签内容为空，如要清空请点击「删除方案」';
                            msgEl.classList.add('is-error');
                        }
                        return;
                    }
                    const check = parseRawPreview(rawText);
                    if (!check.ok || !check.parsed) {
                        if (msgEl) {
                            msgEl.textContent = check.text;
                            msgEl.classList.add('is-error');
                        }
                        return;
                    }
                    const prevSlots = Array.isArray(active?.plan?.slots) ? active.plan.slots : [];
                    const mergedSlots = preserveImagesOnEditedSlots(check.parsed.slots, prevSlots, {
                        explicitSlotIds: check.parsed.explicitSlotIds,
                    });
                    const nextPlan = {
                        text: rawText,
                        source: active?.plan?.source || 'manual',
                        createdAt: active?.plan?.createdAt || Date.now(),
                        slots: mergedSlots,
                    };
                    let ok = false;
                    if (active && Number.isFinite(active.planSwipeId)) {
                        ok = writeExtraImagePlanVersion(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId, nextPlan);
                    } else {
                        ok = saveExtraImagePlan(entry.mesId, entry.genName, entry.outer, version.id, nextPlan, { mode: 'append' }) >= 0;
                    }
                    if (!ok) {
                        showToast(doc, '保存番外配图方案失败', 'error');
                        return;
                    }
                    dlg.close();
                    showToast(doc, `已保存 ${mergedSlots.length} 个配图槽位`, 'success');
                    rerenderActiveExtraReader();
                },
            },
        ],
    });
    dlg.dialogElement?.classList.add('ccore-extra-plan-dlg');

    const prevBtn = dlg.dialogElement?.querySelector('#dlg-extra-plan-prev');
    const nextBtn = dlg.dialogElement?.querySelector('#dlg-extra-plan-next');
    const verSel = dlg.dialogElement?.querySelector('#dlg-extra-plan-ver');
    const newPlanBtn = dlg.dialogElement?.querySelector('#dlg-extra-plan-new');
    const mergePlanBtn = dlg.dialogElement?.querySelector('#dlg-extra-plan-merge');
    const delPlanBtn = dlg.dialogElement?.querySelector('#dlg-extra-plan-del');
    const slotsWrap = dlg.dialogElement?.querySelector('#dlg-extra-plan-slots');
    const rawTa = dlg.dialogElement?.querySelector('#dlg-extra-plan-raw');
    const msgEl = dlg.dialogElement?.querySelector('#dlg-extra-plan-msg');

    const updateStatusLine = () => {
        if (!msgEl || !rawTa) return;
        const res = parseRawPreview(rawTa.value);
        msgEl.textContent = res.text;
        msgEl.classList.toggle('is-error', !res.ok);
    };

    const renderSlotChips = () => {
        if (!slotsWrap) return;
        slotsWrap.innerHTML = '';
        const slots = Array.isArray(active?.plan?.slots) ? active.plan.slots : [];
        const label = doc.createElement('span');
        label.className = 'ccore-extra-plan-slots-label';
        label.textContent = `槽位 (${slots.length})`;
        slotsWrap.appendChild(label);

        slots.forEach((s) => {
            const chip = doc.createElement('button');
            chip.type = 'button';
            chip.className = 'ccore-extra-plan-chip';
            const imgCount = Array.isArray(s.images) ? s.images.length : 0;
            chip.textContent = `${s.slotId}${imgCount > 0 ? ` (${imgCount}图)` : ''} ✎`;
            chip.title = s.prompt?.scene || `编辑槽位 ${s.slotId}`;
            chip.addEventListener('click', () => {
                if (!active || !Number.isFinite(active.planSwipeId)) return;
                openImageSlotEditor({
                    mesId: entry.mesId,
                    outerSwipeId: entry.outer,
                    planSwipeId: active.planSwipeId,
                    slotId: s.slotId,
                    hostDoc: doc,
                    extraTarget: {
                        genName: entry.genName,
                        extraVersionId: version.id,
                        sourceText: version.text,
                        onChanged: () => {
                            refreshDialogState();
                            rerenderActiveExtraReader();
                        },
                    },
                });
            });
            slotsWrap.appendChild(chip);
        });

        const addBtn = doc.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'btn-secondary';
        addBtn.style.cssText = 'padding:3px 9px;font-size:12px;';
        addBtn.textContent = '+ 新增槽位';
        addBtn.addEventListener('click', () => {
            const added = addSlotToExtraPlan(entry.mesId, entry.genName, entry.outer, version.id, {});
            if (!added || !added.slot) {
                showToast(doc, '新增番外配图槽位失败', 'error');
                return;
            }
            refreshDialogState();
            rerenderActiveExtraReader();
            openImageSlotEditor({
                mesId: entry.mesId,
                outerSwipeId: entry.outer,
                planSwipeId: added.planSwipeId,
                slotId: added.slot.slotId,
                hostDoc: doc,
                extraTarget: {
                    genName: entry.genName,
                    extraVersionId: version.id,
                    sourceText: version.text,
                    onChanged: () => {
                        refreshDialogState();
                        rerenderActiveExtraReader();
                    },
                },
            });
        });
        slotsWrap.appendChild(addBtn);
    };

    const refreshDialogState = () => {
        active = getExtraActiveImagePlan(entry.mesId, entry.genName, entry.outer, version.id);
        const ids = Array.isArray(active?.planIds) ? active.planIds : [];
        if (verSel) verSel.innerHTML = buildPlanOptions(active);
        if (prevBtn) prevBtn.disabled = ids.length <= 1;
        if (nextBtn) nextBtn.disabled = ids.length <= 1;
        if (mergePlanBtn) mergePlanBtn.disabled = ids.length < 2;
        if (delPlanBtn) delPlanBtn.disabled = !active;
        if (rawTa) rawTa.value = active?.plan?.text || '';
        renderSlotChips();
        updateStatusLine();
    };

    const stepPlanVersion = (delta) => {
        const ids = Array.isArray(active?.planIds) ? active.planIds : [];
        if (ids.length <= 1) return;
        const curIdx = Math.max(0, ids.indexOf(active.planSwipeId));
        const nextId = ids[(curIdx + delta + ids.length) % ids.length];
        setActiveExtraImagePlanSwipe(entry.mesId, entry.genName, entry.outer, version.id, nextId);
        refreshDialogState();
        rerenderActiveExtraReader();
    };

    prevBtn?.addEventListener('click', () => stepPlanVersion(-1));
    nextBtn?.addEventListener('click', () => stepPlanVersion(1));

    verSel?.addEventListener('change', () => {
        const nextId = Number(verSel.value);
        if (!Number.isFinite(nextId)) return;
        setActiveExtraImagePlanSwipe(entry.mesId, entry.genName, entry.outer, version.id, nextId);
        refreshDialogState();
        rerenderActiveExtraReader();
    });

    newPlanBtn?.addEventListener('click', () => {
        const newPlan = {
            text: '',
            source: 'manual',
            createdAt: Date.now(),
            slots: [],
        };
        const newId = saveExtraImagePlan(entry.mesId, entry.genName, entry.outer, version.id, newPlan, { mode: 'append' });
        if (newId < 0) {
            showToast(doc, '新建配图方案失败', 'error');
            return;
        }
        setActiveExtraImagePlanSwipe(entry.mesId, entry.genName, entry.outer, version.id, newId);
        refreshDialogState();
        rerenderActiveExtraReader();
        showToast(doc, '已新建配图方案，可新增槽位或填写标签', 'success');
    });

    rawTa?.addEventListener('input', updateStatusLine);

    mergePlanBtn?.addEventListener('click', async () => {
        if (!active || !Number.isFinite(active.planSwipeId)) return;
        const ids = Array.isArray(active?.planIds) ? active.planIds : [];
        const otherEntries = ids
            .map((sid, idx) => ({ sid, idx, plan: readExtraImagePlanVersion(entry.mesId, entry.genName, entry.outer, version.id, sid) }))
            .filter(item => item.sid !== active.planSwipeId && item.plan);
        if (otherEntries.length === 0) return;

        const curIdx = Math.max(0, ids.indexOf(active.planSwipeId));
        const targetLabel = `方案 ${curIdx + 1}/${ids.length}`;
        const curPlanNow = readExtraImagePlanVersion(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId);
        const curSlotCnt = Array.isArray(curPlanNow?.slots) ? curPlanNow.slots.length : 0;
        const curImgCnt = (curPlanNow?.slots || []).reduce((sum, s) => sum + (Array.isArray(s?.images) ? s.images.length : 0), 0);

        const optsHtml = otherEntries.map((item) => {
            const cnt = Array.isArray(item.plan.slots) ? item.plan.slots.length : 0;
            const imgCnt = (item.plan.slots || []).reduce((sum, s) => sum + (Array.isArray(s?.images) ? s.images.length : 0), 0);
            const label = `方案 ${item.idx + 1}/${ids.length}`;
            return `<option value="${item.sid}" data-ver-label="${label}">${label}（${cnt} 个槽位，${imgCnt} 张图）</option>`;
        }).join('');

        const mergeDlg = new IframeDialog(doc);
        mergeDlg.open({
            title: '合并配图方案',
            content: `
                <div style="display:flex;flex-direction:column;gap:8px;font-size:13px;">
                    <div style="padding:6px 8px;border-radius:6px;border:1px solid var(--border-color);background:var(--bg-panel,rgba(128,128,128,0.08));font-size:12px;">保留当前方案：${targetLabel}（${curSlotCnt} 个槽位，${curImgCnt} 张图）</div>
                    <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
                        <span>选择要并入的源方案：</span>
                        <select id="dlg-extra-merge-src" style="width:100%;padding:5px 8px;border-radius:6px;border:1px solid var(--border-color);background:var(--bg-input);color:var(--text-input);">${optsHtml}</select>
                    </label>
                    <p style="margin:0;font-size:12px;opacity:0.85;">规则：保留「${targetLabel}」原有全部槽位与图片，把所选源方案中不重复的槽位与图片追加合并到「${targetLabel}」（重复项跳过，冲突 ID 自动顺延）。</p>
                    <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
                        <input type="checkbox" id="dlg-extra-merge-del-src" />
                        <span id="dlg-extra-merge-del-text">合并后删除源方案（保留「${targetLabel}」及磁盘图片文件）</span>
                    </label>
                </div>`,
            buttons: [
                { text: '取消', className: 'btn-secondary', onClick: () => mergeDlg.close() },
                {
                    text: '确认合并',
                    className: 'btn-primary',
                    onClick: () => {
                        const srcId = Number(mergeDlg.dialogElement?.querySelector('#dlg-extra-merge-src')?.value);
                        const delSrc = Boolean(mergeDlg.dialogElement?.querySelector('#dlg-extra-merge-del-src')?.checked);
                        const targetPlan = readExtraImagePlanVersion(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId);
                        const sourcePlan = readExtraImagePlanVersion(entry.mesId, entry.genName, entry.outer, version.id, srcId);
                        if (!targetPlan || !sourcePlan) { mergeDlg.close(); return; }
                        const defaultSize = configManager.getImageConfig()?.nai?.defaultSize || '832x1216';
                        const { plan: merged, addedCount, skippedCount } = mergeImagePlansCore(targetPlan, sourcePlan, { defaultSize });
                        writeExtraImagePlanVersion(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId, merged);
                        if (delSrc) {
                            deleteExtraImagePlanVersion(entry.mesId, entry.genName, entry.outer, version.id, srcId);
                        }
                        syncCurrentOpenChatToImageIndex({ silent: true });
                        mergeDlg.close();
                        refreshDialogState();
                        rerenderActiveExtraReader();
                        const dupMsg = skippedCount > 0 ? `（跳过 ${skippedCount} 个重复）` : '';
                        showToast(doc, `已合并 ${addedCount} 个槽位${dupMsg}`, 'success');
                    },
                },
            ],
        });
        const imgSrcSel = mergeDlg.dialogElement?.querySelector('#dlg-extra-merge-src');
        const imgDelText = mergeDlg.dialogElement?.querySelector('#dlg-extra-merge-del-text');
        const syncImgDelText = () => {
            const srcLabel = imgSrcSel?.selectedOptions?.[0]?.getAttribute('data-ver-label') || '所选源方案';
            if (imgDelText) imgDelText.textContent = `合并后删除源方案「${srcLabel}」（保留「${targetLabel}」及磁盘图片文件）`;
        };
        imgSrcSel?.addEventListener('change', syncImgDelText);
        syncImgDelText();
    });

    delPlanBtn?.addEventListener('click', async () => {
        if (!active || !Number.isFinite(active.planSwipeId)) return;
        const confirmed = await confirmWithDialog(doc, {
            title: '删除配图方案',
            message: '确定删除当前激活的番外配图方案？',
            hint: '该方案下已生成的图片磁盘文件也将同步删除。',
            confirmText: '确认删除',
        });
        if (!confirmed) return;
        const targetPlan = readExtraImagePlanVersion(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId);
        if (targetPlan) {
            try {
                await deletePlanDiskImages(targetPlan, {
                    mesId: entry.mesId,
                    outerSwipeId: entry.outer,
                    planSwipeId: active.planSwipeId,
                    extraGenName: entry.genName,
                    extraVersionId: version.id,
                });
            } catch { /* 忽略磁盘删除异常 */ }
        }
        deleteExtraImagePlanVersion(entry.mesId, entry.genName, entry.outer, version.id, active.planSwipeId);
        refreshDialogState();
        showToast(doc, '已删除该配图方案', 'success');
        rerenderActiveExtraReader();
    });

    refreshDialogState();
}

/* =====================================================
 * 工具
 * ===================================================== */

function showEmpty(text) {
    if (headEl) headEl.hidden = true;
    if (remapBarEl) remapBarEl.hidden = true;
    bodyEl?.classList.remove('extras-editing');
    if (bodyEl) bodyEl.innerHTML = `<div class="extras-empty">${escapeHtml(text)}</div>`;
}

function timeValue(ts) {
    if (ts === undefined || ts === null || ts === '') return 0;
    try {
        const m = timestampToMoment(ts);
        return m && m.isValid() ? m.valueOf() : 0;
    } catch (e) {
        return 0;
    }
}

function formatTime(ts) {
    if (ts === undefined || ts === null || ts === '') return '';
    try {
        const m = timestampToMoment(ts);
        return m && m.isValid() ? m.format('YYYY-MM-DD HH:mm') : '';
    } catch (e) {
        return '';
    }
}

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}
