// src/features/extension-settings/SettingsPanel.js

import { extensionFolderPath } from '../../singleton/configManager.js';
import {
    onEnabledToggle,
    onBackendUrlChange,
    onDebugLogsToggle,
    onDebugInterceptSendToggle,
    onButtonTypeChange,
    onMessageRangeViewToggle,
    onQuickReplyOptimizeToggle,
    onScrollToTopToggle,
    onSmoothScrollToTopToggle,
    onShowPerMessageButtonsToggle,
    onWorldBookBindingToggle,
    onPromptBindingToggle,
    onPromptEntryActionsToggle,
    onPromptEntrySearchToggle,
    onPresetSaveDiffToggle,
    onPresetBindingToggle,
    onNaiPresetSwitcherToggle,
    onChatu8LauncherToggle,
    onPhoneModeToggle,
    onChatReaderToggle,
    onMemoToggle,
    onSmartFoldToggle,
    onSmartFoldOtherDetailsToggle,
    onTabGroupToggle,
    onMacroInjectChange,
    onMacroInjectDetachToggle,
    onApiManagerToggle,
    onIncludeHiddenMessagesToggle,
    onSendHijackToggle,
    onSendHijackSetChange,
    onSendHijackLabelChange,
    populateSendHijackOptions,
    loadSettingsToUI,
} from '../../ui/extensionSettingsManager.js';
import { sendToBackend } from '../../services/backendService.js';
import { applyVersionText } from '../../shared/version.js';


export class SettingsPanel {
    constructor() {
        this.isLoaded = false;
    }

    async load() {
        if (this.isLoaded) return;

        try {
            await this._loadCSS();
            await this._loadHTML();
            this._bindEvents();
            loadSettingsToUI(); // Load initial values into the UI
            this.isLoaded = true;
        } catch (error) {
            console.error('[Continuity] Failed to load settings panel:', error);
            toastr.error('Failed to load Continuity Core settings panel.');
        }
    }

    async _loadCSS() {
        const cssId = 'continuity-settings-panel-style';
        if (document.getElementById(cssId)) return;

        const link = document.createElement('link');
        link.id = cssId;
        link.rel = 'stylesheet';
        link.href = `${extensionFolderPath}/src/features/extension-settings/styles/settings-panel.css`;
        document.head.appendChild(link);
    }

    async _loadHTML() {
        const response = await fetch(`${extensionFolderPath}/src/features/extension-settings/settings-panel.html`);
        if (!response.ok) {
            throw new Error(`Failed to fetch settings-panel.html: ${response.statusText}`);
        }
        const settingsHtml = await response.text();
        $('#extensions_settings').append(settingsHtml);

        // 版本号：以 manifest.json 为准（与编辑器顶栏同源），取不到时回退常量
        this._applyVersionInfo();
    }

    /**
     * 填充设置面板右上角的版本号（与编辑器顶栏共用 shared/version.js）。
     * 先写兜底值再异步用 manifest.json 覆盖（ST 只认 manifest 的 version）。
     */
    _applyVersionInfo() {
        const el = document.querySelector('#extensions_settings .continuity-version-info');
        if (!el) return;
        applyVersionText(el, `${extensionFolderPath}/manifest.json`, { withName: true });
    }

    _bindEvents() {
        $('#continuity_enabled').on('input', onEnabledToggle);
        $('#continuity_backend_url').on('input', onBackendUrlChange);
        $('#continuity_test_backend').on('click', sendToBackend);
        $('#continuity_debug_logs').on('input', onDebugLogsToggle);
        $('#continuity_debug_intercept_send').on('input', onDebugInterceptSendToggle);
        // 委托绑定：即使扩展面板被重复注入/重渲染，改按钮类型也能正常保存
        $(document).off('change.ccoreButtonType', '#continuity_button_type')
            .on('change.ccoreButtonType', '#continuity_button_type', onButtonTypeChange);
        $('#continuity_message_range_view').on('input', onMessageRangeViewToggle);
        $('#continuity_quick_reply_optimize').on('input', onQuickReplyOptimizeToggle);
        $('#continuity_scroll_to_top').on('input', onScrollToTopToggle);
        $('#continuity_smooth_scroll_to_top').on('input', onSmoothScrollToTopToggle);
        $('#continuity_show_per_message_buttons').on('input', onShowPerMessageButtonsToggle);
        $('#continuity_world_book_binding').on('input', onWorldBookBindingToggle);
        $('#continuity_prompt_binding').on('input', onPromptBindingToggle);
        $('#continuity_prompt_entry_actions').on('input', onPromptEntryActionsToggle);
        $('#continuity_prompt_entry_search').on('input', onPromptEntrySearchToggle);
        $('#continuity_preset_save_diff').on('input', onPresetSaveDiffToggle);
        $('#continuity_preset_binding').on('input', onPresetBindingToggle);
        $('#continuity_nai_preset_switcher').on('input', onNaiPresetSwitcherToggle);
        $('#continuity_chatu8_launcher').on('input', onChatu8LauncherToggle);
        $('#continuity_phone_mode').on('input', onPhoneModeToggle);
        $('#continuity_chat_reader').on('input', onChatReaderToggle);
        $('#continuity_memo').on('input', onMemoToggle);
        $('#continuity_smart_fold').on('input', onSmartFoldToggle);
        $('#continuity_smart_fold_all').on('input', onSmartFoldOtherDetailsToggle);
        $('#continuity_tab_group').on('input', onTabGroupToggle);
        $('#ccore_macro_inject_detach').on('input', onMacroInjectDetachToggle);
        // 宏注入行由 renderMacroInjectRows 动态生成，用委托监听即可
        $('#ccore_macro_inject_list').on('change', onMacroInjectChange);
        $('#continuity_api_manager').on('input', onApiManagerToggle);
        $('#continuity_include_hidden_messages').on('input', onIncludeHiddenMessagesToggle);
        $('#continuity_send_hijack').on('input', onSendHijackToggle);
        $('#continuity_send_hijack_set').on('change', onSendHijackSetChange);
        $('#continuity_send_hijack_label').on('change', onSendHijackLabelChange);
        // 打开下拉时重填，确保反映 ST 内新建/改名/删除的 QR 集合
        $('#continuity_send_hijack_set').on('focus mousedown', populateSendHijackOptions);

        // ⚠️ 异步生成配置 UI 已迁移到 module-editor「异步配置」tab（2026-08-17）：
        //   原 settings-panel async tab（enabled/生成方式/追加指令/独立API/调试面板等）已整体移除。

        $('.continuity-tab-btn').on('click', function () {
            const tabId = $(this).data('tab');
            $('.continuity-tab-btn').removeClass('active');
            $('.continuity-tab-content').removeClass('active');
            $(this).addClass('active');
            $('#tab-' + tabId).addClass('active');
        });

        $('.inline-drawer-toggle').on('click', function () {
            $(this).closest('.inline-drawer').toggleClass('open');
        });
    }
}
