// src/ui/messageAiButton.js
// 为每条消息添加模块操作按钮（Cc 菜单触发器 + 展开的多框菜单）
// Cc 点击 → 同行右侧展开：[模块框: 版本切换 重新生成 弹窗生成 编辑 继续 转移] [各 generator 框: label 版本切换 重新生成 弹窗生成 编辑 继续] ...
// 「继续」= 照搬 ST 正文 continue 机制，以当前激活版本已存文本为前缀续写并覆盖回该版本（与编辑框版本栏的继续按钮共用 continueGeneratorContent）

import { chat, eventSource, event_types, saveChatDebounced } from '../../../../../../script.js';
import { Popup, POPUP_TYPE, POPUP_RESULT } from '../../../../../popup.js';
import { debugLog, infoLog, errorLog } from '../utils/logger.js';
import { moduleAiGenerator, hasPendingResult, reopenPendingDebugPanel, getPendingCountForMes, getRunningCountForMes } from '../services/moduleAiGenerator.js';
import configManager from '../singleton/configManager.js';
import generatedContentCache from '../singleton/generatedContentCache.js';
import { isInChatPage, openContextBottomAsModal, scheduleMsgBottom, checkRenderCurrentMessageContext } from '../core/contextBottomUI.js';
import { renderCurrentMessageContext } from '../core/context-ui/inlineMessageRenderer.js';
import { showToast } from '../shared/Toast.js';
import { IframeDialog } from '../shared/IframeDialog.js';
import { ensureHostUiCss } from '../shared/hostUiStyle.js';
import { PROMPT_FILTER_UNTAGGED, collectPromptTags, hasUntaggedPrompt, matchesPromptTag, matchesPromptKeyword } from '../shared/promptFilter.js';
import { readFloorModules, readAllGeneratorContents, getActiveGeneratorSwipe, setActiveGeneratorSwipe, writeGeneratorContent, deleteGeneratorContent, readGeneratorContent, appendGeneratorContent, overwriteGeneratorContent, deleteOuterSwipeNode, insertOuterSwipeNode, FLOOR_MODULES_UPDATED_EVENT, readGeneratorMeta, listGeneratorsAtFloor, isSpecialGenerator, IMAGE_GEN_NAME, VOICE_GEN_NAME, getGeneratorVersionIds } from '../core/floorModuleStore.js';
import { ready as promptLibraryReady } from '../singleton/promptLibraryStore.js';
import { buildDefaultImagePlanPrompt } from '../services/image/imagePlanPromptCore.js';
import { resolvePreset } from '../services/image/presetResolver.js';
import imageCharacterStore from '../singleton/imageCharacterStore.js';
import imageOutfitStore from '../singleton/imageOutfitStore.js';
import { resolveCharacterRefForParser, resolveOutfitRefForParser } from '../services/image/characterResolver.js';
import { normalizeImagePlan } from '../services/image/imagePlanModel.js';
import { parseImagePlanText, serializeImagePlanToTags, mergeImagePlansCore, preserveImagesOnEditedSlots } from '../services/image/imagePlanParser.js';
import { extractDomParagraphs, splitPlainTextToParagraphs } from '../services/image/paragraphAnchor.js';
import { createEmptyImagePlanVersion, readImagePlanVersion, writeImagePlanVersion, saveImagePlan, deleteImagePlan, addSlotToPlanVersion, getOuterSwipeId } from '../services/image/imagePlanStore.js';
import { deletePlanDiskImages } from '../services/image/slotImageService.js';
import { syncCurrentOpenChatToImageIndex } from '../singleton/imageIndexStore.js';
import { ensureInlineImageCss, openImageSlotEditor } from './imageSlotEditorModal.js';
import voiceProfileStore from '../singleton/voiceProfileStore.js';
import { normalizeVoicePlan } from '../services/voice/voicePlanModel.js';
import { parseVoicePlanText, serializeVoicePlanToTags, preserveAudiosOnEditedSlots } from '../services/voice/voicePlanParser.js';
import { createEmptyVoicePlanVersion, readVoicePlanVersion, writeVoicePlanVersion, deleteVoicePlan, addSlotToPlanVersion as addVoiceSlotToPlanVersion, getActiveVoicePlan } from '../services/voice/voicePlanStore.js';
import { deletePlanDiskAudios, isSlotVoiceConfigured, getFloorVoiceBatchState, abortFloorVoiceBatch, synthesizeEmptyFloorVoiceSlots } from '../services/voice/slotVoiceService.js';
import { isFloorSequencePlaying, playFloorSequence, stopFloorSequence } from '../services/voice/voicePlayer.js';
import { ensureInlineVoiceCss, openVoiceSlotEditor } from './voiceSlotEditorModal.js';
import { buildDefaultVoicePlanPrompt } from '../services/voice/voicePlanPromptCore.js';
import { mergeVoicePlansAppendCore, mergeVoicePlansBySlotIdCore } from '../services/postActionCore.js';
import { normalizePromptPreAction, hasActivePreAction, applyPreActionValues } from '../services/preActionCore.js';
import { openPreActionInputDialog, renderInlinePreActionFields } from '../shared/PreActionInputDialog.js';
import { parseNestedModules } from '../core/moduleExtractor.js';
import { getChatCacheKey, invalidateOccurrence } from '../core/occurrenceCache.js';
import externalChatStore from '../singleton/externalChatStore.js';
import { markSnapshotDirty } from '../core/snapshotStore.js';
import { incrementalModulesChanged } from '../core/pipeline/incrementalModuleCompare.js';
import { resolveModuleChangeAffect } from '../core/pipeline/resolveModuleChangeAffect.js';
import { taskRegistry } from '../core/taskRegistry.js';
import { CONTEXT_MSG_CONTAINER_ID, createContextContainer } from '../core/context-ui/containerManager.js';
import { resolveAsyncConfig, isAnyAsyncScopeAvailable, isModuleAsyncEnabled } from '../services/asyncConfigResolver.js';
import { getGeneratorPopupGroups, getModulePopupGroups, getImagePopupGroups, getVoicePopupGroups, resolveDefaultModulePrompt, resolveDefaultImagePrompt, resolveDefaultVoicePrompt, ensureDefaultImagePromptGroup, ensureDefaultVoicePromptGroup } from '../services/promptLibraryService.js';
import { translate } from '../../../../../i18n.js';
import { getCharMacroConfig, setActiveCharMacro } from '../core/charMacroStore.js';
import { resolvePromptFloorRangeAnchor } from '../config/generatorConfigTemplate.js';
import { listRealCharacters, fetchChatListForCharacter, loadCharacterProfileSources, getCurrentChatInfo } from '../core/foreignChatData.js';

const LOG_TAG = '[MessageAiButton]';
const BUTTON_CLASS = 'mes_ai_generate';
const BUTTON_TITLE = '模块操作';
const MENU_CLASS = 'ccore-mes-menu';
const MENU_BOX_CLASS = 'ccore-mes-menu-box';
const MENU_BTN_CLASS = 'ccore-mes-menu-btn';
const NARROW_MEDIA_QUERY = '(max-width: 768px)';

function isNarrowViewport() {
    return typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia(NARROW_MEDIA_QUERY).matches;
}

function createStyledPopup(content, type, title, options = {}, extraClasses = []) {
    ensureHostUiCss();
    const popup = new Popup(content, type, title, options);
    if (popup.dlg) {
        popup.dlg.classList.add('ccore-st-popup');
        for (const cls of (Array.isArray(extraClasses) ? extraClasses : [extraClasses])) {
            if (cls) popup.dlg.classList.add(cls);
        }
    }
    return popup;
}

// 按钮状态
const STATE = {
    IDLE: 'idle',
    LOADING: 'loading',
    SUCCESS: 'success',
    ERROR: 'error',
};

// 状态恢复延迟（毫秒）
const RESET_DELAY = 2000;

// 当前打开的菜单
let currentMenu = null;
let currentTrigger = null;
let currentMenuMesId = null;
let outsideClickHandler = null;

/**
 * 为单条消息添加 Cc 菜单触发器
 *
 * 定位策略（仿 ST swipe 按钮）：
 *   - .mes 是 position:relative，子元素 absolute 相对消息块定位
 *   - swipe_left 在 left:20px; bottom:20px，swipe_right 在 right:5px，底部居中是 swipes-counter
 *   - Cc 紧贴消息框左下角（left:0; bottom:0），与 swipe_left 错开（swipe 更靠右靠上）
 *   - z-index:9999 浮在最上层，opacity 0.5（hover 1.0），比 swipe 的 0.3 更明显
 *
 * 历史方案（保留注释以防回退）：
 *   之前 Cc 用 mes_button class 插入到 .mes_edit 前（顶部按钮栏），
 *   占用按钮栏空间，且正文太长时编辑入口在顶部、textarea 在底部，需滚动。
 *   改为浮动定位后，按钮始终在消息底部，点击编辑后 textarea 就在附近，无需滚动。
 *   也试过 left:50px（中央偏左），最终采用紧贴左下角。
 *
 * @param {number} messageId - 消息 ID
 */
export function addAiButtonToMessage(messageId) {
    if(!isInChatPage()) return;
    // 中转判断：不可见则不加（批量函数负责清理已存在的）
    if (!isMessageAiButtonVisible()) return;
    ensureHostUiCss();
    try {
        const messageBlock = $(`.mes[mesid="${messageId}"]`);
        if (!messageBlock.length) return;

        // 避免重复添加
        if (messageBlock.find(`.${BUTTON_CLASS}`).length) return;

        // 仍检查 editButton 以判断消息可编辑性（系统消息可能没有）
        const editButton = messageBlock.find('.mes_edit');
        if (!editButton.length) return;

        // 浮动容器：承载 Cc 触发器 + 展开的菜单项（同一行横向排列）
        const floatWrap = $('<div>')
            .addClass('ccore-mes-float-wrap')
            .css({
                position: 'absolute',
                bottom: '0',
                left: '0',
                zIndex: 9999,
                display: 'inline-flex',
                gap: '0',
                alignItems: 'center',
            });

        const button = $('<div>')
            .attr('title', BUTTON_TITLE)
            .attr('data-i18n', `[title]${BUTTON_TITLE}`)
            .addClass(`${BUTTON_CLASS} interactable`)
            .attr('tabindex', '0')
            .attr('role', 'button')
            .text('Cc');

        // 楼层任务数显示（混合方案：有任务时按钮文字显示数字，无任务恢复 Cc）
        button.attr('data-mesid', messageId);
        _updateCcButtonText(button);

        floatWrap.append(button);

        messageBlock.append(floatWrap);

        debugLog(LOG_TAG, `已为消息 ${messageId} 添加 Cc 浮动触发器`);
    } catch (err) {
        debugLog(LOG_TAG, `为消息 ${messageId} 添加按钮失败:`, err);
    }
}

/**
 * 小 Cc 按钮显隐的中转判断。
 * 集中所有「是否显示每条消息上的小 Cc 按钮」的控制逻辑，方便后续接入其他开关。
 * 显示条件：模块异步开关开启，或存在启用的生成内容（生成内容无独立异步开关）。
 * @returns {boolean} 是否应显示小 Cc 按钮
 */
export function isMessageAiButtonVisible() {
    return isAnyAsyncScopeAvailable() || configManager.isImageGenerationEnabled();
}

/**
 * 为当前聊天中所有消息添加按钮
 */
export function addAiButtonsToAllMessages() {
    try {
        // 中转判断：不可见时清除所有已存在的小 Cc 按钮并退出（满足「关异步即隐藏」）
        if (!isMessageAiButtonVisible()) {
            removeAllAiButtons();
            return;
        }

        const messages = $('#chat .mes');
        messages.each(function () {
            const mesId = parseInt($(this).attr('mesid'), 10);
            if (!isNaN(mesId)) {
                addAiButtonToMessage(mesId);
            }
        });
    } catch (err) {
        debugLog(LOG_TAG, '为所有消息添加按钮失败:', err);
    }
}

/**
 * 设置 Cc 触发器状态（用于重新生成反馈）
 *
 * opacity 管理：
 *   - IDLE: 0.5（半透明，与浮动定位的轻量感一致，hover 时由 jQuery hover 事件提到 1.0）
 *   - LOADING/SUCCESS/ERROR: 1.0（状态反馈需完全可见）
 *
 * @param {jQuery} button - Cc 触发器元素
 * @param {string} state - 状态
 */
function setButtonState(button, state) {
    // 清除所有状态样式
    button.css({
        backgroundColor: '',
        borderColor: '',
        color: '',
    });

    switch (state) {
        case STATE.LOADING:
            button.text('...')
                .attr('title', '生成中...')
                .css({
                    backgroundColor: 'rgba(128, 128, 128, 0.3)',
                    borderColor: 'rgba(128, 128, 128, 0.8)',
                    opacity: 1,
                });
            break;
        case STATE.SUCCESS:
            button.text('Cc')
                .attr('title', '生成成功')
                .css({
                    backgroundColor: 'rgba(76, 175, 80, 0.3)',
                    borderColor: 'rgba(76, 175, 80, 0.8)',
                    color: 'rgba(76, 175, 80, 1)',
                    opacity: 1,
                });
            break;
        case STATE.ERROR:
            button.text('Cc')
                .attr('title', '生成失败')
                .css({
                    backgroundColor: 'rgba(244, 67, 54, 0.3)',
                    borderColor: 'rgba(244, 67, 54, 0.8)',
                    color: 'rgba(244, 67, 54, 1)',
                    opacity: 1,
                });
            break;
        default: // IDLE
            button.text('Cc')
                .attr('title', BUTTON_TITLE)
                .css('opacity', 0.5);
    }
}

/**
 * Cc 触发器点击：toggle 菜单
 */
function onTriggerClick(event) {
    const button = $(event.currentTarget);
    const mesBlock = button.closest('.mes');
    const mesId = parseInt(mesBlock.attr('mesid'), 10);
    if (isNaN(mesId)) return;

    // 生成中不响应
    if (button.text() === '...') return;

    toggleInlineMenu(button, mesId);
}

/**
 * 切换菜单显示（inline 同行展开）
 *
 * 展开方向：向右（Cc 之后插入菜单项）
 *   - 与 EntryButton 保持一致的操作逻辑（向右展开）
 *   - Cc 浮动在消息底部中央偏左，右侧空间充足
 *
 * 历史方案（保留注释以防回退）：
 *   之前 Cc 在顶部按钮栏时，为避免遮挡右侧的编辑/删除按钮，采用向左展开：
 *     triggerButton.before(currentMenu);
 *   改为浮动定位后，右侧无其他按钮，改为向右展开更符合直觉。
 */
function toggleInlineMenu(triggerButton, mesId) {
    // 已有菜单打开：先关闭
    if (currentMenu) {
        const isSameTrigger = currentTrigger && currentTrigger[0] === triggerButton[0];
        closeInlineMenu();
        // 点的是当前触发器：仅关闭
        if (isSameTrigger) return;
    }

    currentTrigger = triggerButton;
    currentMenu = createInlineMenu(triggerButton, mesId);
    currentMenuMesId = mesId;

    // 向右展开：菜单插入到 Cc 之后（同一浮动容器内，横向排列）
    triggerButton.after(currentMenu);

    // 桌面端单行防溢出：若超出消息底部可用宽度，将多余项收纳到向上展开的「⋯」菜单
    fitDesktopMenuOverflow(triggerButton, currentMenu);

    // Cc 激活样式
    triggerButton.css({
        backgroundColor: 'rgba(128, 128, 128, 0.3)',
        borderColor: 'rgba(128, 128, 128, 0.9)',
        opacity: 1, // 激活时完全可见
    });

    // 窄屏竖排小菜单：点击菜单及触发器外部时自动收起；桌面端保持常驻直到再点小 Cc
    outsideClickHandler = (e) => {
        if (!isNarrowViewport() || !currentMenu) return;
        const target = e.target;
        if (target instanceof Node) {
            if (currentMenu[0]?.contains(target) || currentTrigger?.[0]?.contains(target)) {
                return;
            }
        }
        closeInlineMenu();
    };
    document.addEventListener('pointerdown', outsideClickHandler, true);
}

/**
 * 桌面端单行溢出收纳：将右侧放不下的生成器框移入「⋯」向上弹出菜单，保持紧贴消息底部单行
 */
function fitDesktopMenuOverflow(triggerButton, menu) {
    if (isNarrowViewport() || !menu?.[0]) return;
    const menuEl = menu[0];
    const hostContainer = menuEl.closest('.mes_block') || menuEl.closest('.mes') || menuEl.parentElement;
    if (!hostContainer) return;

    const getAvailableRight = () => hostContainer.getBoundingClientRect().right - 8;
    const isOverflowing = () => {
        const rect = menuEl.getBoundingClientRect();
        return rect.right > getAvailableRight();
    };

    if (!isOverflowing()) return;

    const boxes = Array.from(menuEl.children).filter(el => el.classList?.contains(MENU_BOX_CLASS));
    // 末位是 Swipe 管理框，保持可见；仅折叠中间的生成器框（优先折叠自定义，最后才是配图）
    const swipeBox = boxes[boxes.length - 1] || null;
    const candidates = boxes.filter((el) => {
        if (el === swipeBox) return false;
        const verKey = el.querySelector('[data-ccore-ver-switcher]')?.getAttribute('data-ccore-ver-switcher') || '';
        return verKey !== 'modules';
    });
    // 优先把自定义生成器放进候选末尾先收起，配图/配音放最后
    candidates.sort((a, b) => {
        const ka = a.querySelector('[data-ccore-ver-switcher]')?.getAttribute('data-ccore-ver-switcher') || '';
        const kb = b.querySelector('[data-ccore-ver-switcher]')?.getAttribute('data-ccore-ver-switcher') || '';
        const rank = (k) => (k === IMAGE_GEN_NAME ? 0 : (k === VOICE_GEN_NAME ? 1 : 2));
        return rank(ka) - rank(kb);
    });
    if (candidates.length === 0) return;

    const moreWrap = $('<div>').addClass('ccore-mes-menu-more-wrap');
    const moreBox = $('<div>').addClass(`${MENU_BOX_CLASS} ccore-mes-menu-more-btn`);
    const moreBtn = $('<div>')
        .attr('title', '更多生成任务')
        .attr('role', 'button')
        .attr('tabindex', '0')
        .addClass(`${MENU_BTN_CLASS} interactable`)
        .html('<i class="fa-solid fa-ellipsis"></i>');
    const popover = $('<div>').addClass('ccore-mes-menu-more-popover');

    moreBtn.on('click', (e) => {
        e.stopPropagation();
        moreWrap.toggleClass('is-open');
    });
    moreBox.append(moreBtn);
    moreWrap.append(moreBox, popover);

    if (swipeBox) {
        $(swipeBox).before(moreWrap);
    } else {
        menu.append(moreWrap);
    }

    const folded = [];
    for (let i = candidates.length - 1; i >= 0; i--) {
        if (!isOverflowing()) break;
        const box = candidates[i];
        folded.unshift(box);
        popover.prepend(box);
    }

    if (folded.length === 0) {
        moreWrap.remove();
    }
}

/**
 * 创建 inline 菜单（多框横向排列）
 *
 * 布局：[模块框: 版本切换 重新生成 弹窗生成 编辑 继续 转移] [gen1框: label 版本切换 重新生成 弹窗生成 编辑 继续] ...
 * 每个框是独立的带边框容器，框之间有间距(gap:4px)，框内按钮紧贴(gap:0)。
 * 模块框始终存在；generator 框从 generator_config 读取启用的 generators 动态生成。
 */
function createInlineMenu(triggerButton, mesId) {
    ensureHostUiCss();
    const menu = $('<div>').addClass(MENU_CLASS);

    // 1. 模块框：仅模块异步开启时出现（编辑/继续/转移一起隐藏）
    if (isModuleAsyncEnabled()) {
        const moduleRegenIcon = hasPendingResult('modules', mesId) ? 'fa-hourglass-half' : 'fa-play';
        const moduleActions = [
            { action: 'regenerate', icon: moduleRegenIcon, title: '生成模块', needAsync: true },
            { action: 'edit', icon: 'fa-pen-to-square', title: '编辑模块', needAsync: true },
            { action: 'continue', icon: 'fa-forward', title: '继续生成模块', needAsync: true },
            { action: 'relocateAfterBody', icon: 'fa-arrow-down', title: '转移', needAsync: true },
        ];
        menu.append(createMenuBox(moduleActions, true, triggerButton, mesId, '模块', 'modules'));
    }

    // 2. 正文配图框（对齐生成任务栏顺序：模块 → 配图 → 配音 → 自定义 generator）
    if (configManager.isImageGenerationEnabled()) {
        const imageRegenIcon = hasPendingResult(IMAGE_GEN_NAME, mesId) ? 'fa-hourglass-half' : 'fa-play';
        const imageActions = [
            { action: `generate:${IMAGE_GEN_NAME}`, icon: imageRegenIcon, title: '生成配图规划', needAsync: false },
            { action: `edit:${IMAGE_GEN_NAME}`, icon: 'fa-pen-to-square', title: '编辑配图方案', needAsync: false },
        ];
        menu.append(createMenuBox(imageActions, true, triggerButton, mesId, '配图', IMAGE_GEN_NAME));
    }

    // 2.5 正文配音框（生成/编辑/全部排队生成/连播已生成）
    if (configManager.isVoiceEnabled()) {
        const voiceRegenIcon = hasPendingResult(VOICE_GEN_NAME, mesId) ? 'fa-hourglass-half' : 'fa-play';
        const outerSwipeId = getOuterSwipeId(mesId);
        const activeVoice = getActiveVoicePlan(mesId, outerSwipeId);
        const vSlots = Array.isArray(activeVoice?.plan?.slots) ? activeVoice.plan.slots : [];
        const voiceCfg = configManager.getVoiceConfig();
        const synthCount = vSlots.filter(s => Array.isArray(s?.audios) && s.audios.length > 0).length;
        const pendingCount = vSlots.filter(s => (!Array.isArray(s?.audios) || s.audios.length === 0) && isSlotVoiceConfigured(s, voiceCfg)).length;
        const batchState = activeVoice ? getFloorVoiceBatchState(mesId, outerSwipeId, activeVoice.planSwipeId) : null;
        const seqPlaying = isFloorSequencePlaying(mesId);
        const voiceActions = [
            { action: `generate:${VOICE_GEN_NAME}`, icon: voiceRegenIcon, title: '生成配音规划', needAsync: false },
            { action: `edit:${VOICE_GEN_NAME}`, icon: 'fa-pen-to-square', title: '编辑配音方案', needAsync: false },
        ];
        if (vSlots.length > 0) {
            voiceActions.push({
                action: 'voice_queue_all',
                icon: batchState?.running ? 'fa-stop' : 'fa-layer-group',
                title: batchState?.running
                    ? `停止排队生成配音 (${batchState.done}/${batchState.total})`
                    : `全部排队生成配音（未生成 ${pendingCount} 句）`,
                needAsync: false,
            });
            voiceActions.push({
                action: 'voice_seq_play',
                icon: seqPlaying ? 'fa-stop' : 'fa-headphones',
                title: seqPlaying
                    ? '停止连播配音'
                    : `按视口连播本楼配音 (${synthCount} 句，滚动到对应段落自动继续)`,
                needAsync: false,
            });
        }
        menu.append(createMenuBox(voiceActions, true, triggerButton, mesId, '配音', VOICE_GEN_NAME));
    }

    // 3. 各自定义 generator 框：每个启用的 generator 一个生成 + 编辑 + 版本切换（带 displayName label）
    const generators = configManager.getGenerators(); // 默认只返回启用的
    for (const gen of generators) {
        const genRegenIcon = hasPendingResult(gen.name, mesId) ? 'fa-hourglass-half' : 'fa-play';
        const genActions = [
            { action: `generate:${gen.name}`, icon: genRegenIcon, title: `生成${gen.displayName}`, needAsync: true },
            { action: `edit:${gen.name}`, icon: 'fa-pen-to-square', title: `编辑${gen.displayName}`, needAsync: true },
            { action: `continue:${gen.name}`, icon: 'fa-forward', title: `继续生成${gen.displayName}`, needAsync: true },
        ];
        menu.append(createMenuBox(genActions, true, triggerButton, mesId, gen.displayName, gen.name));
    }

    // 3. 独立节点管理框（菜单末位）：插入一新空白节点 / 删除当前外层节点（均对所有 generator 生效，后续 key 随之后移/前移）
    menu.append(createOuterSwipeManageBox(triggerButton, mesId));

    return menu;
}

/**
 * 创建节点管理框：包含「新增（插入空白节点，后面前移）」与「删除（删除当前节点，后面前移）」两个按钮。
 * @param {jQuery} triggerButton
 * @param {number} mesId
 * @returns {jQuery}
 */
function createOuterSwipeManageBox(triggerButton, mesId) {
    const box = $('<div>').addClass(MENU_BOX_CLASS);

    box.append(
        $('<span>')
            .addClass('ccore-mes-menu-label ccore-mes-menu-label-mobile-only')
            .text('Swipe')
    );

    // 新增按钮（插入空白节点到当前外层之前，后续后移）
    const addBtn = $('<div>')
        .attr('title', '插入一个空白Swipe，后面的后移')
        .attr('role', 'button')
        .attr('tabindex', '0')
        .addClass(`${MENU_BTN_CLASS} interactable`)
        .css({
            cursor: 'pointer',
            opacity: 0.7,
            color: 'var(--success-color, #4caf50)',
        })
        .html('<i class="fa-solid fa-plus"></i>');
    addBtn.hover(
        function () { $(this).css('opacity', 1); },
        function () { $(this).css('opacity', 0.7); }
    );
    addBtn.on('click', (e) => {
        e.stopPropagation();
        onInsertOuterSwipeAll(mesId);
    });
    box.append(addBtn);

    // 删除按钮（删除当前外层节点，后面前移）
    const delBtn = $('<div>')
        .attr('title', '删除当前Swipe，后面的前移')
        .attr('role', 'button')
        .attr('tabindex', '0')
        .addClass(`${MENU_BTN_CLASS} interactable`)
        .css({
            cursor: 'pointer',
            opacity: 0.7,
            color: 'var(--crimson, #e74c3c)',
        })
        .html('<i class="fa-solid fa-trash-can"></i>');
    delBtn.hover(
        function () { $(this).css('opacity', 1); },
        function () { $(this).css('opacity', 0.7); }
    );
    delBtn.on('click', (e) => {
        e.stopPropagation();
        onDeleteOuterSwipeAll(mesId);
    });
    box.append(delBtn);

    return box;
}

/**
 * 新增：在当前外层之前插入一个空白节点，把当前及后续外层节点 key 后移一位（对所有 generator 生效）。
 * 弹确认 → 插入并退出菜单。
 * @param {number} mesId
 */
