// src/services/image/imagePlanParser.js
// 正文配图规划协议解析器（零 ST 依赖）：支持 <ccore_image>...</ccore_image>（兼容旧 <image>） + [scene|...] + [char|...]

import { parseImageSize } from '../../config/imageConfigTemplate.js';
import {
    PRESET_NONE_SENTINEL,
    normalizeGridPosition,
    normalizeSlot,
    normalizeImagePlan,
    CHAR_VIEWS,
    CHAR_HEAD_STATES,
    CHAR_STATES,
} from './imagePlanModel.js';
import {
    splitPlainTextToParagraphs,
    computeAnchorForQuote,
    findAllQuoteMatches,
} from './paragraphAnchor.js';

const SCENE_KNOWN_KEYS = new Set([
    'id', 'slot', 'slotid', 'pos', 'quote', 'at', 'occ', 'occurrence', 'size', 'preset', 'tags', 'scene', 'prompt', 'neg', 'uc', 'negative', 'nl',
]);
const CHAR_KNOWN_KEYS = new Set([
    'ref', 'char', 'name', 'outfit', 'clothes', 'costume', 'view', 'head', 'upper', 'lower', 'add', 'drop', 'at', 'pos', 'tags', 'prompt', 'uc', 'neg', 'negative',
]);

/**
 * 提取所有顶层方括号标签（做括号深度计数，确保 NAI 的 [weak tag] 降权语法不被提前截断）
 * @param {string} text
 * @returns {Array<{ tagName: string, inner: string, raw: string }>}
 */
export function extractBalancedBracketTags(text) {
    if (typeof text !== 'string' || !text) return [];
    const results = [];
    let i = 0;

    while (i < text.length) {
        if (text[i] !== '[') {
            i += 1;
            continue;
        }
        const start = i;
        let depth = 1;
        let j = i + 1;
        while (j < text.length && depth > 0) {
            if (text[j] === '[') depth += 1;
            else if (text[j] === ']') depth -= 1;
            j += 1;
        }
        if (depth !== 0) {
            // 未闭合的左括号，跳过继续扫描后续内容
            i += 1;
            continue;
        }
        const inner = text.slice(start + 1, j - 1);
        const pipeIdx = inner.indexOf('|');
        if (pipeIdx > 0) {
            const tagName = inner.slice(0, pipeIdx).trim().toLowerCase();
            if (/^[a-z0-9_-]+$/.test(tagName)) {
                results.push({
                    tagName,
                    inner,
                    raw: text.slice(start, j),
                });
                i = j;
                continue;
            }
        }
        i += 1;
    }

    return results;
}

/**
 * 解析 `[tagName|k1:v1|k2:v2]` 为键值对（只按首个 `:` 拆分，保护 `2::artist::` 等权重语法）
 * @param {string} innerContent
 * @param {Set<string>} knownKeys
 * @returns {Object<string, string>}
 */
export function parsePipeKeyValues(innerContent, knownKeys) {
    if (typeof innerContent !== 'string') return {};
    const firstPipe = innerContent.indexOf('|');
    if (firstPipe === -1) return {};

    const body = innerContent.slice(firstPipe + 1);
    const segments = body.split('|');
    const out = {};
    let lastKey = '';

    for (const rawSeg of segments) {
        const seg = rawSeg.trim();
        if (!seg) continue;

        const colonIdx = seg.indexOf(':');
        if (colonIdx > 0) {
            const candidateKey = seg.slice(0, colonIdx).trim().toLowerCase();
            if (/^[a-z_][a-z0-9_]*$/.test(candidateKey) && (!knownKeys || knownKeys.has(candidateKey))) {
                const value = seg.slice(colonIdx + 1).trim();
                out[candidateKey] = value;
                lastKey = candidateKey;
                continue;
            }
        }

        // 若段落不含合法 key:，拼回上一字段（兼容引用正文含 '|' 的情况）
        if (lastKey) {
            out[lastKey] = out[lastKey] ? `${out[lastKey]}|${seg}` : seg;
        }
    }

    return out;
}

function splitTagTokens(str) {
    if (typeof str !== 'string') return [];
    return [...new Set(str.split(',').map(s => s.trim()).filter(Boolean))];
}

