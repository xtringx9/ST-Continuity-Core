// moduleDataSources.js
// 模块数据源抽象层（Tier 1 数据源接缝 + F 一期混合源）。
//
// 管线的 normalize 及以下阶段对数据源无知：只消费 { raw, messageIndex, ... } 对象。
// 本模块只负责「从哪里拿 raw 模块文本」这一件事。
//
// 数据源：
//   - chatText：扫 chat[].mes 文本 + 世界书条目（同步模式；正文内模块也在此）
//   - asyncChat：读 floor generators['modules'] 当前激活版本（异步模式；正文后模块）
//
// 源集合固定为 [chatText, asyncChat, chatMeta]（asyncChat 与 async 开关解耦，见 getActiveSourceNames）。
// 源头判断（符合「判断放源头、下游不散落」约定）：getActiveSources() 单点路由。

import { chat } from '../../../../../../../script.js';
import { extractModulesFromChat, parseNestedModules } from '../moduleExtractor.js';
// import configManager from '../../singleton/configManager.js'; // 已停用：asyncChat 恒激活后本文件无使用点
import { readFloorModules } from '../floorModuleStore.js';
import { getChatModuleEntryConfig, getChatModuleEntries, CHAT_MODULE_ENTRIES_KEY } from '../chatModuleEntryStore.js';
import { FLOOR_NS } from '../../shared/floorBridge.js';
import { debugLog } from '../../utils/logger.js';

/** 源注册表 */
const sources = new Map();

/**
 * 注册一个数据源实现。
 * @param {string} name 源名（'chatText' | 'asyncChat'）
 * @param {{ getRawModules: (opts:{start:number,end:number|null,filters:Array|null}) => Array }} impl
 */
export function registerModuleDataSource(name, impl) {
    sources.set(name, impl);
}

/**
 * 当前激活的数据源数组（源头判断单点）。
 * 恒为 [chatText, asyncChat, chatMeta]（asyncChat 与 asyncModule.enabled 解耦，关掉异步仍读 floor）。
 * 聊天级模块条目（chatMeta）同步/异步都启用——它是聊天级事实，与 async 无关。
 * 顺序：chatText > asyncChat > chatMeta（同层冲突并存，排序靠注册顺序，见 HANDOFF-F2-CHAT-MODULE-ENTRIES）。
 * @returns {string[]}
 */
export function getActiveSourceNames() {
    // const asyncCfg = configManager.getModuleDomainConfig().asyncModule;
    const names = ['chatText'];
    // if (asyncCfg?.enabled && sources.has('asyncChat')) { // 原判定：受异步总开关控制，已停用
    if (sources.has('asyncChat')) {
        names.push('asyncChat');
    }
    if (sources.has('chatMeta')) {
        names.push('chatMeta');
    }
    return names;
}

/**
 * 取当前激活源实现数组。
 * @returns {Array<{name:string, impl:object}>}
 */
export function getActiveSources() {
    return getActiveSourceNames().map(name => ({ name, impl: sources.get(name) }));
}

/** @deprecated 用 getActiveSources()（多源合并） */
export function getActiveSource() {
    return sources.get(getActiveSourceNames()[0]);
}

/** @deprecated 用 getActiveSourceNames()（多源合并） */
export function getActiveSourceName() {
    return getActiveSourceNames()[0];
}

// ============================================================
// chatTextSource：复用 extractModulesFromChat（行为保持）
// ============================================================
// 注：extractModulesFromChat 内部同时处理 chat 文本 + 世界书条目（moduleIndex=-1）。
// 同步/异步都启用本源：正文内模块始终从正文扫（免费），异步时 floor 只补充正文后模块。
registerModuleDataSource('chatText', {
    /**
     * @param {{start:number, end:number|null, filters:Array|null}} opts
     * @returns {Array<{raw,messageIndex,...}>}
     */
    getRawModules({ start, end, filters }) {
        return extractModulesFromChat(start, end, filters);
    },
});

/** 根据 filters 构造模块名匹配函数（含兼容名；filters 为空/为 null 时不过滤） */
function buildModuleNameMatcher(filters) {
    const filterNames = new Set();
    if (Array.isArray(filters)) {
        for (const f of filters) {
            if (f?.name) filterNames.add(f.name);
            if (Array.isArray(f?.compatibleModuleNames)) {
                for (const cn of f.compatibleModuleNames) filterNames.add(cn);
            }
        }
    }
    return (moduleName) => {
        if (filters === null || filters === undefined || filterNames.size === 0) return true;
        return filterNames.has(moduleName);
    };
}

