// chatModuleEntryStore.js
// 聊天级模块内容条目存储（F 二期「聊天级模块条目」功能）。
//
// 定位：玩家在 module-editor 角色覆盖面板（聊天级）维护的模块内容条目，
// 每条 { id, name, content, messageIndex }，随聊天文件走（chat_metadata.ccore）。
// 与 floorModuleStore 的区别：
//   - floorModuleStore：chat[floor].extra.ccore.generators（逐楼层生成结果）
//   - 本模块：chat_metadata.ccore.chatModuleEntries（聊天级共享，条目独立于消息生命周期）
// 楼层号(messageIndex)只是锚点：消息删/切 swipe 与条目无关；支持负数（-1/更前=起始状态）。
//
// 数据源：moduleDataSources 的 chatMetaSource 读这里（正文 > floor > 条目，三源合并）。
// 变更后 dispatch CHAT_MODULE_ENTRIES_UPDATED_EVENT，eventHandler 统一刷新模块缓存。

import * as chatFileBridge from '../shared/chatFileBridge.js';
import { debugLog } from '../utils/logger.js';
import { resolveModuleChangeAffect } from './pipeline/resolveModuleChangeAffect.js';
import { incrementalModulesChanged } from './pipeline/incrementalModuleCompare.js';
import { getCurrentCharBooks } from '../utils/worldBookUtils.js';
import { CONTINUITY_CORE_IDENTIFIER } from '../singleton/configManager.js';

/** chat_metadata.ccore 内的存储 key */
export const CHAT_MODULE_ENTRIES_KEY = 'chatModuleEntries';

/** 事件名：聊天级模块条目变更 */
export const CHAT_MODULE_ENTRIES_UPDATED_EVENT = 'ccore-chat-module-entries-updated';

/** 默认配置（无数据时返回，不写入存储） */
function defaultConfig() {
    return { enabled: true, entries: [] };
}

/** 读取完整配置（enabled + entries），缺省/损坏时给默认值 */
export function getChatModuleEntryConfig() {
    const cfg = chatFileBridge.get(CHAT_MODULE_ENTRIES_KEY);
    if (!cfg || typeof cfg !== 'object') return defaultConfig();
    const entries = Array.isArray(cfg.entries)
        ? cfg.entries.filter(e => e && typeof e === 'object')
        : [];
    return { enabled: cfg.enabled !== false, entries };
}

/** 读取条目数组（浅拷贝，勿直接改对象） */
export function getChatModuleEntries() {
    return getChatModuleEntryConfig().entries;
}

/**
 * 持久化 + 通知缓存刷新。
 * @param {object} cfg
 * @param {{ floor:number, affect:'single'|'suffix'|'full' }} info
 *   floor：影响的最小楼层（负数=起始态条目）
 *   affect：single=只该层；suffix=该层到末尾；full=全量（整体/清空）
 */
function persist(cfg, info) {
    chatFileBridge.set(CHAT_MODULE_ENTRIES_KEY, cfg);
    try {
        window.dispatchEvent(new CustomEvent(CHAT_MODULE_ENTRIES_UPDATED_EVENT, {
            detail: info || { floor: undefined, affect: 'full' },
        }));
    } catch (e) {
        // 事件派发失败不影响存储
    }
}

let idCounter = 0;
/** 生成稳定 id（同会话内递增，跨会话含时间戳） */
function nextId() {
    idCounter++;
    return `${Date.now()}_${idCounter}`;
}

/** 规范化楼层号（支持负数；无效回退 0） */
function normalizeMessageIndex(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
}

/**
 * 新增一条聊天级模块条目。
 * @param {{ name?:string, content?:string, messageIndex?:number }} data
 * @returns {object} 新建的条目（含 id/createdAt/updatedAt）
 */
