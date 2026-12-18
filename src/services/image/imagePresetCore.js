// src/services/image/imagePresetCore.js
// 提示词库 `type: 'image'` 图像预设核心纯逻辑（零 ST 依赖）：
// 规范化、拍平列表、默认预设解析、文本/图像标签池隔离、孤立预览图筛选与智绘姬预设导入规划。

export const IMAGE_GROUP_TYPE = 'image';
export const IMAGE_PRESET_PROVIDERS = Object.freeze(['nai', 'sd', 'comfyui']);
export const DEFAULT_IMAGE_PRESET_GROUP_NAME = '画风预设';
export const PRESET_PREVIEW_FILE_PREFIX = 'preset_preview_';

function fallbackGroupId() {
    return `pg_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function fallbackPromptId() {
    return `p_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function cleanTagList(rawTags) {
    if (!Array.isArray(rawTags)) return [];
    return [...new Set(rawTags.map(t => String(t ?? '').trim()).filter(Boolean))];
}

function normalizeProvider(raw, fallback = 'nai') {
    const val = String(raw ?? '').trim().toLowerCase();
    return IMAGE_PRESET_PROVIDERS.includes(val) ? val : fallback;
}

/**
 * 规范化预设预览图引用
 * @param {*} raw
 * @returns {{ provider: 'ccore'|'chatu8', path: string, id?: string }|null}
 */
export function normalizePreviewImageRef(raw) {
    if (!raw) return null;
    if (typeof raw === 'string') {
        const clean = raw.trim().replace(/^\/+/, '');
        if (!clean) return null;
        return { provider: 'ccore', path: clean };
    }
    if (typeof raw !== 'object') return null;
    const provider = raw.provider === 'chatu8' ? 'chatu8' : 'ccore';
    const path = String(raw.path ?? '').trim().replace(/^\/+/, '');
    const id = String(raw.id ?? '').trim();
    if (!path && !id) return null;
    const out = { provider, path };
    if (id) out.id = id;
    return out;
}

/**
 * 规范化 `type: 'image'` 组内的单条预设（移除文本组专有字段，保留未知扩展字段）
 * @param {*} raw
 * @param {{ createIdFn?: Function, defaultProvider?: string }} [options]
 * @returns {Object}
 */
export function normalizeImagePresetPrompt(raw, { createIdFn = fallbackPromptId, defaultProvider = 'nai' } = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const out = { ...src };

    // 剥离文本类提示词专有字段
    for (const textOnlyKey of ['role', 'floorMode', 'floorRange', 'refsMode', 'refsPrefix', 'refsSuffix']) {
        delete out[textOnlyKey];
    }

    const label = String(src.label ?? src.name ?? '').trim();
    const content = String(src.content ?? src.fixedPrompt ?? src.prefix ?? '').trim();
    const fixedPromptEnd = String(src.fixedPromptEnd ?? src.fixedPrompt_end ?? src.suffix ?? '').trim();
    const negativePrompt = String(src.negativePrompt ?? src.negative ?? '').trim();
    const createdAtNum = Number(src.createdAt);
    const updatedAtNum = Number(src.updatedAt);
    const sortOrderNum = Number(src.sortOrder);

    out.id = typeof src.id === 'string' && src.id.trim() ? src.id.trim() : createIdFn();
    out.label = label;
    out.content = content;
    out.fixedPromptEnd = fixedPromptEnd;
    out.negativePrompt = negativePrompt;
    out.tags = cleanTagList(src.tags);
    out.provider = normalizeProvider(src.provider, normalizeProvider(defaultProvider, 'nai'));
    out.favorite = Boolean(src.favorite);
    out.externalName = typeof src.externalName === 'string' ? src.externalName.trim() : '';
    out.previewImageRef = normalizePreviewImageRef(src.previewImageRef);
    out.extra = (src.extra && typeof src.extra === 'object' && !Array.isArray(src.extra))
        ? { ...src.extra }
        : null;
    out.createdAt = Number.isFinite(createdAtNum) && createdAtNum > 0 ? createdAtNum : 0;
    out.updatedAt = Number.isFinite(updatedAtNum) && updatedAtNum > 0 ? updatedAtNum : 0;
    out.sortOrder = Number.isFinite(sortOrderNum) ? sortOrderNum : 0;

    delete out.name;
    delete out.fixedPrompt;
    delete out.fixedPrompt_end;
    delete out.prefix;
    delete out.suffix;
    delete out.negative;
    return out;
}

/**
 * 规范化 `type: 'image'` 提示词组
 * @param {*} raw
 * @param {{ createGroupIdFn?: Function, createPromptIdFn?: Function }} [options]
 * @returns {Object}
 */
export function normalizeImageGroup(raw, { createGroupIdFn = fallbackGroupId, createPromptIdFn = fallbackPromptId } = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const provider = normalizeProvider(src.provider, 'nai');
    const prompts = Array.isArray(src.prompts)
        ? src.prompts.map((p, idx) => {
            const norm = normalizeImagePresetPrompt(p, { createIdFn: createPromptIdFn, defaultProvider: provider });
            if (!Number.isFinite(Number(p?.sortOrder))) norm.sortOrder = idx;
            return norm;
        })
        : [];
    const tagCatalog = cleanTagList([
        ...(Array.isArray(src.tagCatalog) ? src.tagCatalog : []),
        ...prompts.flatMap(p => p.tags || []),
    ]);

    const out = {
        ...src,
        id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : createGroupIdFn(),
        name: String(src.name ?? '').trim() || DEFAULT_IMAGE_PRESET_GROUP_NAME,
        type: IMAGE_GROUP_TYPE,
        provider,
        tagCatalog,
        prompts,
    };

    delete out.role;
    delete out.defaultPromptId;
    delete out.quickReplyMode;
    delete out.quickReplyClickAction;
    return out;
}

/**
 * 严格按组大类隔离收集标签池（text: simple+generator；image: image 组 tagCatalog + prompts[].tags）
 * @param {Array<Object>} groups
 * @param {'text'|'image'} [category='text']
 * @returns {string[]}
 */
export function collectTagsByGroupCategory(groups = [], category = 'text') {
    const list = Array.isArray(groups) ? groups : [];
    const set = new Set();
    for (const g of list) {
        if (!g || typeof g !== 'object') continue;
        const isImg = g.type === IMAGE_GROUP_TYPE;
        if (category === 'image' && !isImg) continue;
        if (category !== 'image' && isImg) continue;
        if (isImg && Array.isArray(g.tagCatalog)) {
            for (const t of g.tagCatalog) {
                const clean = String(t ?? '').trim();
                if (clean) set.add(clean);
            }
        }
        for (const p of (Array.isArray(g.prompts) ? g.prompts : [])) {
            if (!p || !Array.isArray(p.tags)) continue;
            for (const t of p.tags) {
                const clean = String(t ?? '').trim();
                if (clean) set.add(clean);
            }
        }
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'zh'));
}

