// 事件处理器 - 处理SillyTavern扩展事件
import { registerContinuityRegexPattern } from "../utils/regexUtils.js";
import { checkAndInitializeWorldBook, getTestData } from "../utils/worldBookUtils.js";
import configManager from "../singleton/configManager.js";
import moduleCacheManager from "../singleton/moduleCacheManager.js";
import generatedContentCache from "../singleton/generatedContentCache.js";
import { eventSource, event_types, getCurrentChatDetails, chat } from "../../../../../../script.js";
import { checkUItoContextBottom, scheduleMsgBottom, checkRenderCurrentMessageContext, isInChatPage, updateUItoMsgBottom } from "./contextBottomUI.js"
import { renderInlineImagesForAllMessages, scheduleInlineImagesRender } from "./context-ui/inlineImageRenderer.js";
import { renderInlineVoicesForAllMessages } from "./context-ui/inlineVoiceRenderer.js";
import { getPlaybackState, stopPlayback } from "../services/voice/voicePlayer.js";
import { addAiButtonToMessage, addAiButtonsToAllMessages } from "../ui/messageAiButton.js";
import { moduleAiGenerator } from "../services/moduleAiGenerator.js";
import { debugLog, errorLog, infoLog } from "../utils/logger.js";
import { FLOOR_MODULES_UPDATED_EVENT, IMAGE_GEN_NAME, readAllGeneratorContents, migrateAllChatGenerators } from "./floorModuleStore.js";
import { migrateAllLegacyFloorData } from "../shared/floorBridge.js";
import { CHAT_MODULE_ENTRIES_UPDATED_EVENT } from "./chatModuleEntryStore.js";
import { incrementalModulesChanged } from "./pipeline/incrementalModuleCompare.js";
import { getChatCacheKey, invalidateOccurrence, invalidateSourceAll, clearOccurrenceCache } from "./occurrenceCache.js";
import { markSnapshotDirty, resetSnapshotDirty, clearSnapshots } from "./snapshotStore.js";
import { clearBuildCache } from "./rebuildProcessor.js";
import { resetModuleStylePool } from "./context-ui/stylePool.js";
import { taskRegistry } from "./taskRegistry.js";
import { isBodyProperlyClosed } from "../utils/tagTailCheck.js";
import { resolveAsyncConfig, resolveDefaultPromptGroup } from "../services/asyncConfigResolver.js";
import { translate } from "../../../../../i18n.js";
import { beginChatEpoch, runChatLoadTasks } from "./heavyTaskQueue.js";
import externalChatStore from "../singleton/externalChatStore.js";
import { applyBindingsToWorldInfo } from "../features/world-book-binding/worldBookBindingState.js";

/** 编辑前文本缓存：mesId → 编辑框打开时的 chat[mesId].mes（MESSAGE_UPDATED 前对比增量用） */
const _editTextCache = new Map();

/** 构造 taskRegistry 的 chatKey（与 moduleAiGenerator._getChatKey 一致：角色名::聊天文件名） */
function _taskChatKey() {
    try {
        const d = getCurrentChatDetails();
        return `${d?.characterName || ''}::${d?.sessionName || ''}`;
    } catch {
        return 'unknown';
    }
}
/**
 * 事件处理器类
 */
export class EventHandler {
    constructor() {
        this.isInitialized = false;
        this.eventHandlers = new Map(); // 存储事件处理器引用
        this.initialize();
    }

    /**
     * 失效某层的跨层取数缓存，让随之的渲染回落 fresh（统一入口）。
     * 同时处理三件必须配套的事：
     *   1) 失效 occurrence 指定源该层（chatText/asyncChat/chatMeta）——数据变了，逐层提取失效；
     *   2) 清当前聊天 B 层（moduleCacheManager）——readCache 只看范围不看 isAllModule，
     *      不清则命中 B 层旧快照（0-末尾）渲染成上一次版本；
     *   3) 可选标记快照 dirty——累积态自该层失效，由快照管线增量续算。
     * 各变更事件（编辑/swipe/floor/聊天级条目/渲染）统一走此入口，避免失效逻辑散落遗漏。
     * @param {number} x 楼层号
     * @param {Object} [opts]
     * @param {string[]} [opts.sources=['chatText']] 需失效 occurrence 的源名数组
     * @param {boolean} [opts.snapshotDirty=false] 是否同时 markSnapshotDirty(x)
     */
    _freshFloorCache(x, { sources = ['chatText'], snapshotDirty = false } = {}) {
        if (typeof x !== 'number' || Number.isNaN(x)) return;
        const chatKey = getChatCacheKey();
        for (const src of sources) invalidateOccurrence(chatKey, src, x);
        moduleCacheManager.clearCurrentChatCache();
        if (snapshotDirty) markSnapshotDirty(x);
    }

    /**
     * 初始化事件处理器
     */
    initialize() {
        try {
            if (this.isInitialized) {
                debugLog('[EVENTS]事件处理器已经初始化');
                return;
            }

            // 注册测试事件处理器（用于调试）
            if (configManager.isLoaded && configManager.isExtensionEnabled() && configManager.getDebugConfig().global)
                this.registerTestEvents();

            this.initializeModuleCache();
            // 初始化Regex扩展集成
            this.initializeRegexIntegration();
            // 初始化世界书集成
            this.initializeWorldBookIntegration();
            // 注册事件处理器
            this.registerUIEvents();
            this.initializeMessageAiButton();
            this.initializeAutoModuleGenerate();

            this.isInitialized = true;
            infoLog('[EVENTS]事件处理器初始化完成');
        } catch (error) {
            errorLog('[EVENTS]事件处理器初始化失败:', error);
        }
    }

