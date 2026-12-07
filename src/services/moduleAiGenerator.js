// src/services/moduleAiGenerator.js
// 高层生成内容生成器：构建提示词 + 调用 aiCaller + 解析响应 + 存储
// 核心原则：无论单条还是多条，都只做一次 AI 调用
// 支持模块(generatorName='modules')和其他生成内容(generatorName=generator.name)

import { aiCaller } from './aiCaller.js';
// perMessageStorage 已停用（F 二期：统一走 floor 存储）；保留 import 注释以备将来回用
// import perMessageStorage from './perMessageStorage.js';
import configManager from '../singleton/configManager.js';
import { resolvePromptFloorRangeAnchor } from '../config/generatorConfigTemplate.js';
import { resolveAsyncConfig } from './asyncConfigResolver.js';
import generatedContentCache from '../singleton/generatedContentCache.js';
import { chat, getCurrentChatDetails } from '../../../../../../script.js';
import { expandPrompts, setMsgModuleResolver, setMsgGenResolver, setModuleDataAtResolver } from '../utils/variableReplacer.js';
import { debugLog, warnLog, errorLog, infoLog } from '../utils/logger.js';
import { readFloorModules, readGeneratorContent, appendGeneratorContent, overwriteGeneratorContent, writeGeneratorContent, writeGeneratorMeta, readGeneratorMeta, getActiveGeneratorSwipe, getGeneratorVersionIds } from '../core/floorModuleStore.js';
import { setGenerationContextEndFloor, setGenerationContextMode, setGenerationContextModuleDataAnchor, clearGenerationContext, resetGenerationContextExtraRefs, addGenerationContextExtraRef, getGenerationContextExtraRefs } from '../core/generationContext.js';
import { taskRegistry } from '../core/taskRegistry.js';
import { showToast } from '../shared/Toast.js';
import { generateChatModuleDataForFloor, generateModuleDataPromptAt, generateModuleDataPromptAtCurrent, generateModuleDataPromptAtDefault } from '../modules/promptGenerator.js';
import { applyFilters, getFiltersFor } from '../shared/generatorContentRender.js';

// 注册 {{ccore_msg_module}} 自有宏的解析器 → generateChatModuleDataForFloor（管线现算，与 CONTINUITY_MSG_MODULE_X 同源）。
// 固定传 async-alone：该宏用于取「当前楼层正文后(after_body)模块数据」注入提示词。
// ⚠️ expandPrompts 在 pipeline 里、生成上下文 mode 置为 async-alone 之前即展开，
//    此刻 getPromptMode() 可能返回 async-body → 触发空返回且过滤掉 after_body，故显式指定。
setMsgModuleResolver(mesId => generateChatModuleDataForFloor(mesId, 'async-alone'));

// 注册 {{ccore_msg_gen}} 自有宏的解析器：读目标楼层上该 generator 已存的正文
// （默认当前激活的内层版本；续写/番外生成时可用 sourceInnerSwipeId 指定来源版本）。
// 文本会应用该 generator 中「用途=过滤」的正则（mode!=='style'），样式正则不影响宏取值。
setMsgGenResolver((mesId, genName, opts = {}) => {
    if (!genName) return '';
    const outerSwipeId = chat?.[mesId]?.swipe_id ?? 0;
    const sameGen = !opts.currentGenName || opts.currentGenName === genName;
    const innerSwipeId = (sameGen && typeof opts.sourceInnerSwipeId === 'number')
        ? opts.sourceInnerSwipeId
        : getActiveGeneratorSwipe(mesId, genName, outerSwipeId);
    const raw = readGeneratorContent(mesId, genName, outerSwipeId, innerSwipeId) || '';
    // 套娃番外：记录本次引用的番外坐标（生成内容 + 楼层 + 实际版本），供版本 meta 展示「指向」。
    // 只跳过「续写覆盖自身」（结果写回同一版本，记了会自指）；番外阅读器里生成新版本属于有效引用，照记。
    const isSelfOverwrite = sameGen && opts.isContinueMode === true && typeof opts.sourceInnerSwipeId === 'number';
    if (!isSelfOverwrite && raw) {
        // 「第几版」快照（仅用于目标版本被删后的孤儿展示；定位始终按 versionId）
        const ids = getGeneratorVersionIds(mesId, genName, outerSwipeId);
        const versionIndex = ids.indexOf(Number(innerSwipeId)) + 1 || undefined;
        addGenerationContextExtraRef({ generatorName: genName, mesId, outerSwipeId, versionId: innerSwipeId, versionIndex });
        debugLog(LOG_TAG, `记录番外引用：${genName} 楼层 ${mesId} 版本 ${innerSwipeId}`);
    } else if (!raw) {
        debugLog(LOG_TAG, `{{ccore_msg_gen}}(${genName}) 楼层 ${mesId} 无内容，不记录引用`);
    }
    const filters = getFiltersFor(genName);
    const filtered = applyFilters(raw, filters, 'filter');
    if (filtered !== raw) {
        debugLog(LOG_TAG, `{{ccore_msg_gen}} 过滤生效（${genName} 楼层 ${mesId} 版本 ${innerSwipeId}：${raw.length}→${filtered.length} 字符）`);
    }
    return filtered;
});

const LOG_TAG = 'ModuleAiGenerator';

// 注册 {{CONTINUITY_MODULE_DATA::...}} 宏的解析器：带参写法由我们预展开
// （楼层数字 / latest / current=含当前楼层 / default=同无参宏原有逻辑）；
// 无参写法不在 expandPrompts 处理，仍由 ST 的 {{CONTINUITY_MODULE_DATA}} 宏按原逻辑展开。
setModuleDataAtResolver((anchor, ctx = {}) => {
    if (anchor === 'current') return generateModuleDataPromptAtCurrent(ctx.mesId);
    if (anchor === 'default') return generateModuleDataPromptAtDefault(ctx.mesId);
    return generateModuleDataPromptAt(anchor);
});

// ⚠️ 2026-08-25 生成期上下文所有权管理（async-alone 窗口收窄 + 并发防误清 + 异常兜底）。
//   背景：async-alone 用于「异步单独生成窗口内宏按 after_body 分流」，但仅组装期（宏展开）
//   需要它，发送期不再有用。此前窗口过宽（直到生成结束才 clear）且仅成功/失败两处清理、
//   无 finally 兜底 → 主聊天提示词在生成期间被误判为 async-alone（body 系模块丢失）。
//   genContextOwner 记录「当前持有」的操作 ID：只有持有者才能 clear，杜绝并发生成互相误清、
//   也保证 onPrompt/成功/失败/finally 多处调用幂等。
let genContextOpSeq = 0;
let genContextOwner = null;

/** 开始 async-alone 生成期上下文，返回本操作的唯一 ID。 */
function _beginGenContext(truncateToMesId, moduleDataAnchor = null) {
    const opId = ++genContextOpSeq;
    genContextOwner = opId;
    setGenerationContextEndFloor(truncateToMesId - 1);
    setGenerationContextMode('async-alone');
    // 弹窗生成选定的 module_data 锚点（null=按原逻辑走生成期截断）
    setGenerationContextModuleDataAnchor(moduleDataAnchor);
    return opId;
}

/** 仅当 opId 仍是当前持有者时清除生成期上下文（幂等，可安全多路径调用）。 */
function _clearGenContextIfOwned(opId) {
    if (genContextOwner !== opId) return;
    genContextOwner = null;
    clearGenerationContext();
}

/**
 * 从 AI 回复文本中提取所有顶层模块 raw，合并为单个换行分隔文本块。
 * 逻辑同 perMessageStorage.extractMessageModules（已停用 perMessageStorage，此处内联）。
 * 嵌套模块包含在顶层模块的 raw 内，不单独提取。
 *
 * ⚠️ 2026-08-18 暂注释：当前生成流程不需要提取模块步骤（autoSave 直接存 AI 回复原文），
 *    且提取逻辑曾导致「自动落盘失败但误标 saved」。以后若恢复「模块提取后再存」可重新启用。
 * @param {string} text
 * @returns {{ modules: string }}
 */
/*
function _extractTopLevelModules(text) {
    if (!text || typeof text !== 'string') return { modules: '' };
    const results = [];
    const stack = [];
    for (let i = 0; i < text.length; i++) {
        if (text[i] === '[') {
            stack.push({ start: i, level: stack.length });
        } else if (text[i] === ']' && stack.length > 0) {
            const frame = stack.pop();
            const content = text.substring(frame.start + 1, i);
            if (content.includes('|')) {
                const pipeIdx = content.indexOf('|');
                const name = content.substring(0, pipeIdx).trim();
                if (!name.includes(':') && !name.includes('|')) {
                    if (stack.length === 0) {
                        results.push(text.substring(frame.start, i + 1));
                    }
                }
            }
        }
    }
    return { modules: results.join('\n') };
}
*/

/**
 * 展开生成提示词中的宏（2026-08-18 升级为通用；2026-08-21 自有宏改名 {{ccore_msg_module}}；
 * 2026-11-28 新增 {{ccore_msg_gen}}/{{ccore_msg_gen::名称}}）：先自家宏再 ST 全套宏。
 * 委托 utils/variableReplacer.expandPrompts（保留此薄封装，调用点不变）。
 * @param {string} text 提示词文本
 * @param {number} mesId 目标楼层
 * @param {string} [genName=''] 当前生成的 generator 名（{{ccore_msg_gen}} 不带参数时用它；模块传空）
 * @param {number} [sourceInnerSwipeId] 宏取值的来源内层版本（续写/番外指定版本时使用）
 * @param {boolean} [isContinueMode] 是否续写覆盖（续写时自身引用不记入番外指向）
 * @returns {string}
 */
function _expandPromptMacros(text, mesId, genName = '', sourceInnerSwipeId, isContinueMode = false) {
    return expandPrompts(text, mesId, { genName, sourceInnerSwipeId, isContinueMode });
}

/** 引用占位宏：{{ccore_gen_refs}}，兼容旧写法 {{ccore_msg_refs}} */
function _hasGenRefsMacro(text) {
    return typeof text === 'string'
        && (text.includes('{{ccore_gen_refs}}') || text.includes('{{ccore_msg_refs}}'));
}