export function addChatModuleEntry({ name = '', content = '', messageIndex = 0, enabled = true } = {}) {
    const cfg = getChatModuleEntryConfig();
    const now = Date.now();
    const entry = {
        id: nextId(),
        name: String(name ?? ''),
        content: String(content ?? ''),
        messageIndex: normalizeMessageIndex(messageIndex),
        enabled: enabled !== false,
        createdAt: now,
        updatedAt: now,
    };
    cfg.entries.push(entry);
    const affectInfo = resolveModuleChangeAffect(entry.content);
    persist(cfg, {
        floor: entry.messageIndex,
        affect: affectInfo.affect,
        inline: affectInfo.inline,
    });
    debugLog(`[chatModuleEntryStore] 新增条目 ${entry.id} @${entry.messageIndex} (${entry.name}) enabled=${entry.enabled} affect=${affectInfo.affect} inline=${affectInfo.inline}`);
    return entry;
}

/**
 * 更新一条聊天级模块条目（字段级 patch）。
 * @param {string} id
 * @param {{ name?:string, content?:string, messageIndex?:number, enabled?:boolean }} patch
 * @returns {object|null} 更新后的条目；不存在返回 null
 */
export function updateChatModuleEntry(id, patch = {}) {
    const cfg = getChatModuleEntryConfig();
    const entry = cfg.entries.find(e => e.id === id);
    if (!entry) return null;
    const oldFloor = entry.messageIndex;
    const oldContent = entry.content;
    const oldEnabled = entry.enabled;

    if (typeof patch.name === 'string') entry.name = patch.name;
    if (typeof patch.content === 'string') entry.content = patch.content;
    if (patch.messageIndex !== undefined) entry.messageIndex = normalizeMessageIndex(patch.messageIndex);
    if (typeof patch.enabled === 'boolean') entry.enabled = patch.enabled;
    entry.updatedAt = Date.now();

    // ⚠️ 渲染相关字段无变化（仅改名称等）→ 不触发任何重渲染（affect:'none'）
    const contentChanged = entry.content !== oldContent;
    const floorChanged = entry.messageIndex !== oldFloor;
    const enabledChanged = entry.enabled !== oldEnabled;
    if (!contentChanged && !floorChanged && !enabledChanged) {
        debugLog(`[chatModuleEntryStore] 更新条目 ${entry.id}（仅非渲染字段变化，跳过刷新）`);
        return entry;
    }

    const floor = Math.min(oldFloor, entry.messageIndex);

    // ⚠️ 开关（enabled）变化 = 该条内容「出现/消失」，语义等价于新增/删除该条 →
    // 影响范围按「该条内容的影响范围」判断（suffix + inline），不能用 incrementalModulesChanged
    //（那只对比 content 文本，开关不改变文本会误判为 single）。
    if (enabledChanged) {
        const affectInfo = resolveModuleChangeAffect(entry.content);
        persist(cfg, {
            floor,
            affect: affectInfo.affect,
            inline: affectInfo.inline,
        });
        debugLog(`[chatModuleEntryStore] 开关条目 ${entry.id} → ${entry.enabled} affect=${affectInfo.affect} inline=${affectInfo.inline}`);
        return entry;
    }

    // ⚠️ 增量模块文本未变化（只改了非增量模块 / name 等）→ 不触发跨层刷新。
    // 复用原有 _incrementalModulesChanged 逻辑（incrementalModuleCompare.js）。
    if (!incrementalModulesChanged(oldContent, entry.content)) {
        // 增量模块文本没变：即使楼层变了，也只刷该层（不跨层累积影响）
        persist(cfg, {
            floor,
            affect: 'single',
            inline: false,
        });
        debugLog(`[chatModuleEntryStore] 更新条目 ${entry.id}（增量模块文本未变，只刷该层）`);
        return entry;
    }

    // 增量模块文本变了 → 影响后续楼层；是否影响正文内由 outputPosition 决定
    const affectInfo = resolveModuleChangeAffect(entry.content);
    persist(cfg, {
        floor,
        affect: affectInfo.affect,
        inline: affectInfo.inline,
    });
    debugLog(`[chatModuleEntryStore] 更新条目 ${entry.id} @${entry.messageIndex} (${entry.name}) enabled=${entry.enabled} affect=${affectInfo.affect} inline=${affectInfo.inline}`);
    return entry;
}

