// src/features/year-fixer/YearFixer.js
// 「改日期 / 周几校验」核心逻辑（纯函数）。
//   改日期：按「年 / 年月 / 年月日」三种粒度批量替换；可选按新日期修正其后周几。
//   周几校验：扫描「完整日期 + 周几」中不匹配的项，并可批量修正。
//   2 位年份只在日期格式内识别（如 23年5月、23-05-01），不处理裸 2 位数字。
//   范围：每条消息的 mes / swipes / ccore（模块文本），不改 send_date 等系统字段。
//   UI 入口：阅读器「管理」tab 的「改年份 / 周几校验」子tab（chat-reader/ChatManager.js）。

// 完整日期（年-月-日）
const RE_YMD_DASH = /(?<!\d)(\d{4})([-/])(\d{1,2})([-/])(\d{1,2})/g;
const RE_YMD_CN = /(?<!\d)(\d{4})年(\d{1,2})月(\d{1,2})日/g;
// 年月
const RE_YM_DASH = /(?<!\d)(\d{4})([-/])(\d{1,2})(?!\d)/g;
const RE_YM_CN = /(?<!\d)(\d{4})年(\d{1,2})月/g;
// 纯 4 位年份（不夹在更长数字里）
const RE_YEAR = /(?<!\d)\d{4}(?!\d)/g;

// 2 位年份：仅在明确的日期上下文（19xx→四位场景外）
const RE_YMD_DASH_2 = /(?<!\d)(\d{2})([-/])(\d{1,2})([-/])(\d{1,2})/g;
const RE_YMD_CN_2 = /(?<!\d)(\d{2})年(\d{1,2})月(\d{1,2})日/g;
const RE_YM_CN_2 = /(?<!\d)(\d{2})年(\d{1,2})月/g;
const RE_YEAR_2 = /(?<!\d)(\d{2})(?=年|[-/]\d{1,2}[-/]\d{1,2})/g;

// 完整日期 + 周几（年可为 2 或 4 位）
const DATE_WEEKDAY_RE = /(?<!\d)(\d{4}|\d{2})(年|-|\/)(\d{1,2})(月|-|\/)(\d{1,2})日?([\s/]*)(周[一二三四五六日]|星期[一二三四五六日])/g;

/** 让新数字保持与原文相同的补零宽度（"05" → "06"，"5" → "6"） */
function padLike(origStr, n) {
    return origStr.length >= 2 ? String(n).padStart(2, '0') : String(n);
}

function pad2(n) {
    return String(n).padStart(2, '0');
}

function formatToken(yearStr, m, d) {
    if (d != null) return `${yearStr}-${pad2(m)}-${pad2(d)}`;
    if (m != null) return `${yearStr}-${pad2(m)}`;
    return String(yearStr);
}

/** 2 位年份按 20xx 计算星期（仅用于周几推算） */
function resolveYear(year) {
    return year < 100 ? 2000 + year : year;
}

function yearGroup(width) {
    return width === 2 ? '(\\d{2})' : '(\\d{4})';
}

function weekdayText(weekday) {
    return weekday.startsWith('星期') ? '星期' : '周';
}

/**
 * 解析用户输入的日期，支持 2023 / 23 / 2023-5 / 23-5 / 2023/5/1 / 2023年5月1日。
 * 注意：单独的 2 位年份（如 23）会被解析为 year 模式，但替换时只命中日期格式内的 23。
 * @returns {{y:number,m:number|null,d:number|null,mode:'year'|'ym'|'ymd',width:number,yearStr:string,token:string}|null}
 */
