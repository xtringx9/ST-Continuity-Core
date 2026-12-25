// 统一配置管理类 - 实现配置的内存缓存、自动加载和保存
import { extension_settings, getContext } from "../../../../../extensions.js";
import { saveSettings } from "../../../../../../script.js";
import { infoLog, errorLog, debugLog } from "../utils/logger.js";
import { normalizeConfig, DEFAULT_CONFIG_VALUES, normalizeTristatePrompt, DEFAULT_MACRO_INJECT_ENTRIES, normalizeMacroInject } from '../config/moduleConfigTemplate.js';
import { ensureModuleIds, isModuleArchived, resolveRenderableModules } from '../config/moduleIdentityCore.js';
import {
    normalizeAsyncConfig,
    defaultAsyncConfig,
    normalizeModuleAsync,
    normalizeScopeAsyncEntry,
    migrateLegacyScopeAsyncCore,
} from '../config/asyncConfigTemplate.js';
// 宏注入配置（module_config.inject）的 schema 与规范化在 moduleConfigTemplate.js，
// 此处 re-export，供 promptInjector / 编辑器 UI 按原路径引用。
export { DEFAULT_MACRO_INJECT_ENTRIES, normalizeMacroInject };
import { normalizeGeneratorConfig, DEFAULT_GENERATOR_CONFIG_VALUES } from '../config/generatorConfigTemplate.js';
import { isSpecialGenerator } from '../core/floorVersionModel.js';
import { normalizePhoneConfig, DEFAULT_PHONE_CONFIG_VALUES } from '../config/phoneConfigTemplate.js';
import { normalizeCharacterBindingConfig, DEFAULT_CHARACTER_BINDING_VALUES } from '../config/characterBindingTemplate.js';
import { normalizeNaiPresetConfig, DEFAULT_NAI_PRESET_CONFIG } from '../config/naiPresetConfigTemplate.js';
import { IMAGE_CONFIG_KEY, createDefaultImageConfig, normalizeImageConfig } from '../config/imageConfigTemplate.js';
import { VOICE_CONFIG_KEY, createDefaultVoiceConfig, normalizeVoiceConfig } from '../config/voiceConfigTemplate.js';
import { normalizeChatToolsConfig, DEFAULT_CHAT_TOOLS_VALUES, CHAT_TOOLS_KEY, normalizeTextMemo } from '../config/chatToolsConfigTemplate.js';

// 扩展基本信息
export const extensionName = "ST-Continuity-Core";
export const extensionFolderPath = `scripts/extensions/third-party/${extensionName}`;

// 默认设置，包含全局开关
export const EXTENSION_CONFIG_KEY = 'extension_config';

export const DEFAULT_EXTENSION_CONFIG = {
    version: "1.0.0",
    enabled: true, // 全局开关默认开启
    server: {
        url: "http://localhost:8888", // 后端服务器地址
    },
    debug: {
        global: false, // 调试日志总开关，默认关闭（后续按模块细分）
        interceptSend: false, // 调试：拦截 aiCaller 发送（组装提示词后不真正发请求，返回占位响应，便于测试）
        logGroups: {}, // 调试日志细分开关：{ 分组id: true/false }（分组定义见 utils/logger.js DEBUG_GROUPS）
    },
    stFeatureEnhance: { // SillyTavern 功能增强合集（对应设置面板「功能增强」tab）
        messageRangeView: false, // 在扩展菜单显示「消息区间视图」入口
        quickReplyOptimize: false, // 优化原生 Quick Reply（单排横滑 / 按住拖拽平移 / 隐藏滚动条 / 集合分割线）
        scrollToTop: { // 消息导航条配置（替代原生滚动条）
            enabled: false,
            smoothScroll: true,
            showPerMessageButtons: false,
        },
        sendHijack: { // 发送键劫持：点击发送键/回车不直接发送，改为执行指定 Quick Reply
            enabled: false,
            set: '',
            label: '',
        },
        worldBookBinding: { // 世界书条目·绑定当前聊天
            enabled: false,
        },
        promptBinding: { // 提示词预设条目·绑定当前聊天
            enabled: false,
        },
        promptEntryActions: { // 提示词预设条目·扩展操作（复制 / 插入空白 / 移除）
            enabled: false,
        },
        promptEntrySearch: { // 提示词预设条目·搜索定位（按名称/内容搜索 + 上一下一/下拉跳转 + 回顶/跳底）
            enabled: false,
        },
        presetSaveDiff: { // 提示词预设·保存时条目差异提示（捕获拦截保存按钮，比对条目增删改/顺序/启用，提示条显示变动条数）
            enabled: false,
        },
        presetBinding: { // 预设·绑定当前聊天：按打开的聊天切换 ST 当前预设（与 async 无关）
            enabled: false,
            defaultPreset: '', // 未绑定聊天的回退预设（最近一次用户手动切换的预设；init 时空则记录当前值）
        },
        chatReader: false, // 图文阅读器（Cc 菜单入口 / 独立按钮）
        memo: { // 便利便签（右下角悬浮球：本次聊天 / 全局两份纯文本草稿，见 features/memo）
            enabled: false,
        },
        smartFold: { // 模块卡片「空白点击智能折叠」公共运行时（模板内不再需要折叠脚本）
            enabled: true,
            includeOtherDetails: false, // 是否同时接管正文内其它未标记的 <details>（仅主文档）
        },
        tabGroup: { // 模块卡片页签公共运行时（模板只保留 data-cc-tabs 标记，不再自带页签脚本）
            enabled: true,
        },
        apiManager: { // API 连接管理：多套「自定义端点 URL + 对应密钥」一键填入 ST（见 features/api-manager）
            enabled: false,
            profiles: [], // [{ id, name, apiurl, secretId }]，secretId 指向 api_key_custom 下某条 secret
            selectedProfileId: '', // 上次选中的配置 id，刷新后自动恢复显示
        },
        externalChatStorage: { // 聊天 ccore 外置分体存储
            defaultForNewChats: false, // 仅对尚未存在内联 ccore 数据的新聊天生效，绝不自动改写老聊天
        },
    },
    module: { // 前端模块域合集（模块存储 / UI 呈现 / 元数据）
        asyncModule: {
            enabled: false, // 异步模块存储（需服务器插件）
            // ⚠️ 其余异步配置已迁移到 module_config.asyncConfig（2026-08-17/18）：
            // generationMode/useIndependentApi/rawSystemPrompt/rawUserPromptTemplate/showDebug/
            // pushUserMessageAsLast/askPromptBeforeGenerate/autoGenerateOnMessageEnd/snapshotInterval/promptGroups/customApi
        },
        buttonType: "embedded", // 按钮类型，默认嵌入按钮
        autoInject: false, // 自动注入开关，默认关闭
        includeHiddenMessages: { // 提取模块时是否包含隐藏楼层（is_system），默认关闭
            enabled: false,
        },
        config: { // 导出配置时的元数据（非功能开关）
            author: "", // 模块配置作者，默认空字符串
            version: "", // 模块配置版本，默认空字符串
        },
    },
};

export const CONTINUITY_CORE_IDENTIFIER = "[CCore]";

// 配置在扩展设置中的键名
const MODULE_CONFIG_KEY = 'module_config';
const ASYNC_CONFIG_KEY = 'async_config';
const GENERATOR_CONFIG_KEY = 'generator_config';
const PHONE_CONFIG_KEY = 'phone_config';
const CHARACTER_BINDING_KEY = 'character_bindings';
const NAI_PRESET_CONFIG_KEY = 'nai_preset_config';

// 开发用保存开关（仅开发/重构时使用，不保存到配置）
const ENABLE_DEV_SAVE_GUARD = true; // true=允许保存，false=禁止保存

// 外部聊天作用域覆盖（同步管线期间临时指定目标「角色 + 聊天文件」，见 withBindingScope）
let bindingScopeOverride = null;

class ConfigManager {
    constructor() {
        this.isLoaded = false;
        this.extensionConfig = null;
        this.isExtensionConfigLoaded = false; // 配置是否已加载
        this.moduleConfig = null; // 内存中的配置缓存
        this.isModuleConfigLoaded = false; // 配置是否已加载
        this.globalAsyncConfig = null; // 全局异步配置缓存（顶层键 async_config）
        this.isAsyncConfigLoaded = false;
        this._legacyAsyncConfig = null; // 迁移暂存：旧 module_config.asyncConfig
        this.generatorConfig = null; // 生成内容配置缓存
        this.isGeneratorConfigLoaded = false;
        this.phoneConfig = null; // 手机模式配置缓存
        this.isPhoneConfigLoaded = false;
        this.characterBindingConfig = null;
        this.isCharacterBindingConfigLoaded = false;
        this.characterBindingAutoSaveTimeout = null;
        this.naiPresetConfig = null; // 智绘姬NAI预设切换·预设数据（独立顶层键 nai_preset_config）
        this.isNaiPresetConfigLoaded = false;
        this.imageConfig = null; // 文生图配置缓存（独立顶层键 image_config）
        this.isImageConfigLoaded = false;
        this.voiceConfig = null; // 配音配置缓存（独立顶层键 voice_config）
        this.isVoiceConfigLoaded = false;
        this.chatToolsConfig = null; // 聊天/阅读工具配置缓存（独立顶层键 chat_tools）
        this.isChatToolsConfigLoaded = false;
        this.autoSaveTimeout = null; // 自动保存的超时ID
        this.autoSaveDelay = 1000; // 自动保存延迟（毫秒）
        this.generatorAutoSaveTimeout = null; // 生成内容配置自动保存的超时ID
        this.phoneAutoSaveTimeout = null; // 手机模式配置自动保存的超时ID
        this._batchSaveDepth = 0;
        this._batchSavePending = false;
        // 事件监听系统
        this.loadCallbacks = []; // 存储加载完成时的回调函数
        this.loadCallbacksExecuted = false; // 标记回调是否已执行
    }

    MODULE_TITLE_LEFT = "## "
    MODULE_TITLE_RIGHT = "";

    _commitSettingsSave() {
        if (this._batchSaveDepth > 0) {
            this._batchSavePending = true;
            return;
        }
        saveSettings();
    }

    withBatchedSave(fn) {
        this._batchSaveDepth += 1;
        try {
            return fn();
        } finally {
            this._batchSaveDepth = Math.max(0, this._batchSaveDepth - 1);
            if (this._batchSaveDepth === 0 && this._batchSavePending) {
                this._batchSavePending = false;
                saveSettings();
            }
        }
    }

    /**
     * 从旧版顶级 key 迁移 → stFeatureEnhance（一次迁移后旧 key 删除，不再落盘）
     * @param {Object} stored 来源配置对象（load 时为存储快照，set 时为入参）
     * @returns {Object} 迁移后的新对象（浅拷贝，不修改入参）
     */
    _migrateFeatureEnhance(stored) {
        const clone = { ...stored };
        const fe = clone.stFeatureEnhance || {};
        let migrated = false;

        // 兼容旧提交落盘的大写键 STFeatureEnhance → 小写 stFeatureEnhance（仅一次，迁移后删除）
        if (clone.STFeatureEnhance !== undefined) {
            Object.assign(fe, clone.STFeatureEnhance);
            delete clone.STFeatureEnhance;
            migrated = true;
        }

        // 旧版顶级 key → stFeatureEnhance 子键（改名映射）
        const OLD_MAP = [
            ['enableMessageRangeView', 'messageRangeView'],
            ['quickReplyOptimize', 'quickReplyOptimize'],
            ['scrollToTop', 'scrollToTop'],
            ['sendHijack', 'sendHijack'],
            ['worldBookBinding', 'worldBookBinding'],
            ['promptBinding', 'promptBinding'],
            ['promptEntryActions', 'promptEntryActions'],
        ];
        for (const [oldKey, newKey] of OLD_MAP) {
            if (clone[oldKey] !== undefined) {
                // 仅当目标不存在时写入（新格式优先）
                if (!(newKey in fe)) {
                    fe[newKey] = clone[oldKey];
                }
                delete clone[oldKey];
                migrated = true;
            }
        }

        if (migrated) {
            clone.stFeatureEnhance = fe;
        }
        return clone;
    }

