// src/ui/extensionSettingsManager.js

import configManager, { extensionFolderPath, DEFAULT_MACRO_INJECT_ENTRIES } from "../singleton/configManager.js";
import moduleCacheManager from "../singleton/moduleCacheManager.js";
import { infoLog, errorLog, debugLog, DEBUG_GROUPS } from "../utils/logger.js";
import { removeUIfromContextBottom } from "../core/contextBottomUI.js";
import { setSmartFoldEnabled, setSmartFoldAllDetails } from "../core/context-ui/smartFold.js";
import { setTabGroupEnabled } from "../core/context-ui/tabGroup.js";
import { applyMacroInjectConfig } from "../core/promptInjector.js";
import { addAiButtonsToAllMessages, removeAllAiButtons } from "../ui/messageAiButton.js";
import {
    addWorldBookToGlobalSettings,
    removeWorldBookFromGlobalSettings,
    WORLD_BOOK_CONSTANTS
} from "../utils/worldBookUtils.js"
import { registerContinuityRegexPattern } from "../utils/regexUtils.js"
import { EntryButton } from "../features/entry/EntryButton.js";
import { initMessageRangeView, removeMessageRangeView } from "../features/message-range-view/MessageRangeView.js";
import { initQuickReplyOptimize, removeQuickReplyOptimize } from "../features/quick-reply-optimize/QuickReplyOptimize.js";
import { initMessageScrollToTop, removeMessageScrollToTop, addScrollTopButtonsToAllMessages, removeAllScrollTopButtons } from "../features/messageScrollToTop.js";
import { initSendHijack, removeSendHijack } from "../features/send-hijack/SendHijack.js";
import { initWorldBookBinding, removeWorldBookBinding } from "../features/world-book-binding/worldBookBinding.js";
import { initPromptBinding, removePromptBinding } from "../features/prompt-binding/promptBinding.js";
import { initPromptEntryActions, removePromptEntryActions } from "../features/prompt-entry-actions/promptEntryActions.js";
import { initPromptEntrySearch, removePromptEntrySearch } from "../features/prompt-entry-search/promptEntrySearch.js";
import { initPresetSaveDiff, removePresetSaveDiff } from "../features/preset-save-diff/presetSaveDiff.js";
import { initPresetBinding, removePresetBinding } from "../features/preset-binding/presetBinding.js";
import { initChatu8Launcher, removeChatu8Launcher } from "../features/chatu8-launcher/chatu8Launcher.js";
import { initApiManager, removeApiManager } from "../features/api-manager/ApiManager.js";
import { escapeHtmlEntities as escapeHtml } from "../utils/textConverter.js";
import perMessageStorage from "../services/perMessageStorage.js";
import { moduleAiGenerator } from "../services/moduleAiGenerator.js";
import { chat, chat_metadata, this_chid, characters, getCurrentChatDetails } from '../../../../../../script.js';

/**
 * Sets the global enabled state of the extension.
 * @param {boolean} enabled
 */
export function setExtensionEnabled(enabled) {
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.enabled = Boolean(enabled);
    configManager.setExtensionConfig(extensionConfig);
}

/**
 * Loads current settings from configManager into the UI elements.
 */
export function loadSettingsToUI() {
    // 设置面板表单：读/写均直接操作 getExtensionConfig() 返回的配置对象引用。
    // 保留直读原因：①写路径需直接赋值（如 extensionConfig.server.url = ...）再 setExtensionConfig 落盘，
    //   getter 只读不适用；②统一入口已是 get/setExtensionConfig，无需再经领域 getter 绕一层。
    const extensionConfig = configManager.getExtensionConfig();

    $("#continuity_enabled").prop("checked", extensionConfig.enabled);
    $("#continuity_backend_url").val(extensionConfig.server?.url);
    $("#continuity_debug_logs").prop("checked", extensionConfig.debug?.global === true);
    $("#continuity_debug_intercept_send").prop("checked", extensionConfig.debug?.interceptSend === true);
    renderDebugLogGroups();
    $("#continuity_button_type").val(extensionConfig.module?.buttonType || "embedded");
    $("#continuity_message_range_view").prop("checked", extensionConfig.stFeatureEnhance?.messageRangeView !== false);
    $("#continuity_quick_reply_optimize").prop("checked", Boolean(extensionConfig.stFeatureEnhance?.quickReplyOptimize));
    $("#continuity_send_hijack").prop("checked", Boolean(extensionConfig.stFeatureEnhance?.sendHijack?.enabled));
    populateSendHijackOptions();
    $("#continuity_scroll_to_top").prop("checked", Boolean(extensionConfig.stFeatureEnhance?.scrollToTop?.enabled));
    $("#continuity_smooth_scroll_to_top").prop("checked", extensionConfig.stFeatureEnhance?.scrollToTop?.smoothScroll !== false);
    $("#continuity_show_per_message_buttons").prop("checked", Boolean(extensionConfig.stFeatureEnhance?.scrollToTop?.showPerMessageButtons));
    $("#continuity_world_book_binding").prop("checked", extensionConfig.stFeatureEnhance?.worldBookBinding?.enabled !== false);
    $("#continuity_prompt_binding").prop("checked", extensionConfig.stFeatureEnhance?.promptBinding?.enabled !== false);
    $("#continuity_prompt_entry_actions").prop("checked", extensionConfig.stFeatureEnhance?.promptEntryActions?.enabled !== false);
    $("#continuity_prompt_entry_search").prop("checked", extensionConfig.stFeatureEnhance?.promptEntrySearch?.enabled !== false);
    $("#continuity_preset_save_diff").prop("checked", configManager.getStFeatureEnhanceConfig().presetSaveDiff?.enabled === true);
    $("#continuity_preset_binding").prop("checked", extensionConfig.stFeatureEnhance?.presetBinding?.enabled !== false);
    $("#continuity_nai_preset_switcher").prop("checked", configManager.isNaiPresetSwitcherEnabled());
    $("#continuity_chatu8_launcher").prop("checked", configManager.isChatu8LauncherEnabled());
    $("#continuity_phone_mode").prop("checked", configManager.isPhoneModeEnabled());
    $("#continuity_chat_reader").prop("checked", extensionConfig.stFeatureEnhance?.chatReader !== false);
    $("#continuity_memo").prop("checked", configManager.isMemoEnabled());
    $("#continuity_smart_fold").prop("checked", configManager.isSmartFoldEnabled());
    $("#continuity_smart_fold_all").prop("checked", configManager.isSmartFoldOtherDetailsEnabled());
    $("#continuity_tab_group").prop("checked", configManager.isTabGroupEnabled());
    $("#ccore_macro_inject_detach").prop("checked", configManager.getMacroInjectConfig().detachWorldBook);
    renderMacroInjectRows();
    $("#continuity_include_hidden_messages").prop("checked", extensionConfig.module?.includeHiddenMessages?.enabled !== false);
    $("#continuity_api_manager").prop("checked", configManager.isApiManagerEnabled());

    // ⚠️ 异步生成配置 UI 已迁移到 module-editor「异步配置」tab（2026-08-17）：
    //   原 settings-panel async tab（异步开关/生成方式/追加指令/独立API/调试面板等）已整体移除，
    //   对应 UI 元素不再存在，loadSettingsToUI 不再填充。

    updateExtensionUIState(extensionConfig.enabled);

    // API 连接管理面板：开启状态下打开设置页时自动补齐注入（initApiManager 幂等，安全）
    if (configManager.isApiManagerEnabled()) {
        initApiManager();
    }
}

