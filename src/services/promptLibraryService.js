// 提示词库业务服务：引用解析、弹窗候选、默认提示词、删除清理、旧数据迁移。
// 数据本体在 promptLibraryStore（内存 + 独立文件），配置引用在 generator_config / module_config.async。

import configManager from '../singleton/configManager.js';
import * as store from '../singleton/promptLibraryStore.js';
import {
    IMAGE_GROUP_TYPE,
    DEFAULT_IMAGE_PRESET_GROUP_NAME,
    DEFAULT_IMAGE_PROMPT_GROUP_NAME,
    LEGACY_IMAGE_PROMPT_GROUP_NAME,
    DEFAULT_IMAGE_PROMPT_LABEL,
    IMAGE_PROMPT_PURPOSE_TAGS,
    DEFAULT_VOICE_PROMPT_GROUP_NAME,
    DEFAULT_VOICE_PROMPT_LABEL,
    VOICE_PROMPT_PURPOSE_TAGS,
    DEFAULT_MODULE_PROMPT_GROUP_NAME,
    MODULE_PROMPT_PURPOSE_TAGS,
    DEFAULT_SLOT_EDIT_PROMPT_LABEL,
    DEFAULT_CHAR_AI_PROMPT_LABEL,
    DEFAULT_OUTFIT_AI_PROMPT_LABEL,
    DEFAULT_VOICE_SLOT_EDIT_PROMPT_LABEL,
    BUILTIN_PROMPT_GROUP_KEYS,
    buildDefaultImagePromptSpecs,
    buildDefaultVoicePromptSpecs,
    buildDefaultModulePromptSpecs,
    classifyPromptGroupKind,
    partitionPromptGroups,
} from '../builtins/prompts/index.js';
import { normalizePromptPostAction } from './postActionCore.js';
import { normalizePromptPreAction, isDefaultPreAction } from './preActionCore.js';
import { debugLog, errorLog, infoLog } from '../utils/logger.js';

const MIGRATION_VERSION = 3;
const LEGACY_SIMPLE_GROUP_NAME = '通用提示词组';
export {
    DEFAULT_IMAGE_PROMPT_GROUP_NAME,
    DEFAULT_IMAGE_PROMPT_LABEL,
    IMAGE_PROMPT_PURPOSE_TAGS,
    DEFAULT_VOICE_PROMPT_GROUP_NAME,
    DEFAULT_VOICE_PROMPT_LABEL,
    VOICE_PROMPT_PURPOSE_TAGS,
    DEFAULT_MODULE_PROMPT_GROUP_NAME,
    MODULE_PROMPT_PURPOSE_TAGS,
    BUILTIN_PROMPT_GROUP_KEYS,
    classifyPromptGroupKind,
    partitionPromptGroups,
};

/** 旧 generator.prompts 条目 → 统一候选结构（只读回退用） */
function legacyGeneratorPromptCandidate(p, gen) {
    const idxLabel = p?.label || '';
    return {
        id: p?.id || '',
        promptId: p?.id || '',
        legacy: true,
        groupId: `legacy:gen:${gen?.name || ''}`,
        groupName: '内容提示词',
        groupRole: 'user',
        label: idxLabel,
        name: idxLabel || '（未命名）',
        content: p?.content || '',
        prompt: p?.content || '',
        role: '',
        tags: Array.isArray(p?.tags) ? p.tags : [],
        source: typeof p?.source === 'string' ? p.source : '',
        sourceUrl: typeof p?.sourceUrl === 'string' ? p.sourceUrl : '',
        floorMode: p?.floorMode === 'latest' ? 'latest' : (p?.floorMode === 'range' ? 'range' : 'current'),
        floorRange: p?.floorRange || { start: 0, end: 100, startBase: 'first', endBase: 'latest' },
        refsMode: p?.refsMode === 'custom' ? 'custom' : 'none',
        refsPrefix: typeof p?.refsPrefix === 'string' ? p.refsPrefix : '',
        refsSuffix: typeof p?.refsSuffix === 'string' ? p.refsSuffix : '',
        compose: false,
    };
}

/** 库条目 → 统一候选结构 */
export function libraryPromptToCandidate(prompt, group) {
    const prompts = Array.isArray(group?.prompts) ? group.prompts : [];
    const effectiveDefaultId = (() => {
        if (!store.isTextGroupType(group?.type)) return '';
        if (group.defaultPromptId && prompts.some(p => p.id === group.defaultPromptId)) return group.defaultPromptId;
        return prompts[0]?.id || '';
    })();
    return {
        id: prompt.id,
        promptId: prompt.id,
        groupId: group.id,
        groupName: group.name,
        groupType: group.type,
        groupRole: group.role || 'user',
        isGroupDefault: !!prompt.id && prompt.id === effectiveDefaultId,
        label: prompt.label || '',
        name: prompt.label || '（未命名）',
        content: prompt.content || '',
        prompt: prompt.content || '',
        role: store.resolvePromptRole(prompt, group),
        ownRole: prompt.role || '',
        tags: Array.isArray(prompt.tags) ? prompt.tags : [],
        source: typeof prompt.source === 'string' ? prompt.source : '',
        sourceUrl: typeof prompt.sourceUrl === 'string' ? prompt.sourceUrl : '',
        floorMode: prompt.floorMode === 'latest' || prompt.floorMode === 'range' ? prompt.floorMode : 'current',
        floorRange: prompt.floorRange || { start: 0, end: 100, startBase: 'first', endBase: 'latest' },
        refsMode: prompt.refsMode === 'custom' ? 'custom' : 'none',
        refsPrefix: typeof prompt.refsPrefix === 'string' ? prompt.refsPrefix : '',
        refsSuffix: typeof prompt.refsSuffix === 'string' ? prompt.refsSuffix : '',
        preAction: prompt.preAction || null,
        postAction: prompt.postAction || null,
        compose: false,
    };
}

/** 旧 promptGroups 组 → 统一候选（只读回退用） */
function legacyGroupToCandidate(g, groupIdPrefix = 'legacy:group') {
    return {
        id: g?.id || '',
        promptId: '',
        legacy: true,
        groupId: `${groupIdPrefix}`,
        groupName: g?.name || '提示词组',
        groupRole: g?.role || 'user',
        label: g?.name || '',
        name: g?.name || '（未命名）',
        content: g?.prompt || '',
        prompt: g?.prompt || '',
        role: g?.role || 'user',
        tags: [],
        source: '',
        sourceUrl: '',
        floorMode: 'current',
        floorRange: { start: 0, end: 100, startBase: 'first', endBase: 'latest' },
        refsMode: 'none',
        refsPrefix: '',
        refsSuffix: '',
        compose: false,
    };
}

/**
 * 解析生成内容的库候选提示词（按启用组顺序 + 组内条目顺序；整组选择，组内全部条目生效）。
 * 新条目加入已启用组后会自动包含。
 * @param {Object} generator
 * @returns {Array} 候选列表
 */
export function getGeneratorLibraryCandidates(generator) {
    if (!generator) return [];
    const groupIds = Array.isArray(generator.promptGroupIds) ? generator.promptGroupIds : [];
    if (groupIds.length === 0) return [];
    const entries = [];
    // 按启用组顺序 + 组内条目顺序（all 合并顺序语义）
    for (const gid of groupIds) {
        const group = store.getPromptGroupById(gid);
        if (!group || !store.isTextGroupType(group.type)) continue;
        for (const prompt of group.prompts || []) {
            entries.push(libraryPromptToCandidate(prompt, group));
        }
    }
    return entries;
}

/**
 * 生成内容的运行时候选提示词（库优先；库无候选时回退旧 generator.prompts）。
 * @param {Object} generator
 * @returns {Array}
 */
export function resolveGeneratorPromptCandidates(generator) {
    if (!generator) return [];
    const lib = getGeneratorLibraryCandidates(generator);
    if (lib.length > 0) return lib;
    const legacy = Array.isArray(generator.prompts) ? generator.prompts : [];
    return legacy.map(p => legacyGeneratorPromptCandidate(p, generator));
}

/**
 * 按 id 查找提示词候选（库优先，其次旧 generator.prompts）。
 * @param {string} promptId
 * @param {Object} [generator]
 * @returns {Object|null}
 */
export function findPromptCandidateById(promptId, generator = null) {
    if (!promptId) return null;
    const found = store.findPromptInLibrary(promptId);
    if (found) return libraryPromptToCandidate(found.prompt, found.group);
    if (generator) {
        const legacy = (generator.prompts || []).find(p => p.id === promptId);
        if (legacy) return legacyGeneratorPromptCandidate(legacy, generator);
    }
    return null;
}

function legacyGroupsOfScope(scope) {
    const globalGroups = configManager.getGlobalAsyncConfig().promptGroups || [];
    if (scope === 'modules') {
        const localGroups = configManager.getModuleAsyncConfig().promptGroups || [];
        return [...localGroups, ...globalGroups];
    }
    const generator = configManager.getGeneratorByName(scope);
    const localGroups = generator?.async?.promptGroups || [];
    return [...localGroups, ...globalGroups];
}

/** 弹窗候选组（生成内容）：库引用组 + 旧数据回退组 */
export function getGeneratorPopupGroups(generatorName) {
    const generator = configManager.getGeneratorByName(generatorName);
    const out = [];
    if (generator) {
        const groupIds = Array.isArray(generator.promptGroupIds) ? generator.promptGroupIds : [];
        for (const gid of groupIds) {
            const group = store.getPromptGroupById(gid);
            if (!group || !store.isTextGroupType(group.type)) continue;
            out.push({
                id: group.id,
                name: group.name,
                role: group.role || 'user',
                type: group.type,
                prompts: (group.prompts || []).map(p => libraryPromptToCandidate(p, group)),
            });
        }
        // 旧数据回退：generator.prompts
        const legacyPrompts = Array.isArray(generator.prompts) ? generator.prompts : [];
        if (legacyPrompts.length > 0 && out.length === 0) {
            out.push({
                id: `legacy:gen:${generator.name}`,
                name: '内容提示词',
                role: 'user',
                type: 'generator',
                prompts: legacyPrompts.map(p => legacyGeneratorPromptCandidate(p, generator)),
            });
        }
        // 旧数据回退：promptGroups
        const legacyGroups = legacyGroupsOfScope(generatorName);
        if (legacyGroups.length > 0) {
            legacyGroups.forEach((g, i) => {
                out.push({
                    id: `legacy:group:${generatorName}:${i}`,
                    name: g.name || '提示词组',
                    role: g.role || 'user',
                    type: 'simple',
                    legacy: true,
                    prompts: [legacyGroupToCandidate(g, `legacy:group:${generatorName}:${i}`)],
                });
            });
        }
    }
    return out;
}

