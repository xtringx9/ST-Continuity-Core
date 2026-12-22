// src/services/character/coreCharacterModel.js
// 独立顶层核心角色库纯模型与无损迁移逻辑（零 ST 依赖）。
// 落盘文件：user/files/ccore_characters_store.json
// 职责：统一维护人物身份档案（id / name / aliases / group / kind / avatarPath）
//       以及角色卡默认与聊天覆盖激活绑定，让生图外观与声线档案对称挂载到同一 charId。

export const CORE_CHARACTER_SCHEMA_VERSION = 1;
export const CHARACTER_KINDS = Object.freeze(['main', 'npc']);

/**
 * 生成稳定核心角色 ID（与既有 imageCharacterModel 保持同格式）
 * @returns {string}
 */
export function createCoreCharacterId() {
    return `char_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * 创建空白核心角色库文档
 * @returns {Object}
 */
export function createEmptyCoreCharacterStore() {
    return {
        schemaVersion: CORE_CHARACTER_SCHEMA_VERSION,
        updatedAt: 0,
        characters: [],
        bindings: {
            cardDefaults: {},
            chatOverrides: {},
        },
    };
}

function normalizeAliases(rawAliases, excludeName = '') {
    const rawList = Array.isArray(rawAliases)
        ? rawAliases
        : (typeof rawAliases === 'string' ? rawAliases.split(/[,，\n]/) : []);
    const out = [];
    const seen = new Set();
    const nameKey = String(excludeName || '').trim().toLowerCase();
    if (nameKey) seen.add(nameKey);
    for (const item of rawList) {
        const a = String(item ?? '').trim();
        if (!a) continue;
        const lower = a.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        out.push(a);
    }
    return out;
}

function normalizeAvatarPath(rawPath) {
    if (typeof rawPath !== 'string') return '';
    return rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
}

/**
 * 规范化单个核心角色条目
 * @param {Object} raw
 * @returns {Object}
 */
export function normalizeCoreCharacterEntry(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const id = typeof src.id === 'string' && src.id.trim() ? src.id.trim() : createCoreCharacterId();
    const name = String(src.name ?? '').trim() || '未命名角色';
    const aliases = normalizeAliases(src.aliases, name);
    const group = String(src.group ?? '').trim();
    const kind = src.kind === 'npc' ? 'npc' : 'main';
    const avatarPath = normalizeAvatarPath(src.avatarPath || '');
    const updatedAt = Number.isFinite(Number(src.updatedAt)) ? Number(src.updatedAt) : 0;

    return {
        id,
        name,
        aliases,
        group,
        kind,
        avatarPath,
        updatedAt,
    };
}

/**
 * 规范化角色卡默认绑定与聊天覆盖绑定（严格保留 chatOverrides 的显式空数组 []）
 * @param {Object} rawBindings
 * @param {Set<string>|null} [validCharIdsSet=null]
 * @returns {{ cardDefaults: Object<string, string[]>, chatOverrides: Object<string, string[]> }}
 */
export function normalizeCoreBindings(rawBindings, validCharIdsSet = null) {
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
            if (list.length > 0) cardDefaults[key] = list;
        }
    }

    const chatOverrides = {};
    if (src.chatOverrides && typeof src.chatOverrides === 'object' && !Array.isArray(src.chatOverrides)) {
        for (const [rawKey, arr] of Object.entries(src.chatOverrides)) {
            const key = String(rawKey || '').trim();
            if (!key || !Array.isArray(arr)) continue;
            chatOverrides[key] = cleanList(arr);
        }
    }

    return { cardDefaults, chatOverrides };
}

/**
 * 规范化整份核心角色库文档
 * @param {Object} raw
 * @returns {Object}
 */
export function normalizeCoreCharacterStore(raw) {
    if (!raw || typeof raw !== 'object') return createEmptyCoreCharacterStore();
    const characters = [];
    const seenIds = new Set();
    if (Array.isArray(raw.characters)) {
        for (const item of raw.characters) {
            if (!item || typeof item !== 'object') continue;
            const norm = normalizeCoreCharacterEntry(item);
            if (seenIds.has(norm.id)) continue;
            seenIds.add(norm.id);
            characters.push(norm);
        }
    }
    const bindings = normalizeCoreBindings(raw.bindings, seenIds);
    return {
        schemaVersion: CORE_CHARACTER_SCHEMA_VERSION,
        updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : 0,
        characters,
        bindings,
    };
}

/**
 * 解析当前上下文（角色卡/群聊 与 聊天）激活的核心角色列表
 * 优先级：chatOverrides[chatId] > cardDefaults[cardKey] > none
 * @param {Object} store
 * @param {{ cardKey?: string, chatId?: string }} [context]
 * @returns {{ characters: Array<Object>, charIds: string[], source: 'chat'|'card'|'none' }}
 */
export function getActiveCoreCharactersFromStore(store, { cardKey = '', chatId = '' } = {}) {
    const doc = normalizeCoreCharacterStore(store);
    const byId = new Map(doc.characters.map(c => [c.id, c]));

    const cKey = String(chatId || '').trim();
    if (cKey && Object.prototype.hasOwnProperty.call(doc.bindings.chatOverrides, cKey)) {
        const ids = (doc.bindings.chatOverrides[cKey] || []).filter(id => byId.has(id));
        return {
            characters: ids.map(id => byId.get(id)).filter(Boolean),
            charIds: ids,
            source: 'chat',
        };
    }

    const kKey = String(cardKey || '').trim();
    if (kKey && Object.prototype.hasOwnProperty.call(doc.bindings.cardDefaults, kKey)) {
        const ids = (doc.bindings.cardDefaults[kKey] || []).filter(id => byId.has(id));
        return {
            characters: ids.map(id => byId.get(id)).filter(Boolean),
            charIds: ids,
            source: 'card',
        };
    }

    return {
        characters: [],
        charIds: [],
        source: 'none',
    };
}

function matchByNameOrAlias(list, query) {
    if (!Array.isArray(list) || list.length === 0) return null;
    const q = String(query || '').trim();
    if (!q) return null;
    const qLower = q.toLowerCase();

    for (const c of list) {
        if (c && c.name === q) return c;
    }
    for (const c of list) {
        if (c && Array.isArray(c.aliases) && c.aliases.includes(q)) return c;
    }
    for (const c of list) {
        if (c && String(c.name || '').toLowerCase() === qLower) return c;
    }
    for (const c of list) {
        if (c && Array.isArray(c.aliases) && c.aliases.some(a => String(a).toLowerCase() === qLower)) return c;
    }
    return null;
}

/**
 * 在核心角色库中查找角色：
 *   1) id 精确匹配 -> 2) activeCharacters 名称/别名 -> 3) 全库名称/别名
 * @param {Object} store
 * @param {string|{ id?: string, charId?: string, name?: string }} query
 * @param {{ activeCharacters?: Array<Object>|null }} [options]
 * @returns {Object|null}
 */
export function findCoreCharacterInStore(store, query, { activeCharacters = null } = {}) {
    const list = Array.isArray(store?.characters) ? store.characters : [];
    if (list.length === 0 || !query) return null;

    let qId = '';
    let qName = '';
    if (typeof query === 'string') {
        qId = query.trim();
        qName = query.trim();
    } else if (typeof query === 'object') {
        qId = String(query.charId || query.id || '').trim();
        qName = String(query.name || '').trim();
    }

    if (qId) {
        const byId = list.find(c => c && c.id === qId);
        if (byId) return byId;
    }

    const searchName = qName || qId;
    if (!searchName) return null;

    if (Array.isArray(activeCharacters) && activeCharacters.length > 0) {
        const hitActive = matchByNameOrAlias(activeCharacters, searchName);
        if (hitActive) return hitActive;
    }

    return matchByNameOrAlias(list, searchName);
}

/**
 * 将旧角色卡 cardKey 的默认绑定与聊天覆盖迁移/合并到新角色卡 cardKey
 */
export function remapCoreCardBindingInBindings(bindings, oldCardKey, newCardKey, { merge = true } = {}) {
    const src = normalizeCoreBindings(bindings);
    const oldKey = String(oldCardKey || '').trim();
    const newKey = String(newCardKey || '').trim();
    if (!oldKey || !newKey || oldKey === newKey) {
        return { bindings: src, movedCardDefault: false, movedChatOverrides: 0 };
    }

    const next = {
        cardDefaults: { ...src.cardDefaults },
        chatOverrides: { ...src.chatOverrides },
    };

    let movedCardDefault = false;
    if (Object.prototype.hasOwnProperty.call(next.cardDefaults, oldKey)) {
        const oldIds = next.cardDefaults[oldKey] || [];
        delete next.cardDefaults[oldKey];
        if (merge && Array.isArray(next.cardDefaults[newKey])) {
            next.cardDefaults[newKey] = [...new Set([...next.cardDefaults[newKey], ...oldIds])];
        } else {
            next.cardDefaults[newKey] = [...oldIds];
        }
        movedCardDefault = true;
    }

    const oldPrefix = `${oldKey}::`;
    let movedChatOverrides = 0;
    for (const [k, ids] of Object.entries({ ...next.chatOverrides })) {
        if (!k.startsWith(oldPrefix)) continue;
        const chatSuffix = k.slice(oldPrefix.length);
        const newChatKey = `${newKey}::${chatSuffix}`;
        delete next.chatOverrides[k];
        if (merge && Array.isArray(next.chatOverrides[newChatKey])) {
            next.chatOverrides[newChatKey] = [...new Set([...next.chatOverrides[newChatKey], ...(ids || [])])];
        } else {
            next.chatOverrides[newChatKey] = [...(ids || [])];
        }
        movedChatOverrides += 1;
    }

    return { bindings: next, movedCardDefault, movedChatOverrides };
}

/**
 * 删除指定角色卡 cardKey 下的默认绑定及关联聊天覆盖
 */
export function deleteCoreCardBindingInBindings(bindings, cardKey) {
    const src = normalizeCoreBindings(bindings);
    const key = String(cardKey || '').trim();
    if (!key) return { bindings: src, removedCardDefault: false, removedChatOverrides: 0 };

    const next = {
        cardDefaults: { ...src.cardDefaults },
        chatOverrides: { ...src.chatOverrides },
    };

    let removedCardDefault = false;
    if (Object.prototype.hasOwnProperty.call(next.cardDefaults, key)) {
        delete next.cardDefaults[key];
        removedCardDefault = true;
    }

    const prefix = `${key}::`;
    let removedChatOverrides = 0;
    for (const k of Object.keys(next.chatOverrides)) {
        if (k.startsWith(prefix)) {
            delete next.chatOverrides[k];
            removedChatOverrides += 1;
        }
    }

    return { bindings: next, removedCardDefault, removedChatOverrides };
}

function hasAnyNonEmptyField(fields) {
    if (!fields || typeof fields !== 'object') return false;
    return Object.values(fields).some(v => String(v ?? '').trim().length > 0);
}

/**
 * 从旧的 imageCharacterStore + voiceProfileStore 无损迁移生成顶层核心角色库。
 * - 完整保留现有 imageCharacterStore 中的 char_xxxx ID，绝不断裂老存档/槽位/预览图引用
 * - 仅有声线、无生图角色的条目自动迁移为 kind: 'npc'
 * - 返回需回填给 voiceProfileStore 的 { voiceId, charId } 映射清单
 * @param {{ imageCharStore?: Object|null, voiceProfileStore?: Object|null }} [sources]
 * @returns {{ store: Object, voiceCharIdBackfills: Array<{ voiceId: string, charId: string }>, migratedFromImage: number, migratedFromVoice: number }}
 */
export function migrateLegacyStoresToCoreCharacters({ imageCharStore = null, voiceProfileStore = null } = {}) {
    const characters = [];
    const byId = new Map();
    const voiceCharIdBackfills = [];
    const voiceIdToCharId = new Map();
    let migratedFromImage = 0;
    let migratedFromVoice = 0;

    const imgChars = Array.isArray(imageCharStore?.characters) ? imageCharStore.characters : [];
    for (const ch of imgChars) {
        if (!ch || typeof ch !== 'object' || !ch.id) continue;
        const id = String(ch.id).trim();
        if (!id || byId.has(id)) continue;
        const inferredKind = ch.kind === 'npc'
            ? 'npc'
            : ((ch.imageEnabled === false && !hasAnyNonEmptyField(ch.fields)) ? 'npc' : 'main');
        const entry = normalizeCoreCharacterEntry({
            id,
            name: ch.name,
            aliases: ch.aliases,
            group: ch.group,
            kind: inferredKind,
            avatarPath: ch.avatarPath || (Array.isArray(ch.avatarPaths) ? ch.avatarPaths[0] : ''),
            updatedAt: Date.now(),
        });
        byId.set(entry.id, entry);
        characters.push(entry);
        migratedFromImage += 1;
    }

    const voices = Array.isArray(voiceProfileStore?.voices) ? voiceProfileStore.voices : [];
    for (const v of voices) {
        if (!v || typeof v !== 'object') continue;
        const voiceId = String(v.id || '').trim();
        const existingCharId = String(v.charId || '').trim();

        let target = existingCharId ? (byId.get(existingCharId) || null) : null;
        if (!target) {
            target = findCoreCharacterInStore({ characters }, { name: v.name })
                || (Array.isArray(v.aliases)
                    ? v.aliases.map(a => findCoreCharacterInStore({ characters }, { name: a })).find(Boolean)
                    : null);
            if (target && voiceId) {
                voiceCharIdBackfills.push({ voiceId, charId: target.id });
            }
        }

        if (target) {
            const mergedAliases = normalizeAliases([
                ...(Array.isArray(target.aliases) ? target.aliases : []),
                ...(Array.isArray(v.aliases) ? v.aliases : []),
            ], target.name);
            target.aliases = mergedAliases;
            if (!target.avatarPath && v.avatarPath) {
                target.avatarPath = normalizeAvatarPath(v.avatarPath);
            }
            if (voiceId) voiceIdToCharId.set(voiceId, target.id);
        } else {
            const newChar = normalizeCoreCharacterEntry({
                id: createCoreCharacterId(),
                name: v.name || voiceId || '未命名角色',
                aliases: v.aliases,
                group: '',
                kind: 'npc',
                avatarPath: v.avatarPath || '',
                updatedAt: Date.now(),
            });
            byId.set(newChar.id, newChar);
            characters.push(newChar);
            migratedFromVoice += 1;
            if (voiceId) {
                voiceIdToCharId.set(voiceId, newChar.id);
                voiceCharIdBackfills.push({ voiceId, charId: newChar.id });
            }
        }
    }

    const validIds = new Set(characters.map(c => c.id));
    const bindings = normalizeCoreBindings(imageCharStore?.bindings, validIds);

    const vBindings = voiceProfileStore?.bindings && typeof voiceProfileStore.bindings === 'object'
        ? voiceProfileStore.bindings
        : {};
    if (vBindings.cardDefaults && typeof vBindings.cardDefaults === 'object') {
        for (const [k, arr] of Object.entries(vBindings.cardDefaults)) {
            const key = String(k || '').trim();
            if (!key || Object.prototype.hasOwnProperty.call(bindings.cardDefaults, key) || !Array.isArray(arr)) continue;
            const mapped = [...new Set(arr.map(vid => voiceIdToCharId.get(vid)).filter(cid => cid && validIds.has(cid)))];
            if (mapped.length > 0) bindings.cardDefaults[key] = mapped;
        }
    }
    if (vBindings.chatOverrides && typeof vBindings.chatOverrides === 'object') {
        for (const [k, arr] of Object.entries(vBindings.chatOverrides)) {
            const key = String(k || '').trim();
            if (!key || Object.prototype.hasOwnProperty.call(bindings.chatOverrides, key) || !Array.isArray(arr)) continue;
            const mapped = [...new Set(arr.map(vid => voiceIdToCharId.get(vid)).filter(cid => cid && validIds.has(cid)))];
            bindings.chatOverrides[key] = mapped;
        }
    }

    const store = {
        schemaVersion: CORE_CHARACTER_SCHEMA_VERSION,
        updatedAt: (migratedFromImage > 0 || migratedFromVoice > 0) ? Date.now() : 0,
        characters,
        bindings,
    };

    return {
        store,
        voiceCharIdBackfills,
        migratedFromImage,
        migratedFromVoice,
    };
}