/**
 * 开关单条聊天级模块条目（与世界书条目 disable 语义对齐）。
 * @param {string} id
 * @param {boolean} enabled
 * @returns {boolean} 是否更新成功；条目不存在返回 false
 */
export function setChatModuleEntryEnabled(id, enabled) {
    return !!updateChatModuleEntry(id, { enabled: !!enabled });
}

/**
 * 删除一条聊天级模块条目。
 * @param {string} id
 * @returns {boolean} 是否删除成功
 */
export function deleteChatModuleEntry(id) {
    const cfg = getChatModuleEntryConfig();
    const target = cfg.entries.find(e => e.id === id);
    const before = cfg.entries.length;
    cfg.entries = cfg.entries.filter(e => e.id !== id);
    if (cfg.entries.length === before) return false;
    const affectInfo = target ? resolveModuleChangeAffect(target.content) : { affect: 'full', inline: false };
    persist(cfg, {
        floor: target?.messageIndex,
        affect: affectInfo.affect,
        inline: affectInfo.inline,
    });
    debugLog(`[chatModuleEntryStore] 删除条目 ${id}`);
    return true;
}

/**
 * 清空全部聊天级模块条目。
 * @returns {boolean}
 */
export function clearChatModuleEntries() {
    const oldCfg = getChatModuleEntryConfig();
    if (oldCfg.entries.length === 0) return false;
    const cfg = getChatModuleEntryConfig();
    cfg.entries = [];
    const info = computeChatEntriesChangeInfo(oldCfg, cfg);
    persist(cfg, info);
    debugLog('[chatModuleEntryStore] 清空全部条目');
    return true;
}

/**
 * 开关聊天级模块条目（整体启用/停用）。
 * @param {boolean} enabled
 * @returns {boolean} 新状态
 */
export function setChatModuleEntriesEnabled(enabled) {
    const oldCfg = getChatModuleEntryConfig();
    const cfg = getChatModuleEntryConfig();
    cfg.enabled = !!enabled;
    // 总开关变化 = 全部已启用条目出现/消失：按旧→新配置精确计算受影响锚定楼层与刷新范围
    const info = computeChatEntriesChangeInfo(oldCfg, cfg);
    persist(cfg, info);
    debugLog(`[chatModuleEntryStore] 条目开关 → ${cfg.enabled} floors=${info.floors.join(',')} affect=${info.affect} inline=${info.inline}`);
    return cfg.enabled;
}

/**
 * 通知缓存刷新（供外部批量写后调用，避免每次 persist 触发事件）。
 * 直接调用 chatFileBridge 修改后用它收口。
 * @param {{ floor?: number, affect?: 'single'|'suffix'|'full'|'none', inline?: boolean, floors?: number[], dirtyFloor?: number|null }} [detail]
 */
export function notifyChatModuleEntriesUpdated(detail = {}) {
    try {
        window.dispatchEvent(new CustomEvent(CHAT_MODULE_ENTRIES_UPDATED_EVENT, { detail: detail || {} }));
    } catch (e) {
        // ignore
    }
}

/**
 * 用给定配置整体覆写聊天级模块条目（不逐条触发事件）。供绑定页草稿保存使用：
 * save=false 时只写内存，调用方稍后在末尾统一 chatFileBridge.save() 一次。
 * @param {{ enabled?: boolean, entries?: Array }} cfg
 * @param {{ save?: boolean }} [opts]
 * @returns {{ enabled: boolean, entries: Array }}
 */
export function writeChatModuleEntriesConfig(cfg, { save = true } = {}) {
    const normalized = {
        enabled: cfg?.enabled !== false,
        entries: Array.isArray(cfg?.entries) ? cfg.entries.filter(e => e && typeof e === 'object') : [],
    };
    chatFileBridge.set(CHAT_MODULE_ENTRIES_KEY, normalized, { save });
    return normalized;
}

/** 归一化条目锚定楼层：负数起始态统一归到 0 层缓存桶 */
function entryBucketFloor(messageIndex) {
    const n = Number(messageIndex);
    if (!Number.isFinite(n)) return 0;
    return n < 0 ? 0 : n;
}