/**
 * Handles the main 'enabled' toggle switch change.
 * @param {Event} event
 */
export function onEnabledToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    setExtensionEnabled(enabled);
    updateExtensionUIState(enabled);

    if (enabled) {
        enableContinuityCore();
    } else {
        disableContinuityCore();
    }
    // 启用/禁用后重算宏注入点（禁用时清空，避免宏原文漏进提示词）
    applyMacroInjectConfig();
}

/**
 * Handles the backend URL input change.
 * @param {Event} event
 */
export function onBackendUrlChange(event) {
    const url = $(event.target).val();
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.server = extensionConfig.server || {};
    extensionConfig.server.url = url;
    configManager.setExtensionConfig(extensionConfig);
}

/**
 * Handles the debug logs checkbox change.
 * @param {Event} event
 */
export function onDebugLogsToggle(event) {
    const debugLogs = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.debug = extensionConfig.debug || {};
    extensionConfig.debug.global = debugLogs;
    configManager.setExtensionConfig(extensionConfig);
    // 全局关闭时细分分组不可勾选（disabled 联动）
    updateDebugGroupStates();
}

/**
 * 渲染调试日志细分分组 checkbox（DEBUG_GROUPS 定义见 utils/logger.js）。
 * 作为「显示调试日志」卡片的子项（.setting-extra 缩进），不展示文件列表。
 */
export function renderDebugLogGroups() {
    const container = document.getElementById('ccore_debug_groups');
    if (!container) return;
    const extensionConfig = configManager.getExtensionConfig();
    const logGroups = extensionConfig.debug?.logGroups || {};
    container.innerHTML = DEBUG_GROUPS.map(g => {
        const checked = logGroups[g.id] === true ? 'checked' : '';
        return `<label class="ccore-debug-group-item">
            <input type="checkbox" data-group-id="${g.id}" ${checked} />
            <span>${g.label}</span>
        </label>`;
    }).join('');
    updateDebugGroupStates();
    container.querySelectorAll('input[type="checkbox"]').forEach(input => {
        input.addEventListener('input', (e) => onDebugLogGroupToggle(e.target.dataset.groupId, e.target.checked));
    });
}

/** 全局「显示调试日志」未勾选时，禁用细分分组勾选。 */
export function updateDebugGroupStates() {
    const globalOn = configManager.getExtensionConfig().debug?.global === true;
    document.querySelectorAll('#ccore_debug_groups input[type="checkbox"]').forEach(input => {
        input.disabled = !globalOn;
    });
}

/**
 * 切换调试日志细分分组开关（写 debug.logGroups）。
 * @param {string} groupId DEBUG_GROUPS 分组 id
 * @param {boolean} enabled
 */
export function onDebugLogGroupToggle(groupId, enabled) {
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.debug = extensionConfig.debug || {};
    extensionConfig.debug.logGroups = extensionConfig.debug.logGroups || {};
    extensionConfig.debug.logGroups[groupId] = Boolean(enabled);
    configManager.setExtensionConfig(extensionConfig);
}

/**
 * Handles the "拦截 AI 发送" debug toggle change.
 * 开启后 aiCaller 组装提示词但不真正发送请求，返回占位响应（便于测试，不消耗 API）。
 * @param {Event} event
 */
export function onDebugInterceptSendToggle(event) {
    const intercept = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.debug = extensionConfig.debug || {};
    extensionConfig.debug.interceptSend = intercept;
    configManager.setExtensionConfig(extensionConfig);
    infoLog(`[调试] 拦截 AI 发送已${intercept ? '开启' : '关闭'}`);
}

/**
 * Handles the button type dropdown change.
 * @param {Event} event
 */
export function onButtonTypeChange(event) {
    const buttonType = $(event.target).val();
    infoLog(`[按钮类型] 切换为 ${buttonType}`);
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.module = extensionConfig.module || {};
    extensionConfig.module.buttonType = buttonType;
    configManager.setExtensionConfig(extensionConfig);

    new EntryButton(extensionFolderPath).init();
}

/**
 * Handles the message range view entry toggle change.
 * @param {Event} event
 */
export function onMessageRangeViewToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    extensionConfig.stFeatureEnhance.messageRangeView = enabled;
    configManager.setExtensionConfig(extensionConfig);

    if (enabled) {
        initMessageRangeView();
    } else {
        removeMessageRangeView();
    }
}

/**
 * Handles the quick reply optimize toggle change.
 * @param {Event} event
 */
export function onQuickReplyOptimizeToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    extensionConfig.stFeatureEnhance.quickReplyOptimize = enabled;
    configManager.setExtensionConfig(extensionConfig);

    if (enabled) {
        initQuickReplyOptimize();
    } else {
        removeQuickReplyOptimize();
    }
}

/**
 * 填充发送劫持的两级 QR 下拉（集合 + 条目）
 * 依赖 globalThis.quickReplyApi，QR 扩展未就绪时给出提示并使下拉不可用。
 * 在 APP_READY 后对应用户新建/改名集合：由 SettingsPanel 在 <select> 聚焦时触发重填。
 */