/**
 * 逐楼层提取 floor 模块块（正文后模块）。
 * @param {Array} messages 消息数组
 * @param {(message:object, index:number)=>string} readRawText 读取某楼层模块原文
 * @param {{start:number, end:number|null, filters:Array|null}} opts
 * @returns {Array<{raw, messageIndex, source, isUserMessage, speakerName}>}
 */
function extractFloorBlocksFromMessages(messages, readRawText, { start, end, filters }) {
    const extracted = [];
    if (!messages || !Array.isArray(messages) || messages.length === 0) return extracted;

    const effectiveStartIndex = Math.max(0, start);
    const effectiveEndIndex = (end !== null && end !== undefined) ? Math.min(end, messages.length - 1) : messages.length - 1;
    const matchesFilter = buildModuleNameMatcher(filters);

    for (let index = effectiveStartIndex; index <= effectiveEndIndex; index++) {
        const message = messages[index];
        if (!message) continue;
        const rawText = readRawText(message, index);
        if (!rawText || rawText.trim() === '') continue;

        const isUserMessage = message.is_user || message.role === 'user';
        const speakerName = message.name || (isUserMessage ? 'user' : 'assistant');

        // 跨行解析：整段文本交给 parseNestedModules（修复换行被误判为模块结束，且保留嵌套）
        const blocks = parseRawTextIntoModules(rawText, matchesFilter);
        for (const block of blocks) {
            const trimmed = block.raw;
            extracted.push({
                raw: trimmed,
                messageIndex: index,
                isUserMessage,
                speakerName,
                timestamp: new Date().toISOString(),
                source: 'floor',
                nestedInfo: {
                    level: block.level ?? 0,
                    isNested: block.isNested ?? false,
                    isContainer: block.isContainer ?? false,
                    parentModule: block.parentModule ?? null,
                    childrenCount: block.childrenModules?.length ?? 0,
                    childrenModules: block.childrenModules || [],
                    nestedVariables: block.nestedVariables || [],
                },
            });
        }
    }

    debugLog(`[asyncChatSource] 提取到 ${extracted.length} 个 floor 模块块（楼层 ${effectiveStartIndex}-${effectiveEndIndex}）`);
    return extracted;
}

// ============================================================
// asyncChatSource：读 floor 的正文后模块 raw（F 一期 + 二期多版本）
// ============================================================
// 数据落点见 floorModuleStore：chat[floor].ccore.generators['modules'][outerSwipe][activeInnerSwipe]（顶层独立键）。
// readFloorModules 自动读当前激活版本。产出与 chatText 同构（{raw, messageIndex, ...}），供 runModulePipeline 合并。
registerModuleDataSource('asyncChat', {
    /**
     * 遍历 [start, end] 楼层，读当前 swipe 的 floor 模块 raw，按 \n 拆成 raw 块。
     * @param {{start:number, end:number|null}} opts
     * @returns {Array<{raw, messageIndex, source, isUserMessage, speakerName}>}
     */
    getRawModules({ start, end, filters }) {
        return extractFloorBlocksFromMessages(
            chat,
            (message, index) => readFloorModules(index, message?.swipe_id ?? 0),
            { start, end, filters },
        );
    },
});

/**
 * 把整段模块文本解析为模块数组（修复：换行不再视为模块结束，且保留嵌套子模块）。
 *
 * 旧实现用 rawText.split('\n') 按行拆分，每行当一个模块——一旦某 [模块|...] 内部含换行
 * （AI 生成多行变量值很常见），就会被劈成多行、后继行不再是 [..| 开头而被丢弃。
 * 现改为复用与 chatText 同源的 parseNestedModules（逐字符 [ ] 配对，天然支持跨行模块），
 * 返回 parseNestedModules 解析出的全部模块（含嵌套子模块），与 extractModulesFromChat
 * 行为完全对齐（其 modules.forEach 同样不区分 parent，逐条 push）。
 *
 * ⚠️ floor/chatMeta 文本也可能含嵌套（如 [外层|var:值[内层|...]），不可只取 parent===null，
 * 否则会丢失嵌套子模块（与之前 split('\n') 一样的 bug，只是换了个丢法）。
 *
 * @param {string} rawText 整段模块文本（多个 [模块|...] 可能用换行拼接，单个模块内可能含换行/嵌套）
 * @param {(moduleName:string)=>boolean} matchesFilter 模块名过滤回调（null/filters 为空时返回 true）
 * @returns {Array<{raw:string, moduleName:string}>}
 */