/** 条目是否参与模块提取（总开关/条开关/空内容都不参与） */
function isActiveChatEntry(cfg, entry) {
    return !!entry
        && cfg?.enabled !== false
        && entry.enabled !== false
        && typeof entry.content === 'string'
        && entry.content.trim() !== '';
}

/**
 * 构建每个楼层桶的条目贡献签名（floor → string[]），用于判断某层 chatMeta 缓存是否需要失效。
 * 顺序与 chatMetaSource 一致：层 0 = 负数条目按 messageIndex 升序 + 锚定 0 的非负条目按配置顺序；正楼层 = 锚定该层条目按配置顺序。
 * 名称/updatedAt 不参与（不进入提取结果）。
 */
function buildChatEntryFloorBuckets(cfg) {
    const buckets = new Map();
    if (!cfg || cfg.enabled === false) return buckets;
    const entries = Array.isArray(cfg.entries) ? cfg.entries : [];
    for (const entry of entries) {
        if (!entry || entry.enabled === false) continue;
        const content = entry.content;
        if (typeof content !== 'string' || content.trim() === '') continue;
        const rawIndex = Number(entry.messageIndex);
        const messageIndex = Number.isFinite(rawIndex) ? rawIndex : 0;
        const floor = messageIndex < 0 ? 0 : messageIndex;
        if (!buckets.has(floor)) buckets.set(floor, { negatives: [], normals: [] });
        const bucket = buckets.get(floor);
        const signature = `${entry.id}|${messageIndex}|${content}`;
        if (messageIndex < 0) bucket.negatives.push({ messageIndex, signature });
        else bucket.normals.push({ signature });
    }
    const result = new Map();
    for (const [floor, bucket] of buckets) {
        bucket.negatives.sort((a, b) => a.messageIndex - b.messageIndex);
        result.set(floor, [
            ...bucket.negatives.map(x => x.signature),
            ...bucket.normals.map(x => x.signature),
        ]);
    }
    return result;
}

/**
 * 计算聊天级条目配置 old→new 的变更影响（精确到锚定楼层）。
 * @param {{enabled?:boolean, entries?:Array}} oldCfg
 * @param {{enabled?:boolean, entries?:Array}} newCfg
 * @returns {{ floors:number[], dirtyFloor:number|null, affect:'none'|'single'|'suffix', floor:number|undefined, inline:boolean }}
 */
export function computeChatEntriesChangeInfo(oldCfg, newCfg) {
    const oldBuckets = buildChatEntryFloorBuckets(oldCfg);
    const newBuckets = buildChatEntryFloorBuckets(newCfg);
    const floors = [];
    for (const f of new Set([...oldBuckets.keys(), ...newBuckets.keys()])) {
        const a = oldBuckets.get(f) || [];
        const b = newBuckets.get(f) || [];
        if (a.length !== b.length || a.some((sig, i) => sig !== b[i])) floors.push(f);
    }
    if (floors.length === 0) {
        return { floors: [], dirtyFloor: null, affect: 'none', floor: undefined, inline: false };
    }
    floors.sort((a, b) => a - b);

    // 逐条判定是否含增量影响（与旧 store 语义一致）：决定 suffix / inline
    let hasIncremental = false;
    let hasInline = false;
    const markContentEffect = (content) => {
        const info = resolveModuleChangeAffect(content);
        if (info.affect === 'suffix') hasIncremental = true;
        if (info.inline) hasInline = true;
    };
    const oldMap = new Map((oldCfg?.entries || []).map(e => [e?.id, e]));
    const newMap = new Map((newCfg?.entries || []).map(e => [e?.id, e]));
    for (const id of new Set([...oldMap.keys(), ...newMap.keys()])) {
        const oe = oldMap.get(id);
        const ne = newMap.get(id);
        const oActive = isActiveChatEntry(oldCfg, oe);
        const nActive = isActiveChatEntry(newCfg, ne);
        if (!oActive && !nActive) continue;
        if (nActive && !oActive) { markContentEffect(ne.content); continue; }
        if (oActive && !nActive) { markContentEffect(oe.content); continue; }
        // 两侧都参与提取
        const oldContent = oe.content;
        const newContent = ne.content;
        if (oldContent !== newContent) {
            // 增量模块文本真的变了才判 suffix（只改非增量模块 → single）
            if (incrementalModulesChanged(oldContent, newContent)) markContentEffect(newContent);
        } else if (entryBucketFloor(oe.messageIndex) !== entryBucketFloor(ne.messageIndex)
            || Number(oe.messageIndex) !== Number(ne.messageIndex)) {
            // 仅移动楼层：含增量模块则影响后续楼层
            const info = resolveModuleChangeAffect(newContent);
            if (info.affect === 'suffix') {
                hasIncremental = true;
                if (info.inline) hasInline = true;
            }
        }
    }
    const minFloor = floors[0];
    return {
        floors,
        dirtyFloor: minFloor,
        affect: hasIncremental ? 'suffix' : 'single',
        floor: minFloor,
        inline: hasIncremental && hasInline,
    };
}

