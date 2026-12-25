// 模块配置模板 - 定义标准的模块JSON配置结构
import { normalizeModuleAsync } from './asyncConfigTemplate.js';
import { createModuleId, getModulePromptOrder, getModuleDisplayOrder } from './moduleIdentityCore.js';

// 所有保存、导入导出操作都基于此模板进行验证
export const CONFIG_CONSTANTS = {
    // 配置版本
    version: '1.0.0',
};

/** 三态模式 key */
export const PROMPT_MODES = ['sync', 'async-body', 'async-alone'];

/**
 * 规范化「三态 × 前置/后置/tag」提示词结构。
 * 兼容旧字符串（作为 sync.pre 迁移）。
 * 新结构：{ sync:{pre,post,tag}, 'async-body':{pre,post,tag}, 'async-alone':{pre,post,tag} }
 * @param {string|Object} value 旧字符串或新结构对象
 * @param {string} [defaultTag] 缺省 tag（tag 未显式配置时填充；显式空字符串保留为空）
 * @returns {Object} { sync:{pre,post,tag}, 'async-body':{pre,post,tag}, 'async-alone':{pre,post,tag} }
 */
export function normalizeTristatePrompt(value, defaultTag = '') {
    const empty = { pre: '', post: '', tag: defaultTag };
    const out = {
        sync: { ...empty },
        'async-body': { ...empty },
        'async-alone': { ...empty },
    };
    if (typeof value === 'string') {
        // 旧格式：字符串 → sync.pre
        out.sync.pre = value;
        return out;
    }
    if (value && typeof value === 'object') {
        for (const mode of PROMPT_MODES) {
            const part = value[mode];
            if (typeof part === 'string') {
                // 部分迁移态：{ sync: '...' } 字符串
                out[mode].pre = part;
            } else if (part && typeof part === 'object') {
                out[mode].pre = typeof part.pre === 'string' ? part.pre : '';
                out[mode].post = typeof part.post === 'string' ? part.post : '';
                out[mode].tag = typeof part.tag === 'string' ? part.tag : defaultTag;
            }
        }
    }
    return out;
}

/**
 * 创建「三态 × 前置/后置/tag」结构，tag 三态统一填充。
 * @param {string} [tag] 包裹标签（空=生成时不输出 <tag> 包裹）
 * @returns {Object}
 */
export function tristatePrompt(tag = '') {
    return normalizeTristatePrompt(null, tag);
}

/** 空的三态×前后置结构（DEFAULT_CONFIG_VALUES 用） */
export function emptyTristatePrompt() {
    return normalizeTristatePrompt('');
}

// 异步配置（全局默认值 / 模块域块）已拆分到 asyncConfigTemplate.js：
//   - async_config（顶层）：全局默认值 + 全局提示词组
//   - module_config.async：模块开关 + 跟随全局 + 覆写 + 模块自己的提示词组

/**
 * 宏注入条目默认值（module_config.inject.entries）。
 * key 与宏一一对应：prompt / order / guide / data = 扁平宏 ccore_module_*，perFloor = 倒数楼层变更。
 * 走「世界书宏」还是「自动注入」由顶层 injectMode 决定，条目本身只管启用与位置参数。
 */
export const DEFAULT_MACRO_INJECT_ENTRIES = {
    prompt: { enabled: true, order: 9997, position: 1, depth: 2, role: 0, scan: false },
    order: { enabled: true, order: 9999, position: 1, depth: 2, role: 0, scan: false },
    guide: { enabled: true, order: 9998, position: 1, depth: 1, role: 0, scan: false },
    // 模块数据对齐世界书里的同一条目（order 2 / 超大 depth）：压到上下文最前，不占「近处」。
    // 自动注入的 depth 与世界书 @D 同义（0 = 最后一条消息），因此超大 depth = 最顶部。
    data: { enabled: true, order: 2, position: 1, depth: 9998, role: 0, scan: false },
    perFloor: { enabled: false, order: 0, position: 1, depth: 0, role: 2, scan: false },
};