function parseCharEntry(kv, warnings, blockIndex, resolveCharacterRef, resolveOutfitRef) {
    const refName = (kv.ref || kv.char || kv.name || '').trim();
    const tags = (kv.tags || kv.prompt || '').trim();
    const uc = (kv.uc || kv.neg || kv.negative || '').trim();
    const rawPos = (kv.at || kv.pos || '').trim();
    const pos = normalizeGridPosition(rawPos);
    if (rawPos && !pos) {
        warnings.push(`第 ${blockIndex} 张图的 [char] 坐标无效（${rawPos}），已忽略坐标`);
    }

    let ref = null;
    if (refName) {
        const viewRaw = (kv.view || 'front').trim().toLowerCase();
        const headRaw = (kv.head || 'on').trim().toLowerCase();
        const headVal = (headRaw === 'off' || headRaw === 'none' || headRaw === 'false' || headRaw === '0')
            ? 'off'
            : (CHAR_HEAD_STATES.includes(headRaw) ? headRaw : 'on');
        const upperRaw = (kv.upper || 'sfw').trim().toLowerCase();
        const lowerRaw = (kv.lower || 'sfw').trim().toLowerCase();
        let resolvedCharId = '';
        let resolvedName = refName;
        if (typeof resolveCharacterRef === 'function') {
            const resolved = resolveCharacterRef(refName);
            if (resolved && typeof resolved === 'object') {
                if (resolved.missing) {
                    warnings.push(`第 ${blockIndex} 张图引用的角色「${refName}」未在角色库中找到，将仅使用本幕 tags`);
                } else {
                    if (typeof resolved.charId === 'string' && resolved.charId.trim()) {
                        resolvedCharId = resolved.charId.trim();
                    }
                    if (typeof resolved.name === 'string' && resolved.name.trim()) {
                        resolvedName = resolved.name.trim();
                    }
                }
            }
        }
        let outfitVal = '';
        const rawOutfit = (kv.outfit || kv.clothes || kv.costume || '').trim();
        if (rawOutfit) {
            const lowerOutfit = rawOutfit.toLowerCase();
            if (lowerOutfit === 'none' || rawOutfit === '无' || rawOutfit === '不穿') {
                outfitVal = 'none';
            } else if (typeof resolveOutfitRef === 'function') {
                const resolvedOutfit = resolveOutfitRef(rawOutfit);
                if (resolvedOutfit && typeof resolvedOutfit === 'object') {
                    if (resolvedOutfit.missing) {
                        warnings.push(`第 ${blockIndex} 张图引用的服装「${rawOutfit}」未在服装库中找到，已保留原名`);
                        outfitVal = rawOutfit;
                    } else {
                        outfitVal = String(resolvedOutfit.name || rawOutfit).trim();
                    }
                } else {
                    outfitVal = rawOutfit;
                }
            } else {
                outfitVal = rawOutfit;
            }
        }
        ref = {
            charId: resolvedCharId,
            name: resolvedName,
            outfit: outfitVal,
            view: CHAR_VIEWS.includes(viewRaw) ? viewRaw : 'front',
            head: headVal,
            upper: CHAR_STATES.includes(upperRaw) ? upperRaw : 'sfw',
            lower: CHAR_STATES.includes(lowerRaw) ? lowerRaw : 'sfw',
            add: splitTagTokens(kv.add || ''),
            drop: splitTagTokens(kv.drop || ''),
        };
    }

    if (!ref && !tags && !uc) return null;
    return { ref, pos, tags, uc };
}

function resolvePresetField(rawPreset, resolvePresetId, warnings, blockIndex) {
    const trimmed = String(rawPreset || '').trim();
    if (!trimmed) return '';
    const lower = trimmed.toLowerCase();
    if (lower === 'none' || trimmed === '无' || trimmed === '不使用') {
        return PRESET_NONE_SENTINEL;
    }
    if (typeof resolvePresetId === 'function') {
        const resolved = resolvePresetId(trimmed);
        if (resolved && typeof resolved === 'object') {
            if (resolved.missing) {
                warnings.push(`第 ${blockIndex} 张图引用的预设「${trimmed}」未在预设源中找到，已保留原名`);
            }
            return resolved.id || trimmed;
        }
        if (typeof resolved === 'string' && resolved.trim()) {
            return resolved.trim();
        }
    }
    return trimmed;
}