/** 弹窗候选组（模块）：库引用组 + 旧数据回退组 */
export function getModulePopupGroups() {
    const moduleAsync = configManager.getModuleAsyncConfig();
    const groupIds = Array.isArray(moduleAsync.promptGroupIds) ? moduleAsync.promptGroupIds : [];
    const out = [];
    for (const gid of groupIds) {
        const group = store.getPromptGroupById(gid);
        if (!group || !store.isTextGroupType(group.type)) continue;
        out.push({
            id: group.id,
            name: group.name,
            role: group.role || 'user',
            type: group.type,
            prompts: (group.prompts || []).map(p => libraryPromptToCandidate(p, group)),
        });
    }
    const legacyGroups = legacyGroupsOfScope('modules');
    if (legacyGroups.length > 0) {
        legacyGroups.forEach((g, i) => {
            out.push({
                id: `legacy:group:modules:${i}`,
                name: g.name || '提示词组',
                role: g.role || 'user',
                type: 'simple',
                legacy: true,
                isDefault: !!g.isDefault,
                prompts: [{
                    ...legacyGroupToCandidate(g, `legacy:group:modules:${i}`),
                    isDefault: !!g.isDefault,
                }],
            });
        });
    }
    return out;
}

function resolveGroupDefaultCandidate(group) {
    if (!group || !store.isTextGroupType(group.type)) return null;
    const prompts = Array.isArray(group.prompts) ? group.prompts : [];
    if (prompts.length === 0) return null;
    const def = (group.defaultPromptId && prompts.find(p => p.id === group.defaultPromptId)) || prompts[0];
    return def ? libraryPromptToCandidate(def, group) : null;
}

function hasPurposeTag(prompt, tag) {
    return Array.isArray(prompt?.tags) && prompt.tags.includes(tag);
}

function isHelperOnlyPrompt(prompt) {
    const tags = Array.isArray(prompt?.tags) ? prompt.tags : [];
    if (tags.includes(IMAGE_PROMPT_PURPOSE_TAGS.plan)) return false;
    return tags.includes(IMAGE_PROMPT_PURPOSE_TAGS.character)
        || tags.includes(IMAGE_PROMPT_PURPOSE_TAGS.outfit)
        || tags.includes(IMAGE_PROMPT_PURPOSE_TAGS.slotEdit)
        || prompt?.label === DEFAULT_CHAR_AI_PROMPT_LABEL
        || prompt?.label === DEFAULT_CHAR_OUTFIT_COMBO_PROMPT_LABEL
        || LEGACY_CHAR_AI_PROMPT_LABELS.includes(prompt?.label)
        || prompt?.label === DEFAULT_OUTFIT_AI_PROMPT_LABEL
        || LEGACY_OUTFIT_AI_PROMPT_LABELS.includes(prompt?.label)
        || prompt?.label === DEFAULT_SLOT_EDIT_PROMPT_LABEL;
}

/** 弹窗候选组（正文配图）：仅按 image_config.prompt.promptGroupIds 过滤文本提示词组，排除建卡/槽位修改专用条目，并按方案 A 排序 */
export function getImagePopupGroups() {
    const imgCfg = configManager.getImageConfig();
    const promptCfg = imgCfg?.prompt || {};
    const groupIds = Array.isArray(promptCfg.promptGroupIds) ? promptCfg.promptGroupIds : [];
    const pinnedId = String(promptCfg.planDefaultPromptId || '').trim();
    const out = [];
    for (const gid of groupIds) {
        const group = store.getPromptGroupById(gid);
        if (!group || !store.isTextGroupType(group.type)) continue;
        const allPrompts = (group.prompts || []).map(p => libraryPromptToCandidate(p, group));
        const nonHelpers = allPrompts.filter(p => !isHelperOnlyPrompt(p));
        const prompts = nonHelpers.length > 0 ? nonHelpers : allPrompts;
        prompts.sort((a, b) => {
            const rank = (item) => {
                if (pinnedId && item.promptId === pinnedId) return 0;
                if (hasPurposeTag(item, IMAGE_PROMPT_PURPOSE_TAGS.plan)) return 1;
                return 2;
            };
            return rank(a) - rank(b);
        });
        out.push({
            id: group.id,
            name: group.name,
            role: group.role || 'user',
            type: group.type,
            prompts,
        });
    }
    return out;
}

/**
 * 正文配图默认提示词候选（方案 A：独立 planDefaultPromptId 优先 → 带「配图规划」标签 → 排除仅建卡条目后回退组默认）。
 * @returns {Object|null}
 */
export function resolveDefaultImagePrompt() {
    const imgCfg = configManager.getImageConfig();
    const promptCfg = imgCfg?.prompt || {};
    const groupIds = Array.isArray(promptCfg.promptGroupIds) ? promptCfg.promptGroupIds : [];
    const boundGroups = groupIds.map(gid => store.getPromptGroupById(gid)).filter(g => g && store.isTextGroupType(g.type));
    const pinnedId = String(promptCfg.planDefaultPromptId || '').trim();

    if (pinnedId) {
        for (const group of boundGroups) {
            const hit = (group.prompts || []).find(p => p && p.id === pinnedId);
            if (hit) return libraryPromptToCandidate(hit, group);
        }
    }

    for (const group of boundGroups) {
        const prompts = Array.isArray(group.prompts) ? group.prompts : [];
        const planPrompts = prompts.filter(p => p && hasPurposeTag(p, IMAGE_PROMPT_PURPOSE_TAGS.plan));
        if (planPrompts.length > 0) {
            const def = (group.defaultPromptId && planPrompts.find(p => p.id === group.defaultPromptId)) || planPrompts[0];
            if (def) return libraryPromptToCandidate(def, group);
        }
    }

    for (const group of boundGroups) {
        const prompts = Array.isArray(group.prompts) ? group.prompts : [];
        const nonHelper = prompts.filter(p => p && !isHelperOnlyPrompt(p));
        if (nonHelper.length > 0) {
            const def = (group.defaultPromptId && nonHelper.find(p => p.id === group.defaultPromptId)) || nonHelper[0];
            if (def) return libraryPromptToCandidate(def, group);
        }
    }

    for (const group of boundGroups) {
        const cand = resolveGroupDefaultCandidate(group);
        if (cand) return cand;
    }
    return null;
}

/**
 * 方案 A：收集「生图」提示词组候选，按指定用途的独立默认 ID 与用途标签排序置顶。
 * @param {{ purposeTag?: string, pinnedPromptId?: string, defaultLabel?: string }} [options]
 * @returns {Array<{ id: string, groupId: string, groupName: string, label: string, content: string, tags: string[], isPinnedDefault: boolean, isPurposeMatch: boolean }>}
 */
export function collectImageGroupPromptCandidates({ purposeTag = '', pinnedPromptId = '', defaultLabel = '' } = {}) {
    const imgCfg = configManager.getImageConfig();
    const boundIds = new Set(Array.isArray(imgCfg?.prompt?.promptGroupIds) ? imgCfg.prompt.promptGroupIds : []);
    const textGroups = store.getTextPromptGroups();
    const preferredGroups = [];

    for (const g of textGroups) {
        if (boundIds.has(g.id) || g.name === DEFAULT_IMAGE_PROMPT_GROUP_NAME || g.name === LEGACY_IMAGE_PROMPT_GROUP_NAME) {
            preferredGroups.push(g);
        }
    }

    const pinned = String(pinnedPromptId || '').trim();
    const candidates = [];
    for (const g of preferredGroups) {
        for (const p of (g.prompts || [])) {
            if (!p || !String(p.content || '').trim()) continue;
            const tags = Array.isArray(p.tags) ? [...p.tags] : [];
            const isPinnedDefault = Boolean(pinned && p.id === pinned);
            const isPurposeMatch = Boolean(purposeTag && tags.includes(purposeTag));
            candidates.push({
                id: p.id,
                groupId: g.id,
                groupName: g.name || '未命名组',
                label: p.label || '(未命名条目)',
                content: p.content,
                tags,
                postAction: p.postAction || null,
                isPinnedDefault,
                isPurposeMatch,
            });
        }
    }

    candidates.sort((a, b) => {
        const rank = (item) => {
            if (item.isPinnedDefault) return 0;
            if (item.isPurposeMatch) return 1;
            if (defaultLabel && item.label === defaultLabel) return 2;
            return 3;
        };
        return rank(a) - rank(b);
    });

    return candidates;
}

/**
 * 方案 A：更新某个生图子入口绑定的独立默认提示词 ID
 * @param {'planDefaultPromptId'|'charAiPromptId'|'outfitAiPromptId'|'slotEditDefaultPromptId'} slotKey
 * @param {string} promptId
 */
export function setImageFeatureDefaultPromptId(slotKey, promptId) {
    if (!['planDefaultPromptId', 'charAiPromptId', 'outfitAiPromptId', 'slotEditDefaultPromptId'].includes(slotKey)) return;
    const imgCfg = configManager.getImageConfig();
    const promptCfg = imgCfg?.prompt || {};
    configManager.setImageConfig({
        ...imgCfg,
        prompt: {
            ...promptCfg,
            [slotKey]: String(promptId || '').trim(),
        },
    });
}

function findTargetImagePromptGroup(promptCfg = {}) {
    const textGroups = store.getTextPromptGroups();
    const existingGroupIds = Array.isArray(promptCfg.promptGroupIds) ? promptCfg.promptGroupIds : [];
    return existingGroupIds.map(id => textGroups.find(g => g.id === id)).find(Boolean)
        || textGroups.find(g => g.name === DEFAULT_IMAGE_PROMPT_GROUP_NAME)
        || textGroups.find(g => g.name === LEGACY_IMAGE_PROMPT_GROUP_NAME)
        || null;
}

function findMatchingSpecPrompt(group, spec) {
    const prompts = Array.isArray(group?.prompts) ? group.prompts : [];
    return prompts.find(p => p && (
        p.label === spec.label
        || (Array.isArray(spec.legacyLabels) && spec.legacyLabels.includes(p.label))
    )) || null;
}

/**
 * 检查默认「生图」提示词组与 5 条内置提示词的当前状态（只读，供手动恢复弹窗使用）
 */
export function inspectDefaultImagePromptsStatus() {
    const imgCfg = configManager.getImageConfig() || {};
    const promptCfg = imgCfg.prompt || {};
    const specs = buildDefaultImagePromptSpecs(imgCfg?.nai?.defaultSize || '832x1216');
    const targetGroup = findTargetImagePromptGroup(promptCfg);
    if (!targetGroup) {
        return {
            groupExists: false,
            groupId: '',
            groupName: DEFAULT_IMAGE_PROMPT_GROUP_NAME,
            totalCount: specs.length,
            existingCount: 0,
            missingCount: specs.length,
        };
    }
    let existingCount = 0;
    for (const spec of specs) {
        if (findMatchingSpecPrompt(targetGroup, spec)) existingCount += 1;
    }
    return {
        groupExists: true,
        groupId: targetGroup.id,
        groupName: targetGroup.name || DEFAULT_IMAGE_PROMPT_GROUP_NAME,
        totalCount: specs.length,
        existingCount,
        missingCount: specs.length - existingCount,
    };
}

/**
 * 手动创建或补全默认「生图」提示词组与全部 5 条内置提示词（均使用 ccore_image::* 新宏）
 * @param {{ overwriteExisting?: boolean }} [options]
 */
