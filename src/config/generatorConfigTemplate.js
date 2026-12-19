// 生成内容配置模板 - 定义生成内容（小剧场、角色心理等）的JSON配置结构
// 独立于 module_config，存储在 extension_settings[extensionName]['generator_config']
import { normalizeGeneratorAsync, normalizeIdArray } from './asyncConfigTemplate.js';
import { isSpecialGenerator } from '../core/floorVersionModel.js';

export const GENERATOR_CONFIG_CONSTANTS = {
    version: '1.0.0',
};

/**
 * 生成内容配置模板对象
 * 定义了生成内容配置的完整结构
 */
export const GENERATOR_CONFIG_TEMPLATE = {
    version: GENERATOR_CONFIG_CONSTANTS.version,
    lastUpdated: new Date().toISOString(),

    // 生成内容配置数组
    generators: [
        {
            id: {
                type: 'number',
                required: true,
                description: '排序用数字,可变'
            },
            name: {
                type: 'string',
                required: true,
                description: '唯一标识(英文),= 存储 key'
            },
            displayName: {
                type: 'string',
                required: true,
                description: '显示名称'
            },
            enabled: {
                type: 'boolean',
                default: true,
                description: '是否启用'
            },
            prompts: {
                type: 'array',
                default: [],
                description: '提示词数组(支持多情况),每项 { id, label, source, sourceUrl, content, tags, floorMode, floorRange, refsMode, refsPrefix, refsSuffix }（floorMode: current|latest|range；range 用 floorRange.start/end 百分比 + startBase: first|target / endBase: target|latest 决定 0%/100% 的基准；refsMode: none|custom，custom 时正文用 {{ccore_gen_refs}} 占位，refsPrefix/refsSuffix 包裹每条引用）'
            },
            prefixPrompt: {
                type: 'string',
                default: '',
                description: '前置提示词（拼在选中提示词之前，空行分隔；不作用于生成前弹窗编辑的提示词）'
            },
            suffixPrompt: {
                type: 'string',
                default: '',
                description: '后置提示词（拼在选中提示词之后，空行分隔；不作用于生成前弹窗编辑的提示词）'
            },
            promptMode: {
                type: 'string',
                enum: ['random', 'all', 'fixed'],
                default: 'random',
                description: '提示词选择模式: random=随机选一条, all=全部合并成一次调用, fixed=用 activePromptId 指定的那一条（旧值 select 归一为 all）'
            },
            activePromptId: {
                type: 'string',
                default: '',
                description: '⚠️ 旧字段：生成内容私有 prompts 的「指定条目」id（迁移后映射为 fixedPromptId，只读兼容）'
            },
            promptGroupIds: {
                type: 'array',
                default: [],
                description: '引用的提示词库组 id 列表（弹窗按组选、random/all 取词范围）'
            },
            promptIds: {
                type: 'array',
                default: [],
                description: '参与 random/all 的具体提示词库条目 id；留空=启用组内全部条目'
            },
            fixedPromptId: {
                type: 'string',
                default: '',
                description: '「指定条目」模式下使用的提示词库条目 id'
            },
            async: {
                type: 'object',
                description: '异步配置块：{ followGlobal, generationMode, useIndependentApi, showDebug, pushUserMessageAsLast, askPromptBeforeGenerate, presetName, customApi, promptGroups }（旧 presetName 已迁入 async.presetName）'
            },
            customStyles: {
                type: 'string',
                default: '',
                description: '单个版本的展示容器(HTML 模板, 渲染时套; 模板用 ${content} 标记生成内容插入位)'
            },
            multiContainerStyles: {
                type: 'string',
                default: '',
                description: '多版本整体外壳(HTML 模板, 可选; 模板用 ${customStyles} 标记多个单版本样式注入位)'
            },
            filters: {
                type: 'array',
                default: [],
                description: '过滤正则列表, 组合内容时对纯文本清洗(不改动落库原文), 每项 { name, pattern, flags, replacement, mode, enabled }; mode=filter(过滤, 同时用于 {{ccore_msg_gen}} 宏取值)/style(仅样式美化); enabled=false 时跳过该条'
            },
        }
    ]
};

