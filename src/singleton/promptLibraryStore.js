// 提示词库存储（独立文件 user/files/ccore_prompt_library_store.json）
// 结构：{ schemaVersion: 1, updatedAt, groups: [{ id, name, type, role, defaultPromptId, prompts: [...] }] }
// - 内存缓存（同步读取，供弹窗/生成/编辑器使用）
// - 启动时异步加载；读取失败不视为空库（禁止保存，避免覆盖已有数据）
// - 修改先更新内存，防抖串行落盘；派发 ccore:prompt-library-changed

import { readRawDocument, writeRawDocument } from '../shared/userFileBridge.js';
import { debugLog, errorLog, infoLog } from '../utils/logger.js';
import {
    IMAGE_GROUP_TYPE,
    normalizeImagePresetPrompt,
    normalizeImageGroup,
    flattenLibraryImagePresets,
    collectTagsByGroupCategory,
} from '../services/image/imagePresetCore.js';
import {
    normalizePromptPostAction,
    isDefaultPostAction,
} from '../services/postActionCore.js';
import {
    normalizePromptPreAction,
    isDefaultPreAction,
} from '../services/preActionCore.js';

export const PROMPT_LIBRARY_SCOPE = 'prompt-library';
export const PROMPT_LIBRARY_EVENT = 'ccore:prompt-library-changed';
export const PROMPT_LIBRARY_SAVED_EVENT = 'ccore:prompt-library-saved';
export const PROMPT_LIBRARY_SCHEMA_VERSION = 1;
export { IMAGE_GROUP_TYPE };
/** 文本类组类型（可被生成内容/模块引用） */
export const TEXT_GROUP_TYPES = ['simple', 'generator'];
export const PROMPT_ROLES = ['user', 'assistant', 'system'];

const SAVE_DEBOUNCE_MS = 300;

let library = null;
let loaded = false;
let loadingPromise = null;
let loadError = null;
let dirty = false;
let saveTimer = null;
let savePromise = Promise.resolve();
let lastSaveError = null;

function createEmptyLibrary() {
    return { schemaVersion: PROMPT_LIBRARY_SCHEMA_VERSION, updatedAt: 0, groups: [] };
}

export function createPromptGroupId() {
    return `pg_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function createLibraryPromptId() {
    return `p_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function isTextGroupType(type) {
    return TEXT_GROUP_TYPES.includes(type);
}

export function isImageGroupType(type) {
    return type === IMAGE_GROUP_TYPE;
}

function normalizeRole(role, fallback = 'user') {
    return PROMPT_ROLES.includes(role) ? role : fallback;
}

function normalizePrompt(p, groupType) {
    const src = p && typeof p === 'object' ? p : {};
    const base = {
        ...src,
        id: typeof src.id === 'string' && src.id ? src.id : createLibraryPromptId(),
        label: String(src.label ?? ''),
        content: String(src.content ?? ''),
        tags: Array.isArray(src.tags)
            ? [...new Set(src.tags.map(t => String(t ?? '').trim()).filter(Boolean))]
            : [],
    };
    if (isImageGroupType(groupType)) {
        return normalizeImagePresetPrompt(src, { createIdFn: createLibraryPromptId });
    }
    if (!isTextGroupType(groupType)) {
        // 未知类型：只补公共字段，其余原样保留
        return base;
    }
    base.role = PROMPT_ROLES.includes(src.role) ? src.role : '';
    if (src.preAction && !isDefaultPreAction(src.preAction)) {
        base.preAction = normalizePromptPreAction(src.preAction);
    } else {
        delete base.preAction;
    }
    if (src.postAction && !isDefaultPostAction(src.postAction)) {
        base.postAction = normalizePromptPostAction(src.postAction);
    } else {
        delete base.postAction;
    }
    if (groupType === 'generator') {
        base.source = typeof src.source === 'string' ? src.source : '';
        base.sourceUrl = typeof src.sourceUrl === 'string' ? src.sourceUrl : '';
        base.floorMode = src.floorMode === 'latest' || src.floorMode === 'range' ? src.floorMode : 'current';
        base.floorRange = {
            start: Number.isFinite(Number(src.floorRange?.start)) ? Math.max(0, Math.min(100, Math.round(Number(src.floorRange.start)))) : 0,
            end: Number.isFinite(Number(src.floorRange?.end)) ? Math.max(0, Math.min(100, Math.round(Number(src.floorRange.end)))) : 100,
            startBase: src.floorRange?.startBase === 'target' ? 'target' : 'first',
            endBase: src.floorRange?.endBase === 'target' ? 'target' : 'latest',
        };
        base.refsMode = src.refsMode === 'custom' ? 'custom' : 'none';
        base.refsPrefix = typeof src.refsPrefix === 'string' ? src.refsPrefix : '';
        base.refsSuffix = typeof src.refsSuffix === 'string' ? src.refsSuffix : '';
    }
    return base;
}

function normalizeGroup(g) {
    const src = g && typeof g === 'object' ? g : {};
    const type = typeof src.type === 'string' && src.type ? src.type : 'simple';
    if (isImageGroupType(type)) {
        return normalizeImageGroup(src, {
            createGroupIdFn: createPromptGroupId,
            createPromptIdFn: createLibraryPromptId,
        });
    }
    const normalized = {
        ...src,
        id: typeof src.id === 'string' && src.id ? src.id : createPromptGroupId(),
        name: String(src.name ?? ''),
        type,
        prompts: Array.isArray(src.prompts) ? src.prompts.map(p => normalizePrompt(p, type)) : [],
    };
    if (isTextGroupType(type)) {
        normalized.role = normalizeRole(src.role, 'user');
        normalized.defaultPromptId = typeof src.defaultPromptId === 'string' ? src.defaultPromptId : '';
        // 快速回复栏显示方式：none=不显示，items=每条提示词一个按钮，group=组按钮点击弹窗筛选
        normalized.quickReplyMode = src.quickReplyMode === 'items' || src.quickReplyMode === 'group'
            ? src.quickReplyMode
            : 'none';
        // 快速回复按钮点击行为：insert=填入输入框，send=填入后直接发送
        normalized.quickReplyClickAction = src.quickReplyClickAction === 'send' ? 'send' : 'insert';
    }
    return normalized;
}

export function normalizePromptLibrary(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.groups)) {
        return createEmptyLibrary();
    }
    return {
        ...raw,
        schemaVersion: PROMPT_LIBRARY_SCHEMA_VERSION,
        updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : 0,
        groups: raw.groups.map(normalizeGroup),
    };
}