    /**
     * 从旧版顶级 key 迁移 → server / debug / module（一次迁移后旧 key 删除，不再落盘）
     * 旧顶级键：backendUrl / debugLogs / autoInject / buttonType / moduleConfigAuthor / moduleConfigVersion / asyncModule
     * @param {Object} stored 来源配置对象（load 时为存储快照，set 时为入参）
     * @returns {Object} 迁移后的新对象（浅拷贝，不修改入参）
     */
    _migrateModuleDomain(stored) {
        // 迁移函数必须直读 clone.server/debug/module（不能走 getXxxConfig getter），
        // 因为 getter 本身就是基于迁移/补全后的 this.extensionConfig 实现的，此处是数据源，反向调用无意义。
        const clone = { ...stored };
        const server = clone.server || {};
        const debug = clone.debug || {};
        const module = clone.module || {};
        // 旧位置 extension_config.module.macroInject 已废弃（搬到 module_config.inject），这里直接清掉
        if (module.macroInject !== undefined) {
            delete module.macroInject;
            migrated = true;
        }
        let migrated = false;

        // backendUrl → server.url
        if (clone.backendUrl !== undefined) {
            if (server.url === undefined) server.url = clone.backendUrl;
            delete clone.backendUrl;
            migrated = true;
        }
        // debugLogs → debug.global
        if (clone.debugLogs !== undefined) {
            if (debug.global === undefined) debug.global = clone.debugLogs;
            delete clone.debugLogs;
            migrated = true;
        }
        // autoInject → module.autoInject
        if (clone.autoInject !== undefined) {
            if (module.autoInject === undefined) module.autoInject = clone.autoInject;
            delete clone.autoInject;
            migrated = true;
        }
        // buttonType → module.buttonType
        if (clone.buttonType !== undefined) {
            if (module.buttonType === undefined) module.buttonType = clone.buttonType;
            delete clone.buttonType;
            migrated = true;
        }
        const moduleConfig = module.config || {};
        // moduleConfigAuthor（旧顶级键）→ module.config.author
        if (clone.moduleConfigAuthor !== undefined) {
            if (moduleConfig.author === undefined) moduleConfig.author = clone.moduleConfigAuthor;
            delete clone.moduleConfigAuthor;
            migrated = true;
        }
        // moduleConfigVersion（旧顶级键）→ module.config.version
        if (clone.moduleConfigVersion !== undefined) {
            if (moduleConfig.version === undefined) moduleConfig.version = clone.moduleConfigVersion;
            delete clone.moduleConfigVersion;
            migrated = true;
        }
        // 已落盘的旧结构 module.author / module.version → module.config
        if (module.author !== undefined) {
            if (moduleConfig.author === undefined) moduleConfig.author = module.author;
            delete module.author;
            migrated = true;
        }
        if (module.version !== undefined) {
            if (moduleConfig.version === undefined) moduleConfig.version = module.version;
            delete module.version;
            migrated = true;
        }
        if (module.config === undefined) module.config = moduleConfig;
        // asyncModule → module.asyncModule（整体搬移，内部结构不变）
        if (clone.asyncModule !== undefined) {
            if (module.asyncModule === undefined) module.asyncModule = clone.asyncModule;
            delete clone.asyncModule;
            migrated = true;
        }

        if (migrated) {
            clone.server = server;
            clone.debug = debug;
            clone.module = module;
        }
        return clone;
    }

    /**
     * 加载模块配置到内存缓存
     */
    loadModuleConfig() {
        try {
            debugLog(`开始加载模块配置，扩展名称: ${extensionName}, 配置键名: ${MODULE_CONFIG_KEY}`);

            // 从扩展设置加载配置
            if (extension_settings[extensionName] && extension_settings[extensionName][MODULE_CONFIG_KEY]) {
                this.moduleConfig = extension_settings[extensionName][MODULE_CONFIG_KEY];
                // 加载时规范化 globalSettings 的四个提示词字段（旧字符串 → 三态×前后置/tag结构，迁移到 sync.pre）
                // tag 缺省按宏默认填充（module_generate_rule 等），保持既有包裹行为
                const gs = this.moduleConfig?.globalSettings;
                if (gs) {
                    const tristateDefaults = {
                        prompt: 'module_generate_rule',
                        orderPrompt: 'module_output_rule',
                        usagePrompt: 'module_data_usage_guide',
                        moduleDataPrompt: 'module_data',
                    };
                    for (const key of Object.keys(tristateDefaults)) {
                        gs[key] = normalizeTristatePrompt(gs[key], tristateDefaults[key]);
                    }
                }
                if (Array.isArray(this.moduleConfig?.modules)) {
                    const idRes = ensureModuleIds(this.moduleConfig.modules);
                    if (idRes.changed && ENABLE_DEV_SAVE_GUARD) {
                        this.scheduleAutoSave();
                    }
                }
                this.isModuleConfigLoaded = true;
                // asyncConfig 迁移（分两次）：
                //  ① 模块配置无 asyncConfig 键（最旧版本）→ 从旧 extension_config.module.asyncModule 整体搬（含 customApi）
                if (this.moduleConfig.asyncConfig === undefined) {
                    const migrated = this._migrateLegacyAsyncToAsyncConfig();
                    if (migrated) {
                        debugLog('旧 asyncModule 配置已迁移到 module_config.asyncConfig');
                    }
                }
                // ② asyncConfig 已存在但缺 customApi（8-17 首次迁移后、8-18 customApi 并入前生成的）→ 补充迁移 customApi
                if (this.moduleConfig.asyncConfig && this.moduleConfig.asyncConfig.customApi === undefined) {
                    const legacyApi = extension_settings[extensionName]?.[EXTENSION_CONFIG_KEY]?.module?.asyncModule?.customApi;
                    if (legacyApi && typeof legacyApi === 'object' && Object.keys(legacyApi).length > 0) {
                        this.moduleConfig.asyncConfig.customApi = legacyApi;
                        this.moduleConfig.asyncConfig = normalizeAsyncConfig(this.moduleConfig.asyncConfig);
                        // 清除旧 asyncModule.customApi
                        const oldModule = extension_settings[extensionName]?.[EXTENSION_CONFIG_KEY]?.module;
                        if (oldModule?.asyncModule?.customApi !== undefined) {
                            delete oldModule.asyncModule.customApi;
                        }
                        extension_settings[extensionName][MODULE_CONFIG_KEY] = this.moduleConfig;
                        saveSettings();
                        debugLog('补充迁移：旧 asyncModule.customApi 已并入 asyncConfig.customApi');
                    }
                }
                // 旧 module_config.asyncConfig → 顶层 async_config：先暂存，由 loadGlobalAsyncConfig 落盘
                if (this.moduleConfig.asyncConfig !== undefined) {
                    try {
                        this._legacyAsyncConfig = JSON.parse(JSON.stringify(this.moduleConfig.asyncConfig));
                    } catch {
                        this._legacyAsyncConfig = { ...this.moduleConfig.asyncConfig };
                    }
                }
                // 模块异步开关：旧 extension_config.module.asyncModule.enabled → module_config.async.enabled
                if (this.moduleConfig.async === undefined) {
                    const legacyEnabled = extension_settings[extensionName]?.[EXTENSION_CONFIG_KEY]?.module?.asyncModule?.enabled;
                    this.moduleConfig.async = normalizeModuleAsync({ enabled: legacyEnabled === true });
                }
                // 宏注入方式：inject 键是后加的，缺键即「老配置」——那时行为是世界书宏，
                // 因此老配置补成 macro（不做世界书摘除）；全新安装走下面的默认分支 → extension。
                if (this.moduleConfig.inject === undefined) {
                    this.moduleConfig.inject = normalizeMacroInject({ injectMode: 'macro' });
                    debugLog('老配置缺少 inject 键，注入方式补为世界书宏（macro）');
                }
                // 加载时整体规范化（就地，幂等：每次保存已 normalize 过）：
                // 补齐新增字段默认值（summaryMode/keepFull 等），旧配置缺失的字段不再以 undefined 出现，
                // 否则 ChangesSummary 对新增字段会显示 "N/A → 值"（旧值 undefined）。
                // ⚠️ 必须在 asyncConfig 迁移之后执行，否则 normalizeAsyncConfig 会填充默认值，
                //    导致上方「asyncConfig === undefined / 缺 customApi」的迁移判定失效。
                // ⚠️ 用 Object.assign 就地替换而非直接赋值，保持 this.moduleConfig 与
                //    extension_settings[KEY] 为同一引用（赋值新对象会造成两者脱节）。
                Object.assign(this.moduleConfig, normalizeConfig(this.moduleConfig));
                delete this.moduleConfig.asyncConfig;
                debugLog('模块配置已从扩展设置加载到内存缓存:', this.moduleConfig);
                return;
            }

            // 如果没有配置，使用默认配置
            this.moduleConfig = { ...DEFAULT_CONFIG_VALUES };
            this.isModuleConfigLoaded = true;
            debugLog('使用默认配置初始化内存缓存');
        } catch (error) {
            errorLog('加载模块配置失败:', error);
            // 加载失败时使用默认配置
            this.moduleConfig = { ...DEFAULT_CONFIG_VALUES };
            this.isModuleConfigLoaded = true;
        }
    }

    /**
     * 加载全局异步配置（顶层键 async_config）。
     * 首次加载时把旧 module_config.asyncConfig 迁移到顶层，并清理旧 asyncModule.enabled。
     */
    loadGlobalAsyncConfig() {
        try {
            extension_settings[extensionName] = extension_settings[extensionName] || {};
            const stored = extension_settings[extensionName]?.[ASYNC_CONFIG_KEY];
            if (stored !== undefined && stored !== null) {
                this.globalAsyncConfig = normalizeAsyncConfig(stored);
                this.isAsyncConfigLoaded = true;
                debugLog('全局异步配置已从扩展设置加载到内存缓存:', this.globalAsyncConfig);
                return;
            }

            // 迁移：旧 module_config.asyncConfig → 顶层 async_config
            this.globalAsyncConfig = normalizeAsyncConfig(this._legacyAsyncConfig);
            this._legacyAsyncConfig = null;
            extension_settings[extensionName][ASYNC_CONFIG_KEY] = this.globalAsyncConfig;

            if (this.moduleConfig?.asyncConfig !== undefined) {
                delete this.moduleConfig.asyncConfig;
                extension_settings[extensionName][MODULE_CONFIG_KEY] = this.moduleConfig;
            }
            // 清理旧 extension_config.module.asyncModule.enabled（已迁入 module_config.async.enabled）
            const extModule = extension_settings[extensionName]?.[EXTENSION_CONFIG_KEY]?.module;
            if (extModule?.asyncModule && extModule.asyncModule.enabled !== undefined) {
                delete extModule.asyncModule.enabled;
                if (this.extensionConfig?.module?.asyncModule) {
                    delete this.extensionConfig.module.asyncModule.enabled;
                }
            }

            saveSettings();
            this.isAsyncConfigLoaded = true;
            debugLog('异步配置已迁移到顶层 async_config');
        } catch (error) {
            errorLog('加载全局异步配置失败:', error);
            this.globalAsyncConfig = defaultAsyncConfig();
            this.isAsyncConfigLoaded = true;
        }
    }

    /**
     * 迁移旧 asyncModule 配置（extension_config.module.asyncModule）→ module_config.asyncConfig。
     * 迁移字段：除 enabled 外的全部字段（2026-08-17 用户拍板；2026-08-18 customApi 一并迁入）。
     * 迁移后旧 asyncModule 仅保留 enabled。
     * @returns {boolean} 是否发生迁移
     */
    _migrateLegacyAsyncToAsyncConfig() {
        try {
            const legacy = extension_settings[extensionName]?.[EXTENSION_CONFIG_KEY]?.module?.asyncModule;
            if (!legacy || typeof legacy !== 'object') return false;

            const MOVE_KEYS = [
                'snapshotInterval', 'generationMode', 'useIndependentApi',
                'rawSystemPrompt', 'rawUserPromptTemplate', 'pipelineModifier',
                'showDebug', 'pushUserMessageAsLast', 'fallbackPromptRole',
                'askPromptBeforeGenerate', 'autoGenerateOnMessageEnd', 'customApi',
            ];
            const migrated = {};
            let any = false;
            for (const k of MOVE_KEYS) {
                if (legacy[k] !== undefined) {
                    migrated[k] = legacy[k];
                    any = true;
                }
            }
            if (!any) return false;

            this.moduleConfig.asyncConfig = normalizeAsyncConfig({ ...migrated });

            // 清理旧 asyncModule（仅保留 enabled/customApi）
            const oldModule = extension_settings[extensionName][EXTENSION_CONFIG_KEY].module;
            if (oldModule?.asyncModule) {
                for (const k of MOVE_KEYS) {
                    delete oldModule.asyncModule[k];
                }
            }
            // 落盘 module_config + extension_config
            extension_settings[extensionName][MODULE_CONFIG_KEY] = this.moduleConfig;
            saveSettings();
            return true;
        } catch (error) {
            errorLog('迁移旧 asyncModule 到 asyncConfig 失败:', error);
            return false;
        }
    }