    /**
     * 注册UI相关事件（聊天变更、消息接收等）
     */
    registerUIEvents() {
        try {
            // 底部固定容器改为弹窗触发（见 openContextBottomAsModal），不再自动更新
            // this.registerEvent(event_types.CHAT_CHANGED, checkUItoContextBottom);
            // this.registerEvent(event_types.MESSAGE_EDITED, checkUItoContextBottom);
            // this.registerEvent(event_types.MESSAGE_SWIPED, checkUItoContextBottom);
            // this.registerEvent(event_types.CHARACTER_MESSAGE_RENDERED, checkUItoContextBottom);
            // this.registerEvent(event_types.CHAT_COMPLETION_PROMPT_READY, checkUItoContextBottom);

            // 消息底部 UI：Q1+Q2 调度器（合并 burst + 精准/后缀刷新）
            // 带 mesid 的事件只刷单条；编辑走后缀刷新（X..末条，覆盖 messageIndexHistory 向后延续）；
            // 切聊天/分页走全量；CHAT_COMPLETION_PROMPT_READY 暂不注册（生成前触发、无 mesid，易致无效全量提取）
            this.registerEvent(event_types.CHAT_CHANGED, () => {
                // 切聊天时更新 taskRegistry 当前聊天 key（小 Cc 楼层计数/按钮态据此过滤）
                taskRegistry.setCurrentChatKey(_taskChatKey());
                // 重活（缓存预热 + 消息底部/正文渲染）统一由 heavyTaskQueue 串行调度（见 initializeModuleCache），
                // 这里不直接触发，避免切聊天时连续几个长任务把主线程占满。
                // ⚠️ 楼层数据落点迁移（extra.ccore → 顶层 chat[mesId].ccore）：
                // 旧版本每 swipe 会把 ccore 深拷进 swipe_info，切 swipe 还会回滚顶层，故搬到顶层独立键。
                // 切聊天加载时对整份 chat 迁移一次（幂等，bagOf 读时也兜底迁移）。
                migrateAllLegacyFloorData();
                // 编辑缓存按聊天隔离，切聊天清空
                _editTextCache.clear();
                // occurrence 缓存：切聊天清空全部（CHAT_CHANGED 触发时已是新聊天 key，
                // 旧聊天缓存无法定位，全清无妨——切聊天频率低）
                clearOccurrenceCache();
                // 快照 dirty 会话：切聊天复位（新聊天从干净开始）
                resetSnapshotDirty();
                // build 增量缓存按聊天隔离，切聊天清空
                clearBuildCache();
                // 主文档模块样式池：切聊天清空，避免旧模块 CSS 常驻
                resetModuleStylePool();
            }, false, "", true);
            // ⚠️ 监听 ST 编辑框打开（document 委托 .mes_edit 点击）缓存该层旧文本：
            // ST 无编辑开始事件、MESSAGE_UPDATED 触发时 chat 已是新文本，拿不到 before。
            // 这里在编辑框打开瞬间（chat 仍是旧值）缓存，MESSAGE_UPDATED 时用 incrementalModulesChanged 对比。
            this._mesEditOpenHandler = (e) => {
                const btn = e.target?.closest?.('.mes_edit');
                if (!btn) return;
                const mesEl = btn.closest('.mes');
                const mesid = mesEl?.getAttribute('mesid');
                if (mesid == null) return;
                const idx = Number(mesid);
                if (Number.isNaN(idx) || !chat[idx]) return;
                _editTextCache.set(String(idx), chat[idx].mes ?? '');
            };
            document.addEventListener('click', this._mesEditOpenHandler);

            this.registerEvent(event_types.MESSAGE_UPDATED, (mesid) => {
                const x = Number(mesid);
                if (Number.isNaN(x)) { scheduleMsgBottom('suffix', mesid); return; }
                // 编辑正文：失效该层 chatText occurrence + 清 B 层 + 标脏（统一入口）
                this._freshFloorCache(x, { sources: ['chatText'], snapshotDirty: true });
                const before = _editTextCache.get(String(x));
                _editTextCache.delete(String(x));
                const after = chat[x]?.mes ?? '';
                // 有缓存 → 增量模块文本判断：变了 suffix，没变 single（前面楼层不动）
                // 无缓存（非 .mes_edit 触发，如程序化编辑）→ 兜底 suffix（保守）
                if (before !== undefined && !incrementalModulesChanged(before, after)) {
                    scheduleMsgBottom('single', x);
                } else {
                    scheduleMsgBottom('suffix', x);
                }
            }, false, "", true);
            this.registerEvent(event_types.MESSAGE_SWIPED, (mesid) => {
                const x = Number(mesid);
                if (!Number.isNaN(x)) {
                    // 切 swipe：正文(chatText) + floor 模块(asyncChat，按正文 swipe_id 分组)都变，一并失效
                    // + 清 B 层 + 标脏（统一入口）
                    this._freshFloorCache(x, { sources: ['chatText', 'asyncChat'], snapshotDirty: true });
                }
                scheduleMsgBottom('single', mesid);
            }, false, "", true);
            this.registerEvent(event_types.CHARACTER_MESSAGE_RENDERED, (mesid) => scheduleMsgBottom('single', mesid), false, "", true);
            // this.registerEvent(event_types.CHAT_COMPLETION_PROMPT_READY, (mesid) => scheduleMsgBottom('full')); // 暂不注册
            this.registerEvent(event_types.MORE_MESSAGES_LOADED, () => scheduleMsgBottom('full'), false, "", true);

            // CHAT_CHANGED 的正文内全量渲染改由 heavyTaskQueue 串行调度（见 initializeModuleCache）
            // this.registerEvent(event_types.MESSAGE_EDITED, checkRenderCurrentMessageContext);
            this.registerEvent(event_types.MESSAGE_SWIPED, checkRenderCurrentMessageContext, false, "", true);
            this.registerEvent(event_types.CHARACTER_MESSAGE_RENDERED, (mesid) => {
                // ⚠️ 2026-08-25 文内渲染陈旧修复：重新生成/新 swipe 走 script.js 只发 MESSAGE_RECEIVED +
                //   CHARACTER_MESSAGE_RENDERED、不发 MESSAGE_SWIPED（noEmitTypes=['swipe'] 也不发内容更新），
                //   导致该层 occurrence chatText/asyncChat 残留旧 swipe 数据。渲染前先失效 + 清 B 层，
                //   保证文内/消息底部渲染到当前内容而非上一次版本（统一入口，本路径不标脏）。
                const x = Number(mesid);
                this._freshFloorCache(x, { sources: ['chatText', 'asyncChat'] });
                checkRenderCurrentMessageContext(x);
            }, false, "", true);
            // this.registerEvent(event_types.CHAT_COMPLETION_PROMPT_READY, checkRenderCurrentMessageContext);
            this.registerEvent(event_types.MORE_MESSAGES_LOADED, checkRenderCurrentMessageContext, false, "", true);

            // 正文行内图片卡片：随 ST 消息渲染 / 切 swipe / 编辑 / 分页加载自愈
            this.registerEvent(event_types.CHARACTER_MESSAGE_RENDERED, (mesid) => scheduleInlineImagesRender(mesid), false, "", true);
            this.registerEvent(event_types.USER_MESSAGE_RENDERED, (mesid) => scheduleInlineImagesRender(mesid), false, "", true);
            this.registerEvent(event_types.MESSAGE_SWIPED, (mesid) => scheduleInlineImagesRender(mesid), false, "", true);
            this.registerEvent(event_types.MESSAGE_UPDATED, (mesid) => scheduleInlineImagesRender(mesid), false, "", true);
            this.registerEvent(event_types.MORE_MESSAGES_LOADED, () => scheduleInlineImagesRender(null), false, "", true);
            this.registerEvent(event_types.GENERATION_ENDED, () => scheduleInlineImagesRender(null), false, "", true);
            // 编辑消息正文：正文内从该层到末尾（后缀）渲染，而非只该层/全量。
            // ⚠️ force：后续楼层正文的模块原文已被样式替换，普通路径找不到原文会跳过；
            // 增量模块变化影响后续楼层正文内 → 需 force 重建原文再替换。
            this.registerEvent(event_types.MESSAGE_UPDATED, (mesid) => {
                const x = Number(mesid);
                if (Number.isNaN(x)) { checkRenderCurrentMessageContext(); return; }
                const before = _editTextCache.get(String(x));
                _editTextCache.delete(String(x));
                const after = chat[x]?.mes ?? '';
                // 与消息底部一致的增量判断：增量模块文本没变 → 只刷该层；变了 → 本层到末尾（force）
                if (before !== undefined && !incrementalModulesChanged(before, after)) {
                    checkRenderCurrentMessageContext(x);
                } else {
                    const suffixIds = [];
                    document.querySelectorAll('#chat .mes').forEach(el => {
                        const id = Number(el.getAttribute('mesid'));
                        if (!Number.isNaN(id) && id >= x) suffixIds.push(id);
                    });
                    if (suffixIds.length > 0) checkRenderCurrentMessageContext(suffixIds, true);
                    else checkRenderCurrentMessageContext(null, true);
                }
            }, false, "", true);
            // infoLog('[EVENTS]UI相关事件处理器注册成功');
        } catch (error) {
            errorLog('[EVENTS]注册UI相关事件处理器失败:', error);
        }
    }

