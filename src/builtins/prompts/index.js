// src/builtins/prompts/index.js
// 统一内置提示词注册表与提示词组分类器（零 ST 依赖）。
// 集中汇总各域默认提示词构建器、标签常量、分组规范与「内置 / 自定义」识别逻辑。

import {
    buildDefaultImagePlanPrompt,
    DEFAULT_SUPPLEMENT_IMAGE_PROMPT_LABEL,
    buildDefaultSupplementImagePrompt,
    DEFAULT_SLOT_EDIT_PROMPT_LABEL,
    buildDefaultSlotEditPrompt,
    DEFAULT_CHAR_AI_PROMPT_LABEL,
    DEFAULT_CHAR_OUTFIT_COMBO_PROMPT_LABEL,
    LEGACY_CHAR_AI_PROMPT_LABELS,
    buildDefaultCharacterAiPrompt,
    buildDefaultCharOutfitComboPrompt,
    DEFAULT_OUTFIT_AI_PROMPT_LABEL,
    LEGACY_OUTFIT_AI_PROMPT_LABELS,
    buildDefaultOutfitAiPrompt,
} from './imagePrompts.js';
import {
    IMAGE_GROUP_TYPE,
    DEFAULT_IMAGE_PRESET_GROUP_NAME,
} from '../../services/image/imagePresetCore.js';
import {
    DEFAULT_VOICE_PROMPT_LABEL,
    DEFAULT_SUPPLEMENT_VOICE_PROMPT_LABEL,
    DEFAULT_OPTIMIZE_VOICE_PROMPT_LABEL,
    DEFAULT_PRONUNCIATION_VOICE_PROMPT_LABEL,
    DEFAULT_VOICE_SLOT_EDIT_PROMPT_LABEL,
    buildDefaultVoicePlanPromptTemplate,
    buildDefaultSupplementVoicePlanPromptTemplate,
    buildDefaultOptimizeVoicePlanPromptTemplate,
    buildDefaultPronunciationVoicePlanPromptTemplate,
    buildDefaultVoiceSlotEditPrompt,
} from './voicePrompts.js';
import {
    DEFAULT_MODULE_UPDATE_PROMPT_LABEL,
    DEFAULT_MODULE_FIX_ALL_PROMPT_LABEL,
    DEFAULT_MODULE_FIX_SINGLE_PROMPT_LABEL,
    buildDefaultModuleUpdatePrompt,
    buildDefaultModuleFixAllPrompt,
    buildDefaultModuleFixSinglePrompt,
} from './modulePrompts.js';

export {
    // 配图域
    buildDefaultImagePlanPrompt,
    DEFAULT_SUPPLEMENT_IMAGE_PROMPT_LABEL,
    buildDefaultSupplementImagePrompt,
    DEFAULT_SLOT_EDIT_PROMPT_LABEL,
    buildDefaultSlotEditPrompt,
    DEFAULT_CHAR_AI_PROMPT_LABEL,
    DEFAULT_CHAR_OUTFIT_COMBO_PROMPT_LABEL,
    LEGACY_CHAR_AI_PROMPT_LABELS,
    buildDefaultCharacterAiPrompt,
    buildDefaultCharOutfitComboPrompt,
    DEFAULT_OUTFIT_AI_PROMPT_LABEL,
    LEGACY_OUTFIT_AI_PROMPT_LABELS,
    buildDefaultOutfitAiPrompt,
    IMAGE_GROUP_TYPE,
    DEFAULT_IMAGE_PRESET_GROUP_NAME,
    // 配音域
    DEFAULT_VOICE_PROMPT_LABEL,
    DEFAULT_SUPPLEMENT_VOICE_PROMPT_LABEL,
    DEFAULT_OPTIMIZE_VOICE_PROMPT_LABEL,
    DEFAULT_PRONUNCIATION_VOICE_PROMPT_LABEL,
    DEFAULT_VOICE_SLOT_EDIT_PROMPT_LABEL,
    buildDefaultVoicePlanPromptTemplate,
    buildDefaultSupplementVoicePlanPromptTemplate,
    buildDefaultOptimizeVoicePlanPromptTemplate,
    buildDefaultPronunciationVoicePlanPromptTemplate,
    buildDefaultVoiceSlotEditPrompt,
    // 模块域
    DEFAULT_MODULE_UPDATE_PROMPT_LABEL,
    DEFAULT_MODULE_FIX_ALL_PROMPT_LABEL,
    DEFAULT_MODULE_FIX_SINGLE_PROMPT_LABEL,
    buildDefaultModuleUpdatePrompt,
    buildDefaultModuleFixAllPrompt,
    buildDefaultModuleFixSinglePrompt,
};