/**
 * 拍平提示词库中全部 `type: 'image'` 组的预设条目为统一视图列表
 * @param {Object} library
 * @returns {Array<Object>}
 */
export function flattenLibraryImagePresets(library) {
    const groups = Array.isArray(library?.groups) ? library.groups : [];
    const out = [];
    for (const g of groups) {
        if (!g || g.type !== IMAGE_GROUP_TYPE) continue;
        const prompts = Array.isArray(g.prompts) ? g.prompts : [];
        for (let i = 0; i < prompts.length; i++) {
            const p = normalizeImagePresetPrompt(prompts[i], { defaultProvider: g.provider || 'nai' });
            const name = p.label || p.externalName || `未命名预设 #${i + 1}`;
            out.push({
                id: p.id,
                groupId: g.id,
                groupName: g.name || DEFAULT_IMAGE_PRESET_GROUP_NAME,
                name,
                label: name,
                prefix: p.content,
                suffix: p.fixedPromptEnd,
                negative: p.negativePrompt,
                tags: [...p.tags],
                favorite: p.favorite,
                provider: p.provider || g.provider || 'nai',
                previewImageRef: p.previewImageRef,
                externalName: p.externalName,
                extra: p.extra,
                createdAt: p.createdAt,
                updatedAt: p.updatedAt,
                sortOrder: Number.isFinite(Number(p.sortOrder)) ? Number(p.sortOrder) : i,
                available: true,
            });
        }
    }
    return out;
}

/**
 * 从提示词库 `type: 'image'` 组解析画风预设
 * 优先级：id > label 忽略大小写 > externalName 忽略大小写；空引用回退 defaultPresetId
 * @param {string|null|undefined} presetRef
 * @param {{ library?: Object, defaultPresetId?: string }} [options]
 * @returns {{ status: 'none'|'ok'|'missing', id: string, name: string, prefix: string, suffix: string, negative: string, missing: boolean, reason: string }}
 */
