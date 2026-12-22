// src/services/image/imageCharacterModel.js
// M3 角色库、自定义字段与角色卡/聊天激活绑定数据模型与归一化（零 ST 依赖）。

export const IMAGE_CHARACTER_SCHEMA_VERSION = 7;

export const FIELD_GROUPS = Object.freeze(['base', 'accessory', 'torso', 'negative']);
export const FIELD_GROUP_LABELS = Object.freeze({
    base: '基础外貌',
    accessory: '随身配饰',
    torso: '躯干 / 上下身',
    negative: '角色负面',
});
export const FIELD_ROLES = Object.freeze(['positive', 'negative']);
export const FIELD_DEFAULTS = Object.freeze(['on', 'off']);
export const OVERRIDE_VALUES = Object.freeze(['on', 'off']);
export const DIM_OPTIONS = Object.freeze({
    view: ['front', 'side', 'back'],
    head: ['on', 'off'],
    upper: ['sfw', 'nsfw', 'none'],
    lower: ['sfw', 'nsfw', 'none'],
});

export const DEFAULT_CHARACTER_FIELDS = Object.freeze([
    {
        id: 'canon',
        key: 'canon',
        label: '原作/同人Tag',
        group: 'base',
        role: 'positive',
        default: 'on',
        when: { view: [], head: [], upper: [], lower: [] },
        order: 1,
        llmHint: '原作角色名与作品出处 tag，OC 留空不占目录',
    },
    {
        id: 'gender',
        key: 'gender',
        label: '性别/主体',
        group: 'base',
        role: 'positive',
        default: 'on',
        when: { view: [], head: [], upper: [], lower: [] },
        order: 2,
        llmHint: '1girl / 1boy 等',
    },
    {
        id: 'hair',
        key: 'hair',
        label: '发型发色',
        group: 'base',
        role: 'positive',
        default: 'on',
        when: { view: [], head: ['on'], upper: [], lower: [] },
        order: 3,
        llmHint: '主发色与整体发型（长度、扎法，不含刘海）；无头局部特写 (head:off) 自动跳过',
    },
    {
        id: 'bangs',
        key: 'bangs',
        label: '刘海/前发',
        group: 'base',
        role: 'positive',
        default: 'on',
        when: { view: ['front', 'side'], head: ['on'], upper: [], lower: [] },
        order: 4,
        llmHint: '刘海与前发/鬓发（如 blunt bangs, side-swept bangs, sidelocks）；仅正面/侧面且头部入镜命中，背面自动跳过',
    },
    {
        id: 'body',
        key: 'body',
        label: '肤色体型',
        group: 'base',
        role: 'positive',
        default: 'on',
        when: { view: [], head: [], upper: [], lower: [] },
        order: 5,
        llmHint: '肤色、身高、身材',
    },
    {
        id: 'eyes',
        key: 'eyes',
        label: '眼睛',
        group: 'base',
        role: 'positive',
        default: 'on',
        when: { view: ['front', 'side'], head: ['on'], upper: [], lower: [] },
        order: 6,
        llmHint: '背面或无头特写自动跳过；闭眼/纯侧挡眼可 drop:eyes',
    },
    {
        id: 'face_marks',
        key: 'face_marks',
        label: '面部特征',
        group: 'base',
        role: 'positive',
        default: 'on',
        when: { view: ['front', 'side'], head: ['on'], upper: [], lower: [] },
        order: 7,
        llmHint: '泪痣/脸疤；单侧特征在纯侧面时可 drop',
    },
    {
        id: 'head_back',
        key: 'head_back',
        label: '头部背面',
        group: 'base',
        role: 'positive',
        default: 'on',
        when: { view: ['back'], head: ['on'], upper: [], lower: [] },
        order: 8,
        llmHint: '后脑勺、后发形态、后颈、背面发饰等；背面有头时自动命中',
    },
    {
        id: 'body_marks',
        key: 'body_marks',
        label: '身体固定特征',
        group: 'base',
        role: 'positive',
        default: 'on',
        when: { view: [], head: [], upper: [], lower: [] },
        order: 9,
        llmHint: '兽耳、义肢、四肢纹身等',
    },
    {
        id: 'back_detail',
        key: 'back_detail',
        label: '背面特征',
        group: 'base',
        role: 'positive',
        default: 'on',
        when: { view: ['back'], head: [], upper: [], lower: [] },
        order: 10,
        llmHint: '背纹、翅膀、尾巴等背面特征；若需侧面也带可在设置多选 side',
    },
    {
        id: 'eyewear',
        key: 'eyewear',
        label: '眼镜/眼饰',
        group: 'accessory',
        role: 'positive',
        default: 'off',
        when: { view: ['front', 'side'], head: ['on'], upper: [], lower: [] },
        order: 11,
        llmHint: '会摘戴的眼镜/眼罩；常戴角色可在角色卡设默认覆写 on',
    },
    {
        id: 'accessories',
        key: 'accessories',
        label: '可摘配饰',
        group: 'accessory',
        role: 'positive',
        default: 'off',
        when: { view: [], head: [], upper: [], lower: [] },
        order: 12,
        llmHint: '耳环、项链、纹身饰品等角色常备配饰',
    },
    {
        id: 'sfw_upper',
        key: 'sfw_upper',
        label: '上身日常（正）',
        group: 'torso',
        role: 'positive',
        default: 'on',
        when: { view: ['front', 'side'], head: [], upper: ['sfw'], lower: [] },
        order: 13,
        llmHint: '穿衣/日常态正面与侧面上身身形控制（如 small breasts, narrow shoulders）',
    },
    {
        id: 'sfw_back_upper',
        key: 'sfw_back_upper',
        label: '上身日常（背）',
        group: 'torso',
        role: 'positive',
        default: 'on',
        when: { view: ['back'], head: [], upper: ['sfw'], lower: [] },
        order: 14,
        llmHint: '穿衣/日常态背面上身身形与肩背线条',
    },
    {
        id: 'sfw_lower',
        key: 'sfw_lower',
        label: '下身日常（正）',
        group: 'torso',
        role: 'positive',
        default: 'on',
        when: { view: ['front', 'side'], head: [], upper: [], lower: ['sfw'] },
        order: 15,
        llmHint: '穿衣/日常态正面与侧面下身身形（如 slender legs, narrow hips）',
    },
    {
        id: 'sfw_back_lower',
        key: 'sfw_back_lower',
        label: '下身日常（背）',
        group: 'torso',
        role: 'positive',
        default: 'on',
        when: { view: ['back'], head: [], upper: [], lower: ['sfw'] },
        order: 16,
        llmHint: '穿衣/日常态背面臀腿身形线条',
    },
    {
        id: 'nsfw_upper',
        key: 'nsfw_upper',
        label: '上身隐私（正）',
        group: 'torso',
        role: 'positive',
        default: 'on',
        when: { view: ['front', 'side'], head: [], upper: ['nsfw'], lower: [] },
        order: 17,
        llmHint: '正面/侧面上身隐私场景自动命中',
    },
    {
        id: 'nsfw_back_upper',
        key: 'nsfw_back_upper',
        label: '上身隐私（背）',
        group: 'torso',
        role: 'positive',
        default: 'on',
        when: { view: ['back'], head: [], upper: ['nsfw'], lower: [] },
        order: 18,
        llmHint: '背面上身隐私场景自动命中（如裸背、肩胛骨、背脊等）',
    },
    {
        id: 'nsfw_lower',
        key: 'nsfw_lower',
        label: '下身隐私（正）',
        group: 'torso',
        role: 'positive',
        default: 'on',
        when: { view: ['front'], head: [], upper: [], lower: ['nsfw'] },
        order: 19,
        llmHint: '仅正面：避免在侧面图强带正面下身词导致腰胯拧正',
    },
    {
        id: 'nsfw_back_lower',
        key: 'nsfw_back_lower',
        label: '下身隐私（背）',
        group: 'torso',
        role: 'positive',
        default: 'on',
        when: { view: ['back'], head: [], upper: [], lower: ['nsfw'] },
        order: 20,
        llmHint: '背面下身隐私场景自动命中',
    },
    {
        id: 'uc',
        key: 'uc',
        label: '角色负面',
        group: 'negative',
        role: 'negative',
        default: 'on',
        when: { view: [], head: [], upper: [], lower: [] },
        order: 21,
        llmHint: '自动并入 Character UC（如短发角色填 long hair）',
    },
]);

