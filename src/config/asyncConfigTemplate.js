// 全局异步配置模板 —— 顶层键 async_config
// 存放模块与生成内容共用的异步生成默认值；
// 开关（模块 enabled）与自动生成设置归属 module_config.async，生成内容无独立异步开关。

/**
 * 独立 API 默认结构（密钥双轨：secretId 与 key 互斥，secretId 优先）
 */
export const DEFAULT_CUSTOM_API = {
    apiurl: '',
    secretId: '',
    key: '',
    model: '',
    source: 'openai',
    temperature: 1,
    max_tokens: 0, // 0=不限制
};

/**
 * 全局异步配置默认值
 */
export const DEFAULT_ASYNC_CONFIG = {
    snapshotInterval: 5, // 快照间隔（层）
    generationMode: 'pipeline', // AI 生成模式: 'pipeline' | 'raw'
    useIndependentApi: false, // 是否使用独立 API（false=主API, true=独立API）
    rawSystemPrompt: '你是一个模块数据提取助手。请从用户提供的文本中提取模块数据，使用 [模块名|键:值|键:值] 格式输出。只输出模块数据，不要输出其他内容。',
    rawUserPromptTemplate: '--- 楼层 {{mesId}} ({{senderType}}) ---\n{{messageText}}',
    showDebug: true, // 生成完成后是否弹出面板手动确认（false=自动存储）
    pushUserMessageAsLast: false, // 生成指令是否 push 进 chat 作为最后 user 消息（UI 隐藏）
    askPromptBeforeGenerate: false, // 点击生成按钮时是否弹出提示词编辑框（UI 隐藏）
    // 提示词组：[{ id, name, role, prompt, isDefault }]，默认含一条「仅输出 module_update」的组
    promptGroups: [
        {
            id: 'default',
            name: '默认',
            role: 'user',
            prompt: '停止一切角色扮演内容和模块的输出，仅输出以下要求的内容：\n输出最新一轮<content>的module_update内容',
            isDefault: true,
        },
    ],
    presetName: '', // 指定 ST OpenAI 预设（pipeline dryRun 组装时临时使用；空=用当前预设）
    customApi: { ...DEFAULT_CUSTOM_API },
    scopes: {}, // 按生成任务 scopeName 存放的按项覆写块：{ [scopeName]: { overrides: { ... } } }
    scopesMigrated: false, // 一次性将旧 module_config.async / image_config.async / generator.async 迁移进 async_config.scopes
};

/** 异步配置按项跟随的 5 个语义分组 */
export const ASYNC_OVERRIDE_GROUPS = ['generationMode', 'preset', 'api', 'model', 'showDebug'];

/**
 * 规范化单个 scope 的覆写记录（仅保留显式覆写的键，未出现的键跟随全局）
 * @param {Object} raw
 * @returns {{ overrides: Object }}
 */
export function normalizeScopeAsyncEntry(raw) {
    const srcOv = (raw && typeof raw === 'object' && raw.overrides && typeof raw.overrides === 'object')
        ? raw.overrides
        : {};
    const overrides = {};
    if (srcOv.generationMode !== undefined) {
        overrides.generationMode = normalizeGenerationMode(srcOv.generationMode);
    }
    if (srcOv.presetName !== undefined) {
        overrides.presetName = String(srcOv.presetName || '');
    }
    if (srcOv.useIndependentApi !== undefined || srcOv.customApi !== undefined) {
        overrides.useIndependentApi = srcOv.useIndependentApi === true;
        overrides.customApi = normalizeCustomApi(srcOv.customApi);
    }
    if (srcOv.model !== undefined) {
        overrides.model = String(srcOv.model || '').trim();
    }
    if (srcOv.showDebug !== undefined) {
        overrides.showDebug = srcOv.showDebug !== false;
    }
    return { overrides };
}

/**
 * 规范化 scopes 映射（仅保留存在至少一项覆写的 scope；或显式传入空对象时过滤掉无覆写项）
 * @param {Object} rawScopes
 * @returns {Object}
 */
export function normalizeAsyncScopes(rawScopes) {
    const out = {};
    if (!rawScopes || typeof rawScopes !== 'object') return out;
    for (const [rawKey, entry] of Object.entries(rawScopes)) {
        const key = String(rawKey || '').trim();
        if (!key) continue;
        const norm = normalizeScopeAsyncEntry(entry);
        if (Object.keys(norm.overrides).length > 0) {
            out[key] = norm;
        }
    }
    return out;
}