export const BUILTIN_PROMPT_GROUP_KEYS = Object.freeze({
    IMAGE_PLAN: 'image_plan',
    VOICE_PLAN: 'voice_plan',
    MODULE_UPDATE: 'module_update',
    IMAGE_PRESET: 'image_preset',
});

export const DEFAULT_IMAGE_PROMPT_GROUP_NAME = '配图';
export const LEGACY_IMAGE_PROMPT_GROUP_NAME = '生图';
export const DEFAULT_IMAGE_PROMPT_LABEL = '默认配图规划';
export const IMAGE_PROMPT_PURPOSE_TAGS = Object.freeze({
    plan: '配图规划',
    character: '角色库',
    outfit: '服装库',
    slotEdit: '槽位修改',
});

export const DEFAULT_VOICE_PROMPT_GROUP_NAME = '配音';
export const VOICE_PROMPT_PURPOSE_TAGS = Object.freeze({
    plan: '配音规划',
    optimize: '方案优化',
    pronunciation: '读音优化',
    slotEdit: '槽位修改',
});

export const DEFAULT_MODULE_PROMPT_GROUP_NAME = '模块';
export const MODULE_PROMPT_PURPOSE_TAGS = Object.freeze({
    update: '模块更新',
    fix: '模块修正',
});

export const BUILTIN_PROMPT_GROUPS = Object.freeze([
    Object.freeze({
        key: BUILTIN_PROMPT_GROUP_KEYS.IMAGE_PLAN,
        name: DEFAULT_IMAGE_PROMPT_GROUP_NAME,
        badge: '配图',
        type: 'simple',
    }),
    Object.freeze({
        key: BUILTIN_PROMPT_GROUP_KEYS.VOICE_PLAN,
        name: DEFAULT_VOICE_PROMPT_GROUP_NAME,
        badge: '配音',
        type: 'simple',
    }),
    Object.freeze({
        key: BUILTIN_PROMPT_GROUP_KEYS.MODULE_UPDATE,
        name: DEFAULT_MODULE_PROMPT_GROUP_NAME,
        badge: '模块',
        type: 'simple',
    }),
    Object.freeze({
        key: BUILTIN_PROMPT_GROUP_KEYS.IMAGE_PRESET,
        name: DEFAULT_IMAGE_PRESET_GROUP_NAME,
        badge: '画风预设',
        type: IMAGE_GROUP_TYPE,
    }),
]);

const BUILTIN_BADGE_BY_KEY = Object.freeze({
    [BUILTIN_PROMPT_GROUP_KEYS.IMAGE_PLAN]: '配图',
    [BUILTIN_PROMPT_GROUP_KEYS.VOICE_PLAN]: '配音',
    [BUILTIN_PROMPT_GROUP_KEYS.MODULE_UPDATE]: '模块',
    [BUILTIN_PROMPT_GROUP_KEYS.IMAGE_PRESET]: '画风预设',
});

/**
 * 构建默认「配图」提示词组全部 6 条内置条目规格
 * @param {string} [defaultSize='832x1216']
 * @returns {Array<Object>}
 */
