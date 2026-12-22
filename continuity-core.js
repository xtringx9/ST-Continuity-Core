// 主模块 - ST-Continuity-Core
import { SettingsPanel } from "./src/features/extension-settings/SettingsPanel.js";
import { getEntryButton } from "./src/features/entry/EntryButton.js";
import { registerMacros } from "./src/core/macro/registry.js";
import { initPromptInjector, syncMacroInjection } from "./src/core/promptInjector.js";
import { infoLog, debugLog } from "./src/utils/logger.js";
import { getContext } from "../../../extensions.js";
import { eventSource, event_types } from "../../../../script.js";
import { extensionFolderPath } from "./src/singleton/configManager.js";

// 导入配置管理器
import { default as configManager } from "./src/singleton/configManager.js";
import { runLegacyPromptLibraryMigration, ensureDefaultImagePromptGroup, ensureDefaultCharacterAiPromptInImageGroup, ensureDefaultVoicePromptGroup } from "./src/services/promptLibraryService.js";

// 导入事件处理器
import { EventHandler } from "./src/core/eventHandler.js";

// 模块卡片智能折叠（公共运行时：模板不再自带折叠脚本）
import { initSmartFold } from "./src/core/context-ui/smartFold.js";
// 模块卡片页签（公共运行时：模板只留 data-cc-tabs 标记）
import { initTabGroup } from "./src/core/context-ui/tabGroup.js";

// 导入消息 AI 生成按钮
import { initMessageAiButton, addAiButtonsToAllMessages } from "./src/ui/messageAiButton.js";
import { initInlineImageRenderer } from "./src/core/context-ui/inlineImageRenderer.js";
import { initInlineVoiceRenderer } from "./src/core/context-ui/inlineVoiceRenderer.js";
import voiceProfileStore, { ready as voiceProfileStoreReady, registerActiveCharacterBridge } from "./src/singleton/voiceProfileStore.js";
import { ready as characterStoreReady, isCharacterStoreLoaded, getCharacterStoreError, getActiveCoreCharacters, consumePendingVoiceCharIdBackfills } from "./src/singleton/characterStore.js";
import { isImageCharacterStoreLoaded, getImageCharacterStoreError, getActiveCharacters } from "./src/singleton/imageCharacterStore.js";
import { initImageFavoriteBridge } from "./src/services/image/imageFavoriteBridge.js";
import { initImageCharacterResolver } from "./src/services/image/characterResolver.js";
import { ready as imageIndexStoreReady } from "./src/singleton/imageIndexStore.js";

// 供 iframe 内的配置页在开关变化后请求主窗口刷新小 Cc 显隐
window.ccoreRefreshAiButtons = addAiButtonsToAllMessages;

// 导入消息区间视图（扩展菜单入口）
import { initMessageRangeView } from "./src/features/message-range-view/MessageRangeView.js";
import { initQuickReplyOptimize } from "./src/features/quick-reply-optimize/QuickReplyOptimize.js";
import { initPromptLibraryQuickReply } from "./src/features/prompt-library-quick-reply/PromptLibraryQuickReply.js";

// 发送键劫持：点击发送键 / 回车改为执行指定 Quick Reply
import { initSendHijack, removeSendHijack } from "./src/features/send-hijack/SendHijack.js";

// 消息「滚动到顶部」按钮（手动版）
import { initMessageScrollToTop } from "./src/features/messageScrollToTop.js";

// 便利便签（右下角悬浮球：本次聊天 / 全局两份纯文本草稿）
import { initMemoPanel } from "./src/features/memo/MemoPanel.js";

// 供设置面板开关切换后即时生效（不刷新页面）
window.ccoreRefreshMemoPanel = initMemoPanel;

// 世界书条目·聊天绑定（给原生世界书条目加「绑定当前聊天」三态）
import {
    initWorldBookBinding,
} from "./src/features/world-book-binding/worldBookBinding.js";

// 提示词预设条目·聊天绑定（给 PromptManager 每条提示词加「绑定当前聊天」三态）
import {
    initPromptBinding,
} from "./src/features/prompt-binding/promptBinding.js";

// 预设·绑定当前聊天（在 ST 预设下拉旁绑定聊天↔预设，按打开的聊天切换当前预设）
import {
    initPresetBinding,
} from "./src/features/preset-binding/presetBinding.js";

// C 变量绑定（角色级/聊天级配置 ST 原生变量 {{getvar}}，运行时经 variableBridge 写入）
import {
    initVariableBinding,
} from "./src/features/variable-binding/variableBinding.js";

// 提示词预设条目·扩展操作（复制 / 插入空白 / 移除）
import {
    initPromptEntryActions,
} from "./src/features/prompt-entry-actions/promptEntryActions.js";

// 提示词预设条目·搜索定位（按名称/内容搜索 + 上一下一/下拉跳转 + 回顶/跳底）
import {
    initPromptEntrySearch,
} from "./src/features/prompt-entry-search/promptEntrySearch.js";

// 提示词预设·保存时条目差异提示（捕获拦截保存按钮，显示条目变动条数）
import {
    initPresetSaveDiff,
    removePresetSaveDiff,
} from "./src/features/preset-save-diff/presetSaveDiff.js";

// 智绘姬文生图工作台启动器（独立模块，与 EntryButton 解耦）
import { initChatu8Launcher } from "./src/features/chatu8-launcher/chatu8Launcher.js";

// 发送键劫持设置面板：QR 下拉填充
import { populateSendHijackOptions } from "./src/ui/extensionSettingsManager.js";