export function resolveLibraryImagePreset(presetRef, { library = null, defaultPresetId = '' } = {}) {
    const rawRef = presetRef === undefined || presetRef === null ? '' : String(presetRef).trim();
    const effectiveRef = rawRef || String(defaultPresetId || '').trim();

    if (!effectiveRef) {
        return {
            status: 'none',
            id: '',
            name: '',
            prefix: '',
            suffix: '',
            negative: '',
            missing: false,
            reason: '',
        };
    }

    const list = flattenLibraryImagePresets(library);
    let match = list.find(p => p.id === effectiveRef) || null;
    if (!match) {
        const lower = effectiveRef.toLowerCase();
        match = list.find(p => p.name.toLowerCase() === lower) || null;
    }
    if (!match) {
        const lower = effectiveRef.toLowerCase();
        match = list.find(p => p.externalName && p.externalName.toLowerCase() === lower) || null;
    }

    if (match) {
        return {
            status: 'ok',
            id: match.id,
            name: match.name,
            prefix: match.prefix,
            suffix: match.suffix,
            negative: match.negative,
            missing: false,
            reason: '',
        };
    }

    return {
        status: 'missing',
        id: effectiveRef,
        name: effectiveRef,
        prefix: '',
        suffix: '',
        negative: '',
        missing: true,
        reason: `提示词库中未找到画风预设「${effectiveRef}」`,
    };
}

/**
 * 筛选出不再被任何 `image` 组条目引用的独立预览图路径（严格限于 ccore_images/preset_preview_*）
 * @param {string[]} candidatePaths
 * @param {Object} library
 * @returns {string[]}
 */
export function findOrphanPresetPreviewPaths(candidatePaths = [], library = null) {
    const referenced = new Set();
    for (const p of flattenLibraryImagePresets(library)) {
        const path = String(p?.previewImageRef?.path || '').trim().replace(/^\/+/, '');
        if (path) referenced.add(path);
    }

    const orphans = [];
    const seen = new Set();
    for (const raw of (Array.isArray(candidatePaths) ? candidatePaths : [])) {
        const clean = String(raw ?? '').trim().replace(/^\/+/, '');
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        if (!/(^|\/)ccore_images\/preset_preview_/i.test(clean)) continue;
        if (!referenced.has(clean)) orphans.push(clean);
    }
    return orphans;
}

/**
 * 从智绘姬 runtime 配置与本地 nai_preset_config 提取可导入预设清单
 * @param {Object} chatu8Settings
 * @param {{ presets?: Array, tags?: Array }} [localNaiConfig]
 * @returns {{ presets: Array<Object>, tagCatalog: string[] }}
 */
export function extractChatu8Presets(chatu8Settings, localNaiConfig = {}) {
    const chatu8 = chatu8Settings && typeof chatu8Settings === 'object' ? chatu8Settings : {};
    const yushe = chatu8.yushe && typeof chatu8.yushe === 'object' ? chatu8.yushe : {};
    const imgStorage = chatu8.configImageStorage && typeof chatu8.configImageStorage === 'object' ? chatu8.configImageStorage : {};

    const localByName = new Map();
    for (const lp of (Array.isArray(localNaiConfig?.presets) ? localNaiConfig.presets : [])) {
        if (lp && lp.name) localByName.set(String(lp.name), lp);
    }

    const tagSet = new Set();
    for (const t of (Array.isArray(localNaiConfig?.tags) ? localNaiConfig.tags : [])) {
        const name = typeof t === 'string' ? t.trim() : String(t?.name || '').trim();
        if (name) tagSet.add(name);
    }

    const items = [];
    const keys = Object.keys(yushe);
    for (let i = 0; i < keys.length; i++) {
        const name = String(keys[i] || '').trim();
        const raw = yushe[keys[i]];
        if (!name || !raw || typeof raw !== 'object') continue;
        const local = localByName.get(name);
        const tags = cleanTagList(local?.tags);
        tags.forEach(t => tagSet.add(t));

        const previewImageId = typeof raw.previewImageId === 'string' ? raw.previewImageId.trim() : '';
        const storagePath = previewImageId && imgStorage[previewImageId]?.path
            ? String(imgStorage[previewImageId].path).trim()
            : '';

        items.push({
            name,
            label: name,
            externalName: name,
            content: String(raw.fixedPrompt || '').trim(),
            fixedPromptEnd: String(raw.fixedPrompt_end || '').trim(),
            negativePrompt: String(raw.negativePrompt || '').trim(),
            tags,
            favorite: Boolean(local?.favorite),
            provider: 'nai',
            previewImageId,
            chatu8PreviewPath: storagePath,
            createdAt: Number(local?.createdAt) || 0,
            updatedAt: Number(local?.updatedAt) || 0,
            sortOrder: Number.isFinite(Number(local?.sortOrder)) ? Number(local.sortOrder) : i,
        });
    }

    items.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    return {
        presets: items,
        tagCatalog: [...tagSet].sort((a, b) => a.localeCompare(b, 'zh')),
    };
}