    /**
     * 加载扩展配置到内存缓存
     */
    loadExtensionConfig() {
        try {
            debugLog(`开始加载扩展配置，扩展名称: ${extensionName}, 配置键名: ${EXTENSION_CONFIG_KEY}`);

            // 从扩展设置加载配置
            if (extension_settings[extensionName] && extension_settings[extensionName][EXTENSION_CONFIG_KEY]) {
                const stored = extension_settings[extensionName][EXTENSION_CONFIG_KEY];
                // 迁移旧版顶级功能增强键 → stFeatureEnhance
                const migratedFe = this._migrateFeatureEnhance(stored);
                // 迁移旧版顶级模块域键 → server / debug / module
                const migrated = this._migrateModuleDomain(migratedFe);
                this.extensionConfig = {
                    ...DEFAULT_EXTENSION_CONFIG,
                    ...migrated,
                    server: {
                        ...DEFAULT_EXTENSION_CONFIG.server,
                        ...(migrated.server || {}),
                    },
                    debug: {
                        ...DEFAULT_EXTENSION_CONFIG.debug,
                        ...(migrated.debug || {}),
                    },
                    module: {
                        ...DEFAULT_EXTENSION_CONFIG.module,
                        ...(migrated.module || {}),
                        config: {
                            ...DEFAULT_EXTENSION_CONFIG.module.config,
                            ...(migrated.module?.config || {}),
                        },
                        asyncModule: {
                            ...DEFAULT_EXTENSION_CONFIG.module.asyncModule,
                            ...(migrated.module?.asyncModule || {}),
                        },
                    },
                    stFeatureEnhance: {
                        ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance,
                        ...(migrated.stFeatureEnhance || {}),
                        scrollToTop: {
                            ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.scrollToTop,
                            ...(migrated.stFeatureEnhance?.scrollToTop || {}),
                        },
                        sendHijack: {
                            ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.sendHijack,
                            ...(migrated.stFeatureEnhance?.sendHijack || {}),
                        },
                        worldBookBinding: {
                            ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.worldBookBinding,
                            ...(migrated.stFeatureEnhance?.worldBookBinding || {}),
                        },
                        promptBinding: {
                            ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.promptBinding,
                            ...(migrated.stFeatureEnhance?.promptBinding || {}),
                        },
                        promptEntryActions: {
                            ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.promptEntryActions,
                            ...(migrated.stFeatureEnhance?.promptEntryActions || {}),
                        },
                        promptEntrySearch: {
                            ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.promptEntrySearch,
                            ...(migrated.stFeatureEnhance?.promptEntrySearch || {}),
                        },
                        memo: {
                            ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.memo,
                            ...(migrated.stFeatureEnhance?.memo || {}),
                        },
                        smartFold: {
                            ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.smartFold,
                            ...(migrated.stFeatureEnhance?.smartFold || {}),
                        },
                        tabGroup: {
                            ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.tabGroup,
                            ...(migrated.stFeatureEnhance?.tabGroup || {}),
                        },
                        externalChatStorage: {
                            ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.externalChatStorage,
                            ...(migrated.stFeatureEnhance?.externalChatStorage || {}),
                        },
                    },
                };
                // 检查是否需要将迁移后的新结构写回落盘
                const hasOldKeys = stored.backendUrl !== undefined || stored.debugLogs !== undefined ||
                    stored.moduleConfigAuthor !== undefined || stored.moduleConfigVersion !== undefined ||
                    stored.asyncModule !== undefined || stored.autoInject !== undefined || stored.buttonType !== undefined ||
                    stored.STFeatureEnhance !== undefined || stored.enableMessageRangeView !== undefined ||
                    stored.quickReplyOptimize !== undefined || stored.scrollToTop !== undefined ||
                    stored.sendHijack !== undefined || stored.worldBookBinding !== undefined ||
                    stored.promptBinding !== undefined || stored.promptEntryActions !== undefined;
                if (hasOldKeys) {
                    extension_settings[extensionName][EXTENSION_CONFIG_KEY] = this.extensionConfig;
                    saveSettings();
                    infoLog('扩展配置已从旧结构迁移并保存落盘');
                }
                this.isExtensionConfigLoaded = true;
                debugLog('扩展配置已从扩展设置加载到内存缓存:', this.extensionConfig);
                return;
            }

            // 如果没有配置，使用默认配置
            this.extensionConfig = { ...DEFAULT_EXTENSION_CONFIG };
            this.isExtensionConfigLoaded = true;
            debugLog('使用默认扩展配置初始化内存缓存');
        } catch (error) {
            errorLog('加载扩展配置失败:', error);
            // 加载失败时使用默认配置
            this.extensionConfig = { ...DEFAULT_EXTENSION_CONFIG };
            this.isExtensionConfigLoaded = true;
        }
    }

    /**
     * 加载生成内容配置到内存缓存
     */
    loadGeneratorConfig() {
        try {
            debugLog(`开始加载生成内容配置，配置键名: ${GENERATOR_CONFIG_KEY}`);

            if (extension_settings[extensionName] && extension_settings[extensionName][GENERATOR_CONFIG_KEY]) {
                const raw = extension_settings[extensionName][GENERATOR_CONFIG_KEY];
                // 旧版 generator.presetName → generator.async.presetName（normalize 内完成），检测到旧字段则落盘
                // 另外：提示词条目缺 id 时 normalize 会现场补，必须立即落盘，否则下次加载又换一批新 id
                const needMigration = Array.isArray(raw?.generators)
                    && raw.generators.some(g => g && (
                        g.presetName !== undefined
                        || (Array.isArray(g.prompts) && g.prompts.some(p => !p || typeof p.id !== 'string' || !p.id))
                    ));
                this.generatorConfig = normalizeGeneratorConfig(raw);
                this.isGeneratorConfigLoaded = true;
                if (needMigration) {
                    extension_settings[extensionName][GENERATOR_CONFIG_KEY] = this.generatorConfig;
                    saveSettings();
                    debugLog('生成内容配置已迁移并落盘（presetName / 提示词 id）');
                }
                debugLog('生成内容配置已从扩展设置加载到内存缓存:', this.generatorConfig);
                return;
            }

            this.generatorConfig = { ...DEFAULT_GENERATOR_CONFIG_VALUES };
            this.isGeneratorConfigLoaded = true;
            debugLog('使用默认生成内容配置初始化内存缓存');
        } catch (error) {
            errorLog('加载生成内容配置失败:', error);
            this.generatorConfig = { ...DEFAULT_GENERATOR_CONFIG_VALUES };
            this.isGeneratorConfigLoaded = true;
        }
    }

    /**
     * 加载手机模式配置到内存缓存
     */
    loadPhoneConfig() {
        try {
            debugLog(`开始加载手机模式配置，配置键名: ${PHONE_CONFIG_KEY}`);

            if (extension_settings[extensionName] && extension_settings[extensionName][PHONE_CONFIG_KEY]) {
                this.phoneConfig = extension_settings[extensionName][PHONE_CONFIG_KEY];
                this.isPhoneConfigLoaded = true;
                debugLog('手机模式配置已从扩展设置加载到内存缓存:', this.phoneConfig);
                return;
            }

            this.phoneConfig = { ...DEFAULT_PHONE_CONFIG_VALUES };
            this.isPhoneConfigLoaded = true;
            debugLog('使用默认手机模式配置初始化内存缓存');
        } catch (error) {
            errorLog('加载手机模式配置失败:', error);
            this.phoneConfig = { ...DEFAULT_PHONE_CONFIG_VALUES };
            this.isPhoneConfigLoaded = true;
        }
    }

    /**
     * 加载所有配置到内存缓存
     */
    load() {
        this.loadExtensionConfig();
        this.loadModuleConfig();
        this.loadGlobalAsyncConfig();
        this.loadGeneratorConfig();
        this.loadPhoneConfig();
        this.loadCharacterBindingConfig();
        this.loadChatToolsConfig();
        this.loadNaiPresetConfig();
        this.loadImageConfig();
        this.loadVoiceConfig();
        this.isLoaded = true;

        // 执行所有注册的加载完成回调
        this.executeLoadCallbacks();

        infoLog("♥️ Continuity Core 配置已加载");
    }

    isExtensionEnabled() {
        if (!this.isExtensionConfigLoaded) {
            this.loadExtensionConfig();
        }
        return this.extensionConfig.enabled;
    }

    /**
     * 判断「模块系统」总开关是否开启（需插件总开关 + module_config.enabled 同时为真）
     * @returns {boolean}
     */
    isModulesEnabled() {
        if (!this.isExtensionEnabled()) return false;
        return this.getModuleConfig()?.enabled !== false;
    }

    /**
     * 设置「模块系统」总开关（写 module_config.enabled 并排期保存）
     * @param {boolean} enabled
     */
    setModulesEnabled(enabled) {
        const mc = this.getModuleConfig();
        mc.enabled = Boolean(enabled);
        this.scheduleAutoSave();
    }

    /**
     * 获取扩展配置（从内存缓存）
     * @returns {Object} 扩展配置
     */
    getExtensionConfig() {
        if (!this.isExtensionConfigLoaded) {
            this.loadExtensionConfig();
        }
        return this.extensionConfig;
    }

    /**
     * 获取 ST 功能增强子配置（读路径统一入口，懒加载安全）
     * @returns {Object} stFeatureEnhance 子配置对象
     */
    getStFeatureEnhanceConfig() {
        if (!this.isExtensionConfigLoaded) {
            this.loadExtensionConfig();
        }
        return this.extensionConfig?.stFeatureEnhance || DEFAULT_EXTENSION_CONFIG.stFeatureEnhance;
    }

    /**
     * 判断图文阅读器入口是否显示：
     * 开关 stFeatureEnhance.chatReader 打开，或至少启用了一个生成内容（番外）。
     * @returns {boolean}
     */
    isChatReaderEnabled() {
        if (this.getStFeatureEnhanceConfig()?.chatReader === true) return true;
        // 生成内容（番外）也是阅读器的一部分，有启用的 generator 就提供入口
        return this.getGenerators().length > 0;
    }

    /**
     * 判断便利便签是否开启（读 stFeatureEnhance.memo.enabled，默认关闭）
     * @returns {boolean}
     */
    isMemoEnabled() {
        return this.getStFeatureEnhanceConfig()?.memo?.enabled === true;
    }

    /**
     * 判断模块卡片「空白点击智能折叠」是否开启（读 stFeatureEnhance.smartFold.enabled，默认开启）
     * @returns {boolean}
     */
    isSmartFoldEnabled() {
        return this.getStFeatureEnhanceConfig()?.smartFold?.enabled !== false;
    }

    /**
     * 智能折叠是否同时接管正文内其它未标记的 <details>（默认关闭，只影响注入的模块样式）
     * @returns {boolean}
     */
    isSmartFoldOtherDetailsEnabled() {
        return this.getStFeatureEnhanceConfig()?.smartFold?.includeOtherDetails === true;
    }

    /**
     * 模块卡片页签运行时是否开启（读 stFeatureEnhance.tabGroup.enabled，默认开启）
     * @returns {boolean}
     */
    isTabGroupEnabled() {
        return this.getStFeatureEnhanceConfig()?.tabGroup?.enabled !== false;
    }

    /**
     * 判断「API 连接管理」是否开启（读 stFeatureEnhance.apiManager.enabled）
     * @returns {boolean}
     */
    isApiManagerEnabled() {
        return this.getStFeatureEnhanceConfig()?.apiManager?.enabled === true;
    }

    /**
     * 判断「新聊天默认使用外置分体存储」是否开启（读 stFeatureEnhance.externalChatStorage.defaultForNewChats）
     * @returns {boolean}
     */
    isExternalStorageDefaultForNewChats() {
        return this.getStFeatureEnhanceConfig()?.externalChatStorage?.defaultForNewChats === true;
    }

    /**
     * 设置「新聊天默认使用外置分体存储」开关并广播同步事件
     * @param {boolean} enabled
     */
    setExternalStorageDefaultForNewChats(enabled) {
        const nextVal = Boolean(enabled);
        const extCfg = this.getExtensionConfig();
        extCfg.stFeatureEnhance ||= {};
        extCfg.stFeatureEnhance.externalChatStorage = {
            ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.externalChatStorage,
            ...(extCfg.stFeatureEnhance.externalChatStorage || {}),
            defaultForNewChats: nextVal,
        };
        this.setExtensionConfig(extCfg);
        try {
            window.dispatchEvent(new CustomEvent('ccore:external-storage-setting-changed', {
                detail: { defaultForNewChats: nextVal },
            }));
        } catch { /* 忽略 */ }
    }

    /**
     * 获取「智绘姬NAI预设切换」完整配置（读路径统一入口）
     * 独立顶层键 nai_preset_config = { enabled, metadata, presets }（开关与数据同处一键）。
     * @returns {Object} naiPreset 配置
     */
    getNaiPresetSwitcherConfig() {
        if (!this.isNaiPresetConfigLoaded) {
            this.loadNaiPresetConfig();
        }
        return this.naiPresetConfig || { ...DEFAULT_NAI_PRESET_CONFIG };
    }

    /**
     * 判断「智绘姬NAI预设切换」是否开启（读 nai_preset_config.enabled）
     * @returns {boolean}
     */
    isNaiPresetSwitcherEnabled() {
        return this.getNaiPresetSwitcherConfig().enabled === true;
    }

    /**
     * 判断当前页面是否已加载智绘姬（st-chatu8）扩展
     * @returns {boolean}
     */
    isChatu8Present() {
        try {
            if (typeof document !== 'undefined') {
                if (document.getElementById('st-chatu8-settings') || document.getElementById('st-chatu8-fab')) {
                    return true;
                }
            }
            return false;
        } catch {
            return false;
        }
    }

    /**
     * 判断大 Cc 菜单「文生图工作台」入口是否应显示：
     * 需插件总开关开启，且满足以下任一条件：
     * 1. 开启「智绘姬 → 文生图工作台」增强开关且当前存在智绘姬扩展；
     * 2. 开启「生成任务 → 配图」（image_config.enabled）。
     * @returns {boolean}
     */
    isImageStudioAvailable() {
        if (!this.isExtensionEnabled()) return false;
        if (this.isImageGenerationEnabled()) return true;
        if (this.isVoiceEnabled()) return true;
        return this.isNaiPresetSwitcherEnabled() && this.isChatu8Present();
    }