export async function restoreDefaultImagePrompts({ overwriteExisting = false } = {}) {
    await store.ready();
    if (store.getPromptLibraryError()) {
        return { ok: false, reason: 'store_error' };
    }

    const imgCfg = configManager.getImageConfig() || {};
    const promptCfg = imgCfg.prompt || {};
    const specs = buildDefaultImagePromptSpecs(imgCfg?.nai?.defaultSize || '832x1216');
    const existingGroup = findTargetImagePromptGroup(promptCfg);
    const groupId = existingGroup?.id || store.createPromptGroupId();
    const createdGroup = !existingGroup;

    let addedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    const resolvedIds = {};

    store.mutatePromptLibrary((doc) => {
        if (!Array.isArray(doc.groups)) doc.groups = [];
        let grp = doc.groups.find(g => g.id === groupId);
        if (!grp) {
            grp = {
                id: groupId,
                name: DEFAULT_IMAGE_PROMPT_GROUP_NAME,
                builtinKey: BUILTIN_PROMPT_GROUP_KEYS.IMAGE_PLAN,
                type: 'simple',
                role: 'user',
                defaultPromptId: '',
                quickReplyMode: 'none',
                quickReplyClickAction: 'insert',
                prompts: [],
            };
            doc.groups.push(grp);
        }
        if (!Array.isArray(grp.prompts)) grp.prompts = [];

        for (const spec of specs) {
            const match = findMatchingSpecPrompt(grp, spec);
            const specTags = Array.isArray(spec.tags) && spec.tags.length > 0
                ? spec.tags
                : (spec.tag ? [spec.tag] : []);
            if (!match) {
                const newId = store.createLibraryPromptId();
                const entry = {
                    id: newId,
                    label: spec.label,
                    content: spec.content,
                    tags: [...specTags],
                    role: '',
                };
                if (spec.preAction && !isDefaultPreAction(spec.preAction)) {
                    entry.preAction = normalizePromptPreAction(spec.preAction);
                }
                if (spec.postAction) {
                    entry.postAction = normalizePromptPostAction(spec.postAction);
                }
                grp.prompts.push(entry);
                resolvedIds[spec.key] = newId;
                addedCount += 1;
            } else if (overwriteExisting) {
                match.label = spec.label;
                match.content = spec.content;
                const tags = Array.isArray(match.tags) ? [...match.tags] : [];
                for (const t of specTags) {
                    if (!tags.includes(t)) tags.push(t);
                }
                match.tags = tags;
                if (spec.preAction && !isDefaultPreAction(spec.preAction)) {
                    match.preAction = normalizePromptPreAction(spec.preAction);
                }
                if (spec.postAction) {
                    match.postAction = normalizePromptPostAction(spec.postAction);
                }
                resolvedIds[spec.key] = match.id;
                updatedCount += 1;
            } else {
                resolvedIds[spec.key] = match.id;
                skippedCount += 1;
            }
        }

        if (!grp.defaultPromptId && resolvedIds.plan) {
            grp.defaultPromptId = resolvedIds.plan;
        }
    });

    await store.savePromptLibraryNow();

    const survivingIds = new Set(store.getTextPromptGroups().map(g => g.id));
    const prevBound = Array.isArray(promptCfg.promptGroupIds) ? promptCfg.promptGroupIds : [];
    const nextGroupIds = prevBound.filter(id => survivingIds.has(id));
    if (!nextGroupIds.includes(groupId)) nextGroupIds.unshift(groupId);

    const nextPromptCfg = {
        ...promptCfg,
        promptGroupIds: nextGroupIds,
        defaultGroupSeeded: true,
        supplementPromptSeeded: true,
        slotEditPromptSeeded: true,
        charAiPromptSeeded: true,
        outfitAiPromptSeeded: true,
    };
    for (const spec of specs) {
        if (!spec.defaultIdField) continue;
        const nextId = resolvedIds[spec.key] || '';
        if (nextId && (overwriteExisting || !nextPromptCfg[spec.defaultIdField])) {
            nextPromptCfg[spec.defaultIdField] = nextId;
        }
    }

    configManager.setImageConfig({
        ...imgCfg,
        prompt: nextPromptCfg,
    });
    try {
        window.dispatchEvent(new CustomEvent('ccore-image-config-changed'));
    } catch { /* 忽略 */ }

    const finalGroup = store.getPromptGroupById(groupId);
    infoLog('[PromptLibrary] 已手动填入默认「配图」提示词', { groupId, createdGroup, addedCount, updatedCount, skippedCount });
    return {
        ok: true,
        groupId,
        groupName: finalGroup?.name || DEFAULT_IMAGE_PROMPT_GROUP_NAME,
        createdGroup,
        addedCount,
        updatedCount,
        skippedCount,
    };
}

/**
 * 已改为手动触发（见提示词库左栏底部「填入默认提示词」按钮），不再自动创建默认「生图」提示词组。
 * 保留导出以兼容既有调用方。
 */
export async function ensureDefaultImagePromptGroup() {
    return { seeded: false, reason: 'manual_only' };
}

export async function ensureDefaultCharacterAiPromptInImageGroup() {
    return { seeded: false, reason: 'manual_only' };
}

export async function ensureDefaultOutfitAiPromptInImageGroup() {
    return { seeded: false, reason: 'manual_only' };
}

export async function ensureDefaultCharOutfitComboPromptInImageGroup() {
    return { seeded: false, reason: 'manual_only' };
}

export async function ensureDefaultSupplementImagePromptInImageGroup() {
    return { seeded: false, reason: 'manual_only' };
}

export async function ensureDefaultSlotEditPromptInImageGroup() {
    return { seeded: false, reason: 'manual_only' };
}

let seedImagePresetPromise = null;

/**
 * 获取或自动创建提示词库中的默认图像预设组（type: 'image'）
 * @returns {Promise<Object|null>}
 */
export async function ensureDefaultImagePresetGroup() {
    if (seedImagePresetPromise) return seedImagePresetPromise;
    seedImagePresetPromise = (async () => {
        try {
            await store.ready();
            if (store.getPromptLibraryError()) return null;
            const existing = store.getImagePromptGroups();
            if (existing.length > 0) return existing[0];

            const groupId = store.createPromptGroupId();
            store.mutatePromptLibrary((doc) => {
                doc.groups.push({
                    id: groupId,
                    name: DEFAULT_IMAGE_PRESET_GROUP_NAME,
                    builtinKey: BUILTIN_PROMPT_GROUP_KEYS.IMAGE_PRESET,
                    type: IMAGE_GROUP_TYPE,
                    provider: 'nai',
                    tagCatalog: [],
                    prompts: [],
                });
            });
            await store.savePromptLibraryNow();
            infoLog('[PromptLibrary] 已创建默认图像预设组', { groupId });
            return store.getPromptGroupById(groupId);
        } catch (err) {
            errorLog('[PromptLibrary] 初始化默认图像预设组失败:', err);
            return null;
        }
    })();
    try {
        return await seedImagePresetPromise;
    } finally {
        seedImagePresetPromise = null;
    }
}

/**
 * 模块默认提示词候选（启用组顺序中首个有内容组的「组默认提示词」→ 旧 defaultPromptId → 旧 isDefault 组）。
 * 组默认提示词在「提示词库」中配置。
 * @returns {Object|null}
 */
export function resolveDefaultModulePrompt() {
    const moduleAsync = configManager.getModuleAsyncConfig();
    const groupIds = Array.isArray(moduleAsync.promptGroupIds) ? moduleAsync.promptGroupIds : [];
    for (const gid of groupIds) {
        const cand = resolveGroupDefaultCandidate(store.getPromptGroupById(gid));
        if (cand) return cand;
    }
    const preferred = moduleAsync.defaultPromptId ? findPromptCandidateById(moduleAsync.defaultPromptId) : null;
    if (preferred) return preferred;
    const legacyGroups = legacyGroupsOfScope('modules');
    const def = legacyGroups.find(g => g.isDefault) || legacyGroups[0];
    return def ? legacyGroupToCandidate(def, 'legacy:default') : null;
}

/** 兼容旧调用：返回伪组对象 { id, name, role, prompt, isDefault }（只含默认提示词） */
export function resolveDefaultPromptGroup(scope = 'modules') {
    if (scope === 'modules') {
        const cand = resolveDefaultModulePrompt();
        if (!cand) return null;
        return {
            id: cand.promptId || cand.id,
            name: cand.name,
            role: cand.role || 'user',
            prompt: cand.content || cand.prompt || '',
            isDefault: true,
            candidate: cand,
        };
    }
    const generator = configManager.getGeneratorByName(scope);
    if (!generator) return null;
    const groupIds = Array.isArray(generator.promptGroupIds) ? generator.promptGroupIds : [];
    let cand = null;
    for (const gid of groupIds) {
        cand = resolveGroupDefaultCandidate(store.getPromptGroupById(gid));
        if (cand) break;
    }
    if (!cand && generator.fixedPromptId) cand = findPromptCandidateById(generator.fixedPromptId, generator);
    if (!cand && generator.activePromptId) cand = findPromptCandidateById(generator.activePromptId, generator);
    if (!cand) return null;
    return {
        id: cand.promptId || cand.id,
        name: cand.name,
        role: cand.role || 'user',
        prompt: cand.content || cand.prompt || '',
        isDefault: true,
        candidate: cand,
    };
}

/** 某个 scope 启用的组 id（模块 / 生成内容） */
export function getScopePromptGroupIds(scope) {
    if (!scope || scope === 'modules') {
        return configManager.getModuleAsyncConfig().promptGroupIds || [];
    }
    const generator = configManager.getGeneratorByName(scope);
    return generator?.promptGroupIds || [];
}