    /**
     * 注册消息 AI 按钮（Cc）相关事件
     *
     * 消息渲染事件触发 addAiButtonToMessage 为新消息添加 Cc 按钮；
     * GENERATION_ENDED 兜底处理生成失败时按钮消失（CHARACTER_MESSAGE_RENDERED 不触发）。
     * MutationObserver（在 initMessageAiButton 中设置）作为最终兜底。
     */
    initializeMessageAiButton() {
        try {
            this.registerEvent(event_types.CHARACTER_MESSAGE_RENDERED, addAiButtonToMessage, false, "", true);
            this.registerEvent(event_types.USER_MESSAGE_RENDERED, addAiButtonToMessage, false, "", true);
            this.registerEvent(event_types.MESSAGE_RECEIVED, addAiButtonToMessage, false, "", true);
            this.registerEvent(event_types.MESSAGE_SENT, addAiButtonToMessage, false, "", true);
            this.registerEvent(event_types.MORE_MESSAGES_LOADED, addAiButtonsToAllMessages, false, "", true);

            // 生成结束（含失败/中止）：兜底重新添加按钮
            this.registerEvent(event_types.GENERATION_ENDED, () => {
                setTimeout(addAiButtonsToAllMessages, 100);
            }, false, "", true);
        } catch (error) {
            errorLog('[EVENTS]注册消息AI按钮事件失败:', error);
        }
    }