/** 把文本里的引用占位宏全部替换为 replacement */
function _replaceGenRefsMacro(text, replacement) {
    return String(text)
        .split('{{ccore_gen_refs}}').join(replacement)
        .split('{{ccore_msg_refs}}').join(replacement);
}

/**
 * 解析本次要注入的引用正文列表：
 * - 弹窗手动选了条目（selections 数组）→ 逐条按坐标取；
 * - versionId 为 null → 生成时取该坐标的激活版本；若同时是当前生成内容且传了来源版本（番外/续写），用来源版本（同 {{ccore_msg_gen}}）；
 * - 没有 selection → 取当前生成内容在目标楼层的版本（有来源版本则用来源，否则激活版本）；
 * - 没有可用内容时返回空数组（占位宏被清空，不注入）。
 * 实际使用的坐标会记录到生成期 extraRefs（版本 meta 的「指向」，支持多条）。
 * @param {number} targetMesId
 * @param {string} currentGenName 当前正在生成的 generator（默认取它的版本）
 * @param {Array<{generatorName:string, mesId?:number, outerSwipeId?:number, versionId?:number|null}>|null} selections
 * @param {number} [sourceInnerSwipeId] 来源版本（番外阅读器/续写指定）
 * @returns {string[]}
 */
function _resolveGenRefTexts(targetMesId, currentGenName, selections = null, sourceInnerSwipeId) {
    const outerSwipeId = chat?.[targetMesId]?.swipe_id ?? 0;
    const picks = [];
    const hasVersionId = v => v !== null && v !== undefined && Number.isFinite(Number(v));
    const resolveDefaultVersion = (pick) => {
        const useSource = pick.generatorName === currentGenName
            && pick.mesId === targetMesId
            && typeof sourceInnerSwipeId === 'number';
        return useSource ? sourceInnerSwipeId : getActiveGeneratorSwipe(pick.mesId, pick.generatorName, pick.outerSwipeId);
    };
    if (Array.isArray(selections) && selections.length > 0) {
        for (const s of selections) {
            if (!s || typeof s !== 'object' || !s.generatorName) continue;
            picks.push({
                generatorName: s.generatorName,
                mesId: Number.isFinite(Number(s.mesId)) ? Math.trunc(Number(s.mesId)) : targetMesId,
                outerSwipeId: Number.isFinite(Number(s.outerSwipeId)) ? Math.trunc(Number(s.outerSwipeId)) : outerSwipeId,
                versionId: hasVersionId(s.versionId) ? Math.trunc(Number(s.versionId)) : null,
            });
        }
    }
    if (picks.length === 0) {
        // 默认 = 当前生成内容自己的当前版本（与 {{ccore_msg_gen}} 一致）
        if (!currentGenName) {
            debugLog(LOG_TAG, `引用为空：楼层 ${targetMesId} 无当前生成内容可引用`);
            return [];
        }
        // 续写/番外：优先按「来源版本当初记录的引用」（meta.refs）解析，
        // 否则会把引用解析成正在被续写的版本自己。
        if (typeof sourceInnerSwipeId === 'number') {
            const srcMeta = readGeneratorMeta(targetMesId, currentGenName, outerSwipeId, sourceInnerSwipeId);
            const metaRefs = Array.isArray(srcMeta?.refs) ? srcMeta.refs : [];
            for (const r of metaRefs) {
                if (!r || typeof r !== 'object' || !r.generatorName) continue;
                picks.push({
                    generatorName: r.generatorName,
                    mesId: Number.isFinite(Number(r.mesId)) ? Math.trunc(Number(r.mesId)) : targetMesId,
                    outerSwipeId: Number.isFinite(Number(r.outerSwipeId)) ? Math.trunc(Number(r.outerSwipeId)) : outerSwipeId,
                    versionId: hasVersionId(r.versionId) ? Math.trunc(Number(r.versionId)) : null,
                });
            }
            if (picks.length > 0) {
                debugLog(LOG_TAG, `续写引用：按来源版本 ${sourceInnerSwipeId} 记录的 ${picks.length} 条引用解析`);
            }
        }
        // 来源版本没有记录引用（旧数据/该提示词未开引用）→ 保持原逻辑
        if (picks.length === 0) {
            picks.push({ generatorName: currentGenName, mesId: targetMesId, outerSwipeId, versionId: null });
        }
    }
    const texts = [];
    for (const pick of picks) {
        if (pick.versionId === null) {
            pick.versionId = resolveDefaultVersion(pick);
        }
        const raw = readGeneratorContent(pick.mesId, pick.generatorName, pick.outerSwipeId, pick.versionId) || '';
        if (!raw) {
            warnLog(LOG_TAG, `引用为空：${pick.generatorName} 楼层 ${pick.mesId} 版本 ${pick.versionId}，已跳过`);
            continue;
        }
        const filters = getFiltersFor(pick.generatorName);
        const text = applyFilters(raw, filters, 'filter');
        // 「第几版」快照（目标版本被删后用于孤儿展示；定位始终按 versionId）
        const ids = getGeneratorVersionIds(pick.mesId, pick.generatorName, pick.outerSwipeId);
        const versionIndex = ids.indexOf(Number(pick.versionId)) + 1 || undefined;
        addGenerationContextExtraRef({ ...pick, versionIndex });
        debugLog(LOG_TAG, `引用：${pick.generatorName} 楼层 ${pick.mesId} 分支 ${pick.outerSwipeId} 版本 ${pick.versionId}（${text.length} 字符）`);
        texts.push(text);
    }
    return texts;
}

/**
 * 把文本里的引用占位宏替换成引用正文；没有占位宏时原样返回。
 * - 提示词 refsMode=custom 或弹窗里手动勾了引用 → 注入
 * - 否则清空占位宏（不注入）
 * 每条引用外套该提示词自己的 refsPrefix/refsSuffix，多条之间空行分隔。
 * @param {string} text
 * @param {Object|null} prompt 提示词条目（refsMode/refsPrefix/refsSuffix）
 * @param {number} targetMesId
 * @param {string} currentGenName
 * @param {Array|null} selections 弹窗手动选的引用坐标（空=当前版本）
 * @param {number} [sourceInnerSwipeId] 来源版本（番外/续写）
 * @returns {string}
 */
function _applyGenRefsToText(text, prompt, targetMesId, currentGenName, selections = null, sourceInnerSwipeId) {
    if (!_hasGenRefsMacro(text)) return text;
    const manual = Array.isArray(selections) && selections.length > 0;
    if (prompt?.refsMode !== 'custom' && !manual) return _replaceGenRefsMacro(text, '');
    const texts = _resolveGenRefTexts(targetMesId, currentGenName, selections, sourceInnerSwipeId);
    if (texts.length === 0) return _replaceGenRefsMacro(text, '');
    const prefix = prompt?.refsPrefix || '';
    const suffix = prompt?.refsSuffix || '';
    const joined = texts.map(t => `${prefix}${t}${suffix}`).join('\n\n');
    return _replaceGenRefsMacro(text, joined);
}

// === 待处理结果状态管理 ===
// 手动重新生成(skipStorage=true)成功后,结果按 聊天标识 + generatorName + mesId 组合暂存
// 不同聊天/角色/楼层的待处理结果互相独立
// 持久化到 sessionStorage,刷新页面后仍可恢复
const PENDING_STORAGE_KEY = 'ccore_pending_results';
// key: `${chatKey}::${generatorName}::${mesId}`, value: Array<record>
// record = { id, status('pending'|'saved'|'discarded'|'error'), createdAt, context, debugData, note? }
// 2026-08-18 多记录化：同一楼层并发多次生成各占一条记录，互不覆盖，均可独立处理/回溯。
const pendingResults = new Map();

// ⚠️ 运行中任务记录（runId → {chatKey, mesId, generatorName, startedAt, taskKey, debugData}）。
// taskRegistry 按 `${chatKey}::${mesId}::${generatorName}` 作 key，同楼层同 generator 并发会覆盖；
// 此 Map 用唯一 runId 记录，保证并发多个生成都出现在记录列表。
const runningTasks = new Map();

/**
 * 通知 UI 刷新（大 Cc 徽标等基于 runningTasks 计数者，须在 runningTasks 增删时同步刷一次，
 * 不能只靠 taskRegistry.start/finish——它在 error 路径先 finish 后 _untrack，徽标会过期）。
 */
function _emitRunningTaskChanged() {
    window.dispatchEvent(new CustomEvent(taskRegistry.TASK_UPDATE_EVENT));
}

function _trackRunningTask(runId, chatKey, mesId, generatorName, taskKey, swipeId, startedAt = Date.now(), promptIds = null, floorAnchor = null, floorAnchorFloor = null, refs = null) {
    runningTasks.set(runId, { chatKey, mesId, generatorName, taskKey, swipeId, startedAt, promptIds, floorAnchor, floorAnchorFloor, refs, debugData: {} });
    _emitRunningTaskChanged();
}

function _updateRunningTask(runId, debugData) {
    const entry = runningTasks.get(runId);
    if (entry) entry.debugData = debugData || {};
}

function _untrackRunningTask(runId) {
    if (!runningTasks.has(runId)) return;
    runningTasks.delete(runId);
    _emitRunningTaskChanged();
}

let pendingIdCounter = 0;
function _nextPendingId() {
    pendingIdCounter++;
    return `${Date.now()}_${pendingIdCounter}`;
}

let runIdCounter = 0;
/**
 * 生成一次运行任务的唯一标识（runId）。
 * ⚠️ 不能用 taskRegistry 的 key（`chatKey::mesId::generatorName`）——同楼层同
 *   generator 并发时 key 相同会互相覆盖；runId 全局唯一，保证并发都出现在记录列表。
 * @returns {string}
 */
function _nextRunId() {
    runIdCounter++;
    return `gen_${Date.now()}_${runIdCounter}`;
}

/**
 * 获取当前聊天标识（角色名 + 聊天文件名）
 * 不同聊天/角色的 mesId 重复,需用聊天标识隔离
 */
function _getChatKey() {
    try {
        const details = getCurrentChatDetails();
        return `${details?.characterName || ''}::${details?.sessionName || ''}`;
    } catch {
        return 'unknown';
    }
}

function _pendingKey(generatorName, mesId) {
    return `${_getChatKey()}::${generatorName}::${mesId}`;
}