/**
 * 规划将智绘姬预设导入目标 `image` 组的写入方案（不直接写盘，方便测试与预览冲突）
 * @param {Array<Object>} existingPrompts
 * @param {Array<Object>} selectedEntries
 * @param {{ conflictMode?: 'skip'|'overwrite'|'duplicate', createIdFn?: Function }} [options]
 * @returns {{ prompts: Array<Object>, addedCount: number, overwrittenCount: number, duplicatedCount: number, skippedCount: number, droppedPreviewPaths: string[] }}
 */
export function planChatu8PresetImport(existingPrompts = [], selectedEntries = [], {
    conflictMode = 'skip',
    createIdFn = fallbackPromptId,
} = {}) {
    const nextPrompts = (Array.isArray(existingPrompts) ? existingPrompts : [])
        .map(p => normalizeImagePresetPrompt(p, { createIdFn }));
    const usedLabels = new Set(nextPrompts.map(p => p.label.toLowerCase()).filter(Boolean));
    const droppedPreviewPaths = [];

    let addedCount = 0;
    let overwrittenCount = 0;
    let duplicatedCount = 0;
    let skippedCount = 0;

    for (const rawEntry of (Array.isArray(selectedEntries) ? selectedEntries : [])) {
        if (!rawEntry || !String(rawEntry.label || rawEntry.name || '').trim()) continue;
        const baseLabel = String(rawEntry.label || rawEntry.name).trim();
        const lower = baseLabel.toLowerCase();
        const matchIdx = nextPrompts.findIndex(p => (
            p.label.toLowerCase() === lower
            || (p.externalName && p.externalName.toLowerCase() === lower)
        ));

        const now = Date.now();
        if (matchIdx < 0) {
            const created = normalizeImagePresetPrompt({
                ...rawEntry,
                id: createIdFn(),
                label: baseLabel,
                externalName: rawEntry.externalName || baseLabel,
                createdAt: rawEntry.createdAt || now,
                updatedAt: now,
                sortOrder: nextPrompts.length,
            }, { createIdFn });
            nextPrompts.push(created);
            usedLabels.add(created.label.toLowerCase());
            addedCount += 1;
            continue;
        }

        if (conflictMode === 'skip') {
            if (rawEntry.previewImageRef?.path) {
                droppedPreviewPaths.push(rawEntry.previewImageRef.path);
            }
            skippedCount += 1;
            continue;
        }

        if (conflictMode === 'overwrite') {
            const existing = nextPrompts[matchIdx];
            const oldPreviewPath = existing.previewImageRef?.path || '';
            const nextPreview = rawEntry.previewImageRef !== undefined
                ? normalizePreviewImageRef(rawEntry.previewImageRef)
                : existing.previewImageRef;
            if (oldPreviewPath && (!nextPreview || nextPreview.path !== oldPreviewPath)) {
                droppedPreviewPaths.push(oldPreviewPath);
            }
            nextPrompts[matchIdx] = normalizeImagePresetPrompt({
                ...existing,
                ...rawEntry,
                id: existing.id,
                label: baseLabel,
                externalName: rawEntry.externalName || existing.externalName || baseLabel,
                tags: cleanTagList([...(existing.tags || []), ...(rawEntry.tags || [])]),
                previewImageRef: nextPreview,
                createdAt: existing.createdAt || rawEntry.createdAt || now,
                updatedAt: now,
                sortOrder: existing.sortOrder,
            }, { createIdFn });
            overwrittenCount += 1;
            continue;
        }

        // duplicate: 自动生成 "(2)", "(3)" 副本
        let seq = 2;
        let dupLabel = `${baseLabel} (${seq})`;
        while (usedLabels.has(dupLabel.toLowerCase())) {
            seq += 1;
            dupLabel = `${baseLabel} (${seq})`;
        }
        const created = normalizeImagePresetPrompt({
            ...rawEntry,
            id: createIdFn(),
            label: dupLabel,
            externalName: '',
            createdAt: now,
            updatedAt: now,
            sortOrder: nextPrompts.length,
        }, { createIdFn });
        nextPrompts.push(created);
        usedLabels.add(dupLabel.toLowerCase());
        duplicatedCount += 1;
    }

    return {
        prompts: nextPrompts,
        addedCount,
        overwrittenCount,
        duplicatedCount,
        skippedCount,
        droppedPreviewPaths,
    };
}