function extractImageBlocks(rawText) {
    const blocks = [];
    const ccoreTagRegex = /<ccore_image(?:\s[^>]*)?>([\s\S]*?)<\/ccore_image>/gi;
    let match;
    while ((match = ccoreTagRegex.exec(rawText)) !== null) {
        if (match[1] && match[1].trim()) {
            blocks.push(match[1]);
        }
    }
    if (blocks.length > 0) return blocks;

    // 向下兼容旧版 <image>...</image>
    const legacyTagRegex = /<image(?:\s[^>]*)?>([\s\S]*?)<\/image>/gi;
    while ((match = legacyTagRegex.exec(rawText)) !== null) {
        if (match[1] && match[1].trim()) {
            blocks.push(match[1]);
        }
    }
    if (blocks.length > 0) return blocks;

    // 兜底：无外层标签包裹时，识别顶层 [image|...] 或按 [scene|...] 分组
    const tags = extractBalancedBracketTags(rawText);
    const hasSceneOrImage = tags.some(t => t.tagName === 'scene' || t.tagName === 'image');
    if (!hasSceneOrImage) return [];

    let currentGroup = [];
    for (const t of tags) {
        if (t.tagName === 'image') {
            if (currentGroup.length > 0) {
                blocks.push(currentGroup.map(x => x.raw).join('\n'));
                currentGroup = [];
            }
            blocks.push(t.raw);
        } else if (t.tagName === 'scene') {
            if (currentGroup.length > 0) {
                blocks.push(currentGroup.map(x => x.raw).join('\n'));
            }
            currentGroup = [t];
        } else if (t.tagName === 'char' && currentGroup.length > 0) {
            currentGroup.push(t);
        }
    }
    if (currentGroup.length > 0) {
        blocks.push(currentGroup.map(x => x.raw).join('\n'));
    }

    return blocks;
}

/**
 * 解析规划 AI 输出文本为结构化 Slot 数组，并计算正文锚点（para / occurrence）
 * @param {string} rawText
 * @param {Object} [options]
 * @param {Array} [options.paragraphs] - 已切好的段落数组（优先）
 * @param {string} [options.messageText=''] - 无 paragraphs 时用纯文本切段兜底
 * @param {string} [options.defaultSize='832x1216']
 * @param {(presetNameOrId: string) => (string|{ id?: string, missing?: boolean }|null)} [options.resolvePresetId]
 * @param {(refName: string) => ({ charId?: string, name?: string, missing?: boolean }|null)} [options.resolveCharacterRef]
 * @returns {{ slots: Array, warnings: string[], errors: string[], blockCount: number }}
 */