/** 判断指定 scope 在某分组是否启用了「单独覆写」 */
export function isScopeGroupOverridden(scopeEntry, groupKey) {
    const ov = scopeEntry?.overrides;
    if (!ov || typeof ov !== 'object') return false;
    if (groupKey === 'generationMode') return ov.generationMode !== undefined;
    if (groupKey === 'preset') return ov.presetName !== undefined;
    if (groupKey === 'api') return ov.useIndependentApi !== undefined || ov.customApi !== undefined;
    if (groupKey === 'model') return ov.model !== undefined;
    if (groupKey === 'showDebug') return ov.showDebug !== undefined;
    return false;
}

/** 获取指定 scope 当前已启用的覆写分组列表 */
export function getScopeOverriddenGroups(scopeEntry) {
    return ASYNC_OVERRIDE_GROUPS.filter(g => isScopeGroupOverridden(scopeEntry, g));
}

/**
 * 切换指定 scope 某分组的「单独覆写 / 跟随全局」状态
 * 开启覆写时用当前全局配置作为初始值；关闭时删除该分组覆写键。
 * @param {Object} scopeEntry
 * @param {'generationMode'|'preset'|'api'|'model'|'showDebug'} groupKey
 * @param {boolean} overridden
 * @param {Object} [globalCfg]
 * @returns {{ overrides: Object }}
 */
export function setScopeGroupOverride(scopeEntry, groupKey, overridden, globalCfg = null) {
    const entry = (scopeEntry && typeof scopeEntry === 'object') ? scopeEntry : { overrides: {} };
    if (!entry.overrides || typeof entry.overrides !== 'object') entry.overrides = {};
    const ov = entry.overrides;
    const g = normalizeAsyncConfig(globalCfg || {});

    if (groupKey === 'generationMode') {
        if (overridden) ov.generationMode = ov.generationMode ?? g.generationMode;
        else delete ov.generationMode;
    } else if (groupKey === 'preset') {
        if (overridden) ov.presetName = ov.presetName !== undefined ? ov.presetName : (g.presetName || '');
        else delete ov.presetName;
    } else if (groupKey === 'api') {
        if (overridden) {
            if (ov.useIndependentApi === undefined) ov.useIndependentApi = g.useIndependentApi === true;
            if (!ov.customApi || typeof ov.customApi !== 'object') {
                ov.customApi = JSON.parse(JSON.stringify(g.customApi || DEFAULT_CUSTOM_API));
            }
        } else {
            delete ov.useIndependentApi;
            delete ov.customApi;
        }
    } else if (groupKey === 'model') {
        if (overridden) {
            ov.model = ov.model !== undefined ? ov.model : String(ov.customApi?.model || g.customApi?.model || '').trim();
        } else {
            delete ov.model;
        }
    } else if (groupKey === 'showDebug') {
        if (overridden) ov.showDebug = ov.showDebug !== undefined ? ov.showDebug : (g.showDebug !== false);
        else delete ov.showDebug;
    }
    return entry;
}

/**
 * 零 ST 依赖核心：按「全局默认 + async_config.scopes 按项覆写 + 领域开关」解析生效异步配置
 * @param {Object} globalCfg
 * @param {string} [scopeName='modules']
 * @param {{ moduleAsync?: Object|null, imageConfig?: Object|null, voiceConfig?: Object|null }} [domainConfigs]
 * @returns {Object}
 */