/**
 * 默认生成内容配置值
 */
export const DEFAULT_GENERATOR_CONFIG_VALUES = {
    metadata: {
        version: GENERATOR_CONFIG_CONSTANTS.version,
        lastUpdated: new Date().toISOString(),
        source: "ST-Continuity-Core",
    },
    generators: []
};

/**
 * 验证生成内容配置
 * @param {Object} config 要验证的配置对象
 * @returns {Object} 验证结果 { isValid: boolean, errors: Array, warnings: Array }
 */
export function validateGeneratorConfig(config) {
    const errors = [];
    const warnings = [];

    if (!config) {
        errors.push('配置对象为空');
        return { isValid: false, errors, warnings };
    }

    if (!config.generators || !Array.isArray(config.generators)) {
        errors.push('配置缺少generators数组或generators不是数组');
        return { isValid: false, errors, warnings };
    }

    // 检查 name 唯一性
    const names = new Set();
    config.generators.forEach((gen, index) => {
        const prefix = `生成内容${index + 1}`;

        if (!gen.name) {
            errors.push(`${prefix}: 缺少name字段`);
        } else if (isSpecialGenerator(gen.name)) {
            errors.push(`${prefix}: name "${gen.name}" 为系统保留名称`);
        } else if (names.has(gen.name)) {
            errors.push(`${prefix}: name "${gen.name}" 重复`);
        } else {
            names.add(gen.name);
        }

        if (!gen.displayName) {
            warnings.push(`${prefix}: 缺少displayName字段，将使用name作为显示名称`);
        }

        if (gen.enabled !== undefined && typeof gen.enabled !== 'boolean') {
            warnings.push(`${prefix}: enabled字段应为布尔值`);
        }

        if (gen.prompts && !Array.isArray(gen.prompts)) {
            warnings.push(`${prefix}: prompts字段应为数组`);
        }
        if (Array.isArray(gen.prompts)) {
            gen.prompts.forEach((p, pIdx) => {
                if (p?.refsMode !== undefined && p.refsMode !== 'none' && p.refsMode !== 'custom') {
                    warnings.push(`${prefix}: prompts[${pIdx}].refsMode应为 none 或 custom`);
                }
                if (p?.refsPrefix !== undefined && typeof p.refsPrefix !== 'string') {
                    warnings.push(`${prefix}: prompts[${pIdx}].refsPrefix字段应为字符串`);
                }
                if (p?.refsSuffix !== undefined && typeof p.refsSuffix !== 'string') {
                    warnings.push(`${prefix}: prompts[${pIdx}].refsSuffix字段应为字符串`);
                }
            });
        }
        if (gen.prefixPrompt !== undefined && typeof gen.prefixPrompt !== 'string') {
            warnings.push(`${prefix}: prefixPrompt字段应为字符串`);
        }
        if (gen.suffixPrompt !== undefined && typeof gen.suffixPrompt !== 'string') {
            warnings.push(`${prefix}: suffixPrompt字段应为字符串`);
        }

        if (gen.promptGroupIds !== undefined && !Array.isArray(gen.promptGroupIds)) {
            warnings.push(`${prefix}: promptGroupIds字段应为数组`);
        }
        if (gen.promptIds !== undefined && !Array.isArray(gen.promptIds)) {
            warnings.push(`${prefix}: promptIds字段应为数组`);
        }
        if (gen.fixedPromptId !== undefined && typeof gen.fixedPromptId !== 'string') {
            warnings.push(`${prefix}: fixedPromptId字段应为字符串`);
        }

        // 'select' 是旧值（语义即"全部合并"），normalize 时会归一成 'all'，这里只做兼容放行
        const validModes = ['random', 'all', 'fixed', 'select'];
        if (gen.promptMode && !validModes.includes(gen.promptMode)) {
            warnings.push(`${prefix}: promptMode应为 ${validModes.join(', ')} 之一`);
        }

        if (gen.customStyles !== undefined && typeof gen.customStyles !== 'string') {
            warnings.push(`${prefix}: customStyles字段应为字符串`);
        }
        if (gen.multiContainerStyles !== undefined && typeof gen.multiContainerStyles !== 'string') {
            warnings.push(`${prefix}: multiContainerStyles字段应为字符串`);
        }
        if (gen.filters !== undefined && !Array.isArray(gen.filters)) {
            warnings.push(`${prefix}: filters字段应为数组`);
        }
        if (gen.async !== undefined) {
            if (typeof gen.async !== 'object' || gen.async === null) {
                warnings.push(`${prefix}: async字段应为对象`);
            } else {
                if (gen.async.followGlobal !== undefined && typeof gen.async.followGlobal !== 'boolean') {
                    warnings.push(`${prefix}: async.followGlobal应为布尔值`);
                }
                if (gen.async.promptGroups !== undefined && !Array.isArray(gen.async.promptGroups)) {
                    warnings.push(`${prefix}: async.promptGroups应为数组`);
                }
            }
        }
    });

    return { isValid: errors.length === 0, errors, warnings };
}

