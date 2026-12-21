// src/services/image/imageOutfitModel.js
// 服装库（Outfit Library）数据模型、四维度匹配（含背面回退正面）、字段芯片联动与孤立预览图筛查（零 ST 依赖）。

import {
    DIM_OPTIONS,
    normalizeBindings,
    remapCardBindingInBindings,
    deleteCardBindingInBindings,
    inspectBindingsAgainstCards,
} from './imageCharacterModel.js';

export {
    remapCardBindingInBindings,
    deleteCardBindingInBindings,
    inspectBindingsAgainstCards,
};

export const IMAGE_OUTFIT_SCHEMA_VERSION = 2;

export const OUTFIT_GROUPS = Object.freeze(['canon', 'head', 'main', 'accessory', 'negative']);
export const OUTFIT_GROUP_LABELS = Object.freeze({
    canon: '原作 / 同人服装',
    head: '头饰与帽饰',
    main: '上装与下装（正/背）',
    accessory: '随身配饰',
    negative: '服装负面',
});

export const OUTFIT_FIELDS = Object.freeze([
    {
        id: 'canon',
        key: 'canon',
        label: '原作/同人服装 Tag',
        group: 'canon',
        role: 'positive',
        default: 'on',
        when: { view: [], head: [], upper: [], lower: [] },
        order: 0,
        llmHint: '知名作品制服或角色专属服装专有 Tag（如学院制服名、作品服装名）；普通日常/原创服装留空',
    },
    {
        id: 'headwear',
        key: 'headwear',
        label: '头饰/帽饰',
        group: 'head',
        role: 'positive',
        default: 'on',
        when: { view: [], head: ['on'], upper: [], lower: [] },
        order: 1,
        llmHint: '帽子、发饰、发带、头纱等头部穿戴；无头局部特写 (head:off) 自动跳过',
    },
    {
        id: 'upper',
        key: 'upper',
        label: '上装（正/通用）',
        group: 'main',
        role: 'positive',
        default: 'on',
        when: { view: ['front', 'side'], head: [], upper: ['sfw'], lower: [] },
        order: 2,
        llmHint: '衬衫、外套、水手服上衣等；若背面未单独填写，背影视角将自动回退复用本字段',
    },
    {
        id: 'back_upper',
        key: 'back_upper',
        label: '上装（背面）',
        group: 'main',
        role: 'positive',
        default: 'on',
        when: { view: ['back'], head: [], upper: ['sfw'], lower: [] },
        order: 3,
        llmHint: '仅背影视角且上身日常 (upper:sfw) 时命中，如水手服后领、露背拉链等（互斥替代正面 upper）',
    },
    {
        id: 'lower',
        key: 'lower',
        label: '下装（正/通用）',
        group: 'main',
        role: 'positive',
        default: 'on',
        when: { view: ['front', 'side'], head: [], upper: [], lower: ['sfw'] },
        order: 4,
        llmHint: '裙装、长裤、袜鞋等；若背面未单独填写，背影视角将自动回退复用本字段',
    },
    {
        id: 'back_lower',
        key: 'back_lower',
        label: '下装（背面）',
        group: 'main',
        role: 'positive',
        default: 'on',
        when: { view: ['back'], head: [], upper: [], lower: ['sfw'] },
        order: 5,
        llmHint: '仅背影视角且下身日常 (lower:sfw) 时命中，如百褶裙背影、蝴蝶结腰带背面（互斥替代正面 lower）',
    },
    {
        id: 'accessories',
        key: 'accessories',
        label: '配饰 / 随身物',
        group: 'accessory',
        role: 'positive',
        default: 'on',
        when: { view: [], head: [], upper: [], lower: [] },
        order: 6,
        llmHint: '围巾、背包、首饰、手套、鞋袜等随套搭配物品',
    },
    {
        id: 'uc',
        key: 'uc',
        label: '服装负面',
        group: 'negative',
        role: 'negative',
        default: 'on',
        when: { view: [], head: [], upper: [], lower: [] },
        order: 7,
        llmHint: '易串味或需排除的服饰负面词（如短袖校服填 long sleeves）',
    },
]);

export const OUTFIT_FIELD_IDS = Object.freeze(OUTFIT_FIELDS.map(f => f.id));