/**
 * 生成唯一角色 id
 * @returns {string}
 */
export function createCharacterId() {
    return `char_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * 清洗字段代号 key（小写英文/数字/下划线，尽量保留语义）
 * @param {string} raw
 * @param {string} [fallback='field']
 * @returns {string}
 */
export function sanitizeFieldKey(raw, fallback = 'field') {
    let cleaned = String(raw ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, '_')
        .replace(/^_+|_+$/g, '');
    if (!cleaned) cleaned = String(fallback || 'field').toLowerCase().replace(/[^a-z0-9_]+/g, '_') || 'field';
    if (!/^[a-z]/.test(cleaned)) cleaned = `f_${cleaned}`;
    return cleaned;
}

/**
 * 生成唯一字段 id
 * @param {string} [preferredKey='']
 * @returns {string}
 */
export function createFieldId(preferredKey = '') {
    const cleaned = String(preferredKey ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, '_')
        .replace(/^_+|_+$/g, '');
    if (cleaned) return cleaned;
    return `fld_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * 返回 21 个默认字段的深拷贝
 * @returns {Array<Object>}
 */
export function createDefaultFields() {
    return DEFAULT_CHARACTER_FIELDS.map(f => ({
        ...f,
        when: {
            view: [...f.when.view],
            head: [...(f.when.head || [])],
            upper: [...f.when.upper],
            lower: [...f.when.lower],
        },
    }));
}

/**
 * 创建空白角色库存储文档（含默认 21 个字段）
 * @returns {Object}
 */
export function createEmptyImageCharacterStore() {
    return {
        schemaVersion: IMAGE_CHARACTER_SCHEMA_VERSION,
        updatedAt: 0,
        fields: createDefaultFields(),
        characters: [],
        bindings: {
            cardDefaults: {},
            chatOverrides: {},
        },
    };
}

/**
 * 规范化字段的 when 四维度匹配条件
 * @param {*} rawWhen
 * @returns {{ view: string[], head: string[], upper: string[], lower: string[] }}
 */
export function normalizeFieldWhen(rawWhen) {
    const src = rawWhen && typeof rawWhen === 'object' ? rawWhen : {};
    const normDim = (dim) => {
        const allowed = DIM_OPTIONS[dim];
        const rawArr = Array.isArray(src[dim]) ? src[dim] : [];
        const out = [];
        for (const item of rawArr) {
            const val = String(item ?? '').trim().toLowerCase();
            if (allowed.includes(val) && !out.includes(val)) {
                out.push(val);
            }
        }
        return out;
    };
    return {
        view: normDim('view'),
        head: normDim('head'),
        upper: normDim('upper'),
        lower: normDim('lower'),
    };
}

/**
 * 规范化单个字段定义
 * @param {*} rawField
 * @param {number} [index=0]
 * @returns {Object}
 */
export function normalizeFieldDef(rawField, index = 0) {
    const src = rawField && typeof rawField === 'object' ? rawField : {};
    const fallbackKey = `field_${index + 1}`;
    const rawId = typeof src.id === 'string' ? src.id.trim() : '';
    const key = sanitizeFieldKey(src.key || rawId || fallbackKey, fallbackKey);
    const id = rawId || createFieldId(key);
    const label = String(src.label ?? '').trim() || key;
    const rawGroup = String(src.group ?? '').trim();
    const mappedGroup = rawGroup === 'detail' ? 'torso' : rawGroup;
    const group = FIELD_GROUPS.includes(mappedGroup) ? mappedGroup : 'base';
    const role = FIELD_ROLES.includes(src.role) ? src.role : (group === 'negative' ? 'negative' : 'positive');
    const defVal = FIELD_DEFAULTS.includes(src.default) ? src.default : 'on';
    const orderNum = Number(src.order);
    const order = Number.isFinite(orderNum) && orderNum > 0 ? Math.round(orderNum) : (index + 1);
    const llmHint = String(src.llmHint ?? '').trim();

    return {
        id,
        key,
        label,
        group,
        role,
        default: defVal,
        when: normalizeFieldWhen(src.when),
        order,
        llmHint,
    };
}

/**
 * 规范化字段列表（确保 id 与 key 全局唯一，按 order 稳定排序）
 * @param {*} rawFields
 * @returns {Array<Object>}
 */
export function normalizeFieldsList(rawFields) {
    if (rawFields === null || rawFields === undefined) {
        return createDefaultFields();
    }
    if (!Array.isArray(rawFields)) {
        return createDefaultFields();
    }

    const normalizedItems = rawFields
        .map((rawField, idx) => normalizeFieldDef(rawField, idx))
        .sort((a, b) => a.order - b.order);

    const usedIds = new Set();
    const usedKeys = new Set();
    const out = [];

    normalizedItems.forEach((norm, idx) => {
        let id = norm.id;
        if (usedIds.has(id)) {
            let suffix = 2;
            while (usedIds.has(`${id}_${suffix}`)) suffix += 1;
            id = `${id}_${suffix}`;
        }
        usedIds.add(id);

        let key = norm.key;
        if (usedKeys.has(key.toLowerCase())) {
            let suffix = 2;
            while (usedKeys.has(`${key}_${suffix}`.toLowerCase())) suffix += 1;
            key = `${key}_${suffix}`;
        }
        usedKeys.add(key.toLowerCase());

        out.push({
            ...norm,
            id,
            key,
            order: idx + 1,
        });
    });

    return out;
}

function normalizeAvatarPath(rawPath) {
    if (typeof rawPath !== 'string') return '';
    return rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
}

function normalizeAvatarPathsList(rawPaths, activePath = '') {
    const out = [];
    const seen = new Set();
    const pushPath = (p) => {
        const clean = normalizeAvatarPath(p);
        if (!clean || seen.has(clean)) return;
        seen.add(clean);
        out.push(clean);
    };
    const cleanActive = normalizeAvatarPath(activePath);
    if (Array.isArray(rawPaths)) {
        for (const p of rawPaths) pushPath(p);
    }
    if (cleanActive && !seen.has(cleanActive)) {
        out.unshift(cleanActive);
        seen.add(cleanActive);
    }
    return {
        avatarPath: cleanActive || out[0] || '',
        avatarPaths: out,
    };
}

/**
 * 规范化单个角色条目
 * @param {*} rawChar
 * @returns {Object}
 */
export function normalizeCharacterEntry(rawChar) {
    const src = rawChar && typeof rawChar === 'object' ? rawChar : {};
    const id = typeof src.id === 'string' && src.id.trim() ? src.id.trim() : createCharacterId();
    const name = String(src.name ?? '').trim() || '未命名角色';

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

    const { avatarPath, avatarPaths } = normalizeAvatarPathsList(src.avatarPaths, src.avatarPath || '');
    const avatarPresetMap = {};
    if (src.avatarPresetMap && typeof src.avatarPresetMap === 'object' && !Array.isArray(src.avatarPresetMap)) {
        const allowedAvatarPaths = new Set(avatarPaths);
        for (const [rawP, rawPreset] of Object.entries(src.avatarPresetMap)) {
            const p = normalizeAvatarPath(rawP);
            const presetRef = String(rawPreset ?? '').trim();
            if (p && presetRef && allowedAvatarPaths.has(p)) {
                avatarPresetMap[p] = presetRef;
            }
        }
    }
    const group = String(src.group ?? '').trim();
    const rawExtends = typeof src.extendsCharId === 'string' ? src.extendsCharId.trim() : '';
    const extendsCharId = (rawExtends && rawExtends !== id) ? rawExtends : '';

    const fields = {};
    if (src.fields && typeof src.fields === 'object' && !Array.isArray(src.fields)) {
        for (const [k, v] of Object.entries(src.fields)) {
            const fid = String(k || '').trim();
            if (!fid) continue;
            const val = String(v ?? '').trim();
            if (val) fields[fid] = val;
        }
    }

    const defaultOverrides = {};
    if (src.defaultOverrides && typeof src.defaultOverrides === 'object' && !Array.isArray(src.defaultOverrides)) {
        for (const [k, v] of Object.entries(src.defaultOverrides)) {
            const fid = String(k || '').trim();
            if (!fid) continue;
            if (OVERRIDE_VALUES.includes(v)) {
                defaultOverrides[fid] = v;
            }
        }
    }

    const outfitIds = [];
    const seenOutfit = new Set();
    if (Array.isArray(src.outfitIds)) {
        for (const rawOid of src.outfitIds) {
            const oid = String(rawOid ?? '').trim();
            if (!oid || seenOutfit.has(oid)) continue;
            seenOutfit.add(oid);
            outfitIds.push(oid);
        }
    }
    const defaultOutfitId = typeof src.defaultOutfitId === 'string' ? src.defaultOutfitId.trim() : '';
    if (defaultOutfitId && !seenOutfit.has(defaultOutfitId)) {
        outfitIds.unshift(defaultOutfitId);
    }

    return {
        id,
        name,
        group,
        kind: src.kind === 'npc' ? 'npc' : 'main',
        extendsCharId,
        aliases,
        imageEnabled: src.imageEnabled !== false,
        avatarPath,
        avatarPaths,
        avatarPresetMap,
        outfitIds,
        defaultOutfitId,
        fields,
        defaultOverrides,
    };
}

/**
 * 检测将 charId 的 extendsCharId 设为 targetBaseId 是否会造成自引用或循环继承
 * @param {string} charId
 * @param {string} targetBaseId
 * @param {Array<Object>} [characters=[]]
 * @returns {boolean}
 */
export function wouldCreateInheritanceCycle(charId, targetBaseId, characters = []) {
    const selfId = String(charId || '').trim();
    const baseId = String(targetBaseId || '').trim();
    if (!selfId || !baseId) return false;
    if (selfId === baseId) return true;

    const byId = new Map();
    for (const ch of (Array.isArray(characters) ? characters : [])) {
        if (ch?.id) byId.set(ch.id, ch);
    }

    const visited = new Set([selfId]);
    let curId = baseId;
    while (curId) {
        if (visited.has(curId)) return true;
        visited.add(curId);
        const node = byId.get(curId);
        curId = node && typeof node.extendsCharId === 'string' ? node.extendsCharId.trim() : '';
    }
    return false;
}

/**
 * 解析角色的基底继承链路并返回合并后的有效角色视图（子字段覆盖、留空继承；支持 defaultOverrides 屏蔽/开启与头像继承）
 * @param {Object} character
 * @param {Array<Object>} [characters=[]]
 * @param {{ maxDepth?: number }} [options]
 * @returns {{ character: Object|null, baseChain: Array<Object>, directBase: Object|null, missingBase: boolean, inheritedFieldIds: Set<string>, overriddenFieldIds: Set<string>, inheritedAvatar: boolean }}
 */
export function resolveEffectiveCharacter(character, characters = [], { maxDepth = 5 } = {}) {
    if (!character || typeof character !== 'object') {
        return {
            character: null,
            baseChain: [],
            directBase: null,
            missingBase: false,
            inheritedFieldIds: new Set(),
            overriddenFieldIds: new Set(),
            inheritedAvatar: false,
        };
    }

    const byId = new Map();
    for (const ch of (Array.isArray(characters) ? characters : [])) {
        if (ch?.id) byId.set(ch.id, ch);
    }

    const chain = []; // closest parent -> furthest root
    const visited = new Set(character.id ? [character.id] : []);
    let curId = typeof character.extendsCharId === 'string' ? character.extendsCharId.trim() : '';
    let missingBase = false;
    let depth = 0;

    while (curId && depth < maxDepth) {
        if (visited.has(curId)) break;
        visited.add(curId);
        const parent = byId.get(curId);
        if (!parent) {
            missingBase = true;
            break;
        }
        chain.push(parent);
        curId = typeof parent.extendsCharId === 'string' ? parent.extendsCharId.trim() : '';
        depth += 1;
    }

    const directBase = chain[0] || null;
    const baseChain = [...chain].reverse(); // furthest root -> directBase

    const mergedFields = {};
    const baseFieldIds = new Set();
    const mergedOverrides = {};

    for (const ancestor of baseChain) {
        if (ancestor.fields && typeof ancestor.fields === 'object') {
            for (const [k, v] of Object.entries(ancestor.fields)) {
                const fid = String(k || '').trim();
                const val = String(v ?? '').trim();
                if (fid && val) {
                    mergedFields[fid] = val;
                    baseFieldIds.add(fid);
                }
            }
        }
        if (ancestor.defaultOverrides && typeof ancestor.defaultOverrides === 'object') {
            for (const [k, v] of Object.entries(ancestor.defaultOverrides)) {
                const fid = String(k || '').trim();
                if (fid && OVERRIDE_VALUES.includes(v)) {
                    mergedOverrides[fid] = v;
                }
            }
        }
    }

    const inheritedFieldIds = new Set();
    const overriddenFieldIds = new Set();
    const childFields = character.fields && typeof character.fields === 'object' ? character.fields : {};
    for (const [k, v] of Object.entries(childFields)) {
        const fid = String(k || '').trim();
        const val = String(v ?? '').trim();
        if (!fid || !val) continue;
        mergedFields[fid] = val;
        if (baseFieldIds.has(fid)) {
            overriddenFieldIds.add(fid);
        }
    }
    for (const fid of baseFieldIds) {
        if (!String(childFields[fid] ?? '').trim() && String(mergedFields[fid] ?? '').trim()) {
            inheritedFieldIds.add(fid);
        }
    }

    if (character.defaultOverrides && typeof character.defaultOverrides === 'object') {
        for (const [k, v] of Object.entries(character.defaultOverrides)) {
            const fid = String(k || '').trim();
            if (fid && OVERRIDE_VALUES.includes(v)) {
                mergedOverrides[fid] = v;
            }
        }
    }

    const ownAvatarInfo = normalizeAvatarPathsList(character.avatarPaths, character.avatarPath || '');
    let mergedAvatar = ownAvatarInfo.avatarPath;
    let mergedAvatarPaths = ownAvatarInfo.avatarPaths;
    let inheritedAvatar = false;

    if (mergedAvatarPaths.length === 0) {
        for (const ancestor of chain) {
            const ancInfo = normalizeAvatarPathsList(ancestor?.avatarPaths, ancestor?.avatarPath || '');
            if (ancInfo.avatarPaths.length > 0) {
                mergedAvatar = ancInfo.avatarPath;
                mergedAvatarPaths = ancInfo.avatarPaths;
                inheritedAvatar = true;
                break;
            }
        }
    }

    const ownOutfitIds = Array.isArray(character.outfitIds)
        ? character.outfitIds.map(x => String(x || '').trim()).filter(Boolean)
        : [];
    const ownDefaultOutfitId = typeof character.defaultOutfitId === 'string' ? character.defaultOutfitId.trim() : '';
    let mergedOutfitIds = [...new Set(ownOutfitIds)];
    let mergedDefaultOutfitId = ownDefaultOutfitId;
    if (mergedDefaultOutfitId && !mergedOutfitIds.includes(mergedDefaultOutfitId)) {
        mergedOutfitIds.unshift(mergedDefaultOutfitId);
    }
    let inheritedOutfits = false;
    if (mergedOutfitIds.length === 0 && !mergedDefaultOutfitId) {
        for (const ancestor of chain) {
            const ancIds = Array.isArray(ancestor?.outfitIds)
                ? ancestor.outfitIds.map(x => String(x || '').trim()).filter(Boolean)
                : [];
            const ancDef = typeof ancestor?.defaultOutfitId === 'string' ? ancestor.defaultOutfitId.trim() : '';
            if (ancIds.length > 0 || ancDef) {
                mergedOutfitIds = [...new Set(ancIds)];
                mergedDefaultOutfitId = ancDef;
                if (mergedDefaultOutfitId && !mergedOutfitIds.includes(mergedDefaultOutfitId)) {
                    mergedOutfitIds.unshift(mergedDefaultOutfitId);
                }
                inheritedOutfits = true;
                break;
            }
        }
    }

    return {
        character: {
            ...character,
            avatarPath: mergedAvatar,
            avatarPaths: mergedAvatarPaths,
            outfitIds: mergedOutfitIds,
            defaultOutfitId: mergedDefaultOutfitId,
            fields: mergedFields,
            defaultOverrides: mergedOverrides,
        },
        baseChain,
        directBase,
        missingBase,
        inheritedFieldIds,
        overriddenFieldIds,
        inheritedAvatar,
        inheritedOutfits,
    };
}

/**
 * 提取所有已配置的非空角色分组名（去重并排序）
 * @param {Array<Object>} characters
 * @returns {string[]}
 */
export function listCharacterGroups(characters = []) {
    const set = new Set();
    for (const ch of (Array.isArray(characters) ? characters : [])) {
        const g = String(ch?.group ?? '').trim();
        if (g) set.add(g);
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

/**
 * 规范化角色卡与聊天激活绑定（严格保留 chatOverrides 的显式空数组 []）
 * @param {*} rawBindings
 * @param {Set<string>|null} [validCharIdsSet=null]
 * @returns {{ cardDefaults: Object<string, string[]>, chatOverrides: Object<string, string[]> }}
 */
export function normalizeBindings(rawBindings, validCharIdsSet = null) {
    const src = rawBindings && typeof rawBindings === 'object' ? rawBindings : {};

    const cleanList = (arr) => {
        if (!Array.isArray(arr)) return [];
        const out = [];
        const seen = new Set();
        for (const rawId of arr) {
            const id = String(rawId ?? '').trim();
            if (!id || seen.has(id)) continue;
            if (validCharIdsSet && !validCharIdsSet.has(id)) continue;
            seen.add(id);
            out.push(id);
        }
        return out;
    };

    const cardDefaults = {};
    if (src.cardDefaults && typeof src.cardDefaults === 'object' && !Array.isArray(src.cardDefaults)) {
        for (const [rawKey, arr] of Object.entries(src.cardDefaults)) {
            const key = String(rawKey || '').trim();
            if (!key) continue;
            const list = cleanList(arr);
            if (list.length > 0) {
                cardDefaults[key] = list;
            }
        }
    }

    const chatOverrides = {};
    if (src.chatOverrides && typeof src.chatOverrides === 'object' && !Array.isArray(src.chatOverrides)) {
        for (const [rawKey, arr] of Object.entries(src.chatOverrides)) {
            const key = String(rawKey || '').trim();
            if (!key || !Array.isArray(arr)) continue;
            // 显式保留空数组 []，代表当前聊天主动不激活任何角色（覆盖角色卡默认）
            chatOverrides[key] = cleanList(arr);
        }
    }

    return { cardDefaults, chatOverrides };
}

/**
 * 规范化整份角色资产库文档
 * @param {*} raw
 * @returns {Object}
 */
export function normalizeImageCharacterStore(raw) {
    if (!raw || typeof raw !== 'object') {
        return createEmptyImageCharacterStore();
    }

    let rawFields = raw.fields;
    const rawVersion = Number(raw.schemaVersion || 1);
    if (rawVersion < 2 && Array.isArray(rawFields)) {
        const hasBackUpper = rawFields.some(f => (
            f && (f.id === 'nsfw_back_upper' || String(f.key || '').trim().toLowerCase() === 'nsfw_back_upper')
        ));
        if (!hasBackUpper) {
            const backUpperDef = DEFAULT_CHARACTER_FIELDS.find(f => f.id === 'nsfw_back_upper');
            if (backUpperDef) {
                const cloned = {
                    ...backUpperDef,
                    when: {
                        view: [...backUpperDef.when.view],
                        head: [...(backUpperDef.when.head || [])],
                        upper: [...backUpperDef.when.upper],
                        lower: [...backUpperDef.when.lower],
                    },
                };
                const nextRawFields = [...rawFields];
                const upperIdx = nextRawFields.findIndex(f => f && (f.id === 'nsfw_upper' || f.key === 'nsfw_upper'));
                const lowerIdx = nextRawFields.findIndex(f => f && (f.id === 'nsfw_lower' || f.key === 'nsfw_lower'));
                if (upperIdx >= 0) {
                    nextRawFields.splice(upperIdx + 1, 0, cloned);
                } else if (lowerIdx >= 0) {
                    nextRawFields.splice(lowerIdx, 0, cloned);
                } else {
                    nextRawFields.push(cloned);
                }
                // 重新分配顺序使插入的字段排在正确位置
                rawFields = nextRawFields.map((f, idx) => (f && typeof f === 'object' ? { ...f, order: idx + 1 } : f));
            }
        }
    }

    if (rawVersion < 3 && Array.isArray(rawFields)) {
        const sfwIds = ['sfw_upper', 'sfw_back_upper', 'sfw_lower', 'sfw_back_lower'];
        const hasField = (fid) => rawFields.some(f => (
            f && (f.id === fid || String(f.key || '').trim().toLowerCase() === fid)
        ));
        const missingSfwDefs = sfwIds
            .filter(fid => !hasField(fid))
            .map(fid => DEFAULT_CHARACTER_FIELDS.find(f => f.id === fid))
            .filter(Boolean)
            .map(f => ({
                ...f,
                when: {
                    view: [...f.when.view],
                    head: [...(f.when.head || [])],
                    upper: [...f.when.upper],
                    lower: [...f.when.lower],
                },
            }));

        if (missingSfwDefs.length > 0) {
            const nextRawFields = [...rawFields];
            const firstNsfwIdx = nextRawFields.findIndex(f => (
                f && ['nsfw_upper', 'nsfw_back_upper', 'nsfw_lower', 'nsfw_back_lower']
                    .includes(f.id || String(f.key || '').trim().toLowerCase())
            ));
            const outfitLowerIdx = nextRawFields.findIndex(f => (
                f && (f.id === 'outfit_lower' || String(f.key || '').trim().toLowerCase() === 'outfit_lower')
            ));
            if (firstNsfwIdx >= 0) {
                nextRawFields.splice(firstNsfwIdx, 0, ...missingSfwDefs);
            } else if (outfitLowerIdx >= 0) {
                nextRawFields.splice(outfitLowerIdx + 1, 0, ...missingSfwDefs);
            } else {
                nextRawFields.push(...missingSfwDefs);
            }
            rawFields = nextRawFields.map((f, idx) => (f && typeof f === 'object' ? { ...f, order: idx + 1 } : f));
        }
    }

    if (rawVersion < 4 && Array.isArray(rawFields)) {
        const hasHeadBack = rawFields.some(f => (
            f && (f.id === 'head_back' || String(f.key || '').trim().toLowerCase() === 'head_back')
        ));
        if (!hasHeadBack) {
            const headBackDef = DEFAULT_CHARACTER_FIELDS.find(f => f.id === 'head_back');
            if (headBackDef) {
                const cloned = {
                    ...headBackDef,
                    when: {
                        view: [...headBackDef.when.view],
                        head: [...(headBackDef.when.head || [])],
                        upper: [...headBackDef.when.upper],
                        lower: [...headBackDef.when.lower],
                    },
                };
                const nextRawFields = [...rawFields];
                const faceMarksIdx = nextRawFields.findIndex(f => (
                    f && (f.id === 'face_marks' || String(f.key || '').trim().toLowerCase() === 'face_marks')
                ));
                const bodyMarksIdx = nextRawFields.findIndex(f => (
                    f && (f.id === 'body_marks' || String(f.key || '').trim().toLowerCase() === 'body_marks')
                ));
                const backDetailIdx = nextRawFields.findIndex(f => (
                    f && (f.id === 'back_detail' || String(f.key || '').trim().toLowerCase() === 'back_detail')
                ));
                if (faceMarksIdx >= 0) {
                    nextRawFields.splice(faceMarksIdx + 1, 0, cloned);
                } else if (bodyMarksIdx >= 0) {
                    nextRawFields.splice(bodyMarksIdx, 0, cloned);
                } else if (backDetailIdx >= 0) {
                    nextRawFields.splice(backDetailIdx, 0, cloned);
                } else {
                    nextRawFields.push(cloned);
                }
                rawFields = nextRawFields.map((f, idx) => (f && typeof f === 'object' ? { ...f, order: idx + 1 } : f));
            }
        }
    }

    if (rawVersion < 5 && Array.isArray(rawFields)) {
        const headFieldIds = new Set(['hair', 'eyes', 'face_marks', 'head_back', 'eyewear']);
        rawFields = rawFields.map((f) => {
            if (!f || typeof f !== 'object') return f;
            const fid = String(f.id || '').trim();
            const fkey = String(f.key || '').trim().toLowerCase();
            if (!headFieldIds.has(fid) && !headFieldIds.has(fkey)) return f;
            const existingHead = Array.isArray(f.when?.head) ? f.when.head : [];
            if (existingHead.length > 0) return f;
            return {
                ...f,
                when: {
                    ...(f.when && typeof f.when === 'object' ? f.when : {}),
                    head: ['on'],
                },
            };
        });
    }

    if (rawVersion < 6 && Array.isArray(rawFields)) {
        rawFields = rawFields.filter(f => {
            if (!f || typeof f !== 'object') return false;
            const fid = String(f.id || '').trim().toLowerCase();
            const fkey = String(f.key || '').trim().toLowerCase();
            return fid !== 'outfit_upper' && fid !== 'outfit_lower'
                && fkey !== 'outfit_upper' && fkey !== 'outfit_lower';
        });
    }

    if (rawVersion < 7 && Array.isArray(rawFields)) {
        const hasBangs = rawFields.some(f => (
            f && (f.id === 'bangs' || String(f.key || '').trim().toLowerCase() === 'bangs')
        ));
        if (!hasBangs) {
            const bangsDef = DEFAULT_CHARACTER_FIELDS.find(f => f.id === 'bangs');
            if (bangsDef) {
                const cloned = {
                    ...bangsDef,
                    when: {
                        view: [...bangsDef.when.view],
                        head: [...(bangsDef.when.head || [])],
                        upper: [...bangsDef.when.upper],
                        lower: [...bangsDef.when.lower],
                    },
                };
                const nextRawFields = [...rawFields];
                const hairIdx = nextRawFields.findIndex(f => (
                    f && (f.id === 'hair' || String(f.key || '').trim().toLowerCase() === 'hair')
                ));
                const eyesIdx = nextRawFields.findIndex(f => (
                    f && (f.id === 'eyes' || String(f.key || '').trim().toLowerCase() === 'eyes')
                ));
                const faceMarksIdx = nextRawFields.findIndex(f => (
                    f && (f.id === 'face_marks' || String(f.key || '').trim().toLowerCase() === 'face_marks')
                ));
                if (hairIdx >= 0) {
                    nextRawFields.splice(hairIdx + 1, 0, cloned);
                } else if (eyesIdx >= 0) {
                    nextRawFields.splice(eyesIdx, 0, cloned);
                } else if (faceMarksIdx >= 0) {
                    nextRawFields.splice(faceMarksIdx, 0, cloned);
                } else {
                    nextRawFields.push(cloned);
                }
                rawFields = nextRawFields.map((f, idx) => (f && typeof f === 'object' ? { ...f, order: idx + 1 } : f));
            }
        }
    }

    const fields = normalizeFieldsList(rawFields);

    const rawChars = Array.isArray(raw.characters) ? raw.characters : [];
    const characters = [];
    const usedCharIds = new Set();
    for (const rc of rawChars) {
        const norm = normalizeCharacterEntry(rc);
        if (rawVersion < 6) {
            delete norm.fields.outfit_upper;
            delete norm.fields.outfit_lower;
            delete norm.defaultOverrides.outfit_upper;
            delete norm.defaultOverrides.outfit_lower;
        }
        let id = norm.id;
        if (usedCharIds.has(id)) {
            id = createCharacterId();
        }
        usedCharIds.add(id);
        characters.push({ ...norm, id });
    }

    const bindings = normalizeBindings(raw.bindings, usedCharIds);
    const updatedAtNum = Number(raw.updatedAt);

    return {
        schemaVersion: IMAGE_CHARACTER_SCHEMA_VERSION,
        updatedAt: Number.isFinite(updatedAtNum) && updatedAtNum > 0 ? updatedAtNum : 0,
        fields,
        characters,
        bindings,
    };
}

/**
 * 恢复默认 21 项字段定义，同时保留用户新增的自定义字段（不删除角色已有值）
 * @param {Array<Object>} existingFields
 * @returns {Array<Object>}
 */
export function mergeDefaultFieldsInto(existingFields = []) {
    const defaults = createDefaultFields();
    const defaultIds = new Set(defaults.map(f => f.id));
    const customs = (Array.isArray(existingFields) ? existingFields : [])
        .map((f, idx) => normalizeFieldDef(f, idx))
        .filter(f => !defaultIds.has(f.id));
    return normalizeFieldsList([...defaults, ...customs]);
}

/**
 * 计算当前角色卡 + 聊天上下文下生效的角色 ID 列表（聊天覆盖优先于角色卡默认）
 * @param {Object} store
 * @param {{ cardKey?: string, chatId?: string }} [context]
 * @returns {{ charIds: string[], source: 'chat'|'card'|'none' }}
 */
export function resolveActiveCharacterIds(store, { cardKey = '', chatId = '' } = {}) {
    const bindings = store?.bindings || { cardDefaults: {}, chatOverrides: {} };
    const validIds = new Set((Array.isArray(store?.characters) ? store.characters : []).map(c => c?.id).filter(Boolean));
    const filterValid = (arr) => (Array.isArray(arr) ? arr.filter(id => validIds.has(id)) : []);

    const cleanChatId = String(chatId || '').trim();
    if (cleanChatId && bindings.chatOverrides && Object.prototype.hasOwnProperty.call(bindings.chatOverrides, cleanChatId)) {
        return {
            charIds: filterValid(bindings.chatOverrides[cleanChatId]),
            source: 'chat',
        };
    }

    const cleanCardKey = String(cardKey || '').trim();
    if (cleanCardKey && bindings.cardDefaults && Array.isArray(bindings.cardDefaults[cleanCardKey])) {
        return {
            charIds: filterValid(bindings.cardDefaults[cleanCardKey]),
            source: 'card',
        };
    }

    return {
        charIds: [],
        source: 'none',
    };
}

/**
 * 按激活顺序读取当前生效的角色对象数组
 * @param {Object} store
 * @param {{ cardKey?: string, chatId?: string }} [context]
 * @returns {{ characters: Array<Object>, charIds: string[], source: 'chat'|'card'|'none' }}
 */
export function getActiveCharactersFromStore(store, context = {}) {
    const { charIds, source } = resolveActiveCharacterIds(store, context);
    const byId = new Map();
    for (const ch of (Array.isArray(store?.characters) ? store.characters : [])) {
        if (ch?.id) byId.set(ch.id, ch);
    }
    const characters = charIds.map(id => byId.get(id)).filter(Boolean);
    return {
        characters,
        charIds: characters.map(c => c.id),
        source,
    };
}

/**
 * 将旧角色卡 cardKey 下的默认激活与全部聊天独立覆盖迁移/合并到新角色卡 cardKey
 * @param {Object} bindings
 * @param {string} oldCardKey
 * @param {string} newCardKey
 * @param {{ merge?: boolean }} [options]
 * @returns {{ bindings: { cardDefaults: Object, chatOverrides: Object }, movedCardDefault: boolean, movedChatOverrides: number }}
 */
export function remapCardBindingInBindings(bindings, oldCardKey, newCardKey, { merge = true } = {}) {
    const srcBindings = normalizeBindings(bindings);
    const fromKey = String(oldCardKey || '').trim();
    const toKey = String(newCardKey || '').trim();
    if (!fromKey || !toKey || fromKey === toKey) {
        return {
            bindings: srcBindings,
            movedCardDefault: false,
            movedChatOverrides: 0,
        };
    }

    const nextCardDefaults = { ...srcBindings.cardDefaults };
    const nextChatOverrides = { ...srcBindings.chatOverrides };
    let movedCardDefault = false;
    let movedChatOverrides = 0;

    if (Array.isArray(nextCardDefaults[fromKey])) {
        const oldList = nextCardDefaults[fromKey];
        const existingTarget = Array.isArray(nextCardDefaults[toKey]) ? nextCardDefaults[toKey] : [];
        const merged = merge
            ? [...new Set([...existingTarget, ...oldList])]
            : [...oldList];
        if (merged.length > 0) {
            nextCardDefaults[toKey] = merged;
        } else {
            delete nextCardDefaults[toKey];
        }
        delete nextCardDefaults[fromKey];
        movedCardDefault = true;
    }

    const oldPrefix = `${fromKey}::`;
    for (const [chatId, arr] of Object.entries(srcBindings.chatOverrides)) {
        if (!chatId.startsWith(oldPrefix)) continue;
        const suffix = chatId.slice(oldPrefix.length);
        const targetChatId = `${toKey}::${suffix}`;
        const hasTarget = Object.prototype.hasOwnProperty.call(nextChatOverrides, targetChatId);
        if (merge && hasTarget) {
            const targetArr = Array.isArray(nextChatOverrides[targetChatId]) ? nextChatOverrides[targetChatId] : [];
            nextChatOverrides[targetChatId] = [...new Set([...targetArr, ...(Array.isArray(arr) ? arr : [])])];
        } else {
            nextChatOverrides[targetChatId] = Array.isArray(arr) ? [...arr] : [];
        }
        delete nextChatOverrides[chatId];
        movedChatOverrides += 1;
    }

    return {
        bindings: {
            cardDefaults: nextCardDefaults,
            chatOverrides: nextChatOverrides,
        },
        movedCardDefault,
        movedChatOverrides,
    };
}

/**
 * 清理指定角色卡 cardKey 下的默认绑定及关联聊天覆盖
 * @param {Object} bindings
 * @param {string} cardKey
 * @returns {{ bindings: { cardDefaults: Object, chatOverrides: Object }, removedCardDefault: boolean, removedChatOverrides: number }}
 */
export function deleteCardBindingInBindings(bindings, cardKey) {
    const srcBindings = normalizeBindings(bindings);
    const targetKey = String(cardKey || '').trim();
    if (!targetKey) {
        return {
            bindings: srcBindings,
            removedCardDefault: false,
            removedChatOverrides: 0,
        };
    }

    const nextCardDefaults = { ...srcBindings.cardDefaults };
    const nextChatOverrides = { ...srcBindings.chatOverrides };
    let removedCardDefault = false;
    let removedChatOverrides = 0;

    if (Object.prototype.hasOwnProperty.call(nextCardDefaults, targetKey)) {
        delete nextCardDefaults[targetKey];
        removedCardDefault = true;
    }

    const prefix = `${targetKey}::`;
    for (const chatId of Object.keys(srcBindings.chatOverrides)) {
        if (chatId === targetKey || chatId.startsWith(prefix)) {
            delete nextChatOverrides[chatId];
            removedChatOverrides += 1;
        }
    }

    return {
        bindings: {
            cardDefaults: nextCardDefaults,
            chatOverrides: nextChatOverrides,
        },
        removedCardDefault,
        removedChatOverrides,
    };
}

/**
 * 对照宿主当前存在的角色卡/群聊列表，诊断全部绑定项（识别改名/删除造成的悬空绑定）
 * @param {Object} bindings
 * @param {Array<{ cardKey: string, label?: string, isGroup?: boolean }>} [knownCards=[]]
 * @returns {Array<{ cardKey: string, label: string, exists: boolean, isGroup: boolean, defaultCharIds: string[], chatOverrideKeys: string[], chatOverrideCount: number }>}
 */
export function inspectBindingsAgainstCards(bindings, knownCards = []) {
    const srcBindings = normalizeBindings(bindings);
    const knownMap = new Map();
    for (const card of (Array.isArray(knownCards) ? knownCards : [])) {
        const k = String(card?.cardKey || '').trim();
        if (!k) continue;
        knownMap.set(k, {
            cardKey: k,
            label: String(card.label || k).trim(),
            isGroup: Boolean(card.isGroup),
        });
    }

    const bucketMap = new Map();
    const ensureBucket = (cardKey) => {
        if (!bucketMap.has(cardKey)) {
            const known = knownMap.get(cardKey);
            bucketMap.set(cardKey, {
                cardKey,
                label: known ? known.label : cardKey,
                exists: Boolean(known),
                isGroup: known ? known.isGroup : cardKey.startsWith('group:'),
                defaultCharIds: [],
                chatOverrideKeys: [],
                chatOverrideCount: 0,
            });
        }
        return bucketMap.get(cardKey);
    };

    for (const [cardKey, ids] of Object.entries(srcBindings.cardDefaults)) {
        const b = ensureBucket(cardKey);
        b.defaultCharIds = [...ids];
    }

    for (const chatId of Object.keys(srcBindings.chatOverrides)) {
        const sepIdx = chatId.indexOf('::');
        const cardKey = sepIdx >= 0 ? chatId.slice(0, sepIdx) : chatId;
        const b = ensureBucket(cardKey);
        b.chatOverrideKeys.push(chatId);
        b.chatOverrideCount = b.chatOverrideKeys.length;
    }

    return [...bucketMap.values()].sort((a, b) => {
        if (a.exists !== b.exists) return a.exists ? 1 : -1;
        return a.label.localeCompare(b.label, 'zh-CN');
    });
}

/**
 * 筛选出不再被角色库中任何角色引用的独立头像路径（仅限 ccore_images/char_avatar_*，避免误删正文配图或外部资源）
 * @param {string[]} candidatePaths
 * @param {Array<Object>} remainingCharacters
 * @returns {string[]}
 */
export function findOrphanAvatarPaths(candidatePaths = [], remainingCharacters = []) {
    const referenced = new Set();
    for (const ch of (Array.isArray(remainingCharacters) ? remainingCharacters : [])) {
        if (!ch || typeof ch !== 'object') continue;
        const mainPath = normalizeAvatarPath(ch.avatarPath || '');
        if (mainPath) referenced.add(mainPath);
        if (Array.isArray(ch.avatarPaths)) {
            for (const p of ch.avatarPaths) {
                const norm = normalizeAvatarPath(p);
                if (norm) referenced.add(norm);
            }
        }
    }

    const orphans = [];
    const seen = new Set();
    for (const raw of (Array.isArray(candidatePaths) ? candidatePaths : [])) {
        const norm = normalizeAvatarPath(raw);
        if (!norm || seen.has(norm)) continue;
        seen.add(norm);
        if (!/(^|\/)ccore_images\/char_avatar_/i.test(norm)) continue;
        if (!referenced.has(norm)) {
            orphans.push(norm);
        }
    }
    return orphans;
}

/**
 * 纯函数：从角色列表中移除指定服装 ID 的关联与默认引用
 * @param {Array<Object>} characters
 * @param {string} outfitId
 * @returns {{ characters: Array<Object>, changedCount: number }}
 */
export function removeOutfitReferencesFromCharacters(characters = [], outfitId = '') {
    const targetId = String(outfitId || '').trim();
    const list = Array.isArray(characters) ? characters : [];
    if (!targetId) return { characters: list, changedCount: 0 };

    let changedCount = 0;
    const next = list.map((ch) => {
        if (!ch || typeof ch !== 'object') return ch;
        const ids = Array.isArray(ch.outfitIds) ? ch.outfitIds : [];
        const hasInIds = ids.includes(targetId);
        const isDefault = ch.defaultOutfitId === targetId;
        if (!hasInIds && !isDefault) return ch;
        changedCount += 1;
        return {
            ...ch,
            outfitIds: ids.filter(id => id !== targetId),
            defaultOutfitId: isDefault ? '' : ch.defaultOutfitId,
        };
    });
    return { characters: next, changedCount };
}
