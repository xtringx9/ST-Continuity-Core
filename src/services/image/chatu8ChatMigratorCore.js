// src/services/image/chatu8ChatMigratorCore.js
// 智绘姬当前聊天文内图片 → 本插件楼层配图（chat[mesId].ccore.generators.images）纯迁移核心逻辑（零 ST 依赖）。

import { normalizeImagePlan } from './imagePlanModel.js';
import { serializeImagePlanToTags } from './imagePlanParser.js';
import {
    normalizeQuoteText,
    splitPlainTextToParagraphs,
    findAllQuoteMatches,
    computeAnchorForQuote,
} from './paragraphAnchor.js';

const MD5_LOOKUP = (() => {
    const arr = [];
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        arr[i] = c >>> 0;
    }
    return arr;
})();

const MD5_SHIFT = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);

/**
 * 计算与 CryptoJS.MD5(UTF-8) 一致的 32 位小写十六进制 MD5
 * @param {string} input
 * @returns {string}
 */
export function md5Utf8(input) {
    const str = String(input ?? '');
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
        const code = str.charCodeAt(i);
        if (code < 0x80) {
            bytes.push(code);
        } else if (code < 0x800) {
            bytes.push(0xC0 | (code >> 6), 0x80 | (code & 0x3F));
        } else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < str.length) {
            const low = str.charCodeAt(i + 1);
            if (low >= 0xDC00 && low <= 0xDFFF) {
                const combined = ((code - 0xD800) << 10) + (low - 0xDC00) + 0x10000;
                bytes.push(
                    0xF0 | (combined >> 18),
                    0x80 | ((combined >> 12) & 0x3F),
                    0x80 | ((combined >> 6) & 0x3F),
                    0x80 | (combined & 0x3F)
                );
                i += 1;
            } else {
                bytes.push(0xEF, 0xBF, 0xBD);
            }
        } else if (code >= 0xDC00 && code <= 0xDFFF) {
            bytes.push(0xEF, 0xBF, 0xBD);
        } else {
            bytes.push(
                0xE0 | (code >> 12),
                0x80 | ((code >> 6) & 0x3F),
                0x80 | (code & 0x3F)
            );
        }
    }

    const len = bytes.length;
    const padded = bytes.slice();
    padded.push(0x80);
    while (padded.length % 64 !== 56) padded.push(0);
    const low = (len * 8) >>> 0;
    const high = Math.floor(len / 0x20000000) >>> 0;
    for (let i = 0; i < 4; i++) padded.push((low >>> (8 * i)) & 0xFF);
    for (let i = 0; i < 4; i++) padded.push((high >>> (8 * i)) & 0xFF);

    let a0 = 0x67452301;
    let b0 = 0xEFCDAB89;
    let c0 = 0x98BADCFE;
    let d0 = 0x10325476;

    for (let chunkStart = 0; chunkStart < padded.length; chunkStart += 64) {
        const M = [];
        for (let j = 0; j < 16; j++) {
            M[j] = (
                (padded[chunkStart + j * 4]) |
                (padded[chunkStart + j * 4 + 1] << 8) |
                (padded[chunkStart + j * 4 + 2] << 16) |
                (padded[chunkStart + j * 4 + 3] << 24)
            ) >>> 0;
        }
        let A = a0;
        let B = b0;
        let C = c0;
        let D = d0;
        for (let i = 0; i < 64; i++) {
            let F;
            let g;
            if (i < 16) {
                F = (B & C) | (~B & D);
                g = i;
            } else if (i < 32) {
                F = (D & B) | (~D & C);
                g = (5 * i + 1) % 16;
            } else if (i < 48) {
                F = B ^ C ^ D;
                g = (3 * i + 5) % 16;
            } else {
                F = C ^ (B | ~D);
                g = (7 * i) % 16;
            }
            F = (F + A + MD5_K[i] + M[g]) >>> 0;
            const shift = MD5_SHIFT[i];
            F = (F << shift) | (F >>> (32 - shift));
            A = D;
            D = C;
            C = B;
            B = (B + F) >>> 0;
        }
        a0 = (a0 + A) >>> 0;
        b0 = (b0 + B) >>> 0;
        c0 = (c0 + C) >>> 0;
        d0 = (d0 + D) >>> 0;
    }

    const hex = [];
    for (const val of [a0, b0, c0, d0]) {
        for (let i = 0; i < 4; i++) {
            hex.push(((val >>> (i * 8)) & 0xFF).toString(16).padStart(2, '0'));
        }
    }
    return hex.join('');
}