    /**
     * 聊天消息接收完毕（GENERATION_ENDED）自动触发模块异步生成
     *
     * 前置条件（用户拍板 2026-08-17）：
     *   - asyncModule.enabled 开启（异步模块存储）
     *   - asyncModule.autoGenerateOnMessageEnd !== false（默认 true）
     *   - 当前在聊天页
     *   - chat 最后一条为非 user 消息（生成结束的正是角色回复）
     *   - 该楼层没有正在运行的模块生成任务（防重复）
     *
     * 行为：自动为 chat 最后一条消息（chat.length-1）触发 moduleAiGenerator.generate，
     *   skipStorage:false 自动存储为 floor 新版本，showDebug 跟随配置。
     *   ⚠️ 模块生成走 Generate(dryRun)+自 sendOpenAIRequest，不会再次触发 GENERATION_ENDED，无死循环。
     */
    /**
     * 正文配图结尾自动规划检查与调度
     */
    _maybeAutoGenerateImages(msgType) {
        if (msgType === 'first_message') return;
        if (!isInChatPage()) return;
        if (!configManager.isImageGenerationEnabled()) return;
        const imgAsync = resolveAsyncConfig(IMAGE_GEN_NAME);
        if (imgAsync.autoGenerateOnMessageEnd !== true) return;

        const lastIdx = chat.length - 1;
        if (lastIdx < 0) return;
        const lastMsg = chat[lastIdx];
        if (!lastMsg || lastMsg.is_user) return;

        let hasImageTask = false;
        taskRegistry.forEach(t => {
            if (t.status === 'running' && Number(t.mesId) === lastIdx && t.generatorName === IMAGE_GEN_NAME) hasImageTask = true;
        });
        if (hasImageTask) {
            debugLog(`[EVENTS]楼层 ${lastIdx} 已有配图规划任务，跳过自动触发`);
            return;
        }

        const useIndependentApi = imgAsync.useIndependentApi || false;
        let customApi = null;
        if (useIndependentApi) {
            const apiConfig = imgAsync.customApi || {};
            if (apiConfig.apiurl || apiConfig.secretId) customApi = { ...apiConfig };
        }
        const options = {
            generatorName: IMAGE_GEN_NAME,
            mode: imgAsync.generationMode || 'pipeline',
            customApi,
            showDebug: imgAsync.showDebug !== false,
            skipStorage: false,
        };

        debugLog(`[EVENTS]消息接收完毕，自动触发楼层 ${lastIdx} 的正文配图规划`);
        setTimeout(() => {
            try {
                const runIdx = chat.length - 1;
                if (runIdx < 0) return;
                const runMsg = chat[runIdx];
                if (!runMsg || runMsg.is_user) return;
                if (!runMsg.mes || !String(runMsg.mes).trim()) {
                    debugLog(`[EVENTS]楼层 ${runIdx} 回复内容为空，跳过自动配图规划`);
                    return;
                }
                if ((imgAsync.autoGenerateTrigger || 'always') === 'tailCheck') {
                    const gs = configManager.getGlobalSettings() || {};
                    const verdict = isBodyProperlyClosed(runMsg.mes, {
                        contentTags: gs.contentTag || [],
                        moduleTags: [
                            gs.moduleTag,
                            gs.moduleUpdateTag,
                            ...(Array.isArray(gs.compatibleModuleTags) ? gs.compatibleModuleTags : []),
                        ],
                        cotTags: Array.isArray(gs.cotTags) ? gs.cotTags : [],
                    });
                    if (!verdict.ok) {
                        debugLog(`[EVENTS]楼层 ${runIdx} 正文未完整收尾（${verdict.reason}），跳过自动配图规划`);
                        return;
                    }
                }
                const floorSwipeId = runMsg.swipe_id;
                const existingPlans = readAllGeneratorContents(runIdx, IMAGE_GEN_NAME, floorSwipeId, { includeEmpty: true });
                if (Object.keys(existingPlans).length > 0) {
                    debugLog(`[EVENTS]楼层 ${runIdx} 的配图 ${floorSwipeId} 已有方案，跳过自动规划`);
                    return;
                }
                let dupTask = false;
                taskRegistry.forEach(t => {
                    if (t.status === 'running' && Number(t.mesId) === runIdx && t.generatorName === IMAGE_GEN_NAME) dupTask = true;
                });
                if (dupTask) return;
                moduleAiGenerator.generate(runIdx, options).catch(err => {
                    errorLog(`[EVENTS]楼层 ${runIdx} 自动配图规划失败:`, err);
                });
            } catch (e2) {
                errorLog('[EVENTS]延迟自动配图规划异常:', e2);
            }
        }, 0);
    }