/**
 * 提示词模式归一：random=随机一条 / all=全部合并 / fixed=指定条目。
 * 旧值 'select' 此前没有多选面板，实际行为就是"全部合并"，因此直接映射到 'all'。
 * @param {string} mode
 * @returns {'random'|'all'|'fixed'}
 */
function normalizePromptMode(mode) {
    if (mode === 'all' || mode === 'select') return 'all';
    if (mode === 'fixed') return 'fixed';
    return 'random';
}

/**
 * 规范化自定义生成器的模块上下文注入配置（100% 兼容旧配置）
 * @param {*} raw
 * @returns {{ moduleFilterMode: 'all'|'selected'|'none', selectedModules: string[], suppressModulePrompt: boolean, injectInRaw: boolean }}
 */
export function normalizeGeneratorModuleContext(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const mode = ['all', 'selected', 'none'].includes(src.moduleFilterMode) ? src.moduleFilterMode : 'all';
    const selectedModules = Array.isArray(src.selectedModules)
        ? [...new Set(src.selectedModules.map(s => String(s ?? '').trim()).filter(Boolean))]
        : [];
    return {
        moduleFilterMode: mode,
        selectedModules,
        suppressModulePrompt: Boolean(src.suppressModulePrompt),
        injectInRaw: Boolean(src.injectInRaw),
    };
}

/**
 * 楼层记忆的百分比归一：0–100 的整数，非法值用 fallback。
 * @param {*} value
 * @param {number} fallback
 * @returns {number}
 */
function normalizeFloorPercent(value, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(100, Math.round(n)));
}

/**
 * 把提示词「指定楼层」的百分比范围解析成一个具体楼层锚点（范围内随机）。
 * 基准由 floorRange.startBase / endBase 决定：
 *   - first  → 第 0 层（最旧）
 *   - target → 生成楼层的前一层（不含目标层）
 *   - latest → 聊天末层（最新）
 * 默认 first / latest（0%=最旧、100%=最新，与旧配置一致）。非 range 模式返回 null。
 * @param {Object} prompt 提示词条目（floorMode/floorRange）
 * @param {number} totalFloors 聊天末层下标（chat.length - 1）
 * @param {number} [targetFloor] 生成目标楼层（target 基准取其前一楼）；缺省按最新楼层
 * @returns {number|null}
 */