export function buildDefaultImagePromptSpecs(defaultSize = '832x1216') {
    return [
        {
            key: 'plan',
            label: DEFAULT_IMAGE_PROMPT_LABEL,
            legacyLabels: [],
            tag: IMAGE_PROMPT_PURPOSE_TAGS.plan,
            defaultIdField: 'planDefaultPromptId',
            content: buildDefaultImagePlanPrompt({ defaultSize, includeCharLibGuide: true }),
        },
        {
            key: 'supplement',
            label: DEFAULT_SUPPLEMENT_IMAGE_PROMPT_LABEL,
            legacyLabels: [],
            tag: IMAGE_PROMPT_PURPOSE_TAGS.plan,
            defaultIdField: '',
            content: buildDefaultSupplementImagePrompt(),
            preAction: {
                type: 'prompt_input',
                fallbackPlacement: 'prepend',
                fields: [{
                    key: 'input',
                    label: '补充要求',
                    type: 'textarea',
                    placeholder: '可选，留空则自动挑选未配图的关键画面',
                    required: false,
                }],
            },
            postAction: { type: 'image_plan_merge', writeMode: 'append' },
        },
        {
            key: 'slotEdit',
            label: DEFAULT_SLOT_EDIT_PROMPT_LABEL,
            legacyLabels: [],
            tag: IMAGE_PROMPT_PURPOSE_TAGS.slotEdit,
            defaultIdField: 'slotEditDefaultPromptId',
            content: buildDefaultSlotEditPrompt(),
            postAction: { type: 'image_slot_update', writeMode: 'overwrite' },
        },
        {
            key: 'character',
            label: DEFAULT_CHAR_AI_PROMPT_LABEL,
            legacyLabels: LEGACY_CHAR_AI_PROMPT_LABELS,
            tag: IMAGE_PROMPT_PURPOSE_TAGS.character,
            defaultIdField: 'charAiPromptId',
            content: buildDefaultCharacterAiPrompt(),
        },
        {
            key: 'outfit',
            label: DEFAULT_OUTFIT_AI_PROMPT_LABEL,
            legacyLabels: LEGACY_OUTFIT_AI_PROMPT_LABELS,
            tag: IMAGE_PROMPT_PURPOSE_TAGS.outfit,
            defaultIdField: 'outfitAiPromptId',
            content: buildDefaultOutfitAiPrompt(),
        },
        {
            key: 'charOutfitCombo',
            label: DEFAULT_CHAR_OUTFIT_COMBO_PROMPT_LABEL,
            legacyLabels: [],
            tags: [IMAGE_PROMPT_PURPOSE_TAGS.character, IMAGE_PROMPT_PURPOSE_TAGS.outfit],
            defaultIdField: '',
            content: buildDefaultCharOutfitComboPrompt(),
        },
    ];
}

/**
 * 构建默认「配音」提示词组全部 5 条内置条目规格
 * @returns {Array<Object>}
 */