export function resolveScopeAsyncConfigCore(globalCfg, scopeName = 'modules', { moduleAsync = null, imageConfig = null, voiceConfig = null } = {}) {
    const normGlobal = normalizeAsyncConfig(globalCfg);
    const { scopes, scopesMigrated, ...flatGlobal } = normGlobal;
    const resolved = {
        ...flatGlobal,
        customApi: normalizeCustomApi(flatGlobal.customApi),
    };

    const scopeKey = String(scopeName || 'modules').trim() || 'modules';
    const ov = scopes?.[scopeKey]?.overrides || {};
    if (ov.generationMode !== undefined) {
        resolved.generationMode = normalizeGenerationMode(ov.generationMode);
    }
    if (ov.presetName !== undefined) {
        resolved.presetName = String(ov.presetName || '');
    }
    if (ov.useIndependentApi !== undefined || ov.customApi !== undefined) {
        const nextApi = normalizeCustomApi(ov.customApi);
        if (!nextApi.model && resolved.customApi?.model) {
            nextApi.model = resolved.customApi.model;
        }
        resolved.useIndependentApi = ov.useIndependentApi === true;
        resolved.customApi = nextApi;
    }
    if (ov.model !== undefined) {
        resolved.customApi = {
            ...resolved.customApi,
            model: String(ov.model || '').trim(),
        };
    }
    if (ov.showDebug !== undefined) {
        resolved.showDebug = ov.showDebug !== false;
    }

    if (scopeKey === 'modules') {
        resolved.enabled = moduleAsync?.enabled === true;
        resolved.autoGenerateOnMessageEnd = moduleAsync?.autoGenerateOnMessageEnd !== false;
        resolved.autoGenerateTrigger = ['always', 'tailCheck'].includes(moduleAsync?.autoGenerateTrigger)
            ? moduleAsync.autoGenerateTrigger
            : 'always';
    } else if (scopeKey === 'images') {
        resolved.enabled = imageConfig?.enabled === true;
        resolved.autoGenerateOnMessageEnd = imageConfig?.prompt?.autoGenerateOnMessageEnd === true;
        resolved.autoGenerateTrigger = ['always', 'tailCheck'].includes(imageConfig?.prompt?.autoGenerateTrigger)
            ? imageConfig.prompt.autoGenerateTrigger
            : 'always';
    } else if (scopeKey === 'voices') {
        resolved.enabled = voiceConfig?.enabled === true;
        resolved.autoGenerateOnMessageEnd = false;
        resolved.autoGenerateTrigger = 'always';
    }

    return resolved;
}

/**
 * 一次性幂等迁移：将旧版随域存储且 followGlobal=false 的异步配置块迁移进 async_config.scopes
 * @param {Object} globalCfg
 * @param {{ moduleAsync?: Object|null, imageConfig?: Object|null, generators?: Array<Object> }} [legacy]
 * @returns {{ config: Object, migrated: boolean }}
 */
export function migrateLegacyScopeAsyncCore(globalCfg, { moduleAsync = null, imageConfig = null, generators = [] } = {}) {
    if (globalCfg?.scopesMigrated === true) {
        return { config: normalizeAsyncConfig(globalCfg), migrated: false };
    }

    const next = normalizeAsyncConfig(globalCfg);
    const nextScopes = { ...(next.scopes || {}) };

    const migrateOne = (scopeName, legacyBlock) => {
        if (!scopeName || !legacyBlock || typeof legacyBlock !== 'object') return;
        if (legacyBlock.followGlobal !== false) return;
        if (nextScopes[scopeName] && Object.keys(nextScopes[scopeName].overrides || {}).length > 0) return;

        const ov = {};
        if (legacyBlock.generationMode && legacyBlock.generationMode !== next.generationMode) {
            ov.generationMode = normalizeGenerationMode(legacyBlock.generationMode);
        }
        const legPreset = String(legacyBlock.presetName || '');
        if (legPreset !== next.presetName) {
            ov.presetName = legPreset;
        }
        const legIndApi = legacyBlock.useIndependentApi === true;
        const legApi = normalizeCustomApi(legacyBlock.customApi);
        if (legIndApi || legIndApi !== next.useIndependentApi || JSON.stringify(legApi) !== JSON.stringify(next.customApi)) {
            if (legIndApi || legApi.apiurl || legApi.key || legApi.secretId || legApi.model) {
                ov.useIndependentApi = legIndApi;
                ov.customApi = legApi;
            }
        }
        const legShowDebug = legacyBlock.showDebug !== false;
        if (legShowDebug !== next.showDebug) {
            ov.showDebug = legShowDebug;
        }
        if (Object.keys(ov).length > 0) {
            nextScopes[scopeName] = normalizeScopeAsyncEntry({ overrides: ov });
        }
    };

    migrateOne('modules', moduleAsync);
    migrateOne('images', imageConfig?.async);
    if (Array.isArray(generators)) {
        for (const g of generators) {
            if (g && g.name && g.async) {
                migrateOne(g.name, g.async);
            }
        }
    }

    next.scopes = normalizeAsyncScopes(nextScopes);
    next.scopesMigrated = true;
    return { config: next, migrated: true };
}