export function parseDateToken(input) {
    const raw = String(input ?? '').trim();
    if (!raw) return null;
    const norm = raw
        .replace(/年/g, '-')
        .replace(/月/g, '-')
        .replace(/日/g, '')
        .replace(/\//g, '-')
        .replace(/-+$/g, '');
    const m = norm.match(/^(\d{4}|\d{2})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/);
    if (!m) return null;
    const yearStr = m[1];
    const y = Number(yearStr);
    const mo = m[2] != null ? Number(m[2]) : null;
    const d = m[3] != null ? Number(m[3]) : null;
    if (mo != null && (mo < 1 || mo > 12)) return null;
    if (d != null && (d < 1 || d > 31)) return null;
    const mode = d != null ? 'ymd' : (mo != null ? 'ym' : 'year');
    return { y, m: mo, d, mode, width: yearStr.length, yearStr, token: formatToken(yearStr, mo, d) };
}

/**
 * 处理单个字符串：替换日期；可选按新日期修正其后的周几。
 * @returns {{value:string,count:number,weekdayCount:number}}
 */
function processString(str, oldP, newP, fixWeekday, apply) {
    let text = str;
    let count = 0;
    const outYear = newP.yearStr;

    if (oldP.mode === 'year') {
        // 4 位年份：所有位置；2 位年份：仅日期格式内（年 或 完整 YY-MM-DD）
        const tail = oldP.width === 2 ? '(?=年|[-/]\\d{1,2}[-/]\\d{1,2})' : '';
        const re = new RegExp(`(?<!\\d)${oldP.yearStr}(?!\\d)${tail}`, 'g');
        text = text.replace(re, (match) => {
            count++;
            return apply ? outYear : match;
        });
    } else if (oldP.mode === 'ym') {
        const dash = new RegExp(`(?<!\\d)${yearGroup(oldP.width)}([-/])(\\d{1,2})(?!\\d)`, 'g');
        text = text.replace(dash, (match, y, sep, mo) => {
            if (Number(y) !== oldP.y || Number(mo) !== oldP.m) return match;
            count++;
            return apply ? `${outYear}${sep}${padLike(mo, newP.m)}` : match;
        });
        const cn = new RegExp(`(?<!\\d)${yearGroup(oldP.width)}年(\\d{1,2})月`, 'g');
        text = text.replace(cn, (match, y, mo) => {
            if (Number(y) !== oldP.y || Number(mo) !== oldP.m) return match;
            count++;
            return apply ? `${outYear}年${padLike(mo, newP.m)}月` : match;
        });
    } else {
        const dash = new RegExp(`(?<!\\d)${yearGroup(oldP.width)}([-/])(\\d{1,2})([-/])(\\d{1,2})`, 'g');
        text = text.replace(dash, (match, y, s1, mo, s2, d) => {
            if (Number(y) !== oldP.y || Number(mo) !== oldP.m || Number(d) !== oldP.d) return match;
            count++;
            return apply ? `${outYear}${s1}${padLike(mo, newP.m)}${s2}${padLike(d, newP.d)}` : match;
        });
        const cn = new RegExp(`(?<!\\d)${yearGroup(oldP.width)}年(\\d{1,2})月(\\d{1,2})日`, 'g');
        text = text.replace(cn, (match, y, mo, d) => {
            if (Number(y) !== oldP.y || Number(mo) !== oldP.m || Number(d) !== oldP.d) return match;
            count++;
            return apply ? `${outYear}年${padLike(mo, newP.m)}月${padLike(d, newP.d)}日` : match;
        });
    }

    let weekdayCount = 0;
    if (apply && fixWeekday && count > 0) {
        text = text.replace(DATE_WEEKDAY_RE, (match, y, s1, mo, s2, d, gap, wd) => {
            const yy = Number(y);
            const mm = Number(mo);
            const dd = Number(d);
            const inScope = oldP.mode === 'year'
                ? yy === newP.y
                : (oldP.mode === 'ym'
                    ? (yy === newP.y && mm === newP.m)
                    : (yy === newP.y && mm === newP.m && dd === newP.d));
            if (!inScope) return match;
            const date = new Date(resolveYear(yy), mm - 1, dd);
            if (Number.isNaN(date.getTime())) return match;
            const actual = weekdayText(wd) + ['日', '一', '二', '三', '四', '五', '六'][date.getDay()];
            if (actual === wd) return match;
            weekdayCount++;
            return match.slice(0, match.length - wd.length) + actual;
        });
    }

    return { value: text, count, weekdayCount };
}

/** 递归处理字符串/数组/对象里的文本，聚合替换处数与周几修正处数 */
function transformStrings(value, oldP, newP, fixWeekday, apply) {
    if (typeof value === 'string') return processString(value, oldP, newP, fixWeekday, apply);
    if (Array.isArray(value)) {
        let count = 0;
        let weekdayCount = 0;
        const arr = value.map(v => {
            const r = transformStrings(v, oldP, newP, fixWeekday, apply);
            count += r.count;
            weekdayCount += r.weekdayCount;
            return r.value;
        });
        return { value: arr, count, weekdayCount };
    }
    if (value && typeof value === 'object') {
        let count = 0;
        let weekdayCount = 0;
        const out = {};
        for (const key of Object.keys(value)) {
            const r = transformStrings(value[key], oldP, newP, fixWeekday, apply);
            count += r.count;
            weekdayCount += r.weekdayCount;
            out[key] = r.value;
        }
        return { value: out, count, weekdayCount };
    }
    return { value, count: 0, weekdayCount: 0 };
}

/** 只计数、不构造副本 */
function countInValue(value, oldP) {
    if (typeof value === 'string') return processString(value, oldP, oldP, false, false).count;
    if (Array.isArray(value)) {
        let n = 0;
        for (const v of value) n += countInValue(v, oldP);
        return n;
    }
    if (value && typeof value === 'object') {
        let n = 0;
        for (const v of Object.values(value)) n += countInValue(v, oldP);
        return n;
    }
    return 0;
}

function extractSample(msg, needle) {
    const texts = [];
    if (typeof msg.mes === 'string') texts.push(msg.mes);
    if (Array.isArray(msg.swipes)) {
        for (const s of msg.swipes) if (typeof s === 'string') texts.push(s);
    }
    const pad = 15;
    for (const text of texts) {
        const idx = text.indexOf(needle);
        if (idx >= 0) {
            const start = Math.max(0, idx - pad);
            const end = Math.min(text.length, idx + needle.length + pad);
            return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
        }
    }
    return '';
}

/**
 * 扫描消息数组，列出出现过的日期 token（年 / 年月 / 年月日）及次数。
 * 4 位与 2 位年份都识别；2 位仅在日期格式内（年 或 完整 YY-MM-DD），不扫裸 2 位数。
 * 同一段完整日期会同时计入 ymd、ym、year 三个粒度（与替换影响范围一致）。
 * @returns {Array<{token:string,mode:'year'|'ym'|'ymd',count:number}>}
 */
export function scanDateTokensArray(messages) {
    const counts = new Map();
    const bump = (token, mode) => {
        const cur = counts.get(token);
        if (cur) cur.count++;
        else counts.set(token, { token, mode, count: 1 });
    };
    const okMD = (mo, d) => (mo >= 1 && mo <= 12) && (d == null || (d >= 1 && d <= 31));
    const scan = (value) => {
        if (typeof value === 'string') {
            let m;
            RE_YMD_DASH.lastIndex = 0;
            while ((m = RE_YMD_DASH.exec(value))) {
                if (okMD(Number(m[3]), Number(m[5]))) bump(formatToken(m[1], Number(m[3]), Number(m[5])), 'ymd');
            }
            RE_YMD_CN.lastIndex = 0;
            while ((m = RE_YMD_CN.exec(value))) {
                if (okMD(Number(m[2]), Number(m[3]))) bump(formatToken(m[1], Number(m[2]), Number(m[3])), 'ymd');
            }
            RE_YM_DASH.lastIndex = 0;
            while ((m = RE_YM_DASH.exec(value))) {
                if (okMD(Number(m[3]), null)) bump(formatToken(m[1], Number(m[3]), null), 'ym');
            }
            RE_YM_CN.lastIndex = 0;
            while ((m = RE_YM_CN.exec(value))) {
                if (okMD(Number(m[2]), null)) bump(formatToken(m[1], Number(m[2]), null), 'ym');
            }
            RE_YEAR.lastIndex = 0;
            while ((m = RE_YEAR.exec(value))) bump(m[0], 'year');

            // 2 位年份（仅日期格式内）
            RE_YMD_DASH_2.lastIndex = 0;
            while ((m = RE_YMD_DASH_2.exec(value))) {
                if (okMD(Number(m[3]), Number(m[5]))) bump(formatToken(m[1], Number(m[3]), Number(m[5])), 'ymd');
            }
            RE_YMD_CN_2.lastIndex = 0;
            while ((m = RE_YMD_CN_2.exec(value))) {
                if (okMD(Number(m[2]), Number(m[3]))) bump(formatToken(m[1], Number(m[2]), Number(m[3])), 'ymd');
            }
            RE_YM_CN_2.lastIndex = 0;
            while ((m = RE_YM_CN_2.exec(value))) {
                if (okMD(Number(m[2]), null)) bump(formatToken(m[1], Number(m[2]), null), 'ym');
            }
            RE_YEAR_2.lastIndex = 0;
            while ((m = RE_YEAR_2.exec(value))) bump(m[1], 'year');
            return;
        }
        if (Array.isArray(value)) { for (const v of value) scan(v); return; }
        if (value && typeof value === 'object') { for (const v of Object.values(value)) scan(v); }
    };
    if (Array.isArray(messages)) {
        for (const msg of messages) {
            if (!msg) continue;
            scan(msg.mes);
            scan(msg.swipes);
            if (msg.ccore && typeof msg.ccore === 'object') {
                const { sids: _skipSids, ...rest } = msg.ccore;
                if (Object.keys(rest).length > 0) scan(rest);
            }
        }
    }
    const modeOrder = { ymd: 0, ym: 1, year: 2 };
    return [...counts.values()].sort((a, b) =>
        b.count - a.count
        || modeOrder[a.mode] - modeOrder[b.mode]
        || b.token.localeCompare(a.token));
}

/**
 * 统计某日期（按粒度匹配）在各楼层的命中数与样例，用于预览。
 * @returns {{total:number, floors:Array<{mesId:number,count:number,sample:string}>}}
 */
export function scanDateOccurrences(messages, oldP) {
    const floors = [];
    let total = 0;
    if (!Array.isArray(messages)) return { total, floors };
    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        if (!msg) continue;
        let count = 0;
        if (typeof msg.mes === 'string') count += countInValue(msg.mes, oldP);
        count += countInValue(msg.swipes, oldP);
        if (msg.ccore && typeof msg.ccore === 'object') {
            const { sids: _skipSids, ...rest } = msg.ccore;
            if (Object.keys(rest).length > 0) count += countInValue(rest, oldP);
        }
        if (count > 0) {
            total += count;
            floors.push({ mesId: i, count, sample: extractSample(msg, String(oldP.yearStr)) });
        }
    }
    return { total, floors };
}