/**
 * 获取某 generator+楼层 的全部记录数组（不存在返回空数组）。
 */
function _getPendingRecords(generatorName, mesId) {
    return pendingResults.get(_pendingKey(generatorName, mesId)) || [];
}

/**
 * 按记录 id 全局定位记录（跨聊天操作：生成记录面板可在任意聊天打开并处理记录）。
 * recordId 由 _nextPendingId 生成（Date.now()_counter），全局唯一。
 * @param {string} recordId
 * @returns {{key:string, chatKey:string, record:object}|null}
 */
function _findRecordEntry(recordId) {
    for (const [key, records] of pendingResults) {
        if (!Array.isArray(records)) continue;
        const record = records.find(r => r && r.id === recordId);
        if (record) {
            // key = chatKey::generatorName::mesId（chatKey 内部含 ::，故 parts[0]=角色、parts[1]=聊天文件）
            const parts = String(key).split('::');
            const chatKey = `${parts[0] || ''}::${parts[1] || ''}`;
            return { key, chatKey, record };
        }
    }
    return null;
}

/**
 * 按记录 id 标记状态（saved/discarded/error）。
 * ⚠️ 2026-08-18 保留已处理记录（历史面板可查看已处理项）。
 * ⚠️ 2026-08-18 改为按 recordId 全局定位：抛弃可跨聊天执行（不依赖当前 _getChatKey()）。
 * @param {string} generatorName
 * @param {number} mesId
 * @param {string} recordId
 * @param {'saved'|'discarded'|'error'} status
 * @param {string} [note]
 */
function _markPendingStatus(generatorName, mesId, recordId, status, note = '') {
    const entry = _findRecordEntry(recordId);
    if (!entry) return;
    entry.record.status = status;
    if (note) entry.record.note = note;
    _savePendingToStorage();
    window.dispatchEvent(new CustomEvent('ccore-pending-cleared', { detail: { generatorName, mesId } }));
}

// 初始化时从 sessionStorage 恢复
(function _loadPendingFromStorage() {
    try {
        const raw = sessionStorage.getItem(PENDING_STORAGE_KEY);
        if (!raw) return;
        const data = JSON.parse(raw);
        for (const [key, value] of Object.entries(data)) {
            // 兼容旧格式（单条 {context,debugData}）→ 包成数组单条记录
            if (Array.isArray(value)) {
                pendingResults.set(key, value.filter(r => r && typeof r === 'object'));
            } else if (value && typeof value === 'object') {
                pendingResults.set(key, [{
                    id: value.id || `legacy_${Date.now()}`,
                    status: 'pending',
                    createdAt: value.createdAt || Date.now(),
                    context: value.context,
                    debugData: value.debugData,
                }]);
            }
        }
        let count = 0;
        pendingResults.forEach(arr => { count += arr.length; });
        if (count > 0) {
            debugLog(LOG_TAG, `从 sessionStorage 恢复 ${count} 条生成记录`);
        }
    } catch (e) {
        // 忽略解析错误
    }
})();

/** 每个 key 保留的已处理记录上限（2026-08-18 惰性清理，防 sessionStorage 堆积） */
const PENDING_KEEP_HANDLED = 20;

function _savePendingToStorage() {
    try {
        const data = {};
        for (const [key, records] of pendingResults) {
            if (!Array.isArray(records) || records.length === 0) continue;
            // 惰性清理：已处理记录（saved/discarded/error）超过上限时，丢最旧的（保留最新 PENDING_KEEP_HANDLED 条）
            const handled = records.filter(r => r.status !== 'pending');
            const pending = records.filter(r => r.status === 'pending');
            const keptHandled = handled.slice(-PENDING_KEEP_HANDLED);
            const kept = [...pending, ...keptHandled];
            if (kept.length !== records.length) {
                pendingResults.set(key, kept);
            }
            if (kept.length > 0) data[key] = kept;
        }
        sessionStorage.setItem(PENDING_STORAGE_KEY, JSON.stringify(data));
    } catch (e) {
        // 写入失败（如 sessionStorage 已满）：丢弃最老的已处理记录后重试一次
        try {
            for (const [key, records] of pendingResults) {
                const handled = (records || []).filter(r => r.status !== 'pending');
                if (handled.length > 5) {
                    pendingResults.set(key, handled.slice(-5).concat((records || []).filter(r => r.status === 'pending')));
                }
            }
            const data2 = {};
            for (const [key, records] of pendingResults) {
                if (Array.isArray(records) && records.length > 0) data2[key] = records;
            }
            sessionStorage.setItem(PENDING_STORAGE_KEY, JSON.stringify(data2));
        } catch (e2) {
            // 仍失败则放弃持久化（仅内存保留）
        }
    }
}

/**
 * 把楼层锚点解析成具体楼层（用于 meta/记录展示）。
 * 'latest'=聊天末层；'current'=本次生成目标层；数字=该层；null=原逻辑（目标层前一楼）。
 * 结果夹在 [0, chat.length-1]。
 * @param {string|number|null} anchor
 * @param {number} truncateToMesId 本次生成的目标楼层
 * @returns {number|null}
 */
function _resolveAnchorFloor(anchor, truncateToMesId) {
    const max = chat && chat.length > 0 ? chat.length - 1 : 0;
    let floor;
    if (anchor === 'latest') floor = max;
    else if (anchor === 'current') floor = truncateToMesId;
    else if (typeof anchor === 'number' && Number.isFinite(anchor)) floor = Math.trunc(anchor);
    else if (typeof truncateToMesId === 'number' && Number.isFinite(truncateToMesId)) floor = truncateToMesId - 1;
    else return null;
    return Math.max(0, Math.min(floor, max));
}

/**
 * 版本 meta：来源提示词 id + 本次 module_data 楼层锚点 + 引用的番外坐标。
 * floorAnchor：'current' | 'latest' | 楼层号（指定楼层）；null/undefined = 原逻辑（目标层前一楼），不记录。
 * floorAnchorFloor：锚点解析出的具体楼层；「默认」也会记录（= 目标层前一楼），便于回溯。
 * refs：本次生成通过 {{ccore_msg_gen}} 引用的番外 [{ generatorName, mesId, versionId }]（套娃番外指向）。
 * 全空返回 null（append 时用于清掉旧 meta）。
 * @param {string[]|null} promptIds
 * @param {string|number|null} floorAnchor
 * @param {number|null} [floorAnchorFloor]
 * @param {Array<{generatorName:string, mesId:number, versionId:number|string}>|null} [refs]
 * @returns {Object|null}
 */
function _buildVersionMeta(promptIds, floorAnchor, floorAnchorFloor, refs = null) {
    const meta = {};
    if (Array.isArray(promptIds)) meta.promptIds = promptIds;
    if (floorAnchor !== null && floorAnchor !== undefined) meta.floorAnchor = floorAnchor;
    if (typeof floorAnchorFloor === 'number' && Number.isFinite(floorAnchorFloor)) {
        meta.floorAnchorFloor = floorAnchorFloor;
    }
    if (Array.isArray(refs) && refs.length > 0) meta.refs = refs;
    return Object.keys(meta).length ? meta : null;
}

/**
 * 创建保存回调（供调试面板"保存"按钮调用）
 * @param {Object} ctx 生成上下文
 * @param {Object} [ctx] 扩展字段
 */
function _createSaveCallback(ctx) {
    return async (saveMode) => {
        const { mesId, swipeId, generatorName, isModule, extracted, text, chatKey, recordId, promptIds, floorAnchor, floorAnchorFloor, refs } = ctx;

        // 聊天归属校验：生成时的聊天 ≠ 当前聊天 → 拒绝保存（避免写错聊天文件），不破坏 pending 可稍后重试
        if (chatKey && chatKey !== _getChatKey()) {
            warnLog(LOG_TAG, `保存被拒绝：生成时聊天 ${chatKey} ≠ 当前聊天 ${_getChatKey()}`);
            showToast('聊天已切换，无法保存。请回到原聊天后，在该楼层的生成按钮处重新打开调试面板再保存。', 'warning');
            return;
        }

        const rawText = text || extracted?.modules || '';
        const oSwipe = swipeId;
        // saveMode：'append'（默认，新增一个版本并激活）| 'overwrite'（覆盖当前激活版本）
        const mode = saveMode === 'overwrite' ? 'overwrite' : 'append';

        try {
            let targetInnerSwipe;
            // 追加：空 promptIds 不写（清 meta）；覆盖：空 promptIds 也要写（清掉旧来源）
            const meta = _buildVersionMeta(promptIds?.length ? promptIds : null, floorAnchor, floorAnchorFloor, refs);
            const metaForOverwrite = _buildVersionMeta(Array.isArray(promptIds) ? promptIds : null, floorAnchor, floorAnchorFloor, refs);
            if (mode === 'overwrite') {
                targetInnerSwipe = getActiveGeneratorSwipe(mesId, generatorName, oSwipe);
                overwriteGeneratorContent(mesId, generatorName, oSwipe, rawText);
                // 覆盖写入不改 meta → 手动指定来源（这次生成用的是另一条提示词）
                // 显式空数组（弹窗选「不使用提示词组」/提示词组）也要写入，清掉旧版本的来源，避免残留
                if (metaForOverwrite) writeGeneratorMeta(mesId, generatorName, oSwipe, targetInnerSwipe, metaForOverwrite);
            } else {
                targetInnerSwipe = appendGeneratorContent(mesId, generatorName, oSwipe, rawText, meta);
                if (targetInnerSwipe < 0) {
                    const msg = `保存失败：楼层 ${mesId} ${generatorName} 无法追加新版本（楼层可能已不存在）`;
                    errorLog(LOG_TAG, msg);
                    showToast(msg, 'error');
                    return;
                }
            }
            // 非模块生成内容同步内存缓存（注入提示词用）
            if (!isModule) {
                generatedContentCache.set(mesId, generatorName, rawText);
            }
            // 立即读回验证
            const back = readGeneratorContent(mesId, generatorName, oSwipe, targetInnerSwipe);
            infoLog(LOG_TAG, `保存到 floor：mesId=${mesId}, gen=${generatorName}, outerSwipe=${oSwipe}, innerSwipe=${targetInnerSwipe}, mode=${mode}, 长度=${back.length}`);
        } catch (err) {
            const msg = `保存失败：楼层 ${mesId} ${generatorName} 写入存储异常`;
            errorLog(LOG_TAG, msg, err);
            showToast(`${msg}：${err.message}`, 'error');
            return;
        }

        // 移除 taskRegistry 任务 + 标记该记录为已保存（多记录并存时只处理本条）
        taskRegistry.remove(`${_getChatKey()}::${mesId}::${generatorName}`);
        if (recordId) {
            _markPendingStatus(generatorName, mesId, recordId, 'saved', `${mode}`);
        } else {
            clearPendingResult(generatorName, mesId);
        }
        infoLog(LOG_TAG, `楼层 ${mesId} ${generatorName} 数据已保存（用户确认，${mode}）`);
        // 保存成功 toast（全局通知）
        const modeLabel = mode === 'overwrite' ? '覆盖当前版本' : '追加为新版本';
        showToast(`已保存 #${mesId} ${generatorName || 'modules'}（${modeLabel}）`, 'success');
    };
}