/**
 * 规范化宏注入配置（module_config.inject）。
 * @param {Object|null} raw
 * @returns {{injectMode:'macro'|'extension', entries:Object}}
 */
export function normalizeMacroInject(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const srcEntries = src.entries && typeof src.entries === 'object' ? src.entries : {};
    const entries = {};
    for (const [key, def] of Object.entries(DEFAULT_MACRO_INJECT_ENTRIES)) {
        const e = srcEntries[key] && typeof srcEntries[key] === 'object' ? srcEntries[key] : {};
        entries[key] = {
            enabled: e.enabled !== undefined ? !!e.enabled : def.enabled,
            order: Number.isFinite(Number(e.order)) ? Math.trunc(Number(e.order)) : def.order,
            position: [0, 1, 2].includes(Number(e.position)) ? Math.trunc(Number(e.position)) : def.position,
            depth: Number.isFinite(Number(e.depth)) ? Math.max(0, Math.trunc(Number(e.depth))) : def.depth,
            role: [0, 1, 2].includes(Number(e.role)) ? Math.trunc(Number(e.role)) : def.role,
            scan: e.scan !== undefined ? !!e.scan : def.scan,
        };
    }
    // 总开关：extension=自动注入（默认，扩展经 setExtensionPrompt 直注）/ macro=世界书宏
    const injectMode = src.injectMode === 'macro' ? 'macro' : 'extension';
    return { injectMode, entries };
}

/**
 * 模块配置模板对象
 * 定义了完整的模块配置结构，包括模块和变量的所有字段
 */