export function parseImagePlanText(rawText, options = {}) {
    const warnings = [];
    const errors = [];
    const text = typeof rawText === 'string' ? rawText.trim() : '';
    if (!text) {
        errors.push('规划文本为空');
        return { slots: [], warnings, errors, blockCount: 0 };
    }

    const defaultDims = parseImageSize(options.defaultSize || '832x1216', { width: 832, height: 1216 });
    const defaultSize = `${defaultDims.width}x${defaultDims.height}`;
    const paragraphs = Array.isArray(options.paragraphs)
        ? options.paragraphs
        : splitPlainTextToParagraphs(options.messageText || '');

    const rawBlocks = extractImageBlocks(text);
    if (rawBlocks.length === 0) {
        errors.push('未检测到有效的 <ccore_image>...</ccore_image> 或 [scene|...] 配图标签');
        return { slots: [], warnings, errors, blockCount: 0 };
    }

    const slots = [];
    const autoQuoteCount = new Map();
    const usedSlotIds = new Set();
    const explicitSlotIds = [];
    const explicitIdRe = /^[a-zA-Z0-9_-]{1,32}$/;

    // 预解析各块标签，第一遍先预留所有显式声明的 id，防止靠前的无 id 新块抢占靠后旧块的 slotId
    const parsedBlocks = [];
    for (let idx = 0; idx < rawBlocks.length; idx++) {
        const blockNo = idx + 1;
        const tags = extractBalancedBracketTags(rawBlocks[idx]);
        const sceneTag = tags.find(t => t.tagName === 'scene') || tags.find(t => t.tagName === 'image');
        if (!sceneTag) {
            warnings.push(`第 ${blockNo} 个 <ccore_image> 块缺少 [scene|...] 标签，已跳过`);
            continue;
        }
        const sceneKv = parsePipeKeyValues(sceneTag.inner, SCENE_KNOWN_KEYS);
        const rawExplicitId = String(sceneKv.id || sceneKv.slot || sceneKv.slotid || '').trim();
        let reservedId = '';
        if (rawExplicitId && explicitIdRe.test(rawExplicitId) && !usedSlotIds.has(rawExplicitId)) {
            reservedId = rawExplicitId;
            usedSlotIds.add(rawExplicitId);
        }
        parsedBlocks.push({ blockNo, tags, sceneKv, reservedId });
    }

    const allocateSlotId = (reservedId) => {
        if (reservedId) {
            explicitSlotIds.push(reservedId);
            return reservedId;
        }
        let n = 1;
        while (usedSlotIds.has(`s${n}`)) n += 1;
        const generated = `s${n}`;
        usedSlotIds.add(generated);
        return generated;
    };

    for (const block of parsedBlocks) {
        const { blockNo, tags, sceneKv, reservedId } = block;
        const charTags = tags.filter(t => t.tagName === 'char');
        const characters = charTags
            .map(ct => parseCharEntry(parsePipeKeyValues(ct.inner, CHAR_KNOWN_KEYS), warnings, blockNo, options.resolveCharacterRef, options.resolveOutfitRef))
            .filter(Boolean);

        const sceneTags = (sceneKv.tags || sceneKv.scene || sceneKv.prompt || '').trim();
        const sceneNeg = (sceneKv.neg || sceneKv.uc || sceneKv.negative || '').trim();
        const sceneNl = (sceneKv.nl || '').trim();

        if (!sceneTags && characters.length === 0) {
            warnings.push(`第 ${blockNo} 个 <ccore_image> 块未包含有效画面提示词或角色，已跳过`);
            continue;
        }

        const quote = (sceneKv.pos || sceneKv.quote || '').trim();
        const atRaw = (sceneKv.at || 'after').trim().toLowerCase();
        const at = atRaw === 'before' ? 'before' : 'after';

        let preferredOcc;
        const rawOcc = sceneKv.occurrence ?? sceneKv.occ;
        if (rawOcc !== undefined && rawOcc !== '') {
            const occNum = Number(rawOcc);
            if (Number.isInteger(occNum) && occNum >= 0) {
                preferredOcc = occNum;
            }
        } else if (quote) {
            const seenCount = autoQuoteCount.get(quote) || 0;
            preferredOcc = seenCount;
            autoQuoteCount.set(quote, seenCount + 1);
        }

        const anchorCalc = computeAnchorForQuote(paragraphs, quote, at, preferredOcc);
        if (quote && paragraphs.length > 0 && !anchorCalc.matched) {
            const hits = findAllQuoteMatches(paragraphs, quote);
            if (hits.length === 0) {
                warnings.push(`第 ${blockNo} 张图定位句未在当前正文段落中找到，将回退至末尾（${quote.slice(0, 20)}）`);
            }
        }

        const sizeDims = sceneKv.size ? parseImageSize(sceneKv.size, defaultDims) : defaultDims;
        const presetId = resolvePresetField(sceneKv.preset || '', options.resolvePresetId, warnings, blockNo);
        const slotId = allocateSlotId(reservedId);

        const slot = normalizeSlot({
            slotId,
            anchor: {
                quote: anchorCalc.quote,
                para: anchorCalc.para,
                occurrence: anchorCalc.occurrence,
                at: anchorCalc.at,
            },
            prompt: {
                scene: sceneTags,
                neg: sceneNeg,
                nl: sceneNl,
                size: `${sizeDims.width}x${sizeDims.height}`,
                presetId,
                characters,
            },
            images: [],
            activeImageId: '',
        }, { index: slots.length, defaultSize });

        slots.push(slot);
    }

    if (slots.length === 0 && errors.length === 0) {
        errors.push('所有配图块均无效，未生成可用槽位');
    }

    return {
        slots,
        warnings,
        errors,
        blockCount: rawBlocks.length,
        explicitSlotIds,
    };
}

/**
 * 格式化配图方案摘要文本（供生成记录面板查看）
 * @param {Object} plan
 * @returns {string}
 */