/**
 * 创建抛弃回调（供生成记录面板「抛弃」按钮调用）。
 * ⚠️ 2026-08-18 抛弃全局有效：优先用记录所属 chatKey 移除任务（跨聊天也能执行），
 * 不再依赖当前 _getChatKey()（否则在其他聊天打开面板时抛弃无效）。
 * @param {string} generatorName
 * @param {number} mesId
 * @param {string} recordId
 * @param {string} [chatKey] 记录所属聊天标识（生成时归属；无则回退当前聊天）
 */
function _createDiscardCallback(generatorName, mesId, recordId, chatKey) {
    return () => {
        const taskChatKey = chatKey || _getChatKey();
        taskRegistry.remove(`${taskChatKey}::${mesId}::${generatorName}`);
        if (recordId) {
            _markPendingStatus(generatorName, mesId, recordId, 'discarded');
        } else {
            clearPendingResult(generatorName, mesId);
        }
        infoLog(LOG_TAG, `用户抛弃了 楼层${mesId} ${generatorName} 的生成结果`);
    };
}

/**
 * 处理（保存/抛弃）后自动跳下一条 pending：由生成记录面板的 onPendingChanged 统一负责
 * （详情中当前记录已处理 → 跳结果集内下一条 pending，无则回列表），此处无需重复处理。
 */

/**
 * 创建"查看当前内容"回调（供详情面板按钮调用，异步返回当前存储内容）
 */
function _createLoadCurrentCallback(ctx) {
    return async () => {
        const { mesId, swipeId, generatorName, isModule } = ctx;
        if (isModule) {
            // 模块数据在 floor，读当前激活版本
            return readFloorModules(mesId, swipeId) || '';
        }
        // 非模块生成内容也在 floor，读当前激活版本
        const active = getActiveGeneratorSwipe(mesId, generatorName, swipeId);
        return readGeneratorContent(mesId, generatorName, swipeId, active) || '';
    };
}

/**
 * 是否有指定 generator + 楼层的待处理结果（pending 记录）
 * @param {string} generatorName - 'modules' 或 generator.name
 * @param {number} mesId - 楼层 ID
 */
export function hasPendingResult(generatorName, mesId) {
    return _getPendingRecords(generatorName, mesId).some(r => r.status === 'pending');
}

/**
 * 清除指定 generator + 楼层的待处理结果（全部记录）
 */
export function clearPendingResult(generatorName, mesId) {
    const key = _pendingKey(generatorName, mesId);
    pendingResults.delete(key);
    _savePendingToStorage();
    // 通知 UI 更新按钮图标
    window.dispatchEvent(new CustomEvent('ccore-pending-cleared', { detail: { generatorName, mesId } }));
}

/**
 * 获取指定 generator + 楼层的全部生成记录（含已处理，供历史面板）。
 * @returns {Array<{id,status,createdAt,context,debugData,note?}>}
 */
export function getPendingRecords(generatorName, mesId) {
    return _getPendingRecords(generatorName, mesId);
}

/**
 * 全局生成记录平铺（供大 Cc 历史面板）：跨角色/聊天/楼层/状态。
 * @returns {Array<{key, chatKey, generatorName, mesId, ...record}>}
 */
export function getAllPendingRecords() {
    const out = [];
    for (const [key, records] of pendingResults) {
        // ⚠️ key = `${chatKey}::${generatorName}::${mesId}`，且 chatKey = `角色名::聊天文件名`（内部含 ::）！
        // 故 split('::') 后：parts[0]=角色名, parts[1]=聊天文件名, parts[2]=generatorName, parts[3]=mesId
        const parts = String(key).split('::');
        const chatKey = `${parts[0] || ''}::${parts[1] || ''}`;
        const generatorName = parts[2] || '';
        const mesId = Number(parts[3]);
        (records || []).forEach(r => {
            if (r && typeof r === 'object') {
                out.push({ key, chatKey, generatorName, mesId, ...r, swipeId: r.context?.swipeId });
            }
        });
    }

    // 合并运行中任务（生成记录列表可见生成中记录，点击进入运行中详情支持流式）
    // ⚠️ 用 runningTasks（runId 唯一）而非 taskRegistry：taskRegistry 按
    //   chatKey::mesId::generatorName 作 key，同楼层同 generator 并发会覆盖；
    //   runningTasks 记录每个独立生成（runId 唯一），保证并发都出现在列表。
    for (const [runId, t] of runningTasks) {
        if (!t.chatKey || t.mesId === undefined) continue;
        out.push({
            key: `running::${t.chatKey}::${t.generatorName}::${t.mesId}`,
            chatKey: t.chatKey,
            generatorName: t.generatorName,
            mesId: t.mesId,
            swipeId: t.swipeId,
            id: `running_${runId}`,
            status: 'running',
            createdAt: t.startedAt || Date.now(),
            // 运行中记录也带来源提示词 id + 楼层锚点（生成前已算好），列表卡片无需等生成完才有来源
            context: {
                ...(t.promptIds?.length ? { promptIds: t.promptIds } : {}),
                ...(t.floorAnchor !== null && t.floorAnchor !== undefined ? { floorAnchor: t.floorAnchor } : {}),
                ...(typeof t.floorAnchorFloor === 'number' ? { floorAnchorFloor: t.floorAnchorFloor } : {}),
                ...(t.refs?.length ? { refs: t.refs } : {}),
            },
            debugData: t.debugData || {},
            isRunning: true,
            taskKey: runId,
        });
    }

    // 按创建时间新→旧
    out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return out;
}

/**
 * 待处理（pending）记录总数（大 Cc 角标 / 小 Cc 计数用）。
 */
export function getPendingCount() {
    let count = 0;
    pendingResults.forEach(records => {
        (records || []).forEach(r => { if (r.status === 'pending') count++; });
    });
    return count;
}

/**
 * 清理全部已处理记录（saved/discarded/error），只保留 pending 与运行中任务。
 * 供生成记录列表底栏「清理已处理」按钮调用。
 * @returns {number} 清理的记录条数
 */
export function clearHandledRecords() {
    let removed = 0;
    for (const [key, records] of pendingResults) {
        if (!Array.isArray(records)) continue;
        const pending = records.filter(r => r && r.status === 'pending');
        removed += records.length - pending.length;
        if (pending.length > 0) {
            pendingResults.set(key, pending);
        } else {
            pendingResults.delete(key);
        }
    }
    if (removed > 0) {
        _savePendingToStorage();
        window.dispatchEvent(new CustomEvent('ccore-pending-cleared', { detail: {} }));
    }
    return removed;
}

/**
 * 指定楼层的待处理记录数（当前聊天归属，小 Cc 计数用）。
 */
export function getPendingCountForMes(mesId) {
    const chatKey = _getChatKey();
    let count = 0;
    pendingResults.forEach((records, key) => {
        if (!String(key).startsWith(`${chatKey}::`)) return;
        // ⚠️ key = chatKey::generatorName::mesId（chatKey 内部含 ::），parts[3] 才是 mesId
        const parts = String(key).split('::');
        if (Number(parts[3]) === mesId) {
            (records || []).forEach(r => { if (r.status === 'pending') count++; });
        }
    });
    return count;
}

/**
 * 指定楼层的运行中任务数（当前聊天归属，小 Cc 计数用）。
 * ⚠️ 基于 runningTasks（runId 唯一）而非 taskRegistry——taskRegistry 同楼层同
 *   generator 并发会覆盖（key=chatKey::mesId::generatorName），并发多个只算 1。
 */
export function getRunningCountForMes(mesId) {
    const chatKey = _getChatKey();
    let count = 0;
    for (const t of runningTasks.values()) {
        if (t.chatKey === chatKey && Number(t.mesId) === Number(mesId)) count++;
    }
    return count;
}

/**
 * 全局运行中任务数（大 Cc 徽标用）。
 * ⚠️ 基于 runningTasks（runId 唯一）而非 taskRegistry——taskRegistry 按
 *   chatKey::mesId::generatorName 作 key，同楼层同 generator 并发会覆盖（只算 1）；
 *   runningTasks 每个独立生成各占一条，并发多个正确计数。
 */
export function getRunningCount() {
    let count = 0;
    for (const t of runningTasks.values()) {
        if (t.chatKey && t.mesId !== undefined) count++;
    }
    return count;
}

/**
 * 在生成记录面板展示某条生成记录（自动跳下一条 / 历史面板点卡片用）。
 * 详情视图由 generationRecordsPanel 负责：定位记录 + buildRecordCallbacks 绑定保存/抛弃。
 * @param {object} record { id, status, generatorName, mesId, context, debugData, note? }
 */
export function showRecordDebugPanel(record) {
    if (!record) return;
    // 优先用平铺记录（含 chatKey/generatorName/mesId 顶层字段）；
    // 传入的原始记录可能缺这些字段（reopenPendingDebugPanel 场景），按 id 重新定位。
    const full = getAllPendingRecords().find(r => r.id === record.id) || record;
    const parts = String(full.chatKey || '').split('::');
    window.openGenerationRecords?.({
        view: 'detail',
        recordId: full.id,
        filters: {
            gen: full.generatorName || '',
            char: parts[0] || '',
            chat: parts[1] || '',
            floor: String(full.mesId ?? ''),
            status: 'all',
        },
    });
}