export const MODULE_CONFIG_TEMPLATE = {
    // 配置版本
    version: CONFIG_CONSTANTS.version,

    // 最后更新时间
    lastUpdated: new Date().toISOString(),

    // 全局设置
    globalSettings: {
        moduleTag: {
            type: 'string',
            default: 'module',
            description: '模块标签'
        },
        moduleUpdateTag: {
            type: 'string',
            default: 'module_update',
            description: '模块更新标签'
        },
        compatibleModuleTags: {
            type: 'array',
            default: ['module', 'modules'],
            description: '兼容更新标签，从左到右'
        },
        cotTags: {
            type: 'array',
            default: [],
            description: '思维链标签，从左到右'
        },
        contentTag: {
            type: 'array',
            default: [],
            description: '正文标签，从左到右'
        },
        contentRemainLayers: {
            type: 'number',
            default: 6,
            description: '正文保留层数'
        },
        // 核心原则提示词（三态×前置/后置/tag结构，normalizeTristatePrompt 规范化）
        prompt: {
            type: 'object',
            default: tristatePrompt('module_generate_rule'),
            description: '{{CONTINUITY_PROMPT}}前置/后置/tag提示词（三态）'
        },
        // 通用格式描述提示词
        orderPrompt: {
            type: 'object',
            default: tristatePrompt('module_output_rule'),
            description: '{{CONTINUITY_ORDER}}前置/后置/tag提示词（三态）'
        },
        usagePrompt: {
            type: 'object',
            default: tristatePrompt('module_data_usage_guide'),
            description: '{{CONTINUITY_USAGE_GUIDE}}前置/后置/tag提示词（三态）'
        },
        moduleDataPrompt: {
            type: 'object',
            default: tristatePrompt('module_data'),
            description: '{{CONTINUITY_MODULE_DATA}}前置/后置/tag提示词（三态）'
        },
        externalStyles: {
            type: 'string',
            default: '${customStyles}',
            description: '外部CSS/HTML样式'
        },
        containerStyles: {
            type: 'string',
            default: '${customStyles}',
            description: '消息内CSS/HTML样式'
        },
        bottomStyles: {
            type: 'string',
            default: '${customStyles}',
            description: '底部CSS/HTML样式'
        },
        timeFormat: {
            type: 'string',
            default: '${year}-${month}-${day} ${weekday} ${hour}:${minute}:${second}',
            description: '时间格式，例如：${year}-${month}-${day} ${weekday} ${hour}:${minute}:${second}'
        },
        timeline: {
            type: 'object',
            default: { moduleNames: ['sum'] },
            description: '时间线（阅读器抽屉）参与提取的模块名白名单'
        },
    },

    // 模块数组
    modules: [
        {
            // 模块基本信息
            id: {
                type: 'string',
                required: true,
                description: '模块唯一标识符'
            },
            name: {
                type: 'string',
                required: true,
                description: '模块名称（英文标识）'
            },
            displayName: {
                type: 'string',
                required: true,
                description: '模块显示名称（中文）'
            },
            enabled: {
                type: 'boolean',
                default: true,
                description: '模块是否启用'
            },
            archived: {
                type: 'boolean',
                default: false,
                description: '模块是否已归档（归档后停用提示词与生成，老聊天历史条目仍可按样式渲染）'
            },
            promptOrder: {
                type: 'number',
                default: 0,
                description: '模块在提示词与 MODULE_DATA 中的独立排序值（缺省回退 order）'
            },
            displayOrder: {
                type: 'number',
                default: 0,
                description: '模块在汇总看板与消息底部样式中的独立排序值（缺省回退 order）'
            },

            // 模块配置
            prompt: {
                type: 'string',
                default: '',
                description: '模块提示词'
            },
            timingPrompt: {
                type: 'string',
                default: '',
                description: '时机提示词'
            },
            contentPrompt: {
                type: 'string',
                default: '',
                description: '内容提示词'
            },
            positionPrompt: {
                type: 'string',
                default: '',
                description: '顺序提示词'
            },

            // 输出设置
            outputPosition: {
                type: 'string',
                enum: ['body', 'body_start', 'body_dynamic', 'body_end', 'body_start', 'body_end', 'body_surround', 'after_body', 'embedded', 'specific_position', 'custom'], // todo custom可以考虑找个时间实现
                default: 'after_body',
                description: '输出位置'
            },
            outputMode: {
                type: 'string',
                enum: ['full', 'incremental'],
                default: 'full',
                description: '输出模式'
            },

            // 范围设置
            rangeMode: {
                type: 'string',
                enum: ['unlimited', 'specified', 'range'],
                default: 'specified',
                description: '范围模式'
            },
            itemMin: {
                type: 'number',
                default: 0,
                description: '最小值（范围模式使用）'
            },
            itemMax: {
                type: 'number',
                default: 1,
                description: '最大值/指定值'
            },

            // 高级设置
            compatibleModuleNames: {
                type: 'array',
                default: [],
                description: '兼容模块名称（逗号分隔）'
            },
            timeReferenceStandard: {
                type: 'boolean',
                default: false,
                description: '时间参考标准（是否使用标准时间格式）'
            },
            retainLayers: {
                type: 'number',
                default: -1,
                description: '保留层数（-1表示不限制）'
            },
            retainGroupBy: {
                type: 'string',
                default: '',
                description: '保留分组变量名（单变量）：retainMode=variable 时按该变量值分组，各组独立保留 retainCount 条（如 sender 按角色分组）。空=不分组'
            },
            retainLayerBasis: {
                type: 'string',
                default: 'chat',
                description: '保留层数的「层」口径（retainMode=floor 时生效）：chat=聊天最新楼层；module=本模块最大楼层；module-appearance=本模块最近 N 个出现楼层'
            },
            sortPriority: {
                type: 'string',
                default: 'auto',
                description: '排序优先级：auto=现状混合；identifier=主/副键优先；floor=楼层优先'
            },
            isExternalDisplay: {
                type: 'boolean',
                default: false,
                description: '是否在外部显示模块'
            },
            includeInModuleData: {
                type: 'boolean',
                default: true,
                description: '是否包含在 {{CONTINUITY_MODULE_DATA}} 汇总提示词中（仅全量模块生效，增量模块始终包含）'
            },
            externalStyles: {
                type: 'string',
                default: '',
                description: '外置容器CSS/HTML样式，用于包裹所有模块条目，支持多行代码和${customStyles}变量引用'
            },
            containerStyles: {
                type: 'string',
                default: '',
                description: '容器CSS/HTML样式，用于包裹所有模块条目，支持多行代码和${customStyles}变量引用'
            },
            customStyles: {
                type: 'string',
                default: '',
                description: '自定义CSS/HTML样式，用于每条模块条目，支持多行代码'
            },

            // 变量数组
            variables: [
                {
                    // 变量基本信息
                    id: {
                        type: 'string',
                        required: true,
                        description: '变量唯一标识符'
                    },
                    name: {
                        type: 'string',
                        required: true,
                        description: '变量名称（英文标识）'
                    },
                    displayName: {
                        type: 'string',
                        required: true,
                        description: '变量显示名称（中文）'
                    },
                    enabled: {
                        type: 'boolean',
                        default: true,
                        description: '变量是否启用'
                    },
                    description: {
                        type: 'string',
                        default: '',
                        description: '变量描述'
                    },
                    usagePrompt: {
                        type: 'string',
                        default: '',
                        description: '变量使用指导（异步跟随正文 USAGE_GUIDE 增强用：告诉 AI 该 key 是什么、如何使用）'
                    },

                    // // 变量类型设置
                    // type: {
                    //     type: 'string',
                    //     enum: ['text', 'number', 'boolean', 'select'],
                    //     default: 'text',
                    //     description: '变量类型'
                    // },
                    // defaultValue: {
                    //     type: 'string',
                    //     default: '',
                    //     description: '默认值'
                    // },

                    // 标识符设置
                    isIdentifier: {
                        type: 'boolean',
                        default: false,
                        description: '是否为主标识符'
                    },
                    isBackupIdentifier: {
                        type: 'boolean',
                        default: false,
                        description: '是否为备用标识符'
                    },

                    // 高级设置
                    compatibleVariableNames: {
                        type: 'array',
                        default: [],
                        description: '兼容变量名称别名（逗号分隔）'
                    },
                    isHideCondition: {
                        type: 'boolean',
                        default: false,
                        description: '是否为隐藏条件变量'
                    },
                    hideConditionValues: {
                        type: 'array',
                        default: [],
                        description: '隐藏条件值（逗号分隔）'
                    },
                    isNormalize: {
                        type: 'boolean',
                        default: false,
                        description: '是否进行规范化处理（去掉变量值中的 - 符号）'
                    },
                    // required: {
                    //     type: 'boolean',
                    //     default: false,
                    //     description: '是否必填'
                    // },
                    customStyles: {
                        type: 'string',
                        default: '',
                        description: '变量级自定义CSS/HTML样式，支持多行代码'
                    },

                    // // 选择类型特有设置
                    // options: {
                    //     type: 'array',
                    //     default: [],
                    //     description: '选项列表（仅select类型使用）'
                    // }
                }
            ]
        }
    ]
};