export function populateSendHijackOptions() {
    const api = globalThis.quickReplyApi;
    const $set = $("#continuity_send_hijack_set");
    const $label = $("#continuity_send_hijack_label");
    const cfg = configManager.getExtensionConfig().stFeatureEnhance?.sendHijack || {};

    if (!api) {
        $set.html('<option value="">（Quick Reply 不可用）</option>').prop("disabled", true);
        $label.html('<option value="">（Quick Reply 不可用）</option>').prop("disabled", true);
        return;
    }

    let sets = [];
    try { sets = api.listSets() || []; } catch { sets = []; }
    $set.prop("disabled", false).html(
        '<option value="">— 未选择 —</option>' +
        sets.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("")
    );
    $set.val(sets.includes(cfg.set) ? cfg.set : "");

    populateSendHijackLabelOptions();
}

/**
 * 根据当前选中的 QR 集合填充条目下拉
 */
export function populateSendHijackLabelOptions() {
    const api = globalThis.quickReplyApi;
    const setName = String($("#continuity_send_hijack_set").val() || "");
    const $label = $("#continuity_send_hijack_label");
    const cfg = configManager.getExtensionConfig().stFeatureEnhance?.sendHijack || {};

    if (!api || !setName) {
        $label.html('<option value="">— 未选择 —</option>').prop("disabled", !setName);
        return;
    }

    let labels = [];
    try { labels = api.listQuickReplies(setName) || []; } catch { labels = []; }
    $label.prop("disabled", false).html(
        '<option value="">— 未选择 —</option>' +
        labels.map((l) => `<option value="${escapeHtml(l)}">${escapeHtml(l)}</option>`).join("")
    );
    $label.val(labels.includes(cfg.label) ? cfg.label : "");
}

/**
 * 发送键劫持开关切换
 * @param {Event} event
 */
export function onSendHijackToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    extensionConfig.stFeatureEnhance.sendHijack = { ...(extensionConfig.stFeatureEnhance.sendHijack || {}), enabled };
    configManager.setExtensionConfig(extensionConfig);

    if (enabled) {
        initSendHijack();
    } else {
        removeSendHijack();
    }
}

/**
 * 发送键劫持目标 QR 集合切换：清空条目并联动刷新二级下拉
 */
export function onSendHijackSetChange() {
    const setName = String($("#continuity_send_hijack_set").val() || "");
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    extensionConfig.stFeatureEnhance.sendHijack = { ...(extensionConfig.stFeatureEnhance.sendHijack || {}), set: setName, label: "" };
    configManager.setExtensionConfig(extensionConfig);
    populateSendHijackLabelOptions();
}

/**
 * 发送键劫持目标 QR 条目切换
 */
export function onSendHijackLabelChange() {
    const label = String($("#continuity_send_hijack_label").val() || "");
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    extensionConfig.stFeatureEnhance.sendHijack = { ...(extensionConfig.stFeatureEnhance.sendHijack || {}), label };
    configManager.setExtensionConfig(extensionConfig);
}

/**
 * Handles the message scroll-to-top button toggle change.
 * @param {Event} event
 */
export function onScrollToTopToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    if (!extensionConfig.stFeatureEnhance.scrollToTop) extensionConfig.stFeatureEnhance.scrollToTop = { enabled: false, smoothScroll: true, showPerMessageButtons: false };
    extensionConfig.stFeatureEnhance.scrollToTop.enabled = enabled;
    configManager.setExtensionConfig(extensionConfig);

    if (enabled) {
        initMessageScrollToTop();
    } else {
        removeMessageScrollToTop();
    }
}

/**
 * Handles the smooth scroll toggle change for message nav.
 * @param {Event} event
 */
export function onSmoothScrollToTopToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    if (!extensionConfig.stFeatureEnhance.scrollToTop) extensionConfig.stFeatureEnhance.scrollToTop = { enabled: false, smoothScroll: true, showPerMessageButtons: false };
    extensionConfig.stFeatureEnhance.scrollToTop.smoothScroll = enabled;
    configManager.setExtensionConfig(extensionConfig);
    // 无需重新初始化导航条，scrollChatTo 已实时读 config
}

/**
 * Handles the per-message top/bottom buttons toggle change.
 * @param {Event} event
 */
export function onShowPerMessageButtonsToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    if (!extensionConfig.stFeatureEnhance.scrollToTop) extensionConfig.stFeatureEnhance.scrollToTop = { enabled: false, smoothScroll: true, showPerMessageButtons: false };
    extensionConfig.stFeatureEnhance.scrollToTop.showPerMessageButtons = enabled;
    configManager.setExtensionConfig(extensionConfig);

    if (enabled) {
        // 若导航条已启用，即时添加按钮；否则下次开导航条时会自动创建
        if (configManager.getExtensionConfig().stFeatureEnhance?.scrollToTop?.enabled) {
            addScrollTopButtonsToAllMessages();
        }
    } else {
        removeAllScrollTopButtons();
    }
}

/**
 * 世界书条目·聊天绑定开关切换
 * @param {Event} event
 */
export function onWorldBookBindingToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    extensionConfig.stFeatureEnhance.worldBookBinding = { ...(extensionConfig.stFeatureEnhance.worldBookBinding || {}), enabled };
    configManager.setExtensionConfig(extensionConfig);

    if (enabled) {
        initWorldBookBinding();
    } else {
        removeWorldBookBinding();
    }
}

export function onPromptBindingToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    extensionConfig.stFeatureEnhance.promptBinding = { ...(extensionConfig.stFeatureEnhance.promptBinding || {}), enabled };
    configManager.setExtensionConfig(extensionConfig);

    if (enabled) {
        initPromptBinding();
    } else {
        removePromptBinding();
    }
}

export function onPromptEntryActionsToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    extensionConfig.stFeatureEnhance.promptEntryActions = { ...(extensionConfig.stFeatureEnhance.promptEntryActions || {}), enabled };
    configManager.setExtensionConfig(extensionConfig);

    if (enabled) {
        initPromptEntryActions();
    } else {
        removePromptEntryActions();
    }
}

export function onPromptEntrySearchToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    extensionConfig.stFeatureEnhance.promptEntrySearch = { ...(extensionConfig.stFeatureEnhance.promptEntrySearch || {}), enabled };
    configManager.setExtensionConfig(extensionConfig);

    if (enabled) {
        initPromptEntrySearch();
    } else {
        removePromptEntrySearch();
    }
}