/**
 * 整体配置 old→new 变更后派发一次精确刷新事件（只失效受影响锚定楼层的 chatMeta 缓存）。
 * 无实际提取贡献变化（如只改名称）时返回 affect:'none'，不派发事件。
 * @returns {ReturnType<typeof computeChatEntriesChangeInfo>}
 */
export function notifyChatModuleEntriesChange(oldCfg, newCfg) {
    const info = computeChatEntriesChangeInfo(oldCfg, newCfg);
    if (info.affect === 'none') return info;
    notifyChatModuleEntriesUpdated(info);
    return info;
}

/**
 * 收集当前角色世界书中的模块内容条目（只读，不写入）。
 * 直接读当前角色世界书（不再依赖常驻缓存）：由用户主动操作触发，可以异步等读盘。
 * @returns {Promise<Array<{ name: string, content: string, messageIndex: number }>>}
 */
export async function collectWorldBookModuleEntries() {
    const booksData = await getCurrentCharBooks();
    const entries = [];
    for (const book of Array.isArray(booksData) ? booksData : []) {
        if (!book?.entries || typeof book.entries !== 'object') continue;
        entries.push(...Object.values(book.entries)
            .filter(entry => entry.comment && entry.comment.includes(CONTINUITY_CORE_IDENTIFIER)));
    }
    const result = [];
    for (const entry of entries) {
        if (!entry?.content || typeof entry.content !== 'string' || !entry.content.trim()) continue;
        result.push({
            name: entry.comment || `worldbook_${result.length}`,
            content: entry.content.trim(),
            messageIndex: -1, // 起始态（与旧世界书 messageIndex=-1 对齐）
        });
    }
    return result;
}

/**
 * 搬迁世界书模块内容到聊天级条目（2026-08-19 用户决策）。
 * 背景：世界书中的模块内容不再参与 extract 累积链（见 moduleExtractor 注释）——
 * 世界书条目变更事件不带具体楼层，无法精确做 occurrence 缓存失效。
 * 本函数：直接读取当前角色世界书，挑出「模块内容条目」（comment 含 ccore 的条目），
 * **一条世界书条目对应一个聊天级条目**
 * （整体 content 复制，messageIndex=-1 起始态，name=条目 comment）。
 * 保留条目内多模块结构（聊天级条目 content 支持多行多块，与 floor 同格式）。
 * 世界书条目本身保留原样（复制不移动）。
 * ⚠️ 每次调用会重复复制（不查重）——调用前提示用户；可考虑后续加「已搬迁」标记。
 * @returns {number} 搬迁的条目数
 */
export async function migrateWorldBookModulesToChatEntries() {
    const list = await collectWorldBookModuleEntries();
    for (const item of list) {
        addChatModuleEntry(item);
    }
    debugLog(`[chatModuleEntryStore] 世界书模块内容搬迁到聊天级条目完成，共复制 ${list.length} 条`);
    return list.length;
}