/**
 * 默认配置值
 */
export const DEFAULT_CONFIG_VALUES = {
    enabled: true,
    metadata: {
        version: CONFIG_CONSTANTS.version,
        lastUpdated: new Date().toISOString(),
        source: "ST-Continuity-Core",
    },
    globalSettings: {
        prompt: tristatePrompt('module_generate_rule'),
        orderPrompt: tristatePrompt('module_output_rule'),
        usagePrompt: tristatePrompt('module_data_usage_guide'),
        moduleDataPrompt: tristatePrompt('module_data'),
        // 时间线（阅读器抽屉）：参与提取的模块名白名单
        timeline: { moduleNames: ['sum'] },
    },
    modules: [],
    async: normalizeModuleAsync(null),
    // 宏注入：总开关 + 逐宏位置参数（世界书宏 / setExtensionPrompt 自动注入）
    inject: normalizeMacroInject(null),
};


/**
 * 验证配置是否符合模板规范
 * @param {Object} config 要验证的配置对象
 * @returns {Object} 验证结果 { isValid: boolean, errors: Array, warnings: Array }
 */
export function validateConfig(config) {
    const errors = [];
    const warnings = [];

    // 检查必需字段
    if (!config) {
        errors.push('配置对象为空');
        return { isValid: false, errors, warnings };
    }

    // 根据导出选项判断是否需要验证modules
    const exportOptions = config.metadata?.exportOptions;
    const shouldValidateModules = !exportOptions || exportOptions.exportModuleConfig !== false;

    if (shouldValidateModules && (!config.modules || !Array.isArray(config.modules))) {
        errors.push('配置缺少modules数组或modules不是数组');
        return { isValid: false, errors, warnings };
    }

    // 验证每个模块（仅在需要验证模块时执行）
    if (shouldValidateModules && config.modules) {
        config.modules.forEach((module, index) => {
            const modulePrefix = `模块${index + 1}`;

            // 检查模块必需字段
            if (!module.name) {
                errors.push(`${modulePrefix}: 缺少name字段`);
            }

            if (!module.displayName) {
                warnings.push(`${modulePrefix}: 缺少displayName字段，将使用name作为显示名称`);
            }

            // 验证字段类型
            if (module.enabled !== undefined && typeof module.enabled !== 'boolean') {
                warnings.push(`${modulePrefix}: enabled字段应为布尔值`);
            }

            if (module.archived !== undefined && typeof module.archived !== 'boolean') {
                warnings.push(`${modulePrefix}: archived字段应为布尔值`);
            }

            if (module.promptOrder !== undefined && typeof module.promptOrder !== 'number') {
                warnings.push(`${modulePrefix}: promptOrder字段应为数字`);
            }

            if (module.displayOrder !== undefined && typeof module.displayOrder !== 'number') {
                warnings.push(`${modulePrefix}: displayOrder字段应为数字`);
            }

            if (module.retainLayers !== undefined && typeof module.retainLayers !== 'number') {
                warnings.push(`${modulePrefix}: retainLayers字段应为数字`);
            }

            const validRetainModes = ['floor', 'count', 'variable'];
            if (module.retainMode && !validRetainModes.includes(module.retainMode)) {
                warnings.push(`${modulePrefix}: retainMode应为 ${validRetainModes.join(', ')} 之一`);
            }

            if (module.retainCount !== undefined && typeof module.retainCount !== 'number') {
                warnings.push(`${modulePrefix}: retainCount字段应为数字`);
            }

            if (module.retainGroupBy !== undefined && typeof module.retainGroupBy !== 'string') {
                warnings.push(`${modulePrefix}: retainGroupBy字段应为字符串`);
            }

            const validRetainLayerBasis = ['chat', 'module', 'module-appearance'];
            if (module.retainLayerBasis && !validRetainLayerBasis.includes(module.retainLayerBasis)) {
                warnings.push(`${modulePrefix}: retainLayerBasis应为 ${validRetainLayerBasis.join(', ')} 之一`);
            }

            const validSortPriorities = ['auto', 'identifier', 'floor'];
            if (module.sortPriority && !validSortPriorities.includes(module.sortPriority)) {
                warnings.push(`${modulePrefix}: sortPriority应为 ${validSortPriorities.join(', ')} 之一`);
            }

            if (module.summaryMode !== undefined && typeof module.summaryMode !== 'boolean') {
                warnings.push(`${modulePrefix}: summaryMode字段应为布尔值`);
            }

            if (module.timeReferenceStandard !== undefined && typeof module.timeReferenceStandard !== 'boolean') {
                warnings.push(`${modulePrefix}: timeReferenceStandard字段应为布尔值`);
            }

            if (module.isExternalDisplay !== undefined && typeof module.isExternalDisplay !== 'boolean') {
                warnings.push(`${modulePrefix}: isExternalDisplay字段应为布尔值`);
            }

            // 验证枚举值
            const validOutputPositions = ['body', 'body_start', 'body_dynamic', 'body_end', 'body_surround', 'after_body', 'embedded', 'specific_position', 'custom'];
            if (module.outputPosition && !validOutputPositions.includes(module.outputPosition)) {
                warnings.push(`${modulePrefix}: outputPosition应为 ${validOutputPositions.join(', ')} 之一`);
            }

            const validOutputModes = ['full', 'incremental'];
            if (module.outputMode && !validOutputModes.includes(module.outputMode)) {
                warnings.push(`${modulePrefix}: outputMode应为 ${validOutputModes.join(', ')} 之一`);
            }

            const validRangeModes = ['unlimited', 'specified', 'range'];
            if (module.rangeMode && !validRangeModes.includes(module.rangeMode)) {
                warnings.push(`${modulePrefix}: rangeMode应为 ${validRangeModes.join(', ')} 之一`);
            }

            // 验证变量
            if (module.variables && Array.isArray(module.variables)) {
                module.variables.forEach((variable, varIndex) => {
                    const varPrefix = `${modulePrefix} -> 变量${varIndex + 1}`;

                    if (!variable.name) {
                        warnings.push(`${varPrefix}: 缺少name字段`);
                    }

                    if (variable.isIdentifier !== undefined && typeof variable.isIdentifier !== 'boolean') {
                        warnings.push(`${varPrefix}: isIdentifier字段应为布尔值`);
                    }

                    // 验证字段类型
                    if (variable.enabled !== undefined && typeof variable.enabled !== 'boolean') {
                        warnings.push(`${varPrefix}: enabled字段应为布尔值`);
                    }

                    if (variable.isBackupIdentifier !== undefined && typeof variable.isBackupIdentifier !== 'boolean') {
                        warnings.push(`${varPrefix}: isBackupIdentifier字段应为布尔值`);
                    }

                    if (variable.keepFull !== undefined && typeof variable.keepFull !== 'boolean') {
                        warnings.push(`${varPrefix}: keepFull字段应为布尔值`);
                    }

                    if (variable.isHideCondition !== undefined && typeof variable.isHideCondition !== 'boolean') {
                        warnings.push(`${varPrefix}: isHideCondition字段应为布尔值`);
                    }
                });
            }
        });
    }

    return {
        isValid: errors.length === 0,
        errors,
        warnings
    };
}