/** 删除库组/提示词前统计受影响引用 */
export function collectPromptReferences({ groupIds = [], promptIds = [] } = {}) {
    const gidSet = new Set(groupIds);
    const pidSet = new Set(promptIds);
    // 删除组时，组内提示词也算被删除（影响 fixedPromptId/defaultPromptId）
    for (const gid of gidSet) {
        const g = store.getPromptGroupById(gid);
        (g?.prompts || []).forEach(p => pidSet.add(p.id));
    }
    const affectedGenerators = [];
    for (const gen of configManager.getGenerators(true)) {
        const hits = [];
        if ((gen.promptGroupIds || []).some(id => gidSet.has(id))) hits.push('组');
        if ((gen.promptIds || []).some(id => pidSet.has(id))) hits.push('提示词');
        if (pidSet.has(gen.fixedPromptId) || pidSet.has(gen.activePromptId)) hits.push('固定条目');
        if (hits.length) affectedGenerators.push({ name: gen.name, displayName: gen.displayName || gen.name, hits });
    }
    const moduleAsync = configManager.getModuleAsyncConfig();
    const moduleHits = [];
    if ((moduleAsync.promptGroupIds || []).some(id => gidSet.has(id))) moduleHits.push('组');
    if (pidSet.has(moduleAsync.defaultPromptId)) moduleHits.push('默认提示词');
    const imgConfig = configManager.getImageConfig();
    const imgPromptCfg = imgConfig?.prompt || {};
    const imgPromptGroupIds = imgPromptCfg.promptGroupIds || [];
    const defaultImagePresetId = imgConfig?.nai?.defaultPresetId || '';
    const imageConfigAffected = imgPromptGroupIds.some(id => gidSet.has(id))
        || (Boolean(defaultImagePresetId) && pidSet.has(defaultImagePresetId))
        || (Boolean(imgPromptCfg.planDefaultPromptId) && pidSet.has(imgPromptCfg.planDefaultPromptId))
        || (Boolean(imgPromptCfg.charAiPromptId) && pidSet.has(imgPromptCfg.charAiPromptId))
        || (Boolean(imgPromptCfg.outfitAiPromptId) && pidSet.has(imgPromptCfg.outfitAiPromptId))
        || (Boolean(imgPromptCfg.slotEditDefaultPromptId) && pidSet.has(imgPromptCfg.slotEditDefaultPromptId));
    const voiceConfig = configManager.getVoiceConfig();
    const voicePromptCfg = voiceConfig?.prompt || {};
    const voicePromptGroupIds = voicePromptCfg.promptGroupIds || [];
    const voiceConfigAffected = voicePromptGroupIds.some(id => gidSet.has(id))
        || (Boolean(voicePromptCfg.planDefaultPromptId) && pidSet.has(voicePromptCfg.planDefaultPromptId))
        || (Boolean(voicePromptCfg.optimizeDefaultPromptId) && pidSet.has(voicePromptCfg.optimizeDefaultPromptId))
        || (Boolean(voicePromptCfg.pronunciationDefaultPromptId) && pidSet.has(voicePromptCfg.pronunciationDefaultPromptId))
        || (Boolean(voicePromptCfg.slotEditDefaultPromptId) && pidSet.has(voicePromptCfg.slotEditDefaultPromptId))
        || (Boolean(voicePromptCfg.promptEntryId) && pidSet.has(voicePromptCfg.promptEntryId));
    return { affectedGenerators, moduleAffected: moduleHits.length > 0, moduleHits, imageConfigAffected, voiceConfigAffected, deletedPromptIds: pidSet, deletedGroupIds: gidSet };
}

function isVoiceHelperOnlyPrompt(prompt) {
    const tags = Array.isArray(prompt?.tags) ? prompt.tags : [];
    if (tags.includes(VOICE_PROMPT_PURPOSE_TAGS.plan)) return false;
    return tags.includes(VOICE_PROMPT_PURPOSE_TAGS.slotEdit)
        || prompt?.label === DEFAULT_VOICE_SLOT_EDIT_PROMPT_LABEL;
}

/**
 * 收集「配音」提示词组候选，按指定用途的独立默认 ID 与用途标签排序置顶。
 */
export function collectVoiceGroupPromptCandidates({ purposeTag = '', pinnedPromptId = '', defaultLabel = '' } = {}) {
    const voiceCfg = configManager.getVoiceConfig();
    const boundIds = new Set(Array.isArray(voiceCfg?.prompt?.promptGroupIds) ? voiceCfg.prompt.promptGroupIds : []);
    const textGroups = store.getTextPromptGroups();
    const preferredGroups = [];

    for (const g of textGroups) {
        if (boundIds.has(g.id) || g.name === DEFAULT_VOICE_PROMPT_GROUP_NAME) {
            preferredGroups.push(g);
        }
    }

    const pinned = String(pinnedPromptId || '').trim();
    const candidates = [];
    for (const g of preferredGroups) {
        for (const p of (g.prompts || [])) {
            if (!p || !String(p.content || '').trim()) continue;
            const tags = Array.isArray(p.tags) ? [...p.tags] : [];
            const isPinnedDefault = Boolean(pinned && p.id === pinned);
            const isPurposeMatch = Boolean(purposeTag && tags.includes(purposeTag));
            candidates.push({
                id: p.id,
                groupId: g.id,
                groupName: g.name || '未命名组',
                label: p.label || '(未命名条目)',
                content: p.content,
                tags,
                postAction: p.postAction || null,
                isPinnedDefault,
                isPurposeMatch,
            });
        }
    }

    candidates.sort((a, b) => {
        const rank = (item) => {
            if (item.isPinnedDefault) return 0;
            if (item.isPurposeMatch) return 1;
            if (defaultLabel && item.label === defaultLabel) return 2;
            return 3;
        };
        return rank(a) - rank(b);
    });

    return candidates;
}

/**
 * 更新某个配音子入口绑定的独立默认提示词 ID
 */
export function setVoiceFeatureDefaultPromptId(slotKey, promptId) {
    if (!['planDefaultPromptId', 'optimizeDefaultPromptId', 'pronunciationDefaultPromptId', 'slotEditDefaultPromptId'].includes(slotKey)) return;
    const voiceCfg = configManager.getVoiceConfig();
    const promptCfg = voiceCfg?.prompt || {};
    configManager.setVoiceConfig({
        ...voiceCfg,
        prompt: {
            ...promptCfg,
            [slotKey]: String(promptId || '').trim(),
        },
    });
}

/**
 * 弹窗候选组（正文配音）：按 voice_config.prompt.promptGroupIds 过滤文本提示词组，排除单槽修改条目，置顶 planDefaultPromptId 与「配音规划」标签条目
 */
export function getVoicePopupGroups() {
    const voiceCfg = configManager.getVoiceConfig();
    const promptCfg = voiceCfg?.prompt || {};
    const groupIds = Array.isArray(promptCfg.promptGroupIds) ? promptCfg.promptGroupIds : [];
    const pinnedId = String(promptCfg.planDefaultPromptId || '').trim();
    const out = [];
    for (const gid of groupIds) {
        const group = store.getPromptGroupById(gid);
        if (!group || !store.isTextGroupType(group.type)) continue;
        const allPrompts = (group.prompts || []).map(p => libraryPromptToCandidate(p, group));
        const nonHelpers = allPrompts.filter(p => !isVoiceHelperOnlyPrompt(p));
        const prompts = nonHelpers.length > 0 ? nonHelpers : allPrompts;
        prompts.sort((a, b) => {
            const rank = (item) => {
                if (pinnedId && item.promptId === pinnedId) return 0;
                if (hasPurposeTag(item, VOICE_PROMPT_PURPOSE_TAGS.plan)) return 1;
                return 2;
            };
            return rank(a) - rank(b);
        });
        out.push({
            id: group.id,
            name: group.name,
            role: group.role || 'user',
            type: group.type,
            prompts,
        });
    }
    return out;
}

/**
 * 正文配音默认提示词候选：
 * planDefaultPromptId → 带「配音规划」标签 → 首个绑定组默认 → 旧字段 promptEntryId 回退 → null
 * @returns {Object|null}
 */
export function resolveDefaultVoicePrompt() {
    const voiceCfg = configManager.getVoiceConfig();
    const promptCfg = voiceCfg?.prompt || {};
    const groupIds = Array.isArray(promptCfg.promptGroupIds) ? promptCfg.promptGroupIds : [];
    const boundGroups = groupIds.map(gid => store.getPromptGroupById(gid)).filter(g => g && store.isTextGroupType(g.type));
    const pinnedId = String(promptCfg.planDefaultPromptId || '').trim();

    if (pinnedId) {
        for (const group of boundGroups) {
            const hit = (group.prompts || []).find(p => p && p.id === pinnedId);
            if (hit) return libraryPromptToCandidate(hit, group);
        }
    }

    for (const group of boundGroups) {
        const prompts = Array.isArray(group.prompts) ? group.prompts : [];
        const planPrompts = prompts.filter(p => p && hasPurposeTag(p, VOICE_PROMPT_PURPOSE_TAGS.plan));
        if (planPrompts.length > 0) {
            const def = (group.defaultPromptId && planPrompts.find(p => p.id === group.defaultPromptId)) || planPrompts[0];
            if (def) return libraryPromptToCandidate(def, group);
        }
    }

    for (const group of boundGroups) {
        const cand = resolveGroupDefaultCandidate(group);
        if (cand) return cand;
    }

    const legacyEntryId = String(promptCfg.promptEntryId || '').trim();
    if (legacyEntryId) {
        return findPromptCandidateById(legacyEntryId);
    }
    return null;
}

export async function ensureDefaultSlotEditPromptInVoiceGroup() {
    return { seeded: false, reason: 'manual_only' };
}

function findTargetVoicePromptGroup(promptCfg = {}) {
    const textGroups = store.getTextPromptGroups();
    const existingGroupIds = Array.isArray(promptCfg.promptGroupIds) ? promptCfg.promptGroupIds : [];
    return existingGroupIds.map(id => textGroups.find(g => g.id === id)).find(Boolean)
        || textGroups.find(g => g.name === DEFAULT_VOICE_PROMPT_GROUP_NAME)
        || null;
}

/**
 * 检查默认「配音」提示词组与内置提示词的当前状态（只读，供手动恢复弹窗使用）
 */
export function inspectDefaultVoicePromptsStatus() {
    const voiceCfg = configManager.getVoiceConfig() || {};
    const promptCfg = voiceCfg.prompt || {};
    const specs = buildDefaultVoicePromptSpecs();
    const targetGroup = findTargetVoicePromptGroup(promptCfg);
    if (!targetGroup) {
        return {
            groupExists: false,
            groupId: '',
            groupName: DEFAULT_VOICE_PROMPT_GROUP_NAME,
            totalCount: specs.length,
            existingCount: 0,
            missingCount: specs.length,
        };
    }
    let existingCount = 0;
    for (const spec of specs) {
        if (findMatchingSpecPrompt(targetGroup, spec)) existingCount += 1;
    }
    return {
        groupExists: true,
        groupId: targetGroup.id,
        groupName: targetGroup.name || DEFAULT_VOICE_PROMPT_GROUP_NAME,
        totalCount: specs.length,
        existingCount,
        missingCount: specs.length - existingCount,
    };
}

/**
 * 创建或补全默认「配音」提示词组与内置「默认配音规划」条目，并自动关联至 voice_config.prompt.promptGroupIds
 * @param {{ overwriteExisting?: boolean }} [options]
 */