/**
 * 模块域异步配置默认块（module_config.async）
 * enabled 是模块唯一异步开关；followGlobal=true 时其余字段忽略，直接使用全局值。
 */
export const DEFAULT_MODULE_ASYNC = {
    enabled: false,
    followGlobal: true,
    generationMode: 'pipeline',
    useIndependentApi: false,
    showDebug: true,
    pushUserMessageAsLast: false,
    askPromptBeforeGenerate: false,
    presetName: '',
    customApi: { ...DEFAULT_CUSTOM_API },
    autoGenerateOnMessageEnd: true, // MESSAGE_RECEIVED 时自动触发模块生成
    autoGenerateTrigger: 'always', // 'always' | 'tailCheck'（仅正文完整收尾时生成）
    promptGroups: [], // ⚠️ 旧字段（模块本地提示词组，只读兼容；迁移后清空，改用提示词库引用）
    promptGroupIds: [], // 引用的提示词库组 id 列表
    defaultPromptId: '', // 默认提示词库条目 id（模块弹窗默认 + 自动生成用）
};

/**
 * 生成内容域的异步配置默认块（generator_config.generators[i].async）
 * 生成内容没有独立异步开关，是否出现沿用 generator.enabled。
 */
export const DEFAULT_GENERATOR_ASYNC = {
    followGlobal: true,
    generationMode: 'pipeline',
    useIndependentApi: false,
    showDebug: true,
    pushUserMessageAsLast: false,
    askPromptBeforeGenerate: false,
    presetName: '',
    customApi: { ...DEFAULT_CUSTOM_API },
    promptGroups: [], // ⚠️ 旧字段（只读兼容；迁移后清空）
};

/** 字符串数组归一（去空、去重、保序） */
export function normalizeIdArray(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    const seen = new Set();
    for (const raw of list) {
        const id = String(raw ?? '').trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push(id);
    }
    return out;
}

/**
 * 规范化提示词组数组
 * @param {Array} groups
 * @returns {Array}
 */
export function normalizePromptGroups(groups) {
    const list = Array.isArray(groups) ? groups : [];
    const normalized = list.map((g, i) => ({
        id: String(g?.id ?? `pg_${Date.now()}_${i}`),
        name: String(g?.name || ''),
        role: ['user', 'assistant', 'system'].includes(g?.role) ? g.role : 'user',
        prompt: String(g?.prompt || ''),
        isDefault: !!g?.isDefault,
    }));
    // 只有一组 → 自动设为默认
    if (normalized.length === 1) normalized[0].isDefault = true;
    return normalized;
}

/**
 * 规范化独立 API 配置（密钥双轨互斥，secretId 优先）
 * @param {Object} api
 * @returns {Object}
 */
export function normalizeCustomApi(api) {
    const src = api && typeof api === 'object' ? api : {};
    const secretId = String(src.secretId || '');
    const key = secretId ? '' : String(src.key || '');
    return {
        apiurl: String(src.apiurl || ''),
        secretId,
        key,
        model: String(src.model || ''),
        source: ['openai', 'claude', 'custom'].includes(src.source) ? src.source : 'openai',
        temperature: typeof src.temperature === 'number' ? src.temperature : 0.3,
        max_tokens: typeof src.max_tokens === 'number' ? src.max_tokens : 0,
    };
}

function normalizeGenerationMode(mode) {
    return mode === 'raw' ? 'raw' : 'pipeline';
}

/**
 * 规范化全局异步配置
 * @param {Object} config
 * @returns {Object}
 */
export function normalizeAsyncConfig(config) {
    const base = { ...DEFAULT_ASYNC_CONFIG, ...(config && typeof config === 'object' ? config : {}) };
    const interval = Number(base.snapshotInterval);
    return {
        snapshotInterval: Number.isFinite(interval) ? Math.max(1, Math.floor(interval)) : 5,
        generationMode: normalizeGenerationMode(base.generationMode),
        useIndependentApi: base.useIndependentApi === true,
        rawSystemPrompt: String(base.rawSystemPrompt ?? ''),
        rawUserPromptTemplate: String(base.rawUserPromptTemplate ?? ''),
        showDebug: base.showDebug !== false,
        pushUserMessageAsLast: base.pushUserMessageAsLast === true,
        askPromptBeforeGenerate: base.askPromptBeforeGenerate === true,
        promptGroups: normalizePromptGroups(base.promptGroups),
        presetName: String(base.presetName || ''),
        customApi: normalizeCustomApi(base.customApi),
        scopes: normalizeAsyncScopes(base.scopes),
        scopesMigrated: base.scopesMigrated === true,
    };
}