/**
 * 规范化配置，填充缺失的默认值
 * @param {Object} config 要规范化的配置对象
 * @returns {Object} 规范化后的配置
 */
export function normalizeConfig(config, extension_config = null) {
    if (!config) {
        return { ...DEFAULT_CONFIG_VALUES };
    }

    const normalized = {
        enabled: config.enabled !== false,
        metadata: {
            // 导入规范化：extension_config 可能是外部导入的配置对象（非当前激活配置），
            // 不能走 configManager.getModuleDomainConfig()（只返回当前激活配置）。故直读。
            author: (extension_config && extension_config.module?.config?.author) ? extension_config.module.config.author : '',
            authorConfigVersion: (extension_config && extension_config.module?.config?.version) ? extension_config.module.config.version : '',
            version: DEFAULT_CONFIG_VALUES.metadata.version,
            lastUpdated: config.metadata?.lastUpdated || config.lastUpdated || new Date().toISOString(),
            source: config.metadata?.source || DEFAULT_CONFIG_VALUES.metadata.source
        },
        globalSettings: {
            moduleTag: config.globalSettings?.moduleTag || 'module',
            moduleUpdateTag: config.globalSettings?.moduleUpdateTag || 'module_update',
            compatibleModuleTags: config.globalSettings?.compatibleModuleTags || ['module', 'modules'],
            cotTags: config.globalSettings?.cotTags || [],
            contentTag: config.globalSettings?.contentTag || [],
            contentRemainLayers: config.globalSettings?.contentRemainLayers || 6,
            prompt: normalizeTristatePrompt(config.globalSettings?.prompt, 'module_generate_rule'),
            orderPrompt: normalizeTristatePrompt(config.globalSettings?.orderPrompt, 'module_output_rule'),
            usagePrompt: normalizeTristatePrompt(config.globalSettings?.usagePrompt, 'module_data_usage_guide'),
            moduleDataPrompt: normalizeTristatePrompt(config.globalSettings?.moduleDataPrompt, 'module_data'),
            externalStyles: config.globalSettings?.externalStyles || '${customStyles}',
            containerStyles: config.globalSettings?.containerStyles || '${customStyles}',
            bottomStyles: config.globalSettings?.bottomStyles || '${customStyles}',
            timeFormat: config.globalSettings?.timeFormat || '${year}-${month}-${day} ${weekday} ${hour}:${minute}:${second}',
            // 生成内容是否在消息底部内联展示（默认关闭，走「生成内容总览」面板查看）
            showGeneratorInMessages: config.globalSettings?.showGeneratorInMessages === true,
            // 时间线（阅读器抽屉）：参与提取的模块名白名单
            timeline: {
                moduleNames: Array.isArray(config.globalSettings?.timeline?.moduleNames)
                    ? config.globalSettings.timeline.moduleNames.map(n => String(n ?? '').trim()).filter(Boolean)
                    : ['sum'],
            },
        },
        modules: [],
        async: normalizeModuleAsync(config.async),
        inject: normalizeMacroInject(config.inject),
    };

    // 规范化每个模块
    if (Array.isArray(config.modules)) {
        const usedIds = new Set();
        normalized.modules = config.modules.map((module, index) => {
            const rawId = typeof module.id === 'string' ? module.id.trim() : '';
            const rawBuiltinKey = typeof module.builtinKey === 'string' ? module.builtinKey.trim() : '';
            let id = rawId && !usedIds.has(rawId) ? rawId : '';
            if (!id && rawBuiltinKey) {
                const candidate = `mod_builtin_${rawBuiltinKey}`;
                if (!usedIds.has(candidate)) id = candidate;
            }
            if (!id) {
                id = createModuleId();
                while (usedIds.has(id)) id = createModuleId();
            }
            usedIds.add(id);
            const order = module.order !== undefined && Number.isFinite(Number(module.order))
                ? Number(module.order)
                : index;
            const promptOrder = getModulePromptOrder(module, order);
            const displayOrder = getModuleDisplayOrder(module, order);
            return {
                id,
                name: module.name || '',
                displayName: module.displayName || '',
                ...(rawBuiltinKey ? { builtinKey: rawBuiltinKey } : {}),
                compatibleModuleNames: module.compatibleModuleNames || '',
                order,
                promptOrder,
                displayOrder,
                enabled: module.enabled !== undefined ? module.enabled : true,
                archived: module.archived === true,
                prompt: module.prompt || '',
                timingPrompt: module.timingPrompt || '',
                contentPrompt: module.contentPrompt || '',
                positionPrompt: module.positionPrompt || '',
                outputPosition: module.outputPosition || 'after_body',
                outputMode: module.outputMode || 'full',
                retainLayers: module.retainLayers !== undefined ? Number(module.retainLayers) : -1,
                retainMode: module.retainMode || 'floor', // 'floor' 按层数裁剪 | 'count' 按去重后条目数裁剪
                retainCount: module.retainCount !== undefined ? Number(module.retainCount) : -1,
                retainGroupBy: module.retainGroupBy || '', // 保留分组变量名（单变量），仅 retainMode=variable 时生效
                retainLayerBasis: module.retainLayerBasis || 'chat', // 保留层数口径，仅 retainMode=floor 时生效
                sortPriority: module.sortPriority || 'auto', // 排序优先级：auto | identifier | floor
                rangeMode: module.rangeMode || 'specified',
                itemMin: typeof module.itemMin === 'number' ? module.itemMin : 0,
                itemMax: typeof module.itemMax === 'number' ? module.itemMax : 1,
                timeReferenceStandard: module.timeReferenceStandard || false,
                isExternalDisplay: module.isExternalDisplay || false,
                includeInModuleData: module.includeInModuleData !== undefined ? module.includeInModuleData : true,
                summaryMode: module.summaryMode === true, // 摘要模式：MODULE_DATA 只输出主键+完整保留变量（省 token）
                externalStyles: module.externalStyles || '',
                containerStyles: module.containerStyles || '',
                customStyles: module.customStyles || '',
                variables: []
            };
        });

        // 规范化每个变量
        normalized.modules.forEach((module, index) => {
            if (config.modules[index].variables && Array.isArray(config.modules[index].variables)) {
                module.variables = config.modules[index].variables.map(variable => ({
                    // id: variable.id || generateId(),
                    name: variable.name || '',
                    displayName: variable.displayName || '',
                    compatibleVariableNames: variable.compatibleVariableNames || '',
                    description: variable.description || '',
                    usagePrompt: variable.usagePrompt || '',
                    enabled: variable.enabled !== undefined ? variable.enabled : true,
                    // type: variable.type || 'text',
                    // defaultValue: variable.defaultValue || '',
                    isIdentifier: variable.isIdentifier || false,
                    isBackupIdentifier: variable.isBackupIdentifier || false,
                    keepFull: variable.keepFull === true, // 完整保留：摘要模式下也完整发送该变量
                    isHideCondition: variable.isHideCondition || false,
                    hideConditionValues: variable.hideConditionValues || '',
                    // 规范化开关（默认不勾）。旧字段 isNoNormalize 在此一次性迁移：
                    // 旧配置里只有「备用标识符」原本会去 -，迁移后勾上以保持原行为；
                    // 其余变量（含主键 / id / time / log）一律默认不勾，需要时手动勾选。
                    // 迁移是幂等的：一旦写出 isNormalize，后续保存/加载都以它为准。
                    isNormalize: variable.isNormalize !== undefined
                        ? variable.isNormalize === true
                        : (variable.isNoNormalize !== undefined ? variable.isBackupIdentifier === true : false),
                    // required: variable.required || false,
                    customStyles: variable.customStyles || '',
                    // options: Array.isArray(variable.options) ? variable.options : []
                }));
            }
        });
    }

    return normalized;
}