    initializeAutoModuleGenerate() {
        // ⚠️ 2026-08-23 触发器由 GENERATION_ENDED 改为 MESSAGE_RECEIVED：
        //   - 手动中止正文生成：onStopStreaming 直接 return，不发 MESSAGE_RECEIVED → 自动生成天然不触发，
        //     连临时指令 user 消息都不会 push，从根源消除残留（此前 GENERATION_ENDED 在中止时也触发）。
        //   - api 报错：onErrorStreaming 虽也发 MESSAGE_RECEIVED，但消息为空 → 下方「空正文守卫」拦截。
        //   - 正常成功：MESSAGE_RECEIVED 正常发射 → 照常自动生成。
        //   时序仍安全：unblockGeneration 在 MESSAGE_RECEIVED 之后的同一同步栈调用 showSwipeButtons()，
        //   下方 setTimeout(0) 在栈退栈后运行 → 依旧晚于 showSwipeButtons，swipe 箭头不回归。
        //   模块自动生成走 Generate('quiet', dryRun)，不发射 MESSAGE_RECEIVED，无死循环。
        this.registerEvent(event_types.MESSAGE_RECEIVED, (_mesid, msgType) => {
            try {
                // ⚠️ 跳过首条问候语（first_message）：该类型在「打开聊天/选中问候语」时也会发射，
                //   非真实正文生成，避免打开聊天就自动生成模块（版本守卫兜底也挡不住首次）。
                if (msgType === 'first_message') return;
                const moduleAsync = resolveAsyncConfig('modules');
                this._maybeAutoGenerateImages(msgType);
                if (!configManager.isModulesEnabled()) {
                    debugLog('[EVENTS]自动生成跳过：模块系统未开启');
                    return;
                }
                if (!moduleAsync.enabled) {
                    debugLog('[EVENTS]自动生成跳过：模块异步未开启');
                    return;
                }
                if (moduleAsync.autoGenerateOnMessageEnd === false) {
                    debugLog('[EVENTS]自动生成跳过：开关 autoGenerateOnMessageEnd 关闭');
                    return;
                }
                if (!isInChatPage()) return;

                const lastIdx = chat.length - 1;
                if (lastIdx < 0) return;
                const lastMsg = chat[lastIdx];
                if (!lastMsg || lastMsg.is_user) return;

                // 默认生成提示词 = 模块异步配置的 defaultPromptId 指向的提示词库条目（旧数据回退 isDefault 组）
                const defaultGroup = resolveDefaultPromptGroup('modules');
                const defaultPrompt = defaultGroup?.prompt || '';
                if (!defaultPrompt.trim()) {
                    debugLog('[EVENTS]自动生成跳过：未配置默认提示词（模块异步设置或提示词库中需指定默认提示词）');
                    return;
                }

                // 防重：该楼层已有「模块」生成任务进行中（⚠️ 只限 modules，其他 generator 任务不阻止自动模块生成）
                let hasModuleTask = false;
                taskRegistry.forEach(t => {
                    if (t.status === 'running' && Number(t.mesId) === lastIdx && t.generatorName === 'modules') hasModuleTask = true;
                });
                if (hasModuleTask) {
                    debugLog(`[EVENTS]楼层 ${lastIdx} 已有模块生成任务，跳过自动触发`);
                    return;
                }

                // 构造生成参数（与 messageAiButton.onRegenerate 模块分支一致）
                const useIndependentApi = moduleAsync.useIndependentApi || false;
                let customApi = null;
                if (useIndependentApi) {
                    const apiConfig = moduleAsync.customApi || {};
                    if (apiConfig.apiurl || apiConfig.secretId) customApi = { ...apiConfig };
                }
                // ⚠️ 统一路径（2026-08-18）：自动落盘与否只由 showDebug 决定——
                //   勾选「生成完成弹出面板手动确认」→ 不落盘弹面板等手动；不勾选 → 自动落盘并标 saved。
                //   skipStorage 为历史参数不再参与判定（此处保留兼容，无实际作用）。
                const options = {
                    generatorName: 'modules',
                    mode: moduleAsync.generationMode || 'pipeline',
                    customApi,
                    showDebug: moduleAsync.showDebug !== false,
                    skipStorage: false,
                    rawSystemPrompt: moduleAsync.rawSystemPrompt || '',
                    rawUserPrompt: moduleAsync.rawUserPromptTemplate || '',
                    // 默认生成提示词 = 默认提示词组的 prompt
                    pipelineModifier: defaultPrompt,
                };

                debugLog(`[EVENTS]消息接收完毕，自动触发楼层 ${lastIdx} 的模块异步生成`);
                // ⚠️ 必须延迟启动（bce35d7 已定位根因）：GENERATION_ENDED 发射时 ST 尚未执行
                //   showSwipeButtons()（在 hideStopButton → emit 之后）。若同步启动 generate →
                //   pipeline 模式会 chat.push 临时 is_user:true 指令消息（aiCaller.js push 模式）→ 污染
                //   chat[last] → ST showSwipeButtons 读到 is_user 直接 return → 该消息 swipe 箭头消失。
                //   延迟到下一帧再启动，让 ST 先跑完 showSwipeButtons；lastIdx 用延迟后 chat.length-1。
                setTimeout(() => {
                    try {
                        const runIdx = chat.length - 1;
                        if (runIdx < 0) return;
                        const runMsg = chat[runIdx];
                        if (!runMsg || runMsg.is_user) return;
                        // ⚠️ 2026-08-23 防误触发：API 报错/中断时 ST 也可能发射 GENERATION_ENDED
                        //   （onErrorStreaming / hideStopButton 都会 emit，且无干净的『生成成功』信号）。
                        //   报错/中断通常拿不到有效正文 → 目标楼层无非空正文时跳过，避免对空/失败楼层白跑模块生成。
                        if (!runMsg.mes || !String(runMsg.mes).trim()) {
                            debugLog(`[EVENTS]楼层 ${runIdx} 回复内容为空（可能生成失败/中断），跳过自动生成`);
                            return;
                        }
                        // ⚠️ 2026-11-12 正文完整收尾校验（autoGenerateTrigger='tailCheck'）：
                        //   仅当最新正文以 contentTag 闭合标签收尾（尾部只允许完整模块块/details/cotTag 块）才生成。
                        //   判定从尾部向内剥，不全文搜索 —— 思维链里提前出现的 </content> 不会被误认成已收尾。
                        //   校验不通过静默跳过（仅 debugLog），避免截断/中止楼层白跑一次 AI 调用。
                        if ((moduleAsync.autoGenerateTrigger || 'always') === 'tailCheck') {
                            const gs = configManager.getGlobalSettings() || {};
                            const verdict = isBodyProperlyClosed(runMsg.mes, {
                                contentTags: gs.contentTag || [],
                                moduleTags: [
                                    gs.moduleTag,
                                    gs.moduleUpdateTag,
                                    ...(Array.isArray(gs.compatibleModuleTags) ? gs.compatibleModuleTags : []),
                                ],
                                cotTags: Array.isArray(gs.cotTags) ? gs.cotTags : [],
                            });
                            if (!verdict.ok) {
                                debugLog(`[EVENTS]楼层 ${runIdx} 正文未完整收尾（${verdict.reason}），跳过自动生成`);
                                return;
                            }
                        }
                        // ⚠️ 2026-08-23 防重复生成：仅当目标楼层当前外层 swipe（正文 swipe_id）在 modules
                        //   存储下「版本数为零」（从未生成过）才自动生成；已有版本则跳过，避免覆盖/浪费调用。
                        const floorSwipeId = runMsg.swipe_id;
                        const existingVersions = readAllGeneratorContents(runIdx, 'modules', floorSwipeId, { includeEmpty: true });
                        if (Object.keys(existingVersions).length > 0) {
                            debugLog(`[EVENTS]楼层 ${runIdx} 的模块 ${floorSwipeId} 已有存储版本，跳过自动生成`);
                            return;
                        }
                        // 防重（延迟后重新校验：期间可能已有任务开始）
                        let dupTask = false;
                        taskRegistry.forEach(t => {
                            if (t.status === 'running' && Number(t.mesId) === runIdx && t.generatorName === 'modules') dupTask = true;
                        });
                        if (dupTask) return;
                        moduleAiGenerator.generate(runIdx, options).catch(err => {
                            errorLog(`[EVENTS]楼层 ${runIdx} 自动模块生成失败:`, err);
                        });
                    } catch (e2) {
                        errorLog('[EVENTS]延迟自动生成异常:', e2);
                    }
                }, 0);
            } catch (err) {
                errorLog('[EVENTS]自动触发模块生成异常:', err);
            }
        }, false, "", true);
    }