function emitChanged() {
    try { window.dispatchEvent(new CustomEvent(PROMPT_LIBRARY_EVENT)); } catch { /* 忽略 */ }
    try { document.dispatchEvent(new CustomEvent(PROMPT_LIBRARY_EVENT)); } catch { /* 忽略 */ }
}

async function loadInternal() {
    try {
        const raw = await readRawDocument(PROMPT_LIBRARY_SCOPE);
        if (raw && !Array.isArray(raw.groups)) {
            throw new Error('[PromptLibraryStore] 提示词库文件结构无效（缺少 groups 数组）');
        }
        library = raw ? normalizePromptLibrary(raw) : createEmptyLibrary();
        loadError = null;
        debugLog('[PromptLibraryStore] 已加载提示词库', { groups: library.groups.length });
    } catch (err) {
        loadError = err;
        errorLog('[PromptLibraryStore] 读取提示词库失败（禁止保存以免覆盖已有数据）:', err);
    } finally {
        loaded = true;
    }
    return library;
}

/** 等待首次加载完成（成功或失败都 resolve；用 getPromptLibraryError 判断失败） */
export function ready() {
    if (!loadingPromise) loadingPromise = loadInternal();
    return loadingPromise;
}

export function isPromptLibraryLoaded() {
    return loaded;
}

export function getPromptLibraryError() {
    return loadError;
}

/** 同步取库文档（未加载完成时返回空结构，仅用于渲染兜底） */
export function getPromptLibrary() {
    if (!library) return createEmptyLibrary();
    return library;
}

export function getPromptGroups() {
    return getPromptLibrary().groups;
}

export function isTextPromptGroup(group) {
    return !!group && isTextGroupType(group.type);
}

export function getTextPromptGroups() {
    return getPromptGroups().filter(isTextPromptGroup);
}

export function isImagePromptGroup(group) {
    return !!group && isImageGroupType(group.type);
}

export function getImagePromptGroups() {
    return getPromptGroups().filter(isImagePromptGroup);
}

export function getAllImagePresets() {
    return flattenLibraryImagePresets(getPromptLibrary());
}

export function getImageTagCatalog() {
    return collectTagsByGroupCategory(getPromptGroups(), 'image');
}

export function getPromptGroupById(id) {
    if (!id) return null;
    return getPromptGroups().find(g => g.id === id) || null;
}

/** 按提示词 id 查找所在组与条目 */
export function findPromptInLibrary(promptId) {
    if (!promptId) return null;
    for (const group of getPromptGroups()) {
        const prompt = (group.prompts || []).find(p => p.id === promptId);
        if (prompt) return { group, prompt };
    }
    return null;
}

