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
};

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