    /**
     * 通用UI事件注册方法（支持同一事件类型注册多个处理器）
     * @param {string} eventType 事件类型
     * @param {Function} func 处理器
     * @param {boolean} [printEvent=false] 触发时打印调试日志
     * @param {string} [printKey=""] printEvent 时的日志前缀
     * @param {boolean} [requireEnabled=false] 是否受全局 enabled 开关控制：
     *   true → 插件禁用时跳过执行（运行期动态判断，切换开关即时生效）。
     *   核心功能（缓存维护 / 消息底部 UI / Cc 按钮 / 自动生成）统一声明 true，
     *   避免禁用状态仍跑缓存/管线逻辑；内部已自行门控的（宏、世界书、正则）无需重复声明。
     */
    registerEvent(eventType, func, printEvent = false, printKey = "", requireEnabled = false) {
        try {
            let handler = func;
            if (printEvent || requireEnabled) {
                handler = (...args) => {
                    if (requireEnabled && !configManager.isExtensionEnabled()) return;
                    if (printEvent) debugLog(`${printKey ? `[${printKey}]` : ""}触发事件: ${eventType}`);
                    func(...args);
                }
            }
            // 检查是否已经注册过相同的事件处理器，避免重复注册
            if (this.eventHandlers.has(eventType)) {
                const existingHandlers = this.eventHandlers.get(eventType);
                // 检查是否已经注册过相同的处理器
                if (existingHandlers.includes(handler)) {
                    debugLog(`跳过重复注册的事件处理器: ${eventType}`);
                    return;
                }
            }

            // 注册到SillyTavern事件系统
            if (eventSource && eventSource.on) {
                eventSource.on(eventType, handler);

                // 存储事件处理器引用（支持多个处理器）
                if (!this.eventHandlers.has(eventType)) {
                    this.eventHandlers.set(eventType, []);
                }
                this.eventHandlers.get(eventType).push(handler);

                debugLog(`${eventType}事件处理器注册成功（当前处理器数量: ${this.eventHandlers.get(eventType).length}）`);
            } else {
                errorLog(`无法注册事件处理器：eventSource不存在（${eventType}）`);
            }
        } catch (error) {
            errorLog(`注册${eventType}事件处理器失败:`, error);
        }
    }


    /**
     * 销毁事件处理器
     */
    destroy() {
        try {
            // 移除所有注册的事件监听器
            if (eventSource && eventSource.removeListener && this.eventHandlers.size > 0) {
                for (const [eventType, handlers] of this.eventHandlers) {
                    for (const handler of handlers) {
                        eventSource.removeListener(eventType, handler);
                        debugLog(`[EVENTS]移除事件监听器: ${eventType}`);
                    }
                }
                this.eventHandlers.clear();
            }

            // F 一期：移除 floor 模块变更监听
            if (this.floorModulesUpdatedHandler) {
                window.removeEventListener(FLOOR_MODULES_UPDATED_EVENT, this.floorModulesUpdatedHandler);
                this.floorModulesUpdatedHandler = null;
            }

            // F 二期：移除聊天级模块条目变更监听
            if (this.chatModuleEntriesUpdatedHandler) {
                window.removeEventListener(CHAT_MODULE_ENTRIES_UPDATED_EVENT, this.chatModuleEntriesUpdatedHandler);
                this.chatModuleEntriesUpdatedHandler = null;
            }

            // 移除 .mes_edit 编辑框缓存监听（关闭插件时一并去掉）+ 清空缓存
            if (this._mesEditOpenHandler) {
                document.removeEventListener('click', this._mesEditOpenHandler);
                this._mesEditOpenHandler = null;
            }
            _editTextCache.clear();

            // ⚠️ 清理各层缓存（occurrence / B 层 / 快照 / build 增量 / 生成内容）。
            // 现状：本方法暂无调用点——registerEvent 已按全局 enabled 门控（requireEnabled），
            // 禁用时事件不执行、缓存逻辑不跑，无需此处清理。此段作为「将来运行期
            // 重新启用/销毁重建」的清理钩子保留：确保缓存从干净状态重建，避免跨会话残留。
            clearOccurrenceCache();
            moduleCacheManager.clearAllCache();
            clearSnapshots();
            resetSnapshotDirty();
            clearBuildCache();
            generatedContentCache.clear();
            resetModuleStylePool();

            this.isInitialized = false;
            infoLog('[EVENTS]事件处理器已销毁，所有事件监听器已移除');
        } catch (error) {
            errorLog('[EVENTS]销毁事件处理器失败:', error);
        }
    }

    /**
     * 注册测试事件处理器 - 注册所有事件用于调试
     */
    registerTestEvents() {
        try {
            // 遍历所有事件类型并注册测试处理器
            for (const [eventKey, eventValue] of Object.entries(event_types)) {
                // 跳过已经注册的事件，避免重复处理
                if (this.eventHandlers.has(eventValue)) {
                    debugLog(`[EVENTS][TEST EVENTS] 跳过已注册的事件: ${eventKey} (${eventValue})`);
                    continue;
                }

                // 创建测试事件处理器
                const testHandler = (eventData) => {
                    debugLog(`[EVENTS][TEST EVENTS] 事件触发: ${eventKey} (${eventValue})`, eventData);
                };

                this.registerEvent(eventValue, testHandler);
            }

            infoLog('[EVENTS][TEST EVENTS] 所有测试事件处理器注册完成');
        } catch (error) {
            errorLog('[EVENTS][TEST EVENTS] 注册测试事件处理器失败:', error);
        }
    }

    // /**
    //  * 重新注册事件处理器（当全局开关状态变化时调用）
    //  */
    // reinitializeEventHandlers() {
    //     try {
    //         // 直接重新初始化
    //         this.destroy();
    //         this.initialize();
    //         debugLog('[EVENTS]事件处理器已重新初始化');
    //     } catch (error) {
    //         errorLog('[EVENTS]重新初始化事件处理器失败:', error);
    //     }
    // }

    /**
     * 初始化Regex扩展集成
     */
    initializeRegexIntegration() {
        this.registerEvent(event_types.EXTENSION_SETTINGS_LOADED, registerContinuityRegexPattern, false, "", true);
    }

    /**
     * 初始化世界书集成
     */
    initializeWorldBookIntegration() {
        this.registerEvent(event_types.EXTENSION_SETTINGS_LOADED, checkAndInitializeWorldBook, false, "", true);
    }

