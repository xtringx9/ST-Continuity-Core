// src/services/image/chatu8PromptRemapperCore.js
// 历史迁移的智绘姬（st-chatu8）提示词结构解析、未映射角色/服装去重扫描与批量重映射核心（零 ST 依赖）。

import { parseImageSize } from '../../config/imageConfigTemplate.js';
import { normalizeImagePlan, normalizeGridPosition } from './imagePlanModel.js';
import { serializeImagePlanToTags } from './imagePlanParser.js';

const IMAGE_GEN_NAME = 'images';

function normalizeToken(raw) {
    return String(raw ?? '')
        .trim()
        .toLowerCase()
        .replace(/[_\s]+/g, ' ');
}

function splitPipeNames(val) {
    if (!val) return [];
    const items = Array.isArray(val) ? val : String(val).split(/[|｜,，;\n]+/);
    return items.map(s => String(s ?? '').trim()).filter(Boolean);
}

function cleanCommaTags(raw) {
    return String(raw ?? '')
        .replace(/[\r\n]+/g, ' ')
        .replace(/\s*,\s*/g, ', ')
        .replace(/(?:,\s*){2,}/g, ', ')
        .replace(/^[\s,;]+|[\s,;]+$/g, '')
        .trim();
}

function tryParseJsonBlock(rawJson) {
    let s = String(rawJson ?? '').trim();
    if (!s) return null;
    if (!s.startsWith('{') && !s.startsWith('[')) {
        s = `{${s}}`;
    }
    try {
        const parsed = JSON.parse(s);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        // 容错：去掉尾随逗号或把单引号换双引号
        try {
            const fixed = s
                .replace(/,\s*([}\]])/g, '$1')
                .replace(/([{,]\s*)'([^']+)'\s*:/g, '$1"$2":')
                .replace(/:\s*'([^']*)'(\s*[,}])/g, ':"$1"$2');
            const parsed = JSON.parse(fixed);
            return parsed && typeof parsed === 'object' ? parsed : null;
        } catch {
            return null;
        }
    }
}

function mapAngleToView(angle) {
    const lower = String(angle ?? '').trim().toLowerCase();
    if (!lower) return 'front';
    if (lower.includes('behind') || lower.includes('back')) return 'back';
    if (lower.includes('side') || lower.includes('profile')) return 'side';
    return 'front';
}

function mapBodyDim(val) {
    const lower = String(val ?? '').trim().toLowerCase();
    if (lower === 'nsfw') return 'nsfw';
    if (lower === 'hidden' || lower === 'none' || lower === 'off') return 'none';
    return 'sfw';
}

