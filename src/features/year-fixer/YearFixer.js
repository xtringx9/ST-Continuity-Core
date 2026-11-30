// src/features/year-fixer/YearFixer.js
// 「修改年份」核心逻辑（纯函数）。
//   用途：剧情里用错年份时，把聊天消息里的旧年份批量换成新年份；可选按新日期修正其后的周几。
//   范围：每条消息的 mes / swipes / ccore（模块文本），不改 send_date 等系统字段。
//   UI 入口：阅读器「管理」tab 的「改年份」子tab（chat-reader/ChatManager.js）。

// 日期 + 星期：2023-05-01 周一 / 2023/05/01 星期一 / 2023年05月01日 周一（日与星期间允许空白或「/」）
const DATE_WEEKDAY_RE = /(\d{4}|\d{2})(年|-|\/)(\d{1,2})(月|-|\/)(\d{1,2})日?([\s/]*)(周[一二三四五六日]|星期[一二三四五六日])/g;

/** 统计字符串中 target 出现次数（字面量，非正则） */
function countOccurrences(str, target) {
    if (!str || !target) return 0;
    let count = 0;
    let idx = 0;
    while ((idx = str.indexOf(target, idx)) !== -1) {
        count++;
        idx += target.length;
    }
    return count;
}

/** 递归统计字符串/数组/对象里 target 出现次数（只统计字符串叶子） */
function sumStrings(value, target) {
    if (typeof value === 'string') return countOccurrences(value, target);
    if (Array.isArray(value)) return value.reduce((n, v) => n + sumStrings(v, target), 0);
    if (value && typeof value === 'object') {
        return Object.values(value).reduce((n, v) => n + sumStrings(v, target), 0);
    }
    return 0;
}

/**
 * 处理单个字符串：先替换年份，再（可选）按新日期修正其后的周几。
 * 周几只处理日期年份等于新年份的情况（即刚被替换的那些日期）。
 * @returns {{value:string, yearCount:number, weekdayCount:number}}
 */
function processString(str, target, replacement, fixWeekday) {
    const yearCount = countOccurrences(str, target);
    let text = yearCount > 0 ? str.split(target).join(replacement) : str;
    let weekdayCount = 0;

    if (fixWeekday) {
        const newYearNum = parseInt(replacement, 10);
        text = text.replace(DATE_WEEKDAY_RE, (match, y, sep1, mo, sep2, d, gap, wd) => {
            if (parseInt(y, 10) !== newYearNum) return match;
            const date = new Date(parseInt(y, 10), parseInt(mo, 10) - 1, parseInt(d, 10));
            if (Number.isNaN(date.getTime())) return match;
            const chinese = ['日', '一', '二', '三', '四', '五', '六'][date.getDay()];
            const newWd = (wd.startsWith('星期') ? '星期' : '周') + chinese;
            if (newWd === wd) return match;
            weekdayCount++;
            return match.slice(0, match.length - wd.length) + newWd;
        });
    }

    return { value: text, yearCount, weekdayCount };
}

/** 递归处理字符串/数组/对象里的文本，聚合年份替换处数与周几修正处数 */
function transformStrings(value, target, replacement, fixWeekday) {
    if (typeof value === 'string') return processString(value, target, replacement, fixWeekday);
    if (Array.isArray(value)) {
        let yearCount = 0;
        let weekdayCount = 0;
        const arr = value.map(v => {
            const r = transformStrings(v, target, replacement, fixWeekday);
            yearCount += r.yearCount;
            weekdayCount += r.weekdayCount;
            return r.value;
        });
        return { value: arr, yearCount, weekdayCount };
    }
    if (value && typeof value === 'object') {
        let yearCount = 0;
        let weekdayCount = 0;
        const out = {};
        for (const key of Object.keys(value)) {
            const r = transformStrings(value[key], target, replacement, fixWeekday);
            yearCount += r.yearCount;
            weekdayCount += r.weekdayCount;
            out[key] = r.value;
        }
        return { value: out, yearCount, weekdayCount };
    }
    return { value, yearCount: 0, weekdayCount: 0 };
}

/** 取该楼层第一处命中的上下文片段（优先正文） */
function extractSample(msg, target) {
    const texts = [];
    if (typeof msg.mes === 'string') texts.push(msg.mes);
    if (Array.isArray(msg.swipes)) {
        for (const s of msg.swipes) if (typeof s === 'string') texts.push(s);
    }
    const pad = 15;
    for (const text of texts) {
        const idx = text.indexOf(target);
        if (idx >= 0) {
            const start = Math.max(0, idx - pad);
            const end = Math.min(text.length, idx + target.length + pad);
            return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
        }
    }
    return '';
}

/**
 * 扫描消息数组，返回命中总数与按楼层汇总的样例。
 * @param {Array} messages 消息对象数组（chat[]）
 * @param {string} target 旧年份
 * @returns {{total:number, floors:Array<{mesId:number,count:number,sample:string}>}}
 */
export function scanChatArray(messages, target) {
    const floors = [];
    let total = 0;
    if (!Array.isArray(messages)) return { total, floors };
    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        if (!msg) continue;
        let count = 0;
        if (typeof msg.mes === 'string') count += countOccurrences(msg.mes, target);
        count += sumStrings(msg.swipes, target);
        count += sumStrings(msg.ccore, target);
        if (count > 0) {
            total += count;
            floors.push({ mesId: i, count, sample: extractSample(msg, target) });
        }
    }
    return { total, floors };
}

/**
 * 对消息数组就地执行替换（年份 + 可选周几修正）。
 * @param {Array} messages 消息对象数组（chat[]），会被直接修改
 * @param {string} target 旧年份
 * @param {string} replacement 新年份
 * @param {boolean} fixWeekday 是否按日期修正周几
 * @returns {{yearTotal:number, weekdayTotal:number}}
 */
export function replaceChatArray(messages, target, replacement, fixWeekday) {
    let yearTotal = 0;
    let weekdayTotal = 0;
    if (!Array.isArray(messages)) return { yearTotal, weekdayTotal };

    const merge = (r) => {
        yearTotal += r.yearCount;
        weekdayTotal += r.weekdayCount;
        return (r.yearCount || r.weekdayCount) ? r.value : null;
    };

    for (const msg of messages) {
        if (!msg) continue;
        if (typeof msg.mes === 'string') {
            const next = merge(transformStrings(msg.mes, target, replacement, fixWeekday));
            if (next !== null) msg.mes = next;
        }
        if (Array.isArray(msg.swipes)) {
            const next = merge(transformStrings(msg.swipes, target, replacement, fixWeekday));
            if (next !== null) msg.swipes = next;
        }
        if (msg.ccore && typeof msg.ccore === 'object') {
            const next = merge(transformStrings(msg.ccore, target, replacement, fixWeekday));
            if (next !== null) msg.ccore = next;
        }
    }
    return { yearTotal, weekdayTotal };
}