async function onInsertOuterSwipeAll(mesId) {
    const outerSwipeId = chat[mesId]?.swipe_id ?? 0;
    try {
        const $body = $('<div>').append(
            $('<p>').text(`确定在Swipe #${Number(outerSwipeId) + 1} 之前插入一个空白位置吗？`),
            $('<p style="opacity:0.7;font-size:0.9em;">').text('插入后，当前及后面的全部异步生成内容都会后移一位。此操作不可恢复。'),
        );
        const result = await createStyledPopup($body, POPUP_TYPE.CONFIRM, '', {
            okButton: '插入',
            cancelButton: '取消',
        }).show();
        if (result !== POPUP_RESULT.AFFIRMATIVE) return;
        const ok = insertOuterSwipeNode(mesId, outerSwipeId);
        if (!ok) {
            showToast.warning('插入空白节点失败');
            return;
        }
        infoLog(LOG_TAG, `消息 ${mesId} 在外层 ${outerSwipeId} 之前插入空白节点并后移`);
        closeInlineMenu();
        scheduleMsgBottom('single', mesId);
        generatedContentCache.delete(mesId);
        invalidateOccurrence(getChatCacheKey(), 'chatText', mesId);
        invalidateOccurrence(getChatCacheKey(), 'asyncChat', mesId);
        showToast.success(`已在Swipe ${Number(outerSwipeId) + 1} 之前插入空白位置`);
    } catch (err) {
        errorLog(LOG_TAG, '插入外层 swipe 节点失败:', err);
        showToast.error(`插入外层 swipe 节点失败：${err.message}`);
    }
}

/**
 * 删除当前外层 swipe 的所有 generator 节点并前移（独立删除框动作）。
 * 弹确认 → 删除并退出菜单。
 * @param {number} mesId
 */
async function onDeleteOuterSwipeAll(mesId) {
    const outerSwipeId = chat[mesId]?.swipe_id ?? 0;
    try {
        const $body = $('<div>').append(
            $('<p>').text(`确定删除Swipe #${Number(outerSwipeId) + 1} 的全部异步生成内容吗？`),
            $('<p style="opacity:0.7;font-size:0.9em;">').text('将删除该Swipe的全部异步生成内容，并把后续Swipe的异步生成内容前移。此操作不可恢复。'),
        );
        const result = await createStyledPopup($body, POPUP_TYPE.CONFIRM, '', {
            okButton: '删除',
            cancelButton: '取消',
        }).show();
        if (result !== POPUP_RESULT.AFFIRMATIVE) return;
        const ok = deleteOuterSwipeNode(mesId, outerSwipeId);
        if (!ok) {
            showToast.warning('未找到该Swipe节点，或已不存在');
            return;
        }
        infoLog(LOG_TAG, `消息 ${mesId} 删除外层 swipe ${outerSwipeId} 全部 generator 节点并前移`);
        closeInlineMenu();
        scheduleMsgBottom('single', mesId);
        generatedContentCache.delete(mesId);
        // ⚠️ 失效该层正文与异步 floor 模块提取缓存，避免读旧外层数据
        invalidateOccurrence(getChatCacheKey(), 'chatText', mesId);
        invalidateOccurrence(getChatCacheKey(), 'asyncChat', mesId);
        // 模块：增量变化则刷新下游（suffix）/正文内
        const affectInfo = resolveModuleChangeAffect(readFloorModules(mesId, outerSwipeId));
        if (affectInfo.inline) {
            const suffixIds = [];
            document.querySelectorAll('#chat .mes').forEach(el => {
                const id = Number(el.getAttribute('mesid'));
                if (!Number.isNaN(id) && id >= Number(mesId)) suffixIds.push(id);
            });
            if (suffixIds.length > 0) checkRenderCurrentMessageContext(suffixIds, true);
        }
        showToast.success(`已删除Swipe ${Number(outerSwipeId) + 1} 的全部异步生成内容`);
    } catch (err) {
        errorLog(LOG_TAG, '删除外层 swipe 节点失败:', err);
        showToast.error(`删除外层 swipe 节点失败：${err.message}`);
    }
}

/**
 * 创建菜单框（带边框容器，内含多个紧贴的按钮 + 版本切换）
 * @param {Array} actions - 按钮配置数组
 * @param {boolean} asyncEnabled - 异步存储是否开启
 * @param {jQuery} triggerButton - Cc 触发器
 * @param {number} mesId
 * @param {string} [label] - 框内前置 label 文本（如 generator 的 displayName）
 * @param {string} [genName] - generator 名（'modules' 或 generator.name），提供则加版本切换控件
 */
function createMenuBox(actions, asyncEnabled, triggerButton, mesId, label, genName) {
    const box = $('<div>').addClass(MENU_BOX_CLASS);

    // 前置 label（桌面端非模块框显示；模块框仅移动端显示分组名）
    if (label) {
        box.append($('<span>').addClass('ccore-mes-menu-label').text(label));
    } else if (genName === 'modules') {
        box.append($('<span>').addClass('ccore-mes-menu-label ccore-mes-menu-label-mobile-only').text('模块'));
    }

    // 版本切换控件（‹ 当前/总数 ›）：所有 generator 框（含模块）都有
    // 外层用带 data-ccore-ver-switcher 的容器，保存/删除/切版本后可按标记重建（刷新当前/总数）
    // ⚠️ 用 div（inline-flex 居中）而非 span：span 高度由继承 line-height 撑开，内部控件会贴到框底
    if (genName) {
        const switcherWrap = $('<div>')
            .attr('data-ccore-ver-switcher', genName)
            .css({ display: 'inline-flex', alignItems: 'center' });
        switcherWrap.append(createVersionSwitcher(mesId, genName));
        box.append(switcherWrap);
    }

    for (const { action, icon, title, needAsync } of actions) {
        const disabled = needAsync && !asyncEnabled;
        box.append(createMenuButton(action, icon, title, disabled, triggerButton, mesId));

        // 生成类按钮（regenerate / generate:xxx）旁加「弹窗生成」按钮（面板 icon）：
        // 点击直接走弹窗流程编辑提示词后生成（无视 askPromptBeforeGenerate 开关）
        const isGenerate = action === 'regenerate' || action.startsWith('generate:');
        if (isGenerate) {
            const genForPrompt = action === 'regenerate' ? 'modules' : action.substring('generate:'.length);
            const promptBtn = $('<div>')
                .attr('title', '编辑提示词后生成')
                .attr('data-generator', genForPrompt)
                .addClass(`mes_ai_prompt_generate ${MENU_BTN_CLASS} interactable`)
                .attr('tabindex', '0')
                .attr('role', 'button')
                .css({
                    cursor: disabled ? 'not-allowed' : 'pointer',
                    opacity: disabled ? 0.4 : 0.7,
                })
                .html('<i class="fa-solid fa-window-restore"></i>');
            if (!disabled) {
                promptBtn.hover(
                    function () { $(this).css('opacity', 1); },
                    function () { $(this).css('opacity', 0.7); }
                );
                promptBtn.on('click', (e) => {
                    e.stopPropagation();
                    // silent=true：弹窗按钮保持固定 icon，不显示生成中/成功/失败状态（状态由相邻的生成按钮体现）
                    onRegenerate(promptBtn, mesId, genForPrompt, { forcePrompt: true, silent: true });
                });
            }
            box.append(promptBtn);
        }
    }

    return box;
}

/**
 * 创建版本切换控件：‹ 当前版本号/总数 ›
 * 点击左右箭头切换当前激活的生成内容版本（innerSwipe）。
 * @param {number} mesId
 * @param {string} genName
 * @returns {jQuery}
 */
function createVersionSwitcher(mesId, genName) {
    const outerSwipeId = chat[mesId]?.swipe_id ?? 0;
    // 与编辑区一致：includeEmpty=true（空版本计入总数，active 指向空版本时能正确匹配，避免 ?/1）
    const versions = readAllGeneratorContents(mesId, genName, outerSwipeId, { includeEmpty: true });
    const ids = Object.keys(versions).map(Number).filter(n => Number.isFinite(n)).sort((a, b) => a - b);
    const active = getActiveGeneratorSwipe(mesId, genName, outerSwipeId);
    const activeIndex = ids.indexOf(active);

    const wrap = $('<div>').css({
        display: 'inline-flex',
        alignItems: 'center',
        gap: '0',
        fontSize: '11px',
        lineHeight: '1',
        color: 'var(--smart-body-text-color, inherit)',
        userSelect: 'none',
    });

    // 总数 0：不显示任何版本指示（避免 ?/0 占位）
    if (ids.length === 0) {
        return wrap;
    }

    // 只有存在多版本时才显示切换控件（避免单版本也占位）
    if (ids.length > 1) {
        const mkBtn = (dir, label) => $('<span>')
            .addClass('ccore-ver-arrow')
            .text(label)
            .attr('title', dir > 0 ? '下一个版本' : '上一个版本')
            .css({
                cursor: 'pointer',
                padding: '0 3px',
                color: 'var(--ccore-host-text)',
                fontWeight: 'bold',
            })
            .on('click', (e) => {
                e.stopPropagation();
                switchGeneratorVersion(mesId, genName, dir);
            });
        const counter = $('<span>')
            .attr('data-ccore-ver-counter', genName)
            .text(`${activeIndex >= 0 ? activeIndex + 1 : '?'}\u200b/\u200b${ids.length}`)
            .css({ padding: '0 1px' });
        wrap.append(mkBtn(-1, '‹'), counter, mkBtn(1, '›'));
    } else {
        // 单版本：仍显示 1\u200b/\u200b1（提示已有内容），但无切换按钮
        const counter = $('<span>')
            .attr('data-ccore-ver-counter', genName)
            .text(`${activeIndex >= 0 ? activeIndex + 1 : '?'}\u200b/\u200b${ids.length}`)
            .css({ padding: '0 2px', opacity: '0.7' });
        wrap.append(counter);
    }

    return wrap;
}

/**
 * 切换某 generator 的激活版本（innerSwipe）到上一个/下一个。
 * 模块切版本后：若增量模块文本变化 → 刷新下游（suffix）；否则只刷该条（single）。
 * @param {number} mesId
 * @param {string} genName
 * @param {number} direction - -1=上一个, 1=下一个
 */
function switchGeneratorVersion(mesId, genName, direction) {
    const outerSwipeId = chat[mesId]?.swipe_id ?? 0;
    // 与编辑区一致：includeEmpty=true，保证 ids 与 createVersionSwitcher 的版本表一致
    const versions = readAllGeneratorContents(mesId, genName, outerSwipeId, { includeEmpty: true });
    const ids = Object.keys(versions).map(Number).filter(n => Number.isFinite(n)).sort((a, b) => a - b);
    if (ids.length <= 1) return;
    const active = getActiveGeneratorSwipe(mesId, genName, outerSwipeId);
    const activeIndex = ids.indexOf(active);
    if (activeIndex === -1) return;
    const nextIndex = (activeIndex + direction + ids.length) % ids.length;
    const nextId = ids[nextIndex];
    if (nextId === active) return;

    // 模块：对比切换前后的增量模块文本，决定刷新范围
    if (genName === 'modules') {
        const before = readFloorModules(mesId, outerSwipeId);
        setActiveGeneratorSwipe(mesId, genName, outerSwipeId, nextId);
        const after = readFloorModules(mesId, outerSwipeId);
        if (incrementalModulesChanged(before, after)) {
            infoLog(LOG_TAG, `切模块版本 ${active}→${nextId} 增量模块变化，刷新下游`);
            scheduleMsgBottom('suffix', mesId);
            // ⚠️ 含非 after_body 增量模块 → 影响后续楼层正文内（force 后缀重渲染）
            const affectInfo = resolveModuleChangeAffect(after);
            if (affectInfo.inline) {
                const suffixIds = [];
                document.querySelectorAll('#chat .mes').forEach(el => {
                    const id = Number(el.getAttribute('mesid'));
                    if (!Number.isNaN(id) && id >= Number(mesId)) suffixIds.push(id);
                });
                if (suffixIds.length > 0) checkRenderCurrentMessageContext(suffixIds, true);
            }
        } else {
            scheduleMsgBottom('single', mesId);
        }
    } else if (genName === IMAGE_GEN_NAME || genName === VOICE_GEN_NAME) {
        // 正文配图/配音：仅切激活方案指针（不写 generatedContentCache，事件会自动重渲行内卡片/胶囊）
        setActiveGeneratorSwipe(mesId, genName, outerSwipeId, nextId);
    } else {
        // 非模块：仅切指针（不渲染 UI，只影响注入提示词），并同步内存缓存
        setActiveGeneratorSwipe(mesId, genName, outerSwipeId, nextId);
        generatedContentCache.set(mesId, genName, versions[nextId] || '');
    }

    // 更新版本计数显示（若菜单仍打开）
    const counter = $(`.ccore-mes-menu [data-ccore-ver-counter="${genName}"]`);
    if (counter.length) {
        const newIndex = ids.indexOf(nextId);
        counter.text(`${newIndex >= 0 ? newIndex + 1 : '?'}\u200b/\u200b${ids.length}`);
    }
}

/**
 * 创建单个菜单按钮
 */
function createMenuButton(action, icon, title, disabled, triggerButton, mesId) {
    // 提取 generatorName 用于 data-generator 属性
    let generatorName = 'modules';
    if (action.startsWith('generate:')) {
        generatorName = action.substring('generate:'.length);
    } else if (action === 'regenerate') {
        generatorName = 'modules';
    } else {
        generatorName = null; // 非生成按钮不加 data-generator
    }

    const btn = $('<div>')
        .attr('title', disabled ? `${title}（需开启异步模块存储）` : title)
        .attr('data-i18n', `[title]${title}`)
        .addClass(`${MENU_BTN_CLASS} interactable`)
        .attr('tabindex', '0')
        .attr('role', 'button');

    if (generatorName) {
        btn.attr('data-generator', generatorName);
    }

    btn.css({
            cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.4 : 0.7,
        })
        .html(`<i class="fa-solid ${icon}"></i>`);

    if (!disabled) {
        btn.hover(
            function () { $(this).css('opacity', 1); },
            function () { $(this).css('opacity', 0.7); }
        );

        btn.on('click', (e) => {
            e.stopPropagation();
            // generate 操作不关闭菜单，让按钮自身显示生成状态
            const isGenerate = action === 'regenerate' || action.startsWith('generate:');
            if (!isGenerate) {
                closeInlineMenu();
            }
            onMenuAction(action, triggerButton, mesId, btn);
        });
    }

    // 菜单重建后按 taskRegistry 恢复生成按钮状态（修复：收起菜单再展开，生成中/结果态丢失）
    if (generatorName && !disabled) {
        let task = null;
        taskRegistry.forEach(t => {
            if (t.mesId === mesId && t.generatorName === generatorName) task = t;
        });
        if (task) {
            if (task.status === 'running') {
                setRegenButtonState(btn, STATE.LOADING, generatorName, mesId);
            } else if (task.status === 'success') {
                setRegenButtonState(btn, STATE.SUCCESS, generatorName, mesId);
            } else if (task.status === 'error') {
                setRegenButtonState(btn, STATE.ERROR, generatorName, mesId);
            } else {
                setRegenButtonState(btn, STATE.IDLE, generatorName, mesId);
            }
        }
    }

    return btn;
}

/**
 * 关闭菜单
 */
function closeInlineMenu() {
    if (outsideClickHandler) {
        document.removeEventListener('pointerdown', outsideClickHandler, true);
        outsideClickHandler = null;
    }
    if (currentMenu) {
        currentMenu.remove();
        currentMenu = null;
    }
    currentMenuMesId = null;
    if (currentTrigger) {
        // 恢复 Cc 默认样式（按任务数决定显示数字或 Cc，避免覆盖任务计数）
        _updateCcButtonText(currentTrigger);
        currentTrigger.css({ backgroundColor: '', borderColor: '', color: '' });
    }
    currentTrigger = null;
}

/**
 * 菜单项动作分发
 * @param {string} action
 * @param {jQuery} triggerButton - Cc 触发器
 * @param {number} mesId
 * @param {jQuery} [clickedBtn] - 被点击的菜单按钮（generate 操作传入，用于显示状态）
 */
async function onMenuAction(action, triggerButton, mesId, clickedBtn) {
    // generate:xxx — 生成其他内容(xxx = generator.name)
    if (action.startsWith('generate:')) {
        const generatorName = action.substring('generate:'.length);
        await onRegenerate(clickedBtn, mesId, generatorName);
        return;
    }

    // edit:xxx — 编辑其他生成内容(xxx = generator.name)
    if (action.startsWith('edit:')) {
        const generatorName = action.substring('edit:'.length);
        await onEditGeneratedContent(mesId, generatorName);
        return;
    }

    // continue:xxx — 继续生成其他内容(xxx = generator.name)
    if (action.startsWith('continue:')) {
        const generatorName = action.substring('continue:'.length);
        onContinueGenerate(mesId, generatorName);
        return;
    }

    switch (action) {
        case 'regenerate':
            await onRegenerate(clickedBtn, mesId);
            break;
        case 'edit':
            onEditModules(mesId);
            break;
        case 'continue':
            onContinueGenerate(mesId);
            break;
        case 'relocateAfterBody':
            onRelocateAfterBodyToFloor(mesId);
            break;
        case 'voice_queue_all': {
            const outerSwipeId = getOuterSwipeId(mesId);
            const activeVoice = getActiveVoicePlan(mesId, outerSwipeId);
            if (!activeVoice) {
                showToast('当前楼层尚无配音方案，请先执行「生成配音规划」', 'info');
                break;
            }
            if (getFloorVoiceBatchState(mesId, outerSwipeId, activeVoice.planSwipeId)?.running) {
                abortFloorVoiceBatch(mesId, outerSwipeId, activeVoice.planSwipeId);
            } else {
                synthesizeEmptyFloorVoiceSlots(mesId, outerSwipeId, activeVoice.planSwipeId);
            }
            break;
        }
        case 'voice_seq_play': {
            if (isFloorSequencePlaying(mesId)) {
                stopFloorSequence();
                break;
            }
            const outerSwipeId = getOuterSwipeId(mesId);
            const activeVoice = getActiveVoicePlan(mesId, outerSwipeId);
            if (!activeVoice) {
                showToast('当前楼层尚无配音方案，请先执行「生成配音规划」', 'info');
                break;
            }
            playFloorSequence({
                mesId,
                outerSwipeId,
                planSwipeId: activeVoice.planSwipeId,
                ensureSynthesized: false,
            });
            break;
        }
        case 'deleteOuterSwipeAll':
            onDeleteOuterSwipeAll(mesId);
            break;
        case 'summary':
            onSummaryPanel();
            break;
    }
}

/**
 * 「归位 after_body 到 floor」：把当前楼层正文中 outputPosition==='after_body' 的模块原文
 * 从正文删除（真移动，需保存 chat），写入 floor generators['modules'][当前outerSwipe]：
 *   无版本 → appendGeneratorContent 新增（自动激活）；有版本 → 追加到当前激活版本底部。
 * 走 floorModuleStore 写操作收口触发 FLOOR_MODULES_UPDATED_EVENT 刷新 UI/缓存。
 * @param {number} mesId
 */
function onRelocateAfterBodyToFloor(mesId) {
    const message = chat[mesId];
    if (!message) return;
    const text = message.mes || message.content || '';
    if (!text) return;

    // 1. 解析正文模块，筛顶层 outputPosition==='after_body'
    const parsed = parseNestedModules(text);
    if (!parsed || parsed.length === 0) {
        showToast(`#${mesId} 正文中未检测到模块`, 'warning');
        return;
    }
    const cfgByName = new Map((configManager.getModules() || []).map(m => [m.name, m]));
    // 只处理顶层（level===0）after_body 模块；嵌套子模块属于父模块内部，不单独移
    const targets = parsed
        .filter(m => m.level === 0 && cfgByName.get(m.moduleName)?.outputPosition === 'after_body')
        .sort((a, b) => a.startIndex - b.startIndex);
    if (targets.length === 0) {
        showToast(`#${mesId} 未检测到 after_body 模块`, 'warning');
        return;
    }

    // 2. 从正文删除（从后往前删，前部索引不受后部删除影响）
    const movedRaw = targets.map(t => text.substring(t.startIndex, t.endIndex + 1));
    let newText = text;
    for (let i = targets.length - 1; i >= 0; i--) {
        const t = targets[i];
        newText = newText.slice(0, t.startIndex) + newText.slice(t.endIndex + 1);
    }
    if (newText === text) {
        showToast(`#${mesId} 未能从正文移除 after_body 模块`, 'warning');
        return; // 无实际删除
    }

    // 3. 更新正文（同步当前外层 swipe，防止切回 swipe 原文复活或指纹不一致） + 保存聊天
    const outerSwipeId = Number(message.swipe_id ?? 0);
    message.mes = newText;
    if (Array.isArray(message.swipes) && Number.isInteger(outerSwipeId) && outerSwipeId >= 0 && outerSwipeId < message.swipes.length) {
        message.swipes[outerSwipeId] = newText;
    }
    saveChatDebounced();

    // 4. 写入 floor：无版本→新增；有版本→追加到当前激活版本底部
    const newRaw = movedRaw.join('\n');
    const versions = readAllGeneratorContents(mesId, 'modules', outerSwipeId, { includeEmpty: true });
    if (versions && Object.keys(versions).length > 0) {
        const active = getActiveGeneratorSwipe(mesId, 'modules', outerSwipeId);
        const existing = readGeneratorContent(mesId, 'modules', outerSwipeId, active) || '';
        overwriteGeneratorContent(mesId, 'modules', outerSwipeId, existing.replace(/\s+$/, '') + '\n' + newRaw);
    } else {
        appendGeneratorContent(mesId, 'modules', outerSwipeId, newRaw);
    }
    // 外置分体式聊天：同步刷新该 swipe 的 fp4 与 _origin 正文线索
    externalChatStore.refreshFloorSwipeFingerprint(mesId, outerSwipeId);

    // 5. 正文变更补充失效（floor 写入已由 FLOOR_MODULES_UPDATED_EVENT 刷新该层）
    invalidateOccurrence(getChatCacheKey(), 'chatText', mesId);
    markSnapshotDirty(mesId);

    // 6. ⚠️ 已注释：renderCurrentMessageContext(mesId, true) 强制重建该层正文会带来别的问题
    //（force 重建 .mes_text 影响 JS-Slash 等挂载节点）。正文删除模块原文的更新
    // 依赖后续事件/刷新自然覆盖；floor 写入已由 FLOOR_MODULES_UPDATED_EVENT 刷新该层消息底部。
    // try { renderCurrentMessageContext(mesId, true); } catch (err) { errorLog(...); }

    infoLog(LOG_TAG, `楼层 ${mesId} 转移 ${targets.length} 个 after_body 模块到 floor`);
    showToast(`已转移 #${mesId} 的 after_body 模块到 floor（${targets.length} 个）`, 'success');
}

// 生成弹窗「上次选择」记忆（按场景 = 模块/各 generator 分开，localStorage 跨聊天保留）
const PROMPT_DIALOG_MEMO_KEY = 'ccore_prompt_dialog_memo';

/** 读取某场景上次的弹窗选择 { tags: string[], group: string } */
function _readPromptDialogMemo(scope) {
    try {
        const all = JSON.parse(localStorage.getItem(PROMPT_DIALOG_MEMO_KEY) || '{}');
        const memo = all && all[scope];
        return memo && typeof memo === 'object' ? memo : null;
    } catch {
        return null;
    }
}

/** 保存某场景本次的弹窗选择 */
function _writePromptDialogMemo(scope, memo) {
    try {
        const all = JSON.parse(localStorage.getItem(PROMPT_DIALOG_MEMO_KEY) || '{}');
        all[scope] = memo;
        localStorage.setItem(PROMPT_DIALOG_MEMO_KEY, JSON.stringify(all));
    } catch {
        // localStorage 不可用/配额满：忽略，不影响生成
    }
}

/**
 * 弹窗宿主抽象：小 Cc 在 ST 主文档里用 ST Popup（保持原生样式）；
 * 番外等 iframe 宿主传 hostDoc，改用 IframeDialog（与阅读器同一套 iframe 样式）。
 * @param {Document} [hostDoc] 宿主的 document；缺省 = ST 主文档
 */
function createDialogHost(hostDoc) {
    const doc = hostDoc || document;
    return { doc, win: doc.defaultView || window, isIframe: doc !== document };
}

/**
 * 按宿主打开「确定 / 取消」弹窗，返回是否点了确定。
 * @param {{doc:Document, isIframe:boolean}} host
 * @param {jQuery} $body 弹窗正文（jQuery 节点，iframe 宿主会被 adopt 进去）
 * @param {string} title
 * @param {string} okText
 * @returns {Promise<boolean>}
 */
function openHostConfirm(host, $body, title, okText, popupClass = '') {
    if (!host.isIframe) {
        return createStyledPopup($body, POPUP_TYPE.CONFIRM, title, { okButton: okText, cancelButton: '取消' }, popupClass ? [popupClass] : [])
            .show()
            .then(result => result === POPUP_RESULT.AFFIRMATIVE);
    }
    return new Promise((resolve) => {
        const dlg = new IframeDialog(host.doc);
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            resolve(value);
        };
        dlg.open({
            title,
            content: '',
            onClose: () => finish(false),
            buttons: [
                { text: '取消', className: 'btn-secondary', onClick: () => { finish(false); dlg.close(); } },
                { text: okText, className: 'btn-primary', onClick: () => { finish(true); dlg.close(); } },
            ],
        });
        // 提示词弹窗内容较长（标签/搜索/多行输入），比默认宽度放宽一些
        const contentEl = dlg.dialogElement?.querySelector('.iframe-dialog-content');
        if (contentEl) contentEl.style.width = 'min(92%, 700px)';
        // 节点从主文档 adopt 进 iframe：事件监听随节点保留
        const bodyEl = dlg.dialogElement?.querySelector('.iframe-dialog-body');
        if (bodyEl && $body[0]) bodyEl.appendChild($body[0]);
    });
}

/**
 * 生成前弹窗让用户临时修改「追加指令」提示词（ST Popup + textarea，样式保持一致）。
 * 确认后返回修改后的提示词；取消/关闭/失败返回 null（调用方应中止本次生成）。
 * 留空时提示并回退默认（pipeline 模式必须要有生成指令，空值无法组装）。
 * @param {string} defaultPrompt 默认填入的「默认生成提示词」
 * @param {Array} [promptGroups] 提示词组 [{ id, name, role, prompt }]
 * @param {boolean} [allowNone] 是否允许「不使用提示词组」（生成内容默认走自身 prompts，不预选默认组）
 * @param {{prefix?:string, suffix?:string}} [affixes] 选中组后与前后置提示词组合再填入
 * @param {{mesId?:number, title?:string}} [meta] 弹窗顶部元信息（楼层号 / 生成内容名）
 * @param {'current'|'prev'} [defaultAnchor] 楼层记忆默认项：模块必须用 'prev'（=原逻辑，目标层前一楼），生成内容用 'current'
 * @param {Document} [hostDoc] 弹窗宿主的 document（iframe 内调用时传入，改用 IframeDialog）
 * @returns {Promise<{prompt:string, role:string|null}|null>} 确认返回 {prompt, role}；取消/关闭返回 null
 */