export function buildDefaultVoicePromptSpecs() {
    return [
        {
            key: 'plan',
            label: DEFAULT_VOICE_PROMPT_LABEL,
            legacyLabels: [],
            tag: VOICE_PROMPT_PURPOSE_TAGS.plan,
            defaultIdField: 'planDefaultPromptId',
            content: buildDefaultVoicePlanPromptTemplate(),
        },
        {
            key: 'supplement',
            label: DEFAULT_SUPPLEMENT_VOICE_PROMPT_LABEL,
            legacyLabels: [],
            tag: VOICE_PROMPT_PURPOSE_TAGS.plan,
            defaultIdField: '',
            content: buildDefaultSupplementVoicePlanPromptTemplate(),
            postAction: { type: 'voice_plan_merge', writeMode: 'append' },
        },
        {
            key: 'optimize',
            label: DEFAULT_OPTIMIZE_VOICE_PROMPT_LABEL,
            legacyLabels: [],
            tag: VOICE_PROMPT_PURPOSE_TAGS.plan,
            defaultIdField: 'optimizeDefaultPromptId',
            content: buildDefaultOptimizeVoicePlanPromptTemplate(),
            preAction: {
                type: 'prompt_input',
                fallbackPlacement: 'prepend',
                fields: [{
                    key: 'input',
                    label: '优化要求',
                    type: 'textarea',
                    placeholder: '可选，填写希望重点调整的句段或语气；留空则自动全面检查',
                    required: false,
                }],
            },
            postAction: { type: 'voice_plan_merge', writeMode: 'replace_by_id' },
        },
        {
            key: 'pronunciation',
            label: DEFAULT_PRONUNCIATION_VOICE_PROMPT_LABEL,
            legacyLabels: [],
            tag: VOICE_PROMPT_PURPOSE_TAGS.plan,
            defaultIdField: 'pronunciationDefaultPromptId',
            content: buildDefaultPronunciationVoicePlanPromptTemplate(),
            preAction: {
                type: 'prompt_input',
                fallbackPlacement: 'prepend',
                fields: [{
                    key: 'input',
                    label: '读音修正要求',
                    type: 'textarea',
                    placeholder: '可选，列出需修正读音/音调的生僻字、多音字或专有名词',
                    required: false,
                }],
            },
            postAction: { type: 'voice_plan_merge', writeMode: 'replace_by_id' },
        },
        {
            key: 'slotEdit',
            label: DEFAULT_VOICE_SLOT_EDIT_PROMPT_LABEL,
            legacyLabels: [],
            tag: VOICE_PROMPT_PURPOSE_TAGS.slotEdit,
            defaultIdField: 'slotEditDefaultPromptId',
            content: buildDefaultVoiceSlotEditPrompt(),
            postAction: { type: 'voice_slot_update', writeMode: 'overwrite' },
        },
    ];
}

/**
 * 构建默认「模块」提示词组全部 3 条内置条目规格
 * @returns {Array<Object>}
 */
export function buildDefaultModulePromptSpecs() {
    const fixInputPreAction = {
        type: 'prompt_input',
        fallbackPlacement: 'append',
        fields: [{
            key: 'input',
            label: '需要修正的问题',
            type: 'textarea',
            placeholder: '描述本轮模块数据哪里有误、遗漏或需要调整…',
            required: true,
        }],
    };
    return [
        {
            key: 'update',
            label: DEFAULT_MODULE_UPDATE_PROMPT_LABEL,
            legacyLabels: [],
            tag: MODULE_PROMPT_PURPOSE_TAGS.update,
            content: buildDefaultModuleUpdatePrompt(),
        },
        {
            key: 'fixAll',
            label: DEFAULT_MODULE_FIX_ALL_PROMPT_LABEL,
            legacyLabels: [],
            tag: MODULE_PROMPT_PURPOSE_TAGS.fix,
            content: buildDefaultModuleFixAllPrompt(),
            preAction: fixInputPreAction,
        },
        {
            key: 'fixSingle',
            label: DEFAULT_MODULE_FIX_SINGLE_PROMPT_LABEL,
            legacyLabels: [],
            tag: MODULE_PROMPT_PURPOSE_TAGS.fix,
            content: buildDefaultModuleFixSinglePrompt(),
            preAction: {
                ...fixInputPreAction,
                fields: fixInputPreAction.fields.map(f => ({ ...f })),
            },
        },
    ];
}

/**
 * 判断单个提示词组属于「内置」还是「自定义」（不修改原对象）
 * @param {Object} group
 * @param {{ imageBoundGroupIds?: string[], voiceBoundGroupIds?: string[], moduleBoundGroupIds?: string[] }} [ctx]
 * @returns {{ isBuiltin: boolean, builtinKey: string, builtinBadge: string }}
 */