/**
 * 对消息数组就地执行日期替换（可选周几修正）。
 * @returns {{count:number, weekdayCount:number}}
 */
export function replaceDatesInChatArray(messages, oldP, newP, fixWeekday) {
    let count = 0;
    let weekdayCount = 0;
    if (!Array.isArray(messages)) return { count, weekdayCount };

    const merge = (r) => {
        count += r.count;
        weekdayCount += r.weekdayCount;
        return (r.count || r.weekdayCount) ? r.value : null;
    };

    for (const msg of messages) {
        if (!msg) continue;
        if (typeof msg.mes === 'string') {
            const next = merge(transformStrings(msg.mes, oldP, newP, fixWeekday, true));
            if (next !== null) msg.mes = next;
        }
        if (Array.isArray(msg.swipes)) {
            const next = merge(transformStrings(msg.swipes, oldP, newP, fixWeekday, true));
            if (next !== null) msg.swipes = next;
        }
        if (msg.ccore && typeof msg.ccore === 'object') {
            const { sids, ...rest } = msg.ccore;
            if (Object.keys(rest).length > 0) {
                const next = merge(transformStrings(rest, oldP, newP, fixWeekday, true));
                if (next !== null) {
                    msg.ccore = sids !== undefined ? { sids, ...next } : next;
                }
            }
        }
    }
    return { count, weekdayCount };
}