function normalizeDims(raw) {
    const viewRaw = String(raw?.view || 'front').trim().toLowerCase();
    const headRaw = String(raw?.head || 'on').trim().toLowerCase();
    const upperRaw = String(raw?.upper || 'sfw').trim().toLowerCase();
    const lowerRaw = String(raw?.lower || 'sfw').trim().toLowerCase();
    return {
        view: DIM_OPTIONS.view.includes(viewRaw) ? viewRaw : 'front',
        head: DIM_OPTIONS.head.includes(headRaw) ? headRaw : 'on',
        upper: DIM_OPTIONS.upper.includes(upperRaw) ? upperRaw : 'sfw',
        lower: DIM_OPTIONS.lower.includes(lowerRaw) ? lowerRaw : 'sfw',
    };
}

function matchWhen(when, dims) {
    const w = when && typeof when === 'object' ? when : {};
    for (const dim of ['view', 'head', 'upper', 'lower']) {
        const allowed = Array.isArray(w[dim]) ? w[dim] : [];
        if (allowed.length > 0 && !allowed.includes(dims[dim])) {
            return false;
        }
    }
    return true;
}

function normalizePreviewPath(rawPath) {
    if (typeof rawPath !== 'string') return '';
    return rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
}

function normalizePreviewPathsList(rawPaths, activePath = '') {
    const out = [];
    const seen = new Set();
    const pushPath = (p) => {
        const clean = normalizePreviewPath(p);
        if (!clean || seen.has(clean)) return;
        seen.add(clean);
        out.push(clean);
    };
    const cleanActive = normalizePreviewPath(activePath);
    if (Array.isArray(rawPaths)) {
        for (const p of rawPaths) pushPath(p);
    }
    if (cleanActive && !seen.has(cleanActive)) {
        out.unshift(cleanActive);
        seen.add(cleanActive);
    }
    return {
        previewPath: cleanActive || out[0] || '',
        previewPaths: out,
    };
}

/**
 * 生成唯一服装 ID
 * @returns {string}
 */