// 生成记录面板（副作用导入：挂载 window.openGenerationRecords / updateRunningRecord / closeRunningRecord，
// 供 moduleAiGenerator / messageAiButton / EntryButton 调用，避免反向 import 循环依赖）
import "./src/features/generation-records/generationRecordsPanel.js";

// infoLog("♥️ Continuity Core LOADED!");

jQuery(async function () {

    // 手动加载配置
    configManager.load();

    // 初始化 M3 文生图角色库解析钩子与资产预热（工作台与正文配图共用）
    initImageCharacterResolver();

    // 选项 A：配音域优先复用顶层核心角色库的角色卡/聊天激活勾选（保持 voiceProfileStore 零跨库 import）
    registerActiveCharacterBridge((ctx) => {
        if (isCharacterStoreLoaded() && !getCharacterStoreError()) {
            return getActiveCoreCharacters(ctx || null);
        }
        if (!isImageCharacterStoreLoaded() || getImageCharacterStoreError()) return null;
        return getActiveCharacters(ctx || null);
    });

    // 预热持久化媒体索引（供图片管理 / 阅读 / 孤立图片秒开与离线浏览）
    imageIndexStoreReady().catch(() => { /* 失败不阻塞主流程 */ });

    // 预热独立顶层核心角色库与声线资产库，并在首次迁移后回填声线 charId
    Promise.all([
        characterStoreReady().catch(() => {}),
        voiceProfileStoreReady().catch(() => {}),
    ]).then(() => {
        try {
            const backfills = consumePendingVoiceCharIdBackfills();
            if (!backfills.length || voiceProfileStore.getVoiceProfileStoreError()) return;
            let changed = 0;
            voiceProfileStore.mutateVoiceProfileStore((doc) => {
                const map = new Map(backfills.map(b => [b.voiceId, b.charId]));
                for (const v of (doc.voices || [])) {
                    const targetCharId = v?.id ? map.get(v.id) : '';
                    if (targetCharId && !String(v.charId || '').trim()) {
                        v.charId = targetCharId;
                        changed += 1;
                    }
                }
            });
            if (changed > 0) {
                voiceProfileStore.saveVoiceProfileStoreNow().catch(() => {});
            }
        } catch { /* 迁移回填失败不阻塞启动 */ }
    }).catch(() => { /* 失败不阻塞主流程 */ });

    // 旧提示词数据（generator.prompts / 三处 promptGroups）自动迁入提示词库（幂等）
    runLegacyPromptLibraryMigration().catch(() => { /* 失败保留旧数据回退 */ });
    // 自动创建并关联默认「配音」提示词组（幂等，用户删除后不重复重建）
    ensureDefaultVoicePromptGroup().catch(() => { /* 失败不影响主流程 */ });

    // 总是加载设置面板（即使插件禁用，也需要让用户能重新启用）
    await new SettingsPanel().load();

    // QR 扩展的 quickReplyApi 在 APP_READY 后才完整就绪，此时重填发送劫持的 QR 下拉
    eventSource.on(event_types.APP_READY, () => {
        try { populateSendHijackOptions(); } catch (e) { debugLog('[SendHijack] APP_READY 重填下拉失败', e); }
    });

    const eventHandler = new EventHandler();

    // 总是注册宏与注入通道（内部按插件/模块总开关动态门控，运行时切换开关即时生效）
    registerMacros();
    initPromptInjector();

    // ST 在新建/切换聊天时会把 extension_prompts 整体清空（script.js clearChat），
    // 注入点随之丢失且不会自己回来 → 聊天切换后与每次生成前各补同步一次（幂等）。
    eventHandler.registerEvent(event_types.CHAT_CHANGED, () => syncMacroInjection());
    eventHandler.registerEvent(event_types.GENERATION_STARTED, () => syncMacroInjection());

    // ── 整插件总开关：关闭时停用全部功能（包括界面增强、模块、配图与自定义任务）──
    if (!configManager.extensionConfig.enabled) {
        infoLog("♥️ Continuity Core 已禁用");
        return;
    }
    infoLog("♥️ Continuity Core 已启用");

    // 智能折叠 & 页签运行时
    initSmartFold();
    initTabGroup();

    // ── 界面增强功能（受整插件总开关 + 各自子开关双重控制）──
    initMessageRangeView();

    if (configManager.getStFeatureEnhanceConfig().quickReplyOptimize) {
        initQuickReplyOptimize();
    }

    initPromptLibraryQuickReply();

    if (configManager.getSendHijackTarget()) {
        initSendHijack();
    }

    initMessageScrollToTop();
    initMemoPanel();
    initWorldBookBinding();
    // 暂缓启用：提示词预设条目绑定 / 预设绑定（保留 wbBindings 世界书条目绑定）
    // initPromptBinding();
    initPromptEntryActions();
    initPromptEntrySearch();
    initPresetSaveDiff();
    // initPresetBinding();
    initChatu8Launcher();

    // 初始化入口按钮 (EntryButton 内部会根据配置决定显示方式)
    getEntryButton(extensionFolderPath).init();

    // 初始化消息 AI 生成按钮
    initMessageAiButton();

    // 初始化正文行内配图卡片渲染器并接通红心收藏持久化
    initInlineImageRenderer();
    initImageFavoriteBridge();

    // 初始化正文行内配音胶囊渲染器
    initInlineVoiceRenderer();

    // C 变量绑定：把角色级/聊天级配置的 ST 原生变量写入当前聊天（核心功能，随扩展启用）
    initVariableBinding();
});