export function formatImagePlanSummary(plan) {
    const slots = Array.isArray(plan?.slots) ? plan.slots : [];
    if (slots.length === 0) return '（无有效配图槽位）';

    return slots.map((slot, idx) => {
        const anchor = slot.anchor || {};
        const prompt = slot.prompt || {};
        const chars = Array.isArray(prompt.characters) ? prompt.characters : [];
        const imgCount = Array.isArray(slot.images) ? slot.images.length : 0;
        const lines = [
            `[${idx + 1}] ${slot.slotId || `s${idx + 1}`} · 段落 #${(anchor.para ?? 0) + 1} (${anchor.at === 'before' ? '段前' : '段后'}) · ${prompt.size || '832x1216'} · 已出图 ${imgCount} 张`,
        ];
        if (anchor.quote) lines.push(`  定位: ${anchor.quote}`);
        if (prompt.presetId) lines.push(`  预设: ${prompt.presetId}`);
        if (prompt.scene) lines.push(`  场景: ${prompt.scene}`);
        if (prompt.neg) lines.push(`  负面: ${prompt.neg}`);
        chars.forEach((ch, ci) => {
            const refTag = ch.ref ? ` [ref:${ch.ref.name || ch.ref.charId}${ch.ref.outfit ? `|outfit:${ch.ref.outfit}` : ''}]` : '';
            lines.push(`  角色${ci + 1}${refTag}${ch.pos ? ` (${ch.pos})` : ''}: ${ch.tags || '(空)'}${ch.uc ? ` | uc: ${ch.uc}` : ''}`);
        });
        return lines.join('\n');
    }).join('\n\n');
}

/**
 * 将结构化配图方案序列化为 <ccore_image>...</ccore_image> + [scene|...]/[char|...] 文本（供编辑器展示与往返解析）
 * @param {Object} plan
 * @returns {string}
 */
export function serializeImagePlanToTags(plan) {
    const slots = Array.isArray(plan?.slots) ? plan.slots : [];
    if (slots.length === 0) return '';

    const san = (s) => String(s ?? '').replace(/\r?\n+/g, ' ').trim();

    return slots.map((slot) => {
        const anchor = slot?.anchor || {};
        const prompt = slot?.prompt || {};
        const sceneParts = ['scene'];
        const slotId = san(slot?.slotId);
        if (slotId) sceneParts.push(`id:${slotId}`);

        const quote = san(anchor.quote);
        if (quote) sceneParts.push(`pos:${quote}`);
        if (anchor.at === 'before') sceneParts.push('at:before');
        else sceneParts.push('at:after');
        if (Number.isInteger(anchor.occurrence) && anchor.occurrence > 0) {
            sceneParts.push(`occ:${anchor.occurrence}`);
        }
        const size = san(prompt.size);
        if (size) sceneParts.push(`size:${size}`);
        if (prompt.presetId === PRESET_NONE_SENTINEL) {
            sceneParts.push('preset:none');
        } else if (san(prompt.presetId)) {
            sceneParts.push(`preset:${san(prompt.presetId)}`);
        }
        if (san(prompt.scene)) sceneParts.push(`tags:${san(prompt.scene)}`);
        if (san(prompt.neg)) sceneParts.push(`uc:${san(prompt.neg)}`);
        if (san(prompt.nl)) sceneParts.push(`nl:${san(prompt.nl)}`);

        const lines = ['<ccore_image>', `[${sceneParts.join('|')}]`];
        const chars = Array.isArray(prompt.characters) ? prompt.characters : [];
        for (const ch of chars) {
            if (!ch || typeof ch !== 'object') continue;
            const cParts = ['char'];
            if (ch.ref && (ch.ref.name || ch.ref.charId)) {
                cParts.push(`ref:${san(ch.ref.name || ch.ref.charId)}`);
                if (san(ch.ref.outfit)) cParts.push(`outfit:${san(ch.ref.outfit)}`);
                if (ch.ref.view && ch.ref.view !== 'front') cParts.push(`view:${ch.ref.view}`);
                if (ch.ref.head && ch.ref.head !== 'on') cParts.push(`head:${ch.ref.head}`);
                if (ch.ref.upper && ch.ref.upper !== 'sfw') cParts.push(`upper:${ch.ref.upper}`);
                if (ch.ref.lower && ch.ref.lower !== 'sfw') cParts.push(`lower:${ch.ref.lower}`);
                if (Array.isArray(ch.ref.add) && ch.ref.add.length > 0) {
                    cParts.push(`add:${ch.ref.add.map(san).filter(Boolean).join(', ')}`);
                }
                if (Array.isArray(ch.ref.drop) && ch.ref.drop.length > 0) {
                    cParts.push(`drop:${ch.ref.drop.map(san).filter(Boolean).join(', ')}`);
                }
            }
            if (san(ch.pos)) cParts.push(`at:${san(ch.pos)}`);
            if (san(ch.tags)) cParts.push(`tags:${san(ch.tags)}`);
            if (san(ch.uc)) cParts.push(`uc:${san(ch.uc)}`);
            if (cParts.length > 1) lines.push(`[${cParts.join('|')}]`);
        }
        lines.push('</ccore_image>');
        return lines.join('\n');
    }).join('\n\n');
}

