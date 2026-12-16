/**
 * 引用注入 —— 把提示词里的「引用占位宏」换成实际的番外正文
 *
 * 占位宏：{{ccore_gen_refs}}（兼容旧写法 {{ccore_msg_refs}}）
 * 只在提示词 refsMode='custom' 或弹窗里手动勾了引用时注入；否则清空占位宏。
 *
 * 与 resolvers.js 的区别：
 *  - resolvers.js 给 variableReplacer 注入的是「宏取值」（{{ccore_generator::X::refs}} 这种）；
 *  - 本文件是生成前对提示词正文做的占位替换（按提示词自己的 refsPrefix/refsSuffix 逐条包裹）。
 * 两者共用同一套坐标概念（generatorName + 楼层 + 外层 swipe + 内层版本）。
 */

import { chat } from '../../../../../../../script.js';
import { debugLog, warnLog } from '../../utils/logger.js';
import {
    readGeneratorContent,
    readGeneratorMeta,
    getActiveGeneratorSwipe,
    getGeneratorVersionIds,
} from '../floorModuleStore.js';
import { addGenerationContextExtraRef, addGenerationContextExternalRef } from '../generationContext.js';
import { applyFilters, getFiltersFor } from '../../shared/generatorContentRender.js';
import { materializeExternalRef } from '../foreignChatData.js';

const LOG_TAG = 'MacroReferences';

// 外部引用（跨聊天 module_data / 角色资料）预取缓存：key = externalPickKey(pick)，value = 待注入文本
// 不按次清空（并发生成时互不抹掉），同坐标重复生成时直接覆盖；条目过多时整体丢弃重建
const prefetchedExternalRefs = new Map();

/** 外部引用选择的唯一键（prefetch 与同步 resolve 用同一套键） */
function externalPickKey(pick) {
    if (pick.kind === 'moduleData') return `moduleData::${pick.charName}::${pick.chatFile}`;
    return `charProfile::${pick.charName}::${pick.chatFile || ''}::${JSON.stringify(pick.items || [])}`;
}

/** 归一化一条外部引用选择（非法/缺字段返回 null） */
function normalizeExternalPick(s) {
    if (!s || typeof s !== 'object') return null;
    if (s.kind === 'moduleData') {
        if (!s.charName || !s.chatFile) return null;
        return { kind: 'moduleData', charName: String(s.charName), chatFile: String(s.chatFile) };
    }
    if (s.kind === 'charProfile') {
        if (!s.charName || !Array.isArray(s.items) || s.items.length === 0) return null;
        return {
            kind: 'charProfile',
            charName: String(s.charName),
            chatFile: s.chatFile ? String(s.chatFile) : '',
            items: s.items.filter(x => x && typeof x === 'object').map(x => ({ ...x })),
        };
    }
    return null;
}

/**
 * 汇总本次要注入的引用选择（番外坐标 + 外部引用）。
 * 外部引用项：{ kind:'moduleData', charName, chatFile } | { kind:'charProfile', charName, chatFile, items }
 * @returns {Array}
 */
function collectRefPicks(targetMesId, currentGenName, selections = null, sourceInnerSwipeId) {
    const outerSwipeId = chat?.[targetMesId]?.swipe_id ?? 0;
    const picks = [];
    const hasVersionId = v => v !== null && v !== undefined && Number.isFinite(Number(v));
    const pushExternal = (s) => {
        const p = normalizeExternalPick(s);
        if (p) picks.push(p);
    };

    if (Array.isArray(selections) && selections.length > 0) {
        for (const s of selections) {
            if (!s || typeof s !== 'object') continue;
            if (s.kind) {
                pushExternal(s);
                continue;
            }
            if (!s.generatorName) continue;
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
        // 续写/番外：优先按「来源版本当初记录的引用」（meta.refs / meta.externalRefs）解析，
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
            const metaExternalRefs = Array.isArray(srcMeta?.externalRefs) ? srcMeta.externalRefs : [];
            for (const r of metaExternalRefs) pushExternal(r);
            if (picks.length > 0) {
                debugLog(LOG_TAG, `续写引用：按来源版本 ${sourceInnerSwipeId} 记录的 ${picks.length} 条引用解析`);
            }
        }
        // 来源版本没有记录引用（旧数据/该提示词未开引用）→ 保持原逻辑
        if (picks.length === 0) {
            picks.push({ generatorName: currentGenName, mesId: targetMesId, outerSwipeId, versionId: null });
        }
    }
    return picks;
}

/**
 * 预取本次生成用到的外部引用文本（moduleData / charProfile 需要异步读聊天文件 / 世界书）。
 * 必须在提示词组装（applyGenRefsToText / 宏展开）之前 await 调用；同步 resolveGenRefTexts 只读这里的缓存。
 * @param {number} targetMesId
 * @param {string} currentGenName
 * @param {Array|null} selections
 * @param {number} [sourceInnerSwipeId]
 * @returns {Promise<Map<string,string>>}
 */