export function resolvePromptFloorRangeAnchor(prompt, totalFloors, targetFloor) {
    if (!prompt || prompt.floorMode !== 'range') return null;
    const max = Math.max(0, Math.trunc(Number(totalFloors) || 0));
    const target = Number.isFinite(Number(targetFloor))
        ? Math.max(0, Math.min(Math.trunc(Number(targetFloor)), max))
        : max;
    const from = prompt.floorRange?.startBase === 'target' ? target : 0;
    const to = prompt.floorRange?.endBase === 'target' ? target : max;
    let start = normalizeFloorPercent(prompt.floorRange?.start, 0);
    let end = normalizeFloorPercent(prompt.floorRange?.end, 100);
    if (start > end) [start, end] = [end, start];
    const toFloor = pct => Math.max(0, Math.min(max, Math.round(from + (pct / 100) * (to - from))));
    const lo = toFloor(start);
    const hi = toFloor(end);
    return lo === hi ? lo : lo + Math.floor(Math.random() * (hi - lo + 1));
}

/**
 * 生成提示词条目的稳定 id。
 * 用途：①「指定条目」模式记住是哪一条（重命名/删除/重排不影响）；②番外记录生成来源时引用。
 * 注意：id 一旦生成必须立即落盘（见 configManager 的补 id 迁移），否则每次加载都会换新。
 * @returns {string}
 */