/* =====================================================
 * 周几校验：扫描 / 修正「完整日期 + 周几」不匹配项
 * ===================================================== */

/** 分析单个字符串里的日期-周几匹配情况；apply=true 时返回修正后的文本 */
function analyzeWeekdays(str, apply) {
    let count = 0;
    const samples = [];
    const text = str.replace(DATE_WEEKDAY_RE, (match, y, s1, mo, s2, d, gap, wd) => {
        const date = new Date(resolveYear(Number(y)), Number(mo) - 1, Number(d));
        if (Number.isNaN(date.getTime())) return match;
        const actual = weekdayText(wd) + ['日', '一', '二', '三', '四', '五', '六'][date.getDay()];
        if (actual === wd) return match;
        count++;
        if (!apply && samples.length < 50) {
            samples.push({
                dateText: match.slice(0, match.length - wd.length).trim(),
                written: wd,
                actual,
            });
        }
        return apply ? (match.slice(0, match.length - wd.length) + actual) : match;
    });
    return { text, count, samples };
}

/**
 * 扫描消息数组里「年月日 + 周几」不匹配的项。
 * @returns {{total:number, floors:Array<{mesId:number,count:number,samples:Array}>}}
 */
export function scanWeekdayMismatches(messages) {
    const floors = [];
    let total = 0;
    if (!Array.isArray(messages)) return { total, floors };

    const collect = (value, seen) => {
        if (typeof value === 'string') {
            const { samples } = analyzeWeekdays(value, false);
            for (const s of samples) {
                const key = `${s.dateText}|${s.written}`;
                if (!seen.has(key)) seen.set(key, s);
            }
            return;
        }
        if (Array.isArray(value)) { for (const v of value) collect(v, seen); return; }
        if (value && typeof value === 'object') { for (const v of Object.values(value)) collect(v, seen); }
    };

    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        if (!msg) continue;
        const seen = new Map();
        collect(msg.mes, seen);
        collect(msg.swipes, seen);
        if (msg.ccore && typeof msg.ccore === 'object') {
            const { sids: _skipSids, ...rest } = msg.ccore;
            if (Object.keys(rest).length > 0) collect(rest, seen);
        }
        if (seen.size > 0) {
            total += seen.size;
            floors.push({ mesId: i, count: seen.size, samples: [...seen.values()] });
        }
    }
    return { total, floors };
}

/**
 * 就地修正消息数组里所有不匹配的周几（只改已有周几，不补）。
 * @returns {{count:number}} count = 实际改写的字符串处数
 */
export function fixWeekdaysInChatArray(messages) {
    const counter = { count: 0 };
    if (!Array.isArray(messages)) return counter;

    const fix = (value) => {
        if (typeof value === 'string') {
            const r = analyzeWeekdays(value, true);
            counter.count += r.count;
            return r.text;
        }
        if (Array.isArray(value)) return value.map(v => fix(v));
        if (value && typeof value === 'object') {
            const out = {};
            for (const key of Object.keys(value)) out[key] = fix(value[key]);
            return out;
        }
        return value;
    };

    for (const msg of messages) {
        if (!msg) continue;
        if (typeof msg.mes === 'string') msg.mes = fix(msg.mes);
        if (Array.isArray(msg.swipes)) msg.swipes = fix(msg.swipes);
        if (msg.ccore && typeof msg.ccore === 'object') {
            const { sids, ...rest } = msg.ccore;
            if (Object.keys(rest).length > 0) {
                const fixed = fix(rest);
                msg.ccore = sids !== undefined ? { sids, ...fixed } : fixed;
            }
        }
    }
    return counter;
}