export async function restoreDefaultVoicePrompts({ overwriteExisting = false } = {}) {
    await store.ready();
    if (store.getPromptLibraryError()) {
        return { ok: false, reason: 'store_error' };
    }

    const voiceCfg = configManager.getVoiceConfig() || {};
    const promptCfg = voiceCfg.prompt || {};
    const specs = buildDefaultVoicePromptSpecs();
    const existingGroup = findTargetVoicePromptGroup(promptCfg);
    const groupId = existingGroup?.id || store.createPromptGroupId();
    const createdGroup = !existingGroup;

    let addedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    const resolvedIds = {};

    store.mutatePromptLibrary((doc) => {
        if (!Array.isArray(doc.groups)) doc.groups = [];
        let grp = doc.groups.find(g => g.id === groupId);
        if (!grp) {
            grp = {
                id: groupId,
                name: DEFAULT_VOICE_PROMPT_GROUP_NAME,
                builtinKey: BUILTIN_PROMPT_GROUP_KEYS.VOICE_PLAN,
                type: 'simple',
                role: 'user',
                defaultPromptId: '',
                quickReplyMode: 'none',
                quickReplyClickAction: 'insert',
                prompts: [],
            };
            doc.groups.push(grp);
        }
        if (!Array.isArray(grp.prompts)) grp.prompts = [];

        for (const spec of specs) {
            const match = findMatchingSpecPrompt(grp, spec);
            const specTags = Array.isArray(spec.tags) && spec.tags.length > 0
                ? spec.tags
                : (spec.tag ? [spec.tag] : []);
            if (!match) {
                const newId = store.createLibraryPromptId();
                const entry = {
                    id: newId,
                    label: spec.label,
                    content: spec.content,
                    tags: [...specTags],
                    role: '',
                };
                if (spec.preAction && !isDefaultPreAction(spec.preAction)) {
                    entry.preAction = normalizePromptPreAction(spec.preAction);
                }
                if (spec.postAction) {
                    entry.postAction = normalizePromptPostAction(spec.postAction);
                }
                grp.prompts.push(entry);
                resolvedIds[spec.key] = newId;
                addedCount += 1;
            } else if (overwriteExisting) {
                match.label = spec.label;
                match.content = spec.content;
                const tags = Array.isArray(match.tags) ? [...match.tags] : [];
                for (const t of specTags) {
                    if (!tags.includes(t)) tags.push(t);
                }
                match.tags = tags;
                if (spec.preAction && !isDefaultPreAction(spec.preAction)) {
                    match.preAction = normalizePromptPreAction(spec.preAction);
                }
                if (spec.postAction) {
                    match.postAction = normalizePromptPostAction(spec.postAction);
                }
                resolvedIds[spec.key] = match.id;
                updatedCount += 1;
            } else {
                resolvedIds[spec.key] = match.id;
                skippedCount += 1;
            }
        }

        if (!grp.defaultPromptId && resolvedIds.plan) {
            grp.defaultPromptId = resolvedIds.plan;
        }
    });

    await store.savePromptLibraryNow();

    const survivingIds = new Set(store.getTextPromptGroups().map(g => g.id));
    const prevBound = Array.isArray(promptCfg.promptGroupIds) ? promptCfg.promptGroupIds : [];
    const nextGroupIds = prevBound.filter(id => survivingIds.has(id));
    if (!nextGroupIds.includes(groupId)) nextGroupIds.unshift(groupId);

    const nextPromptCfg = {
        ...promptCfg,
        promptGroupIds: nextGroupIds,
        defaultGroupSeeded: true,
    };
    for (const spec of specs) {
        if (!spec.defaultIdField) continue;
        const nextId = resolvedIds[spec.key] || '';
        if (nextId && (overwriteExisting || !nextPromptCfg[spec.defaultIdField])) {
            nextPromptCfg[spec.defaultIdField] = nextId;
        }
    }

    configManager.setVoiceConfig({
        ...voiceCfg,
        prompt: nextPromptCfg,
    });
    try {
        window.dispatchEvent(new CustomEvent('ccore-voice-config-changed'));
    } catch { /* 忽略 */ }

    const finalGroup = store.getPromptGroupById(groupId);
    infoLog('[PromptLibrary] 已填入默认「配音」提示词', { groupId, createdGroup, addedCount, updatedCount, skippedCount });
    return {
        ok: true,
        groupId,
        groupName: finalGroup?.name || DEFAULT_VOICE_PROMPT_GROUP_NAME,
        createdGroup,
        addedCount,
        updatedCount,
        skippedCount,
    };
}

function findTargetModulePromptGroup(moduleAsyncCfg = {}) {
    const textGroups = store.getTextPromptGroups();
    const existingGroupIds = Array.isArray(moduleAsyncCfg.promptGroupIds) ? moduleAsyncCfg.promptGroupIds : [];
    return existingGroupIds.map(id => textGroups.find(g => g.id === id)).find(Boolean)
        || textGroups.find(g => g.builtinKey === BUILTIN_PROMPT_GROUP_KEYS.MODULE_UPDATE)
        || textGroups.find(g => g.name === DEFAULT_MODULE_PROMPT_GROUP_NAME)
        || null;
}

/**
 * 检查默认「模块」提示词组与内置提示词的当前状态（只读，供手动恢复弹窗使用）
 */
export function inspectDefaultModulePromptsStatus() {
    const moduleAsyncCfg = configManager.getModuleAsyncConfig?.() || {};
    const specs = buildDefaultModulePromptSpecs();
    const targetGroup = findTargetModulePromptGroup(moduleAsyncCfg);
    if (!targetGroup) {
        return {
            groupExists: false,
            groupId: '',
            groupName: DEFAULT_MODULE_PROMPT_GROUP_NAME,
            totalCount: specs.length,
            existingCount: 0,
            missingCount: specs.length,
        };
    }
    let existingCount = 0;
    for (const spec of specs) {
        if (findMatchingSpecPrompt(targetGroup, spec)) existingCount += 1;
    }
    return {
        groupExists: true,
        groupId: targetGroup.id,
        groupName: targetGroup.name || DEFAULT_MODULE_PROMPT_GROUP_NAME,
        totalCount: specs.length,
        existingCount,
        missingCount: specs.length - existingCount,
    };
}

/**
 * 创建或补全默认「模块」提示词组与 3 条内置提示词，并自动关联至 module_config.async.promptGroupIds
 * @param {{ overwriteExisting?: boolean }} [options]
 */
export async function restoreDefaultModulePrompts({ overwriteExisting = false } = {}) {
    await store.ready();
    if (store.getPromptLibraryError()) {
        return { ok: false, reason: 'store_error' };
    }

    const moduleAsyncCfg = configManager.getModuleAsyncConfig?.() || {};
    const specs = buildDefaultModulePromptSpecs();
    const existingGroup = findTargetModulePromptGroup(moduleAsyncCfg);
    const groupId = existingGroup?.id || store.createPromptGroupId();
    const createdGroup = !existingGroup;

    let addedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    const resolvedIds = {};

    store.mutatePromptLibrary((doc) => {
        if (!Array.isArray(doc.groups)) doc.groups = [];
        let grp = doc.groups.find(g => g.id === groupId);
        if (!grp) {
            grp = {
                id: groupId,
                name: DEFAULT_MODULE_PROMPT_GROUP_NAME,
                builtinKey: BUILTIN_PROMPT_GROUP_KEYS.MODULE_UPDATE,
                type: 'simple',
                role: 'user',
                defaultPromptId: '',
                quickReplyMode: 'none',
                quickReplyClickAction: 'insert',
                prompts: [],
            };
            doc.groups.push(grp);
        }
        if (!Array.isArray(grp.prompts)) grp.prompts = [];

        for (const spec of specs) {
            const match = findMatchingSpecPrompt(grp, spec);
            const specTags = Array.isArray(spec.tags) && spec.tags.length > 0
                ? spec.tags
                : (spec.tag ? [spec.tag] : []);
            if (!match) {
                const newId = store.createLibraryPromptId();
                const entry = {
                    id: newId,
                    label: spec.label,
                    content: spec.content,
                    tags: [...specTags],
                    role: '',
                };
                if (spec.preAction && !isDefaultPreAction(spec.preAction)) {
                    entry.preAction = normalizePromptPreAction(spec.preAction);
                }
                if (spec.postAction) {
                    entry.postAction = normalizePromptPostAction(spec.postAction);
                }
                grp.prompts.push(entry);
                resolvedIds[spec.key] = newId;
                addedCount += 1;
            } else if (overwriteExisting) {
                match.label = spec.label;
                match.content = spec.content;
                const tags = Array.isArray(match.tags) ? [...match.tags] : [];
                for (const t of specTags) {
                    if (!tags.includes(t)) tags.push(t);
                }
                match.tags = tags;
                if (spec.preAction && !isDefaultPreAction(spec.preAction)) {
                    match.preAction = normalizePromptPreAction(spec.preAction);
                }
                if (spec.postAction) {
                    match.postAction = normalizePromptPostAction(spec.postAction);
                }
                resolvedIds[spec.key] = match.id;
                updatedCount += 1;
            } else {
                resolvedIds[spec.key] = match.id;
                skippedCount += 1;
            }
        }

        if (!grp.defaultPromptId && resolvedIds.update) {
            grp.defaultPromptId = resolvedIds.update;
        }
    });

    await store.savePromptLibraryNow();

    const survivingIds = new Set(store.getTextPromptGroups().map(g => g.id));
    const prevBound = Array.isArray(moduleAsyncCfg.promptGroupIds) ? moduleAsyncCfg.promptGroupIds : [];
    const nextGroupIds = prevBound.filter(id => survivingIds.has(id));
    if (!nextGroupIds.includes(groupId)) nextGroupIds.unshift(groupId);

    if (typeof configManager.setModuleAsyncConfig === 'function') {
        configManager.setModuleAsyncConfig({
            ...moduleAsyncCfg,
            promptGroupIds: nextGroupIds,
        });
        try {
            window.dispatchEvent(new CustomEvent('ccore-async-config-changed'));
        } catch { /* 忽略 */ }
    }

    const finalGroup = store.getPromptGroupById(groupId);
    infoLog('[PromptLibrary] 已填入默认「模块」提示词', { groupId, createdGroup, addedCount, updatedCount, skippedCount });
    return {
        ok: true,
        groupId,
        groupName: finalGroup?.name || DEFAULT_MODULE_PROMPT_GROUP_NAME,
        createdGroup,
        addedCount,
        updatedCount,
        skippedCount,
    };
}

let seedVoicePromptPromise = null;

/**
 * 一次性自动播种并关联默认「配音」提示词组（并发去重；用户显式删除后不重复重建）
 * @returns {Promise<{ seeded: boolean, groupId?: string, reason?: string }>}
 */
export async function ensureDefaultVoicePromptGroup() {
    if (seedVoicePromptPromise) return seedVoicePromptPromise;
    seedVoicePromptPromise = (async () => {
        try {
            await store.ready();
            if (store.getPromptLibraryError()) return { seeded: false, reason: 'store_error' };
            const voiceCfg = configManager.getVoiceConfig() || {};
            const promptCfg = voiceCfg.prompt || {};
            const boundIds = Array.isArray(promptCfg.promptGroupIds) ? promptCfg.promptGroupIds : [];
            if (promptCfg.defaultGroupSeeded || boundIds.length > 0) {
                return { seeded: false, reason: 'already_seeded_or_bound' };
            }
            const res = await restoreDefaultVoicePrompts({ overwriteExisting: false });
            if (!res?.ok) return { seeded: false, reason: res?.reason || 'restore_failed' };
            return { seeded: true, groupId: res.groupId };
        } catch (err) {
            errorLog('[PromptLibrary] 初始化默认「配音」提示词组失败:', err);
            return { seeded: false, reason: 'error' };
        }
    })();
    try {
        return await seedVoicePromptPromise;
    } finally {
        seedVoicePromptPromise = null;
    }
}

/**
 * 清理生成内容与模块上指向已删除组/提示词的引用
 */
