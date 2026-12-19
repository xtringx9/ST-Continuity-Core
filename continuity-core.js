// 主模块 - ST-Continuity-Core
import { SettingsPanel } from "./src/features/extension-settings/SettingsPanel.js";
import { EntryButton } from "./src/features/entry/EntryButton.js";
import { registerMacros } from "./src/core/macro/registry.js";
import { initPromptInjector, syncMacroInjection } from "./src/core/promptInjector.js";
import { infoLog, debugLog } from "./src/utils/logger.js";
import { getContext } from "../../../extensions.js";
import { eventSource, event_types } from "../../../../script.js";
import { extensionFolderPath } from "./src/singleton/configManager.js";

// 导入配置管理器
import { default as configManager } from "./src/singleton/configManager.js";
import { runLegacyPromptLibraryMigration, ensureDefaultImagePromptGroup, ensureDefaultCharacterAiPromptInImageGroup } from "./src/services/promptLibraryService.js";

// 导入事件处理器
import { EventHandler } from "./src/core/eventHandler.js";

// 模块卡片智能折叠（公共运行时：模板不再自带折叠脚本）
import { initSmartFold } from "./src/core/context-ui/smartFold.js";
// 模块卡片页签（公共运行时：模板只留 data-cc-tabs 标记）
import { initTabGroup } from "./src/core/context-ui/tabGroup.js";

// 导入消息 AI 生成按钮
import { initMessageAiButton, addAiButtonsToAllMessages } from "./src/ui/messageAiButton.js";
import { initInlineImageRenderer } from "./src/core/context-ui/inlineImageRenderer.js";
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

    // 预热持久化媒体索引（供图片管理 / 阅读 / 孤立图片秒开与离线浏览）
    imageIndexStoreReady().catch(() => { /* 失败不阻塞主流程 */ });

    // 旧提示词数据（generator.prompts / 三处 promptGroups）自动迁入提示词库（幂等）
    runLegacyPromptLibraryMigration().then(() => ensureDefaultImagePromptGroup()).then(() => ensureDefaultCharacterAiPromptInImageGroup()).catch(() => { /* 失败保留旧数据回退 */ });

    // 智能折叠：正文内联渲染的 <script> 不会执行，改由主文档事件委托统一接管
    initSmartFold();

    // 页签：主文档写入开关初值（iframe 由运行时回溯父窗口读取）
    initTabGroup();

    // 总是加载设置面板（即使插件禁用，也需要让用户能重新启用）
    await new SettingsPanel().load();

    // QR 扩展的 quickReplyApi 在 APP_READY 后才完整就绪，此时重填发送劫持的 QR 下拉
    eventSource.on(event_types.APP_READY, () => {
        try { populateSendHijackOptions(); } catch (e) { debugLog('[SendHijack] APP_READY 重填下拉失败', e); }
    });

    const eventHandler = new EventHandler();

    // 总是注册宏到SillyTavern系统（无论插件是否启用）
    // 这样插件重新启用时不会出现重复注册问题
    const macrosRegistered = registerMacros();

    // 宏注入通道：按 module_config.inject 把选中的宏写进 setExtensionPrompt
    // （未启用的条目/非自动注入模式不会写入；配置变更事件会自动重新同步）
    initPromptInjector();

    // ST 在新建/切换聊天时会把 extension_prompts 整体清空（script.js clearChat），
    // 注入点随之丢失且不会自己回来 → 聊天切换后与每次生成前各补同步一次（幂等）。
    eventHandler.registerEvent(event_types.CHAT_CHANGED, () => syncMacroInjection());
    eventHandler.registerEvent(event_types.GENERATION_STARTED, () => syncMacroInjection());

    // ── 界面增强功能（不受全局 enabled 控制，各自有独立开关）──
    // 消息区间视图（注入 #extensionsMenu 菜单项）
    initMessageRangeView();

    // 优化原生 Quick Reply（单排横滑 / 按住拖拽平移 / 隐藏滚动条 / 集合分割线）
    if (configManager.getStFeatureEnhanceConfig().quickReplyOptimize) {
        initQuickReplyOptimize();
    }

    // 提示词库中选中的提示词组显示到快速回复栏（自行注入按钮；点击对齐原生宏展开填入输入框）
    initPromptLibraryQuickReply();

    // 发送键劫持（受自身开关门控，initSendHijack 内部会做双入口 capture 监听）
    if (configManager.getSendHijackTarget()) {
        initSendHijack();
    }

    // 消息「滚动到顶部」按钮（手动版，单一开关控制）
    initMessageScrollToTop();

    // 便利便签（受自身开关门控，initMemoPanel 内部判定并创建/移除）
    initMemoPanel();

    // 世界书条目·聊天绑定：在原生素世界书条目上支持「绑定当前聊天」三态
    initWorldBookBinding();

    // 提示词预设条目·聊天绑定：在 PromptManager 每条提示词上支持「绑定当前聊天」三态
    initPromptBinding();

    // 提示词预设条目·扩展操作：复制 / 插入空白 / 移除（接管原生 Remove）
    initPromptEntryActions();

    // 提示词预设条目·搜索定位：按名称/内容搜索 + 上一下一/下拉跳转 + 回顶/跳底
    initPromptEntrySearch();

    // 提示词预设·保存时条目差异提示（捕获拦截保存按钮，显示条目变动条数）
    initPresetSaveDiff();

    // 预设·绑定当前聊天：按打开的聊天切换 ST 当前预设（未绑定聊天切回默认预设）
    initPresetBinding();

    // 智绘姬文生图工作台启动器：独立模块（与 EntryButton 解耦），不受全局 enabled 控制，
    // 仅看自身开关；此处聊天页已就绪、#leftSendForm 存在，保证刷新后自动注入
    // （幂等，自带等待重试应对智绘姬面板时序）。置于 enabled 判定之前以维持独立生命周期。
    initChatu8Launcher();

    // ── 模块核心功能（受全局 enabled 控制）──
    // 检查全局开关状态
    if (!configManager.extensionConfig.enabled) {
        infoLog("♥️ Continuity Core 已禁用");//事件监听器和宏已注册但不会处理事件
        return;
    }
    infoLog("♥️ Continuity Core 已启用");

    // 初始化入口按钮 (EntryButton 内部会根据配置决定显示方式)
    new EntryButton(extensionFolderPath).init();

    // 初始化消息 AI 生成按钮
    initMessageAiButton();

    // 初始化正文行内配图卡片渲染器并接通红心收藏持久化
    initInlineImageRenderer();
    initImageFavoriteBridge();

    // C 变量绑定：把角色级/聊天级配置的 ST 原生变量写入当前聊天（核心功能，随扩展启用）
    initVariableBinding();
});