function parseRawTextIntoModules(rawText, matchesFilter) {
    const parsed = parseNestedModules(rawText);
    const out = [];
    for (const m of parsed) {
        const moduleName = m.moduleName;
        if (matchesFilter && !matchesFilter(moduleName)) continue;
        // 透传嵌套关系：hasNested 判定（嵌套替换）与 normalize 的「嵌套变量跳过清洗」都依赖它，
        // 丢弃会让存储源提取的嵌套模块退化成普通模块。
        out.push({
            raw: m.raw,
            moduleName,
            level: m.level,
            isNested: m.isNested,
            isContainer: m.isContainer,
            parentModule: m.parent ? m.parent.moduleName : null,
            childrenModules: (m.children || []).map(c => c.moduleName),
            nestedVariables: m.nestedVariables || [],
        });
    }
    return out;
}

// ============================================================
// chatMetaSource：读聊天级模块内容条目（F 二期，第三数据源）
// ============================================================
// 数据落点：chat_metadata.ccore.chatModuleEntries（chatModuleEntryStore）。
// 语义（用户拍板）：
//   - 条目楼层号(messageIndex)只是锚点；消息删/切 swipe 与条目无关。
//   - messageIndex >= 0：锚定楼层，随 [start,end] 过滤（与正文/floor 同层并存）。
//   - messageIndex < 0（-1/更前）：起始状态（第 0 层之前），不受 range 过滤，始终参与。
//   - 顺序：chatText > asyncChat > chatMeta（本源最后注册，getActiveSources 按序合并）。
// 产出与 chatText/asyncChat 同构，供 runModulePipeline 合并 + deduplicateModules 去重。
/**
 * 按 [start, end] + filters 提取聊天级条目模块块（当前聊天源与外来聊天提取共用）。
 * @param {Array} entries 聊天级条目数组
 * @param {{start:number, end:number|null, filters:Array|null}} opts
 * @returns {Array<{raw, messageIndex, source, isUserMessage, speakerName}>}
 */
function extractChatMetaBlocks(entries, { start, end, filters }) {
    const extracted = [];
    if (!Array.isArray(entries) || entries.length === 0) return extracted;

    const matchesFilter = buildModuleNameMatcher(filters);

    const effStart = start ?? 0;
    // ⚠️ 负数条目（起始态）只在 start===0 时并入（合并到楼层 0 最前，按 messageIndex 从小到大）。
    // start>0 时不带负数条目（用户决策 2026-08-19：模块数据放正确楼层号，不需要负数随行）。
    // 与 occurrence 缓存配合：负数只在楼层 0 缓存一份 → 负数变更只需失效第 0 层。
    const includeStartState = effStart === 0;
    // 收集负数条目（start=0 时），按楼层从小到大
    const startStateEntries = [];
    for (const entry of entries) {
        if (entry?.enabled === false) continue;
        const messageIndex = Number(entry.messageIndex);
        if (messageIndex < 0) startStateEntries.push(entry);
    }
    startStateEntries.sort((a, b) => Number(a.messageIndex) - Number(b.messageIndex));

    const pendingEntries = includeStartState ? startStateEntries : [];
    // 非负条目按 [start,end] 过滤（start>0 时也正常过滤）
    for (const entry of entries) {
        if (entry?.enabled === false) continue;
        const messageIndex = Number(entry.messageIndex);
        if (messageIndex < 0) continue;
        if (messageIndex < effStart) continue;
        if (end !== null && end !== undefined && messageIndex > end) continue;
        pendingEntries.push(entry);
    }

    for (const entry of pendingEntries) {
        const rawText = entry?.content;
        if (!rawText || typeof rawText !== 'string' || rawText.trim() === '') continue;

        const messageIndex = Number(entry.messageIndex);

        // 跨行解析：整段文本交给 parseNestedModules（与 asyncChatSource 一致，修复换行被误判，且保留嵌套）
        const blocks = parseRawTextIntoModules(rawText, matchesFilter);
        for (const block of blocks) {
            const trimmed = block.raw;
            extracted.push({
                raw: trimmed,
                messageIndex,
                isUserMessage: false,
                speakerName: 'chatmeta',
                timestamp: new Date().toISOString(),
                source: 'chatmeta',
                nestedInfo: {
                    level: block.level ?? 0,
                    isNested: block.isNested ?? false,
                    isContainer: block.isContainer ?? false,
                    parentModule: block.parentModule ?? null,
                    childrenCount: block.childrenModules?.length ?? 0,
                    childrenModules: block.childrenModules || [],
                    nestedVariables: block.nestedVariables || [],
                },
            });
        }
    }

    debugLog(`[chatMetaSource] 提取到 ${extracted.length} 个聊天级条目模块块`);
    return extracted;
}