export function cleanupPromptReferences({ groupIds = [], promptIds = [] } = {}) {
    const gidSet = new Set(groupIds);
    const pidSet = new Set(promptIds);
    for (const gid of gidSet) {
        const g = store.getPromptGroupById(gid);
        (g?.prompts || []).forEach(p => pidSet.add(p.id));
    }
    let changedGen = false;
    const genConfig = configManager.getGeneratorConfig();
    for (const gen of genConfig.generators || []) {
        let changed = false;
        if ((gen.promptGroupIds || []).some(id => gidSet.has(id))) {
            gen.promptGroupIds = gen.promptGroupIds.filter(id => !gidSet.has(id));
            changed = true;
        }
        if ((gen.promptIds || []).some(id => pidSet.has(id))) {
            gen.promptIds = gen.promptIds.filter(id => !pidSet.has(id));
            changed = true;
        }
        if (gen.fixedPromptId && pidSet.has(gen.fixedPromptId)) {
            gen.fixedPromptId = '';
            changed = true;
        }
        if (gen.activePromptId && pidSet.has(gen.activePromptId)) {
            gen.activePromptId = '';
            changed = true;
        }
        if (changed) changedGen = true;
    }
    if (changedGen) {
        configManager.setGeneratorConfig(genConfig);
        configManager.saveGeneratorConfigNow();
    }
    const moduleAsync = configManager.getModuleAsyncConfig();
    let changedModule = false;
    if ((moduleAsync.promptGroupIds || []).some(id => gidSet.has(id))) {
        moduleAsync.promptGroupIds = moduleAsync.promptGroupIds.filter(id => !gidSet.has(id));
        changedModule = true;
    }
    if (moduleAsync.defaultPromptId && pidSet.has(moduleAsync.defaultPromptId)) {
        moduleAsync.defaultPromptId = '';
        changedModule = true;
    }
    if (changedModule) {
        configManager.setModuleAsyncConfig(moduleAsync);
        configManager.saveModuleConfigNow();
    }
    const imageConfig = configManager.getImageConfig();
    const imgPromptCfg = imageConfig?.prompt || {};
    const imgGroupIds = Array.isArray(imgPromptCfg.promptGroupIds) ? imgPromptCfg.promptGroupIds : [];
    const survivingTextGroupIds = new Set(store.getTextPromptGroups().map(g => g.id));
    const remainingValidGroupIds = imgGroupIds.filter(id => !gidSet.has(id) && survivingTextGroupIds.has(id));
    const hasDeletedImgGroup = remainingValidGroupIds.length !== imgGroupIds.length;
    const shouldResetAllImageSeeds = gidSet.size > 0 && remainingValidGroupIds.length === 0;
    const hasDeletedPlanDef = Boolean(imgPromptCfg.planDefaultPromptId) && pidSet.has(imgPromptCfg.planDefaultPromptId);
    const hasDeletedCharDef = Boolean(imgPromptCfg.charAiPromptId) && pidSet.has(imgPromptCfg.charAiPromptId);
    const hasDeletedOutfitDef = Boolean(imgPromptCfg.outfitAiPromptId) && pidSet.has(imgPromptCfg.outfitAiPromptId);
    const hasDeletedSlotEditDef = Boolean(imgPromptCfg.slotEditDefaultPromptId) && pidSet.has(imgPromptCfg.slotEditDefaultPromptId);
    const defaultPresetId = imageConfig?.nai?.defaultPresetId || '';
    const hasDeletedImgPreset = Boolean(defaultPresetId) && pidSet.has(defaultPresetId);
    if (hasDeletedImgGroup || shouldResetAllImageSeeds || hasDeletedPlanDef || hasDeletedCharDef || hasDeletedOutfitDef || hasDeletedSlotEditDef || hasDeletedImgPreset) {
        const nextPromptPatch = { ...imgPromptCfg };
        if (hasDeletedImgGroup || shouldResetAllImageSeeds) {
            nextPromptPatch.promptGroupIds = remainingValidGroupIds;
        }
        // 删除文本提示词组后若已无任何存活的生图绑定组，重置全部播种标记并清空默认条目 ID，下次打开生图入口可按最新宏重新生成默认「生图」提示词组
        if (shouldResetAllImageSeeds) {
            nextPromptPatch.defaultGroupSeeded = false;
            nextPromptPatch.charAiPromptSeeded = false;
            nextPromptPatch.outfitAiPromptSeeded = false;
            nextPromptPatch.supplementPromptSeeded = false;
            nextPromptPatch.slotEditPromptSeeded = false;
            nextPromptPatch.planDefaultPromptId = '';
            nextPromptPatch.charAiPromptId = '';
            nextPromptPatch.outfitAiPromptId = '';
            nextPromptPatch.slotEditDefaultPromptId = '';
        }
        if (hasDeletedPlanDef) nextPromptPatch.planDefaultPromptId = '';
        if (hasDeletedCharDef) nextPromptPatch.charAiPromptId = '';
        if (hasDeletedOutfitDef) nextPromptPatch.outfitAiPromptId = '';
        if (hasDeletedSlotEditDef) nextPromptPatch.slotEditDefaultPromptId = '';
        configManager.setImageConfig({
            ...imageConfig,
            ...(hasDeletedImgGroup || shouldResetAllImageSeeds || hasDeletedPlanDef || hasDeletedCharDef || hasDeletedOutfitDef || hasDeletedSlotEditDef ? {
                prompt: nextPromptPatch,
            } : {}),
            ...(hasDeletedImgPreset ? {
                nai: {
                    ...imageConfig.nai,
                    defaultPresetId: '',
                },
            } : {}),
        });
        try {
            window.dispatchEvent(new CustomEvent('ccore-image-config-changed'));
        } catch { /* 忽略 */ }
    }
    const voiceConfig = configManager.getVoiceConfig();
    const voicePromptCfg = voiceConfig?.prompt || {};
    const voiceGroupIds = Array.isArray(voicePromptCfg.promptGroupIds) ? voicePromptCfg.promptGroupIds : [];
    const remainingValidVoiceGroupIds = voiceGroupIds.filter(id => !gidSet.has(id) && survivingTextGroupIds.has(id));
    const hasDeletedVoiceGroup = remainingValidVoiceGroupIds.length !== voiceGroupIds.length;
    const hasDeletedVoicePlanDef = Boolean(voicePromptCfg.planDefaultPromptId) && pidSet.has(voicePromptCfg.planDefaultPromptId);
    const hasDeletedVoiceOptDef = Boolean(voicePromptCfg.optimizeDefaultPromptId) && pidSet.has(voicePromptCfg.optimizeDefaultPromptId);
    const hasDeletedVoicePronDef = Boolean(voicePromptCfg.pronunciationDefaultPromptId) && pidSet.has(voicePromptCfg.pronunciationDefaultPromptId);
    const hasDeletedVoiceSlotEditDef = Boolean(voicePromptCfg.slotEditDefaultPromptId) && pidSet.has(voicePromptCfg.slotEditDefaultPromptId);
    const hasDeletedVoiceLegacyEntry = Boolean(voicePromptCfg.promptEntryId) && pidSet.has(voicePromptCfg.promptEntryId);
    if (hasDeletedVoiceGroup || hasDeletedVoicePlanDef || hasDeletedVoiceOptDef || hasDeletedVoicePronDef || hasDeletedVoiceSlotEditDef || hasDeletedVoiceLegacyEntry) {
        // 注意：删除「配音」组时保持 defaultGroupSeeded: true，避免重新打开配置页立刻自动重建
        const nextVoicePromptPatch = {
            ...voicePromptCfg,
            defaultGroupSeeded: true,
        };
        if (hasDeletedVoiceGroup) nextVoicePromptPatch.promptGroupIds = remainingValidVoiceGroupIds;
        if (hasDeletedVoicePlanDef) nextVoicePromptPatch.planDefaultPromptId = '';
        if (hasDeletedVoiceOptDef) nextVoicePromptPatch.optimizeDefaultPromptId = '';
        if (hasDeletedVoicePronDef) nextVoicePromptPatch.pronunciationDefaultPromptId = '';
        if (hasDeletedVoiceSlotEditDef) nextVoicePromptPatch.slotEditDefaultPromptId = '';
        if (hasDeletedVoiceLegacyEntry) nextVoicePromptPatch.promptEntryId = '';
        configManager.setVoiceConfig({
            ...voiceConfig,
            prompt: nextVoicePromptPatch,
        });
        try {
            window.dispatchEvent(new CustomEvent('ccore-voice-config-changed'));
        } catch { /* 忽略 */ }
    }
}

/* ===================== 旧数据迁移 ===================== */

function normalizeLegacyPromptToLibrary(p, groupType) {
    const base = {
        id: typeof p?.id === 'string' && p.id ? p.id : store.createLibraryPromptId(),
        label: String(p?.label ?? ''),
        content: String(p?.content ?? ''),
        tags: Array.isArray(p?.tags)
            ? [...new Set(p.tags.map(t => String(t ?? '').trim()).filter(Boolean))]
            : [],
        role: store.PROMPT_ROLES.includes(p?.role) ? p.role : '',
    };
    if (groupType === 'generator') {
        base.source = typeof p?.source === 'string' ? p.source : '';
        base.sourceUrl = typeof p?.sourceUrl === 'string' ? p.sourceUrl : '';
        base.floorMode = p?.floorMode === 'latest' || p?.floorMode === 'range' ? p.floorMode : 'current';
        base.floorRange = {
            start: Number.isFinite(Number(p?.floorRange?.start)) ? Math.max(0, Math.min(100, Math.round(Number(p.floorRange.start)))) : 0,
            end: Number.isFinite(Number(p?.floorRange?.end)) ? Math.max(0, Math.min(100, Math.round(Number(p.floorRange.end)))) : 100,
            startBase: p?.floorRange?.startBase === 'target' ? 'target' : 'first',
            endBase: p?.floorRange?.endBase === 'target' ? 'target' : 'latest',
        };
        base.refsMode = p?.refsMode === 'custom' ? 'custom' : 'none';
        base.refsPrefix = typeof p?.refsPrefix === 'string' ? p.refsPrefix : '';
        base.refsSuffix = typeof p?.refsSuffix === 'string' ? p.refsSuffix : '';
    }
    return base;
}

function makeUniqueGroupName(existingNames, preferred, scopeLabel = '') {
    let name = preferred || '未命名提示词组';
    if (!existingNames.has(name)) {
        existingNames.add(name);
        return name;
    }
    if (scopeLabel) {
        const withScope = `${name} · ${scopeLabel}`;
        if (!existingNames.has(withScope)) {
            existingNames.add(withScope);
            return withScope;
        }
    }
    let i = 2;
    while (existingNames.has(`${name} (${i})`)) i++;
    const unique = `${name} (${i})`;
    existingNames.add(unique);
    return unique;
}

function makeLegacySimplePrompt(oldGroup, usedIds = null) {
    let promptId = store.createLibraryPromptId();
    if (usedIds) {
        while (usedIds.has(promptId)) promptId = store.createLibraryPromptId();
        usedIds.add(promptId);
    }
    const oldName = String(oldGroup?.name || '提示词');
    return {
        id: promptId,
        label: oldName,
        content: String(oldGroup?.prompt ?? ''),
        tags: [],
        role: store.PROMPT_ROLES.includes(oldGroup?.role) ? oldGroup.role : '',
    };
}

