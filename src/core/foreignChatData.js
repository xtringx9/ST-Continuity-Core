/**
 * 外来聊天 / 角色资料数据加载（跨聊天）
 * - 只读：加载指定角色 + 聊天文件的消息、chat_metadata、角色卡字段与关联世界书条目
 * - 不碰当前打开的聊天、不写缓存
 * - 供角色绑定页「获取 module_data」与 generator 引用（moduleData / charProfile）共用
 */

import { getContext } from '../../../../../extensions.js';
import { timestampToMoment } from '../../../../../utils.js';
import { loadWorldInfo, world_info, METADATA_KEY } from '../../../../../world-info.js';
import { debugLog, warnLog } from '../utils/logger.js';
import { generateModuleDataBodyFromChat } from '../modules/promptGenerator.js';
import externalChatStore from '../singleton/externalChatStore.js';

const LOG_TAG = '[ForeignChatData]';

/** 角色卡可勾选字段（按顺序展示） */
export const PROFILE_CARD_FIELDS = [
    { key: 'description', label: '角色描述' },
    { key: 'personality', label: '性格' },
    { key: 'scenario', label: '场景' },
    { key: 'first_mes', label: '开场白' },
    { key: 'mes_example', label: '对话示例' },
];

/** 可用的真实角色列表 */
export function listRealCharacters() {
    try {
        const chars = getContext()?.characters || [];
        return chars.filter(c => c && c.name).map(c => ({ name: c.name, avatar: c.avatar }));
    } catch {
        return [];
    }
}

/** 按名字找角色完整对象（ctx.characters 里的项） */
export function findCharacterByName(charName) {
    try {
        const chars = getContext()?.characters || [];
        return chars.find(c => c && c.name === charName) || null;
    } catch {
        return null;
    }
}

/** 当前打开的聊天信息 */
export function getCurrentChatInfo() {
    try {
        const ctx = getContext();
        return {
            charName: ctx?.characters?.[ctx.characterId]?.name || '',
            chatFile: ctx?.chatId ?? '',
        };
    } catch {
        return { charName: '', chatFile: '' };
    }
}

/**
 * 读取目标聊天的消息与 chat_metadata（只读，不碰当前聊天状态）。
 * 目标就是当前打开的聊天时直接用内存数据（文件可能尚未落盘）；否则 fetch 聊天文件，用完即丢。
 * @param {string} charName
 * @param {string} chatFile
 * @returns {Promise<{messages:Array, chatMetadata:object}>}
 */
export async function loadChatMessagesForChat(charName, chatFile) {
    const ctx = getContext();
    const current = getCurrentChatInfo();
    if (current.charName === charName && current.chatFile === chatFile && Array.isArray(ctx?.chat)) {
        return {
            messages: externalChatStore.getHydratedCurrentChatMessages(),
            chatMetadata: externalChatStore.getHydratedCurrentChatMetadata(),
        };
    }
    const char = listRealCharacters().find(c => c.name === charName);
    if (!char?.avatar) throw new Error('找不到对应角色，无法读取聊天文件');
    const headers = ctx?.getRequestHeaders?.() || {};
    const response = await fetch('/api/chats/get', {
        method: 'POST',
        headers,
        body: JSON.stringify({ ch_name: char.name, file_name: chatFile, avatar_url: char.avatar }),
        cache: 'no-cache',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data)) throw new Error('聊天文件格式异常');
    const meta = data[0] || null;
    const rawMessages = data.slice(1);
    const rawMetadata = meta?.chat_metadata || {};
    const hydrated = await externalChatStore.hydrateChatData(rawMessages, rawMetadata);
    return { messages: hydrated.messages, chatMetadata: hydrated.chatMetadata };
}

/**
 * 枚举某角色的聊天文件列表（不含 .jsonl 后缀）。
 * @param {string} charName
 * @returns {Promise<Array<{name:string, chatItems:number|undefined, lastMes:any}>>}
 */