/**
 * 直接抛弃某条待处理记录（历史面板列表「抛弃」按钮用）。
 * 抛弃不涉及保存/聊天归属校验，随时可执行；按 recordId 全局定位（跨聊天）。
 * @param {string} generatorName
 * @param {number} mesId
 * @param {string} recordId
 */
export function discardPendingRecord(generatorName, mesId, recordId) {
    const entry = _findRecordEntry(recordId);
    const cb = _createDiscardCallback(generatorName, mesId, recordId, entry?.chatKey);
    cb();
}

/**
 * 构建记录的操作回调（生成记录面板用）：onSave / onDiscard / onLoadCurrentContent。
 * pending 记录重新绑定（recordId 只处理本条）；已处理返回 null（只读）。
 * @param {object} record { id, status, generatorName, mesId, context, chatKey }
 * @returns {{onSave:Function, onDiscard:Function, onLoadCurrentContent:Function}|null}
 */
export function buildRecordCallbacks(record) {
    if (!record) return null;
    if (record.status !== 'pending') return null;
    const context = { ...(record.context || {}), recordId: record.id };
    return {
        onSave: _createSaveCallback(context),
        onDiscard: _createDiscardCallback(record.generatorName, record.mesId, record.id, record.chatKey),
        onLoadCurrentContent: _createLoadCurrentCallback(context),
    };
}

/**
 * 重新打开调试面板显示某条待处理记录。
 * 用户手误关闭面板后,再次点击"重新生成"时调用（取第一条 pending）。
 */
export function reopenPendingDebugPanel(generatorName, mesId) {
    const records = _getPendingRecords(generatorName, mesId);
    // ⚠️ 取最新一条 pending（records 按 push 旧→新；reverse 后 find 是最近生成）
    const pending = records.slice().reverse().find(r => r.status === 'pending');
    if (!pending) return false;
    // 生成记录面板详情视图会通过 buildRecordCallbacks 重新绑定保存/抛弃回调
    showRecordDebugPanel(pending);
    infoLog(LOG_TAG, `重新打开 楼层${mesId} ${generatorName} 的待处理结果（记录 ${pending.id}）`);
    return true;
}

/**
 * 生成内容 AI 生成器
 *
 * 核心原则：无论单条还是多条消息，都只做一次 AI 来回调用。
 * - 单条：把那条消息内容放进提示词
 * - 多条：把所有消息内容合并放进提示词，让 AI 一次返回所有
 *
 * 支持两种生成内容：
 * - 模块(generatorName='modules')：从 AI 回复提取模块文本,存 modules key
 * - 其他生成内容(generatorName=generator.name)：直接存 AI 回复到对应 key
 */