/** 单组迁移（旧数据）→ 统一 simple 组内的一条提示词 */
function makeMergedLegacySimpleGroup(entries, existingNames, usedIds) {
    return {
        id: store.createPromptGroupId(),
        name: makeUniqueGroupName(existingNames, LEGACY_SIMPLE_GROUP_NAME),
        type: 'simple',
        role: 'user',
        prompts: entries.map(({ prompt }) => prompt),
    };
}

/** 旧版本（v1）迁移时每个旧组被拆成了独立的 simple 组：单条、label 与组名相同（或带作用域后缀） */
function isV1MigratedSimpleGroup(group) {
    if (!group || group.type !== 'simple') return false;
    const prompts = Array.isArray(group.prompts) ? group.prompts : [];
    if (prompts.length !== 1) return false;
    const p = prompts[0];
    if (!p || p.role) return false;
    const label = String(p.label || '');
    const name = String(group.name || '');
    return name === label || name.startsWith(`${label} · `);
}

/** 把某个 scope 的组引用从旧组 id 集合替换为合并组 id（保留顺序，仅替换一次） */
function replaceGroupRefs(ids, oldIdSet, mergedId) {
    const out = [];
    let inserted = false;
    for (const id of (Array.isArray(ids) ? ids : [])) {
        if (oldIdSet.has(id)) {
            if (!inserted) {
                out.push(mergedId);
                inserted = true;
            }
        } else if (!out.includes(id)) {
            out.push(id);
        }
    }
    return out;
}

/** 用组/提示词 id 集合计算允许的提示词子集：全选时返回空数组（留空=全部） */
function computePromptSubset(allowedIds, totalIds) {
    const allowed = [...new Set(allowedIds)];
    const total = [...new Set(totalIds)];
    if (allowed.length === total.length && total.every(id => allowed.includes(id))) return [];
    return allowed;
}

/**
 * 自动迁移旧提示词数据到提示词库（幂等、版本标记、先写库成功再清旧字段）。
 * 迁移来源：
 *   - generator.prompts[] → 每个生成内容一个 generator 类型组
 *   - 所有非 generator 提示词组（全局 / 模块 / 生成内容 async.promptGroups）→ 合并到同一个 simple 类型组
 *   - generator.activePromptId → fixedPromptId
 *   - 旧组 isDefault → module defaultPromptId / generator fixedPromptId
 * 兼容 v1 迁移已生成多个 simple 组的旧数据：v2 会把它们重新合并为同一个 simple 组。
 * @returns {Promise<{migrated:boolean, error?:Error, groupsAdded?:number}>}
 */
export async function runLegacyPromptLibraryMigration() {
    try {
        await store.ready();
        if (store.getPromptLibraryError()) {
            return { migrated: false, error: store.getPromptLibraryError() };
        }
        const lib = store.getPromptLibrary();
        const version = Number(lib.migrationVersion) || 0;
        if (version >= MIGRATION_VERSION) return { migrated: false };

        let result = { migrated: false };
        if (version === 0) result = await migrateLegacyPromptData(lib);
        else if (version === 1) result = await consolidateV1SimpleGroups(lib);

        // v3：把旧的模块 defaultPromptId / 生成内容 fixedPromptId 落到对应提示词组的 defaultPromptId
        const after = store.getPromptLibrary();
        if ((Number(after.migrationVersion) || 0) < MIGRATION_VERSION) {
            const res3 = await migrateGroupDefaults(after);
            result = {
                migrated: result.migrated || res3.migrated,
                groupsAdded: result.groupsAdded ?? res3.groupsAdded ?? 0,
            };
        }
        return result;
    } catch (err) {
        errorLog('[PromptLibrary] 旧提示词数据迁移失败（保留旧数据回退）:', err);
        return { migrated: false, error: err };
    }
}

/**
 * v3：组内默认提示词迁移。
 * 组默认提示词统一在「提示词库」中配置；把旧的模块 defaultPromptId / 生成内容 fixedPromptId(activePromptId)
 * 回填到其所在组的 defaultPromptId，避免已有配置丢失默认项。
 */
async function migrateGroupDefaults(lib) {
    const groups = JSON.parse(JSON.stringify(lib.groups || []));
    let genConfig = {};
    let moduleAsync = {};
    try {
        genConfig = configManager.getGeneratorConfig() || {};
        moduleAsync = configManager.getModuleAsyncConfig() || {};
    } catch (err) {
        errorLog('[PromptLibrary] 默认提示词迁移：读取配置失败:', err);
    }
    const moduleRef = moduleAsync.defaultPromptId || '';
    const moduleGroupIds = new Set(Array.isArray(moduleAsync.promptGroupIds) ? moduleAsync.promptGroupIds : []);
    const genRefs = [];
    for (const gen of (genConfig.generators || [])) {
        const gids = new Set(Array.isArray(gen.promptGroupIds) ? gen.promptGroupIds : []);
        const ref = gen.fixedPromptId || gen.activePromptId || '';
        if (ref) genRefs.push({ gids, ref });
    }

    let changed = false;
    for (const group of groups) {
        if (!store.isTextGroupType(group.type)) continue;
        const prompts = Array.isArray(group.prompts) ? group.prompts : [];
        const ids = new Set(prompts.map(p => p.id));
        // 清理指向已删除条目的默认提示词
        if (group.defaultPromptId && !ids.has(group.defaultPromptId)) {
            group.defaultPromptId = '';
            changed = true;
        }
        if (group.defaultPromptId && ids.has(group.defaultPromptId)) continue;
        let chosen = '';
        if (moduleRef && moduleGroupIds.has(group.id) && ids.has(moduleRef)) chosen = moduleRef;
        if (!chosen) {
            for (const { gids, ref } of genRefs) {
                if (gids.has(group.id) && ids.has(ref)) { chosen = ref; break; }
            }
        }
        if (chosen) {
            group.defaultPromptId = chosen;
            changed = true;
        }
    }

    store.mutatePromptLibrary((doc) => {
        doc.groups = groups;
        doc.migrationVersion = MIGRATION_VERSION;
    });
    await store.savePromptLibraryNow();
    return { migrated: changed, groupsAdded: 0 };
}

/** v1 修正：把 v1 迁移拆出的多个 simple 组合并回同一个 simple 组，并修复引用 */
async function consolidateV1SimpleGroups(lib) {
    let genConfig = null;
    let moduleAsync = null;
    try {
        genConfig = JSON.parse(JSON.stringify(configManager.getGeneratorConfig() || {}));
        moduleAsync = JSON.parse(JSON.stringify(configManager.getModuleAsyncConfig() || {}));
    } catch (err) {
        errorLog('[PromptLibrary] v1 迁移修正：读取配置失败:', err);
    }
    const groups = JSON.parse(JSON.stringify(lib.groups || []));
    const targets = groups.filter(isV1MigratedSimpleGroup);
    if (targets.length === 0) {
        store.mutatePromptLibrary((doc) => { doc.migrationVersion = 2; });
        await store.savePromptLibraryNow();
        return { migrated: false };
    }
    if (targets.length === 1) {
        store.mutatePromptLibrary((doc) => { doc.migrationVersion = 2; });
        await store.savePromptLibraryNow();
        return { migrated: false };
    }

    const existingNames = new Set(groups.map(g => g.name).filter(Boolean));
    const usedIds = new Set();
    groups.forEach(g => {
        if (g.id) usedIds.add(g.id);
        (g.prompts || []).forEach(p => { if (p.id) usedIds.add(p.id); });
    });

    const targetIdSet = new Set(targets.map(g => g.id));
    const promptsByOldGroup = new Map();
    const mergedPrompts = [];
    for (const g of targets) {
        const role = store.PROMPT_ROLES.includes(g.role) ? g.role : '';
        const ids = [];
        for (const p of (g.prompts || [])) {
            const np = {
                ...p,
                id: (typeof p.id === 'string' && p.id && !mergedPrompts.some(x => x.id === p.id))
                    ? p.id
                    : store.createLibraryPromptId(),
                label: String(p.label ?? ''),
                content: String(p.content ?? ''),
                tags: Array.isArray(p.tags) ? p.tags : [],
                role: store.PROMPT_ROLES.includes(p.role) ? p.role : role,
            };
            mergedPrompts.push(np);
            ids.push(np.id);
        }
        promptsByOldGroup.set(g.id, ids);
    }
    const mergedGroup = {
        id: store.createPromptGroupId(),
        name: makeUniqueGroupName(existingNames, LEGACY_SIMPLE_GROUP_NAME),
        type: 'simple',
        role: 'user',
        prompts: mergedPrompts,
    };
    const mergedPromptIds = mergedPrompts.map(p => p.id);
    const firstIdx = groups.findIndex(g => targetIdSet.has(g.id));
    const newGroups = groups.filter(g => !targetIdSet.has(g.id));
    newGroups.splice(Math.min(Math.max(firstIdx, 0), newGroups.length), 0, mergedGroup);

    // 修复生成内容引用
    if (genConfig) {
        const groupsById = new Map(groups.map(g => [g.id, g]));
        for (const gen of (genConfig.generators || [])) {
            const gids = Array.isArray(gen.promptGroupIds) ? gen.promptGroupIds : [];
            const matched = gids.filter(id => targetIdSet.has(id));
            if (matched.length === 0) {
                // 没引用被合并组则无需处理（但 old id 可能出现在 promptIds？先不处理）
                continue;
            }
            const oldPromptIds = Array.isArray(gen.promptIds) ? gen.promptIds : [];
            const matchedIds = new Set(matched.flatMap(id => promptsByOldGroup.get(id) || []));
            const allowedMatched = oldPromptIds.length === 0
                ? [...matchedIds]
                : oldPromptIds.filter(id => matchedIds.has(id));
            const otherIds = gids.filter(id => !targetIdSet.has(id));
            const otherPromptIds = [];
            for (const id of otherIds) {
                const g = groupsById.get(id);
                for (const p of (g?.prompts || [])) otherPromptIds.push(p.id);
            }
            const allowedOther = oldPromptIds.length === 0
                ? [...otherPromptIds]
                : oldPromptIds.filter(id => otherPromptIds.includes(id));
            gen.promptGroupIds = replaceGroupRefs(gids, targetIdSet, mergedGroup.id);
            const totalIds = [...mergedPromptIds, ...otherPromptIds];
            gen.promptIds = computePromptSubset([...allowedMatched, ...allowedOther], totalIds);
            if (gen.fixedPromptId && matchedIds.has(gen.fixedPromptId)) {
                // 提示词 id 保持不变，无需改写；仅确保仍在允许子集中
                if (gen.promptIds.length && !gen.promptIds.includes(gen.fixedPromptId)) {
                    gen.promptIds.push(gen.fixedPromptId);
                }
            }
        }
    }

    // 修复模块引用
    if (moduleAsync) {
        const gids = Array.isArray(moduleAsync.promptGroupIds) ? moduleAsync.promptGroupIds : [];
        if (gids.some(id => targetIdSet.has(id))) {
            moduleAsync.promptGroupIds = replaceGroupRefs(gids, targetIdSet, mergedGroup.id);
        }
    }

    store.mutatePromptLibrary((doc) => {
        doc.groups = newGroups;
        doc.migrationVersion = 2;
    });
    await store.savePromptLibraryNow();

    if (genConfig) {
        configManager.setGeneratorConfig(genConfig);
        configManager.saveGeneratorConfigNow();
    }
    if (moduleAsync) {
        configManager.setModuleAsyncConfig(moduleAsync);
        configManager.saveModuleConfigNow();
    }

    infoLog('[PromptLibrary] v1 迁移的 simple 组已合并', { merged: targets.length, prompts: mergedPrompts.length });
    return { migrated: true, groupsAdded: 1 };
}

