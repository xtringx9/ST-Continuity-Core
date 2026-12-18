// src/services/image/imageCharacterModel.js
// M3 角色库、自定义字段与角色卡/聊天激活绑定数据模型与归一化（零 ST 依赖）。

export const IMAGE_CHARACTER_SCHEMA_VERSION = 2;

export const FIELD_GROUPS = Object.freeze(['base', 'accessory', 'detail', 'negative']);
export const FIELD_GROUP_LABELS = Object.freeze({
    base: '基础外貌',
    accessory: '服饰与配饰',
    detail: '隐私/特殊细节',
    negative: '角色负面',
});
export const FIELD_ROLES = Object.freeze(['positive', 'negative']);
export const FIELD_DEFAULTS = Object.freeze(['on', 'off']);
export const OVERRIDE_VALUES = Object.freeze(['on', 'off']);
export const DIM_OPTIONS = Object.freeze({
    view: ['front', 'side', 'back'],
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
        when: { view: [], upper: [], lower: [] },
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
        when: { view: [], upper: [], lower: [] },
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
        when: { view: [], upper: [], lower: [] },
        order: 3,
        llmHint: '主发色与基础发型',
    },
    {
        id: 'body',
        key: 'body',
        label: '肤色体型',
        group: 'base',
        role: 'positive',
        default: 'on',
        when: { view: [], upper: [], lower: [] },
        order: 4,
        llmHint: '肤色、身高、身材',
    },
    {
        id: 'eyes',
        key: 'eyes',
        label: '眼睛',
        group: 'base',
        role: 'positive',
        default: 'on',
        when: { view: ['front', 'side'], upper: [], lower: [] },
        order: 5,
        llmHint: '背面自动跳过；闭眼/纯侧挡眼可 drop:eyes',
    },
    {
        id: 'face_marks',
        key: 'face_marks',
        label: '面部特征',
        group: 'base',
        role: 'positive',
        default: 'on',
        when: { view: ['front', 'side'], upper: [], lower: [] },
        order: 6,
        llmHint: '泪痣/脸疤；单侧特征在纯侧面时可 drop',
    },
    {
        id: 'body_marks',
        key: 'body_marks',
        label: '身体固定特征',
        group: 'base',
        role: 'positive',
        default: 'on',
        when: { view: [], upper: [], lower: [] },
        order: 7,
        llmHint: '兽耳、义肢、四肢纹身等',
    },
    {
        id: 'back_detail',
        key: 'back_detail',
        label: '背面特征',
        group: 'base',
        role: 'positive',
        default: 'on',
        when: { view: ['back'], upper: [], lower: [] },
        order: 8,
        llmHint: '后发形态、背纹、翅膀等；若需侧面也带可在设置多选 side',
    },
    {
        id: 'eyewear',
        key: 'eyewear',
        label: '眼镜/眼饰',
        group: 'accessory',
        role: 'positive',
        default: 'off',
        when: { view: ['front', 'side'], upper: [], lower: [] },
        order: 9,
        llmHint: '会摘戴的眼镜/眼罩；常戴角色可在角色卡设默认覆写 on',
    },
    {
        id: 'accessories',
        key: 'accessories',
        label: '可摘配饰',
        group: 'accessory',
        role: 'positive',
        default: 'off',
        when: { view: [], upper: [], lower: [] },
        order: 10,
        llmHint: '耳环、项链、帽子、发饰等',
    },
    {
        id: 'outfit_upper',
        key: 'outfit_upper',
        label: '默认上装',
        group: 'accessory',
        role: 'positive',
        default: 'off',
        when: { view: [], upper: ['sfw'], lower: [] },
        order: 11,
        llmHint: '正文未另写服装时按需 add',
    },
    {
        id: 'outfit_lower',
        key: 'outfit_lower',
        label: '默认下装',
        group: 'accessory',
        role: 'positive',
        default: 'off',
        when: { view: [], upper: [], lower: ['sfw'] },
        order: 12,
        llmHint: '正文未另写服装时按需 add',
    },
    {
        id: 'nsfw_upper',
        key: 'nsfw_upper',
        label: '上身细节（正）',
        group: 'detail',
        role: 'positive',
        default: 'on',
        when: { view: ['front', 'side'], upper: ['nsfw'], lower: [] },
        order: 13,
        llmHint: '正面/侧面上身隐私场景自动命中',
    },
    {
        id: 'nsfw_back_upper',
        key: 'nsfw_back_upper',
        label: '上身细节（背）',
        group: 'detail',
        role: 'positive',
        default: 'on',
        when: { view: ['back'], upper: ['nsfw'], lower: [] },
        order: 14,
        llmHint: '背面上身隐私场景自动命中（如裸背、肩胛骨、背脊等）',
    },
    {
        id: 'nsfw_lower',
        key: 'nsfw_lower',
        label: '下身细节（正）',
        group: 'detail',
        role: 'positive',
        default: 'on',
        when: { view: ['front'], upper: [], lower: ['nsfw'] },
        order: 15,
        llmHint: '仅正面：避免在侧面图强带正面下身词导致腰胯拧正',
    },
    {
        id: 'nsfw_back_lower',
        key: 'nsfw_back_lower',
        label: '下身细节（背）',
        group: 'detail',
        role: 'positive',
        default: 'on',
        when: { view: ['back'], upper: [], lower: ['nsfw'] },
        order: 16,
        llmHint: '背面下身隐私场景自动命中',
    },
    {
        id: 'uc',
        key: 'uc',
        label: '角色负面',
        group: 'negative',
        role: 'negative',
        default: 'on',
        when: { view: [], upper: [], lower: [] },
        order: 17,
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
 * 返回 16 个默认字段的深拷贝
 * @returns {Array<Object>}
 */
export function createDefaultFields() {
    return DEFAULT_CHARACTER_FIELDS.map(f => ({
        ...f,
        when: {
            view: [...f.when.view],
            upper: [...f.when.upper],
            lower: [...f.when.lower],
        },
    }));
}

/**
 * 创建空白角色库存储文档（含默认 16 个字段）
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
 * 规范化字段的 when 三维度匹配条件
 * @param {*} rawWhen
 * @returns {{ view: string[], upper: string[], lower: string[] }}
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
    const group = FIELD_GROUPS.includes(src.group) ? src.group : 'base';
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

    const avatarPath = normalizeAvatarPath(src.avatarPath || '');
    const group = String(src.group ?? '').trim();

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

    return {
        id,
        name,
        group,
        aliases,
        avatarPath,
        fields,
        defaultOverrides,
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

    const fields = normalizeFieldsList(rawFields);

    const rawChars = Array.isArray(raw.characters) ? raw.characters : [];
    const characters = [];
    const usedCharIds = new Set();
    for (const rc of rawChars) {
        const norm = normalizeCharacterEntry(rc);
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
 * 恢复默认 17 项字段定义，同时保留用户新增的自定义字段（不删除角色已有值）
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