export const moduleAiGenerator = {

    /**
     * 为指定楼层生成内容（一次 AI 调用）
     * @param {number|number[]} mesIds - 单个楼层 ID 或楼层 ID 数组
     * @param {object} options
     * @param {string} [options.generatorName='modules'] - 生成内容标识,'modules' 或 generator.name
     * @param {'raw'|'pipeline'} [options.mode='pipeline'] - 调用模式
     * @param {object} [options.customApi] - 独立 API 配置
     * @param {string} [options.rawSystemPrompt] - raw 模式系统提示词(模块用,其他从 generator_config 读)
     * @param {string} [options.rawUserPrompt] - raw 模式用户提示词模板
     * @param {string} [options.pipelineModifier] - pipeline 模式追加指令(模块用,其他从 generator_config 读)
     * @param {string[]} [options.selectedPrompts] - select 模式已选提示词 label 数组(其他生成内容用)
     * @param {string[]} [options.selectedPromptIds] - 显式指定的来源提示词 id（生成前弹窗临时选择），只写 meta
     * @param {number} [options.responseLength] - 响应长度
     * @param {boolean} [options.showDebug=true] - 是否显示 debug 面板
     * @param {boolean} [options.skipStorage=false] - 是否跳过存储
     * @param {string} [options.presetName] - 指定 ST OpenAI 预设（pipeline 组装时临时使用，默认取 generator_config/asyncConfig 配置）
     * @returns {Promise<{success: boolean, text: string, debug: object, hasModules: boolean, storedCount: number}>}
     */
    async generate(mesIds, options = {}) {
        // 调用方是否显式指定了 module_data 锚点（弹窗返回 null 也算显式，避免被提示词标记覆盖）
        const hasExplicitModuleDataAnchor = Object.prototype.hasOwnProperty.call(options, 'moduleDataAnchor');
        const {
            generatorName = 'modules',
            mode = 'pipeline',
            customApi,
            rawSystemPrompt,
            rawUserPrompt,
            pipelineModifier,
            selectedPrompts,
            selectedPromptIds, // 显式指定的来源提示词 id（生成前弹窗里临时选的那条），仅用于 meta，不参与提示词拼接
            responseLength,
            showDebug: shouldShowDebug = true,
            skipStorage = false, // ⚠️ 历史参数（原「是否跳过存储」）；统一路径后不再参与行为判定，保留兼容
            fallbackPromptRole, // 可选：本次生成的补末尾消息角色覆盖（提示词组 role）
            presetName, // 可选：显式指定 ST OpenAI 预设（优先于 generator_config/asyncConfig 配置）
            continuePrefix, // 续写模式：已生成的截断文本前缀（照搬 ST continue 机制，注入 assistant 种子续写）
            continueOverwriteSwipe, // 续写模式：要覆盖的内层版本 id（结果 = continuePrefix + 续写，写回该版本）
            versionPromptIds, // 续写：被续写版本已有的来源提示词 id（优先用于提示词选取，空=按模式默认）
            moduleDataAnchor, // 可选：module_data 锚点（弹窗生成里选择的楼层；null/'latest'/number）
        } = options;

        const isModule = generatorName === 'modules';
        // 本次生成引用的番外坐标收集器：开始前清空（宏展开发生在 _beginGenContext 之前，不能在那里清）
        resetGenerationContextExtraRefs();
        // 续写模式标志：pipeline 且带了被续写文本 + 目标版本 → 不注入生成指令，只续写
        const isContinueMode = mode === 'pipeline' && typeof continueOverwriteSwipe === 'number' && typeof continuePrefix === 'string' && continuePrefix;
        // {{ccore_msg_gen}} 宏的来源版本：续写取被续写的版本；番外等入口可显式指定（缺省=激活版本）
        const macroSourceInnerSwipeId = typeof continueOverwriteSwipe === 'number'
            ? continueOverwriteSwipe
            : (typeof options.sourceInnerSwipeId === 'number' ? options.sourceInnerSwipeId : undefined);

        // 统一为数组
        const ids = Array.isArray(mesIds) ? mesIds : [mesIds];

        // 收集消息
        const messages = [];
        for (const mesId of ids) {
            const message = chat[mesId];
            if (message) {
                messages.push({
                    mesId,
                    text: message.mes || message.content || '',
                    activeSwipeId: message.swipe_id ?? 0,
                    name: message.name || '',
                    is_user: message.is_user ?? false,
                });
            }
        }

        if (messages.length === 0) {
            warnLog(LOG_TAG, '没有有效的消息');
            return { success: false, text: '', debug: null, storedCount: 0 };
        }

        const isSingle = messages.length === 1;
        debugLog(LOG_TAG, `开始生成 ${generatorName}，${messages.length} 条消息，模式: ${mode}`);

        // F 重构：重新生成第 X 层时，让 AI 只看到 0..X 的正文上下文。
        // aiCaller 通过 truncateToMesId 临时隐藏 X 之后的楼层（is_system 标记，生成完还原）。
        // 正文给到 X 层（含目标层正文自然涵盖），生成指令作为 X+1 层 user 消息（quietPrompt）。
        const truncateToMesId = Math.max(...messages.map(m => m.mesId));
        debugLog(LOG_TAG, `生成上下文截断到楼层 ${truncateToMesId}`);

        // 本次生成的 module_data 锚点：调用方显式指定（弹窗）优先，其次由选中提示词的「楼层记忆」标记决定。
        // 需在提示词宏展开前确定（::current 要复刻「无参宏 + 生成期截断」的取数）。
        let effectiveModuleDataAnchor = hasExplicitModuleDataAnchor ? (moduleDataAnchor ?? null) : null;

        // 根据 generatorName 决定提示词来源
        let effectivePipelineModifier = pipelineModifier;
        let effectiveRawSystemPrompt = rawSystemPrompt;
        // ST OpenAI 预设：pipeline 模式 dryRun 组装时临时使用（空=用当前预设）。
        // 优先级：显式 options.presetName > 当前 scope 解析后的 presetName（跟随全局或自身覆写）
        const resolvedAsync = resolveAsyncConfig(isModule ? 'modules' : generatorName);
        let generator = null;
        /** 本次生成用到的提示词 id（写入番外版本 meta，供「来源」显示与重映射） */
        let promptIds = null;
        let effectivePresetName = presetName || resolvedAsync.presetName || null;

        if (!isModule) {
            // 其他生成内容：从 generator_config 查找提示词
            generator = configManager.getGeneratorByName(generatorName);
            if (!generator) {
                warnLog(LOG_TAG, `找不到生成内容配置: ${generatorName}`);
                return { success: false, text: '', debug: null, storedCount: 0 };
            }
            effectivePresetName = effectivePresetName || resolvedAsync.presetName || null;

            // 按 promptMode 选提示词：random=随机一条 / all=全部合并 / fixed=指定条目
            // 旧值 'select' 已在 normalize 归一成 'all'，这里按 all 兜底（无多选面板）
            let selectedItems = [];
            if (selectedPrompts && selectedPrompts.length > 0) {
                // 外部显式指定 label 数组（预留：将来做多选面板时用）
                selectedItems = generator.prompts.filter(p => selectedPrompts.includes(p.label));
            } else if (generator.promptMode === 'random') {
                // random 模式：随机选一个
                if (generator.prompts.length > 0) {
                    selectedItems = [generator.prompts[Math.floor(Math.random() * generator.prompts.length)]];
                }
            } else if (generator.promptMode === 'fixed') {
                // fixed 模式：用界面上「设为当前条目」勾选的那一条（按 id 记住；旧配置没有 id 时回退下标）
                const byId = generator.activePromptId
                    ? generator.prompts.find(p => p.id === generator.activePromptId)
                    : null;
                const idx = Math.min(Math.max(Number(generator.activePromptIndex) || 0, 0), generator.prompts.length - 1);
                const pinned = byId || generator.prompts[idx];
                if (pinned) selectedItems = [pinned];
            } else {
                // all 模式（含旧 select）：全部提示词合并成一次调用
                selectedItems = generator.prompts;
            }

            // 续写：被续写版本已有来源提示词时，按它的来源选取提示词（避免改用 fixed 默认条目）
            if (Array.isArray(versionPromptIds) && versionPromptIds.length > 0) {
                const fromSource = generator.prompts.filter(p => versionPromptIds.includes(p.id));
                if (fromSource.length > 0) selectedItems = fromSource;
            }

            if (selectedItems.length === 0) {
                warnLog(LOG_TAG, `生成内容 ${generatorName} 没有可用提示词`);
                return { success: false, text: '', debug: null, storedCount: 0 };
            }

            promptIds = selectedItems.map(p => p?.id).filter(Boolean);
            // 提示词的楼层记忆标记：latest 优先，其次 range（按百分比范围随机），最后 current（默认值，含目标层自身）
            if (!hasExplicitModuleDataAnchor) {
                if (selectedItems.some(p => p?.floorMode === 'latest')) {
                    effectiveModuleDataAnchor = 'latest';
                } else {
                    const rangePrompt = selectedItems.find(p => p?.floorMode === 'range');
                    if (rangePrompt) {
                        // target 基准 = 生成楼层的前一层（不含目标层自身）
                        const resolved = resolvePromptFloorRangeAnchor(rangePrompt, (chat?.length || 1) - 1, truncateToMesId - 1);
                        effectiveModuleDataAnchor = resolved ?? 'current';
                    } else if (selectedItems.some(p => p?.floorMode === 'current')) {
                        effectiveModuleDataAnchor = 'current';
                    }
                }
            }
            // 生成前弹窗里选的那条优先；传 [] 表示"显式无来源"（选了提示词组/不使用），不回退模式默认值
            if (Array.isArray(selectedPromptIds)) {
                promptIds = selectedPromptIds.filter(Boolean);
            }

            // 合并提示词 content
            // ⚠️ 只有「本次实际使用配置里的提示词」时才需要合并：弹窗生成传了 pipelineModifier 时，
            //   若无条件合并，会把配置里带 {{ccore_gen_refs}} 的提示词也展开并记下引用（实际并未使用）→ 误记指向。
            // {{ccore_gen_refs}}：各提示词按自己的引用开关展开（弹窗手动选了条目就用它，否则取该生成内容的当前版本）
            const needComposedPrompt = mode === 'raw' || !pipelineModifier;
            const combinedPrompt = needComposedPrompt
                ? selectedItems
                    .map(p => _applyGenRefsToText(p.content, p, truncateToMesId, generatorName, options.genRefSelections, macroSourceInnerSwipeId))
                    .join('\n\n')
                : '';

            // 前置/后置提示词包住「生成内容自己的提示词」，以空行分隔（同模块提示词风格）。
            // ⚠️ 只包 combinedPrompt：弹窗编辑过的 pipelineModifier 原样使用，不套前后缀。
            const composedPrompt = needComposedPrompt
                ? [generator.prefixPrompt, combinedPrompt, generator.suffixPrompt]
                    .filter(s => typeof s === 'string' && s.trim())
                    .join('\n\n')
                : '';

            // 弹窗里选中的提示词（若有引用开关，用它决定是否注入）
            const refPrompt = Array.isArray(selectedPromptIds) && selectedPromptIds.length
                ? (generator.prompts.find(p => selectedPromptIds.includes(p.id) && p?.refsMode === 'custom') || null)
                : (selectedItems.find(p => p?.refsMode === 'custom') || null);
            if (mode === 'raw') {
                effectiveRawSystemPrompt = _applyGenRefsToText(composedPrompt, refPrompt, truncateToMesId, generatorName, options.genRefSelections, macroSourceInnerSwipeId);
            } else {
                // 弹窗编辑的提示词（pipelineModifier 已传）优先于 generator_config 预设；
                // 它可能含占位宏，按本次选中提示词的引用开关展开
                effectivePipelineModifier = pipelineModifier
                    ? _applyGenRefsToText(pipelineModifier, refPrompt, truncateToMesId, generatorName, options.genRefSelections, macroSourceInnerSwipeId)
                    : _applyGenRefsToText(composedPrompt, refPrompt, truncateToMesId, generatorName, options.genRefSelections, macroSourceInnerSwipeId);
            }

            debugLog(LOG_TAG, `生成内容 ${generatorName}(${generator.displayName}) 选中 ${selectedItems.length} 条提示词`);
        } else {
            // 模块生成：preset 已在上方按模块 scope 解析（显式 options.presetName 优先）
            effectivePresetName = effectivePresetName || null;
        }

        let callOptions = {};
        let sentInfo = {};

        if (mode === 'raw') {
            if (!effectiveRawSystemPrompt) {
                warnLog(LOG_TAG, 'raw 模式未配置系统提示词，请在设置中填写');
                return { success: false, text: '', debug: null, storedCount: 0 };
            }

            // 用户提示词：用模板或默认格式
            const userPrompt = rawUserPrompt
                ? rawUserPrompt
                : messages.map(m =>
                    `--- 楼层 ${m.mesId} (${m.is_user ? '用户' : m.name}) ---\n${m.text}`
                ).join('\n\n');

            callOptions = {
                mode: 'raw',
                prompt: [
                    { role: 'system', content: effectiveRawSystemPrompt },
                    { role: 'user', content: userPrompt },
                ],
                customApi,
                responseLength,
            };

            sentInfo = { type: 'raw', prompt: callOptions.prompt };

        } else {
            // Pipeline 模式：走 ST 完整管线（generateQuietPrompt）。
            // - quietPrompt = 生成指令（作为「第 X+1 层的 user 消息」，即用户在该层正文后发送的指令）
            // - truncateToMesId = 临时隐藏 X 之后楼层，让 AI 只看 0..X 正文
            if (!effectivePipelineModifier) {
                warnLog(LOG_TAG, 'pipeline 模式未配置追加指令，请在设置中填写');
                return { success: false, text: '', debug: null, storedCount: 0 };
            }

            // 生成指令作为最后一条 user 消息（先展开简单宏，如 {{ccore_msg_module}} → 该楼层正文现算的模块数据；
            // {{ccore_msg_gen}} 需要知道当前 generator 名，模块场景传空 = 不带参数的 gen 宏解析为空）
            const quietPrompt = _expandPromptMacros(effectivePipelineModifier, truncateToMesId, isModule ? '' : generatorName, isModule ? undefined : macroSourceInnerSwipeId, isContinueMode);

            // 开关：true=push 进 chat 作为最后 user 消息（{{lastUserMessage}} 可取）；false=经 quietPrompt（system 角色末尾）
            const pushAsLastUser = !!resolvedAsync.pushUserMessageAsLast;

            callOptions = {
                mode: 'pipeline',
                quietPrompt,
                truncateToMesId,
                pushAsLastUser,
                customApi,
                responseLength,
                // 指定 ST OpenAI 预设（dryRun 组装时临时使用；空=用当前预设）
                ...(effectivePresetName ? { presetName: effectivePresetName } : {}),
                // 提示词组 role 覆盖（可选，弹窗生成时传入）
                ...(fallbackPromptRole ? { fallbackPromptRole } : {}),
                // 续写模式：把截断文本前缀传给 aiCaller 注入 assistant 续写种子
                ...(typeof continuePrefix === 'string' && continuePrefix ? { continuePrefix } : {}),
            };

            sentInfo = { type: 'pipeline', quietPrompt, truncateToMesId, pushAsLastUser };
        }

        // 生成期上下文：宏 {{CONTINUITY_MODULE_DATA}} 只读到目标层前一楼（目标层模块正要生成）；
        // 三态分流：pipeline 生成时宏按「异步单独生成」输出（after_body+embedded）
        // ⚠️ 2026-08-25 窗口收窄：上下文只在组装期需要（宏展开消费），组装完成后
        //   onPrompt 回调即 _clearGenContextIfOwned 提前清理，不再覆盖整个（可能很长的）发送期。
        const isPipeline = mode === 'pipeline';
        // 锚点解析成具体楼层（记录用；latest/current 也留下实际楼层号）
        const effectiveFloorAnchor = _resolveAnchorFloor(effectiveModuleDataAnchor, truncateToMesId);
        // 本次生成引用的番外（快照：宏展开已在上方完成，生成结束会清空上下文）
        const extraRefs = getGenerationContextExtraRefs();
        /** @type {number|null} */
        let genContextOpId = null;
        if (isPipeline) {
            genContextOpId = _beginGenContext(truncateToMesId, effectiveModuleDataAnchor);
            debugLog(LOG_TAG, `设置生成上下文截止楼层 ${truncateToMesId - 1} + 模式 async-alone（宏 moduleData 截断 + 三态分流），opId=${genContextOpId}`);
        }

        // 全局任务注册：记录生成所属聊天（保存校验用）+ running 状态（按钮计数/防重）
        const taskChatKey = _getChatKey();
        taskRegistry.setCurrentChatKey(taskChatKey);
        const taskKeys = [];
        // ⚠️ runId：本次生成唯一标识（runningTasks 的 key，支持同楼层并发多任务不互相覆盖）
        const runId = _nextRunId();
        for (const m of messages) {
            const k = taskRegistry.start({ chatKey: taskChatKey, mesId: m.mesId, generatorName });
            taskKeys.push(k);
            // 独立跟踪运行中任务（taskRegistry 同 key 并发会覆盖；此 Map 按唯一 runId 记录）
            _trackRunningTask(runId, taskChatKey, m.mesId, generatorName, k, m.activeSwipeId, Date.now(), promptIds, effectiveModuleDataAnchor, effectiveFloorAnchor, extraRefs);
        }

        // ⚠️ 每次生成独立的运行中 debugData（下方创建）。回调只能改这一个对象：
        //   以前用 taskRegistry.get(chatKey, mesId, generatorName) 取任务，同楼层同 generator 并发时
        //   该 key 被后来者覆盖 → 多个运行中共用同一对象、响应长度互相覆盖（列表数字来回跳）。
        let runningDebugData = null;

        // 中止能力：aiCaller 暴露 abort 后注入对应任务（调试面板「中止」按钮用）
        callOptions.onAbort = (abortFn) => {
            for (const k of taskKeys) taskRegistry.setAbort(k, abortFn);
            // 按 runId 记录中止函数：并发同 key 时 taskRegistry 只留最后一个，列表里的中止按钮需精确到本条
            const entry = runningTasks.get(runId);
            if (entry) entry.abortFn = abortFn;
        };

        // 流式增量（阶段 2）：aiCaller 每收到 chunk 就推送，更新本任务 debugData + 已打开的生成记录面板（运行中详情）
        callOptions.onStream = (text) => {
            if (!runningDebugData) return;
            runningDebugData.response = text;
            runningDebugData.statusLabel = `${isModule ? '生成调试' : `生成调试 [${generatorName}]`}（生成中）`;
            _updateRunningTask(runId, runningDebugData);
            // 实时更新已打开的生成记录面板「运行中详情」（按 runId 定位）
            window.updateRunningRecord?.(runId, runningDebugData);
        };

        // 捕获到提示词后实时推送（阶段 2：生成中面板显示「实际发送」而非「未捕获到」）
        callOptions.onPrompt = (prompt) => {
            if (runningDebugData) {
                runningDebugData.capturedPrompt = prompt;
                _updateRunningTask(runId, runningDebugData);
            }
            window.updateRunningRecord?.(runId, runningDebugData || {});
            // ⚠️ 2026-08-25 窗口收窄：onPrompt 在 dryRun 组装完成（CHAT_COMPLETION_PROMPT_READY）时触发，
            //   此时宏已全部展开消费完毕，async-alone 不再需要 → 立即归还上下文，让主聊天提示词尽快回到 async-body。
            //   幂等（_clearGenContextIfOwned），随后 finally 为兜底。
            if (genContextOpId !== null) _clearGenContextIfOwned(genContextOpId);
        };

        // 捕获到 API 信息后实时推送（阶段 2：生成中面板显示「API 信息」）
        callOptions.onApiUsed = (apiUsed) => {
            if (!runningDebugData) return;
            runningDebugData.apiUsed = apiUsed;
            _updateRunningTask(runId, runningDebugData);
            window.updateRunningRecord?.(runId, runningDebugData);
        };

        // 生成中 debugData（供「生成中点击按钮打开调试面板」用；完整响应生成后由 finish 更新）
        if (taskKeys.length > 0) {
            const m0 = messages[0];
            const scope = isSingle ? `#${m0.mesId}` : `#${ids[0]}-${ids[ids.length - 1]}`;
            const details = getCurrentChatDetails();
            const titleBody = `${scope} - ${details?.characterName || ''} / ${details?.sessionName || ''}`;
            const titleLabel = isModule ? '生成调试' : `生成调试 [${generatorName}]`;
            const runningTaskKey = taskKeys[0];
            runningDebugData = {
                title: `${titleLabel} ${titleBody}`,
                statusLabel: `${titleLabel}（生成中）`,
                statusType: 'info',
                titleBody,
                mesIds: ids,
                mode,
                sentInfo,
                capturedPrompt: '',
                response: '生成中…',
                extracted: isModule ? { modules: '' } : null,
                apiUsed: null,
                hasModules: false,
                // taskKey：面板据此注册流式实时更新（阶段 2）
                taskKey: runningTaskKey,
                // runId：本次生成唯一标识（运行中详情定位/流式更新用）
                runId,
                // 中止按钮（生成中打开面板/列表卡片时显示）；按 runId 精确定位本次调用
                onAbort: () => {
                    const entry = runningTasks.get(runId);
                    try { entry?.abortFn?.(); } catch (e) { /* 忽略中止异常 */ }
                },
            };
            taskRegistry.setDebugData(runningTaskKey, runningDebugData);
            _updateRunningTask(runId, runningDebugData);
        }

        try {
            const result = await aiCaller.call(callOptions);

            let extracted = null;
            let storedCount = 0;
            let hasModules = false;

            // ⚠️ 2026-08-18 统一路径：是否自动落盘只由「生成完成弹出面板手动确认」（showDebug）决定：
            //   - 勾选（shouldShowDebug=true）→ 不落盘，创建 pending，弹面板等手动保存/抛弃
            //   - 不勾选（shouldShowDebug=false）→ 自动落盘，创建 pending 并自动标记 saved，不弹窗
            //   （无论手动/自动生成，行为一致；skipStorage 为历史参数，不再参与判定）
            const autoSave = !shouldShowDebug;
            if (autoSave) {
                // ⚠️ 2026-08-18：模块提取已注释（_extractTopLevelModules），当前直接存 AI 回复原文；
                //   不再区分 isModule 的提取步骤（曾导致自动落盘失败但误标 saved）
                hasModules = result.text.length > 0;
                // 存储到每条消息（统一 floor：模块 + 非模块都走 appendGeneratorContent，新版本自动激活）
                if (hasModules) {
                    // 续写模式：prefix + 续写 → 覆盖指定版本（照搬 ST continue 的「原文+新增」拼接）
                    // ⚠️ 仅 pipeline 模式生效：续写种子由 aiCaller 在 pipeline 注入，raw 模式不续写、结果不能用 prefix 拼接。
                    const isContinueOverwrite = isContinueMode;
                    const storeText = isContinueOverwrite ? continuePrefix + result.text : result.text;
                    if (isSingle) {
                        const msg = messages[0];
                        if (isContinueOverwrite) {
                            const ok = writeGeneratorContent(msg.mesId, generatorName, msg.activeSwipeId, continueOverwriteSwipe, storeText);
                            if (ok) {
                                storedCount = 1;
                                if (!isModule) generatedContentCache.set(msg.mesId, generatorName, storeText);
                                debugLog(LOG_TAG, `楼层 ${msg.mesId} ${generatorName} 续写覆盖版本 ${continueOverwriteSwipe}（len=${storeText.length}）`);
                            } else {
                                errorLog(LOG_TAG, `楼层 ${msg.mesId} ${generatorName} 续写覆盖版本失败（楼层可能已不存在）`);
                                showToast(`楼层 ${msg.mesId} ${generatorName} 续写覆盖版本失败`, 'error');
                            }
                        } else {
                            const newId = appendGeneratorContent(msg.mesId, generatorName, msg.activeSwipeId, storeText, _buildVersionMeta(promptIds?.length ? promptIds : null, effectiveModuleDataAnchor, effectiveFloorAnchor, extraRefs));
                            if (newId >= 0) {
                                storedCount = 1;
                                if (!isModule) generatedContentCache.set(msg.mesId, generatorName, storeText);
                                debugLog(LOG_TAG, `楼层 ${msg.mesId} ${generatorName} 数据已存储（floor，innerSwipe=${newId}）`);
                            } else {
                                errorLog(LOG_TAG, `楼层 ${msg.mesId} ${generatorName} 数据写入失败（楼层可能已不存在）`);
                                showToast(`楼层 ${msg.mesId} ${generatorName} 数据写入失败`, 'error');
                            }
                        }
                    } else {
                        let savedCount = 0;
                        for (const msg of messages) {
                            const newId = appendGeneratorContent(msg.mesId, generatorName, msg.activeSwipeId, storeText, _buildVersionMeta(promptIds?.length ? promptIds : null, effectiveModuleDataAnchor, effectiveFloorAnchor, extraRefs));
                            if (newId >= 0) {
                                if (!isModule) generatedContentCache.set(msg.mesId, generatorName, storeText);
                                savedCount++;
                            } else {
                                errorLog(LOG_TAG, `楼层 ${msg.mesId} ${generatorName} 数据写入失败（楼层可能已不存在）`);
                            }
                        }
                        storedCount = savedCount;
                        if (savedCount < messages.length) {
                            showToast(`部分楼层 ${generatorName} 数据写入失败（成功 ${savedCount}/${messages.length}）`, 'error');
                        }
                        debugLog(LOG_TAG, `${savedCount}/${messages.length} 条消息 ${generatorName} 数据已存储（floor）`);
                    }
                } else {
                    debugLog(LOG_TAG, `AI 回复中未提取到 ${generatorName} 数据`);
                }
            }

            // ⚠️ 先移除运行中记录（在 push pending/通知刷新之前），避免「pending 行已出现、running 行延迟消失」
            _untrackRunningTask(runId);

            // ── 统一路径（2026-08-18）：勾选/不勾选弹面板走同一套逻辑 ──
            // 构造统一 debugData（不依赖 shouldShowDebug 块）
            const details = getCurrentChatDetails();
            const charName = details?.characterName || '';
            const chatName = details?.sessionName || '';
            const scope = isSingle
                ? `#${messages[0].mesId}`
                : `#${ids[0]}-${ids[ids.length - 1]}`;
            const titleBody = `${scope} - ${charName} / ${chatName}`;
            const titleLabel = isModule ? '生成调试' : `生成调试 [${generatorName}]`;
            const debugData = {
                title: `${titleLabel} ${titleBody}`,
                statusLabel: titleLabel,
                statusType: 'info',
                titleBody,
                mesIds: ids,
                mode,
                sentInfo,
                capturedPrompt: result.debug.prompt,
                response: result.text,
                extracted,
                apiUsed: result.debug.apiUsed,
                hasModules,
                storedCount,
                taskKey: taskKeys[0] || undefined,
                runId,
                endInfo: result.debug.endInfo,
            };

            // ⚠️ 空响应兜底：AI 调用成功但返回空文本（result.text 为空）时，
            //   不满足下方 pending 创建条件 → 生成记录面板无任何记录（用户看到「自动保存不成功且无记录」）。
            //   此处补一条 error 记录并提示，保证每次生成都在记录里可见。
            if (!result.text && isSingle && messages[0]) {
                const emptyMesId = messages[0].mesId;
                const emptyRecordId = _nextPendingId();
                const emptyContext = {
                    mesId: emptyMesId,
                    swipeId: messages[0].activeSwipeId,
                    generatorName,
                    isModule,
                    extracted: null,
                    text: '',
                    chatKey: taskChatKey,
                    recordId: emptyRecordId,
                    // 失败记录同样保留来源/锚点/引用，避免面板上番外来源被清空
                    promptIds: promptIds?.length ? promptIds : null,
                    floorAnchor: effectiveModuleDataAnchor,
                    floorAnchorFloor: effectiveFloorAnchor,
                    refs: extraRefs,
                };
                const emptyKey = _pendingKey(generatorName, emptyMesId);
                const emptyRecords = pendingResults.get(emptyKey) || [];
                emptyRecords.push({
                    id: emptyRecordId,
                    status: 'error',
                    createdAt: Date.now(),
                    context: emptyContext,
                    debugData: { ...debugData, error: 'AI 响应为空（未返回任何内容），未落盘', response: '' },
                });
                pendingResults.set(emptyKey, emptyRecords);
                _savePendingToStorage();
                window.dispatchEvent(new CustomEvent('ccore-pending-cleared', { detail: { generatorName, mesId: emptyMesId } }));
                showToast(`生成返回为空 #${emptyMesId} ${generatorName || 'modules'}，未保存`, 'error');
            }

            // 总是创建 pending 记录（单条成功有文本；多记录化：并发各占一条，互不覆盖）
            // 详情页操作回调由生成记录面板 buildRecordCallbacks 重建，无需在 debugData 上绑定。
            let openedRecordId = null;
            if (result.text && isSingle && messages[0]) {
                const mesId = messages[0].mesId;
                const recordId = _nextPendingId();
                const context = {
                    mesId,
                    swipeId: messages[0].activeSwipeId,
                    generatorName,
                    isModule,
                    extracted,
                    text: result.text,
                    chatKey: taskChatKey, // 生成归属聊天，保存校验用
                    recordId,            // 处理时只标记本条记录
                    promptIds,           // 本版来源提示词 id（写入 meta）
                    floorAnchor: effectiveModuleDataAnchor, // 本次 module_data 楼层锚点（null=原逻辑；数字=指定楼层）
                    floorAnchorFloor: effectiveFloorAnchor, // 锚点解析出的具体楼层（latest/current 也有实际楼层号）
                    refs: extraRefs,     // 本次引用的番外坐标（套娃番外「指向」）
                };
                const key = _pendingKey(generatorName, mesId);
                const records = pendingResults.get(key) || [];
                records.push({
                    id: recordId,
                    status: 'pending',
                    createdAt: Date.now(),
                    context,
                    debugData,
                });
                pendingResults.set(key, records);
                _savePendingToStorage();
                openedRecordId = recordId;

                // 自动保存（未勾选弹面板，autoSave=!shouldShowDebug）：仅当真正落盘成功才标记 saved
                // ⚠️ 存储依赖 hasModules / appendGeneratorContent 成功；落盘失败时保留 pending（可手动处理）
                //   _markPendingStatus 内部会 dispatch ccore-pending-cleared 通知面板刷新
                if (autoSave && storedCount > 0) {
                    _markPendingStatus(generatorName, mesId, recordId, 'saved', '自动存储');
                }
            }

            // 手动确认（shouldShowDebug）：打开生成记录面板详情等待保存/抛弃；
            // 自动保存（autoSave）：不弹窗，仅通知（面板已打开则静默刷新/切换运行中详情）
            if (shouldShowDebug) {
                // 新记录完成通知：面板已打开 → 静默刷新/切换运行中详情（不打断当前视图）；
                // 面板未打开 → notify 返回 false，此处再打开详情。
                const handledByPanel = window.notifyGenerationCompleted?.({
                    recordId: openedRecordId,
                    runId,
                    generatorName,
                    mesId: messages[0]?.mesId,
                    chatKey: taskChatKey,
                    status: 'pending',
                });
                if (!handledByPanel) {
                    // 打开完成记录详情（无记录时打开列表）
                    if (openedRecordId) {
                        window.openGenerationRecords?.({
                            view: 'detail',
                            recordId: openedRecordId,
                            filters: {
                                gen: generatorName,
                                char: charName,
                                chat: chatName,
                                floor: String(messages[0]?.mesId ?? ''),
                                status: 'all',
                            },
                        });
                    } else {
                        window.openGenerationRecords?.({ view: 'list' });
                    }
                }
            } else if (openedRecordId) {
                // 自动保存：面板已打开 → 通知刷新（运行中详情若正看该 runId 则切换为 saved 详情）
                window.notifyGenerationCompleted?.({
                    recordId: openedRecordId,
                    runId,
                    generatorName,
                    mesId: messages[0]?.mesId,
                    chatKey: taskChatKey,
                    status: 'saved',
                });
            }

            // 无论 shouldShowDebug 与否都清理运行中详情（用户可能手动打开过生成中面板）
            if (runId) window.closeRunningRecord?.(runId);
            if (genContextOpId !== null) _clearGenContextIfOwned(genContextOpId);
            // 成功：完整 debugData 写入任务（供后续「重新打开面板」显示真实结果）
            const successDebug = typeof debugData === 'object' ? debugData : null;
            for (const k of taskKeys) {
                taskRegistry.finish(k, 'success', successDebug);
                if (successDebug) taskRegistry.setDebugData(k, successDebug);
            }
            _untrackRunningTask(runId);
            // 生成完成 toast（全局通知；面板已打开时不打扰当前视图，仍提示）
            showToast(`生成完成 #${messages[0]?.mesId} ${generatorName || 'modules'}`, 'success');
            return {
                success: !!result.text,
                text: result.text,
                debug: result.debug,
                extracted,
                hasModules,
                storedCount,
            };
        } catch (err) {
            if (genContextOpId !== null) _clearGenContextIfOwned(genContextOpId);
            for (const k of taskKeys) taskRegistry.finish(k, 'error', { mesId: messages[0]?.mesId, generatorName, success: false, error: err.message });
            errorLog(LOG_TAG, `AI 生成失败:`, err);

            // ── 统一失败路径（2026-08-18）：无论是否勾选弹面板，失败/中止都创建 error 记录 ──
            const details = getCurrentChatDetails();
            const charName = details?.characterName || '';
            const chatName = details?.sessionName || '';
            const scope = isSingle
                ? `#${messages[0].mesId}`
                : `#${ids[0]}-${ids[ids.length - 1]}`;
            const titleBody = `${scope} - ${charName} / ${chatName}`;
            const titleLabel = isModule ? '生成失败' : `生成失败 [${generatorName}]`;

            // 从 err.debugInfo 读取 aiCaller 已捕获的提示词(API 失败时仍有值)
            const errDebug = err.debugInfo || {};

            const failDebugData = {
                title: `${titleLabel} ${titleBody}`,
                statusLabel: titleLabel,
                statusType: 'fail',
                titleBody,
                mesIds: ids,
                mode,
                sentInfo,
                capturedPrompt: errDebug.prompt || '',
                response: errDebug.response || `错误: ${err.message}`,
                extracted: isModule ? { modules: '' } : null,
                apiUsed: errDebug.apiUsed || {},
                hasModules: false,
                error: err.message,
                taskKey: taskKeys[0] || undefined,
                endInfo: errDebug.endInfo,
            };

            // 失败/中止也暂存为 error 记录（生成记录面板可查看失败详情），单条时创建；
            // ⚠️ 不再受 shouldShowDebug 限制——任何 pending 最后都会留下记录
            let failRecordId = null;
            if (isSingle && messages[0]) {
                const mesId = messages[0].mesId;
                failRecordId = _nextPendingId();
                const context = {
                    mesId,
                    swipeId: messages[0].activeSwipeId,
                    generatorName,
                    isModule,
                    extracted: null,
                    text: '',
                    chatKey: taskChatKey,
                    recordId: failRecordId,
                    // 失败/中止记录同样保留来源/锚点/引用，避免面板上番外来源被清空
                    promptIds: promptIds?.length ? promptIds : null,
                    floorAnchor: effectiveModuleDataAnchor,
                    floorAnchorFloor: effectiveFloorAnchor,
                    refs: extraRefs,
                };
                const key = _pendingKey(generatorName, mesId);
                const records = pendingResults.get(key) || [];
                records.push({
                    id: failRecordId,
                    status: 'error',
                    createdAt: Date.now(),
                    context,
                    debugData: failDebugData,
                });
                pendingResults.set(key, records);
                _savePendingToStorage();
            }

            // 新记录完成通知：面板已打开 → 静默刷新/切换运行中详情（不打断当前视图）
            const handledByPanel = window.notifyGenerationCompleted?.({
                recordId: failRecordId,
                runId,
                generatorName,
                mesId: messages[0]?.mesId,
                chatKey: taskChatKey,
                status: 'error',
            });

            // 仅勾选弹面板时打开失败详情（不勾选则静默留记录 + toast）
            if (shouldShowDebug && !handledByPanel) {
                if (failRecordId) {
                    window.openGenerationRecords?.({
                        view: 'detail',
                        recordId: failRecordId,
                        filters: {
                            gen: generatorName,
                            char: charName,
                            chat: chatName,
                            floor: String(messages[0]?.mesId ?? ''),
                            status: 'all',
                        },
                    });
                } else {
                    window.openGenerationRecords?.({ view: 'list' });
                }
            }

            // 无论 shouldShowDebug 与否都清理运行中详情（用户可能手动打开过生成中面板）
            if (runId) window.closeRunningRecord?.(runId);
            _untrackRunningTask(runId);

            // 生成失败 toast（全局通知；面板已打开时不打扰当前视图，仍提示）
            showToast(`生成失败 #${messages[0]?.mesId} ${generatorName || 'modules'}：${err.message || '未知错误'}`, 'error');

            return { success: false, text: '', debug: err.debugInfo || null, error: err.message, hasModules: false, storedCount: 0 };
        } finally {
            // ⚠️ 2026-08-25 finally 兜底：无论成功/失败/中止/回调抛错，若 onPrompt 未来得及清理，
            //   在此保证 async-alone 上下文一定归还。幂等（_clearGenContextIfOwned）+ 所有权判定，
            //   不会误清其他并发生成的上下文。
            if (genContextOpId !== null) _clearGenContextIfOwned(genContextOpId);
        }
    },
};

export default moduleAiGenerator;