export function createOutfitId() {
    return `outfit_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * 创建空白服装库存储文档
 * @returns {Object}
 */
export function createEmptyImageOutfitStore() {
    return {
        schemaVersion: IMAGE_OUTFIT_SCHEMA_VERSION,
        updatedAt: 0,
        outfits: [],
        bindings: {
            cardDefaults: {},
            chatOverrides: {},
        },
    };
}

/**
 * 规范化单个服装条目
 * @param {*} rawOutfit
 * @returns {Object}
 */
export function normalizeOutfitEntry(rawOutfit) {
    const src = rawOutfit && typeof rawOutfit === 'object' ? rawOutfit : {};
    const id = typeof src.id === 'string' && src.id.trim() ? src.id.trim() : createOutfitId();
    const name = String(src.name ?? '').trim() || '未命名服装';
    const group = String(src.group ?? '').trim();

    const rawAliases = Array.isArray(src.aliases)
        ? src.aliases
        : (typeof src.aliases === 'string' ? src.aliases.split(/[,，\n]/) : []);
    const aliases = [];
    const seenAlias = new Set([name.toLowerCase()]);
    for (const item of rawAliases) {
        const a = String(item ?? '').trim();
        if (!a) continue;
        const lower = a.toLowerCase();
        if (seenAlias.has(lower)) continue;
        seenAlias.add(lower);
        aliases.push(a);
    }

    const { previewPath, previewPaths } = normalizePreviewPathsList(src.previewPaths, src.previewPath || '');
    const previewPathSet = new Set(previewPaths);
    const previewCharMap = {};
    if (src.previewCharMap && typeof src.previewCharMap === 'object' && !Array.isArray(src.previewCharMap)) {
        for (const [rawP, rawCid] of Object.entries(src.previewCharMap)) {
            const p = normalizePreviewPath(rawP);
            const cid = String(rawCid ?? '').trim();
            if (p && cid && previewPathSet.has(p)) {
                previewCharMap[p] = cid;
            }
        }
    }
    const previewPresetMap = {};
    if (src.previewPresetMap && typeof src.previewPresetMap === 'object' && !Array.isArray(src.previewPresetMap)) {
        for (const [rawP, rawPreset] of Object.entries(src.previewPresetMap)) {
            const p = normalizePreviewPath(rawP);
            const presetRef = String(rawPreset ?? '').trim();
            if (p && presetRef && previewPathSet.has(p)) {
                previewPresetMap[p] = presetRef;
            }
        }
    }

    const fields = {};
    if (src.fields && typeof src.fields === 'object' && !Array.isArray(src.fields)) {
        for (const fid of OUTFIT_FIELD_IDS) {
            const val = String(src.fields[fid] ?? '').trim();
            if (val) fields[fid] = val;
        }
    }

    const updatedAtNum = Number(src.updatedAt);
    const updatedAt = Number.isFinite(updatedAtNum) && updatedAtNum > 0 ? updatedAtNum : 0;

    return {
        id,
        name,
        group,
        aliases,
        previewPath,
        previewPaths,
        previewCharMap,
        previewPresetMap,
        fields,
        updatedAt,
    };
}

/**
 * 设置或清除服装预览图与试穿角色的关联映射（零 ST 依赖）
 * @param {Object} outfit
 * @param {string} rawPath
 * @param {string} charId
 * @returns {Object}
 */
export function setOutfitPreviewCharLink(outfit, rawPath, charId) {
    if (!outfit || typeof outfit !== 'object') return outfit;
    const cleanPath = normalizePreviewPath(rawPath);
    if (!cleanPath) return outfit;
    if (!outfit.previewCharMap || typeof outfit.previewCharMap !== 'object' || Array.isArray(outfit.previewCharMap)) {
        outfit.previewCharMap = {};
    }
    const cid = String(charId ?? '').trim();
    if (cid) {
        outfit.previewCharMap[cleanPath] = cid;
    } else {
        delete outfit.previewCharMap[cleanPath];
    }
    return outfit;
}

/**
 * 规范化整份服装库文档
 * @param {*} raw
 * @returns {Object}
 */
export function normalizeImageOutfitStore(raw) {
    if (!raw || typeof raw !== 'object') {
        return createEmptyImageOutfitStore();
    }
    const rawOutfits = Array.isArray(raw.outfits) ? raw.outfits : [];
    const outfits = [];
    const usedIds = new Set();
    for (const item of rawOutfits) {
        const norm = normalizeOutfitEntry(item);
        let id = norm.id;
        if (usedIds.has(id)) {
            id = createOutfitId();
        }
        usedIds.add(id);
        outfits.push({ ...norm, id });
    }
    const updatedAtNum = Number(raw.updatedAt);
    const bindings = normalizeBindings(raw.bindings, usedIds);
    return {
        schemaVersion: IMAGE_OUTFIT_SCHEMA_VERSION,
        updatedAt: Number.isFinite(updatedAtNum) && updatedAtNum > 0 ? updatedAtNum : 0,
        outfits,
        bindings,
    };
}

/**
 * 计算当前角色卡 + 聊天上下文下生效的服装 ID 列表（聊天覆盖优先于角色卡默认）
 * @param {Object} store
 * @param {{ cardKey?: string, chatId?: string }} [context]
 * @returns {{ outfitIds: string[], source: 'chat'|'card'|'none' }}
 */
export function resolveActiveOutfitIds(store, { cardKey = '', chatId = '' } = {}) {
    const bindings = store?.bindings || { cardDefaults: {}, chatOverrides: {} };
    const validIds = new Set((Array.isArray(store?.outfits) ? store.outfits : []).map(o => o?.id).filter(Boolean));
    const filterValid = (arr) => (Array.isArray(arr) ? arr.filter(id => validIds.has(id)) : []);

    const cleanChatId = String(chatId || '').trim();
    if (cleanChatId && bindings.chatOverrides && Object.prototype.hasOwnProperty.call(bindings.chatOverrides, cleanChatId)) {
        return {
            outfitIds: filterValid(bindings.chatOverrides[cleanChatId]),
            source: 'chat',
        };
    }

    const cleanCardKey = String(cardKey || '').trim();
    if (cleanCardKey && bindings.cardDefaults && Array.isArray(bindings.cardDefaults[cleanCardKey])) {
        return {
            outfitIds: filterValid(bindings.cardDefaults[cleanCardKey]),
            source: 'card',
        };
    }

    return {
        outfitIds: [],
        source: 'none',
    };
}

/**
 * 按激活顺序读取当前生效的服装对象数组
 * @param {Object} store
 * @param {{ cardKey?: string, chatId?: string }} [context]
 * @returns {{ outfits: Array<Object>, outfitIds: string[], source: 'chat'|'card'|'none' }}
 */
export function getActiveOutfitsFromStore(store, context = {}) {
    const { outfitIds, source } = resolveActiveOutfitIds(store, context);
    const byId = new Map();
    for (const o of (Array.isArray(store?.outfits) ? store.outfits : [])) {
        if (o?.id) byId.set(o.id, o);
    }
    const outfits = outfitIds.map(id => byId.get(id)).filter(Boolean);
    return {
        outfits,
        outfitIds: outfits.map(o => o.id),
        source,
    };
}

/**
 * 提取所有非空服装分组名（去重排序）
 * @param {Array<Object>} outfits
 * @returns {string[]}
 */
export function listOutfitGroups(outfits = []) {
    const set = new Set();
    for (const item of (Array.isArray(outfits) ? outfits : [])) {
        const g = String(item?.group ?? '').trim();
        if (g) set.add(g);
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

/**
 * 在服装库中查找服装（优先级：id > name 忽略大小写 > aliases 忽略大小写）
 * @param {Object|Array<Object>} storeOrOutfits
 * @param {string|Object} refOrName
 * @returns {Object|null}
 */
export function findOutfitInStore(storeOrOutfits, refOrName) {
    const outfits = Array.isArray(storeOrOutfits)
        ? storeOrOutfits
        : (Array.isArray(storeOrOutfits?.outfits) ? storeOrOutfits.outfits : []);
    if (outfits.length === 0 || !refOrName) return null;

    let id = '';
    let name = '';
    if (typeof refOrName === 'string') {
        const s = refOrName.trim();
        if (!s || s.toLowerCase() === 'none') return null;
        id = s;
        name = s;
    } else if (typeof refOrName === 'object') {
        id = String(refOrName.id || refOrName.outfitId || '').trim();
        name = String(refOrName.name || refOrName.outfit || '').trim();
    }

    if (id) {
        const byId = outfits.find(o => o && o.id === id);
        if (byId) return byId;
    }
    if (name && name.toLowerCase() !== 'none') {
        const lower = name.toLowerCase();
        const byName = outfits.find(o => o && String(o.name || '').trim().toLowerCase() === lower);
        if (byName) return byName;

        const byAlias = outfits.find(o => (
            Array.isArray(o?.aliases)
            && o.aliases.some(a => String(a || '').trim().toLowerCase() === lower)
        ));
        if (byAlias) return byAlias;
    }
    return null;
}

function buildOutfitTokenSet(tokens) {
    const set = new Set();
    if (!Array.isArray(tokens)) return set;
    for (const raw of tokens) {
        const clean = String(raw ?? '').trim().toLowerCase();
        if (clean) set.add(clean);
    }
    return set;
}

/**
 * 计算服装全部非空字段在给定四维度与 ref.add/drop 下的生效状态
 * - 关键回退：view === 'back' 且 upper === 'sfw' 时，若 back_upper 为空而 upper 非空，upper 自动回退命中（lower/back_lower 同理）；
 *   若 back_upper 非空则只启用 back_upper，不叠加正面 upper。
 * - 支持令牌：outfit_<fieldId>（精确控制单字段）以及通用令牌 outfit（drop:outfit 可屏蔽整套服装）。
 * @param {Object} outfit
 * @param {Object} [dims={}]
 * @param {Object} [ref={}]
 * @returns {Array<{ field: Object, token: string, value: string, whenMatched: boolean, fallbackFromFront: boolean, baselineOn: boolean, inAdd: boolean, inDrop: boolean, active: boolean, reason: 'baseline'|'added'|'dropped'|'off' }>}
 */
export function computeOutfitFieldStates(outfit, dims = {}, ref = {}) {
    if (!outfit || typeof outfit !== 'object') return [];
    const d = normalizeDims(dims && Object.keys(dims).length > 0 ? dims : ref);
    const addSet = buildOutfitTokenSet(ref?.add);
    const dropSet = buildOutfitTokenSet(ref?.drop);
    const fieldsMap = outfit.fields && typeof outfit.fields === 'object' ? outfit.fields : {};
    const dropWholeOutfit = dropSet.has('outfit');

    const hasBackUpper = Boolean(String(fieldsMap.back_upper ?? '').trim());
    const hasBackLower = Boolean(String(fieldsMap.back_lower ?? '').trim());

    const states = [];
    for (const field of OUTFIT_FIELDS) {
        const value = String(fieldsMap[field.id] ?? '').trim();
        if (!value) continue;

        let whenMatched = field.id === 'canon'
            ? (d.upper === 'sfw' || d.lower === 'sfw')
            : matchWhen(field.when, d);
        let fallbackFromFront = false;

        if (!whenMatched && d.view === 'back') {
            if (field.id === 'upper' && d.upper === 'sfw' && !hasBackUpper) {
                whenMatched = true;
                fallbackFromFront = true;
            } else if (field.id === 'lower' && d.lower === 'sfw' && !hasBackLower) {
                whenMatched = true;
                fallbackFromFront = true;
            }
        }

        const token = `outfit_${field.id}`;
        const tokenLower = token.toLowerCase();
        const baselineOn = whenMatched && field.default !== 'off';
        const inAdd = addSet.has(tokenLower);
        const inDrop = dropWholeOutfit || dropSet.has(tokenLower);

        const active = (baselineOn || inAdd) && !inDrop;
        let reason = 'off';
        if (inDrop) reason = 'dropped';
        else if (inAdd && !baselineOn) reason = 'added';
        else if (baselineOn) reason = 'baseline';

        states.push({
            field,
            token,
            value,
            whenMatched,
            fallbackFromFront,
            baselineOn,
            inAdd,
            inDrop,
            active,
            reason,
        });
    }
    return states;
}

/**
 * 槽位编辑弹窗服装芯片点击联动：更新 ref.add / ref.drop 中的 outfit_<fieldId> 令牌
 * @param {Object} ref
 * @param {string} fieldId
 * @param {Object} outfit
 * @param {boolean} nextActive
 * @returns {Object}
 */
export function toggleOutfitFieldInCharRef(ref, fieldId, outfit, nextActive) {
    if (!ref || !fieldId || !outfit) return ref;
    const states = computeOutfitFieldStates(outfit, ref, { ...ref, add: [], drop: [] });
    const targetState = states.find(s => s.field.id === fieldId);
    const token = `outfit_${fieldId}`;
    const tokenLower = token.toLowerCase();
    const baselineOn = Boolean(targetState?.baselineOn);

    const nextAdd = (Array.isArray(ref.add) ? ref.add : []).filter(t => String(t ?? '').trim().toLowerCase() !== tokenLower);
    const nextDrop = (Array.isArray(ref.drop) ? ref.drop : []).filter(t => {
        const lower = String(t ?? '').trim().toLowerCase();
        if (lower === tokenLower) return false;
        if (nextActive && lower === 'outfit') return false;
        return true;
    });

    if (nextActive && !baselineOn) {
        nextAdd.push(token);
    } else if (!nextActive && baselineOn) {
        nextDrop.push(token);
    }

    return {
        ...ref,
        add: [...new Set(nextAdd)],
        drop: [...new Set(nextDrop)],
    };
}

/**
 * 筛选出不再被服装库中任何服装引用的独立预览图路径（仅限 ccore_images/outfit_preview_*）
 * @param {string[]} candidatePaths
 * @param {Array<Object>} remainingOutfits
 * @returns {string[]}
 */
export function findOrphanOutfitPreviewPaths(candidatePaths = [], remainingOutfits = []) {
    const referenced = new Set();
    for (const o of (Array.isArray(remainingOutfits) ? remainingOutfits : [])) {
        if (!o || typeof o !== 'object') continue;
        const mainPath = normalizePreviewPath(o.previewPath || '');
        if (mainPath) referenced.add(mainPath);
        if (Array.isArray(o.previewPaths)) {
            for (const p of o.previewPaths) {
                const norm = normalizePreviewPath(p);
                if (norm) referenced.add(norm);
            }
        }
    }

    const orphans = [];
    const seen = new Set();
    for (const raw of (Array.isArray(candidatePaths) ? candidatePaths : [])) {
        const norm = normalizePreviewPath(raw);
        if (!norm || seen.has(norm)) continue;
        seen.add(norm);
        if (!/(^|\/)ccore_images\/outfit_preview_/i.test(norm)) continue;
        if (!referenced.has(norm)) {
            orphans.push(norm);
        }
    }
    return orphans;
}