/**
 * 纯函数：编辑配图文本重新解析后，将旧槽位中的已生成图片指针与 migratedFrom 元数据精准迁回新槽位。
 * 优先级：1) 显式 slotId 精确匹配 → 2) 非空 anchor.quote 匹配 → 3) 无显式 id 且数量一致时同位置索引兜底。
 * @param {Array<Object>} parsedSlots
 * @param {Array<Object>} prevSlots
 * @param {{ explicitSlotIds?: string[]|Set<string> }} [options]
 * @returns {Array<Object>}
 */
export function preserveImagesOnEditedSlots(parsedSlots = [], prevSlots = [], { explicitSlotIds = null } = {}) {
    const nextList = Array.isArray(parsedSlots) ? parsedSlots : [];
    const oldList = Array.isArray(prevSlots) ? prevSlots : [];
    if (oldList.length === 0) return nextList;

    const hasExplicitMeta = Array.isArray(explicitSlotIds) || explicitSlotIds instanceof Set;
    const explicitSet = hasExplicitMeta ? new Set(explicitSlotIds) : null;

    const matchedPrevIdx = new Array(nextList.length).fill(-1);
    const consumedPrev = new Set();

    // 1. 精确 slotId 匹配（若提供了 explicitSlotIds，仅对文本中显式声明过 id 的槽位做 ID 绑定，防止新插入无 id 槽位误吞旧图）
    for (let i = 0; i < nextList.length; i++) {
        const sid = String(nextList[i]?.slotId || '').trim();
        if (!sid) continue;
        if (explicitSet && !explicitSet.has(sid)) continue;
        const pIdx = oldList.findIndex((p, j) => !consumedPrev.has(j) && p && String(p.slotId || '').trim() === sid);
        if (pIdx >= 0) {
            matchedPrevIdx[i] = pIdx;
            consumedPrev.add(pIdx);
        }
    }

    // 2. 非空 anchor.quote 匹配
    for (let i = 0; i < nextList.length; i++) {
        if (matchedPrevIdx[i] >= 0) continue;
        const quote = String(nextList[i]?.anchor?.quote || '').trim();
        if (!quote) continue;
        const pIdx = oldList.findIndex((p, j) => !consumedPrev.has(j) && p && String(p.anchor?.quote || '').trim() === quote);
        if (pIdx >= 0) {
            matchedPrevIdx[i] = pIdx;
            consumedPrev.add(pIdx);
        }
    }

    // 3. 兼容无显式 id 的旧文本：仅当文本未声明任何显式 id 且槽位数量不变时按索引兜底
    if ((!explicitSet || explicitSet.size === 0) && nextList.length === oldList.length) {
        for (let i = 0; i < nextList.length; i++) {
            if (matchedPrevIdx[i] >= 0) continue;
            if (!consumedPrev.has(i) && oldList[i]) {
                matchedPrevIdx[i] = i;
                consumedPrev.add(i);
            }
        }
    }

    return nextList.map((slot, i) => {
        const pIdx = matchedPrevIdx[i];
        if (pIdx < 0) return slot;
        const prev = oldList[pIdx];
        const merged = {
            ...slot,
            images: Array.isArray(prev.images) ? prev.images : [],
            activeImageId: prev.activeImageId || '',
        };
        if (prev.migratedFrom && !merged.migratedFrom) {
            merged.migratedFrom = { ...prev.migratedFrom };
        }
        return merged;
    });
}