function escapeRegex(s) {
    return String(s ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeTag(tag) {
    return String(tag || '').replace(/\s+/g, ' ').trim();
}

/**
 * 从楼层正文按出现顺序提取智绘姬 `<image>...</image>` 或裸 `startTag...endTag` 标记
 * @param {string} body
 * @param {{ startTag?: string, endTag?: string }} [options]
 * @returns {Array<{ raw: string, tag: string, start: number, end: number }>}
 */
export function extractChatu8TagsFromBody(body, { startTag = 'image###', endTag = '###' } = {}) {
    if (typeof body !== 'string' || !body) return [];
    const safeStart = startTag || 'image###';
    const safeEnd = endTag || '###';
    const escapedStart = escapeRegex(safeStart);
    const escapedEnd = escapeRegex(safeEnd);
    const pureTagRegex = new RegExp(`${escapedStart}([\\s\\S]*?)${escapedEnd}`);

    const tags = [];
    const imageBlockRegex = /<image>([\s\S]*?)<\/image>/g;
    let m;
    while ((m = imageBlockRegex.exec(body)) !== null) {
        const inner = m[1] || '';
        const innerMatch = inner.match(pureTagRegex);
        const raw = (innerMatch && innerMatch[1] && innerMatch[1].trim()) ? innerMatch[1].trim() : inner.trim();
        const tag = normalizeTag(raw);
        if (!tag) continue;
        tags.push({
            raw,
            tag,
            start: m.index,
            end: m.index + m[0].length,
        });
    }

    if (tags.length === 0) {
        const bareRegex = new RegExp(`${escapedStart}([\\s\\S]*?)${escapedEnd}`, 'g');
        while ((m = bareRegex.exec(body)) !== null) {
            const raw = String(m[1] || '').trim();
            const tag = normalizeTag(raw);
            if (!tag) continue;
            tags.push({
                raw,
                tag,
                start: m.index,
                end: m.index + m[0].length,
            });
        }
    }

    return tags;
}

/**
 * 清理正文中的 `<image>...</image>` 与裸 `startTag...endTag` 标记
 * @param {string} body
 * @param {{ startTag?: string, endTag?: string }} [options]
 * @returns {string}
 */
export function stripChatu8TagsFromBody(body, { startTag = 'image###', endTag = '###' } = {}) {
    if (typeof body !== 'string' || !body) return '';
    const safeStart = startTag || 'image###';
    const safeEnd = endTag || '###';
    const escapedStart = escapeRegex(safeStart);
    const escapedEnd = escapeRegex(safeEnd);
    const bareRegex = new RegExp(`${escapedStart}[\\s\\S]*?${escapedEnd}`, 'g');

    return body
        .replace(/<image>[\s\S]*?<\/image>/g, '')
        .replace(bareRegex, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/**
 * 解析提示词对应的 jiuguanStorage key（MD5 多候选 + change 文本回退）
 * @param {string} rawTag
 * @param {Object} storage
 * @param {{ startTag?: string, endTag?: string }} [options]
 * @returns {string}
 */
export function resolveChatu8StorageKey(rawTag, storage, { startTag = 'image###', endTag = '###' } = {}) {
    if (!rawTag || !storage || typeof storage !== 'object') return '';
    const safeStart = startTag || 'image###';
    const safeEnd = endTag || '###';
    const link = String(rawTag).trim().replace(/[《》]/g, c => (c === '《' ? '<' : '>')).replace(/\n/g, '');
    const unescaped = String(rawTag).trim().replace(/\\(.)/g, '$1').replace(/\n/g, '');
    const collapsed = normalizeTag(rawTag);
    const wrapped = `${safeStart}${rawTag}${safeEnd}`;

    const candidates = [link, unescaped, rawTag, collapsed, wrapped];
    for (const c of candidates) {
        if (!c) continue;
        const md5 = md5Utf8(c);
        if (storage[md5]) return md5;
    }

    for (const md5 of Object.keys(storage)) {
        const entry = storage[md5];
        if (entry?.change && normalizeTag(entry.change) === collapsed) {
            return md5;
        }
    }
    return '';
}

/**
 * 计算旧标记在清理后正文中的稳定段落锚点
 * @param {string} rawBody
 * @param {number} tagStartPos
 * @param {{ startTag?: string, endTag?: string }} [options]
 * @returns {{ quote: string, para: number, occurrence: number, at: 'before'|'after' }}
 */
export function computeMigratedSlotAnchor(rawBody, tagStartPos, { startTag = 'image###', endTag = '###' } = {}) {
    const cleanBody = stripChatu8TagsFromBody(rawBody, { startTag, endTag });
    const paragraphs = splitPlainTextToParagraphs(cleanBody);
    if (paragraphs.length === 0) {
        return { quote: '', para: 0, occurrence: 0, at: 'after' };
    }

    const prefixClean = stripChatu8TagsFromBody(String(rawBody || '').slice(0, Math.max(0, tagStartPos)), { startTag, endTag });
    const precedingParas = splitPlainTextToParagraphs(prefixClean);
    if (precedingParas.length === 0) {
        const firstText = normalizeQuoteText(paragraphs[0].text || '');
        const quote = firstText.slice(0, 64);
        const anchor = computeAnchorForQuote(paragraphs, quote, 'before', 0);
        return { quote: anchor.quote, para: anchor.para, occurrence: anchor.occurrence, at: 'before' };
    }

    const targetParaIdx = Math.min(precedingParas.length - 1, paragraphs.length - 1);
    const paraText = normalizeQuoteText(paragraphs[targetParaIdx]?.text || '');
    const quote = paraText.slice(0, 64);
    const hits = quote ? findAllQuoteMatches(paragraphs, quote) : [];
    const hitIdx = hits.findIndex(h => h.paraIndex === targetParaIdx);
    const occ = hitIdx >= 0 ? hitIdx : 0;
    const anchor = computeAnchorForQuote(paragraphs, quote, 'after', occ);
    return {
        quote: anchor.quote,
        para: anchor.matched ? anchor.para : targetParaIdx,
        occurrence: anchor.matched ? anchor.occurrence : 0,
        at: 'after',
    };
}

/**
 * 扫描聊天的智绘姬文内图（遍历全部外层 swipe 分支），生成按 (楼层, swipe) 汇总的迁移计划
 * @param {Array<Object>} chatMessages
 * @param {Object} chatu8Settings
 * @param {{ hasExistingPlanFn?: (mesId: number, outerSwipeId: number|string) => boolean, defaultSize?: string }} [options]
 * @returns {{ floors: Array<Object>, summary: { matchedFloors: number, totalBranches: number, nonActiveBranches: number, totalSlots: number, totalImages: number, missingImages: number, conflictFloors: number } }}
 */
export function planChatChatu8Migration(chatMessages = [], chatu8Settings = {}, {
    hasExistingPlanFn = null,
    defaultSize = '832x1216',
} = {}) {
    const messages = Array.isArray(chatMessages) ? chatMessages : [];
    const chatu8 = chatu8Settings && typeof chatu8Settings === 'object' ? chatu8Settings : {};
    const storage = chatu8.jiuguanStorage && typeof chatu8.jiuguanStorage === 'object' ? chatu8.jiuguanStorage : {};
    const startTag = chatu8.startTag || 'image###';
    const endTag = chatu8.endTag || '###';

    const floors = [];
    const matchedFloorSet = new Set();
    let nonActiveBranches = 0;
    let totalSlots = 0;
    let totalImages = 0;
    let missingImages = 0;
    let conflictFloors = 0;

    for (let mesId = 0; mesId < messages.length; mesId++) {
        const mes = messages[mesId];
        if (!mes) continue;
        const activeSwipeId = Number.isFinite(Number(mes.swipe_id)) ? Math.trunc(Number(mes.swipe_id)) : 0;
        const hasSwipesArr = Array.isArray(mes.swipes) && mes.swipes.length > 0;
        const branches = [];

        if (hasSwipesArr) {
            const swipeCount = mes.swipes.length;
            for (let sIdx = 0; sIdx < swipeCount; sIdx++) {
                const isActive = sIdx === activeSwipeId;
                const body = (isActive && typeof mes.mes === 'string' && mes.mes)
                    ? mes.mes
                    : (typeof mes.swipes[sIdx] === 'string' ? mes.swipes[sIdx] : '');
                if (!body) continue;
                branches.push({ outerSwipeId: sIdx, isActiveSwipe: isActive, swipeCount, rawBody: body });
            }
        } else {
            const body = typeof mes.mes === 'string' ? mes.mes : '';
            if (body) {
                branches.push({ outerSwipeId: activeSwipeId, isActiveSwipe: true, swipeCount: 1, rawBody: body });
            }
        }

        for (const branch of branches) {
            const { outerSwipeId, isActiveSwipe, swipeCount, rawBody } = branch;
            const tags = extractChatu8TagsFromBody(rawBody, { startTag, endTag });
            if (tags.length === 0) continue;

            const seenMd5 = new Set();
            const slots = [];
            for (const t of tags) {
                const md5 = resolveChatu8StorageKey(t.raw, storage, { startTag, endTag });
                if (!md5) {
                    missingImages += 1;
                    continue;
                }
                if (seenMd5.has(md5)) continue;
                seenMd5.add(md5);

                const entry = storage[md5];
                const rawImgs = Array.isArray(entry?.images) ? entry.images : [];
                if (rawImgs.length === 0) {
                    missingImages += 1;
                    continue;
                }

                const sortedImgs = rawImgs
                    .map((im, origIdx) => ({
                        uuid: String(im?.uuid || ''),
                        path: String(im?.path || '').trim(),
                        isVideo: Boolean(im?.isVideo),
                        date: Number(im?.date) || 0,
                        genParams: im?.genParams && typeof im.genParams === 'object' ? { ...im.genParams } : {},
                        origIdx,
                    }))
                    .filter(im => !im.isVideo && (im.path || im.uuid))
                    .sort((a, b) => a.date - b.date);

                if (sortedImgs.length === 0) continue;

                const rawIdx = typeof entry.index === 'number' && entry.index >= 0
                    ? Math.min(entry.index, sortedImgs.length - 1)
                    : sortedImgs.length - 1;

                const anchor = computeMigratedSlotAnchor(rawBody, t.start, { startTag, endTag });
                slots.push({
                    slotId: `s${slots.length + 1}`,
                    md5,
                    raw: t.raw,
                    tag: t.tag,
                    promptText: String(entry.change || t.raw || '').trim(),
                    anchor,
                    images: sortedImgs,
                    activeIndex: rawIdx,
                    defaultSize,
                });
            }

            if (slots.length === 0) continue;

            const hasExistingPlan = typeof hasExistingPlanFn === 'function'
                ? Boolean(hasExistingPlanFn(mesId, outerSwipeId))
                : Boolean((mes.ccore || mes.extra?.ccore)?.generators?.images?.[String(outerSwipeId)]);
            if (hasExistingPlan) conflictFloors += 1;

            matchedFloorSet.add(mesId);
            if (!isActiveSwipe) nonActiveBranches += 1;
            totalSlots += slots.length;
            const floorImgCount = slots.reduce((sum, s) => sum + s.images.length, 0);
            totalImages += floorImgCount;

            floors.push({
                key: `${mesId}:${outerSwipeId}`,
                mesId,
                outerSwipeId,
                isActiveSwipe,
                swipeCount,
                speaker: mes.is_user ? (mes.name || '用户') : (mes.name || '角色'),
                hasExistingPlan,
                rawBody,
                cleanedBody: stripChatu8TagsFromBody(rawBody, { startTag, endTag }),
                slots,
                imageCount: floorImgCount,
            });
        }
    }

    return {
        floors,
        summary: {
            matchedFloors: matchedFloorSet.size,
            totalBranches: floors.length,
            nonActiveBranches,
            totalSlots,
            totalImages,
            missingImages,
            conflictFloors,
        },
    };
}

/**
 * 将单个楼层/swipe 的迁移槽位与已独立上传（或去重复用）的 ccore 图片指针组装为标准 ImagePlan
 * @param {Object} floorPlan
 * @param {Array<Array<{ imageId: string, path: string, seed?: number|null, createdAt?: number }>>} uploadedBySlotIdx
 * @param {{ defaultSize?: string }} [options]
 * @returns {Object}
 */
export function buildMigratedImagePlan(floorPlan, uploadedBySlotIdx = [], { defaultSize = '832x1216' } = {}) {
    const slots = [];
    const srcSlots = Array.isArray(floorPlan?.slots) ? floorPlan.slots : [];

    for (let i = 0; i < srcSlots.length; i++) {
        const s = srcSlots[i];
        const imgs = Array.isArray(uploadedBySlotIdx[i]) ? uploadedBySlotIdx[i].filter(Boolean) : [];
        if (imgs.length === 0) continue;

        const actIdx = Math.max(0, Math.min(Number(s.activeIndex) || 0, imgs.length - 1));
        slots.push({
            slotId: `s${slots.length + 1}`,
            anchor: s.anchor || { quote: '', para: 0, occurrence: 0, at: 'after' },
            prompt: {
                scene: s.promptText || '',
                neg: '',
                nl: '',
                size: s.defaultSize || defaultSize,
                presetId: '',
                characters: [],
            },
            migratedFrom: {
                source: 'chatu8',
                md5: String(s.md5 || '').trim(),
                rawPrompt: String(s.promptText || '').trim(),
                originalTag: String(s.raw || '').trim(),
            },
            images: imgs,
            activeImageId: imgs[actIdx].imageId,
        });
    }

    const plan = normalizeImagePlan({
        version: '1.0.0',
        source: 'migrated',
        slots,
        text: '',
    }, { defaultSize });
    plan.text = serializeImagePlanToTags(plan);
    return plan;
}