export function onPresetSaveDiffToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    extensionConfig.stFeatureEnhance.presetSaveDiff = { ...(extensionConfig.stFeatureEnhance.presetSaveDiff || {}), enabled };
    configManager.setExtensionConfig(extensionConfig);

    if (enabled) {
        initPresetSaveDiff();
    } else {
        removePresetSaveDiff();
    }
}

export function onPresetBindingToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    extensionConfig.stFeatureEnhance.presetBinding = { ...(extensionConfig.stFeatureEnhance.presetBinding || {}), enabled };
    configManager.setExtensionConfig(extensionConfig);

    if (enabled) {
        initPresetBinding();
    } else {
        removePresetBinding();
    }
}

export function onNaiPresetSwitcherToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const naiConfig = configManager.getNaiPresetSwitcherConfig();
    configManager.setNaiPresetSwitcherConfig({ ...naiConfig, enabled });

    // 重建入口按钮：开关即时反映到 Cc 菜单 / 独立按钮（init 自带 remove 旧按钮，幂等安全）。
    // UI 模块（侧边栏 + 导入器）在后续阶段实现；门控内聚在其 init 内。
    new EntryButton(extensionFolderPath).init();

    if (enabled) {
        infoLog('[智绘姬NAI预设切换] 功能已开启');
    } else {
        infoLog('[智绘姬NAI预设切换] 功能已关闭');
    }
}

export function onChatu8LauncherToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const naiConfig = configManager.getNaiPresetSwitcherConfig();
    configManager.setNaiPresetSwitcherConfig({
        ...naiConfig,
        chatu8Launcher: { ...(naiConfig.chatu8Launcher || {}), enabled },
    });

    if (enabled) {
        initChatu8Launcher();
        infoLog('[智绘姬文生图启动器] 功能已开启');
    } else {
        removeChatu8Launcher();
        infoLog('[智绘姬文生图启动器] 功能已关闭');
    }
}

export function onPhoneModeToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    configManager.setPhoneModeEnabled(enabled);
    // 开关即时反映到 Cc 菜单（重建按钮，门控在 EntryButton 内）
    new EntryButton(extensionFolderPath).init();
    infoLog(`[手机模式] ${enabled ? '已开启' : '已关闭'}`);
}

export function onChatReaderToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    extensionConfig.stFeatureEnhance.chatReader = enabled;
    configManager.setExtensionConfig(extensionConfig);
    // 开关即时反映到 Cc 菜单 / 独立按钮（重建入口，门控在 EntryButton 内）
    new EntryButton(extensionFolderPath).init();
    infoLog(`[图文阅读器] ${enabled ? '已开启' : '已关闭'}`);
}

export function onMemoToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    extensionConfig.stFeatureEnhance.memo = {
        ...(extensionConfig.stFeatureEnhance.memo || {}),
        enabled,
    };
    configManager.setExtensionConfig(extensionConfig);
    // 即时创建 / 移除悬浮球（initMemoPanel 内部按开关判定，移除前会先刷盘）
    window.ccoreRefreshMemoPanel?.();
    infoLog(`[便利便签] ${enabled ? '已开启' : '已关闭'}`);
}

/**
 * 智能折叠开关切换：模块卡片「点击空白处收起」由扩展统一提供。
 * 已注入的 iframe 读取父窗口标记，开关即时生效，无需重建文档。
 * @param {Event} event
 */
export function onSmartFoldToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    extensionConfig.stFeatureEnhance.smartFold = {
        ...(extensionConfig.stFeatureEnhance.smartFold || {}),
        enabled,
    };
    configManager.setExtensionConfig(extensionConfig);
    setSmartFoldEnabled(enabled);
    infoLog(`[智能折叠] ${enabled ? '已开启' : '已关闭'}`);
}

/**
 * 「同时接管正文内其它折叠块」开关：默认关闭，运行时只处理注入的模块样式。
 * 仅影响主文档 .mes_text；iframe 内始终只处理已标记的模块卡片。
 * @param {Event} event
 */
export function onSmartFoldOtherDetailsToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    extensionConfig.stFeatureEnhance.smartFold = {
        ...(extensionConfig.stFeatureEnhance.smartFold || {}),
        includeOtherDetails: enabled,
    };
    configManager.setExtensionConfig(extensionConfig);
    setSmartFoldAllDetails(enabled);
    infoLog(`[智能折叠] 正文内其它折叠块: ${enabled ? '接管' : '不接管'}`);
}

/**
 * 页签运行时总开关：关闭时带 data-cc-tabs 的容器退化为普通卡片列表。
 * 已注入的 iframe 会立即收到通知并重建/销毁页签栏。
 * @param {Event} event
 */
export function onTabGroupToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    extensionConfig.stFeatureEnhance.tabGroup = {
        ...(extensionConfig.stFeatureEnhance.tabGroup || {}),
        enabled,
    };
    configManager.setExtensionConfig(extensionConfig);
    setTabGroupEnabled(enabled);
    infoLog(`[页签] ${enabled ? '已开启' : '已关闭'}`);
}

/** 宏注入条目的显示名（data-i18n key + 中文兜底） */
const MACRO_INJECT_LABELS = {
    prompt: ['ccore_macro_inject_prompt', '模块生成规则'],
    order: ['ccore_macro_inject_order', '模块输出顺序'],
    guide: ['ccore_macro_inject_guide', '模块使用说明'],
    data: ['ccore_macro_inject_data', '模块数据'],
    perFloor: ['ccore_macro_inject_per_floor', '逐层模块变更'],
};

const MACRO_INJECT_POSITIONS = [
    [0, 'ccore_macro_inject_pos_in_prompt', '提示词内'],
    [1, 'ccore_macro_inject_pos_in_chat', '聊天内'],
    [2, 'ccore_macro_inject_pos_before', '提示词前'],
];

const MACRO_INJECT_ROLES = [
    [0, 'ccore_macro_inject_role_system', 'system'],
    [1, 'ccore_macro_inject_role_user', 'user'],
    [2, 'ccore_macro_inject_role_assistant', 'assistant'],
];

/**
 * 渲染「宏注入」逐宏配置行（数据源 configManager.getMacroInjectConfig()）。
 */