registerModuleDataSource('chatMeta', {
    /**
     * @param {{start:number, end:number|null, filters:Array|null}} opts
     * @returns {Array<{raw, messageIndex, source, isUserMessage, speakerName}>}
     */
    getRawModules({ start, end, filters }) {
        // 整体开关：enabled === false 时整个聊天级条目源停用（与 entry.enabled 独立）
        if (getChatModuleEntryConfig().enabled === false) return [];
        const entries = getChatModuleEntries();
        if (!Array.isArray(entries) || entries.length === 0) return [];
        return extractChatMetaBlocks(entries, { start, end, filters });
    },
});

// ============================================================
// 外来聊天文件提取（只读传入的消息数组 + chat_metadata，不碰全局 chat / 缓存）
// ============================================================

/**
 * 从消息对象读取楼层模块原文（与 floorModuleStore.readFloorModules 同结构，但不走全局 chat）。
 * 兼容历史落点 extra.ccore。
 * @param {object} message 消息对象
 * @returns {string}
 */
function readFloorModulesFromMessage(message) {
    const generators = message?.ccore?.generators ?? message?.extra?.ccore?.generators;
    const modules = generators?.modules;
    if (!modules || typeof modules !== 'object') return '';
    const outerKey = String(message?.swipe_id ?? 0);
    const node = modules[outerKey];
    if (!node || typeof node !== 'object' || !node.swipes || typeof node.swipes !== 'object') return '';
    let inner = node.swipe_id;
    if (inner === undefined || inner === null || !Object.prototype.hasOwnProperty.call(node.swipes, String(inner))) {
        const ids = Object.keys(node.swipes).map(Number).filter(Number.isFinite);
        inner = ids.length ? Math.max(...ids) : 0;
    }
    return node.swipes[String(inner)] || '';
}

/**
 * 从「外来聊天」数据提取 raw 模块：三源与当前聊天一致（正文 / 楼层 floor / 聊天级条目）。
 * 只读传入数据，不读写当前聊天缓存。
 * @param {Array} messages 聊天消息数组（不含首行元数据）
 * @param {object} [chatMetadata] 该聊天的 chat_metadata（含 ccore.chatModuleEntries）
 * @param {{start?:number, end?:number|null, filters?:Array|null}} [opts]
 * @returns {Array}
 */
export function extractRawModulesFromExternalChat(messages, chatMetadata, { start = 0, end = null, filters = null } = {}) {
    if (!Array.isArray(messages) || messages.length === 0) return [];
    const effectiveStart = Math.max(0, start);
    const effectiveEnd = (end !== null && end !== undefined) ? Math.min(end, messages.length - 1) : messages.length - 1;
    const extracted = [];

    // 1) chatText：正文内模块
    extracted.push(...extractModulesFromChat(effectiveStart, effectiveEnd, filters, messages));

    // 2) asyncChat：楼层 floor 模块（消息顶层 ccore.generators.modules）
    extracted.push(...extractFloorBlocksFromMessages(
        messages,
        (message) => readFloorModulesFromMessage(message),
        { start: effectiveStart, end: effectiveEnd, filters },
    ));

    // 3) chatMeta：聊天级条目（chat_metadata.ccore.chatModuleEntries）
    const entriesCfg = chatMetadata?.[FLOOR_NS]?.[CHAT_MODULE_ENTRIES_KEY];
    if (entriesCfg && typeof entriesCfg === 'object' && entriesCfg.enabled !== false) {
        const entries = Array.isArray(entriesCfg.entries)
            ? entriesCfg.entries.filter(e => e && typeof e === 'object')
            : [];
        extracted.push(...extractChatMetaBlocks(entries, { start: effectiveStart, end: effectiveEnd, filters }));
    }

    debugLog(`[externalChat] 提取到 ${extracted.length} 个模块块（楼层 ${effectiveStart}-${effectiveEnd}）`);
    return extracted;
}