/** 首次迁移：旧字段仍在配置里 */
async function migrateLegacyPromptData(lib) {
    const genConfig = JSON.parse(JSON.stringify(configManager.getGeneratorConfig() || {}));
    const genConfigRaw = genConfig.generators || [];
    const legacyGlobalAsync = JSON.parse(JSON.stringify(configManager.getGlobalAsyncConfig() || {}));
    const legacyModuleAsync = JSON.parse(JSON.stringify(configManager.getModuleAsyncConfig() || {}));

    const hasLegacy = genConfigRaw.some(g => (Array.isArray(g.prompts) && g.prompts.length > 0)
        || (Array.isArray(g.async?.promptGroups) && g.async.promptGroups.length > 0))
        || (Array.isArray(legacyGlobalAsync.promptGroups) && legacyGlobalAsync.promptGroups.length > 0)
        || (Array.isArray(legacyModuleAsync.promptGroups) && legacyModuleAsync.promptGroups.length > 0);
    if (!hasLegacy) {
        store.mutatePromptLibrary((doc) => { doc.migrationVersion = 2; });
        await store.savePromptLibraryNow();
        return { migrated: false };
    }

    const newGroups = JSON.parse(JSON.stringify(lib.groups || []));
    const existingNames = new Set(newGroups.map(g => g.name).filter(Boolean));
    const usedIds = new Set();
    newGroups.forEach(g => {
        if (g.id) usedIds.add(g.id);
        (g.prompts || []).forEach(p => { if (p.id) usedIds.add(p.id); });
    });
    let groupsAdded = 0;

    // 收集所有非 generator 旧组 → 合并到同一个 simple 组
    const legacySimpleEntries = [];
    const pushOldGroup = (oldGroup, scopeKey) => {
        if (!oldGroup || (!oldGroup.prompt && !oldGroup.name)) return null;
        const prompt = makeLegacySimplePrompt(oldGroup, usedIds);
        const entry = { prompt, scopeKey, isDefault: !!oldGroup.isDefault };
        legacySimpleEntries.push(entry);
        return prompt;
    };

    const globalPromptIds = [];
    let globalDefaultPromptId = '';
    for (const og of (legacyGlobalAsync.promptGroups || [])) {
        const p = pushOldGroup(og, 'global');
        if (!p) continue;
        globalPromptIds.push(p.id);
        if (og.isDefault) globalDefaultPromptId = p.id;
    }
    legacyGlobalAsync.promptGroups = [];

    const modulePromptIds = [];
    let moduleLocalDefaultPromptId = '';
    for (const og of (legacyModuleAsync.promptGroups || [])) {
        const p = pushOldGroup(og, 'module');
        if (!p) continue;
        modulePromptIds.push(p.id);
        if (og.isDefault) moduleLocalDefaultPromptId = p.id;
    }
    legacyModuleAsync.promptGroups = [];

    // 生成内容：prompts → generator 组；async.promptGroups → 收集到合并 simple 组
    const genSimplePromptIds = new Map();
    const genGenPromptIds = new Map();
    const genLocalDefault = new Map();
    for (const gen of genConfigRaw) {
        const scopeLabel = gen.displayName || gen.name || '';
        const genPrompts = Array.isArray(gen.prompts) ? gen.prompts : [];
        if (genPrompts.length > 0) {
            const groupId = store.createPromptGroupId();
            const prompts = genPrompts.map(p => {
                const np = normalizeLegacyPromptToLibrary(p, 'generator');
                if (!np.id || usedIds.has(np.id)) np.id = store.createLibraryPromptId();
                usedIds.add(np.id);
                return np;
            });
            newGroups.push({
                id: groupId,
                name: makeUniqueGroupName(existingNames, scopeLabel || gen.name || '生成内容'),
                type: 'generator',
                role: 'user',
                prompts,
            });
            groupsAdded++;
            gen.promptGroupIds = Array.isArray(gen.promptGroupIds) ? gen.promptGroupIds : [];
            if (!gen.promptGroupIds.includes(groupId)) gen.promptGroupIds.push(groupId);
            genGenPromptIds.set(gen, prompts.map(p => p.id));
        }
        gen.prompts = [];

        const genAsyncGroups = Array.isArray(gen.async?.promptGroups) ? gen.async.promptGroups : [];
        const ids = [];
        for (const og of genAsyncGroups) {
            const p = pushOldGroup(og, `gen:${gen.name || scopeLabel}`);
            if (!p) continue;
            ids.push(p.id);
            if (og.isDefault) genLocalDefault.set(gen, p.id);
        }
        genSimplePromptIds.set(gen, ids);
        if (gen.async && Array.isArray(gen.async.promptGroups)) gen.async.promptGroups = [];
        if (!gen.fixedPromptId && gen.activePromptId) gen.fixedPromptId = gen.activePromptId;
        gen.activePromptId = '';
    }

    // 创建合并后的唯一 simple 组
    let mergedSimpleGroup = null;
    if (legacySimpleEntries.length > 0) {
        mergedSimpleGroup = makeMergedLegacySimpleGroup(legacySimpleEntries, existingNames, usedIds);
        newGroups.push(mergedSimpleGroup);
        groupsAdded++;
    }

    if (mergedSimpleGroup) {
        const mergedId = mergedSimpleGroup.id;
        const mergedAllIds = mergedSimpleGroup.prompts.map(p => p.id);
        // 模块：只要旧数据里有模块或全局的提示词组，就启用合并组
        const moduleHadLegacy = globalPromptIds.length > 0 || modulePromptIds.length > 0;
        if (moduleHadLegacy || Array.isArray(legacyModuleAsync.promptGroupIds) && legacyModuleAsync.promptGroupIds.length) {
            legacyModuleAsync.promptGroupIds = Array.isArray(legacyModuleAsync.promptGroupIds) ? legacyModuleAsync.promptGroupIds : [];
            if (!legacyModuleAsync.promptGroupIds.includes(mergedId)) legacyModuleAsync.promptGroupIds.push(mergedId);
        }
        if (!moduleHadLegacy && legacyModuleAsync.defaultPromptId) {
            // 保持原 defaultPromptId（若指向旧 prompt id 仍有效）
        }
        if (moduleLocalDefaultPromptId) legacyModuleAsync.defaultPromptId = moduleLocalDefaultPromptId;
        else if (globalDefaultPromptId && !legacyModuleAsync.defaultPromptId) legacyModuleAsync.defaultPromptId = globalDefaultPromptId;

        // 生成内容：启用合并组 + 用 promptIds 限定该生成内容原本可见的子集
        for (const gen of genConfigRaw) {
            const localIds = genSimplePromptIds.get(gen) || [];
            const hasSimpleScope = localIds.length > 0 || globalPromptIds.length > 0;
            if (!hasSimpleScope && !(Array.isArray(gen.promptGroupIds) && gen.promptGroupIds.includes(mergedId))) continue;
            gen.promptGroupIds = Array.isArray(gen.promptGroupIds) ? gen.promptGroupIds : [];
            if (!gen.promptGroupIds.includes(mergedId)) gen.promptGroupIds.push(mergedId);
            const genIds = genGenPromptIds.get(gen) || [];
            const totalIds = [...genIds, ...mergedAllIds];
            const allowedIds = [...genIds, ...localIds, ...globalPromptIds];
            gen.promptIds = computePromptSubset(allowedIds, totalIds);
            if (!gen.fixedPromptId) {
                const localDef = genLocalDefault.get(gen);
                if (localDef) gen.fixedPromptId = localDef;
                else if (globalDefaultPromptId) gen.fixedPromptId = globalDefaultPromptId;
            }
        }
    } else {
        // 没有非 generator 旧组时，仍保留生成内容默认值映射
        for (const gen of genConfigRaw) {
            if (!gen.fixedPromptId) {
                const localDef = genLocalDefault.get(gen);
                if (localDef) gen.fixedPromptId = localDef;
                else if (globalDefaultPromptId) gen.fixedPromptId = globalDefaultPromptId;
            }
            if (Array.isArray(gen.promptGroupIds) && gen.promptGroupIds.length === 0 && (genGenPromptIds.get(gen) || []).length) {
                gen.promptGroupIds = [...gen.promptGroupIds];
            }
        }
        if (moduleLocalDefaultPromptId) legacyModuleAsync.defaultPromptId = moduleLocalDefaultPromptId;
        else if (globalDefaultPromptId && !legacyModuleAsync.defaultPromptId) legacyModuleAsync.defaultPromptId = globalDefaultPromptId;
    }

    // 先写库文件成功，再清旧字段
    store.mutatePromptLibrary((doc) => {
        doc.groups = newGroups;
        doc.migrationVersion = 2;
    });
    await store.savePromptLibraryNow();

    // 清旧字段并持久化
    configManager.setGeneratorConfig(genConfig);
    configManager.saveGeneratorConfigNow();
    configManager.setGlobalAsyncConfig(legacyGlobalAsync);
    configManager.setModuleAsyncConfig(legacyModuleAsync);
    configManager.saveModuleConfigNow();

    infoLog('[PromptLibrary] 旧提示词数据已迁移到提示词库', { groupsAdded });
    return { migrated: true, groupsAdded };
}

export default {
    libraryPromptToCandidate,
    getGeneratorLibraryCandidates,
    resolveGeneratorPromptCandidates,
    findPromptCandidateById,
    getGeneratorPopupGroups,
    getModulePopupGroups,
    getImagePopupGroups,
    getVoicePopupGroups,
    resolveDefaultModulePrompt,
    resolveDefaultImagePrompt,
    resolveDefaultVoicePrompt,
    collectImageGroupPromptCandidates,
    setImageFeatureDefaultPromptId,
    inspectDefaultImagePromptsStatus,
    restoreDefaultImagePrompts,
    inspectDefaultVoicePromptsStatus,
    restoreDefaultVoicePrompts,
    ensureDefaultImagePromptGroup,
    ensureDefaultVoicePromptGroup,
    ensureDefaultCharacterAiPromptInImageGroup,
    ensureDefaultOutfitAiPromptInImageGroup,
    resolveDefaultPromptGroup,
    getScopePromptGroupIds,
    collectPromptReferences,
    cleanupPromptReferences,
    runLegacyPromptLibraryMigration,
};