export function renderMacroInjectRows() {
    const container = $('#ccore_macro_inject_list');
    if (!container.length) return;

    const cfg = configManager.getMacroInjectConfig();
    const optionHtml = (list, selected) => list
        .map(([value, key, fallback]) => `<option value="${value}" ${Number(selected) === value ? 'selected' : ''} data-i18n="${key}">${fallback}</option>`)
        .join('');

    const rows = Object.keys(DEFAULT_MACRO_INJECT_ENTRIES).map(key => {
        const entry = cfg.entries[key];
        const [labelKey, labelFallback] = MACRO_INJECT_LABELS[key] || [`ccore_macro_inject_${key}`, key];
        return `
            <div class="continuity-setting-card ccore-mi-row" data-entry="${key}">
                <div class="setting-main">
                    <input type="checkbox" data-field="enabled" ${entry.enabled ? 'checked' : ''} />
                    <div class="setting-text">
                        <label data-i18n="${labelKey}">${labelFallback}</label>
                    </div>
                </div>
                <div class="setting-subs">
                    <div class="sub-row">
                        <label data-i18n="ccore_macro_inject_mode">注入方式</label>
                        <select class="continuity-form-input" data-field="mode">
                            <option value="macro" ${entry.mode === 'macro' ? 'selected' : ''} data-i18n="ccore_macro_inject_mode_macro">世界书宏</option>
                            <option value="extension" ${entry.mode === 'extension' ? 'selected' : ''} data-i18n="ccore_macro_inject_mode_extension">扩展直注</option>
                        </select>
                    </div>
                    <div class="sub-row">
                        <label data-i18n="ccore_macro_inject_position">位置</label>
                        <select class="continuity-form-input" data-field="position">${optionHtml(MACRO_INJECT_POSITIONS, entry.position)}</select>
                    </div>
                    <div class="sub-row">
                        <label data-i18n="ccore_macro_inject_depth">深度</label>
                        <input class="continuity-form-input" type="number" min="0" step="1" data-field="depth" value="${entry.depth}" />
                    </div>
                    <div class="sub-row">
                        <label data-i18n="ccore_macro_inject_role">角色</label>
                        <select class="continuity-form-input" data-field="role">${optionHtml(MACRO_INJECT_ROLES, entry.role)}</select>
                    </div>
                    <div class="sub-row">
                        <label data-i18n="ccore_macro_inject_order_label">顺序</label>
                        <input class="continuity-form-input" type="number" step="1" data-field="order" value="${entry.order}" />
                    </div>
                    <label class="sub-row" for="ccore_macro_inject_scan_${key}">
                        <input id="ccore_macro_inject_scan_${key}" type="checkbox" data-field="scan" ${entry.scan ? 'checked' : ''} />
                        <span data-i18n="ccore_macro_inject_scan">允许世界书扫描</span>
                    </label>
                </div>
            </div>`;
    });

    container.html(rows.join(''));
}

/**
 * 逐宏配置变更：从行内控件读回整条配置并落盘（触发注入点重新同步）。
 * @param {Event} event
 */
export function onMacroInjectChange(event) {
    const row = event.target?.closest?.('.ccore-mi-row');
    const entryKey = row?.dataset?.entry;
    if (!entryKey) return;

    const cfg = configManager.getMacroInjectConfig();
    const current = cfg.entries[entryKey];
    if (!current) return;

    const readValue = (field) => row.querySelector(`[data-field="${field}"]`)?.value;
    const readChecked = (field) => row.querySelector(`[data-field="${field}"]`)?.checked;

    cfg.entries[entryKey] = {
        ...current,
        enabled: readChecked('enabled') ?? current.enabled,
        mode: readValue('mode') ?? current.mode,
        order: Number(readValue('order')),
        position: Number(readValue('position')),
        depth: Number(readValue('depth')),
        role: Number(readValue('role')),
        scan: readChecked('scan') ?? current.scan,
    };
    configManager.setMacroInjectConfig(cfg);
    infoLog(`[宏注入] ${entryKey} 已更新`);
}

/**
 * 「从全局世界书摘除 [CCore]」开关：切换后立即把 [CCore] 移出/加回全局世界书列表。
 * @param {Event} event
 */
export function onMacroInjectDetachToggle(event) {
    const enabled = Boolean($(event.target).prop('checked'));
    const cfg = configManager.getMacroInjectConfig();
    cfg.detachWorldBook = enabled;
    configManager.setMacroInjectConfig(cfg);
    infoLog(`[宏注入] 世界书摘除: ${enabled ? '已摘除' : '已加回'}`);
}

/**
 * API 连接管理开关切换：开启时向 ST 原生「API 连接」抽屉注入管理面板，关闭则移除。
 * @param {Event} event
 */export function onApiManagerToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.stFeatureEnhance ||= {};
    extensionConfig.stFeatureEnhance.apiManager = { ...(extensionConfig.stFeatureEnhance.apiManager || {}), enabled };
    configManager.setExtensionConfig(extensionConfig);

    if (enabled) {
        initApiManager();
        infoLog('[API连接管理] 已开启');
    } else {
        removeApiManager();
        infoLog('[API连接管理] 已关闭');
    }

    // 实时通知 module-editor「异步配置」tab：api-manager 开关影响「从 API 配置应用」控件显隐。
    // ⚠️ 注意：module-editor 是 iframe(src 模式，内无 <script>)，其 JS 全在主窗口上下文执行，
    //    故必须用主窗口的 CustomEvent 派发，而不是 postMessage 发往子 iframe。
    window.dispatchEvent(new CustomEvent('ccore:api-manager-changed', { detail: { enabled } }));
}

export function onIncludeHiddenMessagesToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.module ||= {};
    extensionConfig.module.includeHiddenMessages = { ...(extensionConfig.module.includeHiddenMessages || {}), enabled };
    configManager.setExtensionConfig(extensionConfig);
    // 切换隐藏楼层包含策略会直接改变提取结果，必须让模块缓存失效并重建
    moduleCacheManager.updateModuleCacheForce();
}

/**
 * Handles the async module storage enabled toggle change.
 * @param {Event} event
 */