/**
 * 纯函数：将 sourcePlan 的全部槽位追加合并进 targetPlan（自动重编不冲突 slotId，保留全部既有图片，并默认去重）
 * - 含图槽位：跳过已存在于 targetPlan 或前面已合并槽位里的相同图片路径；若槽位内所有图片均重复则跳过整个槽位
 * - 空槽位：跳过与已有槽位（锚点+正/反提示词+角色签名）完全相同的重复空槽位
 * @param {Object} targetPlan
 * @param {Object} sourcePlan
 * @param {{ defaultSize?: string, dedupe?: boolean }} [options]
 * @returns {{ plan: Object, addedCount: number, skippedCount: number }}
 */
export function mergeImagePlansCore(targetPlan, sourcePlan, { defaultSize = '832x1216', dedupe = true } = {}) {
    const normTarget = normalizeImagePlan(targetPlan || {}, { defaultSize });
    const normSource = normalizeImagePlan(sourcePlan || {}, { defaultSize });

    const normImgPath = (p) => String(p ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    const makeSlotContentKey = (slot) => {
        const quote = String(slot?.anchor?.quote || '').trim().toLowerCase();
        const at = slot?.anchor?.at === 'before' ? 'before' : 'after';
        const scene = String(slot?.prompt?.scene || '').trim().toLowerCase();
        const nl = String(slot?.prompt?.nl || '').trim().toLowerCase();
        const chars = (Array.isArray(slot?.prompt?.characters) ? slot.prompt.characters : []).map((c) => {
            const ref = c?.ref || {};
            const add = Array.isArray(ref.add) ? [...ref.add].map(String).sort().join(',') : '';
            const drop = Array.isArray(ref.drop) ? [...ref.drop].map(String).sort().join(',') : '';
            const tags = String(c?.tags || '').trim().toLowerCase();
            return [
                String(ref.name || '').trim().toLowerCase(),
                String(ref.outfit || '').trim().toLowerCase(),
                String(ref.view || '').trim().toLowerCase(),
                String(ref.head || '').trim().toLowerCase(),
                String(ref.upper || '').trim().toLowerCase(),
                String(ref.lower || '').trim().toLowerCase(),
                add.toLowerCase(),
                drop.toLowerCase(),
                tags,
            ].join('~');
        }).join('|');
        if (!quote && !scene && !nl && !chars) return '';
        return `${at}::${quote}::${scene}::${nl}::${chars}`;
    };

    let maxNum = 0;
    const usedIds = new Set();
    const seenImagePaths = new Set();
    const seenContentKeys = new Set();

    for (const s of normTarget.slots) {
        if (s?.slotId) usedIds.add(s.slotId);
        const m = /^s(\d+)$/i.exec(String(s?.slotId || ''));
        if (m) maxNum = Math.max(maxNum, Number(m[1]));
        for (const im of (Array.isArray(s?.images) ? s.images : [])) {
            const np = normImgPath(im?.path);
            if (np) seenImagePaths.add(np);
        }
        const ck = makeSlotContentKey(s);
        if (ck) seenContentKeys.add(ck);
    }

    const clonedAdded = [];
    let skippedCount = 0;

    for (const s of normSource.slots) {
        const copy = JSON.parse(JSON.stringify(s));
        const hasImages = Array.isArray(copy.images) && copy.images.length > 0;

        if (dedupe) {
            if (hasImages) {
                const keptImages = [];
                const localSeen = new Set();
                for (const im of copy.images) {
                    const np = normImgPath(im?.path);
                    if (np && (seenImagePaths.has(np) || localSeen.has(np))) {
                        continue;
                    }
                    if (np) localSeen.add(np);
                    keptImages.push(im);
                }
                if (keptImages.length === 0) {
                    skippedCount += 1;
                    continue;
                }
                copy.images = keptImages;
                if (!keptImages.some(im => im?.imageId === copy.activeImageId)) {
                    copy.activeImageId = keptImages[keptImages.length - 1]?.imageId || '';
                }
            } else {
                const ck = makeSlotContentKey(copy);
                if (ck && seenContentKeys.has(ck)) {
                    skippedCount += 1;
                    continue;
                }
            }
        }

        let nextId;
        do {
            maxNum += 1;
            nextId = `s${maxNum}`;
        } while (usedIds.has(nextId));
        usedIds.add(nextId);
        copy.slotId = nextId;

        for (const im of (Array.isArray(copy.images) ? copy.images : [])) {
            const np = normImgPath(im?.path);
            if (np) seenImagePaths.add(np);
        }
        const ck = makeSlotContentKey(copy);
        if (ck) seenContentKeys.add(ck);

        clonedAdded.push(copy);
    }

    const mergedSlots = [...normTarget.slots.map(s => JSON.parse(JSON.stringify(s))), ...clonedAdded];
    const mergedPlan = normalizeImagePlan({
        ...normTarget,
        slots: mergedSlots,
    }, { defaultSize });
    mergedPlan.text = serializeImagePlanToTags(mergedPlan);

    return {
        plan: mergedPlan,
        addedCount: clonedAdded.length,
        skippedCount,
    };
}

/**
 * 纯函数：原地升级聊天消息中本插件配图方案（正文 + 番外）的旧 `<image>` 标签为 `<ccore_image>` 并补全槽位 ID，
 * 不修改消息正文（mes / swipes），也不改动槽位中的 images / activeImageId / migratedFrom。
 * @param {Array<Object>} messages
 * @param {{ defaultSize?: string }} [options]
 * @returns {{ changedPlans: number, changedFloors: number }}
 */
export function upgradeChatImagePlansTagCore(messages = [], { defaultSize = '832x1216' } = {}) {
    const list = Array.isArray(messages) ? messages : [];
    let changedPlans = 0;
    let changedFloors = 0;

    const upgradePlanNode = (planObj) => {
        if (!planObj || typeof planObj !== 'object') return false;
        const rawText = typeof planObj.text === 'string' ? planObj.text : '';
        const hasLegacyTag = /<\/?image\b/i.test(rawText);
        if (!hasLegacyTag) return false;

        if (Array.isArray(planObj.slots) && planObj.slots.length > 0) {
            const norm = normalizeImagePlan(planObj, { defaultSize });
            const nextText = serializeImagePlanToTags(norm);
            if (nextText && nextText !== rawText) {
                planObj.text = nextText;
                return true;
            }
            return false;
        }

        const replaced = rawText
            .replace(/<image(\s[^>]*)?>/gi, '<ccore_image$1>')
            .replace(/<\/image>/gi, '</ccore_image>');
        if (replaced !== rawText) {
            planObj.text = replaced;
            return true;
        }
        return false;
    };

    const upgradeImageBag = (imgBag) => {
        let count = 0;
        if (!imgBag || typeof imgBag !== 'object') return 0;
        for (const outerNode of Object.values(imgBag)) {
            const swipes = outerNode?.swipes;
            if (!swipes || typeof swipes !== 'object') continue;
            for (const planObj of Object.values(swipes)) {
                if (upgradePlanNode(planObj)) count += 1;
            }
        }
        return count;
    };

    for (const mes of list) {
        if (!mes || typeof mes !== 'object') continue;
        let floorChanged = false;
        const containers = [];
        if (mes.ccore?.generators) containers.push(mes.ccore.generators);
        if (mes.extra?.ccore?.generators && mes.extra.ccore.generators !== mes.ccore?.generators) {
            containers.push(mes.extra.ccore.generators);
        }

        for (const gens of containers) {
            if (!gens || typeof gens !== 'object') continue;
            const mainChanged = upgradeImageBag(gens.images);
            if (mainChanged > 0) {
                changedPlans += mainChanged;
                floorChanged = true;
            }
            for (const [genName, genBag] of Object.entries(gens)) {
                if (genName === 'modules' || genName === 'images' || !genBag || typeof genBag !== 'object') continue;
                for (const outerNode of Object.values(genBag)) {
                    const swipes = outerNode?.swipes;
                    if (!swipes || typeof swipes !== 'object') continue;
                    for (const verEntry of Object.values(swipes)) {
                        const extraSwipes = verEntry && typeof verEntry === 'object' ? verEntry.images?.swipes : null;
                        if (!extraSwipes || typeof extraSwipes !== 'object') continue;
                        let extraChanged = 0;
                        for (const planObj of Object.values(extraSwipes)) {
                            if (upgradePlanNode(planObj)) extraChanged += 1;
                        }
                        if (extraChanged > 0) {
                            changedPlans += extraChanged;
                            floorChanged = true;
                        }
                    }
                }
            }
        }

        if (floorChanged) changedFloors += 1;
    }

    return { changedPlans, changedFloors };
}