export function createPromptId() {
    return `p_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * 「指定条目」索引归一：非负数、不越界；没有提示词时给 0（生成侧会再判空）。
 * @param {*} index
 * @param {Array} prompts
 * @returns {number}
 */
function normalizeActivePromptIndex(index, prompts) {
    const max = Array.isArray(prompts) ? prompts.length - 1 : -1;
    const n = Number(index);
    if (!Number.isFinite(n) || n < 0) return 0;
    return max < 0 ? 0 : Math.min(Math.floor(n), max);
}

/**
 * 「指定条目」归一：优先沿用仍存在的 activePromptId；否则把旧配置的 activePromptIndex 换算成 id。
 * @param {*} activeId
 * @param {Array} prompts
 * @param {*} legacyIndex
 * @returns {string}
 */
function normalizeActivePromptId(activeId, prompts, legacyIndex) {
    if (!Array.isArray(prompts) || prompts.length === 0) return '';
    if (typeof activeId === 'string' && prompts.some(p => p.id === activeId)) return activeId;
    const idx = normalizeActivePromptIndex(legacyIndex, prompts);
    return prompts[idx]?.id || prompts[0].id;
}

/**
 * 规范化生成内容配置，填充缺失的默认值
 * @param {Object} config 要规范化的配置对象
 * @returns {Object} 规范化后的配置
 */
export function normalizeGeneratorConfig(config) {
    if (!config) {
        return { ...DEFAULT_GENERATOR_CONFIG_VALUES };
    }

    const normalized = {
        metadata: {
            version: DEFAULT_GENERATOR_CONFIG_VALUES.metadata.version,
            lastUpdated: config.metadata?.lastUpdated || new Date().toISOString(),
            source: config.metadata?.source || DEFAULT_GENERATOR_CONFIG_VALUES.metadata.source
        },
        generators: [],
    };

    if (Array.isArray(config.generators)) {
        normalized.generators = config.generators.map((gen, index) => {
            // 提示词条目：id 缺失时现场补（loadGeneratorConfig 检测到补过会立即落盘）
            const prompts = Array.isArray(gen.prompts)
                ? gen.prompts.map(p => ({
                    id: typeof p?.id === 'string' && p.id ? p.id : createPromptId(),
                    label: p?.label || '',
                    // 来源记录（自由文本：来自哪张卡/哪个预设等），仅作备注，不参与生成
                    source: typeof p?.source === 'string' ? p.source : '',
                    // 来源链接（原始 URL），同样仅作备注
                    sourceUrl: typeof p?.sourceUrl === 'string' ? p.sourceUrl : '',
                    content: p?.content || '',
                    // 楼层记忆模式：'current'=含当前楼层（默认）；'latest'=最新楼层；'range'=指定楼层（百分比范围随机）
                    // 兼容旧字段 useLatestFloor（true → 'latest'）
                    floorMode: p?.floorMode === 'latest' ? 'latest'
                        : p?.floorMode === 'range' ? 'range'
                        : p?.useLatestFloor === true ? 'latest' : 'current',
                    // 'range' 模式使用的百分比范围
                    // startBase/endBase 决定 0%/100% 的基准：first=最旧楼层，target=生成楼层（不含该层，即 mesId-1），latest=最新楼层
                    // 默认 first/latest（与旧配置一致：0%=最旧，100%=最新）
                    floorRange: {
                        start: normalizeFloorPercent(p?.floorRange?.start, 0),
                        end: normalizeFloorPercent(p?.floorRange?.end, 100),
                        startBase: p?.floorRange?.startBase === 'target' ? 'target' : 'first',
                        endBase: p?.floorRange?.endBase === 'target' ? 'target' : 'latest',
                    },
                    // 引用：none=不引用；custom=生成时随机/弹窗手动选一条同层番外，正文用 {{ccore_gen_refs}} 占位
                    // 兼容早期配置的 refs 数组（有内容即视为 custom）
                    refsMode: p?.refsMode === 'custom' || (Array.isArray(p?.refs) && p.refs.length) ? 'custom' : 'none',
                    refsPrefix: typeof p?.refsPrefix === 'string' ? p.refsPrefix : '',
                    refsSuffix: typeof p?.refsSuffix === 'string' ? p.refsSuffix : '',
                    tags: Array.isArray(p?.tags)
                        ? [...new Set(p.tags.map(t => String(t ?? '').trim()).filter(Boolean))]
                        : [],
                }))
                : [];
            return {
                id: gen.id !== undefined ? Number(gen.id) : index + 1,
                name: gen.name || '',
                displayName: gen.displayName || gen.name || '',
                enabled: gen.enabled !== undefined ? gen.enabled : true,
                prompts,
                // 生成内容自己的前置/后置提示词（发送时与选中提示词以空行拼接）
                prefixPrompt: typeof gen.prefixPrompt === 'string' ? gen.prefixPrompt : '',
                suffixPrompt: typeof gen.suffixPrompt === 'string' ? gen.suffixPrompt : '',
                promptMode: normalizePromptMode(gen.promptMode),
                // ⚠️ 旧字段：私有 prompts 的「指定条目」id（迁移后映射为 fixedPromptId）
                activePromptId: normalizeActivePromptId(gen.activePromptId, prompts, gen.activePromptIndex),
                // 提示词库引用
                promptGroupIds: normalizeIdArray(gen.promptGroupIds),
                promptIds: normalizeIdArray(gen.promptIds),
                fixedPromptId: typeof gen.fixedPromptId === 'string' ? gen.fixedPromptId : '',
                // 异步配置块（旧版顶层 presetName 迁入 async.presetName）
                async: normalizeGeneratorAsync(gen.async, gen.presetName || ''),
                // 模块提示词与快照注入配置（默认 all + 不屏蔽 + 不自动前置 raw）
                moduleContext: normalizeGeneratorModuleContext(gen.moduleContext),
                customStyles: typeof gen.customStyles === 'string' ? gen.customStyles : '',
                multiContainerStyles: typeof gen.multiContainerStyles === 'string' ? gen.multiContainerStyles : '',
                filters: Array.isArray(gen.filters)
                    ? gen.filters.map(f => ({
                        name: typeof f?.name === 'string' ? f.name : '',
                        pattern: f?.pattern || '',
                        flags: f?.flags || '',
                        replacement: typeof f?.replacement === 'string' ? f.replacement : '',
                        mode: f?.mode === 'style' ? 'style' : 'filter',
                        enabled: f?.enabled !== false,
                    })).filter(f => f.pattern)
                    : [],
            };
        });
    }

    return normalized;
}

/**
 * 创建新的空生成内容配置
 * @returns {Object} 新的空配置对象
 */
export function createEmptyGeneratorConfig() {
    return { ...DEFAULT_GENERATOR_CONFIG_VALUES };
}