export function onAsyncEnabledToggle(event) {
    const enabled = Boolean($(event.target).prop("checked"));
    configManager.setModuleAsyncConfig({ ...configManager.getModuleAsyncConfig(), enabled });
    updateAsyncActionsVisibility(enabled);
    // 异步开关变化后，立即同步每条消息小 Cc 按钮的显隐
    addAiButtonsToAllMessages();
}

/**
 * Handles the snapshot interval input change.
 * @param {Event} event
 */
export function onSnapshotIntervalChange(event) {
    let value = parseInt($(event.target).val(), 10);
    if (isNaN(value) || value < 1) value = 1;
    if (value > 100) value = 100;
    $(event.target).val(value);

    configManager.setGlobalAsyncConfig({ ...configManager.getGlobalAsyncConfig(), snapshotInterval: value });
}

function enableContinuityCore() {
    try {
        new EntryButton(extensionFolderPath).init();
        addWorldBookToGlobalSettings(WORLD_BOOK_CONSTANTS.worldBookName, true);
        registerContinuityRegexPattern();
        // 显式添加 Cc 按钮（不依赖事件/Observer 兜底，与 contextBottomUI 行为一致）
        addAiButtonsToAllMessages();
        infoLog("♥️ Continuity Core has been enabled.");
    } catch (error) {
        errorLog("Failed to enable Continuity Core:", error);
        toastr.error("Failed to enable Continuity Core, check console.");
    }
}

function disableContinuityCore() {
    try {
        new EntryButton(extensionFolderPath).remove();
        removeUIfromContextBottom();
        removeAllAiButtons();
        removeWorldBookFromGlobalSettings(WORLD_BOOK_CONSTANTS.worldBookName, true);
        registerContinuityRegexPattern();
        // 插件关闭后：若各「界面增强/独立功能」独立开启，仍显示其独立按钮（不受总开关管控）
        //   - 智绘姬NAI预设切换 / 图文阅读器
        //   - ⚠️ 手机模式依赖模块功能，随总开关关闭（isPhoneModeEnabled 已含总开关判定），不在此列
        if (configManager.isNaiPresetSwitcherEnabled()
            || configManager.isChatReaderEnabled()) {
            new EntryButton(extensionFolderPath).init();
        }
        infoLog("♥️ Continuity Core has been disabled.");
    } catch (error) {
        errorLog("Failed to disable Continuity Core:", error);
    }
}

function updateExtensionUIState(enabled) {
    // 只禁用模块核心相关的控件，界面增强功能始终可用
    const elementsToToggle = [$('#continuity_backend_url'), $('#continuity_button_type'), $('#continuity_test_backend')];
    elementsToToggle.forEach(el => el.prop("disabled", !enabled));

    // 异步存储操作按钮显隐
    const asyncEnabled = enabled && configManager.getModuleAsyncConfig().enabled;
    updateAsyncActionsVisibility(asyncEnabled);
}

function updateAsyncActionsVisibility(visible) {
    // 旧异步专用控件已注释；AI 生成模块区始终显示（手动生成不依赖异步开关），此处仅保留兼容
    $('#continuity_async_actions_divider').toggle(visible);
    $('#continuity_async_actions').show();
}

/**
 * 提取当前聊天所有楼层的模块数据到存储
 */
export async function onAsyncExtractChat() {
    try {
        if (!chat || chat.length === 0) {
            toastr.warning('没有打开的聊天');
            return;
        }

        const charName = _getCurrentCharName();
        const chatFile = _getCurrentChatFileName();
        if (!charName || !chatFile) {
            toastr.warning('无法获取当前聊天信息');
            return;
        }

        const chatIdHash = _getCurrentChatIdHash();

        infoLog(`[AsyncStorage] 开始提取当前聊天: ${charName} / ${chatFile}, 共 ${chat.length} 条消息`);

        // 初始化存储
        await perMessageStorage.initChat(charName, chatFile, chatIdHash);

        let extractedCount = 0;
        for (let i = 0; i < chat.length; i++) {
            const message = chat[i];
            if (!message || (message.mes === undefined && message.content === undefined)) continue;

            const activeSwipeId = message.swipe_id ?? 0;
            const swipesData = _extractAllSwipes(message);

            // 检查是否有任何 swipe 含模块数据(新格式:检查 modules 字符串非空)
            const hasModules = Object.values(swipesData).some(sd =>
                sd.modules && sd.modules.length > 0
            );

            if (hasModules) {
                await perMessageStorage.writeMessage(i, activeSwipeId, swipesData);
                extractedCount++;
            }
        }

        infoLog(`[AsyncStorage] 提取完成: ${extractedCount} 条消息含模块数据`);
        toastr.success(`提取完成，${extractedCount} 条消息含模块数据`);
    } catch (err) {
        errorLog('[AsyncStorage] 提取当前聊天失败:', err);
        toastr.error('提取失败，请查看控制台');
    }
}

/**
 * 提取指定楼层的模块数据到存储
 */
export async function onAsyncExtractFloor() {
    const input = prompt('输入楼层范围，楼层从0开始（如 5 或 5-10）:');
    if (!input) return;

    try {
        let from, to;
        if (input.includes('-')) {
            const parts = input.split('-').map(s => parseInt(s.trim(), 10));
            if (parts.length !== 2 || parts.some(isNaN)) {
                toastr.warning('格式错误，请输入如 5 或 5-10');
                return;
            }
            [from, to] = parts;
        } else {
            from = to = parseInt(input, 10);
            if (isNaN(from)) {
                toastr.warning('格式错误，请输入如 5 或 5-10');
                return;
            }
        }

        if (!chat || chat.length === 0) {
            toastr.warning('没有打开的聊天');
            return;
        }

        from = Math.max(0, from);
        to = Math.min(chat.length - 1, to);

        const charName = _getCurrentCharName();
        const chatFile = _getCurrentChatFileName();
        const chatIdHash = _getCurrentChatIdHash();

        await perMessageStorage.initChat(charName, chatFile, chatIdHash);

        let extractedCount = 0;
        for (let i = from; i <= to; i++) {
            const message = chat[i];
            if (!message || (message.mes === undefined && message.content === undefined)) continue;

            const activeSwipeId = message.swipe_id ?? 0;
            const swipesData = _extractAllSwipes(message);

            const hasModules = Object.values(swipesData).some(sd =>
                sd.modules && sd.modules.length > 0
            );

            if (hasModules) {
                await perMessageStorage.updateMessage(i, activeSwipeId, swipesData);
                extractedCount++;
            }
        }

        infoLog(`[AsyncStorage] 提取楼层 ${from}-${to} 完成: ${extractedCount} 条含模块`);
        toastr.success(`提取完成，${extractedCount} 条消息含模块数据`);
    } catch (err) {
        errorLog('[AsyncStorage] 提取指定楼层失败:', err);
        toastr.error('提取失败，请查看控制台');
    }
}

