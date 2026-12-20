// src/services/voice/voiceProfileModel.js
// 独立声线资产库纯模型（零 ST 依赖，严禁引用文生图角色库）。
// 落盘文件：user/files/ccore_voice_profiles_store.json

export const VOICE_PROFILES_SCHEMA_VERSION = 1;

export function createEmptyVoiceProfileStore() {
    return {
        schemaVersion: VOICE_PROFILES_SCHEMA_VERSION,
        updatedAt: 0,
        voices: [],
        bindings: {
            cardDefaults: {},
            chatOverrides: {},
        },
    };
}

export function createVoiceId() {
    return `voice_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function clampFloat(val, min, max, fallback, decimals = 2) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    const clamped = Math.max(min, Math.min(max, n));
    const factor = 10 ** decimals;
    return Math.round(clamped * factor) / factor;
}

function normalizeAliases(rawAliases) {
    if (Array.isArray(rawAliases)) {
        return [...new Set(rawAliases.map(a => String(a ?? '').trim()).filter(Boolean))];
    }
    if (typeof rawAliases === 'string') {
        return [...new Set(rawAliases.split(/[,，]/).map(a => a.trim()).filter(Boolean))];
    }
    return [];
}

function normalizeGptRef(rawRef) {
    const src = rawRef && typeof rawRef === 'object' ? rawRef : {};
    return {
        refAudioPath: String(src.refAudioPath ?? '').trim(),
        promptText: String(src.promptText ?? '').trim(),
        promptLang: String(src.promptLang ?? 'zh').trim() || 'zh',
    };
}

function normalizeEmotionRefs(rawMap) {
    const out = {};
    if (!rawMap || typeof rawMap !== 'object') return out;
    for (const [rawKey, val] of Object.entries(rawMap)) {
        const key = String(rawKey || '').trim().toLowerCase();
        if (!key || !val || typeof val !== 'object') continue;
        out[key] = normalizeGptRef(val);
    }
    return out;
}

/**
 * 规范化单个声线条目
 * @param {Object} raw
 * @returns {Object}
 */
export function normalizeVoiceEntry(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const id = (typeof src.id === 'string' && src.id.trim()) ? src.id.trim() : createVoiceId();
    const name = String(src.name ?? '').trim() || id;
    const rawFish = src.fish && typeof src.fish === 'object' ? src.fish : {};
    const rawGpt = src.gptsovits && typeof src.gptsovits === 'object' ? src.gptsovits : {};

    return {
        id,
        charId: String(src.charId ?? '').trim(),
        name,
        nameReading: String(src.nameReading ?? '').trim(),
        enabled: src.enabled !== false,
        aliases: normalizeAliases(src.aliases),
        avatarPath: String(src.avatarPath ?? '').trim(),
        hint: String(src.hint ?? '').trim(),
        fish: {
            referenceId: String(rawFish.referenceId ?? '').trim(),
            modelOverride: String(rawFish.modelOverride ?? '').trim(),
            speed: clampFloat(rawFish.speed, 0.5, 2.0, 1.0, 2),
        },
        gptsovits: {
            defaultRef: normalizeGptRef(rawGpt.defaultRef),
            emotionRefs: normalizeEmotionRefs(rawGpt.emotionRefs),
        },
    };
}

/**
 * 规范化整份声线库文档
 * @param {Object} raw
 * @returns {Object}
 */
export function normalizeVoiceProfileStore(raw) {
    if (!raw || typeof raw !== 'object') return createEmptyVoiceProfileStore();

    const voices = [];
    const seenIds = new Set();
    if (Array.isArray(raw.voices)) {
        for (const item of raw.voices) {
            if (!item || typeof item !== 'object') continue;
            const norm = normalizeVoiceEntry(item);
            if (seenIds.has(norm.id)) continue;
            seenIds.add(norm.id);
            voices.push(norm);
        }
    }

    const rawBindings = raw.bindings && typeof raw.bindings === 'object' ? raw.bindings : {};
    const cardDefaults = {};
    if (rawBindings.cardDefaults && typeof rawBindings.cardDefaults === 'object') {
        for (const [k, arr] of Object.entries(rawBindings.cardDefaults)) {
            const key = String(k || '').trim();
            if (!key || !Array.isArray(arr)) continue;
            const clean = [...new Set(arr.filter(id => seenIds.has(id)))];
            if (clean.length > 0) cardDefaults[key] = clean;
        }
    }

    const chatOverrides = {};
    if (rawBindings.chatOverrides && typeof rawBindings.chatOverrides === 'object') {
        for (const [k, arr] of Object.entries(rawBindings.chatOverrides)) {
            const key = String(k || '').trim();
            if (!key || !Array.isArray(arr)) continue;
            // 保留显式空数组覆盖语义（表示该聊天显式关闭全部默认声线）
            chatOverrides[key] = [...new Set(arr.filter(id => seenIds.has(id)))];
        }
    }

    return {
        schemaVersion: VOICE_PROFILES_SCHEMA_VERSION,
        updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : 0,
        voices,
        bindings: { cardDefaults, chatOverrides },
    };
}

/**
 * 解析当前上下文（角色卡 / 聊天）激活的声线列表
 * 优先级：chatOverrides[chatId] > cardDefaults[cardKey] > none
 * @param {Object} doc
 * @param {{ cardKey?: string, chatId?: string }} [context]
 * @returns {{ voices: Array<Object>, voiceIds: string[], source: 'chat'|'card'|'none' }}
 */
export function getActiveVoicesFromStore(doc, { cardKey = '', chatId = '' } = {}) {
    const store = normalizeVoiceProfileStore(doc);
    const byId = new Map(store.voices.map(v => [v.id, v]));

    const cKey = String(chatId || '').trim();
    if (cKey && Object.prototype.hasOwnProperty.call(store.bindings.chatOverrides, cKey)) {
        const ids = store.bindings.chatOverrides[cKey] || [];
        return {
            voices: ids.map(id => byId.get(id)).filter(Boolean),
            voiceIds: ids.filter(id => byId.has(id)),
            source: 'chat',
        };
    }

    const kKey = String(cardKey || '').trim();
    if (kKey && Object.prototype.hasOwnProperty.call(store.bindings.cardDefaults, kKey)) {
        const ids = store.bindings.cardDefaults[kKey] || [];
        return {
            voices: ids.map(id => byId.get(id)).filter(Boolean),
            voiceIds: ids.filter(id => byId.has(id)),
            source: 'card',
        };
    }

    return {
        voices: [],
        voiceIds: [],
        source: 'none',
    };
}

function matchVoiceByNameOrAlias(list, query) {
    if (!Array.isArray(list) || !list.length) return null;
    const q = String(query || '').trim();
    if (!q) return null;
    const qLower = q.toLowerCase();

    // 1. 名称精确匹配
    for (const v of list) {
        if (v && v.name === q) return v;
    }
    // 2. 别名精确匹配
    for (const v of list) {
        if (v && Array.isArray(v.aliases) && v.aliases.includes(q)) return v;
    }
    // 3. 名称忽略大小写
    for (const v of list) {
        if (v && String(v.name || '').toLowerCase() === qLower) return v;
    }
    // 4. 别名忽略大小写
    for (const v of list) {
        if (v && Array.isArray(v.aliases) && v.aliases.some(a => String(a).toLowerCase() === qLower)) return v;
    }
    return null;
}

/**
 * 在声线库中查找声线：
 *   1) voiceId 精确匹配 -> 2) activeVoices 名称/别名 -> 3) 全库名称/别名兜底
 * @param {Object} doc
 * @param {string|{voiceId?: string, name?: string}} query
 * @param {{ activeVoices?: Array<Object>|null }} [options]
 * @returns {Object|null}
 */
export function findVoiceInStore(doc, query, { activeVoices = null } = {}) {
    const allVoices = Array.isArray(doc?.voices) ? doc.voices : [];
    if (allVoices.length === 0 || !query) return null;

    let qId = '';
    let qName = '';
    if (typeof query === 'string') {
        qId = query.trim();
        qName = query.trim();
    } else if (typeof query === 'object') {
        qId = String(query.voiceId || query.id || '').trim();
        qName = String(query.name || '').trim();
    }

    if (qId) {
        const byId = allVoices.find(v => v && v.id === qId);
        if (byId) return byId;
    }

    const searchName = qName || qId;
    if (!searchName) return null;

    if (Array.isArray(activeVoices) && activeVoices.length > 0) {
        const hitActive = matchVoiceByNameOrAlias(activeVoices, searchName);
        if (hitActive) return hitActive;
    }

    return matchVoiceByNameOrAlias(allVoices, searchName);
}

/**
 * 查找与角色库角色对应的声线条目：
 *   1) charId 精确匹配 -> 2) 名称精确匹配 -> 3) 名称/别名忽略大小写匹配
 * @param {Array<Object>} voices
 * @param {{ id?: string, name?: string, aliases?: string[] }|null} character
 * @returns {Object|null}
 */
export function findVoiceForCharacter(voices, character) {
    const list = Array.isArray(voices) ? voices : [];
    if (list.length === 0 || !character || typeof character !== 'object') return null;

    const charId = String(character.id || '').trim();
    if (charId) {
        const byCharId = list.find(v => v && String(v.charId || '').trim() === charId);
        if (byCharId) return byCharId;
    }

    const charName = String(character.name || '').trim();
    if (charName) {
        const byName = list.find(v => v && String(v.name || '').trim() === charName);
        if (byName) return byName;
        const byLoose = matchVoiceByNameOrAlias(list, charName);
        if (byLoose) return byLoose;
    }

    const aliases = Array.isArray(character.aliases) ? character.aliases : [];
    for (const alias of aliases) {
        const hit = matchVoiceByNameOrAlias(list, alias);
        if (hit) return hit;
    }
    return null;
}

/**
 * 将角色库当前作用域（角色卡/聊天）已激活的角色映射为声线列表（选项 A 共用绑定）。
 * 若 activeCharactersRes.source 不是 'chat' 或 'card'，返回 null 表示回退声线库自身绑定。
 * @param {Object} voiceDoc
 * @param {{ characters?: Array<Object>, source?: string }|null} activeCharactersRes
 * @returns {{ voices: Array<Object>, voiceIds: string[], source: 'chat'|'card' }|null}
 */
export function resolveVoicesFromActiveCharacters(voiceDoc, activeCharactersRes) {
    const src = activeCharactersRes?.source;
    if (src !== 'chat' && src !== 'card') return null;

    const store = normalizeVoiceProfileStore(voiceDoc);
    const chars = Array.isArray(activeCharactersRes?.characters) ? activeCharactersRes.characters : [];
    const seenIds = new Set();
    const out = [];

    for (const ch of chars) {
        if (!ch || !ch.name) continue;
        const matched = findVoiceForCharacter(store.voices, ch);
        let entry;
        if (matched) {
            const mergedAliases = [...new Set([
                ...(Array.isArray(ch.aliases) ? ch.aliases : []),
                ...(Array.isArray(matched.aliases) ? matched.aliases : []),
            ].map(a => String(a ?? '').trim()).filter(Boolean))];
            entry = {
                ...matched,
                charId: matched.charId || String(ch.id || '').trim(),
                name: ch.name,
                aliases: mergedAliases,
                avatarPath: matched.avatarPath || String(ch.avatarPath || '').trim(),
            };
        } else {
            entry = normalizeVoiceEntry({
                id: String(ch.id || '').trim() || createVoiceId(),
                charId: String(ch.id || '').trim(),
                name: ch.name,
                aliases: Array.isArray(ch.aliases) ? ch.aliases : [],
                avatarPath: String(ch.avatarPath || '').trim(),
            });
        }
        if (seenIds.has(entry.id)) continue;
        seenIds.add(entry.id);
        out.push(entry);
    }

    return {
        voices: out,
        voiceIds: out.map(v => v.id),
        source: src,
    };
}

/**
 * 判断声线条目是否已针对指定后端配置完整可调用音色
 * @param {Object|null} voiceProfile
 * @param {string} [provider='fish']
 * @returns {boolean}
 */
export function isVoiceProfileConfigured(voiceProfile, provider = 'fish') {
    if (!voiceProfile || typeof voiceProfile !== 'object') return false;
    if (voiceProfile.enabled === false) return false;
    const p = String(provider || 'fish').trim().toLowerCase();
    if (p === 'gptsovits') {
        return Boolean(String(voiceProfile.gptsovits?.defaultRef?.refAudioPath || '').trim());
    }
    return Boolean(String(voiceProfile.fish?.referenceId || '').trim());
}

/**
 * 构建注入给规划 AI 的极简声线目录：
 *   [voicelib|name:角色A|alias:小A|emotions:neutral,happy,sad|hint:清冷女声]
 * @param {Array<Object>} voices
 * @returns {string}
 */
export function formatVoiceLibCatalog(voices) {
    const list = Array.isArray(voices) ? voices : [];
    const lines = [];
    const san = (s) => String(s ?? '').replace(/[\r\n|]+/g, ' ').trim();
    const sanReading = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();

    for (const v of list) {
        if (!v || !v.name) continue;
        const parts = ['voicelib', `name:${san(v.name)}`];
        const reading = sanReading(v.nameReading);
        if (reading) {
            parts.push(`reading:${reading}`);
        }
        const aliases = Array.isArray(v.aliases) ? v.aliases.map(san).filter(Boolean) : [];
        if (aliases.length > 0) {
            parts.push(`alias:${aliases.join(',')}`);
        }
        const emoKeys = v.gptsovits?.emotionRefs && typeof v.gptsovits.emotionRefs === 'object'
            ? Object.keys(v.gptsovits.emotionRefs).map(san).filter(Boolean)
            : [];
        const emotions = [...new Set(['neutral', ...emoKeys])];
        parts.push(`emotions:${emotions.join(',')}`);
        const hint = san(v.hint);
        if (hint) {
            parts.push(`hint:${hint}`);
        }
        lines.push(`[${parts.join('|')}]`);
    }

    return lines.join('\n');
}