export function classifyPromptGroupKind(group, { imageBoundGroupIds = [], voiceBoundGroupIds = [], moduleBoundGroupIds = [] } = {}) {
    if (!group || typeof group !== 'object') {
        return { isBuiltin: false, builtinKey: '', builtinBadge: '' };
    }

    const explicitKey = String(group.builtinKey || '').trim();
    if (explicitKey && Object.prototype.hasOwnProperty.call(BUILTIN_BADGE_BY_KEY, explicitKey)) {
        return {
            isBuiltin: true,
            builtinKey: explicitKey,
            builtinBadge: BUILTIN_BADGE_BY_KEY[explicitKey],
        };
    }

    const name = String(group.name || '').trim();
    if (group.type === IMAGE_GROUP_TYPE) {
        if (name === DEFAULT_IMAGE_PRESET_GROUP_NAME) {
            return {
                isBuiltin: true,
                builtinKey: BUILTIN_PROMPT_GROUP_KEYS.IMAGE_PRESET,
                builtinBadge: BUILTIN_BADGE_BY_KEY[BUILTIN_PROMPT_GROUP_KEYS.IMAGE_PRESET],
            };
        }
        return { isBuiltin: false, builtinKey: '', builtinBadge: '' };
    }

    const imageBoundSet = new Set(Array.isArray(imageBoundGroupIds) ? imageBoundGroupIds : []);
    const voiceBoundSet = new Set(Array.isArray(voiceBoundGroupIds) ? voiceBoundGroupIds : []);
    const moduleBoundSet = new Set(Array.isArray(moduleBoundGroupIds) ? moduleBoundGroupIds : []);

    if (imageBoundSet.has(group.id) || name === DEFAULT_IMAGE_PROMPT_GROUP_NAME || name === LEGACY_IMAGE_PROMPT_GROUP_NAME) {
        return {
            isBuiltin: true,
            builtinKey: BUILTIN_PROMPT_GROUP_KEYS.IMAGE_PLAN,
            builtinBadge: BUILTIN_BADGE_BY_KEY[BUILTIN_PROMPT_GROUP_KEYS.IMAGE_PLAN],
        };
    }

    if (voiceBoundSet.has(group.id) || name === DEFAULT_VOICE_PROMPT_GROUP_NAME) {
        return {
            isBuiltin: true,
            builtinKey: BUILTIN_PROMPT_GROUP_KEYS.VOICE_PLAN,
            builtinBadge: BUILTIN_BADGE_BY_KEY[BUILTIN_PROMPT_GROUP_KEYS.VOICE_PLAN],
        };
    }

    if (moduleBoundSet.has(group.id) || name === DEFAULT_MODULE_PROMPT_GROUP_NAME) {
        return {
            isBuiltin: true,
            builtinKey: BUILTIN_PROMPT_GROUP_KEYS.MODULE_UPDATE,
            builtinBadge: BUILTIN_BADGE_BY_KEY[BUILTIN_PROMPT_GROUP_KEYS.MODULE_UPDATE],
        };
    }

    return { isBuiltin: false, builtinKey: '', builtinBadge: '' };
}

/**
 * 将提示词组列表拆分为「内置」与「自定义」两个桶（保留各桶内原始相对顺序，不修改原数组）
 * @param {Array<Object>} groups
 * @param {{ imageBoundGroupIds?: string[], voiceBoundGroupIds?: string[] }} [ctx]
 * @returns {{ builtinGroups: Array<Object>, customGroups: Array<Object>, kindById: Map<string, Object> }}
 */
export function partitionPromptGroups(groups = [], ctx = {}) {
    const builtinGroups = [];
    const customGroups = [];
    const kindById = new Map();

    for (const group of (Array.isArray(groups) ? groups : [])) {
        if (!group || typeof group !== 'object') continue;
        const kind = classifyPromptGroupKind(group, ctx);
        if (group.id) kindById.set(group.id, kind);
        if (kind.isBuiltin) builtinGroups.push(group);
        else customGroups.push(group);
    }

    return { builtinGroups, customGroups, kindById };
}