/**
 * 从脏标记层开始重建累积状态快照
 */
export async function onAsyncRebuildSnapshots() {
    try {
        if (!perMessageStorage.currentChat) {
            toastr.warning('请先提取聊天数据');
            return;
        }

        const meta = perMessageStorage.metaCache;
        if (!meta) {
            toastr.info('无 meta 数据，无需重建');
            return;
        }

        const dirtyFrom = meta.dirtyFromMesId;
        if (dirtyFrom === null || dirtyFrom === undefined) {
            toastr.info('快照均为最新，无需重建');
            return;
        }

        infoLog(`[AsyncStorage] 从楼层 ${dirtyFrom} 开始重建快照`);
        // TODO: 实现快照重建逻辑（Phase 3）
        toastr.info('快照重建功能将在后续阶段实现');
    } catch (err) {
        errorLog('[AsyncStorage] 重建快照失败:', err);
        toastr.error('重建失败，请查看控制台');
    }
}

// ==========================================
// 内部辅助
// ==========================================

function _getCurrentCharName() {
    const details = getCurrentChatDetails();
    return details?.characterName || '';
}

function _getCurrentChatFileName() {
    const details = getCurrentChatDetails();
    return details?.sessionName ?? '';
}

function _getCurrentChatIdHash() {
    return `${chat_metadata?.chat_id || ''}_${chat_metadata?.chat_id_hash || ''}`;
}

/**
 * 从消息中提取所有 swipe 的模块数据
 * ST 消息结构：mes（当前swipe文本）、swipes（所有swipe文本数组）、swipe_id（当前索引）
 * 新格式:每个 swipe 返回 { modules: string }
 * @param {object} message - ST 聊天消息对象
 * @returns {Object<string, { modules: string }>}
 */
function _extractAllSwipes(message) {
    const swipesData = {};

    // 如果有 swipes 数组，提取所有 swipe
    if (Array.isArray(message.swipes) && message.swipes.length > 0) {
        for (let si = 0; si < message.swipes.length; si++) {
            const swipeText = message.swipes[si];
            if (swipeText) {
                swipesData[si] = perMessageStorage.extractMessageModules(swipeText);
            }
        }
    } else {
        // 无 swipes 数组，只提取 mes
        const rawText = message.mes !== undefined ? message.mes : message.content;
        if (rawText) {
            swipesData[0] = perMessageStorage.extractMessageModules(rawText);
        }
    }

    return swipesData;
}

// ==========================================
// AI 生成相关函数
// ==========================================

/**
 * 根据生成模式显示/隐藏对应设置区域
 */
function _updateGenerationModeVisibility(mode) {
    $('#continuity_raw_settings').toggle(mode === 'raw');
    $('#continuity_pipeline_settings').toggle(mode === 'pipeline');
}

/**
 * 从 UI 读取 AI 生成配置
 */
function _getAiGenerationOptions() {
    const extensionConfig = configManager.getExtensionConfig();
    const asyncModule = extensionConfig.module?.asyncModule || {};

    const useIndependentApi = $('#continuity_use_independent_api').prop('checked');
    let customApi = null;
    if (useIndependentApi) {
        const apiUrl = $('#continuity_custom_api_url').val()?.trim();
        if (apiUrl) {
            customApi = {
                apiurl: apiUrl,
                key: $('#continuity_custom_api_key').val()?.trim() || '',
                model: $('#continuity_custom_api_model').val()?.trim() || '',
                source: $('#continuity_custom_api_source').val() || 'openai',
                temperature: parseFloat($('#continuity_custom_api_temperature').val()) || 0.3,
                max_tokens: parseInt($('#continuity_custom_api_max_tokens').val(), 10) || 0,
            };
        }
    }

    return {
        mode: $('#continuity_generation_mode').val() || 'pipeline',
        customApi,
        rawSystemPrompt: $('#continuity_raw_system_prompt').val()?.trim() || '',
        rawUserPrompt: $('#continuity_raw_user_prompt').val()?.trim() || '',
        pipelineModifier: $('#continuity_pipeline_modifier').val()?.trim() || '',
        showDebug: $('#continuity_show_debug').prop('checked'),
    };
}

/**
 * 保存 AI 生成配置到 extensionConfig
 */
function _saveAiGenerationConfig() {
    const extensionConfig = configManager.getExtensionConfig();
    extensionConfig.module = extensionConfig.module || {};
    extensionConfig.module.asyncModule = extensionConfig.module.asyncModule || {};

    extensionConfig.module.asyncModule.generationMode = $('#continuity_generation_mode').val() || 'pipeline';
    extensionConfig.module.asyncModule.useIndependentApi = $('#continuity_use_independent_api').prop('checked');
    extensionConfig.module.asyncModule.rawSystemPrompt = $('#continuity_raw_system_prompt').val()?.trim() || '';
    extensionConfig.module.asyncModule.rawUserPromptTemplate = $('#continuity_raw_user_prompt').val()?.trim() || '';
    extensionConfig.module.asyncModule.pipelineModifier = $('#continuity_pipeline_modifier').val()?.trim() || '';
    extensionConfig.module.asyncModule.showDebug = $('#continuity_show_debug').prop('checked');
    extensionConfig.module.asyncModule.pushUserMessageAsLast = $('#continuity_push_user_message_as_last').prop('checked');
    extensionConfig.module.asyncModule.fallbackPromptRole = $('#continuity_fallback_prompt_role').val() || 'user';
    extensionConfig.module.asyncModule.askPromptBeforeGenerate = $('#continuity_ask_prompt_before_generate').prop('checked');
    // ⚠️ 2026-11-12 移除：autoGenerateOnMessageEnd 现已归属 module_config.asyncConfig（旧面板无此元素，
    //   读取会写入 undefined）。新增的 autoGenerateTrigger 同样只在异步配置页维护。

    extensionConfig.module.asyncModule.customApi = {
        apiurl: $('#continuity_custom_api_url').val()?.trim() || '',
        key: $('#continuity_custom_api_key').val()?.trim() || '',
        model: $('#continuity_custom_api_model').val()?.trim() || '',
        source: $('#continuity_custom_api_source').val() || 'openai',
        temperature: parseFloat($('#continuity_custom_api_temperature').val()) || 0.3,
        max_tokens: parseInt($('#continuity_custom_api_max_tokens').val(), 10) || 500,
    };

    configManager.setExtensionConfig(extensionConfig);
}