async function _askPromptBeforeGenerate(defaultPrompt, promptGroups = [], allowNone = false, affixes = null, meta = null, defaultAnchor = 'current', hostDoc = null) {
    const host = createDialogHost(hostDoc);
    /** 弹窗内小按钮的宿主样式类：ST Popup 用 menu_button，iframe 内用 btn-secondary */
    const btnClass = host.isIframe ? 'btn-secondary' : 'menu_button';
    // 两级选择候选：组 [{ id, name, role, prompts: [candidate...] }]
    const candidateGroups = Array.isArray(promptGroups)
        ? promptGroups.filter(g => g && g.id && Array.isArray(g.prompts))
        : [];
    const allEntries = [];
    for (const g of candidateGroups) {
        // generator 类型组（或显式启用 alwaysApplyAffixes 的配图/配音任务）套前后置提示词
        const compose = g.type === 'generator' || Boolean(meta?.alwaysApplyAffixes);
        for (const p of g.prompts) {
            const entryId = p.promptId || p.id || `${g.id}:${allEntries.length}`;
            allEntries.push({
                ...p,
                id: entryId,
                promptId: p.promptId || (p.id || ''),
                groupId: g.id,
                groupName: g.name || '',
                groupRole: g.role || 'user',
                name: p.name || p.label || '（未命名）',
                prompt: p.content ?? p.prompt ?? '',
                role: p.role || g.role || 'user',
                compose,
            });
        }
    }
    // 选中条目填入正文：compose=true 的条目套前后置提示词，空行分隔；其余原样
    const withAffixes = (g) => {
        if (!g) return '';
        if (!g.compose) return g.prompt || '';
        return [affixes?.prefix, g.prompt, affixes?.suffix]
            .filter(s => typeof s === 'string' && s.trim())
            .join('\n\n');
    };
    // 扁平候选列表（按 id 查找用）；promptItems 为当前展示池（当前组 / 全库搜索）
    const groups = allEntries;
    const groupItems = [];
    let promptItems = [];
    // 本次弹窗里选中的提示词 id（用于记录生成来源；未选则为 null）
    let pickedPromptId = null;
    // 默认勾选「全库搜索」：搜索范围为当前配置选中的全部提示词组
    let searchAllGroups = true;

    // 原生下拉的宽度会按最长选项撑开，超长名称截断显示，避免溢出弹窗
    const shortLabel = (name, max = 24) => {
        const s = String(name || '');
        return s.length > max ? `${s.slice(0, max)}…` : s;
    };
    // 下拉选项附标签（内容提示词才有 tags），便于在收起状态下区分同名条目
    // 返回原生元素：候选多时批量塞进 fragment 再一次性挂载，避免逐个触发重排
    const makeOption = (g) => {
        const tags = Array.isArray(g.tags) ? g.tags.filter(Boolean) : [];
        const suffix = tags.length ? ` · ${tags.join(' / ')}` : '';
        const opt = host.doc.createElement('option');
        opt.value = String(g.promptId || g.id);
        const prefix = searchAllGroups ? `${g.groupName || ''} · ` : '';
        opt.title = `${prefix}${g.name}${tags.length ? `（${tags.join('、')}）` : ''}`;
        opt.textContent = `${shortLabel(`${prefix}${g.name}`)}${suffix}`;
        return opt;
    };

    // 第一级：提示词组下拉
    const $groupSel = $('<select>')
        .css({
            flex: '0 1 80px',
            width: '80px',
            minWidth: '0',
            maxWidth: '80px',
            boxSizing: 'border-box',
            margin: '0',
            fontSize: '12px',
            lineHeight: '1.2',
            padding: '3px 4px',
            height: '28px',
        })
        .prop('disabled', searchAllGroups);
    // 第二级：提示词下拉
    const $groupSelect = $('<select>')
        .css({
            flex: '1',
            minWidth: '0',
            maxWidth: '100%',
            boxSizing: 'border-box',
            margin: '0',
            // 压缩原生下拉的行高，避免条目多时展开超出可视窗口
            fontSize: '12px',
            lineHeight: '1.2',
            padding: '3px 6px',
            height: '28px',
        });

    // 标签筛选：单选（与编辑器一致）：''=全部 / '__untagged__'=未打标签 / 具体标签名
    // 搜索词与标签是 AND 关系
    const allTags = collectPromptTags(allEntries);
    const hasUntagged = hasUntaggedPrompt(allEntries);
    // 恢复该场景上次的标签筛选（已不存在的标签忽略；兼容旧版 { tags: [...] } 多选记忆）
    const memoScope = meta?.genName || 'modules';
    const memo = _readPromptDialogMemo(memoScope);
    const memoTag = typeof memo?.tag === 'string'
        ? memo.tag
        : (Array.isArray(memo?.tags) && memo.tags.length === 1 ? memo.tags[0] : '');
    let activeTag = memoTag === PROMPT_FILTER_UNTAGGED
        ? (hasUntagged ? memoTag : '')
        : (allTags.includes(memoTag) ? memoTag : '');
    let keyword = '';
    // 结果池当前展示的候选（受搜索/标签筛选影响），供「随机」按钮取池
    let visibleCandidates = [];

    // 默认/上次选中的提示词 → 决定初始组；默认条目标记 isDefault（模块默认项）
    const defaultPromptId = String(meta?.defaultPromptId || '');
    const defaultEntry = defaultPromptId
        ? allEntries.find(e => String(e.promptId || e.id) === defaultPromptId)
        : null;
    if (defaultEntry) defaultEntry.isDefault = true;
    const memoEntry = memo?.group
        ? allEntries.find(e => String(e.id) === String(memo.group) || String(e.promptId) === String(memo.group))
        : null;
    let activeGroupId = (defaultEntry || memoEntry)?.groupId || candidateGroups[0]?.id || '';
    const computePromptPool = () => {
        promptItems = searchAllGroups
            ? allEntries
            : allEntries.filter(e => e.groupId === activeGroupId);
    };
    computePromptPool();
    const rebuildGroupSelOptions = () => {
        const frag = host.doc.createDocumentFragment();
        if (candidateGroups.length === 0) {
            const ph = host.doc.createElement('option');
            ph.value = '';
            ph.textContent = '无可选提示词组';
            frag.appendChild(ph);
            $groupSel[0].replaceChildren(frag);
            $groupSel.val('');
            return;
        }
        candidateGroups.forEach(g => {
            const opt = host.doc.createElement('option');
            opt.value = String(g.id);
            opt.title = g.name || '';
            opt.textContent = shortLabel(g.name || '（未命名组）', 5);
            frag.appendChild(opt);
        });
        $groupSel[0].replaceChildren(frag);
        $groupSel.val(activeGroupId);
    };
    /** 切换组 / 全库搜索后刷新第二级候选池 */
    const updatePromptPool = () => {
        computePromptPool();
        lastOptionsKey = null;
        rebuildGroupSelect();
    };

    /** 提示词条目可搜索字段：与编辑器一致（label/source/content/tags，弹窗里对应 name/source/prompt/tags） */
    const PROMPT_ITEM_SEARCH_FIELDS = ['name', 'source', 'prompt', 'tags'];
    const matchesItem = (g) => matchesPromptTag(g, activeTag)
        && matchesPromptKeyword(g, keyword, PROMPT_ITEM_SEARCH_FIELDS);
    // 搜索结果列表的渲染函数（定义在下方，由 rebuildGroupSelect 调用）
    let refreshMatchList = () => {};
    // 左列（搜索框 + 标签池）引用：结果池据此锁高度
    let leftColRef = null;
    /** 结果池高度锁定为左列高度（内容超出时内部滚动），保证右侧不超出左列 */
    const syncResultHeight = () => {
        // 未显示，或左列只有搜索框（高度太矮）时，交给内容自然高度 + 上限
        if (!leftColRef || $matchBox.css('display') === 'none' || leftColRef.children().length < 2) {
            $matchBox.css({ height: '', maxHeight: '132px' });
            return;
        }
        const h = leftColRef.outerHeight();
        // 同时覆盖 max-height：iframe 里 .cc-tag-pool 的 132px 上限会压过内联 height
        if (h > 0) $matchBox.css({ height: `${h}px`, maxHeight: `${h}px` });
        else $matchBox.css({ height: '', maxHeight: '132px' });
    };

    // 选项只在筛选条件变化时重建（仅切换选中项时只刷新结果池，省掉整份下拉重建）
    let lastOptionsKey = null;
    const rebuildGroupSelect = () => {
        const prev = String($groupSelect.val() ?? '');
        const visiblePromptItems = promptItems.filter(matchesItem);
        const visibleGroupItems = activeTag ? [] : groupItems.filter(matchesItem);
        const optionsKey = `${activeGroupId}\u0000${searchAllGroups ? 'all' : 'group'}\u0000${keyword}\u0000${activeTag}`;
        // 结果池顺序与 refreshMatchList 一致（内容提示词 → 提示词组）
        visibleCandidates = [...visiblePromptItems, ...visibleGroupItems];

        if (optionsKey !== lastOptionsKey) {
            const frag = host.doc.createDocumentFragment();
            const placeholder = host.doc.createElement('option');
            placeholder.value = '';
            placeholder.textContent = allowNone ? '不使用提示词（清空）' : '— 选择提示词 —';
            frag.appendChild(placeholder);

            if (visibleGroupItems.length && visiblePromptItems.length) {
                // 内容提示词在前（与结果池/编辑器顺序一致），提示词组在后
                const g2 = host.doc.createElement('optgroup');
                g2.label = '内容提示词';
                visiblePromptItems.forEach(g => g2.appendChild(makeOption(g)));
                const g1 = host.doc.createElement('optgroup');
                g1.label = '提示词组';
                visibleGroupItems.forEach(g => g1.appendChild(makeOption(g)));
                frag.append(g2, g1);
            } else if (visiblePromptItems.length || visibleGroupItems.length) {
                [...visiblePromptItems, ...visibleGroupItems].forEach(g => frag.appendChild(makeOption(g)));
            } else {
                const none = host.doc.createElement('option');
                none.value = '';
                none.disabled = true;
                none.textContent = '无匹配条目';
                frag.appendChild(none);
            }

            $groupSelect[0].replaceChildren(frag);
            lastOptionsKey = optionsKey;
        }

        // 原选择仍可见则保留；被筛掉则回到占位（不动 textarea，避免丢失用户改动）
        const stillVisible = $groupSelect.find('option')
            .filter((_, el) => String(el.value) === prev && !el.disabled).length > 0;
        // 选择被筛掉 → 不再记来源（否则会记录一条界面上已不存在的条目）
        if (!(stillVisible && prev)) pickedPromptId = null;
        $groupSelect.val(stillVisible && prev ? prev : '');
        // 把候选直接列出来（下拉框是收起的，不列出就看不到筛选结果）
        refreshMatchList(visibleGroupItems, visiblePromptItems);
    };
    rebuildGroupSelOptions();
    rebuildGroupSelect();

    // 小胶囊样式：iframe 内复用 editor-shell 的标签池样式（.cc-tag-pool-chip）；
    // ST Popup 内没有这套 CSS，退回内联样式。
    // 用原生元素版本：结果池可能有上百条，逐条建 jQuery 对象 + 逐条挂载会明显变慢
    const applyChipStyleEl = (el, active) => {
        if (!el) return;
        if (host.isIframe) {
            el.classList.add('cc-tag-pool-chip');
            el.classList.toggle('selected', active);
            return;
        }
        Object.assign(el.style, {
            padding: '2px 8px',
            fontSize: '11px',
            lineHeight: '1.4',
            borderRadius: '999px',
            cursor: 'pointer',
            userSelect: 'none',
            border: active
                ? '1px solid var(--ccore-host-accent-border)'
                : '1px solid var(--ccore-host-border)',
            background: active ? 'var(--ccore-host-accent-soft)' : 'transparent',
            color: 'inherit',
            fontWeight: active ? '600' : '400',
        });
    };
    const applyChipStyle = ($chip, active) => applyChipStyleEl($chip?.[0], active);

    // 标签 chips（单选 = 精确匹配）；「全部」清空筛选。仅当存在标签时显示
    let $tagBar = null;
    if (allTags.length) {
        // 细框把标签筛选圈起来，避免和下方的搜索结果混淆
        $tagBar = $('<div>');
        if (host.isIframe) {
            // 复用 editor-shell 的标签池（细边框 + 内边距 + 背景 + 高度上限）
            $tagBar.addClass('cc-tag-pool');
        } else {
            $tagBar.css({
                display: 'flex',
                flexWrap: 'wrap',
                gap: '4px',
                alignItems: 'center',
                alignContent: 'flex-start',
                padding: '6px',
                maxHeight: '132px',
                overflowY: 'auto',
                border: '1px solid var(--ccore-host-border)',
                borderRadius: '6px',
            });
        }
        // 全部 / 未打标签 / 各标签（与编辑器同一顺序）
        const chipDefs = [{ value: '', text: '全部' }];
        if (hasUntagged) chipDefs.push({ value: PROMPT_FILTER_UNTAGGED, text: '未打标签' });
        allTags.forEach(t => chipDefs.push({ value: t, text: t }));
        const $chips = chipDefs.map(def => $('<span>').text(def.text).attr('title', def.text).on('click', () => {
            activeTag = def.value;
            syncChips();
            rebuildGroupSelect();
        }));
        const syncChips = () => $chips.forEach(($chip, i) => applyChipStyle($chip, chipDefs[i].value === activeTag));
        $tagBar.append($('<span>').text('标签').css({ fontSize: '12px', marginRight: '2px' }), ...$chips);
        syncChips();
    }

    // 搜索框：按条目名/正文/标签过滤（与标签筛选 AND；与编辑器同一口径）
    const $searchInput = $('<input type="search">')
        .addClass('text_pole')
        .attr({ placeholder: '搜索提示词…', spellcheck: 'false' })
        .css({ flex: '1 1 0', minWidth: '0', height: '28px', margin: '0', boxSizing: 'border-box', fontSize: '12px' })
        .on('input', () => {
            keyword = String($searchInput.val() || '');
            rebuildGroupSelect();
        });

    // 结果池：与标签池同款细框，前面带「结果」标签；常显（无筛选时按编辑器顺序列出全部）
    const $matchLabel = $('<span>').text('结果').css({ fontSize: '12px', marginRight: '2px' });
    const $matchBox = $('<div>').css({ display: 'none', flex: '1 1 0', minWidth: '0', boxSizing: 'border-box' });
    if (host.isIframe) {
        // 复用 editor-shell 的池样式（细边框 + 内边距 + 背景 + 高度上限）
        $matchBox.addClass('cc-tag-pool');
    } else {
        $matchBox.css({
            flexWrap: 'wrap',
            gap: '4px',
            alignItems: 'center',
            alignContent: 'flex-start',
            padding: '6px',
            maxHeight: '132px',
            overflowY: 'auto',
            border: '1px solid var(--SmartThemeBorderColor, rgba(128,128,128,0.5))',
            borderRadius: '6px',
        });
    }
    $matchBox.append($matchLabel);
    // 条目点击走事件委托：候选多时不必为每条 chip 单独绑定处理器
    $matchBox.on('click', '[data-prompt-id]', (e) => {
        const id = e.currentTarget.getAttribute('data-prompt-id');
        if (id === null) return;
        // change 处理器内部会刷新结果池的选中底色
        $groupSelect.val(id).trigger('change');
    });
    refreshMatchList = (groupMatches, promptMatches) => {
        const filtering = !!(keyword.trim() || activeTag);
        const box = $matchBox[0];
        // 只清结果，保留「结果」标签
        box.replaceChildren($matchLabel[0]);
        // 结果池常显：按编辑器列表顺序（内容提示词 → 提示词组）列出全部
        $matchBox.css('display', 'flex');
        const all = [...promptMatches, ...groupMatches];
        if (!all.length) {
            // 一条候选都没有（如模块且未配置提示词组）时仍隐藏，避免空池干扰
            $matchBox.css('display', 'none');
            syncResultHeight();
            if (!filtering) return;
            $matchBox.css('display', 'flex');
            const empty = host.doc.createElement('span');
            empty.textContent = '无匹配条目';
            empty.style.fontSize = '11px';
            empty.style.opacity = '0.7';
            box.appendChild(empty);
            syncResultHeight();
            return;
        }
        // 先全部建在 fragment 里（脱离文档），最后一次性挂载，只触发一次布局
        const selectedVal = String($groupSelect.val() ?? '');
        const frag = host.doc.createDocumentFragment();
        all.forEach((g) => {
            const chip = host.doc.createElement('span');
            const tags = Array.isArray(g.tags) ? g.tags.filter(Boolean) : [];
            // 按具体标签筛选时不重复显示该标签，只显示其余标签；「全部」时全部显示
            const shownTags = (activeTag && activeTag !== PROMPT_FILTER_UNTAGGED)
                ? tags.filter(t => t !== activeTag)
                : tags;
            chip.title = shownTags.length ? `${g.name}（${shownTags.join('、')}）` : g.name;
            chip.setAttribute('data-prompt-id', String(g.id));
            Object.assign(chip.style, {
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                maxWidth: '100%',
                overflow: 'hidden',
            });
            // 名称（超长省略）
            const nameEl = host.doc.createElement('span');
            nameEl.textContent = g.name;
            Object.assign(nameEl.style, {
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
            });
            chip.appendChild(nameEl);
            // 该条目的其余标签（筛选中的标签不重复显示），弱化显示在名称右侧
            if (shownTags.length) {
                const tagEl = host.doc.createElement('span');
                tagEl.textContent = shownTags.join(' / ');
                Object.assign(tagEl.style, {
                    flex: '0 0 auto',
                    fontSize: '10px',
                    opacity: '0.7',
                });
                chip.appendChild(tagEl);
            }
            applyChipStyleEl(chip, String(g.id) === selectedVal);
            frag.appendChild(chip);
        });
        box.appendChild(frag);
        syncResultHeight();
    };
    rebuildGroupSelect();

    const $roleSelect = $('<select>')
        .css({ flex: '0 0 82px', width: '82px', minWidth: '0', maxWidth: '82px', margin: '0', boxSizing: 'border-box', fontSize: '12px', lineHeight: '1.2', padding: '3px 4px', height: '28px' })
        .append('<option value="user">user</option>')
        .append('<option value="assistant">assistant</option>')
        .append('<option value="system">system</option>')
        .val('user');

    // 随机：从「结果池」当前展示的候选里随机挑一条并应用（等同点击该 chip）
    const $randomBtn = $('<button>')
        .attr('type', 'button')
        .addClass(btnClass)
        .text('随机')
        .attr('title', '从当前结果池随机选一条提示词')
        .css({
            fontSize: '11px',
            padding: '2px 8px',
            height: '28px',
            margin: '0',
            boxSizing: 'border-box',
            flex: '0 0 auto',
            width: 'auto',
            minWidth: 'max-content',
            whiteSpace: 'nowrap',
        })
        .on('click', () => {
            if (!visibleCandidates.length) {
                showToast.info?.('当前没有可随机的提示词');
                return;
            }
            // 候选多于一条时排除当前已选项，避免连点随机反复选中同一条
            const cur = String($groupSelect.val() ?? '');
            const pool = visibleCandidates.length > 1
                ? visibleCandidates.filter(g => String(g.id) !== cur)
                : visibleCandidates;
            const pick = pool[Math.floor(Math.random() * pool.length)];
            $groupSelect.val(String(pick.id)).trigger('change');
        });

    // 角色宏选择：配置了选项时出现，选择本次生成使用的 {{char}} 替代文本（含原生角色名）
    // 模块按 modules、每个生成内容按 generator 名各自独立记忆所选条目
    let $charMacroGroup = null;
    const macroCfg = getCharMacroConfig();
    const charMacroScope = meta?.genName && meta.genName !== 'modules' ? meta.genName : 'modules';
    if (macroCfg.options.some(t => String(t || '').trim())) {
        const $charMacroSelect = $('<select>')
            .css({
                flex: '1 1 auto',
                minWidth: '0',
                boxSizing: 'border-box',
                margin: '0',
                fontSize: '12px',
                lineHeight: '1.2',
                padding: '3px 6px',
                height: '28px',
            })
            .attr('title', translate('ccore_char_macro_menu_title'))
            .append($('<option>').val('-1').text(translate('ccore_char_macro_native')));
        macroCfg.options.forEach((t, idx) => {
            const text = String(t || '');
            if (!text.trim()) return;
            $charMacroSelect.append($('<option>').val(String(idx)).attr('title', text).text(shortLabel(text)));
        });
        // 该场景当前生效项：模块看 modulesActiveIndex；生成内容优先自己的，未设置则回退旧版共用项
        const ownIdx = charMacroScope === 'modules'
            ? macroCfg.modulesActiveIndex
            : macroCfg.activeByGenerator?.[charMacroScope];
        const active = Number.isInteger(ownIdx)
            ? ownIdx
            : (charMacroScope === 'modules' ? macroCfg.modulesActiveIndex : macroCfg.activeIndex);
        const activeValid = Number.isInteger(active) && active >= 0 && active < macroCfg.options.length
            && String(macroCfg.options[active] || '').trim();
        $charMacroSelect.val(activeValid ? String(active) : '-1');

        $charMacroGroup = $('<div>')
            .css({ display: 'flex', alignItems: 'center', gap: '4px', flex: '1 1 0', minWidth: '0' })
            .append(
                $('<span>')
                    .text('char名')
                    .css({ fontSize: '12px', whiteSpace: 'nowrap' }),
                $charMacroSelect,
            );
    }

    // 第一行：提示词组下拉 + 提示词下拉 + 消息角色下拉；第二行：全库搜索 + char名 + 楼层记忆 + 引用 + 重置
    const fieldLabelCss = { fontSize: '12px', whiteSpace: 'nowrap', flex: '0 0 auto' };
    $groupSel.on('change', () => {
        activeGroupId = String($groupSel.val() || '');
        if (searchAllGroups) return;
        updatePromptPool();
    });
    const $groupRow = $('<div>')
        .css({ display: 'flex', alignItems: 'center', gap: '6px', margin: '0', width: '100%', boxSizing: 'border-box' })
        .append(
            $('<span>').text('组').css(fieldLabelCss), $groupSel,
            $('<span>').text('提示词').css(fieldLabelCss), $groupSelect, $roleSelect,
        );
    // 没有任何候选时不显示随机按钮（点了也只会提示空池）
    if (allEntries.length) $groupRow.append($randomBtn);

    const $fieldRow = $('<div>')
        .css({ display: 'flex', flexWrap: 'nowrap', alignItems: 'center', gap: '8px', margin: '0', width: '100%', boxSizing: 'border-box' });
    const $globalSearchCb = $('<input type="checkbox">')
        .prop('checked', searchAllGroups)
        .on('change', (e) => {
            searchAllGroups = !!e.target.checked;
            $groupSel.prop('disabled', searchAllGroups);
            updatePromptPool();
        });
    const $globalSearchLabel = $('<label>')
        .css({ display: 'flex', alignItems: 'center', gap: '4px', flex: '0 0 auto', fontSize: '12px', whiteSpace: 'nowrap', cursor: 'pointer' })
        .attr('title', '搜索范围为当前配置选中的全部提示词组')
        .append($globalSearchCb, $('<span>').text('全库搜索'));
    if ($charMacroGroup) $fieldRow.append($charMacroGroup);

    // module_data 锚点：仅影响本次生成里 {{CONTINUITY_MODULE_DATA}} 的取数楼层（不改世界书内容）。
    // 默认=按原逻辑（生成期截断到目标层前一楼）；当前=含目标层自身；最新楼层/指定楼层用于「回忆视角」。
    const maxFloor = Math.max(0, (chat?.length || 1) - 1);
    const $anchorSelect = $('<select>')
        .css({ flex: '1 1 auto', minWidth: '0', margin: '0', boxSizing: 'border-box', fontSize: '12px', lineHeight: '1.2', padding: '3px 6px', height: '28px' })
        .append($('<option>').val('prev').text('默认'))
        .append($('<option>').val('current').text('当前'))
        .append($('<option>').val('latest').text('最新楼层'))
        .append($('<option>').val('custom').text('指定楼层…'))
        .val(defaultAnchor === 'prev' ? 'prev' : 'current');
    const $anchorInput = $('<input type="number">')
        .addClass('text_pole')
        .attr({ min: 0, max: maxFloor, step: 1 })
        .val(String(maxFloor))
        .css({ flex: '0 0 58px', margin: '0', fontSize: '12px', height: '28px', boxSizing: 'border-box' })
        .hide();
    $anchorSelect.on('change', () => {
        if ($anchorSelect.val() === 'custom') $anchorInput.show();
        else $anchorInput.hide();
    });
    $fieldRow.append(
        $('<div>')
            .css({ display: 'flex', alignItems: 'center', gap: '4px', flex: '1 1 0', minWidth: '0' })
            .append(
                $('<span>')
                    .text('楼层记忆')
                    .attr('title', '仅影响本次生成里 {{CONTINUITY_MODULE_DATA}} 取数的楼层，不改世界书')
                    .css(fieldLabelCss),
                $anchorSelect,
                $anchorInput,
            ),
    );

    const $textarea = $('<textarea>')
        .addClass('text_pole')
        .val(defaultPrompt || '')
        .css({
            width: '100%',
            minHeight: '120px',
            resize: 'vertical',
            boxSizing: 'border-box',
            fontFamily: 'monospace',
            fontSize: '13px',
        });

    // 选中内容提示词时直接填入正文；编辑区右上角「重置」只重置正文

    // 引用：生成内容始终显示（模块除外）。默认随机；点「选择引用」可跨楼层/swipe 多选具体版本
    let refsModeOn = false;
    let genRefSelections = [];
    const $refsSummary = $('<span>').css({
        fontSize: '11px',
        opacity: 0.75,
        whiteSpace: 'nowrap',
        // 宽度跟随文本（不撑满剩余空间）
        flex: '0 0 auto',
        minWidth: '0',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
    });
    const $refsBtn = $('<button>')
        .attr('type', 'button')
        .addClass(btnClass)
        .text('选择引用')
        .css({ fontSize: '11px', padding: '2px 8px', height: '28px', margin: '0', width: 'auto', minWidth: 'max-content', whiteSpace: 'nowrap' });
    const $refsControl = $('<div>')
        .css({ display: 'flex', alignItems: 'center', gap: '4px', flex: '0 0 auto', minWidth: '0' })
        .append($('<span>').text('引用').css(fieldLabelCss), $refsBtn, $refsSummary);
    // 生成弹窗里的引用状态：默认「当前」；番外版本显示「x版」，含跨聊天/角色资料引用时显示「x项」
    const updateRefsSummary = () => {
        const count = genRefSelections.length;
        const hasExternal = genRefSelections.some(s => s && s.kind);
        const text = count ? (hasExternal ? `${count}项` : `${count}版`) : (refsModeOn ? '当前' : '');
        // 文本为空时隐藏；非空时按文本长度占宽，剩余空间交回同一行其它控件
        $refsSummary.text(text).toggle(!!text);
    };
    const openRefsPicker = async () => {
        const targetFloor = Number.isFinite(Number(meta?.mesId)) ? Math.trunc(Number(meta.mesId)) : maxFloor;
        const targetOuter = chat?.[targetFloor]?.swipe_id ?? 0;
        // 默认引用来源选当前正在生成的生成内容（模块/配图等特殊 generator 没有番外，留空交给列表首个）
        const currentGenName = meta?.genName && !isSpecialGenerator(meta.genName) ? meta.genName : '';

        // 有序引用列表：番外来源行与外部引用（跨聊天 module_data / 角色资料）行按添加顺序混排
        const $rows = $('<div>')
            .css({ display: 'flex', flexDirection: 'column', gap: '6px' });
        /** @type {Array<{ t:'ref', state:Object, $row?:jQuery } | { t:'ext', pick:Object, $row?:jQuery }>} */
        const items = [];
        const refStates = () => items.filter(it => it.t === 'ref').map(it => it.state);
        const removeItem = (item) => {
            const i = items.indexOf(item);
            if (i >= 0) items.splice(i, 1);
            item.state?.panelEl?.remove();
            item.$row?.remove();
        };
        const mkSmallBtn = (text) => $('<button type="button">')
            .addClass(btnClass)
            .text(text)
            .css({ fontSize: '11px', height: '28px', width: 'auto', minWidth: 'max-content', padding: '0 8px' });
        /** 引用行统一的 ✕ 删除按钮 */
        const mkDelBtn = () => $('<button type="button">')
            .addClass(btnClass)
            .text('✕')
            .css({ fontSize: '11px', height: '28px', width: 'auto', minWidth: 'max-content', padding: '0 8px', marginLeft: 'auto' });

        const genNamesAt = (floor, outer) => listGeneratorsAtFloor(floor, outer).map(g => g.generatorName);
        const versionIdsAt = (floor, outer, genName) => {
            const item = listGeneratorsAtFloor(floor, outer).find(g => g.generatorName === genName);
            return item ? item.versionIds : [];
        };

        const buildRow = (item) => {
            const state = item.state;
            const $floor = $('<input type="number">')
                .addClass('text_pole')
                .attr({ min: 0, max: maxFloor, step: 1 })
                .css({ width: '62px', fontSize: '12px', height: '28px', boxSizing: 'border-box' })
                .val(String(state.floor));
            const $outer = $('<input type="number">')
                .addClass('text_pole')
                .attr({ min: 1, step: 1 })
                .css({ width: '54px', fontSize: '12px', height: '28px', boxSizing: 'border-box' })
                .val(String(state.outer + 1));
            const $gen = $('<select>')
                .css({ fontSize: '12px', height: '28px', flex: '1 1 90px', minWidth: '0', maxWidth: 'none' });
            // 多选下拉：点一下即切换选中，不需要 Ctrl/⌘
            // 面板挂到 body + position:fixed，避免被弹窗容器的 overflow 截断
            const $verBox = $('<div>').css({ position: 'relative', flex: '1 1 90px', minWidth: '0' });
            const $verBtn = $('<button type="button">')
                .addClass(btnClass)
                .text('选择版本')
                .css({ fontSize: '12px', height: '28px', width: '100%', minWidth: '0', padding: '0 8px' });
            const $verPanel = $('<div>')
                .css({
                    display: 'none',
                    position: 'fixed',
                    zIndex: 100000,
                    flexDirection: 'column',
                    gap: '4px',
                    minWidth: '140px',
                    maxWidth: '220px',
                    maxHeight: '220px',
                    overflowY: 'auto',
                    padding: '6px',
                    background: 'var(--SmartThemeBlurTintColor, #fff)',
                    border: '1px solid var(--SmartThemeBorderColor, #d1d5db)',
                    borderRadius: '6px',
                    boxShadow: '0 6px 18px rgba(0, 0, 0, 0.18)',
                });
            $verBox.append($verBtn);
            const $del = mkDelBtn();

            const readScope = () => {
                state.floor = Math.max(0, Math.min(maxFloor, Math.trunc(Number($floor.val()) || 0)));
                state.outer = Math.max(0, (Math.trunc(Number($outer.val()) || 1)) - 1);
            };
            const updateVerBtn = () => {
                const n = state.versionIds.size;
                $verBtn.text(n ? `已选 ${n} 版` : '当前版本');
            };
            const fillVersions = () => {
                const ids = versionIdsAt(state.floor, state.outer, state.generatorName);
                const idSet = new Set(ids.map(String));
                // 只保留当前范围仍存在的选择
                state.versionIds = new Set([...state.versionIds].filter(v => idSet.has(v)));
                $verPanel.empty();
                if (!ids.length) {
                    $verPanel.append($('<div>').text('无可引用版本').css({ fontSize: '12px', opacity: 0.6 }));
                }
                // 该范围当前的激活版本（用于在下拉里标出「（当前）」）
                const activeId = (() => {
                    try { return getActiveGeneratorSwipe(state.floor, state.generatorName, state.outer); } catch { return null; }
                })();
                ids.forEach((id, idx) => {
                    const $cb = $('<input type="checkbox">')
                        .prop('checked', state.versionIds.has(String(id)))
                        .on('change', () => {
                            if ($cb.prop('checked')) state.versionIds.add(String(id));
                            else state.versionIds.delete(String(id));
                            updateVerBtn();
                        });
                    const isActive = activeId !== null && activeId !== undefined && String(id) === String(activeId);
                    $verPanel.append(
                        $('<label>')
                            .css({ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', cursor: 'pointer' })
                            .append(
                                $cb,
                                $('<span>').text(`第 ${idx + 1} 版${isActive ? '（当前）' : ''}`)
                                    .css(isActive ? { fontWeight: 'bold' } : {}),
                            ),
                    );
                });
                updateVerBtn();
            };
            state.refresh = fillVersions;
            const fillGenerators = () => {
                const names = genNamesAt(state.floor, state.outer);
                const prev = state.generatorName;
                $gen.empty();
                if (!names.length) $gen.append($('<option>').val('').text('无可引用'));
                names.forEach((n) => {
                    const label = configManager.getGeneratorByName?.(n)?.displayName || n;
                    $gen.append($('<option>').val(n).text(label));
                });
                state.generatorName = names.includes(prev) ? prev : (names[0] || '');
                $gen.val(state.generatorName);
                fillVersions();
            };

            $floor.on('change', () => { readScope(); state.versionIds.clear(); fillGenerators(); });
            $outer.on('change', () => { readScope(); state.versionIds.clear(); fillGenerators(); });
            $gen.on('change', () => { state.generatorName = String($gen.val() || ''); state.versionIds.clear(); fillVersions(); });

            const closePanel = () => { $verPanel.hide(); };
            state.closePanel = closePanel;
            state.boxEl = $verBox[0];
            state.panelEl = $verPanel[0];
            $verBtn.on('click', (e) => {
                e.stopPropagation();
                const willOpen = !$verPanel.is(':visible');
                refStates().forEach(st => st.closePanel?.());
                if (!willOpen) return;
                // ST 弹窗是原生 <dialog>（最高层），面板必须放进弹窗内部才能显示在弹窗之上；
                // iframe 宿主放进 IframeDialog 的内容容器
                const panelHost = $verBtn[0].closest('dialog.popup, .popup')
                    || (host.isIframe ? $verBtn[0].closest('.iframe-dialog-content') : null)
                    || host.doc.body;
                if ($verPanel.parent()[0] !== panelHost) $verPanel.appendTo(panelHost);
                // 先量高度再定位，底部空间不足时向上展开
                $verPanel.css({ display: 'flex', visibility: 'hidden', top: '0px', left: '0px' });
                const r = $verBtn[0].getBoundingClientRect();
                const ph = $verPanel.outerHeight();
                const pw = $verPanel.outerWidth();
                const openUp = r.bottom + 4 + ph > host.win.innerHeight && r.top - 4 - ph > 0;
                const top = openUp ? r.top - 4 - ph : r.bottom + 4;
                const left = Math.min(r.left, host.win.innerWidth - pw - 8);
                $verPanel.css({
                    top: `${Math.max(4, top)}px`,
                    left: `${Math.max(4, left)}px`,
                    visibility: 'visible',
                });
            });

            state.read = readScope;
            readScope();
            fillGenerators();

            const $row = $('<div>')
                .css({ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'nowrap', width: '100%' })
                .append(
                    $('<span>').text('楼层').css(fieldLabelCss), $floor,
                    $('<span>').text('Swipe').css(fieldLabelCss), $outer,
                    $gen, $verBox, $del,
                );
            $del.on('click', () => removeItem(item));
            return $row;
        };

        const addRow = (item) => {
            items.push(item);
            item.$row = buildRow(item);
            $rows.append(item.$row);
        };
        /** 添加/合并一条番外引用来源（同 楼层+swipe+生成内容 合并为一行可多选版本） */
        const addRefState = (floor, outer, generatorName, versionIds = []) => {
            const existing = items.find(it => it.t === 'ref'
                && it.state.floor === floor && it.state.outer === outer && it.state.generatorName === generatorName);
            if (existing) {
                if (versionIds.length) {
                    versionIds.forEach(v => existing.state.versionIds.add(String(v)));
                    existing.state.refresh?.();
                }
                return;
            }
            addRow({ t: 'ref', state: { floor, outer, generatorName, versionIds: new Set(versionIds.map(String)) } });
        };
        /** 外部引用（跨聊天 module_data / 角色资料）唯一键：同键不重复添加 */
        const extPickKey = (pick) => pick.kind === 'moduleData'
            ? `moduleData::${pick.charName}::${pick.chatFile}`
            : `charProfile::${pick.charName}::${pick.chatFile || ''}::${JSON.stringify(pick.items || [])}`;
        /** 按添加顺序把一条外部引用作为一行排入引用列表 */
        const addExtRow = (pick) => {
            if (items.some(it => it.t === 'ext' && extPickKey(it.pick) === extPickKey(pick))) return false;
            const item = { t: 'ext', pick };
            const label = pick.kind === 'moduleData'
                ? `跨聊天模块数据：${pick.charName} · ${pick.chatFile}`
                : `角色资料：${pick.charName}${pick.chatFile ? ` · ${pick.chatFile}` : ''}（${pick.items?.length || 0} 项）`;
            const $del = mkDelBtn();
            $del.on('click', () => removeItem(item));
            const $row = $('<div>')
                .css({ display: 'flex', alignItems: 'center', gap: '6px', width: '100%' })
                .append($('<span>').css({ fontSize: '12px', flex: '1 1 auto', wordBreak: 'break-all' }).text(label), $del);
            item.$row = $row;
            items.push(item);
            $rows.append($row);
            return true;
        };

        const $panelHost = $('<div>');
        const $addRow = $('<div>').css({ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap', marginTop: '6px' })
            .append(
                mkSmallBtn('添加引用').on('click', () => addRefState(targetFloor, targetOuter, currentGenName, [])),
                // 面板函数在后面才初始化（const），必须包一层箭头函数延迟取值
                mkSmallBtn('添加跨聊天模块数据').on('click', () => addModulePickRow()),
                mkSmallBtn('添加角色资料').on('click', () => openProfilePanel()),
            );

        /** 角色 + 聊天选择器（聊天列表按角色异步加载；includeChat=false 时只选角色；preset 用于回显已选项） */
        const makeCharChatSelectors = ({ allowEmptyChat = false, includeChat = true, presetChar = '', presetChat = '' } = {}) => {
            const chars = listRealCharacters();
            const info = getCurrentChatInfo();
            const $charSel = $('<select>').css({ fontSize: '12px', height: '28px', minWidth: '120px', maxWidth: '200px' });
            chars.forEach(c => $charSel.append($('<option>').val(c.name).text(c.name)));
            if (presetChar && chars.some(c => c.name === presetChar)) $charSel.val(presetChar);
            else if (info.charName && chars.some(c => c.name === info.charName)) $charSel.val(info.charName);
            if (!includeChat) {
                return { $charSel, $chatSel: null, whenReady: () => Promise.resolve() };
            }
            const $chatSel = $('<select>').css({ fontSize: '12px', height: '28px', flex: '1 1 120px', minWidth: '0', maxWidth: 'none' });
            // 回显用：仅首轮加载（preset 对应角色）时尝试选中指定聊天
            let wantChat = (presetChar && String($charSel.val()) === presetChar) ? String(presetChat || '') : '';
            const loadChats = async () => {
                const want = wantChat;
                wantChat = '';
                $chatSel.empty().append($('<option>').val('').text('加载中…'));
                let chats = [];
                try { chats = await fetchChatListForCharacter(String($charSel.val() || '')); } catch { chats = []; }
                $chatSel.empty();
                if (allowEmptyChat) $chatSel.append($('<option>').val('').text('（不含聊天世界书）'));
                if (!chats.length) {
                    $chatSel.append($('<option>').val('').text(allowEmptyChat ? '（没有聊天）' : '（该角色没有聊天）'));
                    return;
                }
                chats.forEach(c => $chatSel.append($('<option>').val(c.name).text(c.name)));
                if (want && chats.some(c => c.name === want)) {
                    $chatSel.val(want);
                } else if (!allowEmptyChat && info.charName === String($charSel.val()) && info.chatFile && chats.some(c => c.name === info.chatFile)) {
                    $chatSel.val(info.chatFile);
                } else if (allowEmptyChat) {
                    $chatSel.val('');
                }
            };
            let currentLoad = loadChats();
            $charSel.on('change', () => { currentLoad = loadChats(); });
            return { $charSel, $chatSel, whenReady: () => currentLoad };
        };

        let $inlinePanel = null;
        const closeInlinePanel = () => { if ($inlinePanel) { $inlinePanel.remove(); $inlinePanel = null; } };

        /** 新增一行「跨聊天模块数据」选择行（角色 + 聊天下拉，右侧 ✕ 与引用行一致；preset 用于回显；确认时再取值） */
        const addModulePickRow = (preset = null) => {
            const { $charSel, $chatSel, whenReady } = makeCharChatSelectors(preset
                ? { presetChar: preset.charName || '', presetChat: preset.chatFile || '' }
                : {});
            $charSel.css({ flex: '0 0 auto', maxWidth: 'none' });
            const $del = mkDelBtn();
            const item = {
                t: 'modulePick',
                $row: null,
                whenReady,
                pick: () => ({
                    kind: 'moduleData',
                    charName: String($charSel.val() || ''),
                    chatFile: String($chatSel.val() || ''),
                }),
            };
            const $row = $('<div>')
                .css({ display: 'flex', alignItems: 'center', gap: '6px', width: '100%' })
                .append(
                    $('<span>').text('角色').css(fieldLabelCss), $charSel,
                    $('<span>').text('聊天').css(fieldLabelCss), $chatSel,
                    $del,
                );
            $del.on('click', () => removeItem(item));
            item.$row = $row;
            items.push(item);
            $rows.append($row);
        };

        // 还原已选（保持原顺序）：番外按「楼层::分支::生成内容」合并；跨聊天模块数据回显为可编辑选择行；角色资料为标签行
        for (const s of genRefSelections) {
            if (!s || typeof s !== 'object') continue;
            if (s.kind === 'moduleData') {
                addModulePickRow({ charName: s.charName || '', chatFile: s.chatFile || '' });
                continue;
            }
            if (s.kind) {
                addExtRow({
                    ...s,
                    ...(Array.isArray(s.items) ? { items: s.items.map(x => ({ ...x })) } : {}),
                });
                continue;
            }
            const floor = Number.isFinite(Number(s.mesId)) ? Math.trunc(Number(s.mesId)) : targetFloor;
            const outer = Number.isFinite(Number(s.outerSwipeId)) ? Math.trunc(Number(s.outerSwipeId)) : (chat?.[floor]?.swipe_id ?? 0);
            const ver = (s.versionId !== null && s.versionId !== undefined && Number.isFinite(Number(s.versionId))) ? [String(s.versionId)] : [];
            addRefState(floor, outer, s.generatorName, ver);
        }
        // 什么都没选 → 默认给一行「当前生成内容」
        if (items.length === 0) addRefState(targetFloor, targetOuter, currentGenName, []);

        const openProfilePanel = () => {
            closeInlinePanel();
            const { $charSel } = makeCharChatSelectors({ includeChat: false });
            const $status = $('<span>').css({ fontSize: '11px', opacity: 0.7 });
            const $loadBtn = mkSmallBtn('加载资料');
            const $searchInput = $('<input type="text">')
                .addClass('text_pole')
                .attr('placeholder', '筛选条目…')
                .css({ flex: '1 1 auto', minWidth: '0', fontSize: '12px', height: '28px', boxSizing: 'border-box' });
            const $list = $('<div>')
                .css({ maxHeight: '240px', overflowY: 'auto', border: '1px solid var(--SmartThemeBorderColor, #8884)', borderRadius: '6px', padding: '6px', display: 'none' });
            const $ok = mkSmallBtn('添加勾选条目');
            const $cancel = mkSmallBtn('取消');
            /** id → { desc, $row, searchText } */
            let itemDefs = new Map();
            let loadedFor = '';

            const renderSources = (sources) => {
                itemDefs = new Map();
                $list.empty();
                let counter = 0;
                const addRow = (label, title, { desc }) => {
                    const id = `prof_${counter++}`;
                    const $cb = $('<input type="checkbox">');
                    const $row = $('<label>')
                        .css({ display: 'flex', alignItems: 'flex-start', gap: '6px', fontSize: '12px', cursor: 'pointer', padding: '2px 0' })
                        .attr('title', title || '')
                        .append($cb, $('<span>').text(label).css({ wordBreak: 'break-all' }));
                    itemDefs.set(id, { desc, $row, searchText: `${label} ${title || ''}`.toLowerCase() });
                    $list.append($row);
                };
                // 卡片字段（全部可勾选，无默认勾选）
                sources.fields.forEach(field => {
                    addRow(`卡片 · ${field.label}（${field.text.length}字）`, field.text.slice(0, 300), {
                        desc: { t: 'field', key: field.key },
                    });
                });
                // 世界书条目（无默认勾选）
                sources.books.forEach(book => {
                    const bookLabel = book.isEmbedded ? '内嵌世界书' : `${book.role} · ${book.bookName}`;
                    book.entries.forEach(entry => {
                        const desc = book.isEmbedded
                            ? { t: 'embedded', uid: entry.uid, index: entry.index }
                            : { t: 'book', book: book.bookName, uid: entry.uid };
                        addRow(
                            `${bookLabel} · ${entry.comment || `条目 ${entry.uid}`}（${entry.content.length}字）`,
                            entry.content.slice(0, 300),
                            { desc },
                        );
                    });
                });
                $list.css('display', itemDefs.size ? 'block' : 'none');
                $status.text(itemDefs.size ? `共 ${itemDefs.size} 项` : '没有可用资料条目');
            };

            $loadBtn.on('click', async () => {
                $loadBtn.prop('disabled', true);
                $status.text('加载中…');
                try {
                    const charName = String($charSel.val() || '');
                    if (!charName) { showToast.warning('请选择角色'); return; }
                    const sources = await loadCharacterProfileSources(charName);
                    loadedFor = charName;
                    renderSources(sources);
                } catch (err) {
                    $status.text(`加载失败：${err?.message || err}`);
                } finally {
                    $loadBtn.prop('disabled', false);
                }
            });

            $searchInput.on('input', () => {
                const q = String($searchInput.val() || '').trim().toLowerCase();
                for (const def of itemDefs.values()) {
                    def.$row.toggle(!q || def.searchText.includes(q));
                }
            });
            $charSel.on('change', () => { if (loadedFor) { loadedFor = ''; $status.text(''); } });

            $ok.on('click', () => {
                if (!itemDefs.size) { showToast.warning('请先加载并勾选资料条目'); return; }
                const items = [];
                for (const def of itemDefs.values()) {
                    if (def.$row.find('input[type="checkbox"]').prop('checked')) items.push({ ...def.desc });
                }
                if (!items.length) { showToast.warning('请至少勾选一项角色资料'); return; }
                const charName = String($charSel.val() || '');
                addExtRow({ kind: 'charProfile', charName, items });
                closeInlinePanel();
            });
            $cancel.on('click', closeInlinePanel);

            const $panel = $('<div>')
                .css({ display: 'flex', flexDirection: 'column', gap: '6px', padding: '8px', border: '1px solid var(--SmartThemeBorderColor, #8884)', borderRadius: '6px', marginBottom: '6px' })
                .append(
                    $('<div>').css({ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }).append(
                        $('<span>').text('角色').css(fieldLabelCss), $charSel,
                        $status,
                        $loadBtn.css('marginLeft', 'auto'),
                    ),
                    $('<div>').css({ display: 'flex', gap: '6px', alignItems: 'center' }).append(
                        $('<span>').text('筛选').css(fieldLabelCss), $searchInput,
                        $cancel, $ok,
                    ),
                    $list,
                );
            $inlinePanel = $panel;
            $panelHost.append($panel);
        };

        const $body = $('<div>').css({ maxHeight: '70vh', overflowY: 'auto' }).append(
            $('<div>')
                .text('点选版本即可多选；某个来源不选版本时使用「当前版本」')
                .css({ fontSize: '11px', opacity: 0.7, marginBottom: '6px' }),
            $rows,
            $panelHost,
            $addRow,
        );
        // iframe 宿主（番外阅读器）：弹窗内的下拉/输入框复用阅读器表单样式（ST 的 .text_pole 等在 iframe 里没有样式）
        if (host.isIframe) $body.addClass('extras-gen-dialog');
        // 点空白处收起版本下拉（临时回退为冒泡阶段）
        const onDocClick = (e) => {
            refStates().forEach((st) => {
                if (st.boxEl?.contains(e.target) || st.panelEl?.contains(e.target)) return;
                st.closePanel?.();
            });
        };
        $(host.doc).on('click.ccoreRefPicker', onDocClick);
        const result = await openHostConfirm(host, $body, '选择引用', '确定');
        $(host.doc).off('click.ccoreRefPicker', onDocClick);
        // 面板不在弹窗 DOM 内，关闭时手动清理
        refStates().forEach((st) => { st.panelEl?.remove(); });
        if (result) {
            const next = [];
            const seen = new Set();
            for (const it of items) {
                if (it.t === 'modulePick') {
                    try { await it.whenReady?.(); } catch { /* 忽略聊天列表加载失败 */ }
                    const p = it.pick();
                    if (!p.charName || !p.chatFile) {
                        showToast.warning('有跨聊天模块数据未选择角色或聊天，已跳过');
                        continue;
                    }
                    const key = `ext::${extPickKey(p)}`;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    next.push(p);
                    continue;
                }
                if (it.t === 'ext') {
                    const p = it.pick;
                    const key = `ext::${extPickKey(p)}`;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    next.push({
                        ...p,
                        ...(Array.isArray(p.items) ? { items: p.items.map(x => ({ ...x })) } : {}),
                    });
                    continue;
                }
                const st = it.state;
                st.read?.();
                if (!st.generatorName) continue;
                if (st.versionIds.size === 0) {
                    // 未选版本 = 取该来源的当前（激活）版本
                    const key = `${st.generatorName}::${st.floor}::${st.outer}::current`;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    next.push({
                        generatorName: st.generatorName,
                        mesId: st.floor,
                        outerSwipeId: st.outer,
                        versionId: null,
                    });
                    continue;
                }
                for (const vid of st.versionIds) {
                    const key = `${st.generatorName}::${st.floor}::${st.outer}::${vid}`;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    next.push({
                        generatorName: st.generatorName,
                        mesId: st.floor,
                        outerSwipeId: st.outer,
                        versionId: Number(vid),
                    });
                }
            }
            genRefSelections = next;
            updateRefsSummary();
        }
    };
    $refsBtn.on('click', openRefsPicker);

    /** 切换到某条提示词时同步「引用」状态（引用选择每次切换重置，避免串到别的提示词） */
    const syncRefsControl = (g) => {
        refsModeOn = !!g && g.refsMode === 'custom';
        genRefSelections = [];
        updateRefsSummary();
    };
    updateRefsSummary();
    // 生成内容（非模块）始终显示引用选择；放在楼层记忆右侧
    if (allowNone) $fieldRow.append($refsControl);

    // 前置用户输入区（提示词启用 preAction 时内联渲染，避免双层弹窗）
    let activePreAction = null;
    let preActionController = null;
    let activeRawTemplate = defaultPrompt || '';
    let lastAutoRenderedText = defaultPrompt || '';
    const $preActionBox = $('<div>')
        .css({
            display: 'none',
            padding: '8px',
            borderRadius: '6px',
            border: '1px solid var(--ccore-host-border, rgba(128,128,128,0.28))',
            background: 'var(--ccore-host-surface, rgba(128,128,128,0.08))',
        });

    const syncPreActionForEntry = (g) => {
        if (g && hasActivePreAction(g)) {
            activePreAction = normalizePromptPreAction(g.preAction);
            activeRawTemplate = withAffixes(g);
            $preActionBox.show();
            preActionController = renderInlinePreActionFields($preActionBox[0], {
                preAction: activePreAction,
                doc: host.doc,
                isIframeMode: host.isIframe,
                onChange: (vals) => {
                    if (!activePreAction) return;
                    const rendered = applyPreActionValues(activeRawTemplate, activePreAction, vals);
                    const cur = String($textarea.val() ?? '');
                    if (!cur.trim() || cur === lastAutoRenderedText || cur === activeRawTemplate) {
                        $textarea.val(rendered);
                        lastAutoRenderedText = rendered;
                    }
                },
            });
            const hasDefaults = activePreAction.fields.some(f => String(f.defaultValue || '').trim());
            const initialRendered = hasDefaults
                ? applyPreActionValues(activeRawTemplate, activePreAction, preActionController.getValues())
                : activeRawTemplate;
            $textarea.val(initialRendered);
            lastAutoRenderedText = initialRendered;
        } else {
            activePreAction = null;
            preActionController = null;
            activeRawTemplate = g ? withAffixes(g) : (defaultPrompt || '');
            lastAutoRenderedText = activeRawTemplate;
            $preActionBox.empty().hide();
        }
    };

    const $restoreBtn = $('<button>')
        .attr('type', 'button')
        .addClass(btnClass)
        .text('重置')
        .css({
            fontSize: '11px',
            padding: '2px 8px',
            height: '28px',
            margin: '0',
            boxSizing: 'border-box',
            flex: '0 0 auto',
            width: 'auto',
            minWidth: 'max-content',
            whiteSpace: 'nowrap',
            writingMode: 'horizontal-tb',
        })
        .on('click', () => {
            // 选中了提示词 → 恢复该条目原文（generator 组条目套前后置）；未选 → 回到默认提示词
            const g = groups.find(x => String(x.id) === String($groupSelect.val()));
            syncPreActionForEntry(g || null);
            if (!g || !hasActivePreAction(g)) {
                $textarea.val(g ? withAffixes(g) : (defaultPrompt || ''));
            }
        });
    // 放到第二行最右侧，避免单独占一行留出大片空白
    $fieldRow.append($restoreBtn);

    $groupSelect.on('change', () => {
        const g = groups.find(x => String(x.id) === String($groupSelect.val()));
        // 提示词库条目带全局唯一 promptId；旧提示词组无稳定 id，记来源时记 null
        pickedPromptId = g ? (g.promptId || null) : null;
        if (g) {
            // generator 类型组条目套生成内容前后置提示词；simple 组条目原样填入
            syncPreActionForEntry(g);
            if (g.role) $roleSelect.val(g.role);
            // 该提示词的楼层记忆模式 → 弹窗下拉同步（当前/最新楼层/指定楼层）
            if (g.floorMode === 'latest' || g.floorMode === 'current') {
                $anchorSelect.val(g.floorMode);
                $anchorInput.hide();
            } else if (g.floorMode === 'range') {
                // 指定楼层：按百分比范围当场随机一层，预填进「指定楼层…」输入框（用户仍可改）
                // target 基准 = 生成楼层的前一层（不含目标层自身）
                const targetFloor = Number.isFinite(Number(meta?.mesId)) ? Number(meta.mesId) - 1 : undefined;
                const resolved = resolvePromptFloorRangeAnchor(g, maxFloor, targetFloor);
                $anchorSelect.val('custom');
                if (resolved !== null) $anchorInput.val(String(resolved));
                $anchorInput.show();
            }
            syncRefsControl(g);
        } else {
            syncPreActionForEntry(null);
            syncRefsControl(null);
            if (allowNone) $textarea.val(defaultPrompt || '');
        }
        // 下拉选择后同步结果池的选中底色
        rebuildGroupSelect();
    });

    // 默认选中「设为默认」的提示词组；生成内容（allowNone）保持「不使用」占位，避免默认覆盖自身 prompts
    const defaultGroup = allowNone ? null : groups.find(g => g.isDefault);
    if (defaultGroup) {
        // 触发 change：同步正文 / 角色 / 楼层记忆 / 引用 / 选中底色
        $groupSelect.val(String(defaultGroup.id)).trigger('change');
    }

    // 恢复该场景上次选中的提示词（条目已删除/被标签筛掉则忽略，保留默认）
    if (memo?.group) {
        const wanted = String(memo.group);
        const stillVisible = $groupSelect.find('option')
            .filter((_, el) => String(el.value) === wanted && !el.disabled).length > 0;
        if (stillVisible) {
            $groupSelect.val(wanted);
            $groupSelect.trigger('change');
        }
    }

    // 弹窗内容统一用 flex gap 控制行距：不再依赖各行的 margin，避免被控件自带 margin 干扰
    // iframe 宿主（番外）沿用原来的 6px 行距；小 Cc 的 ST Popup 行距为 0
    const $body = $('<div>').css({ display: 'flex', flexDirection: 'column', gap: host.isIframe ? '6px' : '0' });
    // iframe 宿主：用阅读器里的表单样式（layout.css 的 .extras-gen-dialog）
    if (host.isIframe) $body.addClass('extras-gen-dialog');
    if (meta && meta.mesId !== undefined && meta.mesId !== null) {
        const metaText = `#${meta.mesId}${meta.title ? ` · ${meta.title}` : ''}`;
        $body.append($('<p>').text(metaText).css({ margin: '0', fontSize: '11px', opacity: 0.7 }));
    }
    // 左列：搜索框 + 标签池；右列：结果池（高度与左列对齐）
    const $leftCol = $('<div>')
        // alignSelf:flex-start 避免左列被结果池撑高，量到的才是「搜索框+标签池」的真实高度
        .css({ display: 'flex', flexDirection: 'column', gap: host.isIframe ? '6px' : '4px', flex: '1 1 0', minWidth: '0', alignSelf: 'flex-start' });
    leftColRef = $leftCol;
    if (groups.length) {
        const $searchRow = $('<div>')
            .css({ display: 'flex', alignItems: 'center', gap: '6px', width: '100%', boxSizing: 'border-box' })
            .append($searchInput, $globalSearchLabel);
        $leftCol.append($searchRow);
    }
    if ($tagBar) $leftCol.append($tagBar);
    const $layoutRow = $('<div>').css({ display: 'flex', gap: '8px', alignItems: 'stretch', margin: '0' });
    if ($leftCol.children().length) $layoutRow.append($leftCol);
    // 结果未出现时隐藏，左列自动占满整行
    if (groups.length) $layoutRow.append($matchBox);
    if ($layoutRow.children().length) $body.append($layoutRow);
    $body.append($groupRow, $fieldRow, $preActionBox, $textarea);
    // 弹窗挂载后（能量到真实高度）再对齐一次结果池高度
    setTimeout(syncResultHeight, 60);
    try {
        const ok = await openHostConfirm(host, $body, '生成提示词', '生成', 'ccore-prompt-ask-popup');
        if (!ok) return null;
        // 记住本次标签筛选与所选提示词（下次打开同场景弹窗自动恢复）
        _writePromptDialogMemo(memoScope, {
            tag: activeTag,
            group: String($groupSelect.val() || ''),
        });
        // 角色宏选择持久化到当前聊天（只改当前场景：模块或该 generator）
        if ($charMacroGroup) {
            const $sel = $charMacroGroup.find('select');
            setActiveCharMacro(Number($sel.val()), charMacroScope);
        }
        let text = String($textarea.val() ?? '');
        if (activePreAction && preActionController) {
            const check = preActionController.validate();
            if (!check.ok) {
                showToast.warning(`请填写必填项：${check.missing.map(m => m.label).join('、')}`);
                return null;
            }
            const vals = preActionController.getValues();
            if (text === activeRawTemplate || /\{\{\s*(?:ccore_input|ccore_user_input)/i.test(text)) {
                text = applyPreActionValues(text, activePreAction, vals);
            }
        }
        const role = String($roleSelect.val() || 'user');
        // 弹窗里手动勾选的引用（空数组 = 让生成侧随机）
        const pickedRefs = genRefSelections.map(s => ({ ...s }));
        // module_data 锚点：'current'=含目标层自身；null=原逻辑（目标层前一楼）；'latest'；或夹到聊天范围内的楼层号
        let moduleDataAnchor = null;
        const anchorMode = String($anchorSelect.val() || '');
        if (anchorMode === 'current') {
            moduleDataAnchor = 'current';
        } else if (anchorMode === 'latest') {
            moduleDataAnchor = 'latest';
        } else if (anchorMode === 'custom') {
            const n = Number($anchorInput.val());
            moduleDataAnchor = Number.isFinite(n) ? Math.max(0, Math.min(Math.trunc(n), maxFloor)) : null;
        }
        if (text.trim() === '') {
            showToast.warning('提示词为空，已使用默认提示词');
            return { prompt: defaultPrompt, role: null, promptId: null, moduleDataAnchor, genRefSelections: pickedRefs };
        }
        return { prompt: text, role, promptId: pickedPromptId, moduleDataAnchor, genRefSelections: pickedRefs };
    } catch (err) {
        errorLog(LOG_TAG, '生成前提示词编辑弹窗失败:', err);
        return null;
    }
}

/**
 * 重新生成（模块或其他生成内容）
 * @param {jQuery} button - 被点击的"重新生成"菜单按钮
 * @param {number} mesId
 * @param {string} [generatorName='modules'] - 'modules' 或 generator.name
 * @param {Object} [opts]
 * @param {boolean} [opts.forcePrompt] - 强制弹窗编辑提示词（忽略 askPromptBeforeGenerate 开关）
 * @param {boolean} [opts.silent] - 静默模式：不更新按钮状态（弹窗按钮用，保持固定 icon）
 */
async function onRegenerate(button, mesId, generatorName = 'modules', opts = {}) {
    // 弹窗按钮（forcePrompt）允许多并发：跳过防重，直接走弹窗流程再发起新生成；
    // 普通生成按钮保持防重（running → 打开生成中面板 / pending → 重新打开待处理面板）。
    if (!opts.forcePrompt) {
        // 正在生成中（taskRegistry 有 running 任务）→ 不重复生成；若已捕获 prompt 可打开生成中面板
        let runningTask = null;
        taskRegistry.forEach(t => {
            if (t.status === 'running' && t.mesId === mesId && t.generatorName === generatorName) runningTask = t;
        });
        if (runningTask) {
            // 生成中：已捕获到 debugData 则打开生成记录面板的运行中详情（不重复发起生成）
            if (runningTask.debugData) {
                // ⚠️ 运行中详情用 runId 定位（流式更新匹配）；旧任务无 runId 时回退 taskKey
                const runId = runningTask.debugData.runId || runningTask.debugData.taskKey || '';
                // 从 runningTask.chatKey（`角色名::聊天文件名`）取当前聊天归属，让筛选栏角色/聊天一并回填
                const ckParts = String(runningTask.chatKey || '').split('::');
                window.openGenerationRecords?.({
                    view: 'detail',
                    running: {
                        taskKey: runId,
                        generatorName,
                        mesId,
                        debugData: runningTask.debugData,
                    },
                    filters: {
                        gen: generatorName,
                        char: ckParts[0] || '',
                        chat: ckParts[1] || '',
                        floor: String(mesId),
                        status: 'all',
                    },
                });
            } else {
                showToast.info('该楼层此内容正在生成中…');
            }
            return;
        }

        // 有该 generator + 楼层的未处理结果时，重新打开调试面板而非发起新生成
        if (hasPendingResult(generatorName, mesId)) {
            reopenPendingDebugPanel(generatorName, mesId);
            return;
        }
    }

    // 按 scope 解析生效的异步配置（全局默认 + 模块/生成器/配图/配音覆写）
    const isImage = generatorName === IMAGE_GEN_NAME;
    const isVoice = generatorName === VOICE_GEN_NAME;
    const asyncConfig = resolveAsyncConfig(generatorName);
    const isModule = generatorName === 'modules';
    const useIndependentApi = asyncConfig.useIndependentApi || false;
    let customApi = null;
    if (useIndependentApi) {
        const apiConfig = asyncConfig.customApi || {};
        if (apiConfig.apiurl) {
            customApi = { ...apiConfig };
        }
    }

    const options = {
        generatorName,
        mode: asyncConfig.generationMode || 'pipeline',
        customApi,
        showDebug: asyncConfig.showDebug !== false,
        skipStorage: true, // ⚠️ 历史参数，不再参与行为判定（统一由 showDebug 决定弹窗/自动保存）
    };

    // 番外等入口：指定 {{ccore_msg_gen}} 宏读取的版本（缺省=激活版本）；或指定番外配图写回目标
    if (typeof opts.sourceInnerSwipeId === 'number') {
        options.sourceInnerSwipeId = opts.sourceInnerSwipeId;
    }
    if (opts.extraImageTarget && typeof opts.extraImageTarget === 'object' && opts.extraImageTarget.genName) {
        options.extraImageTarget = opts.extraImageTarget;
    }
    if (opts.extraVoiceTarget && typeof opts.extraVoiceTarget === 'object' && opts.extraVoiceTarget.genName) {
        options.extraVoiceTarget = opts.extraVoiceTarget;
    }

    // 模块 / 正文配图才需要预先解析默认提示词（其他生成内容从 generator_config 读）
    let moduleDefaultPromptId = '';
    if (isModule) {
        options.rawSystemPrompt = asyncConfig.rawSystemPrompt || '';
        options.rawUserPrompt = asyncConfig.rawUserPromptTemplate || '';
        // 默认生成提示词 = 模块 defaultPromptId 指向的提示词库条目（旧数据回退 isDefault 组）
        const defaultCand = resolveDefaultModulePrompt();
        moduleDefaultPromptId = defaultCand?.promptId || '';
        options.pipelineModifier = defaultCand?.content || defaultCand?.prompt || '';
    } else if (isImage) {
        await Promise.all([promptLibraryReady(), imageCharacterStore.ready(), imageOutfitStore.ready()]);
        await ensureDefaultImagePromptGroup();
        const defaultCand = resolveDefaultImagePrompt();
        const rawTemplate = defaultCand?.content || defaultCand?.prompt || '';
        const fallbackTemplate = rawTemplate || buildDefaultImagePlanPrompt({ includeCharLibGuide: true });
        const imgPromptCfg = configManager.getImageConfig()?.prompt || {};
        const wrappedTemplate = [imgPromptCfg.prefixPrompt, fallbackTemplate, imgPromptCfg.suffixPrompt]
            .filter(s => typeof s === 'string' && s.trim())
            .join('\n\n');
        moduleDefaultPromptId = defaultCand?.promptId || '';
        options.pipelineModifier = wrappedTemplate;
        options.rawSystemPrompt = wrappedTemplate;
        options.fallbackPromptRole = (defaultCand?.role === 'system' || defaultCand?.role === 'assistant' || defaultCand?.role === 'user')
            ? defaultCand.role
            : 'user';
    } else if (isVoice) {
        await Promise.all([promptLibraryReady(), voiceProfileStore.ready(), imageCharacterStore.ready()]);
        await ensureDefaultVoicePromptGroup();
        const voiceCfg = configManager.getVoiceConfig();
        const promptCfg = voiceCfg?.prompt || {};
        const defaultCand = resolveDefaultVoicePrompt();
        const rawTemplate = defaultCand?.content || defaultCand?.prompt || '';
        const fallbackTemplate = rawTemplate
            || String(promptCfg.systemPrompt || '').trim()
            || buildDefaultVoicePlanPrompt({
                targetLanguage: promptCfg.targetLanguage || 'same',
                includeNarration: Boolean(promptCfg.includeNarration),
            });
        const wrappedTemplate = [promptCfg.prefixPrompt, fallbackTemplate, promptCfg.suffixPrompt]
            .filter(s => typeof s === 'string' && s.trim())
            .join('\n\n');
        moduleDefaultPromptId = defaultCand?.promptId || '';
        options.pipelineModifier = wrappedTemplate;
        options.rawSystemPrompt = wrappedTemplate;
        options.fallbackPromptRole = (defaultCand?.role === 'system' || defaultCand?.role === 'assistant' || defaultCand?.role === 'user')
            ? defaultCand.role
            : 'user';
    }

    // 生成前询问/强制弹窗（模块与 generator 均适用；raw 模式用自定义提示词，无弹窗概念）
    // 支持选择提示词组（简名）载入 + 消息角色下拉覆盖本次生成的补末尾消息角色
    // 取消/关闭弹窗 → 中止本次生成（不发起请求）
    const shouldAsk = opts.forcePrompt === true
        || (asyncConfig.askPromptBeforeGenerate && (asyncConfig.generationMode || 'pipeline') !== 'raw');
    // 「正在生成」toast 里带上本次选中的提示词标题（提示词组没有稳定 id，留空）
    let pickedPromptLabel = '';
    if (shouldAsk && (isImage || isVoice || (asyncConfig.generationMode || 'pipeline') !== 'raw')) {
        const generator = (isModule || isImage || isVoice) ? null : configManager.getGeneratorByName(generatorName);
        // 两级按组选：候选组来自提示词库引用（旧数据回退 promptGroups / generator.prompts）
        let promptGroups;
        if (isModule) {
            promptGroups = getModulePopupGroups();
        } else if (isImage) {
            await promptLibraryReady();
            await ensureDefaultImagePromptGroup();
            promptGroups = getImagePopupGroups();
        } else if (isVoice) {
            await promptLibraryReady();
            await ensureDefaultVoicePromptGroup();
            promptGroups = getVoicePopupGroups();
        } else {
            promptGroups = getGeneratorPopupGroups(generatorName);
        }
        const edited = await _askPromptBeforeGenerate(
            options.pipelineModifier || '',
            promptGroups,
            !isModule && !isImage && !isVoice,
            isModule
                ? null
                : (isImage
                    ? { prefix: configManager.getImageConfig()?.prompt?.prefixPrompt || '', suffix: configManager.getImageConfig()?.prompt?.suffixPrompt || '' }
                    : (isVoice
                        ? { prefix: configManager.getVoiceConfig()?.prompt?.prefixPrompt || '', suffix: configManager.getVoiceConfig()?.prompt?.suffixPrompt || '' }
                        : { prefix: generator?.prefixPrompt || '', suffix: generator?.suffixPrompt || '' })),
            {
                mesId,
                title: opts.extraImageTarget?.genName
                    ? `番外配图 · ${opts.extraImageTarget.displayName || opts.extraImageTarget.genName}`
                    : (opts.extraVoiceTarget?.genName
                        ? `番外配音 · ${opts.extraVoiceTarget.displayName || opts.extraVoiceTarget.genName}`
                        : (isModule ? '模块' : (isImage ? '正文配图规划' : (isVoice ? '正文配音规划' : (generator?.displayName || generatorName))))),
                genName: generatorName,
                defaultPromptId: moduleDefaultPromptId,
                alwaysApplyAffixes: isImage || isVoice,
            },
            // 模块：默认「默认」项 = 原逻辑（目标层前一楼）；生成内容/配图/配音：默认「当前」
            isModule ? 'prev' : 'current',
            // iframe 宿主（番外等）传自己的 document：弹窗改用 IframeDialog 渲染
            opts.hostDoc || null,
        );
        if (edited === null) {
            debugLog(LOG_TAG, `用户取消生成前提示词编辑，中止楼层 ${mesId} ${generatorName} 的生成`);
            return;
        }
        // 生成内容选「不使用提示词」时为空 → 走自身 prompts（模块/配图/配音留空则保留默认，避免生成指令丢失）
        if (edited.prompt) {
            options.pipelineModifier = edited.prompt;
            if (isImage || isVoice) options.rawSystemPrompt = edited.prompt;
        } else if (!isModule && !isImage && !isVoice) options.pipelineModifier = '';
        if (edited.role) options.fallbackPromptRole = edited.role;
        // 弹窗里实际选中的提示词条目 → 记为该版本来源（否则会误记 fixed 指定的那条）
        // 选「不使用」时为 []：显式表示"本版无来源"，不再回退到模式默认值
        options.selectedPromptIds = edited.promptId ? [edited.promptId] : [];
        // toast 用提示词标题（按弹窗里实际选中的那条解析）
        if (edited.promptId) {
            for (const g of promptGroups) {
                const hit = (g.prompts || []).find(p => String(p.promptId || p.id) === String(edited.promptId));
                if (hit) {
                    pickedPromptLabel = hit.name || hit.label || '';
                    break;
                }
            }
        }
        // 弹窗里已决定锚点：即使选「默认」也显式传 null，避免被提示词的「楼层记忆」再覆盖
        options.moduleDataAnchor = edited.moduleDataAnchor ?? null;
        // 弹窗里手动勾选的引用（空 = 随机）
        options.genRefSelections = Array.isArray(edited.genRefSelections) ? edited.genRefSelections : null;
    } else {
        // 直出生成（未弹全量提示词弹窗）时，若默认提示词配置了发送前输入（preAction），弹出简洁输入表单
        let directPrompt = null;
        let directAffixes = null;
        if (isModule) {
            directPrompt = resolveDefaultModulePrompt();
        } else if (isImage) {
            await promptLibraryReady();
            directPrompt = resolveDefaultImagePrompt();
            const imgPromptCfg = configManager.getImageConfig()?.prompt || {};
            directAffixes = { prefix: imgPromptCfg.prefixPrompt || '', suffix: imgPromptCfg.suffixPrompt || '' };
        } else if (isVoice) {
            await promptLibraryReady();
            directPrompt = resolveDefaultVoicePrompt();
            const voicePromptCfg = configManager.getVoiceConfig()?.prompt || {};
            directAffixes = { prefix: voicePromptCfg.prefixPrompt || '', suffix: voicePromptCfg.suffixPrompt || '' };
        } else {
            const gen = configManager.getGeneratorByName(generatorName);
            if (gen && gen.promptMode === 'fixed') {
                const groups = getGeneratorPopupGroups(generatorName);
                const flat = groups.flatMap(g => g.prompts || []);
                const wantedId = Array.isArray(gen.selectedPromptIds) && gen.selectedPromptIds.length === 1 ? gen.selectedPromptIds[0] : '';
                if (wantedId) {
                    directPrompt = flat.find(p => String(p.promptId || p.id) === String(wantedId)) || null;
                    directAffixes = { prefix: gen.prefixPrompt || '', suffix: gen.suffixPrompt || '' };
                }
            }
        }
        if (directPrompt && hasActivePreAction(directPrompt)) {
            const values = await openPreActionInputDialog({
                doc: opts.hostDoc || document,
                promptLabel: directPrompt.label || directPrompt.name || '',
                preAction: directPrompt.preAction,
                confirmText: '生成',
                isIframeMode: Boolean(opts.hostDoc),
            });
            if (values === null) {
                debugLog(LOG_TAG, `用户取消发送前输入，中止楼层 ${mesId} ${generatorName} 的生成`);
                return;
            }
            const baseTpl = directAffixes
                ? [directAffixes.prefix, directPrompt.content || directPrompt.prompt || '', directAffixes.suffix]
                    .filter(s => typeof s === 'string' && s.trim())
                    .join('\n\n')
                : String(options.pipelineModifier || directPrompt.content || directPrompt.prompt || '');
            const expanded = applyPreActionValues(baseTpl, directPrompt.preAction, values);
            options.pipelineModifier = expanded;
            if (isImage || isVoice) options.rawSystemPrompt = expanded;
            if (!isModule && !isImage && !isVoice && directPrompt.promptId) {
                options.selectedPromptIds = [directPrompt.promptId];
            }
        }
    }

    // 外部入口（番外等）确认弹窗后给一条「正在生成」提示（静默模式下没有按钮状态反馈）
    if (opts.notify) {
        const label = opts.extraImageTarget?.genName
            ? `番外配图（${opts.extraImageTarget.displayName || opts.extraImageTarget.genName}）`
            : (opts.extraVoiceTarget?.genName
                ? `番外配音（${opts.extraVoiceTarget.displayName || opts.extraVoiceTarget.genName}）`
                : (isModule ? '模块' : (isImage ? '正文配图' : (isVoice ? '正文配音' : (configManager.getGeneratorByName(generatorName)?.displayName || generatorName)))));
        showToast.info(`正在生成 ${label}${pickedPromptLabel ? ` · ${pickedPromptLabel}` : ''}`);
    }

    if (!opts.silent) setRegenButtonState(button, STATE.LOADING, generatorName);

    // ⚠️ 弹窗（askPromptBeforeGenerate）确认"生成"后先让步一帧：让弹窗关闭先绘制，
    //   否则 generate 的同步段（提示词组装）会阻塞当前任务 → 弹窗关闭被推迟，看起来"卡一下"。
    await new Promise(resolve => setTimeout(resolve, 0));

    try {
        const result = await moduleAiGenerator.generate(mesId, options);

        if (result.success) {
            if (!opts.silent) setRegenButtonState(button, STATE.SUCCESS, generatorName);
            infoLog(LOG_TAG, `消息 ${mesId} ${generatorName} 生成成功`);
        } else {
            if (!opts.silent) setRegenButtonState(button, STATE.ERROR, generatorName);
            errorLog(LOG_TAG, `消息 ${mesId} ${generatorName} 生成失败: ${result.error || '未知错误'}`);
        }
    } catch (err) {
        if (!opts.silent) setRegenButtonState(button, STATE.ERROR, generatorName);
        errorLog(LOG_TAG, `消息 ${mesId} ${generatorName} 生成异常:`, err);
    }

    // 一定时间后恢复
    if (!opts.silent) setTimeout(() => setRegenButtonState(button, STATE.IDLE, generatorName, mesId), RESET_DELAY);
}

/**
 * 弹窗生成（供番外等外部入口复用）：与消息底部 Cc 菜单的「弹窗生成」完全同一逻辑。
 * 打开提示词编辑弹窗 → 确认后生成 → 结果按生成内容常规流程落盘（showDebug 决定待处理/自动保存）。
 * @param {number} mesId 楼层
 * @param {string} generatorName 生成内容名（'modules' 或 generator.name）
 * @param {Object} [opts]
 * @param {number} [opts.sourceInnerSwipeId] 指定 {{ccore_msg_gen}} 宏读取的来源版本（番外当前版本）
 * @param {Document} [opts.hostDoc] 弹窗宿主的 document（iframe 内调用时传入，弹窗改用 IframeDialog 样式）
 */
export async function generateWithPromptDialog(mesId, generatorName = 'modules', opts = {}) {
    return onRegenerate(null, mesId, generatorName, {
        forcePrompt: true,
        silent: true,
        // 番外等外部入口打开弹窗时传 notify：确认后弹「正在生成」提示（完成/失败由生成流程自己提示）
        notify: opts.notify === true,
        sourceInnerSwipeId: opts.sourceInnerSwipeId,
        hostDoc: opts.hostDoc || null,
        extraImageTarget: opts.extraImageTarget || null,
        extraVoiceTarget: opts.extraVoiceTarget || null,
    });
}

/**
 * 设置"重新生成"按钮状态（图标替换式）
 * 与 setButtonState(Cc 触发器) 不同，这里通过替换 fa 图标展示状态
 * @param {jQuery} button - 被点击的菜单按钮
 * @param {string} state - STATE 常量
 * @param {string} [generatorName='modules'] - 用于判断 IDLE 时是否有待处理结果
 * @param {number} [mesId] - 楼层 ID，IDLE 状态判断 hasPendingResult 时需要
 */
function setRegenButtonState(button, state, generatorName = 'modules', mesId) {
    if (!button || !button.length) return;

    // 清除状态样式
    button.css({
        backgroundColor: '',
        color: '',
    });

    switch (state) {
        case STATE.LOADING:
            button.html('<i class="fa-solid fa-spinner fa-spin"></i>')
                .attr('title', '生成中...')
                .css({
                    backgroundColor: 'rgba(128, 128, 128, 0.3)',
                    opacity: 1,
                });
            break;
        case STATE.SUCCESS:
            button.html('<i class="fa-solid fa-check"></i>')
                .attr('title', '生成成功')
                .css({
                    backgroundColor: 'rgba(76, 175, 80, 0.3)',
                    color: 'rgba(76, 175, 80, 1)',
                    opacity: 1,
                });
            break;
        case STATE.ERROR:
            button.html('<i class="fa-solid fa-xmark"></i>')
                .attr('title', '生成失败')
                .css({
                    backgroundColor: 'rgba(244, 67, 54, 0.3)',
                    color: 'rgba(244, 67, 54, 1)',
                    opacity: 1,
                });
            break;
        default: { // IDLE — 根据是否有待处理结果决定图标
            const hasPending = mesId !== undefined && hasPendingResult(generatorName, mesId);
            const idleIcon = hasPending ? 'fa-hourglass-half' : 'fa-play';
            button.html(`<i class="fa-solid ${idleIcon}"></i>`)
                .attr('title', hasPending ? '有待处理结果，点击查看' : '生成')
                .css('opacity', 0.7);
        }
    }
}

/**
 * 编辑模块数据（就地 textarea）
 * 委托通用版本编辑（genName='modules'），支持多版本切换 + 增量模块刷新判断
 */
async function onEditModules(mesId) {
    await onEditGeneratedContent(mesId, 'modules', { isModule: true });
}

/**
 * Cc 菜单「继续」动作：以该 generator 当前激活版本的已存文本为前缀续写，结果覆盖回同一版本。
 * 与编辑框版本栏的「继续」共用 continueGeneratorContent。
 * @param {number} mesId
 * @param {string} [generatorName='modules']
 */
function onContinueGenerate(mesId, generatorName = 'modules') {
    const outerSwipeId = chat[mesId]?.swipe_id ?? 0;
    const targetSwipe = getActiveGeneratorSwipe(mesId, generatorName, outerSwipeId);
    const prefix = String(readGeneratorContent(mesId, generatorName, outerSwipeId, targetSwipe) || '').trim();
    if (!prefix) {
        showToast.warning('当前版本内容为空，无需继续');
        return;
    }
    continueGeneratorContent(mesId, generatorName, prefix, targetSwipe);
}

/**
 * 续写生成（照搬 ST 正文「继续」机制）：以 prefix 为种子让模型接着写，
 * 结果 = prefix + 续写，写回 targetSwipe。
 *
 * - 强制 showDebug=false 自动落盘：否则续写只会生成 pending 不写回，与「覆盖当前版本」语义不符
 * - 生成延到下一宏任务：generate 的同步段含提示词组装，当场执行会阻塞当前任务
 *   （调用方先关编辑框/收菜单后要下一帧才绘制，看起来"卡一下"）
 *
 * @param {number} mesId
 * @param {string} generatorName - 'modules' 或 generator.name
 * @param {string} prefix - 已生成文本前缀（非空）
 * @param {number} targetSwipe - 要覆盖的内层版本 id
 */
export function continueGeneratorContent(mesId, generatorName, prefix, targetSwipe) {
    const isModule = generatorName === 'modules';
    const outerSwipeId = chat[mesId]?.swipe_id ?? 0;
    // 沿用被续写版本的来源：提示词选取 + 记录 meta 都按该版本 meta 的 promptIds（空=显式无来源，不回退 fixed）
    const srcMeta = isModule ? null : readGeneratorMeta?.(mesId, generatorName, outerSwipeId, targetSwipe);
    const srcPromptIds = Array.isArray(srcMeta?.promptIds) ? srcMeta.promptIds.filter(Boolean) : [];
    setTimeout(() => {
        (async () => {
            try {
                // 与重新生成一致的选项构造
                const asyncConfig = resolveAsyncConfig(generatorName);
                let customApi = null;
                if (asyncConfig.useIndependentApi) {
                    const apiConfig = asyncConfig.customApi || {};
                    if (apiConfig.apiurl) customApi = { ...apiConfig };
                }
                const genOptions = {
                    generatorName,
                    mode: asyncConfig.generationMode || 'pipeline',
                    customApi,
                    // ⚠️ 续写必须自动落盘覆盖当前版本：强制 showDebug=false（跳过「弹出面板手动确认」的待处理态）
                    showDebug: false,
                    continuePrefix: prefix,
                    continueOverwriteSwipe: targetSwipe,
                    selectedPromptIds: srcPromptIds,
                    versionPromptIds: srcPromptIds,
                };
                if (isModule) {
                    genOptions.rawSystemPrompt = asyncConfig.rawSystemPrompt || '';
                    genOptions.rawUserPrompt = asyncConfig.rawUserPromptTemplate || '';
                    const defaultCand = resolveDefaultModulePrompt();
                    genOptions.pipelineModifier = defaultCand?.content || defaultCand?.prompt || '';
                }
                const result = await moduleAiGenerator.generate(mesId, genOptions);
                if (result.success) {
                    // 模块内容变化 → 刷新下游（与「保存/删除」一致）
                    if (isModule) {
                        const afterModuleText = readFloorModules(mesId, outerSwipeId);
                        if (incrementalModulesChanged(prefix, afterModuleText)) {
                            infoLog(LOG_TAG, `消息 ${mesId} 续写后模块文本变化，刷新下游`);
                            scheduleMsgBottom('suffix', mesId);
                            const affectInfo = resolveModuleChangeAffect(afterModuleText);
                            if (affectInfo.inline) {
                                const suffixIds = [];
                                document.querySelectorAll('#chat .mes').forEach(el => {
                                    const id = Number(el.getAttribute('mesid'));
                                    if (!Number.isNaN(id) && id >= Number(mesId)) suffixIds.push(id);
                                });
                                if (suffixIds.length > 0) checkRenderCurrentMessageContext(suffixIds, true);
                            }
                        }
                    }
                    showToast.success(`续写完成 #${mesId} ${generatorName}`);
                } else {
                    showToast.error(`续写失败 #${mesId} ${generatorName}：${result.error || '未知错误'}`);
                }
            } catch (err) {
                errorLog(LOG_TAG, '续写失败:', err);
                showToast.error(`续写失败 #${mesId} ${generatorName}：${err.message}`);
            }
        })();
    }, 0);
}

/**
 * textarea 内容滚到末尾（不抢焦点，避免打断用户 / 触发额外页面滚动）。
 * ⚠️ 脱离文档的 textarea scrollHeight 恒为 0，必须在 append 到 DOM 之后调用才有效。
 * @param {jQuery} $ta
 */
function scrollTextareaToBottom($ta) {
    const el = $ta && $ta[0];
    if (!el || !el.isConnected) return;
    el.scrollTop = el.scrollHeight;
    // 光标一并落到末尾：后续聚焦/输入接着末尾继续（setSelectionRange 不触发滚动，也不抢焦点）
    try {
        el.setSelectionRange(el.value.length, el.value.length);
    } catch {
        /* 浏览器不支持时忽略 */
    }
}

/**
 * 编辑框定位到「最底部」：
 *  1) textarea 内部滚到内容末尾（长内容直接看到/接续末尾，而非开头）
 *  2) 编辑框整体滚入视口底部（编辑框插在长消息下方，默认往往在视口之外）
 * 已在视口内则不做页面滚动（最小侵入）。
 * @param {HTMLElement} editAreaEl
 */
function scrollEditAreaToBottom(editAreaEl) {
    if (!editAreaEl) return;
    scrollTextareaToBottom($(editAreaEl).find('.ccore-edit-textarea'));
    const rect = editAreaEl.getBoundingClientRect();
    if (rect.bottom <= window.innerHeight + 1) return;
    editAreaEl.scrollIntoView({ behavior: 'smooth', block: 'end' });
}

function getParagraphsForFloor(mesId) {
    if (typeof document !== 'undefined') {
        const mesTextEl = document.querySelector(`#chat .mes[mesid="${CSS.escape(String(mesId))}"] .mes_text`);
        if (mesTextEl) {
            const domParas = extractDomParagraphs(mesTextEl);
            if (domParas.length > 0) return domParas;
        }
    }
    const rawText = chat?.[mesId]?.extra?.display_text || chat?.[mesId]?.mes || '';
    return splitPlainTextToParagraphs(rawText);
}

/**
 * 正文配图专用内联编辑器（与其它 generator 保持一致的 inline 版本切换 / 新建 / 删除 / 保存体验）
 */
function renderImagePlanEditArea({ mesId, outerSwipeId, outerSwipeDisplay, $container, $iframe }) {
    ensureInlineImageCss();
    let ids = getGeneratorVersionIds(mesId, IMAGE_GEN_NAME, outerSwipeId);
    let currentIndex = ids.indexOf(getActiveGeneratorSwipe(mesId, IMAGE_GEN_NAME, outerSwipeId));
    if (currentIndex === -1) currentIndex = ids.length > 0 ? ids.length - 1 : -1;

    const refreshIds = () => {
        ids = getGeneratorVersionIds(mesId, IMAGE_GEN_NAME, outerSwipeId);
        if (ids.length === 0) {
            currentIndex = -1;
        } else if (currentIndex < 0 || currentIndex >= ids.length) {
            currentIndex = ids.length - 1;
        }
    };

    const $editArea = $(`
        <div class="ccore-edit-area" data-ccore-gen="${IMAGE_GEN_NAME}" data-ccore-mesid="${mesId}" data-ccore-old-outer="${outerSwipeId}" style="position:relative;margin:5px 0;padding:5px;border:1px solid var(--ccore-host-border);border-radius:5px;">
            <div class="ccore-edit-versionbar" style="display:flex;align-items:center;gap:4px;margin-bottom:4px;font-size:12px;color:var(--ccore-host-text);min-height:24px;">
                <span class="ccore-edit-ver-outer" style="opacity:0.6;margin-right:auto;">#${mesId} · ${outerSwipeDisplay} · 配图</span>
                <span class="ccore-edit-ver-prev" style="cursor:pointer;font-weight:bold;padding:0 2px;" title="上一个版本">‹</span>
                <span class="ccore-edit-ver-label" data-ccore-ver-label style="padding:0 2px;min-width:20px;text-align:center;">0\u200b/\u200b0</span>
                <span class="ccore-edit-ver-next" style="cursor:pointer;font-weight:bold;padding:0 2px;" title="下一个版本">›</span>
                <span class="ccore-edit-ver-add menu_button interactable" style="cursor:pointer;font-size:11px;padding:1px 4px;line-height:1;margin:0;" title="新建配图方案版本" tabindex="0" role="button"><i class="fa-solid fa-plus"></i></span>
                <span class="ccore-edit-ver-del menu_button interactable" style="cursor:pointer;font-size:11px;padding:1px 4px;line-height:1;margin:0;" title="删除当前配图方案版本" tabindex="0" role="button"><i class="fa-solid fa-trash-can"></i></span>
                <div class="ccore-edit-actions" style="display:flex;gap:2px;margin-left:8px;">
                    <span class="ccore-edit-save menu_button interactable" style="cursor:pointer;font-size:11px;padding:1px 4px;line-height:1;margin:0;background-color:var(--okGreen70a);" title="确认保存" tabindex="0" role="button"><i class="fa-solid fa-check"></i></span>
                    <span class="ccore-edit-cancel menu_button interactable" style="cursor:pointer;font-size:11px;padding:1px 4px;line-height:1;margin:0;background-color:var(--crimson70a);" title="取消" tabindex="0" role="button"><i class="fa-solid fa-xmark"></i></span>
                </div>
            </div>
            <div class="ccore-img-edit-toolbar" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:5px;font-size:11px;">
                <div class="ccore-img-edit-slots" style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-right:auto;"></div>
                <button type="button" class="ccore-img-edit-add-slot menu_button interactable" style="cursor:pointer;font-size:11px;padding:2px 6px;line-height:1.2;margin:0;width:auto;white-space:nowrap;" title="在当前方案下新增一个图形化配图槽位">+ 新增槽位</button>
                <button type="button" class="ccore-img-edit-merge menu_button interactable" style="cursor:pointer;font-size:11px;padding:2px 6px;line-height:1.2;margin:0;width:auto;white-space:nowrap;display:none;" title="将另一个版本的槽位追加合并到当前方案">合并方案</button>
                <button type="button" class="ccore-img-edit-sample menu_button interactable" style="cursor:pointer;font-size:11px;padding:2px 6px;line-height:1.2;margin:0;width:auto;white-space:nowrap;" title="按当前正文段落填入 <ccore_image> 示例标签">填入示例</button>
            </div>
            <textarea class="edit_textarea mdHotkeys ccore-edit-textarea" placeholder="贴入或编辑 <ccore_image>...</ccore_image> 与 [scene|...]/[char|...] 标签；或点击上方「+ 新增槽位」图形化添加" style="width:100%;min-height:110px;max-height:50vh;max-height:50dvh;resize:vertical;font-family:monospace;font-size:13px;box-sizing:border-box;"></textarea>
            <div class="ccore-img-edit-status" style="margin-top:4px;font-size:11px;opacity:0.78;line-height:1.35;"></div>
        </div>
    `);

    const $textarea = $editArea.find('.ccore-edit-textarea');
    const $verLabel = $editArea.find('.ccore-edit-ver-label');
    const $slotsBar = $editArea.find('.ccore-img-edit-slots');
    const $statusLine = $editArea.find('.ccore-img-edit-status');

    const getParseParams = () => {
        const imgCfg = configManager.getImageConfig();
        return {
            paragraphs: getParagraphsForFloor(mesId),
            defaultSize: imgCfg?.nai?.defaultSize || '832x1216',
        };
    };

    const refreshLiveParseStatus = () => {
        const rawText = String($textarea.val() || '');
        if (!rawText.trim()) {
            $statusLine.text('当前文本为空（可贴入 <ccore_image> 标签、点击「填入示例」或「+ 新增槽位」）').css('color', '');
            return { rawText, parsed: { slots: [], warnings: [], errors: [] } };
        }
        const { paragraphs, defaultSize } = getParseParams();
        const parsed = parseImagePlanText(rawText, {
            paragraphs,
            defaultSize,
            resolvePresetId: (nameOrId) => resolvePreset(nameOrId, { fallbackToDefault: false }),
            resolveCharacterRef: resolveCharacterRefForParser,
            resolveOutfitRef: resolveOutfitRefForParser,
        });
        const notes = [...(parsed.warnings || []), ...(parsed.errors || [])];
        if (parsed.slots.length > 0) {
            const warnText = notes.length > 0 ? ` · ⚠ ${notes.join('；')}` : '';
            $statusLine.text(`解析预览：${parsed.slots.length} 个槽位${warnText}`).css('color', notes.length > 0 ? '#f59e0b' : '');
        } else {
            $statusLine.text(`⚠ ${parsed.errors[0] || '未解析到有效配图标签'}`).css('color', 'var(--crimson, #ef4444)');
        }
        return { rawText, parsed };
    };

    const renderSlotChips = (plan, planSwipeId) => {
        $slotsBar.empty();
        const slots = Array.isArray(plan?.slots) ? plan.slots : [];
        if (slots.length === 0) {
            $slotsBar.append($('<span>').css({ opacity: 0.6 }).text('暂无槽位'));
            return;
        }
        for (const slot of slots) {
            const imgCount = Array.isArray(slot.images) ? slot.images.length : 0;
            const $chip = $('<button type="button">')
                .addClass('menu_button interactable')
                .css({ cursor: 'pointer', fontSize: '11px', padding: '2px 6px', lineHeight: '1.2', margin: 0, width: 'auto', whiteSpace: 'nowrap' })
                .attr('title', `点击编辑槽位 ${slot.slotId}（${imgCount} 张图）`)
                .text(`${slot.slotId} · ${imgCount}图`);
            $chip.on('click', (e) => {
                e.stopPropagation();
                if (String($textarea.val() || '') !== String($textarea.data('saved-value') ?? '')) {
                    showToast('文本框有未保存改动，请先点右上角 ✓ 保存或 ✕ 取消', 'warning');
                    return;
                }
                openImageSlotEditor({ mesId, outerSwipeId, planSwipeId, slotId: slot.slotId });
            });
            $slotsBar.append($chip);
        }
    };

    const loadVersion = (idx) => {
        if (ids.length === 0) {
            currentIndex = -1;
            $textarea.val('');
            $textarea.data('saved-value', '');
            $verLabel.text(`0\u200b/\u200b0`);
            $editArea.find('.ccore-edit-ver-prev, .ccore-edit-ver-next').css('visibility', 'hidden');
            $editArea.find('.ccore-voice-edit-merge').css('display', 'none');
            renderSlotChips(null, -1);
            refreshLiveParseStatus();
            scrollTextareaToBottom($textarea);
            return;
        }
        if (idx < 0) idx = 0;
        if (idx >= ids.length) idx = ids.length - 1;
        currentIndex = idx;
        const planSwipeId = ids[idx];
        const plan = readImagePlanVersion(mesId, outerSwipeId, planSwipeId);
        const text = plan?.text || serializeImagePlanToTags(plan);
        $textarea.val(text);
        $textarea.data('saved-value', text);
        $verLabel.text(`${idx + 1}\u200b/\u200b${ids.length}`);
        $editArea.find('.ccore-edit-ver-prev, .ccore-edit-ver-next').css('visibility', ids.length > 1 ? 'visible' : 'hidden');
        $editArea.find('.ccore-img-edit-merge').css('display', ids.length >= 2 ? '' : 'none');
        renderSlotChips(plan, planSwipeId);
        refreshLiveParseStatus();
        scrollTextareaToBottom($textarea);
    };

    const onStoreUpdated = (e) => {
        if (e?.detail?.mesId !== mesId) return;
        const kind = e?.detail?.kind;
        if (kind && kind !== 'images') return;
        if (!document.body.contains($editArea[0])) return;
        if (String($textarea.val() || '') !== String($textarea.data('saved-value') ?? '')) return;
        refreshIds();
        loadVersion(currentIndex);
    };
    window.addEventListener(FLOOR_MODULES_UPDATED_EVENT, onStoreUpdated);

    const cleanup = () => {
        window.removeEventListener(FLOOR_MODULES_UPDATED_EVENT, onStoreUpdated);
    };
    $editArea.data('ccore-cleanup', cleanup);

    const closeEditor = () => {
        cleanup();
        $editArea.remove();
        $iframe.show();
    };

    $textarea.on('input', refreshLiveParseStatus);

    $editArea.find('.ccore-edit-ver-prev').on('click', (e) => {
        e.stopPropagation();
        if (ids.length <= 1) return;
        loadVersion((currentIndex - 1 + ids.length) % ids.length);
    });
    $editArea.find('.ccore-edit-ver-next').on('click', (e) => {
        e.stopPropagation();
        if (ids.length <= 1) return;
        loadVersion((currentIndex + 1) % ids.length);
    });

    $editArea.find('.ccore-edit-ver-add').on('click', (e) => {
        e.stopPropagation();
        const newId = createEmptyImagePlanVersion(mesId, outerSwipeId);
        if (newId < 0) {
            showToast.error('新建配图方案版本失败');
            return;
        }
        refreshIds();
        const newIdx = ids.indexOf(newId);
        loadVersion(newIdx >= 0 ? newIdx : ids.length - 1);
    });

    $editArea.find('.ccore-edit-ver-del').on('click', async (e) => {
        e.stopPropagation();
        if (ids.length === 0) return;
        const delIdx = currentIndex >= 0 ? currentIndex : ids.length - 1;
        const delSwipe = ids[delIdx];
        const delPlan = readImagePlanVersion(mesId, outerSwipeId, delSwipe);
        const imageCount = (delPlan?.slots || []).reduce((acc, s) => acc + (s?.images?.length || 0), 0);

        const $body = $('<div>').append(
            $('<p>').text(`确定删除配图方案版本 ${delIdx + 1}（共 ${ids.length} 个）吗？此操作不可恢复。`),
        );
        let $diskCb = null;
        if (imageCount > 0) {
            $diskCb = $('<input type="checkbox">');
            $body.append(
                $('<label>')
                    .css({ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', marginTop: '8px', cursor: 'pointer' })
                    .append($diskCb, document.createTextNode(`同时删除磁盘上关联的 ${imageCount} 张图片文件`)),
            );
        }
        const result = await createStyledPopup($body, POPUP_TYPE.CONFIRM, '', {
            okButton: '删除',
            cancelButton: '取消',
        }).show();
        if (result !== POPUP_RESULT.AFFIRMATIVE) return;

        if ($diskCb?.prop('checked') && delPlan) {
            await deletePlanDiskImages(delPlan, {
                mesId,
                outerSwipeId,
                planSwipeId: delSwipe,
                extraGenName: '',
            });
        }
        const remainingAfter = ids.length - 1;
        deleteImagePlan(mesId, outerSwipeId, delSwipe);
        if (remainingAfter === 0) {
            closeEditor();
        } else {
            refreshIds();
            loadVersion(Math.min(delIdx, ids.length - 1));
        }
    });

    $editArea.find('.ccore-img-edit-add-slot').on('click', (e) => {
        e.stopPropagation();
        if (String($textarea.val() || '') !== String($textarea.data('saved-value') ?? '')) {
            showToast('文本框有未保存改动，请先点右上角 ✓ 保存或 ✕ 取消', 'warning');
            return;
        }
        let targetPlanId = (ids.length > 0 && currentIndex >= 0) ? ids[currentIndex] : -1;
        if (targetPlanId < 0) {
            targetPlanId = createEmptyImagePlanVersion(mesId, outerSwipeId);
            if (targetPlanId < 0) {
                showToast.error('新建配图方案失败');
                return;
            }
            refreshIds();
            currentIndex = Math.max(0, ids.indexOf(targetPlanId));
        }
        const created = addSlotToPlanVersion(mesId, outerSwipeId, targetPlanId, {});
        if (!created) {
            showToast.error(`#${mesId} 新增配图槽位失败`);
            return;
        }
        refreshIds();
        loadVersion(currentIndex);
        openImageSlotEditor({
            mesId,
            outerSwipeId,
            planSwipeId: created.planSwipeId,
            slotId: created.slot.slotId,
        });
    });

    $editArea.find('.ccore-img-edit-merge').on('click', async (e) => {
        e.stopPropagation();
        if (ids.length < 2 || currentIndex < 0) return;
        if (String($textarea.val() || '') !== String($textarea.data('saved-value') ?? '')) {
            showToast('文本框有未保存改动，请先点右上角 ✓ 保存或 ✕ 取消', 'warning');
            return;
        }
        const targetSwipe = ids[currentIndex];
        const otherEntries = ids
            .map((sid, idx) => ({ sid, idx, plan: readImagePlanVersion(mesId, outerSwipeId, sid) }))
            .filter(item => item.sid !== targetSwipe && item.plan);
        if (otherEntries.length === 0) return;

        const targetPlanNow = readImagePlanVersion(mesId, outerSwipeId, targetSwipe);
        const curSlotCnt = Array.isArray(targetPlanNow?.slots) ? targetPlanNow.slots.length : 0;
        const curImgCnt = (targetPlanNow?.slots || []).reduce((sum, s) => sum + (Array.isArray(s?.images) ? s.images.length : 0), 0);
        const targetLabel = `版本 ${currentIndex + 1}/${ids.length}`;

        const $body = $('<div>').css({ display: 'flex', flexDirection: 'column', gap: '8px', textAlign: 'left', fontSize: '13px' });
        const $targetBox = $('<div>').css({
            padding: '6px 8px',
            borderRadius: '6px',
            border: '1px solid var(--ccore-host-border, rgba(128,128,128,0.35))',
            background: 'rgba(128,128,128,0.08)',
            fontSize: '12px',
        }).text(`保留当前方案：${targetLabel}（${curSlotCnt} 个槽位，${curImgCnt} 张图）`);
        const $sel = $('<select>').css({ width: '100%', padding: '6px 8px', borderRadius: '6px' });
        for (const item of otherEntries) {
            const cnt = Array.isArray(item.plan.slots) ? item.plan.slots.length : 0;
            const imgCnt = (item.plan.slots || []).reduce((sum, s) => sum + (Array.isArray(s?.images) ? s.images.length : 0), 0);
            $sel.append($('<option>').val(String(item.sid)).attr('data-ver-label', `版本 ${item.idx + 1}/${ids.length}`).text(`版本 ${item.idx + 1}/${ids.length}（${cnt} 个槽位，${imgCnt} 张图）`));
        }
        const $delCb = $('<input type="checkbox">');
        const $delText = $('<span>');
        const syncDelText = () => {
            const srcLabel = $sel.find('option:selected').attr('data-ver-label') || '所选源方案';
            $delText.text(`合并后删除源方案「${srcLabel}」（保留「${targetLabel}」及磁盘图片文件）`);
        };
        $sel.on('change', syncDelText);
        syncDelText();
        $body.append(
            $targetBox,
            $('<label>').css({ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px' })
                .append($('<span>').text('选择要并入的源方案：'), $sel),
            $('<p>').css({ margin: 0, fontSize: '12px', opacity: 0.85 })
                .text(`规则：保留「${targetLabel}」原有全部槽位与图片，把所选源方案中不重复的槽位与图片追加合并到「${targetLabel}」（重复项跳过，冲突 ID 自动顺延）。`),
            $('<label>').css({ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', cursor: 'pointer' })
                .append($delCb, $delText),
        );

        const result = await createStyledPopup($body, POPUP_TYPE.CONFIRM, '', {
            okButton: '确认合并',
            cancelButton: '取消',
        }).show();
        if (result !== POPUP_RESULT.AFFIRMATIVE) return;

        const srcSwipe = Number($sel.val());
        const targetPlan = readImagePlanVersion(mesId, outerSwipeId, targetSwipe);
        const sourcePlan = readImagePlanVersion(mesId, outerSwipeId, srcSwipe);
        if (!targetPlan || !sourcePlan) return;

        const defaultSize = configManager.getImageConfig()?.nai?.defaultSize || '832x1216';
        const { plan: merged, addedCount, skippedCount } = mergeImagePlansCore(targetPlan, sourcePlan, { defaultSize });
        writeImagePlanVersion(mesId, outerSwipeId, targetSwipe, merged);
        if ($delCb.prop('checked')) {
            deleteImagePlan(mesId, outerSwipeId, srcSwipe);
        }
        syncCurrentOpenChatToImageIndex({ silent: true });
        refreshIds();
        const nextIdx = Math.max(0, ids.indexOf(targetSwipe));
        loadVersion(nextIdx);
        const dupMsg = skippedCount > 0 ? `（跳过 ${skippedCount} 个重复）` : '';
        showToast(`已合并 ${addedCount} 个槽位${dupMsg}到版本 ${nextIdx + 1}`, 'success');
    });

    $editArea.find('.ccore-img-edit-sample').on('click', (e) => {
        e.stopPropagation();
        const { paragraphs, defaultSize } = getParseParams();
        const q1 = (paragraphs[0]?.text || '第一段').replace(/\|/g, ' ').slice(0, 20);
        const q2 = (paragraphs[1]?.text || q1).replace(/\|/g, ' ').slice(0, 20);
        const sample = [
            '<ccore_image>',
            `[scene|pos:${q1}|at:after|size:${defaultSize}|tags:1girl, solo, upper body, sunlight, soft lighting, detailed background]`,
            '[char|at:C3|tags:1girl, silver hair, blue eyes, gentle smile|uc:extra fingers]',
            '</ccore_image>',
            '',
            '<ccore_image>',
            `[scene|pos:${q2}|at:after|size:1216x832|preset:none|tags:no humans, scenery, sunset sky, warm light, wide shot]`,
            '</ccore_image>',
        ].join('\n');
        $textarea.val(sample);
        refreshLiveParseStatus();
    });

    const saveCurrentPlan = async (closeAfter = true) => {
        const { defaultSize } = getParseParams();
        const { rawText, parsed } = refreshLiveParseStatus();

        if (!rawText.trim()) {
            if (ids.length === 0 || currentIndex < 0) {
                if (closeAfter) closeEditor();
                return true;
            }
            const targetId = ids[currentIndex];
            const prevPlan = readImagePlanVersion(mesId, outerSwipeId, targetId);
            const cleared = normalizeImagePlan({
                ...(prevPlan || {}),
                text: '',
                source: 'manual',
                slots: [],
            }, { defaultSize });
            writeImagePlanVersion(mesId, outerSwipeId, targetId, cleared);
            $textarea.data('saved-value', '');
            if (closeAfter) closeEditor();
            return true;
        }

        if (parsed.slots.length === 0) {
            showToast(parsed.errors?.[0] || '未检测到有效的 <ccore_image> 配图标签，保存已取消', 'error');
            return false;
        }

        const hasExistingVersion = ids.length > 0 && currentIndex >= 0;
        const targetId = hasExistingVersion ? ids[currentIndex] : null;
        const prevPlan = targetId !== null ? readImagePlanVersion(mesId, outerSwipeId, targetId) : null;
        const prevSlots = Array.isArray(prevPlan?.slots) ? prevPlan.slots : [];

        // 按 slotId → anchor.quote → 数量一致时同索引，精准保留已生成的图片指针与 migratedFrom 元数据
        const mergedSlots = preserveImagesOnEditedSlots(parsed.slots, prevSlots, {
            explicitSlotIds: parsed.explicitSlotIds,
        });

        const nextPlan = normalizeImagePlan({
            text: rawText,
            source: 'manual',
            createdAt: prevPlan?.createdAt || Date.now(),
            slots: mergedSlots,
        }, { defaultSize });

        if (hasExistingVersion) {
            const ok = writeImagePlanVersion(mesId, outerSwipeId, targetId, nextPlan);
            if (!ok) {
                showToast.error('保存配图方案失败');
                return false;
            }
        } else {
            const newId = saveImagePlan(mesId, outerSwipeId, nextPlan, { mode: 'append' });
            if (newId < 0) {
                showToast.error('新建配图方案失败');
                return false;
            }
        }
        $textarea.data('saved-value', rawText);
        showToast(`已保存 ${mergedSlots.length} 个配图槽位`, 'success');
        if (closeAfter) closeEditor();
        return true;
    };

    $editArea.data('ccore-custom-save', saveCurrentPlan);

    $editArea.find('.ccore-edit-save').on('click', async (e) => {
        const $btn = $(e.currentTarget);
        if ($btn.hasClass('disabled')) return;
        $btn.addClass('disabled').css('opacity', 0.5);
        const ok = await saveCurrentPlan(true);
        if (!ok) {
            $btn.removeClass('disabled').css('opacity', '');
        }
    });

    $editArea.find('.ccore-edit-cancel').on('click', closeEditor);

    loadVersion(currentIndex);
    $container.append($editArea);
    scrollEditAreaToBottom($editArea[0]);
}

/**
 * 正文配音专用内联编辑器（镜像 renderImagePlanEditArea）
 */
function renderVoicePlanEditArea({ mesId, outerSwipeId, outerSwipeDisplay, $container, $iframe }) {
    ensureInlineVoiceCss();
    let ids = getGeneratorVersionIds(mesId, VOICE_GEN_NAME, outerSwipeId);
    let currentIndex = ids.indexOf(getActiveGeneratorSwipe(mesId, VOICE_GEN_NAME, outerSwipeId));
    if (currentIndex === -1) currentIndex = ids.length > 0 ? ids.length - 1 : -1;

    const refreshIds = () => {
        ids = getGeneratorVersionIds(mesId, VOICE_GEN_NAME, outerSwipeId);
        if (ids.length === 0) {
            currentIndex = -1;
        } else if (currentIndex < 0 || currentIndex >= ids.length) {
            currentIndex = ids.length - 1;
        }
    };

    const $editArea = $(`
        <div class="ccore-edit-area" data-ccore-gen="${VOICE_GEN_NAME}" data-ccore-mesid="${mesId}" data-ccore-old-outer="${outerSwipeId}" style="position:relative;margin:5px 0;padding:5px;border:1px solid var(--ccore-host-border);border-radius:5px;">
            <div class="ccore-edit-versionbar" style="display:flex;align-items:center;gap:4px;margin-bottom:4px;font-size:12px;color:var(--ccore-host-text);min-height:24px;">
                <span class="ccore-edit-ver-outer" style="opacity:0.6;margin-right:auto;">#${mesId} · ${outerSwipeDisplay} · 配音</span>
                <span class="ccore-edit-ver-prev" style="cursor:pointer;font-weight:bold;padding:0 2px;" title="上一个版本">‹</span>
                <span class="ccore-edit-ver-label" data-ccore-ver-label style="padding:0 2px;min-width:20px;text-align:center;">0\u200b/\u200b0</span>
                <span class="ccore-edit-ver-next" style="cursor:pointer;font-weight:bold;padding:0 2px;" title="下一个版本">›</span>
                <span class="ccore-edit-ver-add menu_button interactable" style="cursor:pointer;font-size:11px;padding:1px 4px;line-height:1;margin:0;" title="新建配音方案版本" tabindex="0" role="button"><i class="fa-solid fa-plus"></i></span>
                <span class="ccore-edit-ver-del menu_button interactable" style="cursor:pointer;font-size:11px;padding:1px 4px;line-height:1;margin:0;" title="删除当前配音方案版本" tabindex="0" role="button"><i class="fa-solid fa-trash-can"></i></span>
                <div class="ccore-edit-actions" style="display:flex;gap:2px;margin-left:8px;">
                    <span class="ccore-edit-save menu_button interactable" style="cursor:pointer;font-size:11px;padding:1px 4px;line-height:1;margin:0;background-color:var(--okGreen70a);" title="确认保存" tabindex="0" role="button"><i class="fa-solid fa-check"></i></span>
                    <span class="ccore-edit-cancel menu_button interactable" style="cursor:pointer;font-size:11px;padding:1px 4px;line-height:1;margin:0;background-color:var(--crimson70a);" title="取消" tabindex="0" role="button"><i class="fa-solid fa-xmark"></i></span>
                </div>
            </div>
            <div class="ccore-voice-edit-toolbar" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:5px;font-size:11px;">
                <div class="ccore-voice-edit-slots" style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-right:auto;"></div>
                <button type="button" class="ccore-voice-edit-add-slot menu_button interactable" style="cursor:pointer;font-size:11px;padding:2px 6px;line-height:1.2;margin:0;width:auto;white-space:nowrap;" title="在当前方案下新增一个配音槽位">+ 新增槽位</button>
                <button type="button" class="ccore-voice-edit-merge menu_button interactable" style="cursor:pointer;font-size:11px;padding:2px 6px;line-height:1.2;margin:0;width:auto;white-space:nowrap;display:none;" title="将另一个版本的配音槽位合并到当前方案">合并方案</button>
                <button type="button" class="ccore-voice-edit-sample menu_button interactable" style="cursor:pointer;font-size:11px;padding:2px 6px;line-height:1.2;margin:0;width:auto;white-space:nowrap;" title="按当前正文段落填入 <ccore_voice> 示例标签">填入示例</button>
            </div>
            <textarea class="edit_textarea mdHotkeys ccore-edit-textarea" placeholder="贴入或编辑 <ccore_voice> 与 [line|...] + 换行台词体；或点击上方「+ 新增槽位」" style="width:100%;min-height:110px;max-height:50vh;max-height:50dvh;resize:vertical;font-family:monospace;font-size:13px;box-sizing:border-box;"></textarea>
            <div class="ccore-voice-edit-status" style="margin-top:4px;font-size:11px;opacity:0.78;line-height:1.35;"></div>
        </div>
    `);

    const $textarea = $editArea.find('.ccore-edit-textarea');
    const $verLabel = $editArea.find('.ccore-edit-ver-label');
    const $slotsBar = $editArea.find('.ccore-voice-edit-slots');
    const $statusLine = $editArea.find('.ccore-voice-edit-status');

    const getDefaultLang = () => {
        const tl = configManager.getVoiceConfig()?.prompt?.targetLanguage || 'same';
        return tl === 'same' ? 'auto' : tl;
    };

    const refreshLiveParseStatus = () => {
        const rawText = String($textarea.val() || '');
        if (!rawText.trim()) {
            $statusLine.text('当前文本为空（可贴入 <ccore_voice> 标签、点击「填入示例」或「+ 新增槽位」）').css('color', '');
            return { rawText, parsed: { slots: [], warnings: [], errors: [], explicitSlotIds: [] } };
        }
        const parsed = parseVoicePlanText(rawText, {
            paragraphs: getParagraphsForFloor(mesId),
            defaultLang: getDefaultLang(),
            resolveVoiceRef: (name) => voiceProfileStore.resolveVoiceRef(name),
        });
        const notes = [...(parsed.warnings || []), ...(parsed.errors || [])];
        if (parsed.slots.length > 0) {
            const warnText = notes.length > 0 ? ` · ⚠ ${notes.join('；')}` : '';
            $statusLine.text(`解析预览：${parsed.slots.length} 条台词槽位${warnText}`).css('color', notes.length > 0 ? '#f59e0b' : '');
        } else {
            $statusLine.text(`⚠ ${parsed.errors[0] || '未解析到有效配音标签'}`).css('color', 'var(--crimson, #ef4444)');
        }
        return { rawText, parsed };
    };

    const renderSlotChips = (plan, planSwipeId) => {
        $slotsBar.empty();
        const slots = Array.isArray(plan?.slots) ? plan.slots : [];
        if (slots.length === 0) {
            $slotsBar.append($('<span>').css({ opacity: 0.6 }).text('暂无槽位'));
            return;
        }
        for (const slot of slots) {
            const audioCount = Array.isArray(slot.audios) ? slot.audios.length : 0;
            const $chip = $('<button type="button">')
                .addClass('menu_button interactable')
                .css({ cursor: 'pointer', fontSize: '11px', padding: '2px 6px', lineHeight: '1.2', margin: 0, width: 'auto', whiteSpace: 'nowrap' })
                .attr('title', `点击编辑槽位 ${slot.slotId}（${audioCount} 条音频）`)
                .text(`${slot.slotId} · ${audioCount}音`);
            $chip.on('click', (e) => {
                e.stopPropagation();
                if (String($textarea.val() || '') !== String($textarea.data('saved-value') ?? '')) {
                    showToast('文本框有未保存改动，请先点右上角 ✓ 保存或 ✕ 取消', 'warning');
                    return;
                }
                openVoiceSlotEditor({ mesId, outerSwipeId, planSwipeId, slotId: slot.slotId });
            });
            $slotsBar.append($chip);
        }
    };

    const loadVersion = (idx) => {
        if (ids.length === 0) {
            currentIndex = -1;
            $textarea.val('');
            $textarea.data('saved-value', '');
            $verLabel.text(`0\u200b/\u200b0`);
            $editArea.find('.ccore-edit-ver-prev, .ccore-edit-ver-next').css('visibility', 'hidden');
            $editArea.find('.ccore-voice-edit-merge').css('display', 'none');
            renderSlotChips(null, -1);
            refreshLiveParseStatus();
            return;
        }
        currentIndex = Math.max(0, Math.min(ids.length - 1, idx));
        const planSwipeId = ids[currentIndex];
        const plan = readVoicePlanVersion(mesId, outerSwipeId, planSwipeId);
        const text = plan ? (plan.slots?.length ? serializeVoicePlanToTags(plan) : (plan.text || '')) : '';
        $textarea.val(text);
        $textarea.data('saved-value', text);
        $verLabel.text(`${currentIndex + 1}\u200b/\u200b${ids.length}`);
        const arrowVis = ids.length > 1 ? 'visible' : 'hidden';
        $editArea.find('.ccore-edit-ver-prev, .ccore-edit-ver-next').css('visibility', arrowVis);
        $editArea.find('.ccore-voice-edit-merge').css('display', ids.length >= 2 ? '' : 'none');
        renderSlotChips(plan, planSwipeId);
        refreshLiveParseStatus();
    };

    const closeEditArea = () => {
        $editArea.remove();
        $iframe?.show();
    };

    $textarea.on('input', refreshLiveParseStatus);

    $editArea.find('.ccore-edit-ver-prev').on('click', (e) => {
        e.stopPropagation();
        if (ids.length <= 1) return;
        loadVersion((currentIndex - 1 + ids.length) % ids.length);
    });
    $editArea.find('.ccore-edit-ver-next').on('click', (e) => {
        e.stopPropagation();
        if (ids.length <= 1) return;
        loadVersion((currentIndex + 1) % ids.length);
    });

    $editArea.find('.ccore-edit-ver-add').on('click', (e) => {
        e.stopPropagation();
        const newId = createEmptyVoicePlanVersion(mesId, outerSwipeId);
        if (newId < 0) {
            showToast('新建配音方案版本失败', 'error');
            return;
        }
        refreshIds();
        loadVersion(ids.indexOf(newId));
    });

    $editArea.find('.ccore-edit-ver-del').on('click', async (e) => {
        e.stopPropagation();
        if (ids.length === 0 || currentIndex < 0) return;
        const planSwipeId = ids[currentIndex];
        const plan = readVoicePlanVersion(mesId, outerSwipeId, planSwipeId);
        if (!window.confirm(`确定删除配音方案版本 #${currentIndex + 1} 吗？（若存在未被其他位置引用的磁盘音频将一并清理）`)) return;
        if (plan) {
            await deletePlanDiskAudios(plan, { mesId, outerSwipeId, planSwipeId, extraGenName: '' });
        }
        deleteVoicePlan(mesId, outerSwipeId, planSwipeId);
        refreshIds();
        loadVersion(currentIndex);
    });

    $editArea.find('.ccore-voice-edit-merge').on('click', async (e) => {
        e.stopPropagation();
        if (ids.length < 2 || currentIndex < 0) return;
        if (String($textarea.val() || '') !== String($textarea.data('saved-value') ?? '')) {
            showToast('文本框有未保存改动，请先点右上角 ✓ 保存或 ✕ 取消', 'warning');
            return;
        }
        const targetSwipe = ids[currentIndex];
        const otherEntries = ids
            .map((sid, idx) => ({ sid, idx, plan: readVoicePlanVersion(mesId, outerSwipeId, sid) }))
            .filter(item => item.sid !== targetSwipe && item.plan);
        if (otherEntries.length === 0) return;

        const targetPlanNow = readVoicePlanVersion(mesId, outerSwipeId, targetSwipe);
        const curSlotCnt = Array.isArray(targetPlanNow?.slots) ? targetPlanNow.slots.length : 0;
        const curAudCnt = (targetPlanNow?.slots || []).reduce((sum, s) => sum + (Array.isArray(s?.audios) ? s.audios.length : 0), 0);
        const targetLabel = `版本 ${currentIndex + 1}/${ids.length}`;

        const $body = $('<div>').css({ display: 'flex', flexDirection: 'column', gap: '8px', textAlign: 'left', fontSize: '13px' });
        const $targetBox = $('<div>').css({
            padding: '6px 8px',
            borderRadius: '6px',
            border: '1px solid var(--ccore-host-border, rgba(128,128,128,0.35))',
            background: 'rgba(128,128,128,0.08)',
            fontSize: '12px',
        }).text(`保留当前方案：${targetLabel}（${curSlotCnt} 个槽位，${curAudCnt} 条音）`);
        const $sel = $('<select>').css({ width: '100%', padding: '6px 8px', borderRadius: '6px' });
        for (const item of otherEntries) {
            const cnt = Array.isArray(item.plan.slots) ? item.plan.slots.length : 0;
            const audCnt = (item.plan.slots || []).reduce((sum, s) => sum + (Array.isArray(s?.audios) ? s.audios.length : 0), 0);
            $sel.append($('<option>').val(String(item.sid)).attr('data-ver-label', `版本 ${item.idx + 1}/${ids.length}`).text(`版本 ${item.idx + 1}/${ids.length}（${cnt} 个槽位，${audCnt} 条音）`));
        }
        const $modeSel = $('<select>').css({ width: '100%', padding: '6px 8px', borderRadius: '6px' }).append(
            $('<option>').val('append').text(`追加不重复槽位：保留「${targetLabel}」现有槽位与语音，追加源方案新槽位及源语音`),
            $('<option>').val('replace_by_id').text(`按槽位 ID 覆盖合并：同 ID 槽位用源方案内容更新「${targetLabel}」，保留「${targetLabel}」已合成语音`),
        );
        const $delCb = $('<input type="checkbox">');
        const $delText = $('<span>');
        const syncDelText = () => {
            const srcLabel = $sel.find('option:selected').attr('data-ver-label') || '所选源方案';
            $delText.text(`合并后删除源方案「${srcLabel}」（保留「${targetLabel}」及磁盘音频文件）`);
        };
        $sel.on('change', syncDelText);
        syncDelText();
        $body.append(
            $targetBox,
            $('<label>').css({ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px' })
                .append($('<span>').text('选择要并入的源方案：'), $sel),
            $('<label>').css({ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px' })
                .append($('<span>').text('合并方式：'), $modeSel),
            $('<label>').css({ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', cursor: 'pointer' })
                .append($delCb, $delText),
        );

        const result = await createStyledPopup($body, POPUP_TYPE.CONFIRM, '', {
            okButton: '确认合并',
            cancelButton: '取消',
        }).show();
        if (result !== POPUP_RESULT.AFFIRMATIVE) return;

        const srcSwipe = Number($sel.val());
        const mergeMode = $modeSel.val();
        const targetPlan = readVoicePlanVersion(mesId, outerSwipeId, targetSwipe);
        const sourcePlan = readVoicePlanVersion(mesId, outerSwipeId, srcSwipe);
        if (!targetPlan || !sourcePlan) return;

        const defaultLang = getDefaultLang();
        let mergedPlan = null;
        let msg = '';
        if (mergeMode === 'replace_by_id') {
            const res = mergeVoicePlansBySlotIdCore(targetPlan, sourcePlan, { defaultLang });
            mergedPlan = res.plan;
            msg = `已按 ID 合并：更新 ${res.updatedCount} 个、新增 ${res.addedCount} 个槽位（保留 ${res.preservedAudioSlotCount} 个已配音槽位）`;
        } else {
            const res = mergeVoicePlansAppendCore(targetPlan, sourcePlan, { defaultLang, preserveSourceAudios: true });
            mergedPlan = res.plan;
            const dupMsg = res.skippedCount > 0 ? `（跳过 ${res.skippedCount} 个重复）` : '';
            msg = `已追加合并 ${res.addedCount} 个槽位${dupMsg}到版本 ${currentIndex + 1}`;
        }
        writeVoicePlanVersion(mesId, outerSwipeId, targetSwipe, mergedPlan);
        if ($delCb.prop('checked')) {
            deleteVoicePlan(mesId, outerSwipeId, srcSwipe);
        }
        refreshIds();
        const nextIdx = Math.max(0, ids.indexOf(targetSwipe));
        loadVersion(nextIdx);
        showToast(msg, 'success');
    });

    $editArea.find('.ccore-voice-edit-sample').on('click', (e) => {
        e.stopPropagation();
        const paras = getParagraphsForFloor(mesId);
        const firstQuote = (paras[0]?.text || '示例段落片段').replace(/\s+/g, ' ').trim().slice(0, 16);
        const sample = `<ccore_voice>\n[line|pos:${firstQuote}|at:after|speaker:角色A|emotion:sad|tags:sigh|speed:1.0|lang:${getDefaultLang()}]\n[sigh] 你终于回来了……\n</ccore_voice>`;
        $textarea.val(sample);
        refreshLiveParseStatus();
    });

    $editArea.find('.ccore-voice-edit-add-slot').on('click', (e) => {
        e.stopPropagation();
        let targetPlanId = (ids.length > 0 && currentIndex >= 0) ? ids[currentIndex] : -1;
        if (targetPlanId < 0) {
            targetPlanId = createEmptyVoicePlanVersion(mesId, outerSwipeId);
            if (targetPlanId < 0) {
                showToast('创建配音方案失败', 'error');
                return;
            }
            refreshIds();
            currentIndex = ids.indexOf(targetPlanId);
        }
        const paras = getParagraphsForFloor(mesId);
        const firstQuote = (paras[0]?.text || '').replace(/\s+/g, ' ').trim().slice(0, 20);
        const added = addVoiceSlotToPlanVersion(mesId, outerSwipeId, targetPlanId, {
            para: 0,
            quote: firstQuote,
            at: 'after',
            lang: getDefaultLang(),
            text: '',
        });
        if (!added) {
            showToast('新增槽位失败', 'error');
            return;
        }
        loadVersion(ids.indexOf(targetPlanId));
        openVoiceSlotEditor({ mesId, outerSwipeId, planSwipeId: targetPlanId, slotId: added.slot.slotId });
    });

    $editArea.find('.ccore-edit-cancel').on('click', (e) => {
        e.stopPropagation();
        closeEditArea();
    });

    $editArea.find('.ccore-edit-save').on('click', (e) => {
        e.stopPropagation();
        const { rawText, parsed } = refreshLiveParseStatus();
        if (!rawText.trim()) {
            showToast('内容为空，若要清空请点删除按钮', 'warning');
            return;
        }
        if (parsed.slots.length === 0) {
            showToast(`保存失败：${parsed.errors[0] || '未解析到有效配音槽位'}`, 'error');
            return;
        }
        let targetPlanId = (ids.length > 0 && currentIndex >= 0) ? ids[currentIndex] : -1;
        if (targetPlanId < 0) {
            targetPlanId = createEmptyVoicePlanVersion(mesId, outerSwipeId);
            refreshIds();
            currentIndex = ids.indexOf(targetPlanId);
        }
        const prevPlan = readVoicePlanVersion(mesId, outerSwipeId, targetPlanId);
        const mergedSlots = preserveAudiosOnEditedSlots(parsed.slots, prevPlan?.slots || [], {
            explicitSlotIds: parsed.explicitSlotIds,
        });
        const nextPlan = normalizeVoicePlan({
            text: rawText,
            source: prevPlan?.source || 'manual',
            createdAt: prevPlan?.createdAt || Date.now(),
            ...(prevPlan?.promptIds ? { promptIds: prevPlan.promptIds } : {}),
            slots: mergedSlots,
        }, { defaultLang: getDefaultLang() });

        if (!writeVoicePlanVersion(mesId, outerSwipeId, targetPlanId, nextPlan)) {
            showToast('保存配音方案失败', 'error');
            return;
        }
        setActiveGeneratorSwipe(mesId, VOICE_GEN_NAME, outerSwipeId, targetPlanId);
        showToast(`已保存 ${nextPlan.slots.length} 条配音槽位`, 'success');
        closeEditArea();
    });

    loadVersion(currentIndex);
    $container.append($editArea);
    $iframe?.hide();
    scrollEditAreaToBottom($editArea[0]);
}

/**
 * 编辑生成内容（小剧场、角色心理等）/ 模块数据（genName='modules'）
 * 支持多版本（innerSwipe）：编辑区顶部显示版本切换（‹ 当前/总数 ›），
 * 读取当前激活版本，保存写回当前编辑的版本（不自动切 active）。
 * @param {number} mesId
 * @param {string} generatorName - 'modules' 或 generator.name
 * @param {Object} [opts]
 * @param {boolean} [opts.isModule] - 模块编辑（保存后做增量模块判断刷新下游）
 */
async function onEditGeneratedContent(mesId, generatorName, opts = {}) {
    const isModule = opts.isModule === true || generatorName === 'modules';
    // 编辑/查看已存内容不要求异步开关开启（便于 debug 查看保存内容）
    const $message = $(`.mes[mesid="${mesId}"]`);
    if (!$message.length) {
        errorLog(LOG_TAG, `找不到消息 ${mesId}`);
        return;
    }

    let $container = $message.find(`#${CONTEXT_MSG_CONTAINER_ID}`);
    if (!$container.length) {
        // 与 updateUItoMsgBottom 的创建方式保持一致：带 .continuity-context-bottom-ui（宽度/flex 规则），
        // 且插到 .mes_text 之后。.mes 是 flex 行容器，直接 append 到 .mes 会被排到头像右侧、宽度塌缩。
        const containerEl = await createContextContainer(CONTEXT_MSG_CONTAINER_ID, $message);
        $message.find('.mes_text').after(containerEl);
        $container = $(containerEl);
    }

    // 已有编辑区：若属同一 generator → 不重复创建，直接返回（已在编辑该 generator）
    // 若属其他 generator/模块 → 替换为先：若有未保存改动，先确认丢弃，再替换成新的编辑区
    // 先引用 iframe（后续保存/取消/替换都需它）
    const $iframe = $container.find('iframe');
    const $existing = $container.find('.ccore-edit-area');
    if ($existing.length) {
        const existingGen = $existing.attr('data-ccore-gen');
        if (existingGen === generatorName) return;
        // 判断已有编辑框是否有未保存改动（textarea 值 ≠ 其当前显示版本的值）
        const hasDirty = (() => {
            const ta = $existing.find('.ccore-edit-textarea');
            const curVal = String(ta.val() || '');
            // 记录在某版本上；若该版本存在且值不同则视为未保存
            const savedVal = $existing.find('.ccore-edit-textarea').data('saved-value');
            return curVal !== String(savedVal ?? '');
        })();
        if (hasDirty) {
            try {
                const $body = $('<div>').append(
                    $('<p>').text('当前编辑器有未保存的改动，切换编辑器将丢弃该改动。是否继续？'),
                );
        const result = await createStyledPopup($body, POPUP_TYPE.CONFIRM, '', {
            okButton: '丢弃并切换',
            cancelButton: '取消',
        }).show();
                if (result !== POPUP_RESULT.AFFIRMATIVE) return;
            } catch (err) {
                errorLog(LOG_TAG, '替换编辑器确认弹窗失败:', err);
                return;
            }
        }
        const prevCleanup = $existing.data('ccore-cleanup');
        if (typeof prevCleanup === 'function') prevCleanup();
        $existing.remove();
        $iframe.hide();
    } else {
        // 无既有编辑区：隐藏 iframe
        $iframe.hide();
    }

    const outerSwipeId = chat[mesId]?.swipe_id ?? 0;

    // 楼层/swipe 显示：仿 ST 聊天右下角 swipe 样式「#楼层 · 当前/总数」（formatSwipeCounter 的 x\u200b/y 格式）
    const totalSwipes = chat[mesId]?.swipes?.length ?? 1;
    const outerSwipeDisplay = `${Number(outerSwipeId) + 1}\u200b/\u200b${totalSwipes}`;

    // 正文配图专用内联编辑器：版本切换 / 新建 / 删除 / + 新增槽位 / 填入示例 / <ccore_image> 标签编辑与实时解析预览
    if (generatorName === IMAGE_GEN_NAME) {
        renderImagePlanEditArea({ mesId, outerSwipeId, outerSwipeDisplay, $container, $iframe });
        return;
    }

    // 正文配音专用内联编辑器：版本切换 / 新建 / 删除 / + 新增槽位 / 填入示例 / <ccore_voice> 标签编辑与实时解析预览
    if (generatorName === VOICE_GEN_NAME) {
        renderVoicePlanEditArea({ mesId, outerSwipeId, outerSwipeDisplay, $container, $iframe });
        return;
    }

    // 版本列表状态（含空版本，编辑区需看到手动新建的空版本）
    let versions = readAllGeneratorContents(mesId, generatorName, outerSwipeId, { includeEmpty: true });
    let ids = Object.keys(versions).map(Number).filter(n => Number.isFinite(n)).sort((a, b) => a - b);
    let currentIndex = ids.indexOf(getActiveGeneratorSwipe(mesId, generatorName, outerSwipeId));
    if (currentIndex === -1) currentIndex = ids.length > 0 ? ids.length - 1 : -1;

    // 重新读取版本列表（新建/删除后刷新）
    const refreshVersions = () => {
        versions = readAllGeneratorContents(mesId, generatorName, outerSwipeId, { includeEmpty: true });
        ids = Object.keys(versions).map(Number).filter(n => Number.isFinite(n)).sort((a, b) => a - b);
        // 若 currentIndex 越界，回退到最后一个版本；无版本则 -1（显示空）
        if (ids.length === 0) {
            currentIndex = -1;
        } else if (currentIndex < 0 || currentIndex >= ids.length) {
            currentIndex = ids.length - 1;
        }
    };

    // 构建编辑区（顶部栏：左=#楼层·swipe 计数，右=版本切换 + 新建/删除 + 确定/取消）
    // 按钮用 ST 原生 menu_button 样式 + FontAwesome 图标，但不用 mes_edit_* / mes_edit_buttons 类
    //（ST 编辑态逻辑会连坐控制 .mes_edit_buttons 显隐，script.js 点编辑显示、取消隐藏，会误伤我们的按钮）。
    // 内联覆盖小尺寸：缩小 padding / font-size，保持版本栏细高。
    const $editArea = $(`
        <div class="ccore-edit-area" data-ccore-gen="${generatorName}" data-ccore-mesid="${mesId}" data-ccore-old-outer="${outerSwipeId}" style="position:relative;margin:5px 0;padding:5px;border:1px solid var(--ccore-host-border);border-radius:5px;">
            <div class="ccore-edit-versionbar" style="display:flex;align-items:center;gap:4px;margin-bottom:4px;font-size:12px;color:var(--ccore-host-text);min-height:24px;">
                <span class="ccore-edit-ver-outer" style="opacity:0.6;margin-right:auto;">#${mesId} · ${outerSwipeDisplay}</span>
                <span class="ccore-edit-ver-prev" style="cursor:pointer;font-weight:bold;padding:0 2px;" title="上一个版本">‹</span>
                <span class="ccore-edit-ver-label" data-ccore-ver-label style="padding:0 2px;min-width:20px;text-align:center;">0\u200b/\u200b0</span>
                <span class="ccore-edit-ver-next" style="cursor:pointer;font-weight:bold;padding:0 2px;" title="下一个版本">›</span>
                <span class="ccore-edit-ver-add menu_button interactable" style="cursor:pointer;font-size:11px;padding:1px 4px;line-height:1;margin:0;" title="新建版本" tabindex="0" role="button"><i class="fa-solid fa-plus"></i></span>
                <span class="ccore-edit-ver-del menu_button interactable" style="cursor:pointer;font-size:11px;padding:1px 4px;line-height:1;margin:0;" title="删除当前版本" tabindex="0" role="button"><i class="fa-solid fa-trash-can"></i></span>
                <span class="ccore-edit-ver-continue menu_button interactable" style="cursor:pointer;font-size:11px;padding:1px 4px;line-height:1;margin:0;" title="继续生成（照搬 ST 继续机制，覆盖当前版本）" tabindex="0" role="button"><i class="fa-solid fa-forward"></i></span>
                <div class="ccore-edit-actions" style="display:flex;gap:2px;margin-left:8px;">
                    <span class="ccore-edit-save menu_button interactable" style="cursor:pointer;font-size:11px;padding:1px 4px;line-height:1;margin:0;background-color:var(--okGreen70a);" title="确认" tabindex="0" role="button"><i class="fa-solid fa-check"></i></span>
                    <span class="ccore-edit-cancel menu_button interactable" style="cursor:pointer;font-size:11px;padding:1px 4px;line-height:1;margin:0;background-color:var(--crimson70a);" title="取消" tabindex="0" role="button"><i class="fa-solid fa-xmark"></i></span>
                </div>
            </div>
            <textarea class="edit_textarea mdHotkeys ccore-edit-textarea" style="width:100%;min-height:80px;max-height:50vh;max-height:50dvh;resize:vertical;font-family:monospace;font-size:13px;box-sizing:border-box;"></textarea>
        </div>
    `);

    const $textarea = $editArea.find('.ccore-edit-textarea');
    const $verLabel = $editArea.find('.ccore-edit-ver-label');

    // 加载指定索引版本到 textarea；无版本时显示空 + 标签 0\u200b/\u200b0（仿 ST swipe 计数格式）
    const loadVersion = (idx) => {
        if (ids.length === 0) {
            currentIndex = -1;
            $textarea.val('');
            $textarea.data('saved-value', '');
            $verLabel.text(`0\u200b/\u200b0`);
            $editArea.find('.ccore-edit-ver-prev, .ccore-edit-ver-next').css('visibility', 'hidden');
            scrollTextareaToBottom($textarea);
            return;
        }
        if (idx < 0) idx = 0;
        if (idx >= ids.length) idx = ids.length - 1;
        currentIndex = idx;
        $textarea.val(versions[ids[idx]] || '');
        $textarea.data('saved-value', versions[ids[idx]] || '');
        $verLabel.text(`${idx + 1}\u200b/\u200b${ids.length}`);
        $editArea.find('.ccore-edit-ver-prev, .ccore-edit-ver-next').css('visibility', ids.length > 1 ? 'visible' : 'hidden');
        $editArea.find('.ccore-img-edit-merge').css('display', ids.length >= 2 ? '' : 'none');
        scrollTextareaToBottom($textarea);
    };

    // 版本切换
    $editArea.find('.ccore-edit-ver-prev').on('click', (e) => {
        e.stopPropagation();
        if (ids.length <= 1) return;
        loadVersion((currentIndex - 1 + ids.length) % ids.length);
    });
    $editArea.find('.ccore-edit-ver-next').on('click', (e) => {
        e.stopPropagation();
        if (ids.length <= 1) return;
        loadVersion((currentIndex + 1) % ids.length);
    });

    // 新建版本：追加一个空版本并切到它
    $editArea.find('.ccore-edit-ver-add').on('click', (e) => {
        e.stopPropagation();
        try {
            const newId = appendGeneratorContent(mesId, generatorName, outerSwipeId, '');
            if (newId < 0) {
                showToast.error('新建版本失败');
                return;
            }
            refreshVersions();
            // 切到新版本（新版本是最大 id，位于数组末尾）
            const newIdx = ids.indexOf(newId);
            loadVersion(newIdx >= 0 ? newIdx : ids.length - 1);
        } catch (err) {
            errorLog(LOG_TAG, `新建版本失败:`, err);
            showToast.error(`新建版本失败：${err.message}`);
        }
    });

    // 删除当前版本（删除后回退到剩余最后一个；全删则显示空，保存可重建）
    // 用 ST 原生 Popup（POPUP_TYPE.CONFIRM）确认，不使用浏览器原生 confirm（与 promptEntryActions 一致）
    $editArea.find('.ccore-edit-ver-del').on('click', async (e) => {
        e.stopPropagation();
        if (ids.length === 0) return;
        const delIdx = currentIndex >= 0 ? currentIndex : ids.length - 1;
        const delSwipe = ids[delIdx];
        try {
            const $body = $('<div>').append(
                $('<p>').text(`确定删除版本 ${delIdx + 1}（共 ${ids.length} 个）吗？此操作不可恢复。`),
            );
            const result = await createStyledPopup($body, POPUP_TYPE.CONFIRM, '', {
                okButton: '删除',
                cancelButton: '取消',
            }).show();
            if (result !== POPUP_RESULT.AFFIRMATIVE) return;
        } catch (err) {
            errorLog(LOG_TAG, '删除确认弹窗失败:', err);
            return;
        }
        const remainingAfter = ids.length - 1;
        // 删除前记录模块 active 文本（删除后 active 可能回退，需判断增量变化刷下游）
        const beforeModuleText = isModule ? readFloorModules(mesId, outerSwipeId) : '';
        try {
            deleteGeneratorContent(mesId, generatorName, outerSwipeId, delSwipe);
            // 若删除的是当前编辑版本，且后续还有版本 → 回退到删除位置或末尾；全删则空
            if (remainingAfter === 0) {
                // ⚠️ 2026-08-23 删到 0 个版本 → 直接关闭编辑框（不再停留在空编辑器）
                $editArea.remove();
                $iframe.show();
            } else {
                refreshVersions();
                loadVersion(Math.min(delIdx, ids.length - 1));
                // 非模块同步内存缓存（删后 active 可能变化）
                if (!isModule) {
                    const active = getActiveGeneratorSwipe(mesId, generatorName, outerSwipeId);
                    generatedContentCache.set(mesId, generatorName, readGeneratorContent(mesId, generatorName, outerSwipeId, active) || '');
                }
            }
            // 模块：删除导致 active 回退 → 对比删除前后模块文本，增量变化则刷下游
            if (isModule) {
                const afterModuleText = readFloorModules(mesId, outerSwipeId);
                if (incrementalModulesChanged(beforeModuleText, afterModuleText)) {
                    infoLog(LOG_TAG, `消息 ${mesId} 删除版本 ${delSwipe} 后模块文本变化，刷新下游`);
                    scheduleMsgBottom('suffix', mesId);
                    // ⚠️ 含非 after_body 增量模块 → 影响后续楼层正文内（force 后缀重渲染）
                    const affectInfo = resolveModuleChangeAffect(afterModuleText);
                    if (affectInfo.inline) {
                        const suffixIds = [];
                        document.querySelectorAll('#chat .mes').forEach(el => {
                            const id = Number(el.getAttribute('mesid'));
                            if (!Number.isNaN(id) && id >= Number(mesId)) suffixIds.push(id);
                        });
                        if (suffixIds.length > 0) checkRenderCurrentMessageContext(suffixIds, true);
                    }
                }
            }
            infoLog(LOG_TAG, `消息 ${mesId} ${generatorName} 删除版本 ${delSwipe}`);
        } catch (err) {
            errorLog(LOG_TAG, `删除版本失败:`, err);
            showToast.error(`删除版本失败：${err.message}`);
        }
    });

    // 继续生成（照搬 ST 正文「继续」机制）：以当前编辑版本文本为前缀，让模型接着写，结果覆盖当前版本
    $editArea.find('.ccore-edit-ver-continue').on('click', (e) => {
        e.stopPropagation();
        const prefix = String($textarea.val() || '').trim();
        if (!prefix) {
            showToast.warning('当前内容为空，无需继续');
            return;
        }
        const continueSwipe = ids[currentIndex];
        if (continueSwipe === undefined) {
            showToast.warning('无当前版本可继续');
            return;
        }
        // ⚠️ 编辑框无法像 ST 正文那样实时流式显示追加内容，点击继续后先立刻关框；生成由 continueGeneratorContent 延后执行
        $editArea.remove();
        $iframe.show();
        continueGeneratorContent(mesId, generatorName, prefix, continueSwipe);
    });

    loadVersion(currentIndex);
    $container.append($editArea);

    // ⚠️ 打开后默认定位到最底部（须在 append 之后：脱离文档的 textarea 量不到 scrollHeight）
    scrollEditAreaToBottom($editArea[0]);

    // 保存：无版本 → 新建（append 并激活）；有版本 → 写回当前编辑版本（不自动切 active）
    $editArea.find('.ccore-edit-save').on('click', async (e) => {
        const $btn = $(e.currentTarget);
        if ($btn.hasClass('disabled')) return;
        $btn.addClass('disabled').css('opacity', 0.5);
        const text = String($textarea.val() || '');
        let before = '';
        let targetSwipe;
        try {
            if (ids.length === 0 || currentIndex < 0) {
                // 无版本：保存即新建（append 自动激活）
                targetSwipe = appendGeneratorContent(mesId, generatorName, outerSwipeId, text);
                if (targetSwipe < 0) {
                    const msg = `保存失败：楼层 ${mesId} ${generatorName} 无法新建版本（楼层可能已不存在）`;
                    errorLog(LOG_TAG, msg);
                    showToast.error(msg);
                    $btn.removeClass('disabled').css('opacity', '');
                    return;
                }
                infoLog(LOG_TAG, `消息 ${mesId} ${generatorName} 数据已保存（新建版本 ${targetSwipe}，${text.length} 字符）`);
            } else {
                targetSwipe = ids[currentIndex];
                before = versions[targetSwipe] || '';
                // 写入指定版本（不自动改 active）
                writeGeneratorContent(mesId, generatorName, outerSwipeId, targetSwipe, text);
                infoLog(LOG_TAG, `消息 ${mesId} ${generatorName} 数据已保存到版本 ${targetSwipe}（${text.length} 字符）`);
            }
            // 非模块内容同步内存缓存（注入提示词用）
            if (!isModule) {
                generatedContentCache.set(mesId, generatorName, text);
            }
            $editArea.remove();
            $iframe.show();
            // ⚠️ 先让浏览器绘制「编辑框已关闭」，重活（模块下游增量渲染，同步且耗时）延到下一帧，
            //   否则同步阻塞当前帧 → 关闭动作要等重活结束才可见，表现为"点保存后卡一下才关掉"。
            if (isModule) {
                requestAnimationFrame(() => {
                    try {
                        // 模块：对比编辑前后「增量模块文本」→ 变化则刷下游（suffix），否则只刷该条（single）
                        if (incrementalModulesChanged(before, text)) {
                            infoLog(LOG_TAG, `消息 ${mesId} 增量模块文本变化，刷新下游`);
                            scheduleMsgBottom('suffix', mesId);
                            // ⚠️ 若变化内容含非 after_body 增量模块（embedded/body 系）→ 影响后续楼层正文内：
                            // force 后缀重渲染（后续楼层正文内模块 raw 可能已被样式替换，需重建原文再替换）。
                            const affectInfo = resolveModuleChangeAffect(text);
                            if (affectInfo.inline) {
                                const suffixIds = [];
                                document.querySelectorAll('#chat .mes').forEach(el => {
                                    const id = Number(el.getAttribute('mesid'));
                                    if (!Number.isNaN(id) && id >= Number(mesId)) suffixIds.push(id);
                                });
                                if (suffixIds.length > 0) checkRenderCurrentMessageContext(suffixIds, true);
                            }
                        } else {
                            scheduleMsgBottom('single', mesId);
                        }
                    } catch (e2) {
                        errorLog(LOG_TAG, `保存后刷新下游失败:`, e2);
                    }
                });
            }
        } catch (err) {
            errorLog(LOG_TAG, `保存消息 ${mesId} ${generatorName} 数据失败:`, err);
            showToast.error(`保存消息 ${mesId} ${generatorName} 数据失败：${err.message}`);
            $btn.removeClass('disabled').css('opacity', '');
        }
    });

    // 取消
    $editArea.find('.ccore-edit-cancel').on('click', () => {
        $editArea.remove();
        $iframe.show();
    });
}

/**
 * 模块汇总弹窗
 */
function onSummaryPanel() {
    openContextBottomAsModal();
}

/**
 * 初始化消息模块操作按钮
 *
 * 仅负责非事件初始化：MutationObserver + 事件委托 + 首次添加按钮。
 * 事件注册由 eventHandler.initializeMessageAiButton 统一管理。
 */
let _aiButtonInitialized = false;

export function initMessageAiButton() {
    if (_aiButtonInitialized) {
        addAiButtonsToAllMessages();
        return;
    }
    _aiButtonInitialized = true;
    ensureHostUiCss();
    // MutationObserver：监听 #chat 子元素变化，.mes 被重建时自动重新添加按钮
    // ST 在 swipe 切换/生成/编辑等场景会重建 .mes 元素，append 到 .mes 内的浮动按钮被清除。
    // 事件监听（MESSAGE_SWIPED/GENERATION_ENDED）无法覆盖所有场景，Observer 作为兜底。
    setupChatObserver();

    // 事件委托：Cc 触发器点击
    $(document).on('click', `.${BUTTON_CLASS}`, onTriggerClick);

    // 监听待处理结果清除事件，更新当前菜单中对应按钮的图标 + 刷新所有小 Cc 按钮文字（计数）
    // ⚠️ 排除弹窗生成按钮（.mes_ai_prompt_generate）——它保持固定面板 icon，不参与生成状态显示
    window.addEventListener('ccore-pending-cleared', (e) => {
        const { generatorName, mesId } = e.detail;
        // 只更新当前打开菜单对应楼层的按钮
        if (!currentMenu || mesId !== currentMenuMesId) return;
        const btn = currentMenu.find(`[data-generator="${generatorName}"]`).not('.mes_ai_prompt_generate');
        if (btn.length) {
            setRegenButtonState(btn, STATE.IDLE, generatorName, mesId);
        }
        // 待处理数变化影响小 Cc 数字（未完成 = running + pending）
        _refreshAllCcButtons();
    });

    // 任务状态变化 → 刷新所有小 Cc 按钮文字 + 刷新当前打开菜单中生成按钮状态
    window.addEventListener(taskRegistry.TASK_UPDATE_EVENT, () => {
        _refreshAllCcButtons();
        _refreshMenuRegenButtons();
    });

    // 楼层生成内容变更（保存/追加新版本/删除/切版本）→ 重建菜单中对应 generator 的版本切换控件
    //（追加后 active 已切到新版本，但菜单 counter 是打开时的快照，需重建才显示新 当前/总数）
    window.addEventListener(FLOOR_MODULES_UPDATED_EVENT, (e) => {
        if (!currentMenu || e.detail?.mesId !== currentMenuMesId) return;
        refreshMenuVersionSwitchers();
    });

    // ⚠️ Bug 修复：切换正文 swipe（MESSAGE_SWIPED）时，chat[mesId].swipe_id 变化，
    //   已展开菜单的版本切换控件（读 outerSwipeId）是打开时快照 → 需重建（否则切到有内容的 swipe 也不显示版本数）。
    //   注：ST 切 swipe 会重建 .mes，浮动按钮/菜单本身可能被清除；若菜单还在则重建其版本控件。
    eventSource.on(event_types.MESSAGE_SWIPED, () => {
        if (currentMenu) refreshMenuVersionSwitchers();
        // 3a：切正文 swipe 时，若已有打开的编辑框，弹确认并关闭（编辑的是旧 outerSwipe 数据）
        confirmAndCloseOpenEditorsOnSwipe();
    });

    // 文生图开关切换 → 刷新小 Cc 按钮显隐与菜单内容
    window.addEventListener('ccore-image-config-changed', () => {
        if (currentMenu) closeInlineMenu();
        addAiButtonsToAllMessages();
    });

    // 为当前已加载的消息添加按钮
    addAiButtonsToAllMessages();

    infoLog(LOG_TAG, '消息模块操作按钮初始化完成');
}

/**
 * #chat 的 MutationObserver
 *
 * ST 重新渲染消息块（swipe 切换/生成/编辑等）时会重建 .mes 元素，
 * 导致 append 到 .mes 内的浮动按钮被清除。Observer 监听 #chat 直接子元素
 * 变化，.mes 被添加/删除/替换时触发防抖刷新，确保按钮始终存在。
 */
let chatObserver = null;
let refreshDebounceTimer = null;

/**
 * 3a：正文 swipe 切换后，处理所有仍打开的编辑框。
 * 编辑框绑定的是打开时的 outerSwipeId（旧数据），切 swipe 后正文已指向新外层节点，
 * 故编辑框内容语义失效：无未保存改动 → 直接关闭还原；有未保存 → 弹确认再关闭。
 */
function confirmAndCloseOpenEditorsOnSwipe() {
    document.querySelectorAll('.ccore-edit-area').forEach(($el) => {
        if (!($el instanceof HTMLElement)) return;
        const $ta = $($el).find('.ccore-edit-textarea');
        const curVal = String($ta.val() || '');
        const savedVal = String($ta.data('saved-value') ?? '');
        const hasDirty = curVal !== savedVal;
        const close = () => {
            const cleanup = $($el).data('ccore-cleanup');
            if (typeof cleanup === 'function') cleanup();
            const container = $el.closest('.mes');
            if (container) {
                const iframe = container.querySelector('iframe');
                if (iframe) iframe.style.display = '';
            }
            $el.remove();
        };
        if (!hasDirty) {
            close();
            return;
        }
        const $body = $('<div>').append(
            $('<p>').text('切换正文 swipe 前，该编辑器有未保存的改动，可保存或丢弃后关闭。'),
        );
        createStyledPopup($body, POPUP_TYPE.CONFIRM, '', {
            okButton: '保存并关闭',
            cancelButton: '丢弃并关闭',
        }).show().then(res => {
            if (res === POPUP_RESULT.AFFIRMATIVE) {
                const mesId = Number($($el).attr('data-ccore-mesid'));
                const genName = $($el).attr('data-ccore-gen') || 'modules';
                saveEditorContentSafe($el, mesId, genName, true);
            } else {
                close();
            }
        });
    });
}

/**
 * 尝试从给定编辑框读取当前文本并保存（供 MESSAGE_SWIPED 的「保存并关闭」使用）。
 * @param {HTMLElement} el 编辑框根元素
 * @param {number} mesId
 * @param {string} generatorName
 * @param {boolean} closeAfter 保存后关闭编辑框
 */
async function saveEditorContentSafe(el, mesId, generatorName, closeAfter) {
    const isModule = generatorName === 'modules';
    const close = () => {
        const cleanup = $(el).data('ccore-cleanup');
        if (typeof cleanup === 'function') cleanup();
        if (!closeAfter) return;
        const container = el.closest('.mes');
        if (container) {
            const iframe = container.querySelector('iframe');
            if (iframe) iframe.style.display = '';
        }
        el.remove();
    };
    try {
        const customSave = $(el).data('ccore-custom-save');
        if (typeof customSave === 'function') {
            await customSave(closeAfter);
            return;
        }
        const $ta = $(el).find('.ccore-edit-textarea');
        const text = String($ta.val() || '');
        // ⚠️ 用编辑框记录的原外层（data-ccore-old-outer），而非 chat 当前 swipe ——
        // MESSAGE_SWIPED 触发时 chat 已切到新外层，若用 chat[mesId].swipe_id 会保存错位。
        const rawOuter = $(el).attr('data-ccore-old-outer');
        const outerSwipeId = rawOuter !== undefined ? Number(rawOuter) : (chat[mesId]?.swipe_id ?? 0);
        // 有激活版本则覆盖激活版本，否则新建并激活
        const versions = readAllGeneratorContents(mesId, generatorName, outerSwipeId, { includeEmpty: true });
        const ids = Object.keys(versions).map(Number).filter(n => Number.isFinite(n)).sort((a, b) => a - b);
        if (ids.length === 0) {
            const id = appendGeneratorContent(mesId, generatorName, outerSwipeId, text);
            infoLog(LOG_TAG, `消息 ${mesId} ${generatorName} 保存并关闭（新建版本 ${id}）`);
        } else {
            const active = getActiveGeneratorSwipe(mesId, generatorName, outerSwipeId);
            writeGeneratorContent(mesId, generatorName, outerSwipeId, active, text);
            infoLog(LOG_TAG, `消息 ${mesId} ${generatorName} 保存并关闭（写回版本 ${active}）`);
        }
        if (!isModule) {
            generatedContentCache.set(mesId, generatorName, text);
        } else {
            scheduleMsgBottom('single', mesId);
        }
        close();
    } catch (err) {
        errorLog(LOG_TAG, '保存并关闭编辑框失败:', err);
        close();
    }
}

function setupChatObserver() {
    const chatEl = document.getElementById('chat');
    if (!chatEl) {
        // chat 元素尚未就绪，延迟重试
        setTimeout(setupChatObserver, 500);
        return;
    }

    if (chatObserver) chatObserver.disconnect();

    chatObserver = new MutationObserver(() => {
        if (refreshDebounceTimer) clearTimeout(refreshDebounceTimer);
        refreshDebounceTimer = setTimeout(() => {
            addAiButtonsToAllMessages();
            refreshDebounceTimer = null;
        }, 200);
    });

    // 只监听 #chat 直接子元素（.mes）的添加/删除/替换
    // 不监听 subtree，避免流式生成时频繁触发
    chatObserver.observe(chatEl, { childList: true });
}

/**
 * 更新单个小 Cc 按钮文字（混合方案：有任务显示数字，无任务恢复 Cc）
 * @param {jQuery} button - Cc 触发器
 */
function _updateCcButtonText(button) {
    const mesId = Number(button.attr('data-mesid'));
    if (isNaN(mesId)) return;
    // 未完成数 = running 任务 + 该楼层待处理(pending)记录（2026-08-18：处理完才算结束，失败也算处理完）
    // ⚠️ 用 moduleAiGenerator.getRunningCountForMes（基于 runningTasks，并发多个各算一条）而非 taskRegistry 计数
    const count = getRunningCountForMes(mesId) + getPendingCountForMes(mesId);
    if (count > 0) {
        // 有任务：只改文字为数字 + title，保持与普通 Cc 相同的透明度/颜色
        button.text(count > 99 ? '99+' : String(count));
        button.attr('title', `${count} 个任务进行中`);
    } else {
        button.text('Cc');
        button.attr('title', BUTTON_TITLE);
    }
}

/**
 * 刷新所有小 Cc 按钮文字（任务状态变化时调用）
 */
function _refreshAllCcButtons() {
    $('.mes_ai_generate[data-mesid]').each(function () {
        _updateCcButtonText($(this));
    });
}

/**
 * 重建当前打开菜单中所有版本切换控件（‹ 当前/总数 ›）。
 * 触发时机：楼层内容写入（FLOOR_MODULES_UPDATED_EVENT）或正文 swipe 切换（MESSAGE_SWIPED）。
 * ⚠️ 两者都会使 chat[mesId].swipe_id 变化/版本表变化，而菜单是打开时快照，须重建才显示最新。
 */
function refreshMenuVersionSwitchers() {
    if (!currentMenu || currentMenuMesId === null || currentMenuMesId === undefined) return;
    currentMenu.find('[data-ccore-ver-switcher]').each(function () {
        const genName = $(this).attr('data-ccore-ver-switcher');
        if (genName) $(this).empty().append(createVersionSwitcher(currentMenuMesId, genName));
    });
}

/**
 * 刷新当前打开菜单中所有「重新生成」按钮状态（按 taskRegistry 恢复）。
 * 自动生成/生成完毕不经过 onRegenerate 的 setTimeout 恢复，必须在这里按任务状态刷新，
 * 否则按钮会一直停留在 LOADING（spinner）。
 */
function _refreshMenuRegenButtons() {
    if (!currentMenu || currentMenuMesId === null || currentMenuMesId === undefined) return;
    const mesId = currentMenuMesId;
    // ⚠️ 排除「弹窗生成」按钮（.mes_ai_prompt_generate）——它保持固定面板 icon，不参与生成状态显示
    currentMenu.find('[data-generator]').not('.mes_ai_prompt_generate').each(function () {
        const generatorName = $(this).attr('data-generator');
        if (!generatorName) return;
        let task = null;
        taskRegistry.forEach(t => {
            if (t.mesId === mesId && t.generatorName === generatorName) task = t;
        });
        if (task) {
            if (task.status === 'running') {
                setRegenButtonState($(this), STATE.LOADING, generatorName, mesId);
            } else if (task.status === 'success') {
                setRegenButtonState($(this), STATE.SUCCESS, generatorName, mesId);
            } else if (task.status === 'error') {
                setRegenButtonState($(this), STATE.ERROR, generatorName, mesId);
            } else {
                setRegenButtonState($(this), STATE.IDLE, generatorName, mesId);
            }
        } else {
            setRegenButtonState($(this), STATE.IDLE, generatorName, mesId);
        }
    });
}

/**
 * CHAT_CHANGED 处理：聊天切换时判断是否在聊天页
 * - 在聊天页 → 添加按钮
 * - 非聊天页 → 移除所有按钮（参考 contextBottomUI.removeUIfromContextBottom 模式）
 */
function onChatChanged() {
    // 复用 contextBottomUI.isInChatPage 判断聊天页
    if (isInChatPage()) {
        addAiButtonsToAllMessages();
    } else {
        debugLog(LOG_TAG, '非聊天页，移除所有 Cc 按钮');
        removeAllAiButtons();
    }
}

/**
 * 移除所有消息的 Cc 浮动按钮（含展开的菜单）
 *
 * 插件关闭时由 extensionSettingsManager.disableContinuityCore 调用，
 * 与 contextBottomUI.removeUIfromContextBottom 对齐。
 */
export function removeAllAiButtons() {
    if (currentMenu) closeInlineMenu();
    $('.ccore-mes-float-wrap').remove();
}