/**
 * 创建独立的默认全局异步配置（深拷贝提示词组）
 * @returns {Object}
 */
export function defaultAsyncConfig() {
    return {
        ...DEFAULT_ASYNC_CONFIG,
        promptGroups: DEFAULT_ASYNC_CONFIG.promptGroups.map(g => ({ ...g })),
        customApi: { ...DEFAULT_CUSTOM_API },
        scopes: {},
        scopesMigrated: false,
    };
}

/**
 * 规范化模块域异步配置
 * @param {Object} config
 * @returns {Object}
 */
export function normalizeModuleAsync(config) {
    const base = { ...DEFAULT_MODULE_ASYNC, ...(config && typeof config === 'object' ? config : {}) };
    return {
        enabled: base.enabled === true,
        followGlobal: base.followGlobal !== false,
        generationMode: normalizeGenerationMode(base.generationMode),
        useIndependentApi: base.useIndependentApi === true,
        showDebug: base.showDebug !== false,
        pushUserMessageAsLast: base.pushUserMessageAsLast === true,
        askPromptBeforeGenerate: base.askPromptBeforeGenerate === true,
        presetName: String(base.presetName || ''),
        customApi: normalizeCustomApi(base.customApi),
        autoGenerateOnMessageEnd: base.autoGenerateOnMessageEnd !== false,
        autoGenerateTrigger: ['always', 'tailCheck'].includes(base.autoGenerateTrigger) ? base.autoGenerateTrigger : 'always',
        promptGroups: normalizePromptGroups(base.promptGroups),
        promptGroupIds: normalizeIdArray(base.promptGroupIds),
        defaultPromptId: String(base.defaultPromptId || ''),
    };
}

/**
 * 规范化生成内容域异步配置
 * @param {Object} config
 * @param {string} [legacyPresetName] 旧版 generator.presetName（迁移到 async.presetName）
 * @returns {Object}
 */
export function normalizeGeneratorAsync(config, legacyPresetName = '') {
    const base = { ...DEFAULT_GENERATOR_ASYNC, ...(config && typeof config === 'object' ? config : {}) };
    return {
        followGlobal: base.followGlobal !== false,
        generationMode: normalizeGenerationMode(base.generationMode),
        useIndependentApi: base.useIndependentApi === true,
        showDebug: base.showDebug !== false,
        pushUserMessageAsLast: base.pushUserMessageAsLast === true,
        askPromptBeforeGenerate: base.askPromptBeforeGenerate === true,
        presetName: String(base.presetName || legacyPresetName || ''),
        customApi: normalizeCustomApi(base.customApi),
        promptGroups: normalizePromptGroups(base.promptGroups),
    };
}

/**
 * 验证全局异步配置（仅类型告警，不阻断保存）
 * @param {Object} config
 * @returns {{isValid: boolean, errors: Array, warnings: Array}}
 */
export function validateAsyncConfig(config) {
    const errors = [];
    const warnings = [];
    if (!config || typeof config !== 'object') {
        errors.push('异步配置为空或不是对象');
        return { isValid: false, errors, warnings };
    }
    if (config.snapshotInterval !== undefined && typeof config.snapshotInterval !== 'number') {
        warnings.push('snapshotInterval 应为数字');
    }
    if (config.generationMode !== undefined && !['pipeline', 'raw'].includes(config.generationMode)) {
        warnings.push('generationMode 应为 pipeline 或 raw');
    }
    if (config.promptGroups !== undefined && !Array.isArray(config.promptGroups)) {
        warnings.push('promptGroups 应为数组');
    }
    if (config.customApi !== undefined && typeof config.customApi !== 'object') {
        warnings.push('customApi 应为对象');
    }
    return { isValid: errors.length === 0, errors, warnings };
}