/**
 * 生成模式切换
 */
export function onGenerationModeChange(event) {
    const mode = $(event.target).val();
    _updateGenerationModeVisibility(mode);
    _saveAiGenerationConfig();
}

/**
 * AI 生成配置字段变更（通用）
 */
export function onAiConfigChange() {
    _saveAiGenerationConfig();
}

/**
 * 独立 API：拉取模型列表
 * 调 /v1/models（OpenAI 兼容），填充模型输入框为下拉选择
 */
export async function onFetchModels() {
    const apiurl = String($('#continuity_custom_api_url').val()?.trim() || '');
    const key = String($('#continuity_custom_api_key').val()?.trim() || '');
    const source = String($('#continuity_custom_api_source').val() || 'openai');

    if (!apiurl) {
        toastr.warning('请先填写 API URL');
        return;
    }

    const $btn = $('#continuity_custom_api_fetch_models');
    const originalText = $btn.text();
    $btn.text('拉取中…').prop('disabled', true);

    try {
        const base = apiurl.replace(/\/+$/, '');
        const headers = { 'Content-Type': 'application/json' };
        if (key) headers['Authorization'] = `Bearer ${key}`;
        if (source === 'claude') {
            // Anthropic 模型端点不同
            headers['x-api-key'] = key;
            headers['anthropic-version'] = '2023-06-01';
        }

        const response = await fetch(`${base}/models`, { headers });
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const data = await response.json();
        let modelList = [];
        if (Array.isArray(data.data)) {
            // OpenAI 兼容：data: [{id: '...'}]
            modelList = data.data.map(m => m.id).filter(Boolean);
        } else if (Array.isArray(data.models)) {
            // 部分兼容：models: [{name/id: '...'}]
            modelList = data.models.map(m => m.id || m.name).filter(Boolean);
        }

        if (modelList.length === 0) {
            throw new Error('响应中未找到模型列表');
        }

        // 填充模型输入框为下拉选择
        const $model = $('#continuity_custom_api_model');
        const currentVal = $model.val()?.trim() || '';
        const options = modelList.map(id => `<option value="${escapeHtml(id)}">${escapeHtml(id)}</option>`).join('');
        $model.replaceWith(`<select id="continuity_custom_api_model" class="continuity-form-input" style="flex:1; min-width:0;">${options}</select>`);
        // 恢复当前值
        $('#continuity_custom_api_model').val(currentVal);
        toastr.success(`拉取到 ${modelList.length} 个模型`);
    } catch (err) {
        errorLog('拉取模型列表失败:', err);
        toastr.error(`拉取模型失败: ${err.message}`);
    } finally {
        $btn.text(originalText).prop('disabled', false);
    }
}

/**
 * AI 生成指定楼层
 * ⚠️ 旧工具（遗留）：入口 DOM 已随「异步存储」设置页删除，当前无调用方不会运行。
 *    多消息一次 AI 调用（mesIds 数组）保留以防未来「批量生成」回用（与 perMessageStorage 同策略勿删）。
 */
export async function onAiGenerateFloor() {
    const input = prompt('输入楼层范围，楼层从0开始（如 5 或 5-10）:');
    if (!input) return;

    try {
        let from, to;
        if (input.includes('-')) {
            const parts = input.split('-').map(s => parseInt(s.trim(), 10));
            if (parts.length !== 2 || parts.some(isNaN)) {
                toastr.warning('格式错误，请输入如 5 或 5-10');
                return;
            }
            [from, to] = parts;
        } else {
            from = to = parseInt(input, 10);
            if (isNaN(from)) {
                toastr.warning('格式错误，请输入如 5 或 5-10');
                return;
            }
        }

        if (!chat || chat.length === 0) {
            toastr.warning('没有打开的聊天');
            return;
        }

        from = Math.max(0, from);
        to = Math.min(chat.length - 1, to);

        const charName = _getCurrentCharName();
        const chatFile = _getCurrentChatFileName();
        const chatIdHash = _getCurrentChatIdHash();

        await perMessageStorage.initChat(charName, chatFile, chatIdHash);

        const options = _getAiGenerationOptions();
        infoLog(`[AiGenerate] 开始 AI 生成楼层 ${from}-${to}，模式: ${options.mode}`);

        // 构建楼层 ID 列表，只做一次 AI 调用
        const mesIds = [];
        for (let i = from; i <= to; i++) mesIds.push(i);

        const result = await moduleAiGenerator.generate(mesIds, options);

        toastr.success(result.hasModules ? 'AI 生成完成' : 'AI 回复中未提取到模块数据');
    } catch (err) {
        errorLog('[AiGenerate] AI 生成失败:', err);
        toastr.error('AI 生成失败，请查看控制台');
    }
}

/**
 * AI 生成当前聊天所有楼层
 */
export async function onAiGenerateChat() {
    try {
        if (!chat || chat.length === 0) {
            toastr.warning('没有打开的聊天');
            return;
        }

        const charName = _getCurrentCharName();
        const chatFile = _getCurrentChatFileName();
        const chatIdHash = _getCurrentChatIdHash();

        await perMessageStorage.initChat(charName, chatFile, chatIdHash);

        const options = _getAiGenerationOptions();
        infoLog(`[AiGenerate] 开始 AI 生成当前聊天，共 ${chat.length} 条消息，模式: ${options.mode}`);

        // 构建楼层 ID 列表，只做一次 AI 调用
        const mesIds = [];
        for (let i = 0; i < chat.length; i++) mesIds.push(i);

        const result = await moduleAiGenerator.generate(mesIds, options);

        toastr.success(result.hasModules ? 'AI 生成完成' : 'AI 回复中未提取到模块数据');
    } catch (err) {
        errorLog('[AiGenerate] AI 生成失败:', err);
        toastr.error('AI 生成失败，请查看控制台');
    }
}