    /**
     * 判断「智绘姬文生图工作台启动器」是否开启
     * （读 nai_preset_config.chatu8Launcher.enabled；仅门控发送栏按钮注入）
     * @returns {boolean}
     */
    isChatu8LauncherEnabled() {
        return this.getNaiPresetSwitcherConfig()?.chatu8Launcher?.enabled === true;
    }

    /**
     * 获取预设数组（读路径，走独立顶层键 nai_preset_config）
     * @returns {Array} presets
     */
    getNaiPresets() {
        if (!this.isNaiPresetConfigLoaded) {
            this.loadNaiPresetConfig();
        }
        return this.naiPresetConfig?.presets || [];
    }

    /**
     * 写入并落盘预设数组（独立顶层键 nai_preset_config；保留当前 enabled 开关）
     * @param {Array} presets
     */
    setNaiPresets(presets) {        if (!ENABLE_DEV_SAVE_GUARD) return;
        const current = this.getNaiPresetSwitcherConfig();
        // 落盘前经模板归一化，保证字段完整、类型正确（enabled / chatu8Launcher / imageFavorites / chatScan 沿用当前值，避免被重置）
        const normalized = normalizeNaiPresetConfig({
            enabled: current.enabled,
            chatu8Launcher: current.chatu8Launcher,
            presets: Array.isArray(presets) ? presets : [],
            imageFavorites: current.imageFavorites,
            chatScan: current.chatScan,
        });
        this.naiPresetConfig = normalized;
        this.saveNaiPresetConfigNow();
    }

    /**
     * 获取独立标签库（读路径，走独立顶层键 nai_preset_config）
     * @returns {Array<{name:string, createdAt:number}>} tags
     */
    getNaiTags() {
        if (!this.isNaiPresetConfigLoaded) {
            this.loadNaiPresetConfig();
        }
        return this.naiPresetConfig?.tags || [];
    }

    /**
     * 写入并落盘独立标签库（独立顶层键 nai_preset_config；保留当前 enabled / presets）
     * @param {Array<{name:string, createdAt?:number}>} tags
     */
    setNaiTags(tags) {
        if (!ENABLE_DEV_SAVE_GUARD) return;
        const current = this.getNaiPresetSwitcherConfig();
        const normalized = normalizeNaiPresetConfig({
            enabled: current.enabled,
            chatu8Launcher: current.chatu8Launcher,
            presets: current.presets || [],
            tags: Array.isArray(tags) ? tags : [],
            imageFavorites: current.imageFavorites,
            chatScan: current.chatScan,
        });
        this.naiPresetConfig = normalized;
        this.saveNaiPresetConfigNow();
    }

    /**
     * 写入并落盘完整预设配置（含 enabled 开关，独立顶层键 nai_preset_config）
     * @param {Object} config { enabled, metadata?, presets? }
     */
    setNaiPresetSwitcherConfig(config) {
        if (!ENABLE_DEV_SAVE_GUARD) return;
        this.naiPresetConfig = normalizeNaiPresetConfig(config || {});
        this.saveNaiPresetConfigNow();
    }

    /**
     * 获取图片收藏配置（读路径，走独立顶层键 nai_preset_config.imageFavorites）
     * @returns {{tags:Array, items:Array}} imageFavorites
     */
    getNaiImageFavorites() {
        if (!this.isNaiPresetConfigLoaded) {
            this.loadNaiPresetConfig();
        }
        return this.naiPresetConfig?.imageFavorites || { tags: [], items: [] };
    }

    /**
     * 写入并落盘图片收藏（独立顶层键 nai_preset_config；保留 enabled / presets / tags）
     * @param {{tags?:Array, items?:Array}} imageFavorites { tags:[{name,createdAt}], items:[{key,cat,path,tags,createdAt,updatedAt}] }
     */
    setNaiImageFavorites(imageFavorites) {
        if (!ENABLE_DEV_SAVE_GUARD) return;
        const current = this.getNaiPresetSwitcherConfig();
        const normalized = normalizeNaiPresetConfig({
            enabled: current.enabled,
            chatu8Launcher: current.chatu8Launcher,
            presets: current.presets || [],
            tags: current.tags || [],
            imageFavorites: imageFavorites || {},
            chatScan: current.chatScan,
        });
        this.naiPresetConfig = normalized;
        this.saveNaiPresetConfigNow();
    }

    /**
     * 获取全部聊天扫描结果（读路径，走独立顶层键 nai_preset_config.chatScan）
     * @returns {{characters: Object<characterName, {chats: Object<chatId, {name, scannedAt, map}>}>}} chatScan
     */
    getNaiChatScan() {
        if (!this.isNaiPresetConfigLoaded) {
            this.loadNaiPresetConfig();
        }
        return this.naiPresetConfig?.chatScan || { characters: {} };
    }

    /**
     * 合并写入单个聊天的扫描结果（独立顶层键 nai_preset_config.chatScan；保留其他字段与其他角色/聊天）。
     * chatScan 为单聊天记录：{characterName, chatId, name?, scannedAt, map}——同角色+同 chatId 覆盖，否则追加。
     * @param {{characterName:string, chatId:string, name?:string, scannedAt:number, map:Array}} chatScan
     */
    setNaiChatScan(chatScan) {
        if (!ENABLE_DEV_SAVE_GUARD) return;
        const current = this.getNaiPresetSwitcherConfig();
        const existing = this.getNaiChatScan();
        const characters = (existing && existing.characters && typeof existing.characters === 'object') ? existing.characters : {};
        const characterName = String(chatScan.characterName || '未知角色');
        const chatId = String(chatScan.chatId || '');
        if (!characterName || !chatId) return;
        if (!characters[characterName]) characters[characterName] = { chats: {} };
        characters[characterName].chats[chatId] = {
            name: String(chatScan.name || ''),
            scannedAt: typeof chatScan.scannedAt === 'number' ? chatScan.scannedAt : Date.now(),
            map: Array.isArray(chatScan.map) ? chatScan.map : [],
        };
        const normalized = normalizeNaiPresetConfig({
            enabled: current.enabled,
            chatu8Launcher: current.chatu8Launcher,
            presets: current.presets || [],
            tags: current.tags || [],
            imageFavorites: current.imageFavorites,
            chatScan: { characters },
        });
        this.naiPresetConfig = normalized;
        this.saveNaiPresetConfigNow();
    }

    /**
     * 删除单个聊天的扫描结果（聊天被删/手动清理用）。
     * @param {string} characterName
     * @param {string} chatId
     */
    deleteNaiChatScan(characterName, chatId) {
        if (!ENABLE_DEV_SAVE_GUARD) return;
        if (!characterName || !chatId) return;
        const current = this.getNaiPresetSwitcherConfig();
        const existing = this.getNaiChatScan();
        const characters = (existing && existing.characters && typeof existing.characters === 'object') ? existing.characters : {};
        if (characters[characterName] && characters[characterName].chats) {
            delete characters[characterName].chats[chatId];
            if (Object.keys(characters[characterName].chats).length === 0) {
                delete characters[characterName];
            }
        }
        const normalized = normalizeNaiPresetConfig({
            enabled: current.enabled,
            chatu8Launcher: current.chatu8Launcher,
            presets: current.presets || [],
            tags: current.tags || [],
            imageFavorites: current.imageFavorites,
            chatScan: { characters },
        });
        this.naiPresetConfig = normalized;
        this.saveNaiPresetConfigNow();
    }

    /**
     * 获取后端服务器子配置（读路径统一入口，懒加载安全）
     * @returns {Object} server 子配置对象
     */
    getServerConfig() {
        if (!this.isExtensionConfigLoaded) {
            this.loadExtensionConfig();
        }
        return this.extensionConfig?.server || DEFAULT_EXTENSION_CONFIG.server;
    }

    /**
     * 获取调试子配置（读路径统一入口，懒加载安全）
     * @returns {Object} debug 子配置对象
     */
    getDebugConfig() {
        if (!this.isExtensionConfigLoaded) {
            this.loadExtensionConfig();
        }
        return this.extensionConfig?.debug || DEFAULT_EXTENSION_CONFIG.debug;
    }

    /**
     * 是否拦截 aiCaller 发送（调试开关，默认关闭）。
     * 开启后组装提示词但不真正发送请求，返回占位响应，便于测试调试面板/保存链路。
     * @returns {boolean}
     */
    isAiSendIntercepted() {
        return this.getDebugConfig()?.interceptSend === true;
    }

    /**
     * 获取前端模块域子配置（读路径统一入口，懒加载安全）
     * @returns {Object} module 子配置对象
     */
    getModuleDomainConfig() {
        if (!this.isExtensionConfigLoaded) {
            this.loadExtensionConfig();
        }
        return this.extensionConfig?.module || DEFAULT_EXTENSION_CONFIG.module;
    }

    /**
     * 获取宏注入配置（module_config.inject，字段补全后返回）
     * @returns {{injectMode:'macro'|'extension', entries:Object}}
     */
    getMacroInjectConfig() {
        return normalizeMacroInject(this.getModuleConfig()?.inject);
    }

