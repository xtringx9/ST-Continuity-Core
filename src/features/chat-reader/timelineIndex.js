// timelineIndex.js
// 阅读器「时间线」索引构建（v1）。
//
// 数据来源（逐楼层）：
//   1) 楼层已存的模块原文（chat[mesId].ccore.generators.modules，异步模式落点）；
//   2) 没有存量时回退到消息正文，用 parseNestedModules 解析 [模块名|k:v|...]。
// 处理：normalizeRawModule（变量名/兼容名归一）→ attachTimeToState（时间基准两阶段）
// → completeTimeToState（逐层补全）——直接复用现有管线纯函数，不自造解析器。
// 展示：仅白名单模块（globalSettings.timeline.moduleNames，默认 ['sum']）、仅 level 0。
//       某层无可用时间时继承上一层（时间线连续性）。

import configManager from '../../singleton/configManager.js';
import { parseNestedModules } from '../../core/moduleExtractor.js';
import { normalizeRawModule } from '../../core/pipeline/normalizeRawStep.js';
import { attachTimeToState, completeTimeToState } from '../../core/pipeline/timeCompletionStep.js';
import { parseTimeDetailed, completeTimeDataWithStandard } from '../../utils/timeParser.js';

const PARSERS = { parseTimeDetailed, completeTimeDataWithStandard };
const DEFAULT_TIMELINE_MODULES = ['sum'];

/** 白名单配置：数组或逗号分隔字符串 → 字符串数组 */
function normalizeNameList(value) {
    if (Array.isArray(value)) return value.map(v => String(v ?? '').trim()).filter(Boolean);
    if (typeof value === 'string') return value.split(',').map(s => s.trim()).filter(Boolean);
    return [];
}

/** 模块配置是否命中白名单（含兼容模块名） */
function configMatchesName(config, names) {
    if (!config) return false;
    if (names.has(config.name)) return true;
    const compat = config.compatibleModuleNames;
    if (Array.isArray(compat)) return compat.some(n => names.has(String(n ?? '').trim()));
    if (typeof compat === 'string') return compat.split(',').some(n => names.has(n.trim()));
    return false;
}

/**
 * 读取楼层已存的模块原文（异步存储落点）；无则返回 ''。
 * 历史聊天从文件加载的消息同样带 ccore（顶层键随消息序列化）。
 * @param {object} mes 消息对象
 * @returns {string}
 */
function readStoredModulesText(mes) {
    const generators = mes?.ccore?.generators ?? mes?.extra?.ccore?.generators;
    const modules = generators?.modules;
    if (!modules || typeof modules !== 'object') return '';
    const outerKey = String(mes.swipe_id ?? 0);
    const node = modules[outerKey] ?? modules[0];
    if (!node || typeof node !== 'object' || !node.swipes || typeof node.swipes !== 'object') return '';
    let inner = node.swipe_id;
    if (inner === undefined || inner === null || !Object.prototype.hasOwnProperty.call(node.swipes, String(inner))) {
        const ids = Object.keys(node.swipes).map(Number).filter(Number.isFinite);
        inner = ids.length ? Math.max(...ids) : 0;
    }
    return node.swipes[String(inner)] || '';
}

/** 取变量文本值（缺失 → ''） */
function pickField(variables, name) {
    const v = variables?.[name];
    if (v === undefined || v === null) return '';
    return typeof v === 'string' ? v.trim() : String(v);
}

function pad2(n) {
    return String(n).padStart(2, '0');
}

/** 由 timeData.startTime 生成日期分组 key（有星期则带上） */
function dayKeyOf(startTime) {
    const date = `${startTime.year}-${pad2(startTime.month)}-${pad2(startTime.day)}`;
    return startTime.weekday ? `${date} ${startTime.weekday}` : date;
}

/**
 * 构建时间线条目。
 * @param {Array} messages 当前阅读的消息数组（当前聊天或历史聊天）
 * @returns {Array<{mesId:number, moduleName:string, timeText:string, dayKey:string,
 *   level:number, loc:string, char:string, event:string, key:string}>}
 */
export function buildTimelineIndex(messages) {
    const list = Array.isArray(messages) ? messages : [];
    const allConfigs = configManager.getModules();
    const globalSettings = configManager.getGlobalSettings?.() || {};
    const whitelist = normalizeNameList(globalSettings?.timeline?.moduleNames);
    const names = new Set(whitelist.length ? whitelist : DEFAULT_TIMELINE_MODULES);

    const displayConfigs = allConfigs.filter(c => configMatchesName(c, names));
    if (displayConfigs.length === 0) return [];

    // 提取范围 = 显示模块 + 时间参考模块（保住基准，避免继承链断在基准层）
    const filterConfigs = [...displayConfigs];
    for (const config of allConfigs) {
        if (config.timeReferenceStandard === true && !filterConfigs.includes(config)) {
            filterConfigs.push(config);
        }
    }
    const displayNames = new Set(displayConfigs.map(c => c.name));

    // 1) 逐层解析 → 归一化
    const normalizedModules = [];
    for (let index = 0; index < list.length; index++) {
        const mes = list[index];
        if (!mes) continue;
        const stored = readStoredModulesText(mes);
        const text = stored || mes.mes || mes.content || '';
        if (!text || typeof text !== 'string') continue;

        let parsed;
        try {
            parsed = parseNestedModules(text);
        } catch {
            continue;
        }

        for (const moduleObj of parsed) {
            const normalized = normalizeRawModule({
                raw: moduleObj.raw,
                messageIndex: index,
                nestedInfo: { nestedVariables: moduleObj.nestedVariables || [] },
            }, filterConfigs);
            if (normalized) normalizedModules.push(normalized);
        }
    }
    if (normalizedModules.length === 0) return [];

    // 2) 时间：基准两阶段 + 逐层补全（复用管线纯函数）
    attachTimeToState(normalizedModules, filterConfigs, PARSERS);
    completeTimeToState(normalizedModules, filterConfigs, PARSERS);

    // 3) 时间继承 + 组装条目（先给所有模块标注时间，再按显示白名单/level 过滤）
    const entries = [];
    let prevTimeText = '';
    let prevDayKey = '';
    for (const module of normalizedModules) {
        const variables = module.variables || {};
        const rawTime = pickField(variables, 'time');
        const timeData = module.timeData;
        const start = timeData && timeData.isValid ? timeData.startTime : null;

        let timeText = rawTime || (timeData?.formattedString ? String(timeData.formattedString) : '');
        let dayKey = prevDayKey;
        if (start && start.year && start.month && start.day) {
            dayKey = dayKeyOf(start);
        } else if (!timeText) {
            // 本层无时间 → 继承上一层
            timeText = prevTimeText;
        }
        if (!timeText) timeText = '';
        prevTimeText = timeText;
        prevDayKey = dayKey;

        if (!displayNames.has(module.moduleName)) continue;

        const levelText = pickField(variables, 'level');
        const levelNum = Number.parseInt(levelText, 10);
        const level = Number.isFinite(levelNum) ? levelNum : 0;
        if (level > 0) continue;

        const loc = pickField(variables, 'loc');
        const char = pickField(variables, 'char');
        const event = pickField(variables, 'event');
        const key = pickField(variables, 'key');
        if (!loc && !char && !event && !key) continue;

        entries.push({
            mesId: module.messageIndex,
            moduleName: module.moduleName,
            timeText,
            dayKey: dayKey || '',
            level,
            loc,
            char,
            event,
            key,
        });
    }

    return entries;
}