    initializeModuleCache() {
        // Tier 2：缓存维护按「是否有同步读约束」分两类。
        // - Immediate（同步）：MESSAGE_SENT（PROMPT_READY 宏同步读前需含用户新消息）
        //   CHAT_CHANGED 的预热/渲染统一交给 heavyTaskQueue 串行调度，避免连续长任务
        // - Debounced（80ms 合并 + force 取并集）：RECEIVED/EDITED/UPDATED/SWIPED 等 burst 事件，无同步读约束
        // - CHAT_COMPLETION_PROMPT_READY 移除：生成前触发、缓存已 warm、立即被后续事件覆盖，纯浪费
        this.registerEvent(event_types.CHAT_CHANGED, () => {
            beginChatEpoch();
            stopPlayback();
            moduleCacheManager.clearAllCache();
            const tasks = [
                {
                    label: '加载外置聊天数据…',
                    run: async () => {
                        const res = await externalChatStore.loadForCurrentChat();
                        if (res?.external) {
                            clearOccurrenceCache();
                            moduleCacheManager.clearAllCache();
                            await applyBindingsToWorldInfo(false);
                        } else if (isInChatPage()) {
                            const migrated = migrateAllChatGenerators({ notify: false });
                            if (migrated.floors > 0) {
                                infoLog(`[Migrate] 切聊天自动静默迁移完成：${migrated.floors} 个楼层、${migrated.nodes} 个节点（${migrated.versions} 条旧版本，${migrated.metaNodes} 处旧 meta）`);
                            }
                        }
                    },
                },
            ];
            if (configManager.isModulesEnabled()) {
                tasks.push({
                    label: translate('ccore_progress_step_warm_cache'),
                    run: () => moduleCacheManager.updateModuleCacheImmediate(false),
                });
                tasks.push({
                    label: translate('ccore_progress_step_msg_bottom'),
                    run: () => (isInChatPage() ? updateUItoMsgBottom(null) : null),
                });
            }
            tasks.push({
                label: translate('ccore_progress_step_inline'),
                run: () => {
                    if (configManager.isModulesEnabled()) checkRenderCurrentMessageContext(null);
                    renderInlineImagesForAllMessages();
                    renderInlineVoicesForAllMessages();
                },
            });
            runChatLoadTasks(tasks);
        }, true, "Module Cache", true);
        this.registerEvent(event_types.CHAT_CHANGED, () => generatedContentCache.clear(), true, "Generated Content Cache", true);
        this.registerEvent(event_types.MESSAGE_SENT, () => { if (configManager.isModulesEnabled()) moduleCacheManager.updateModuleCacheImmediate(true); }, true, "Module Cache", true);
        this.registerEvent(event_types.MESSAGE_RECEIVED, () => { if (configManager.isModulesEnabled()) moduleCacheManager.updateModuleCacheDebounced(true); }, true, "Module Cache", true);
        this.registerEvent(event_types.MESSAGE_EDITED, (mesid) => {
            externalChatStore.refreshFloorSwipeFingerprint(mesid);
            if (configManager.isModulesEnabled()) moduleCacheManager.updateModuleCacheDebounced(true);
        }, true, "Module Cache", true);
        const stopFloorPlaybackForEvent = (mesid, { matchSuffix = false } = {}) => {
            const pb = getPlaybackState();
            const seq = pb?.sequence;
            const meta = pb?.currentMeta;
            const isFloorPlaying = (seq?.active && !seq.extraGenName) || (pb?.status !== 'idle' && meta && !meta.extraGenName);
            if (!isFloorPlaying) return;
            if (mesid === undefined || mesid === null || mesid === '') {
                stopPlayback();
                return;
            }
            const target = Number(mesid);
            if (!Number.isFinite(target)) {
                stopPlayback();
                return;
            }
            const activeMesId = Number(seq?.active ? seq.mesId : meta?.mesId);
            if (!Number.isFinite(activeMesId) || (matchSuffix ? activeMesId >= target : activeMesId === target)) {
                stopPlayback();
            }
        };
        this.registerEvent(event_types.MESSAGE_DELETED, (mesid) => {
            stopFloorPlaybackForEvent(mesid, { matchSuffix: true });
            if (configManager.isModulesEnabled()) moduleCacheManager.updateModuleCacheDebounced(true);
        }, true, "Module Cache", true);
        this.registerEvent(event_types.MESSAGE_SWIPED, (mesid) => {
            stopFloorPlaybackForEvent(mesid);
            if (configManager.isModulesEnabled()) moduleCacheManager.updateModuleCacheDebounced(true);
        }, true, "Module Cache", true);
        this.registerEvent(event_types.MESSAGE_SWIPE_DELETED, (mesid) => {
            externalChatStore.alignFloorSidsForDeletedSwipe(mesid);
            if (configManager.isModulesEnabled()) moduleCacheManager.updateModuleCacheDebounced(true);
        }, true, "Module Cache", true);
        this.registerEvent(event_types.MESSAGE_UPDATED, (mesid) => {
            externalChatStore.refreshFloorSwipeFingerprint(mesid);
            if (configManager.isModulesEnabled()) moduleCacheManager.updateModuleCacheDebounced(true);
        }, true, "Module Cache", true);
        this.registerEvent(event_types.CHARACTER_MESSAGE_RENDERED, () => { if (configManager.isModulesEnabled()) moduleCacheManager.updateModuleCacheDebounced(false); }, true, "Module Cache", true);

        // F 一期：floor 模块数据变更 → 刷新模块缓存 + 刷新该楼层 UI（机制 A，写侧只发事件，收口在此）
        this.floorModulesUpdatedHandler = (e) => {
            // 受插件总开关 + 模块总开关控制（window 监听不走 registerEvent，此处手动门控）
            if (!configManager.isModulesEnabled()) return;
            // 纯生成内容（generator 非 modules）写入不影响模块管线与正文内模块样式，
            // 跳过整层模块刷新，避免保存时卡顿。
            if (e?.detail?.kind && e.detail.kind !== 'modules') return;
            const mesId = e?.detail?.mesId;
            debugLog('[Module Cache]楼层模块数据变更，刷新缓存:', e?.detail);
            moduleCacheManager.updateModuleCacheDebounced(true);
            if (typeof mesId === 'number') {
                // floor generators 变更：失效该层 asyncChat occurrence + 清 B 层 + 标脏（统一入口）
                // （floorModuleStore 所有写操作统一收口此事件）
                this._freshFloorCache(mesId, { sources: ['asyncChat'], snapshotDirty: true });
                // 同步刷新该楼层的消息底部模块展示区（空保存/编辑走 scheduleMsgBottom 会更新，这里统一收口）
                scheduleMsgBottom('single', mesId);
                // ⚠️ 嵌入模块（outputPosition==='embedded'）的 floor 内容变化会影响「正文内」样式注入
                // （正文内渲染把正文里的模块 raw 替换成样式，样式基于累积状态）。
                // force：该层正文内模块原文可能已被替换成样式，需重建原文再替换。
                checkRenderCurrentMessageContext(mesId, true);
            }
        };
        window.addEventListener(FLOOR_MODULES_UPDATED_EVENT, this.floorModulesUpdatedHandler);
        infoLog(`[EVENTS]已监听楼层模块数据变更事件 ${FLOOR_MODULES_UPDATED_EVENT}`);

        // F 二期：聊天级模块条目变更 → 刷新模块缓存 + 按影响范围刷新
        // info = { floor, affect:'single'|'suffix'|'full'|'none', inline:boolean }
        //   single → 只刷该层消息底部
        //   suffix → 从该层到末尾消息底部（增量模块跨层累积）；inline=true 时同时触发正文内后缀渲染
        //   full   → 全量（负数起始态条目 / 整体开关 / 清空）
        //   none   → 渲染相关字段无变化，跳过
        this.chatModuleEntriesUpdatedHandler = (e) => {
            // 受插件总开关 + 模块总开关控制（window 监听不走 registerEvent，此处手动门控）
            if (!configManager.isModulesEnabled()) return;
            const { floor, affect, inline, floors } = e?.detail || {};
            debugLog('[Module Cache]聊天级模块条目变更，刷新缓存', { floor, affect, inline, floors });
            if (affect === 'none') return;
            // occurrence 缓存：聊天级条目变更精确失效 chatMeta 源。
            // floors：本次受影响的锚定楼层（负楼层起始态归 0）；只清这些层的 chatMeta 缓存，
            // 未受影响的楼层继续命中缓存，避免整份聊天重算。
            const finiteFloors = Array.isArray(floors)
                ? [...new Set(floors.filter(f => typeof f === 'number' && Number.isFinite(f) && f >= 0))].sort((a, b) => a - b)
                : [];
            if (finiteFloors.length > 0) {
                const chatKey = getChatCacheKey();
                for (const f of finiteFloors) invalidateOccurrence(chatKey, 'chatMeta', f);
                moduleCacheManager.clearCurrentChatCache();
                markSnapshotDirty(finiteFloors[0]);
            } else if (affect === 'full') {
                // 无具体楼层信息的整体事件（旧版兜底）：失效 chatMeta 全部层
                invalidateSourceAll(getChatCacheKey(), 'chatMeta');
                moduleCacheManager.clearCurrentChatCache();
                markSnapshotDirty(0);
            } else if (typeof floor === 'number' && Number.isFinite(floor) && floor >= 0) {
                this._freshFloorCache(floor, { sources: ['chatMeta'], snapshotDirty: true });
            } else if (typeof floor === 'number' && Number.isFinite(floor) && floor < 0) {
                // 负数条目变更：内容在第 0 层缓存里 → 只失效第 0 层
                this._freshFloorCache(0, { sources: ['chatMeta'], snapshotDirty: true });
            }
            moduleCacheManager.updateModuleCacheDebounced(true);
            const isFloorValid = typeof floor === 'number' && Number.isFinite(floor) && floor >= 0;
            if (affect === 'single') {
                if (finiteFloors.length > 0) {
                    // 多锚定楼层精准刷新各层消息底部（scheduleMsgBottom 内部会合并）
                    for (const f of finiteFloors) scheduleMsgBottom('single', f);
                } else if (isFloorValid) {
                    scheduleMsgBottom('single', floor);
                }
            } else if (affect === 'suffix') {
                const startFloor = isFloorValid ? floor : (finiteFloors.length > 0 ? finiteFloors[0] : undefined);
                if (typeof startFloor === 'number' && Number.isFinite(startFloor) && startFloor >= 0) {
                    scheduleMsgBottom('suffix', startFloor);
                    // inline=true：该条包含非 after_body 增量模块 → 影响后续楼层的正文内
                    if (inline) {
                        // 收集 floor..end 的 DOM 楼层（仅渲染存在的消息）
                        const suffixIds = [];
                        document.querySelectorAll('#chat .mes').forEach(el => {
                            const id = Number(el.getAttribute('mesid'));
                            if (!Number.isNaN(id) && id >= startFloor) suffixIds.push(id);
                        });
                        // ⚠️ force：后续楼层正文内模块 raw 可能已被样式替换（已渲染），
                        // 普通路径找不到原文会跳过 → force 重建原文再替换。
                        if (suffixIds.length > 0) {
                            checkRenderCurrentMessageContext(suffixIds, true);
                        }
                    }
                }
            } else {
                scheduleMsgBottom('full');
                // full 且 inline（负数起始态条目含非 after_body 增量）→ 全量正文内渲染（force）
                if (inline) checkRenderCurrentMessageContext(null, true);
            }
        };
        window.addEventListener(CHAT_MODULE_ENTRIES_UPDATED_EVENT, this.chatModuleEntriesUpdatedHandler);
        infoLog(`[EVENTS]已监听聊天级模块条目变更事件 ${CHAT_MODULE_ENTRIES_UPDATED_EVENT}`);
    }
}