export async function fetchChatListForCharacter(charName) {
    const char = listRealCharacters().find(c => c.name === charName);
    if (!char?.avatar) return [];
    const ctx = getContext();
    const headers = ctx?.getRequestHeaders?.() || {};
    const response = await fetch('/api/characters/chats', {
        method: 'POST',
        headers,
        body: JSON.stringify({ avatar_url: char.avatar }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const list = Object.values(data || {})
        .map(x => ({
            name: String(x?.file_name || '').replace(/\.jsonl$/i, ''),
            chatItems: x?.chat_items,
            lastMes: x?.last_mes,
        }))
        .filter(x => x.name);
    // 按最后消息时间从新到旧（复用 ST 的 timestampToMoment，兼容 last_mes 各种历史格式）；当前聊天置顶
    const tv = (x) => {
        if (x == null || x === '') return 0;
        try { const m = timestampToMoment(x); return m && m.isValid() ? m.valueOf() : 0; }
        catch { return 0; }
    };
    list.sort((a, b) => tv(b.lastMes) - tv(a.lastMes));
    const cur = getCurrentChatInfo();
    if (cur.charName === charName && cur.chatFile) {
        const idx = list.findIndex(c => c.name === cur.chatFile);
        if (idx > 0) { const [c] = list.splice(idx, 1); list.unshift(c); }
    }
    return list;
}

/** 角色对象补全：列表里的角色若缺字段，尝试拉一次完整数据 */
async function ensureFullCharacter(character) {
    if (!character) return null;
    const hasProfile = character.description || character.data?.description || character.data?.character_book;
    if (hasProfile) return character;
    try {
        const ctx = getContext();
        const headers = ctx?.getRequestHeaders?.() || {};
        const response = await fetch('/api/characters/get', {
            method: 'POST',
            headers,
            body: JSON.stringify({ avatar_url: character.avatar }),
        });
        if (response.ok) {
            return await response.json();
        }
    } catch (err) {
        warnLog(LOG_TAG, `拉取角色完整数据失败：${character.name}`, err);
    }
    return character;
}

/** 世界书数据（对象或数组）→ 启用条目列表 */
function normalizeBookEntries(bookData) {
    const out = [];
    if (!bookData || typeof bookData !== 'object') return out;
    for (const [key, entry] of Object.entries(bookData)) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.disable === true || entry.enabled === false) continue;
        const content = String(entry.content || '');
        if (!content.trim()) continue;
        const keysRaw = entry.key ?? entry.keys ?? [];
        out.push({
            uid: String(entry.uid ?? key),
            comment: String(entry.comment || entry.name || entry.title || ''),
            keys: Array.isArray(keysRaw) ? keysRaw.map(String) : [String(keysRaw || '')].filter(Boolean),
            content,
            order: Number(entry.order ?? 0),
        });
    }
    return out;
}

/** 内嵌世界书（v2 character_book.entries）→ 启用条目列表 */
function normalizeEmbeddedEntries(entries) {
    const out = [];
    if (!Array.isArray(entries)) return out;
    entries.forEach((entry, index) => {
        if (!entry || typeof entry !== 'object') return;
        if (entry.disable === true || entry.enabled === false) return;
        const content = String(entry.content || '');
        if (!content.trim()) return;
        const keysRaw = entry.keys ?? entry.key ?? [];
        out.push({
            uid: String(entry.uid ?? entry.id ?? `idx_${index}`),
            index,
            comment: String(entry.comment || entry.name || entry.title || ''),
            keys: Array.isArray(keysRaw) ? keysRaw.map(String) : [String(keysRaw || '')].filter(Boolean),
            content,
            order: Number(entry.order ?? 0),
        });
    });
    return out;
}

/**
 * 收集目标角色的「角色资料」可选来源：卡片字段 + 关联世界书条目。
 * 世界书包含：角色绑定主世界书、charLore 附加世界书、角色卡内嵌世界书、目标聊天绑定世界书。
 * @param {string} charName
 * @param {{chatFile?:string, chatMetadata?:object}} [opts]
 * @returns {Promise<{fields:Array, books:Array}>}
 */
export async function loadCharacterProfileSources(charName, { chatFile = '', chatMetadata = null } = {}) {
    let character = findCharacterByName(charName);
    if (!character) throw new Error('找不到对应角色');
    character = await ensureFullCharacter(character);

    // 1. 卡片字段（不自动包含，全部交给勾选面板，默认勾选按字段定义）
    const fields = [];
    for (const def of PROFILE_CARD_FIELDS) {
        const text = String(character?.[def.key] ?? character?.data?.[def.key] ?? '').trim();
        if (!text) continue;
        fields.push({
            key: def.key,
            label: def.label,
            text,
        });
    }

    // 2. 关联世界书
    const books = [];
    const seenBooks = new Set();
    const addBook = async (bookName, role) => {
        const name = String(bookName || '').trim();
        if (!name || seenBooks.has(name)) return;
        seenBooks.add(name);
        try {
            const data = await loadWorldInfo(name);
            const entries = normalizeBookEntries(data);
            if (entries.length) books.push({ bookName: name, role, entries, isEmbedded: false });
        } catch (err) {
            warnLog(LOG_TAG, `加载世界书失败：${name}`, err);
        }
    };

    const primary = character?.data?.extensions?.world || character?.extensions?.world;
    if (primary) await addBook(primary, '角色世界书');

    // charLore 附加世界书：按角色名或头像文件名匹配
    const avatarBase = String(character?.avatar || '').replace(/\.[^.]+$/, '');
    const charLoreList = Array.isArray(world_info?.charLore) ? world_info.charLore : [];
    const lore = charLoreList.find(x => x && (x.name === character.name || (avatarBase && x.name === avatarBase)));
    if (lore && Array.isArray(lore.extraBooks)) {
        for (const extra of lore.extraBooks) await addBook(extra, '附加世界书');
    }

    // 角色卡内嵌世界书
    const embeddedRaw = character?.data?.character_book?.entries ?? character?.character_book?.entries;
    const embeddedEntries = normalizeEmbeddedEntries(embeddedRaw);
    if (embeddedEntries.length) {
        books.push({ bookName: '__embedded__', role: '内嵌世界书', entries: embeddedEntries, isEmbedded: true });
    }

    // 目标聊天绑定世界书
    if (chatFile) {
        let meta = chatMetadata;
        if (!meta) {
            try {
                meta = (await loadChatMessagesForChat(charName, chatFile)).chatMetadata;
            } catch (err) {
                warnLog(LOG_TAG, `读取聊天世界书失败：${charName} / ${chatFile}`, err);
            }
        }
        const chatBook = meta?.[METADATA_KEY];
        const chatBookName = typeof chatBook === 'string' ? chatBook : (chatBook?.name || '');
        if (chatBookName) await addBook(chatBookName, '聊天世界书');
    }

    debugLog(LOG_TAG, `角色资料来源：${charName} 字段 ${fields.length} 个，世界书 ${books.length} 本`);
    return { fields, books };
}

/**
 * 按选中的条目拼出角色资料文本；缺失的条目跳过。
 * items: [{ t:'field', key } | { t:'book', book, uid } | { t:'embedded', uid, index? }]
 * @param {{charName:string, chatFile?:string, items:Array}} pick
 * @returns {Promise<string>}
 */
export async function buildCharProfileText(pick) {
    const { charName, chatFile = '', items = [] } = pick || {};
    if (!charName || !Array.isArray(items) || items.length === 0) return '';
    const sources = await loadCharacterProfileSources(charName, { chatFile });
    const parts = [];
    for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        if (item.t === 'field') {
            const field = sources.fields.find(f => f.key === item.key);
            if (field?.text) parts.push(field.text);
            continue;
        }
        if (item.t === 'book' || item.t === 'embedded') {
            const bookName = item.t === 'embedded' ? '__embedded__' : String(item.book || '');
            const book = sources.books.find(b => b.bookName === bookName);
            if (!book) continue;
            let entry = book.entries.find(e => String(e.uid) === String(item.uid));
            if (!entry && item.t === 'embedded' && Number.isFinite(Number(item.index))) {
                entry = book.entries.find(e => e.index === Number(item.index));
            }
            if (!entry?.content) continue;
            parts.push(entry.content);
        }
    }
    if (parts.length === 0) return '';
    return parts.join('\n\n');
}

/**
 * 把一条外部引用选择物化为待注入文本（供 references.prefetchGenRefs 调用）。
 * @param {{kind:string, charName:string, chatFile?:string, items?:Array}} pick
 * @returns {Promise<string>}
 */
export async function materializeExternalRef(pick) {
    if (!pick || !pick.kind) return '';
    if (pick.kind === 'moduleData') {
        const { messages, chatMetadata } = await loadChatMessagesForChat(pick.charName, pick.chatFile);
        return generateModuleDataBodyFromChat(messages, chatMetadata, {
            charName: pick.charName,
            chatFile: pick.chatFile,
        });
    }
    if (pick.kind === 'charProfile') {
        return await buildCharProfileText(pick);
    }
    return '';
}