function isChatu8PromptText(text) {
    if (typeof text !== 'string') return false;
    const t = text.trim();
    if (!t) return false;
    return /Scene\s+Composition\s*:/i.test(t)
        || /Character\s+\d+\s+Prompt\s*:/i.test(t)
        || /\$\{\s*"name"\s*:/i.test(t);
}

/**
 * 解析单条智绘姬迁移原提示词（Scene Composition / Character N Prompt / Character N UC / ${...}$ / |centers:XX）
 * @param {string} rawPrompt
 * @returns {{ matched: boolean, scene: string, neg: string, size: string, characters: Array<{ index: number, rawCharName: string, rawOutfitName: string, view: string, upper: string, lower: string, pos: string, prompt: string, uc: string, charMeta: Object|null, outfitMeta: Object|null }> }}
 */
export function parseChatu8MigratedPrompt(rawPrompt) {
    const text = String(rawPrompt ?? '').trim();
    if (!text || !isChatu8PromptText(text)) {
        return { matched: false, scene: '', neg: '', size: '', characters: [] };
    }

    // 使用前瞻切分顶层分节（Scene Composition / Scene UC / Negative Prompt / Character N Prompt / Character N UC）
    const sectionHeaderRe = /(?:^|;)\s*(Scene\s+Composition|Scene\s+UC|Negative\s+Prompt|Character\s+(\d+)\s+(Prompt|UC))\s*:/gi;
    const matches = [];
    let m;
    while ((m = sectionHeaderRe.exec(text)) !== null) {
        matches.push({
            start: m.index,
            contentStart: m.index + m[0].length,
            label: m[1].toLowerCase().replace(/\s+/g, ' '),
            charNum: m[2] ? Number(m[2]) : null,
            charPart: m[3] ? m[3].toLowerCase() : '',
        });
    }

    if (matches.length === 0) {
        return { matched: false, scene: '', neg: '', size: '', characters: [] };
    }

    let sceneRaw = '';
    const negParts = [];
    const charByNum = new Map();

    const ensureCharBucket = (num) => {
        if (!charByNum.has(num)) {
            charByNum.set(num, { index: num, promptRaw: '', ucRaw: '' });
        }
        return charByNum.get(num);
    };

    for (let i = 0; i < matches.length; i++) {
        const cur = matches[i];
        const end = i + 1 < matches.length ? matches[i + 1].start : text.length;
        const body = text.slice(cur.contentStart, end).replace(/;\s*$/, '').trim();

        if (cur.label === 'scene composition') {
            sceneRaw = body;
        } else if (cur.label === 'scene uc' || cur.label === 'negative prompt') {
            if (body) negParts.push(body);
        } else if (cur.charNum !== null) {
            const bucket = ensureCharBucket(cur.charNum);
            if (cur.charPart === 'prompt') bucket.promptRaw = body;
            else if (cur.charPart === 'uc') bucket.ucRaw = body;
        }
    }

    // 提取 Scene Composition 中的画幅（如末尾 832x1216）
    let extractedSize = '';
    const sceneCleaned = sceneRaw.replace(/(?:^|,|\s)(\d{3,4})\s*[xX×]\s*(\d{3,4})(?=\s*(?:,|$))/g, (full, w, h) => {
        const parsed = parseImageSize(`${w}x${h}`, '');
        if (parsed && parsed.width % 64 === 0 && parsed.height % 64 === 0 && parsed.width >= 256 && parsed.height >= 256) {
            extractedSize = `${parsed.width}x${parsed.height}`;
            return '';
        }
        return full;
    });

    const characters = [];
    const sortedNums = [...charByNum.keys()].sort((a, b) => a - b);
    for (const num of sortedNums) {
        const bucket = charByNum.get(num);
        let body = String(bucket.promptRaw || '').trim();

        // 提取末尾 |centers:C2
        let pos = '';
        body = body.replace(/\|\s*centers?\s*:\s*([A-Za-z0-9]+)/gi, (full, grid) => {
            const valid = normalizeGridPosition(String(grid || '').toUpperCase());
            if (valid) pos = valid;
            return '';
        });

        // 提取全部 ${...}$ 元数据对象
        const metaBlocks = [];
        body = body.replace(/\$\{([\s\S]*?)\}\$/g, (full, inner) => {
            const obj = tryParseJsonBlock(inner);
            if (obj) metaBlocks.push(obj);
            return '';
        });

        let charMeta = null;
        let outfitMeta = null;
        for (let bIdx = 0; bIdx < metaBlocks.length; bIdx++) {
            const blk = metaBlocks[bIdx];
            const hasAngle = blk.angle !== undefined && blk.angle !== null && String(blk.angle).trim() !== '';
            const ub = String(blk.upperBody ?? '').trim().toLowerCase();
            const lb = String(blk.lowerBody ?? '').trim().toLowerCase();
            const isExplicitOutfit = !hasAngle && (ub === 'visible' || lb === 'visible');
            const isExplicitChar = hasAngle || ub === 'sfw' || ub === 'nsfw' || lb === 'sfw' || lb === 'nsfw';

            if (!charMeta && (isExplicitChar || (!isExplicitOutfit && bIdx === 0))) {
                charMeta = blk;
            } else if (!outfitMeta && (isExplicitOutfit || bIdx >= 1)) {
                outfitMeta = blk;
            }
        }

        const rawCharName = charMeta ? String(charMeta.name || '').trim() : '';
        const rawOutfitName = outfitMeta ? String(outfitMeta.name || '').trim() : '';
        const view = charMeta ? mapAngleToView(charMeta.angle) : 'front';
        const headRaw = charMeta ? String(charMeta.head ?? '').trim().toLowerCase() : '';
        const head = (headRaw === 'hidden' || headRaw === 'none' || headRaw === 'off') ? 'off' : 'on';
        const upper = charMeta ? mapBodyDim(charMeta.upperBody) : 'sfw';
        const lower = charMeta ? mapBodyDim(charMeta.lowerBody) : 'sfw';
        const outfitUpperHidden = Boolean(outfitMeta && outfitMeta.upperBody !== undefined && mapBodyDim(outfitMeta.upperBody) === 'none');
        const outfitLowerHidden = Boolean(outfitMeta && outfitMeta.lowerBody !== undefined && mapBodyDim(outfitMeta.lowerBody) === 'none');

        characters.push({
            index: num,
            rawCharName,
            rawOutfitName,
            view,
            head,
            upper,
            lower,
            outfitUpperHidden,
            outfitLowerHidden,
            pos,
            prompt: cleanCommaTags(body),
            uc: cleanCommaTags(bucket.ucRaw || ''),
            charMeta,
            outfitMeta,
        });
    }

    return {
        matched: true,
        scene: cleanCommaTags(sceneCleaned),
        neg: cleanCommaTags(negParts.join(', ')),
        size: extractedSize,
        characters,
    };
}

function buildNameAliasLookupFromChatu8(presets) {
    const byNorm = new Map();
    if (!presets || typeof presets !== 'object') return byNorm;
    const entries = Array.isArray(presets)
        ? presets.map((v, idx) => [String(v?.name || v?.nameCN || idx), v])
        : Object.entries(presets);

    for (const [key, entry] of entries) {
        if (!entry || typeof entry !== 'object') continue;
        const tokens = [];
        const seen = new Set();
        const pushAll = (val) => {
            for (const part of splitPipeNames(val)) {
                const norm = normalizeToken(part);
                if (!norm || seen.has(norm)) continue;
                seen.add(norm);
                tokens.push(part);
            }
        };
        pushAll(entry.nameCN);
        pushAll(entry.nameEN);
        pushAll(entry.name_cn);
        pushAll(entry.name_en);
        pushAll(entry.chineseName);
        pushAll(entry.englishName);
        pushAll(entry.name);
        pushAll(entry.aliases);
        pushAll(key);
        for (const t of tokens) {
            const norm = normalizeToken(t);
            if (!byNorm.has(norm)) byNorm.set(norm, []);
            byNorm.get(norm).push(tokens);
        }
    }
    return byNorm;
}

function suggestEntityId(rawName, entities = [], chatu8Lookup = null) {
    const list = Array.isArray(entities) ? entities.filter(Boolean) : [];
    if (!rawName || list.length === 0) return '';

    const candidates = [];
    const seen = new Set();
    const push = (val) => {
        const clean = String(val ?? '').trim();
        const norm = normalizeToken(clean);
        if (!norm || seen.has(norm)) return;
        seen.add(norm);
        candidates.push({ clean, norm });
    };

    for (const part of splitPipeNames(rawName)) {
        push(part);
        const groups = chatu8Lookup?.get(normalizeToken(part));
        if (Array.isArray(groups)) {
            for (const grp of groups) {
                grp.forEach(push);
            }
        }
    }

    for (const c of candidates) {
        const hit = list.find(ent => (
            ent.id === c.clean
            || normalizeToken(ent.name) === c.norm
            || (Array.isArray(ent.aliases) && ent.aliases.some(a => normalizeToken(a) === c.norm))
        ));
        if (hit?.id) return hit.id;
    }
    return '';
}

function getSlotRawPromptForRemap(slot, includeRemapped) {
    if (!slot || typeof slot !== 'object') return '';
    const migrated = slot.migratedFrom && typeof slot.migratedFrom === 'object' ? slot.migratedFrom : null;
    if (migrated?.remappedAt && !includeRemapped) return '';

    if (migrated?.source === 'chatu8' && migrated.rawPrompt) {
        return String(migrated.rawPrompt);
    }
    if (isChatu8PromptText(slot.prompt?.scene || '')) {
        return String(slot.prompt.scene);
    }
    return '';
}

function iterateImagePlanNodesInMessages(messages, visitor) {
    const list = Array.isArray(messages) ? messages : [];
    for (let mesId = 0; mesId < list.length; mesId++) {
        const msg = list[mesId];
        if (!msg || typeof msg !== 'object') continue;
        const imgRoot = (msg.ccore || msg.extra?.ccore)?.generators?.[IMAGE_GEN_NAME];
        if (!imgRoot || typeof imgRoot !== 'object') continue;

        for (const [outerKey, outerNode] of Object.entries(imgRoot)) {
            const swipes = outerNode?.swipes;
            if (!swipes || typeof swipes !== 'object') continue;
            for (const [planKey, planObj] of Object.entries(swipes)) {
                if (!planObj || typeof planObj !== 'object' || !Array.isArray(planObj.slots)) continue;
                visitor({ mesId, outerKey, planKey, planObj });
            }
        }
    }
}

/**
 * 扫描聊天消息数组中的已迁移智绘姬槽位，去重汇总未映射角色与服装线索及自动推荐
 * @param {Array<Object>} messages
 * @param {Object} [options]
 * @returns {{ slotCount: number, charItems: Array<{ rawName: string, count: number, suggestedCharId: string, sample: string }>, outfitItems: Array<{ rawName: string, count: number, suggestedOutfitId: string, sample: string }> }}
 */
export function scanMigratedSlotsForRemap(messages = [], {
    characters = [],
    outfits = [],
    chatu8CharacterPresets = null,
    chatu8OutfitPresets = null,
    includeRemapped = false,
} = {}) {
    const charLookup = buildNameAliasLookupFromChatu8(chatu8CharacterPresets);
    const outfitLookup = buildNameAliasLookupFromChatu8(chatu8OutfitPresets);
    const charBuckets = new Map();
    const outfitBuckets = new Map();
    let slotCount = 0;

    iterateImagePlanNodesInMessages(messages, ({ planObj }) => {
        for (const slot of planObj.slots) {
            const rawPrompt = getSlotRawPromptForRemap(slot, includeRemapped);
            if (!rawPrompt) continue;
            const parsed = parseChatu8MigratedPrompt(rawPrompt);
            if (!parsed.matched) continue;
            slotCount += 1;

            for (const ch of parsed.characters) {
                if (ch.rawCharName) {
                    const key = ch.rawCharName;
                    if (!charBuckets.has(key)) {
                        charBuckets.set(key, {
                            rawName: key,
                            count: 0,
                            suggestedCharId: suggestEntityId(key, characters, charLookup),
                            sample: ch.prompt.slice(0, 80),
                        });
                    }
                    charBuckets.get(key).count += 1;
                }
                if (ch.rawOutfitName) {
                    const key = ch.rawOutfitName;
                    if (!outfitBuckets.has(key)) {
                        outfitBuckets.set(key, {
                            rawName: key,
                            count: 0,
                            suggestedOutfitId: suggestEntityId(key, outfits, outfitLookup),
                            sample: ch.prompt.slice(0, 80),
                        });
                    }
                    outfitBuckets.get(key).count += 1;
                }
            }
        }
    });

    const sortByCountDesc = (a, b) => (b.count - a.count) || a.rawName.localeCompare(b.rawName, 'zh-CN');
    return {
        slotCount,
        charItems: [...charBuckets.values()].sort(sortByCountDesc),
        outfitItems: [...outfitBuckets.values()].sort(sortByCountDesc),
    };
}

/**
 * 将角色与服装映射表批量应用回聊天消息的已迁移槽位（原地更新，严禁改动 images/activeImageId/anchor/slotId/migratedFrom.rawPrompt）
 * @param {Array<Object>} messages
 * @param {{ charMap?: Object<string,string>, outfitMap?: Object<string,string>, characters?: Array<Object>, outfits?: Array<Object>, defaultSize?: string, includeRemapped?: boolean, now?: number }} [options]
 * @returns {{ changedSlots: number, changedPlans: number, changedMessages: number }}
 */
export function applyChatu8RemapToMessages(messages = [], {
    charMap = {},
    outfitMap = {},
    characters = [],
    outfits = [],
    defaultSize = '832x1216',
    includeRemapped = false,
    now = Date.now(),
} = {}) {
    const charById = new Map((Array.isArray(characters) ? characters : []).filter(c => c?.id).map(c => [c.id, c]));
    const outfitById = new Map((Array.isArray(outfits) ? outfits : []).filter(o => o?.id).map(o => [o.id, o]));
    let changedSlots = 0;
    let changedPlans = 0;
    const changedMesSet = new Set();

    iterateImagePlanNodesInMessages(messages, ({ mesId, planObj }) => {
        let planDirty = false;

        for (const slot of planObj.slots) {
            const rawPrompt = getSlotRawPromptForRemap(slot, includeRemapped);
            if (!rawPrompt) continue;
            const parsed = parseChatu8MigratedPrompt(rawPrompt);
            if (!parsed.matched) continue;

            // 若没有任何映射命中（且不含角色/场景可提取内容），跳过
            slot.prompt = slot.prompt && typeof slot.prompt === 'object' ? slot.prompt : {};
            if (parsed.scene) slot.prompt.scene = parsed.scene;
            if (parsed.neg) slot.prompt.neg = parsed.neg;
            if (parsed.size) slot.prompt.size = parsed.size;

            slot.prompt.characters = parsed.characters.map((ch) => {
                const mappedCharId = ch.rawCharName ? String(charMap[ch.rawCharName] || '').trim() : '';
                const mappedOutfitRaw = ch.rawOutfitName ? String(outfitMap[ch.rawOutfitName] || '').trim() : '';
                const charEntry = {
                    ref: null,
                    pos: ch.pos,
                    tags: ch.prompt,
                    uc: ch.uc,
                };
                if (mappedCharId) {
                    const hitChar = charById.get(mappedCharId);
                    let resolvedOutfit = mappedOutfitRaw;
                    if (mappedOutfitRaw && mappedOutfitRaw !== 'none') {
                        const hitOutfit = outfitById.get(mappedOutfitRaw);
                        if (hitOutfit?.name) resolvedOutfit = hitOutfit.name;
                    }
                    const drops = [];
                    if (resolvedOutfit !== 'none') {
                        if (ch.upper === 'sfw' && ch.outfitUpperHidden) drops.push('outfit_upper');
                        if (ch.lower === 'sfw' && ch.outfitLowerHidden) drops.push('outfit_lower');
                    }
                    charEntry.ref = {
                        charId: mappedCharId,
                        name: hitChar?.name || ch.rawCharName || '',
                        outfit: resolvedOutfit || '',
                        view: ch.view || 'front',
                        head: ch.head || 'on',
                        upper: ch.upper || 'sfw',
                        lower: ch.lower || 'sfw',
                        add: [],
                        drop: [...new Set(drops)],
                    };
                }
                return charEntry;
            });

            if (!slot.migratedFrom || typeof slot.migratedFrom !== 'object') {
                slot.migratedFrom = {
                    source: 'chatu8',
                    md5: '',
                    rawPrompt,
                    originalTag: '',
                };
            } else if (!slot.migratedFrom.rawPrompt) {
                slot.migratedFrom.rawPrompt = rawPrompt;
            }
            slot.migratedFrom.remappedAt = now;

            changedSlots += 1;
            planDirty = true;
        }

        if (planDirty) {
            const normalized = normalizeImagePlan(planObj, { defaultSize });
            normalized.text = serializeImagePlanToTags(normalized);
            planObj.slots = normalized.slots;
            planObj.text = normalized.text;
            changedPlans += 1;
            changedMesSet.add(mesId);
        }
    });

    return {
        changedSlots,
        changedPlans,
        changedMessages: changedMesSet.size,
    };
}