    /**
     * 写入宏注入配置（module_config.inject）并落盘，随后广播变更事件（promptInjector 重新同步注入）。
     * @param {Object} config 完整宏注入配置（可为局部，内部会规范化补全）
     */
    setMacroInjectConfig(config) {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，setMacroInjectConfig 阻止自动保存。');
            return;
        }
        const next = normalizeMacroInject(config);
        const mc = this.getModuleConfig();
        mc.inject = next;
        this.scheduleAutoSave();
        try {
            document.dispatchEvent(new CustomEvent('ccore-macro-inject-changed'));
        } catch (e) {
            debugLog('广播宏注入变更事件失败:', e);
        }
    }

    /**
     * 获取全局异步配置（顶层键 async_config）。
     * @returns {Object}
     */
    /**
     * 懒迁移一次：将旧版 module_config.async / image_config.async / generator.async 中
     * followGlobal=false 的覆写块集中迁移进 async_config.scopes。
     */
    _ensureAsyncScopesMigrated() {
        if (!this.globalAsyncConfig || this.globalAsyncConfig.scopesMigrated === true || this._migratingAsyncScopes) {
            return;
        }
        this._migratingAsyncScopes = true;
        try {
            const moduleAsync = this.getModuleAsyncConfig();
            const imageConfig = this.getImageConfig();
            const generators = this.getGenerators(true);
            const { config: next, migrated } = migrateLegacyScopeAsyncCore(this.globalAsyncConfig, {
                moduleAsync,
                imageConfig,
                generators,
            });
            if (migrated) {
                this.globalAsyncConfig = next;
                extension_settings[extensionName] = extension_settings[extensionName] || {};
                extension_settings[extensionName][ASYNC_CONFIG_KEY] = next;
                if (ENABLE_DEV_SAVE_GUARD) saveSettings();
                debugLog('已将旧版分域异步覆写迁移至 async_config.scopes');
            }
        } catch (err) {
            errorLog('迁移 async_config.scopes 失败:', err);
        } finally {
            this._migratingAsyncScopes = false;
        }
    }

    getGlobalAsyncConfig() {
        if (!this.isAsyncConfigLoaded) {
            this.loadGlobalAsyncConfig();
        }
        this._ensureAsyncScopesMigrated();
        return normalizeAsyncConfig(this.globalAsyncConfig);
    }

    /**
     * 写入并落盘全局异步配置（顶层键 async_config）。
     * @param {Object} config
     */
    setGlobalAsyncConfig(config) {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，setGlobalAsyncConfig 阻止自动保存。');
            return;
        }
        if (typeof config !== 'object' || config === null) return;
        this.globalAsyncConfig = normalizeAsyncConfig({ ...config, scopesMigrated: true });
        extension_settings[extensionName][ASYNC_CONFIG_KEY] = this.globalAsyncConfig;
        this._commitSettingsSave();
        debugLog('全局异步配置已更新到内存缓存');
        try {
            window.dispatchEvent(new CustomEvent('ccore-async-config-changed'));
        } catch (e) {
            debugLog('广播异步配置变更事件失败:', e);
        }
    }

    /**
     * 读取指定 scope 的按项覆写块（深拷贝）
     * @param {string} scopeName
     * @returns {{ overrides: Object }}
     */
    getScopeAsyncEntry(scopeName) {
        const key = String(scopeName || '').trim();
        if (!key) return { overrides: {} };
        const g = this.getGlobalAsyncConfig();
        const entry = g.scopes?.[key];
        return JSON.parse(JSON.stringify(normalizeScopeAsyncEntry(entry)));
    }

    /**
     * 写入单个 scope 的按项覆写块并落盘到 async_config.scopes
     * @param {string} scopeName
     * @param {Object} entry
     */
    setScopeAsyncEntry(scopeName, entry) {
        const key = String(scopeName || '').trim();
        if (!key) return;
        const g = this.getGlobalAsyncConfig();
        const nextScopes = { ...(g.scopes || {}) };
        const norm = normalizeScopeAsyncEntry(entry);
        if (Object.keys(norm.overrides).length > 0) {
            nextScopes[key] = norm;
        } else {
            delete nextScopes[key];
        }
        this.setGlobalAsyncConfig({ ...g, scopes: nextScopes });
    }

    /**
     * 获取模块域异步配置块（module_config.async，未做全局合并）。
     * @returns {Object}
     */
    getModuleAsyncConfig() {
        return normalizeModuleAsync(this.getModuleConfig()?.async);
    }

    /**
     * 写入模块域异步配置块（module_config.async）。
     * @param {Object} config
     */
    setModuleAsyncConfig(config) {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，setModuleAsyncConfig 阻止自动保存。');
            return;
        }
        if (typeof config !== 'object' || config === null) return;
        const mc = this.getModuleConfig();
        mc.async = normalizeModuleAsync(config);
        this.scheduleAutoSave();
        debugLog('模块异步配置已更新到内存缓存');
    }

    /**
     * 获取发送键劫持目标 QR（含开关与空值校验，判断放源头）
     * @returns {{set: string, label: string} | null} 已启用且配置完整时返回目标，否则返回 null
     */
    getSendHijackTarget() {
        const c = this.extensionConfig?.stFeatureEnhance?.sendHijack;
        if (!c?.enabled || !c?.set || !c?.label) return null;
        return { set: c.set, label: c.label };
    }

    /**
     * 设置扩展配置并触发自动保存
     * @param {Object} newConfig 新的扩展配置对象
     */
    setExtensionConfig(newConfig) {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，setExtensionConfig 阻止保存。');
            return;
        }
        try {
            if (typeof newConfig !== 'object' || newConfig === null) {
                throw new Error('无效的配置结构：配置必须是对象');
            }

            // 字段补全：确保 stFeatureEnhance 子对象完整（含迁移旧键）
            const migratedFe = this._migrateFeatureEnhance(newConfig);
            const migrated = this._migrateModuleDomain(migratedFe);

            // 字段补全：确保 server / debug / module 子对象完整
            const server = {
                ...DEFAULT_EXTENSION_CONFIG.server,
                ...(migrated.server || {}),
            };
            const debug = {
                ...DEFAULT_EXTENSION_CONFIG.debug,
                ...(migrated.debug || {}),
            };
            const module = {
                ...DEFAULT_EXTENSION_CONFIG.module,
                ...(migrated.module || {}),
                config: {
                    ...DEFAULT_EXTENSION_CONFIG.module.config,
                    ...(migrated.module?.config || {}),
                },
                asyncModule: {
                    ...DEFAULT_EXTENSION_CONFIG.module.asyncModule,
                    ...(migrated.module?.asyncModule || {}),
                },
            };
            const stFeatureEnhance = {
                ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance,
                ...(migrated.stFeatureEnhance || {}),
                scrollToTop: {
                    ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.scrollToTop,
                    ...(migrated.stFeatureEnhance?.scrollToTop || {}),
                },
                sendHijack: {
                    ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.sendHijack,
                    ...(migrated.stFeatureEnhance?.sendHijack || {}),
                },
                worldBookBinding: {
                    ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.worldBookBinding,
                    ...(migrated.stFeatureEnhance?.worldBookBinding || {}),
                },
                promptBinding: {
                    ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.promptBinding,
                    ...(migrated.stFeatureEnhance?.promptBinding || {}),
                },
                promptEntryActions: {
                    ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.promptEntryActions,
                    ...(migrated.stFeatureEnhance?.promptEntryActions || {}),
                },
                promptEntrySearch: {
                    ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.promptEntrySearch,
                    ...(migrated.stFeatureEnhance?.promptEntrySearch || {}),
                },
                apiManager: {
                    ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.apiManager,
                    ...(migrated.stFeatureEnhance?.apiManager || {}),
                },
                smartFold: {
                    ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.smartFold,
                    ...(migrated.stFeatureEnhance?.smartFold || {}),
                },
                tabGroup: {
                    ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.tabGroup,
                    ...(migrated.stFeatureEnhance?.tabGroup || {}),
                },
                externalChatStorage: {
                    ...DEFAULT_EXTENSION_CONFIG.stFeatureEnhance.externalChatStorage,
                    ...(migrated.stFeatureEnhance?.externalChatStorage || {}),
                },
            };

            this.extensionConfig = {
                ...DEFAULT_EXTENSION_CONFIG,
                ...migrated,
                server,
                debug,
                module,
                stFeatureEnhance,
                version: DEFAULT_EXTENSION_CONFIG.version,
                lastUpdated: new Date().toISOString()
            };

            extension_settings[extensionName][EXTENSION_CONFIG_KEY] = this.extensionConfig;
            infoLog('扩展配置已更新到内存缓存:', this.extensionConfig);
            this._commitSettingsSave();
        } catch (error) {
            errorLog('设置扩展配置失败:', error);
            throw error;
        }
    }

    /**
     * 获取模块配置（从内存缓存）
     * @returns {Object} 模块配置
     */
    getModuleConfig() {
        if (!this.isModuleConfigLoaded) {
            this.loadModuleConfig();
        }
        return this.moduleConfig;
    }

    /**
     * 设置配置并触发自动保存
     * @param {Object} newConfig 新的配置对象
     */
    setModuleConfig(newConfig) {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，setModuleConfig 阻止自动保存。');
            return;
        }
        try {
            if (!newConfig.modules || !Array.isArray(newConfig.modules)) {
                throw new Error('无效的配置结构：缺少modules数组');
            }

            this.moduleConfig = {
                ...newConfig,
                lastUpdated: new Date().toISOString()
            };

            debugLog('配置已更新到内存缓存');
            this.scheduleAutoSave();
        } catch (error) {
            errorLog('设置配置失败:', error);
            throw error;
        }
    }

    /**
     * 获取模块配置。
     * - needAll=true：原始全量配置（编辑器/导出/normalize/deduplicate 等，不套绑定）。
     * - needAll=false（默认）：运行期有效启用集 = 套用角色/聊天绑定覆盖后的启用模块/变量。
     *   注意：会调 getContext() 并解析绑定，相对昂贵；**切勿在循环/比较器内逐次调用**，
     *   须在循环外取一次复用，否则解析开销会被放大成性能问题。
     * @param {boolean} [needAll=false]
     * @returns {Array}
     */
    getModules(needAll = false) {
        if (needAll) {
            return this.getModuleConfig().modules || [];
        }
        return this.getEffectiveModules();
    }

    /**
     * 原始默认启用集（不套绑定）：模块 enabled!==false 且变量 enabled!==false。
     * 供 getEffectiveModules 在无上下文/无角色/无绑定时回退，避免 getModules()→getEffectiveModules()→回退→getModules() 无限递归。
     * 浅拷贝（与原 getModules 行为一致）。
     * @param {Array} [modules] 不传则用全量配置
     * @returns {Array}
     */
    _getDefaultEnabledModules(modules = null) {
        const source = modules || this.getModuleConfig().modules || [];
        return source.filter(module => !isModuleArchived(module) && module.enabled !== false).map(module => {
            if (module.variables && Array.isArray(module.variables)) {
                return {
                    ...module,
                    variables: module.variables.filter(variable => variable.enabled !== false)
                };
            }
            return module;
        });
    }

    /**
     * 获取用于 UI 样式渲染的模块集合：
     * 活跃有效模块优先；无同名活跃替代的已归档模块仍保留其历史样式（只读渲染，不进提示词）。
     * @returns {Array}
     */
    getRenderableModules() {
        return resolveRenderableModules(this.getModules(true), this.getModules());
    }

    /**
     * 按照模块名获取对应模块配置
     * @param {string} moduleName 模块名称
     * @returns {Object|null} 模块配置对象，如果找不到则返回null
     */
    getModuleByName(moduleName) {
        if (!moduleName || typeof moduleName !== 'string') {
            debugLog('getModuleByName: 模块名参数无效');
            return null;
        }

        const modules = this.getModules();
        const module = modules.find(m => m.name === moduleName);

        if (!module) {
            debugLog(`getModuleByName: 未找到名为"${moduleName}"的模块`);
            return null;
        }

        debugLog(`getModuleByName: 成功找到模块"${moduleName}"`);
        return module;
    }

    /**
     * 按照模块名和变量名获取对应变量配置
     * @param {string} moduleName 模块名称
     * @param {string} variableName 变量名称
     * @returns {Object|null} 变量配置对象，如果找不到则返回null
     */
    getVariableByName(moduleName, variableName) {
        if (!variableName || typeof variableName !== 'string') {
            errorLog('getVariableByName: 变量名参数无效');
            return null;
        }

        const module = this.getModuleByName(moduleName);
        if (!module) {
            debugLog(`getVariableByName: 未找到模块"${moduleName}"`);
            return null;
        }

        if (!module.variables || !Array.isArray(module.variables)) {
            debugLog(`getVariableByName: 模块"${moduleName}"没有变量配置`);
            return null;
        }

        const variable = module.variables.find(v => v.name === variableName);

        if (!variable) {
            debugLog(`getVariableByName: 在模块"${moduleName}"中未找到变量"${variableName}"`);
            return null;
        }

        debugLog(`getVariableByName: 成功找到变量"${variableName}"`);
        return variable;
    }

    /**
     * 按照模块配置和变量名获取对应变量配置
     * @param {Object} moduleConfig 模块配置对象
     * @param {string} variableName 变量名称
     * @returns {Object|null} 变量配置对象，如果找不到则返回null
     */
    getVariableByModuleConfig(moduleConfig, variableName) {
        const variable = moduleConfig?.variables.find(v => v.name === variableName);

        if (!variable) {
            // 热路径：该函数在 normalize 的内层循环里按「每条模块 × 每个变量」调用，
            // 即使日志开关关闭，模板字符串也已经构造完成。为省掉这份开销，暂时注释；
            // 排查变量映射问题时再取消注释。
            // debugLog(`getVariableByModuleConfig: 在模块配置中未找到变量"${variableName}"`);
            return null;
        }

        // debugLog(`getVariableByModuleConfig: 成功找到变量"${variableName}"`);
        return variable;
    }

    /**
     * 设置模块配置
     * @param {Array} modules 模块配置数组
     */
    setModules(modules) {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，setModules 阻止自动保存。');
            return;
        }
        const config = this.getModuleConfig();
        config.modules = modules;
        if (!config.metadata) {
            config.metadata = {};
        }
        config.metadata.lastUpdated = new Date().toISOString();
        this.scheduleAutoSave();
        debugLog('模块配置已更新到内存缓存');
    }

    /**
     * 注册加载完成回调函数
     * @param {Function} callback 回调函数
     * @param {string} [name] 回调函数名称（可选，用于调试）
     */
    registerLoadCallback(callback, name = 'anonymous') {
        if (typeof callback !== 'function') {
            errorLog('注册加载回调失败：回调必须是函数');
            return;
        }

        if (this.isLoaded && !this.loadCallbacksExecuted) {
            try {
                callback();
                debugLog(`立即执行加载回调: ${name}`);
            } catch (error) {
                errorLog(`执行加载回调失败 (${name}):`, error);
            }
            return;
        }

        if (this.loadCallbacksExecuted) {
            debugLog(`配置已加载完成，不再注册新回调: ${name}`);
            return;
        }

        this.loadCallbacks.push({ callback, name });
        debugLog(`注册加载回调: ${name}, 当前回调数量: ${this.loadCallbacks.length}`);
    }

    /**
     * 执行所有注册的加载完成回调
     */
    executeLoadCallbacks() {
        if (this.loadCallbacksExecuted) {
            return;
        }

        debugLog(`开始执行加载回调，数量: ${this.loadCallbacks.length}`);

        this.loadCallbacks.forEach(({ callback, name }) => {
            try {
                callback();
                debugLog(`执行加载回调成功: ${name}`);
            } catch (error) {
                errorLog(`执行加载回调失败 (${name}):`, error);
            }
        });

        this.loadCallbacksExecuted = true;
        this.loadCallbacks = [];
        debugLog('所有加载回调执行完成');
    }

    /**
     * 获取全局设置
     * @returns {Object} 全局设置对象
     */
    getGlobalSettings() {
        const config = this.getModuleConfig();
        return config.globalSettings || DEFAULT_CONFIG_VALUES.globalSettings;
    }

    /**
     * 设置全局设置
     * @param {Object} globalSettings 全局设置对象
     */
    setGlobalSettings(globalSettings) {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，setGlobalSettings 阻止自动保存。');
            return;
        }
        const config = this.getModuleConfig();
        config.globalSettings = {
            ...config.globalSettings,
            ...globalSettings
        };
        config.metadata.lastUpdated = new Date().toISOString();
        this.scheduleAutoSave();
        debugLog('全局设置已更新到内存缓存');
    }

    /**
     * 立即保存模块配置到存储
     * @returns {boolean} 是否保存成功
     */
    saveModuleConfigNow() {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，已阻止配置保存。');
            return false;
        }
        try {
            if (!this.isModuleConfigLoaded) {
                this.load();
            }

            debugLog('开始保存配置，当前配置:', this.moduleConfig);
            debugLog('扩展设置结构:', extension_settings);
            this.moduleConfig = normalizeConfig(this.moduleConfig);

            if (!extension_settings[extensionName]) {
                extension_settings[extensionName] = {};
                debugLog('创建了新的扩展设置对象');
            }

            if (this.autoSaveTimeout) {
                clearTimeout(this.autoSaveTimeout);
                this.autoSaveTimeout = null;
            }
            extension_settings[extensionName][MODULE_CONFIG_KEY] = this.moduleConfig;
            debugLog('配置已设置到扩展设置中');

            this._commitSettingsSave();

            setTimeout(() => {
                const savedConfig = extension_settings[extensionName] && extension_settings[extensionName][MODULE_CONFIG_KEY];
                if (savedConfig) {
                    debugLog('配置保存验证成功:', savedConfig);
                } else {
                    errorLog('配置保存验证失败：保存后无法读取');
                }
            }, 100);

            return true;
        } catch (error) {
            errorLog('保存配置失败:', error);
            return false;
        }
    }

    /**
     * 安排自动保存
     */
    scheduleAutoSave() {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，已阻止自动保存。');
            return;
        }
        if (this.autoSaveTimeout) {
            clearTimeout(this.autoSaveTimeout);
        }

        this.autoSaveTimeout = setTimeout(() => {
            this.saveModuleConfigNow();
        }, this.autoSaveDelay);
    }

    /**
     * 重置配置为默认值
     */
    resetModuleConfigToDefault() {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，resetModuleConfigToDefault 阻止自动保存。');
            return;
        }
        this.moduleConfig = { ...DEFAULT_CONFIG_VALUES };
        this.scheduleAutoSave();
        infoLog('配置已重置为默认值');
    }

    /**
     * 获取配置统计信息
     * @returns {Object} 统计信息
     */
    getModuleConfigStats() {
        const config = this.getModuleConfig();
        const modules = config.modules || [];
        const enabledModules = modules.filter(module => module.enabled !== false).length;

        return {
            totalModules: modules.length,
            enabledModules: enabledModules,
            lastUpdated: config.metadata?.lastUpdated || config.lastUpdated,
            version: config.metadata?.version || config.version || DEFAULT_CONFIG_VALUES.metadata.version
        };
    }

    /**
     * 清理扩展设置顶层废弃的配置键。
     * 有效的顶层键（validTopLevelKeys）：extension_config / module_config / generator_config /
     * phone_config / character_bindings / nai_preset_config。
     * 其余顶层键（历史遗留、重构前的旧键名等）一律删除并保存。
     * 注意：仅删除顶层未知键；已知配置内部的字段由其各自的 normalize* 函数在保存时负责迁移/清理。
     * @returns {string[]} 被删除的键名列表
     */
    cleanDeprecatedConfigKeys() {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 开发模式，cleanDeprecatedConfigKeys 阻止自动保存。');
            return [];
        }
        try {
            const node = extension_settings[extensionName];
            if (!node || typeof node !== 'object') return [];

            const validTopLevelKeys = new Set([
                EXTENSION_CONFIG_KEY,
                MODULE_CONFIG_KEY,
                ASYNC_CONFIG_KEY,
                GENERATOR_CONFIG_KEY,
                PHONE_CONFIG_KEY,
                CHARACTER_BINDING_KEY,
                NAI_PRESET_CONFIG_KEY,
                IMAGE_CONFIG_KEY,
                VOICE_CONFIG_KEY,
                CHAT_TOOLS_KEY,
            ]);

            const removed = [];
            for (const key of Object.keys(node)) {
                if (!validTopLevelKeys.has(key)) {
                    delete node[key];
                    removed.push(key);
                }
            }

            if (removed.length > 0) {
                saveSettings();
                infoLog('[Cleanup] 已清理废弃配置键:', removed);
            } else {
                infoLog('[Cleanup] 无废弃配置键需要清理。');
            }
            return removed;
        } catch (error) {
            errorLog('清理废弃配置键失败:', error);
            return [];
        }
    }

    outputCache() {
        // 1) 打印各内存缓存（便于对比是否一致）
        infoLog("[Module Cache]内存缓存数据:", {
            extensionConfig: configManager.extensionConfig,
            moduleConfig: configManager.moduleConfig,
            generatorConfig: configManager.generatorConfig,
            phoneConfig: configManager.phoneConfig,
            imageConfig: configManager.imageConfig,
        });
        // 2) 直接打印 extension_settings[extensionName] 的完整落盘内容（最权威，含 phone_config 等所有键）
        if (typeof extension_settings !== 'undefined' && extension_settings[extensionName]) {
            infoLog(`[Module Cache]extension_settings["${extensionName}"] 完整内容:`,
                JSON.parse(JSON.stringify(extension_settings[extensionName])));
        } else {
            infoLog(`[Module Cache]未找到 extension_settings["${extensionName}"]`);
        }
    }

    // ===== 生成内容配置（generator_config）=====

    /**
     * 获取生成内容配置（从内存缓存）
     * @returns {Object} 生成内容配置
     */
    getGeneratorConfig() {
        if (!this.isGeneratorConfigLoaded) {
            this.loadGeneratorConfig();
        }
        return this.generatorConfig;
    }

    /**
     * 获取启用的生成内容配置数组
     * @param {boolean} needAll 是否返回全部（含禁用）
     * @returns {Array} 生成内容配置数组
     */
    getGenerators(needAll = false) {
        const config = this.getGeneratorConfig();
        const generators = (config.generators || []).filter(g => g && !isSpecialGenerator(g.name));
        if (needAll) return generators;
        return generators.filter(g => g.enabled !== false);
    }

    /**
     * 按 name 获取生成内容配置
     * @param {string} name 配置 name
     * @returns {Object|null}
     */
    getGeneratorByName(name) {
        if (!name) return null;
        return this.getGenerators(true).find(g => g.name === name) || null;
    }

    /**
     * 设置生成内容配置并触发自动保存
     * @param {Object} newConfig 新的生成内容配置
     */
    setGeneratorConfig(newConfig) {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，setGeneratorConfig 阻止保存。');
            return;
        }
        try {
            if (!newConfig.generators || !Array.isArray(newConfig.generators)) {
                throw new Error('无效的生成内容配置结构：缺少generators数组');
            }
            const normalized = normalizeGeneratorConfig(newConfig);
            normalized.metadata = {
                ...(normalized.metadata || {}),
                lastUpdated: new Date().toISOString(),
            };
            this.generatorConfig = normalized;
            debugLog('生成内容配置已更新到内存缓存');
            this.scheduleGeneratorAutoSave();
        } catch (error) {
            errorLog('设置生成内容配置失败:', error);
            throw error;
        }
    }

    /**
     * 立即保存生成内容配置到存储
     * @returns {boolean} 是否保存成功
     */
    saveGeneratorConfigNow() {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，已阻止生成内容配置保存。');
            return false;
        }
        try {
            if (!this.isGeneratorConfigLoaded) {
                this.loadGeneratorConfig();
            }
            this.generatorConfig = normalizeGeneratorConfig(this.generatorConfig);
            if (!extension_settings[extensionName]) {
                extension_settings[extensionName] = {};
            }
            if (this.generatorAutoSaveTimeout) {
                clearTimeout(this.generatorAutoSaveTimeout);
                this.generatorAutoSaveTimeout = null;
            }
            extension_settings[extensionName][GENERATOR_CONFIG_KEY] = this.generatorConfig;
            this._commitSettingsSave();
            debugLog('生成内容配置已保存');
            return true;
        } catch (error) {
            errorLog('保存生成内容配置失败:', error);
            return false;
        }
    }

    /**
     * 安排生成内容配置自动保存
     */
    scheduleGeneratorAutoSave() {
        if (!ENABLE_DEV_SAVE_GUARD) return;
        if (this.generatorAutoSaveTimeout) {
            clearTimeout(this.generatorAutoSaveTimeout);
        }
        this.generatorAutoSaveTimeout = setTimeout(() => {
            this.saveGeneratorConfigNow();
        }, this.autoSaveDelay);
    }

    // ===== 手机模式配置（phone_config）=====

    /**
     * 获取手机模式配置（从内存缓存）
     * @returns {Object} 手机模式配置
     */
    getPhoneConfig() {
        if (!this.isPhoneConfigLoaded) {
            this.loadPhoneConfig();
        }
        return this.phoneConfig;
    }

    /**
     * 判断手机模式是否开启。
     * ⚠️ 手机模式高度依赖模块功能，故必须「插件总开关 + phone_config.enabled」同时开启才生效
     * （2026-08-16 用户明确）：总开关关闭时手机入口/独立按钮一律不显示。
     * @returns {boolean}
     */
    isPhoneModeEnabled() {
        if (this.getPhoneConfig()?.enabled === false) return false;
        // 依赖模块系统（含插件总开关）：模块系统或插件关闭则手机模式不可用
        return this.isModulesEnabled() === true;
    }

    /**
     * 设置手机模式开关并保存
     * @param {boolean} enabled
     */
    setPhoneModeEnabled(enabled) {
        const config = this.getPhoneConfig();
        this.setPhoneConfig({ ...config, enabled: Boolean(enabled) });
    }

    /**
     * 获取启用的手机场景数组
     * @param {boolean} needAll 是否返回全部（含禁用）
     * @returns {Array} 手机场景数组
     */
    getPhoneScenes(needAll = false) {
        const config = this.getPhoneConfig();
        const scenes = config.scenes || [];
        if (needAll) return scenes;
        return scenes.filter(s => s.enabled !== false);
    }

    /**
     * 按 moduleName 获取手机场景
     * @param {string} moduleName 引用的模块名
     * @returns {Object|null}
     */
    getPhoneSceneByModule(moduleName) {
        if (!moduleName) return null;
        return this.getPhoneScenes(true).find(s => s.moduleName === moduleName) || null;
    }

    /**
     * 设置手机模式配置并触发自动保存
     * @param {Object} newConfig 新的手机模式配置
     */
    setPhoneConfig(newConfig) {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，setPhoneConfig 阻止保存。');
            return;
        }
        try {
            if (!newConfig.scenes || !Array.isArray(newConfig.scenes)) {
                throw new Error('无效的手机模式配置结构：缺少scenes数组');
            }
            this.phoneConfig = {
                ...newConfig,
                metadata: {
                    ...(newConfig.metadata || {}),
                    updatedAt: new Date().toISOString(),
                },
            };
            debugLog('手机模式配置已更新到内存缓存');
            this.schedulePhoneAutoSave();
        } catch (error) {
            errorLog('设置手机模式配置失败:', error);
            throw error;
        }
    }

    /**
     * 立即保存手机模式配置到存储
     * @returns {boolean} 是否保存成功
     */
    savePhoneConfigNow() {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，已阻止手机模式配置保存。');
            return false;
        }
        try {
            // ⚠️ 直接用内存最新值保存（可能刚被 handlePhoneMessage 赋值），
            // 不要在这里 loadPhoneConfig()——若从未加载过会从磁盘覆盖掉新配置（含 fieldMap）。
            if (!this.phoneConfig || !Array.isArray(this.phoneConfig.scenes)) {
                this.phoneConfig = { ...DEFAULT_PHONE_CONFIG_VALUES };
            }
            this.phoneConfig = normalizePhoneConfig(this.phoneConfig);
            if (!extension_settings[extensionName]) {
                extension_settings[extensionName] = {};
            }
            if (this.phoneAutoSaveTimeout) {
                clearTimeout(this.phoneAutoSaveTimeout);
                this.phoneAutoSaveTimeout = null;
            }
            extension_settings[extensionName][PHONE_CONFIG_KEY] = this.phoneConfig;
            this._commitSettingsSave();
            debugLog('手机模式配置已保存');
            return true;
        } catch (error) {
            errorLog('保存手机模式配置失败:', error);
            return false;
        }
    }

    /**
     * 安排手机模式配置自动保存
     */
    schedulePhoneAutoSave() {
        if (!ENABLE_DEV_SAVE_GUARD) return;
        if (this.phoneAutoSaveTimeout) {
            clearTimeout(this.phoneAutoSaveTimeout);
        }
        this.phoneAutoSaveTimeout = setTimeout(() => {
            this.savePhoneConfigNow();
        }, this.autoSaveDelay);
    }


    // ===== 智绘姬NAI预设切换（nai_preset_config，独立顶层键）=====
    // 与 module_config / generator_config / phone_config / character_bindings 同构：
    // 独立顶层键 + 内存缓存 + 模板归一化 + 落盘经 saveSettings()。
    // 该键 = { enabled, metadata, presets }：功能开关与预设数据同处一键
    // （用户决策 2026-08-14：不再走 stFeatureEnhance.naiPresetSwitcher）。
    // 预设数据本身只含 name + tags；提示词/图片实时读智绘姬 yushe，不落此键。

    /**
     * 加载预设配置到内存缓存（含旧数据迁移：旧 stFeatureEnhance.naiPresetSwitcher 的 enabled + presets）
     */
    loadNaiPresetConfig() {
        try {
            debugLog(`开始加载预设配置，配置键名: ${NAI_PRESET_CONFIG_KEY}`);
            const node = extension_settings[extensionName];
            if (node && node[NAI_PRESET_CONFIG_KEY]) {
                this.naiPresetConfig = normalizeNaiPresetConfig(node[NAI_PRESET_CONFIG_KEY]);
                this.isNaiPresetConfigLoaded = true;
                debugLog('预设配置已从扩展设置加载到内存缓存');
                return;
            }

            // 兼容迁移：旧版把 enabled + presets 放在 stFeatureEnhance.naiPresetSwitcher
            const legacy = node?.[EXTENSION_CONFIG_KEY]?.stFeatureEnhance?.naiPresetSwitcher;
            if (legacy && (typeof legacy.enabled === 'boolean' || (Array.isArray(legacy.presets) && legacy.presets.length > 0))) {
                this.naiPresetConfig = normalizeNaiPresetConfig({ enabled: legacy.enabled, presets: legacy.presets || [] });
                this.isNaiPresetConfigLoaded = true;
                this.saveNaiPresetConfigNow(); // 搬到新顶层键并落盘
                debugLog('预设配置已从旧结构（stFeatureEnhance.naiPresetSwitcher）迁移到独立顶层键');
                return;
            }

            this.naiPresetConfig = { ...DEFAULT_NAI_PRESET_CONFIG };
            this.isNaiPresetConfigLoaded = true;
            debugLog('使用默认预设配置初始化内存缓存');
        } catch (error) {
            errorLog('加载预设配置失败:', error);
            this.naiPresetConfig = { ...DEFAULT_NAI_PRESET_CONFIG };
            this.isNaiPresetConfigLoaded = true;
        }
    }

    /**
     * 立即保存预设配置到存储（独立顶层键）
     * @returns {boolean} 是否保存成功
     */
    saveNaiPresetConfigNow() {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，已阻止预设配置保存。');
            return false;
        }
        try {
            if (!this.isNaiPresetConfigLoaded) {
                this.loadNaiPresetConfig();
            }
            this.naiPresetConfig = normalizeNaiPresetConfig(this.naiPresetConfig);
            if (!extension_settings[extensionName]) {
                extension_settings[extensionName] = {};
            }
            extension_settings[extensionName][NAI_PRESET_CONFIG_KEY] = this.naiPresetConfig;
            this._commitSettingsSave();
            debugLog('预设配置已保存');
            return true;
        } catch (error) {
            errorLog('保存预设配置失败:', error);
            return false;
        }
    }

    // ===== 文生图配置（image_config，独立顶层键）=====

    /**
     * 加载文生图配置到内存缓存
     */
    loadImageConfig() {
        try {
            debugLog(`开始加载文生图配置，配置键名: ${IMAGE_CONFIG_KEY}`);
            const node = extension_settings[extensionName];
            if (node && node[IMAGE_CONFIG_KEY] && typeof node[IMAGE_CONFIG_KEY] === 'object') {
                this.imageConfig = normalizeImageConfig(node[IMAGE_CONFIG_KEY]);
                this.isImageConfigLoaded = true;
                debugLog('文生图配置已从扩展设置加载到内存缓存');
                return;
            }
            this.imageConfig = createDefaultImageConfig();
            this.isImageConfigLoaded = true;
            debugLog('使用默认文生图配置初始化内存缓存');
        } catch (error) {
            errorLog('加载文生图配置失败:', error);
            this.imageConfig = createDefaultImageConfig();
            this.isImageConfigLoaded = true;
        }
    }

    /**
     * 获取文生图配置（懒加载安全）
     * @returns {Object}
     */
    getImageConfig() {
        if (!this.isImageConfigLoaded) {
            this.loadImageConfig();
        this.loadVoiceConfig();
        }
        return this.imageConfig || createDefaultImageConfig();
    }

    /**
     * 判断文生图功能总开关是否开启
     * @returns {boolean}
     */
    isImageGenerationEnabled() {
        return this.getImageConfig()?.enabled === true;
    }

    /**
     * 写入并立即落盘文生图配置
     * @param {Object} newConfig
     * @returns {boolean}
     */
    setImageConfig(newConfig) {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，setImageConfig 阻止保存。');
            return false;
        }
        this.imageConfig = normalizeImageConfig(newConfig || {});
        const saved = this.saveImageConfigNow();
        try {
            window.dispatchEvent(new CustomEvent('ccore-image-config-changed'));
        } catch (e) {
            debugLog('广播文生图配置变更事件失败:', e);
        }
        return saved;
    }

    /**
     * 立即保存文生图配置到存储
     * @returns {boolean}
     */
    saveImageConfigNow() {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，已阻止文生图配置保存。');
            return false;
        }
        try {
            if (!this.isImageConfigLoaded) {
                this.loadImageConfig();
        this.loadVoiceConfig();
            }
            this.imageConfig = normalizeImageConfig(this.imageConfig);
            if (!extension_settings[extensionName]) {
                extension_settings[extensionName] = {};
            }
            extension_settings[extensionName][IMAGE_CONFIG_KEY] = this.imageConfig;
            this._commitSettingsSave();
            debugLog('文生图配置已保存');
            return true;
        } catch (error) {
            errorLog('保存文生图配置失败:', error);
            return false;
        }
    }

    // ===== 配音配置（voice_config）=====

    /**
     * 加载配音配置到内存缓存
     */
    loadVoiceConfig() {
        try {
            debugLog(`开始加载配音配置，配置键名: ${VOICE_CONFIG_KEY}`);
            const node = extension_settings[extensionName];
            if (node && node[VOICE_CONFIG_KEY] && typeof node[VOICE_CONFIG_KEY] === 'object') {
                this.voiceConfig = normalizeVoiceConfig(node[VOICE_CONFIG_KEY]);
                this.isVoiceConfigLoaded = true;
                return;
            }
            this.voiceConfig = createDefaultVoiceConfig();
            this.isVoiceConfigLoaded = true;
        } catch (error) {
            errorLog('加载配音配置失败:', error);
            this.voiceConfig = createDefaultVoiceConfig();
            this.isVoiceConfigLoaded = true;
        }
    }

    /**
     * 获取配音配置
     * @returns {Object}
     */
    getVoiceConfig() {
        if (!this.isVoiceConfigLoaded) {
            this.loadVoiceConfig();
        }
        return this.voiceConfig || createDefaultVoiceConfig();
    }

    /**
     * 判断配音功能总开关是否开启
     * @returns {boolean}
     */
    isVoiceEnabled() {
        return this.getVoiceConfig()?.enabled === true;
    }

    /**
     * 写入并立即落盘配音配置
     * @param {Object} newConfig
     * @returns {boolean}
     */
    setVoiceConfig(newConfig) {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，setVoiceConfig 阻止保存。');
            return false;
        }
        this.voiceConfig = normalizeVoiceConfig(newConfig || {});
        const saved = this.saveVoiceConfigNow();
        try {
            window.dispatchEvent(new CustomEvent('ccore-voice-config-changed'));
        } catch (e) {
            debugLog('广播配音配置变更事件失败:', e);
        }
        try {
            window.ccoreRefreshAiButtons?.();
        } catch { /* 忽略 */ }
        return saved;
    }

    /**
     * 立即保存配音配置到存储
     * @returns {boolean}
     */
    saveVoiceConfigNow() {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，已阻止配音配置保存。');
            return false;
        }
        try {
            if (!this.isVoiceConfigLoaded) {
                this.loadVoiceConfig();
            }
            this.voiceConfig = normalizeVoiceConfig(this.voiceConfig);
            if (!extension_settings[extensionName]) {
                extension_settings[extensionName] = {};
            }
            extension_settings[extensionName][VOICE_CONFIG_KEY] = this.voiceConfig;
            this._commitSettingsSave();
            debugLog('配音配置已保存');
            return true;
        } catch (error) {
            errorLog('保存配音配置失败:', error);
            return false;
        }
    }

    // ===== 角色绑定配置（character_bindings）=====

    /**
     * 加载角色绑定配置到内存缓存
     */
    loadCharacterBindingConfig() {
        try {
            debugLog(`开始加载角色绑定配置，配置键名: ${CHARACTER_BINDING_KEY}`);
            if (extension_settings[extensionName] && extension_settings[extensionName][CHARACTER_BINDING_KEY]) {
                this.characterBindingConfig = extension_settings[extensionName][CHARACTER_BINDING_KEY];
                this.isCharacterBindingConfigLoaded = true;
                debugLog('角色绑定配置已从扩展设置加载到内存缓存:', this.characterBindingConfig);
                return;
            }
            this.characterBindingConfig = { ...DEFAULT_CHARACTER_BINDING_VALUES };
            this.isCharacterBindingConfigLoaded = true;
            debugLog('使用默认角色绑定配置初始化内存缓存');
        } catch (error) {
            errorLog('加载角色绑定配置失败:', error);
            this.characterBindingConfig = { ...DEFAULT_CHARACTER_BINDING_VALUES };
            this.isCharacterBindingConfigLoaded = true;
        }
    }

    /**
     * 获取角色绑定配置（从内存缓存）
     * @returns {Object}
     */
    getCharacterBindingConfig() {
        if (!this.isCharacterBindingConfigLoaded) {
            this.loadCharacterBindingConfig();
        }
        return this.characterBindingConfig;
    }

    /**
     * 设置角色绑定配置并触发自动保存
     * @param {Object} newConfig
     */
    setCharacterBindingConfig(newConfig) {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，setCharacterBindingConfig 阻止保存。');
            return;
        }
        try {
            if (!newConfig.bindings || !Array.isArray(newConfig.bindings)) {
                throw new Error('无效的角色绑定配置结构：缺少bindings数组');
            }
            this.characterBindingConfig = {
                ...newConfig,
                metadata: {
                    ...(newConfig.metadata || {}),
                    lastUpdated: new Date().toISOString(),
                },
            };
            debugLog('角色绑定配置已更新到内存缓存');
            this.scheduleCharacterBindingAutoSave();
        } catch (error) {
            errorLog('设置角色绑定配置失败:', error);
            throw error;
        }
    }

    /**
     * 立即保存角色绑定配置到存储
     */
    saveCharacterBindingConfigNow() {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，已阻止角色绑定配置保存。');
            return false;
        }
        try {
            if (!this.isCharacterBindingConfigLoaded) {
                this.loadCharacterBindingConfig();
            }
            this.characterBindingConfig = normalizeCharacterBindingConfig(this.characterBindingConfig);
            if (!extension_settings[extensionName]) {
                extension_settings[extensionName] = {};
            }
            if (this.characterBindingAutoSaveTimeout) {
                clearTimeout(this.characterBindingAutoSaveTimeout);
                this.characterBindingAutoSaveTimeout = null;
            }
            extension_settings[extensionName][CHARACTER_BINDING_KEY] = this.characterBindingConfig;
            this._commitSettingsSave();
            debugLog('角色绑定配置已保存');
            return true;
        } catch (error) {
            errorLog('保存角色绑定配置失败:', error);
            return false;
        }
    }

    // ===== 聊天工具配置（chat_tools）=====

    /**
     * 加载聊天工具配置到内存缓存
     */
    loadChatToolsConfig() {
        try {
            debugLog(`开始加载聊天工具配置，配置键名: ${CHAT_TOOLS_KEY}`);
            if (extension_settings[extensionName] && extension_settings[extensionName][CHAT_TOOLS_KEY]) {
                this.chatToolsConfig = normalizeChatToolsConfig(extension_settings[extensionName][CHAT_TOOLS_KEY]);
                this.isChatToolsConfigLoaded = true;
                debugLog('聊天工具配置已从扩展设置加载到内存缓存');
                return;
            }
            this.chatToolsConfig = { ...DEFAULT_CHAT_TOOLS_VALUES };
            this.isChatToolsConfigLoaded = true;
        } catch (error) {
            errorLog('加载聊天工具配置失败:', error);
            this.chatToolsConfig = { ...DEFAULT_CHAT_TOOLS_VALUES };
            this.isChatToolsConfigLoaded = true;
        }
    }

    getChatToolsConfig() {
        if (!this.isChatToolsConfigLoaded) {
            this.loadChatToolsConfig();
        }
        return this.chatToolsConfig;
    }

    setChatToolsConfig(newConfig) {
        this.chatToolsConfig = normalizeChatToolsConfig(newConfig);
        this.saveChatToolsConfigNow();
    }

    saveChatToolsConfigNow() {
        if (!ENABLE_DEV_SAVE_GUARD) {
            infoLog('[DEV_GUARD] 当前为开发模式，已阻止聊天工具配置保存。');
            return false;
        }
        try {
            if (!this.isChatToolsConfigLoaded) {
                this.loadChatToolsConfig();
            }
            this.chatToolsConfig = normalizeChatToolsConfig(this.chatToolsConfig);
            if (!extension_settings[extensionName]) {
                extension_settings[extensionName] = {};
            }
            extension_settings[extensionName][CHAT_TOOLS_KEY] = this.chatToolsConfig;
            this._commitSettingsSave();
            debugLog('聊天工具配置已保存');
            return true;
        } catch (error) {
            errorLog('保存聊天工具配置失败:', error);
            return false;
        }
    }

    /**
     * 读取全局便签（chat_tools.globalMemo）
     * @returns {{ text: string, updatedAt: number }}
     */
    getGlobalMemo() {
        return normalizeTextMemo(this.getChatToolsConfig()?.globalMemo);
    }

    /**
     * 写入全局便签（归一化后立即落盘）
     * @param {{ text: string, updatedAt: number }} memo
     */
    setGlobalMemo(memo) {
        this.setChatToolsConfig({
            ...this.getChatToolsConfig(),
            globalMemo: normalizeTextMemo(memo),
        });
    }

    /**
     * 安排角色绑定配置自动保存
     */
    scheduleCharacterBindingAutoSave() {
        if (!ENABLE_DEV_SAVE_GUARD) return;
        if (this.characterBindingAutoSaveTimeout) {
            clearTimeout(this.characterBindingAutoSaveTimeout);
        }
        this.characterBindingAutoSaveTimeout = setTimeout(() => {
            this.saveCharacterBindingConfigNow();
        }, this.autoSaveDelay);
    }

    // --- 角色绑定低层存取（合并逻辑在编辑器侧，保持本类存储无关）---

    /**
     * 获取全部绑定数组
     * @returns {Array}
     */
    getBindings() {
        return this.getCharacterBindingConfig().bindings || [];
    }

    /**
     * 按 scope + charName + chatFile 查找绑定
     */
    findBinding(scope, charName, chatFile = null) {
        const file = scope === 'chat' ? chatFile : null;
        return this.getBindings().find(b =>
            b.scope === scope && b.charName === charName && (b.chatFile ?? null) === file
        ) || null;
    }

    /**
     * 计算某「聊天」的「有效变量集」（Model A：角色级 < 聊天级，逐 name 覆盖，各层 enabled 门控）。
     * - enabled=false（或该层无此变量）→ 本层不参与，让位下层（角色级无则视为「不管理」）。
     * - 返回 { name: { value, enabled } }，enabled 表示该变量最终是否被本功能管理并写入。
     * @param {string} charName 角色名
     * @param {string} [chatFile] 聊天文件名；为空则只看角色级
     * @returns {Object<string, {value: string, enabled: boolean}>}
     */
    getEffectiveVariables(charName, chatFile = '') {
        const result = {};
        const layers = [
            { binding: this.findBinding('character', charName, null), idx: 0 },
            { binding: chatFile ? this.findBinding('chat', charName, chatFile) : null, idx: 1 },
        ];
        const varLayers = {}; // name -> [{ idx, value, enabled }]
        layers.forEach(({ binding, idx }) => {
            (binding?.variables || []).forEach(v => {
                const name = String(v.name || '');
                if (!name) return;
                (varLayers[name] = varLayers[name] || []).push({
                    idx,
                    value: String(v.value ?? ''),
                    enabled: v.enabled !== false,
                });
            });
        });
        // 每个 name：取「层级最高且 enabled」的条目；若所有层都 disabled → 不管理（enabled=false）
        for (const name in varLayers) {
            varLayers[name].sort((a, b) => b.idx - a.idx); // 聊天级(1) > 角色级(0)
            const winner = varLayers[name].find(e => e.enabled) || varLayers[name][0];
            result[name] = { value: winner.enabled ? winner.value : '', enabled: winner.enabled };
        }
        return result;
    }

    /**
     * 写入或更新一个绑定（按 scope+charName+chatFile 去重）
     * @param {Object} binding { scope, charName, chatFile, modules }
     */
    upsertBinding(binding) {
        if (!ENABLE_DEV_SAVE_GUARD) return;
        const config = this.getCharacterBindingConfig();
        if (!Array.isArray(config.bindings)) config.bindings = [];
        const file = binding.scope === 'chat' ? (binding.chatFile ?? '') : null;
        const idx = config.bindings.findIndex(b =>
            b.scope === binding.scope && b.charName === binding.charName && (b.chatFile ?? null) === file
        );
        const normalized = {
            scope: binding.scope === 'chat' ? 'chat' : 'character',
            charName: binding.charName,
            chatFile: file,
            modules: Array.isArray(binding.modules) ? binding.modules : [],
            variables: Array.isArray(binding.variables) ? binding.variables.map(v => ({
                enabled: v.enabled !== false,
                name: String(v.name || ''),
                value: v.value == null ? '' : String(v.value),
                comment: v.comment == null ? '' : String(v.comment),
            })) : [],
        };
        if (idx !== -1) config.bindings[idx] = normalized;
        else config.bindings.push(normalized);
        this.scheduleCharacterBindingAutoSave();
    }

    /**
     * 删除一个绑定
     */
    removeBinding(scope, charName, chatFile = null) {
        if (!ENABLE_DEV_SAVE_GUARD) return;
        const config = this.getCharacterBindingConfig();
        if (!Array.isArray(config.bindings)) return;
        const file = scope === 'chat' ? chatFile : null;
        config.bindings = config.bindings.filter(b =>
            !(b.scope === scope && b.charName === charName && (b.chatFile ?? null) === file)
        );
        this.scheduleCharacterBindingAutoSave();
    }

    /**
     * 模块/变量改名后迁移绑定覆盖（按名匹配，保留旧 override）
     * @param {Array} moduleRenames [{ oldName, newName }]
     * @param {Array} variableRenames [{ moduleName, oldVar, newVar }] moduleName 为改名后的新模块名
     */
    applyBindingRenames(moduleRenames = [], variableRenames = []) {
        if (!ENABLE_DEV_SAVE_GUARD) return;
        const hasMod = Array.isArray(moduleRenames) && moduleRenames.length > 0;
        const hasVar = Array.isArray(variableRenames) && variableRenames.length > 0;
        if (!hasMod && !hasVar) return;
        const config = this.getCharacterBindingConfig();
        if (!Array.isArray(config.bindings)) return;
        const modMap = new Map((moduleRenames || []).map(r => [r.oldName, r.newName]));
        let changed = false;
        for (const b of config.bindings) {
            if (!Array.isArray(b.modules)) continue;
            // 1) 模块改名：更新模块条目名
            for (const entry of b.modules) {
                if (modMap.has(entry.name)) {
                    entry.name = modMap.get(entry.name);
                    changed = true;
                }
            }
            // 2) 变量改名：在对应（改名后）模块条目内迁移 variableOverrides 键
            for (const vr of (variableRenames || [])) {
                const entry = b.modules.find(m => m.name === vr.moduleName);
                if (entry && entry.variableOverrides
                    && Object.prototype.hasOwnProperty.call(entry.variableOverrides, vr.oldVar)) {
                    entry.variableOverrides[vr.newVar] = entry.variableOverrides[vr.oldVar];
                    delete entry.variableOverrides[vr.oldVar];
                    changed = true;
                }
            }
        }
        if (changed) this.saveCharacterBindingConfigNow();
    }

    /**
     * 把某个（通常已悬空的）角色名下的全部绑定重指到新角色名
     * @param {string} oldName 原角色名
     * @param {string} newName 目标角色名
     */
    renameCharacterInBindings(oldName, newName) {
        if (!ENABLE_DEV_SAVE_GUARD) return;
        if (!oldName || !newName || oldName === newName) return;
        const config = this.getCharacterBindingConfig();
        if (!Array.isArray(config.bindings)) return;
        let changed = false;
        for (const b of config.bindings) {
            if (b.charName === oldName) { b.charName = newName; changed = true; }
        }
        if (changed) this.saveCharacterBindingConfigNow();
    }

    /**
     * 在指定「角色 + 聊天文件」绑定作用域内同步执行 fn。
     * 供外来聊天（非当前打开聊天）复用模块管线：期间所有 configManager.getModules() 按目标聊天的绑定生效，结束后恢复。
     * 仅限同步调用（管线全同步）。
     * @template T
     * @param {{charName?:string, chatFile?:string}} scope
     * @param {() => T} fn
     * @returns {T}
     */
    withBindingScope(scope, fn) {
        const prev = bindingScopeOverride;
        bindingScopeOverride = scope && scope.charName
            ? { charName: scope.charName, chatFile: scope.chatFile || '' }
            : null;
        try {
            return fn();
        } finally {
            bindingScopeOverride = prev;
        }
    }

    /**
     * 运行时：把角色/聊天绑定覆盖应用到模块列表（Model A：默认 < 角色 < 聊天，逐键覆盖）。
     * 返回浅拷贝新对象（spread），不修改原模块配置；与 getModules 浅拷贝一致性已验证。
     * 依据当前聊天的角色与聊天文件解析绑定；无上下文/无角色/无绑定时回退默认启用集。
     * 性能：无绑定时走快路径（仅过滤，无拷贝循环）；有绑定时才进入覆盖解析循环。
     * 注意仍较昂贵，循环/比较器内须在外部取一次复用。
     * @param {Array} [modules] 不传则用全量配置
     * @returns {Array}
     */
    getEffectiveModules(modules = null) {
        let charName = '';
        let chatFile = '';
        if (bindingScopeOverride) {
            // 外来聊天：按目标角色 + 聊天文件的绑定解析，不读当前打开的聊天上下文
            charName = bindingScopeOverride.charName;
            chatFile = bindingScopeOverride.chatFile || '';
        } else {
            let ctx = null;
            try { ctx = (typeof getContext === 'function') ? getContext() : null; } catch { ctx = null; }
            if (!ctx) return this._getDefaultEnabledModules(modules);
            charName = ctx.characters?.[ctx.characterId]?.name || '';
            chatFile = ctx.chatId ?? '';
        }
        if (!charName) return this._getDefaultEnabledModules(modules);
        const charB = this.findBinding('character', charName, null);
        const chatB = chatFile ? this.findBinding('chat', charName, chatFile) : null;
        // 无任何绑定 → 直接返回默认启用集（跳过拷贝+循环；绝大多数聊天的快路径）
        if (!charB && !chatB) return this._getDefaultEnabledModules(modules);
        // 有绑定：套用覆盖。循环用 spread 造新对象，不深拷贝（与 getModules 浅拷贝一致，已验证安全）。
        // 方案A：以全量模块为基（含默认关闭的），套完覆盖后再按 effective 过滤，
        // 从而支持"绑定重新启用默认关闭的模块/变量"。
        const mods = modules || this.getModules(true);
        const result = [];
        for (const mod of mods) {
            // 已归档模块永远不进入活跃提示词与生成，即使旧绑定曾设过 moduleOverride: true
            if (isModuleArchived(mod)) continue;
            const defEnabled = mod.enabled !== false;
            const charEntry = charB?.modules?.find(x => x.name === mod.name);
            const chatEntry = chatB?.modules?.find(x => x.name === mod.name);
            const effMod = (chatEntry && typeof chatEntry.moduleOverride === 'boolean') ? chatEntry.moduleOverride
                : ((charEntry && typeof charEntry.moduleOverride === 'boolean') ? charEntry.moduleOverride : defEnabled);
            // 模块级禁用（默认或绑定覆盖）→ 从源头过滤掉，与 getModules() 一致
            if (effMod === false) continue;
            const newMod = { ...mod, enabled: effMod };
            if (mod.variables && Array.isArray(mod.variables)) {
                const newVars = [];
                for (const v of mod.variables) {
                    const defVar = v.enabled !== false;
                    const charVO = charEntry?.variableOverrides?.[v.name];
                    const chatVO = chatEntry?.variableOverrides?.[v.name];
                    const effVar = typeof chatVO === 'boolean' ? chatVO
                        : (typeof charVO === 'boolean' ? charVO : defVar);
                    // 变量级禁用（默认或绑定覆盖）→ 从源头过滤掉，与 getModules() 一致
                    if (effVar === false) continue;
                    newVars.push({ ...v, enabled: effVar });
                }
                newMod.variables = newVars;
            }
            result.push(newMod);
        }
        return result;
    }

    /**
     * 判断模块配置是否包含特定变量
     * @param {Object} moduleData 单一模块的数据对象
     * @param {string} variableName 需要判断的变量名
     * @returns {boolean} 是否包含该变量
     */
    hasModuleVariable(moduleData, variableName) {
        try {
            if (!moduleData || !variableName) {
                debugLog('hasModuleVariable: 参数无效');
                return false;
            }

            if (!moduleData.variables || !Array.isArray(moduleData.variables)) {
                debugLog('hasModuleVariable: 模块数据中不包含有效的variables数组');
                return false;
            }

            const hasVariable = moduleData.variables.some(variable =>
                variable.name === variableName
            );

            debugLog(`hasModuleVariable: 模块${moduleData.name || ''}${hasVariable ? '包含' : '不包含'}变量${variableName}`);
            return hasVariable;
        } catch (error) {
            errorLog('hasModuleVariable执行失败:', error);
            return false;
        }
    }

    /**
     * 根据模块名和变量名判断模块配置是否包含特定变量
     * @param {string} moduleName 模块名称
     * @param {string} variableName 需要判断的变量名
     * @returns {boolean} 是否包含该变量
     */
    hasVariableByModuleName(moduleName, variableName) {
        try {
            if (!moduleName || !variableName) {
                debugLog('hasVariableByModuleName: 参数无效');
                return false;
            }

            const modules = this.getModules();
            const targetModule = modules.find(module => module.name === moduleName);

            if (!targetModule) {
                debugLog(`hasVariableByModuleName: 未找到名称为${moduleName}的模块`);
                return false;
            }

            return this.hasModuleVariable(targetModule, variableName);
        } catch (error) {
            errorLog('hasVariableByModuleName执行失败:', error);
            return false;
        }
    }
}

// 创建单例实例
const configManager = new ConfigManager();

export default configManager;