export async function prefetchGenRefs(targetMesId, currentGenName, selections = null, sourceInnerSwipeId) {
    if (prefetchedExternalRefs.size > 50) prefetchedExternalRefs.clear();
    const picks = collectRefPicks(targetMesId, currentGenName, selections, sourceInnerSwipeId);
    for (const pick of picks) {
        if (!pick.kind) continue;
        const key = externalPickKey(pick);
        if (prefetchedExternalRefs.has(key)) continue;
        try {
            const text = await materializeExternalRef(pick);
            prefetchedExternalRefs.set(key, text || '');
        } catch (err) {
            warnLog(LOG_TAG, `外部引用加载失败（${pick.kind} ${pick.charName}${pick.chatFile ? ' / ' + pick.chatFile : ''}）：${err?.message || err}`);
            prefetchedExternalRefs.set(key, '');
        }
    }
    return prefetchedExternalRefs;
}

/** 是否含引用占位宏 */
export function hasGenRefsMacro(text) {
    return typeof text === 'string'
        && (text.includes('{{ccore_gen_refs}}') || text.includes('{{ccore_msg_refs}}'));
}

/** 把文本里的引用占位宏全部替换为 replacement */
export function replaceGenRefsMacro(text, replacement) {
    return String(text)
        .split('{{ccore_gen_refs}}').join(replacement)
        .split('{{ccore_msg_refs}}').join(replacement);
}

/**
 * 解析本次要注入的引用正文列表：
 * - 弹窗手动选了条目（selections 数组）→ 逐条按坐标取；
 * - 外部引用项（kind=moduleData/charProfile）→ 从 prefetchGenRefs 预取的缓存取文本；
 * - versionId 为 null → 生成时取该坐标的激活版本；若同时是当前生成内容且传了来源版本（番外/续写），用来源版本（同 {{ccore_msg_gen}}）；
 * - 没有 selection → 取当前生成内容在目标楼层的版本（有来源版本则用来源，否则激活版本）；
 * - 没有可用内容时返回空数组（占位宏被清空，不注入）。
 * 实际使用的坐标会记录到生成期 extraRefs / externalRefs（版本 meta 的「指向」，支持多条）。
 * @param {number} targetMesId
 * @param {string} currentGenName 当前正在生成的 generator（默认取它的版本）
 * @param {Array<{generatorName?:string, mesId?:number, outerSwipeId?:number, versionId?:number|null, kind?:string, charName?:string, chatFile?:string, items?:Array}>|null} selections
 * @param {number} [sourceInnerSwipeId] 来源版本（番外阅读器/续写指定）
 * @returns {string[]}
 */
export function resolveGenRefTexts(targetMesId, currentGenName, selections = null, sourceInnerSwipeId) {
    const outerSwipeId = chat?.[targetMesId]?.swipe_id ?? 0;
    const picks = collectRefPicks(targetMesId, currentGenName, selections, sourceInnerSwipeId);
    const hasVersionId = v => v !== null && v !== undefined && Number.isFinite(Number(v));
    const resolveDefaultVersion = (pick) => {
        const useSource = pick.generatorName === currentGenName
            && pick.mesId === targetMesId
            && typeof sourceInnerSwipeId === 'number';
        return useSource ? sourceInnerSwipeId : getActiveGeneratorSwipe(pick.mesId, pick.generatorName, pick.outerSwipeId);
    };
    const texts = [];
    for (const pick of picks) {
        if (pick.kind) {
            // 外部引用（跨聊天 module_data / 角色资料）：文本已在 prefetchGenRefs 预取
            const text = prefetchedExternalRefs.get(externalPickKey(pick)) || '';
            if (!text) {
                warnLog(LOG_TAG, `外部引用为空，已跳过：${pick.kind} ${pick.charName}${pick.chatFile ? ' / ' + pick.chatFile : ''}`);
                continue;
            }
            addGenerationContextExternalRef(pick);
            debugLog(LOG_TAG, `外部引用：${pick.kind} ${pick.charName}${pick.chatFile ? ' / ' + pick.chatFile : ''}（${text.length} 字符）`);
            texts.push(text);
            continue;
        }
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
 * 按提示词配置的 refsPrefix / refsSuffix 包裹每条引用正文。
 * 规则：前置文本后换行、后置文本前换行；空串不产生多余空行。
 * （{{ccore_gen_refs}} 与 {{ccore_generator::…::refs}} 共用，保证两条路径输出一致）
 * @param {string[]} texts 引用正文列表
 * @param {string} [prefix] 前置文本
 * @param {string} [suffix] 后置文本
 * @returns {string[]} 包裹后的文本列表
 */
export function wrapRefTexts(texts, prefix = '', suffix = '') {
    return texts.map(text => [prefix, text, suffix]
        .filter(part => typeof part === 'string' && part !== '')
        .join('\n'));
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
export function applyGenRefsToText(text, prompt, targetMesId, currentGenName, selections = null, sourceInnerSwipeId) {
    if (!hasGenRefsMacro(text)) return text;
    const manual = Array.isArray(selections) && selections.length > 0;
    if (prompt?.refsMode !== 'custom' && !manual) return replaceGenRefsMacro(text, '');
    const texts = resolveGenRefTexts(targetMesId, currentGenName, selections, sourceInnerSwipeId);
    if (texts.length === 0) return replaceGenRefsMacro(text, '');
    const joined = wrapRefTexts(texts, prompt?.refsPrefix, prompt?.refsSuffix).join('\n\n');
    return replaceGenRefsMacro(text, joined);
}