/**
 * 生成唯一ID
 * @returns {string} 唯一标识符
 */
function generateId() {
    return 'id_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
}

/**
 * 创建新的空配置
 * @returns {Object} 新的空配置对象
 */
export function createEmptyConfig() {
    return { ...DEFAULT_CONFIG_VALUES };
}

/**
 * 获取配置模板的JSON Schema
 * @returns {Object} JSON Schema对象
 */
export function getConfigSchema() {
    return {
        $schema: 'http://json-schema.org/draft-07/schema#',
        title: 'ST-Continuity-Core 模块配置',
        description: 'ST-Continuity-Core 扩展的模块配置模板',
        type: 'object',
        properties: {
            version: {
                type: 'string',
                description: '配置版本'
            },
            lastUpdated: {
                type: 'string',
                format: 'date-time',
                description: '最后更新时间'
            },
            globalSettings: {
                type: 'object',
                properties: {
                    prompt: {
                        type: 'string',
                        description: '核心原则提示词'
                    },
                    orderPrompt: {
                        type: 'string',
                        description: '通用格式描述提示词'
                    }
                }
            },
            modules: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        name: {
                            type: 'string',
                            description: '模块名称'
                        },
                        displayName: {
                            type: 'string',
                            description: '模块显示名称'
                        },
                        enabled: {
                            type: 'boolean',
                            description: '模块是否启用'
                        }
                        // 其他字段可以继续定义...
                    },
                    required: ['name']
                }
            }
        },
        required: ['modules']
    };
}