/** 生效 role：条目 role || 组 role || user */
export function resolvePromptRole(prompt, group) {
    if (PROMPT_ROLES.includes(prompt?.role)) return prompt.role;
    if (PROMPT_ROLES.includes(group?.role)) return group.role;
    return 'user';
}

/** 提示词库是否有未落盘改动 */
export function isPromptLibraryDirty() {
    return dirty;
}

export function getPromptLibrarySaveError() {
    return lastSaveError;
}

function schedulePersist() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        saveTimer = null;
        savePromptLibraryNow().catch(() => { /* 错误已记录 */ });
    }, SAVE_DEBOUNCE_MS);
}

/**
 * 修改提示词库（同步更新内存，防抖落盘）。
 * 读取失败 / 尚未加载时抛错，阻止写入。
 * @param {(lib:Object)=>*} mutator
 */
export function mutatePromptLibrary(mutator) {
    if (loadError) throw loadError;
    if (!loaded || !library) throw new Error('[PromptLibraryStore] 提示词库尚未加载完成');
    const result = mutator(library);
    library.updatedAt = Date.now();
    dirty = true;
    schedulePersist();
    emitChanged();
    return result;
}

/** 立即落盘（等待前一次写入后串行执行） */
export function savePromptLibraryNow() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    if (loadError) return Promise.reject(loadError);
    if (!loaded || !library) return Promise.reject(new Error('[PromptLibraryStore] 提示词库尚未加载完成'));
    const snapshot = JSON.parse(JSON.stringify(library));
    dirty = false;
    const task = savePromise.then(async () => {
        try {
            await writeRawDocument(PROMPT_LIBRARY_SCOPE, snapshot);
            lastSaveError = null;
            infoLog('[PromptLibraryStore] 提示词库已保存', { groups: snapshot.groups.length });
            try { window.dispatchEvent(new CustomEvent(PROMPT_LIBRARY_SAVED_EVENT)); } catch { /* 忽略 */ }
            try { document.dispatchEvent(new CustomEvent(PROMPT_LIBRARY_SAVED_EVENT)); } catch { /* 忽略 */ }
        } catch (err) {
            lastSaveError = err;
            dirty = true;
            throw err;
        }
    });
    savePromise = task.catch(() => {});
    return task;
}

/**
 * 显式保存草稿文档：规范化 → 写盘成功后才替换内存中的生效库并派发事件。
 * 写盘失败时保持原生效库不变，调用方草稿仍可继续修改/重试。
 * @param {Object} doc 草稿提示词库文档
 * @returns {Promise<Object>} 已保存的规范化快照（新对象）
 */
export async function commitPromptLibraryDocument(doc) {
    if (loadError) throw loadError;
    if (!loaded) await ready();
    if (loadError) throw loadError;
    if (!library) throw new Error('[PromptLibraryStore] 提示词库尚未加载完成');
    const normalized = normalizePromptLibrary(doc);
    const snapshot = JSON.parse(JSON.stringify(normalized));
    await writeRawDocument(PROMPT_LIBRARY_SCOPE, snapshot);
    library = snapshot;
    dirty = false;
    lastSaveError = null;
    infoLog('[PromptLibraryStore] 提示词库已保存', { groups: snapshot.groups.length });
    try { window.dispatchEvent(new CustomEvent(PROMPT_LIBRARY_SAVED_EVENT)); } catch { /* 忽略 */ }
    try { document.dispatchEvent(new CustomEvent(PROMPT_LIBRARY_SAVED_EVENT)); } catch { /* 忽略 */ }
    emitChanged();
    return JSON.parse(JSON.stringify(snapshot));
}

/** 仅测试/重载场景：重置内存状态并重新加载 */
export function reloadPromptLibrary() {
    library = null;
    loaded = false;
    loadingPromise = null;
    loadError = null;
    dirty = false;
    lastSaveError = null;
    return ready();
}

// 模块加载即预取（不阻塞调用方；失败由 getPromptLibraryError 暴露）
ready().catch(() => { /* 忽略 */ });

export default {
    ready,
    isPromptLibraryLoaded,
    getPromptLibraryError,
    getPromptLibrary,
    getPromptGroups,
    getTextPromptGroups,
    isImageGroupType,
    isImagePromptGroup,
    getImagePromptGroups,
    getAllImagePresets,
    getImageTagCatalog,
    getPromptGroupById,
    findPromptInLibrary,
    resolvePromptRole,
    isPromptLibraryDirty,
    getPromptLibrarySaveError,
    mutatePromptLibrary,
    savePromptLibraryNow,
    commitPromptLibraryDocument,
    reloadPromptLibrary,
};
