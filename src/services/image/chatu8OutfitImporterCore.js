// src/services/image/chatu8OutfitImporterCore.js
// 智绘姬（st-chatu8）服装预设提取与导入规划核心（零 ST 依赖）。

import { createOutfitId, normalizeOutfitEntry } from './imageOutfitModel.js';
import { joinPromptParts } from './presetResolverCore.js';

const CHATU8_OUTFIT_KEY_MAP = [
    {
        fieldId: 'canon',
        keys: ['canon', 'series', 'copyright', 'work', 'costumetag', 'costume_tag', 'uniformtag', 'uniform_tag'],
    },
    {
        fieldId: 'headwear',
        keys: ['headwear', 'head_wear', 'headaccessories', 'head_accessories', 'hat', 'hairaccessories', 'hair_accessories', 'headgear', 'head'],
    },
    {
        fieldId: 'upper',
        keys: ['upperbody', 'upper_body', 'upper', 'upperbodysfw', 'upper_body_sfw', 'upperbodyfront', 'upper_body_front', 'upperfront', 'top', 'tops', 'shirt', 'outfitupper', 'outfit_upper'],
    },
    {
        fieldId: 'back_upper',
        keys: ['upperbodyback', 'upper_body_back', 'upperback', 'backupper', 'back_upper', 'upperbodysfwback', 'upper_body_sfw_back', 'upperbacksfw', 'backtop', 'back_top'],
    },
    {
        fieldId: 'lower',
        keys: ['lowerbody', 'lower_body', 'lower', 'fullbody', 'full_body', 'fullbodysfw', 'full_body_sfw', 'lowerbodysfw', 'lower_body_sfw', 'lowerbodyfront', 'lower_body_front', 'lowerfront', 'bottom', 'bottoms', 'skirt', 'pants', 'outfitlower', 'outfit_lower'],
    },
    {
        fieldId: 'back_lower',
        keys: ['lowerbodyback', 'lower_body_back', 'lowerback', 'backlower', 'back_lower', 'fullbodyback', 'full_body_back', 'fullbodysfwback', 'full_body_sfw_back', 'lowerbodysfwback', 'lower_body_sfw_back', 'backbottom', 'back_bottom'],
    },
    {
        fieldId: 'accessories',
        keys: ['accessories', 'accessory', 'acc', 'extras', 'extra', 'jewelry', 'footwear', 'shoes', 'socks', 'stockings', 'gloves', 'bag'],
    },
    {
        fieldId: 'uc',
        keys: ['negativeprompt', 'negative_prompt', 'negative', 'negativetraits', 'negativetags', 'uc', 'neg', 'undesiredcontent'],
    },
];

const FALLBACK_POSITIVE_KEYS = [
    'prompt',
    'positiveprompt',
    'positive_prompt',
    'positive',
    'outfitprompt',
    'outfit_prompt',
    'clothing',
    'outfit',
    'clothes',
    'costume',
    'tags',
    'description',
    'content',
    'value',
    'text',
];

const OWNER_CHAR_KEYS = [
    'character',
    'charname',
    'char_name',
    'charactername',
    'character_name',
    'owner',
    'ownername',
    'owner_name',
    'characteren',
    'character_en',
    'characternames',
    'char',
    'boundchar',
    'owner_char',
    'characterkey',
    'targetcharacter',
    'belongsto',
    'belongs_to',
    'boundcharacter',
];

function normalizeLookupToken(raw) {
    return String(raw ?? '')
        .trim()
        .toLowerCase()
        .replace(/[_\s]+/g, ' ');
}

function extractStringValue(val) {
    if (typeof val === 'string') return val.trim();
    if (Array.isArray(val)) return val.map(x => String(x ?? '').trim()).filter(Boolean).join(', ');
    return '';
}

function buildLowerCaseKeyMap(obj) {
    const map = new Map();
    if (!obj || typeof obj !== 'object') return map;
    for (const [k, v] of Object.entries(obj)) {
        const lower = String(k || '').trim().toLowerCase();
        if (lower && !map.has(lower)) {
            map.set(lower, v);
        }
    }
    return map;
}

function splitAliases(rawValues, excludeName = '') {
    const out = [];
    const seen = new Set();
    const cleanExclude = String(excludeName || '').trim().toLowerCase();
    if (cleanExclude) seen.add(cleanExclude);

    for (const val of rawValues) {
        const items = Array.isArray(val)
            ? val
            : String(val ?? '').split(/[|｜,，;\n]+/);
        for (const item of items) {
            const clean = String(item ?? '').trim();
            if (!clean) continue;
            const lower = clean.toLowerCase();
            if (seen.has(lower)) continue;
            seen.add(lower);
            out.push(clean);
        }
    }
    return out;
}

function extractChatu8PhotoRefs(rawEntry, imageStorage = {}) {
    const rawRefs = [];
    const pushRef = (entry) => {
        if (!entry) return;
        if (typeof entry === 'string') {
            const imageId = entry.trim();
            if (!imageId) return;
            const storageEntry = imageStorage[imageId];
            const serverPath = storageEntry && typeof storageEntry.path === 'string' ? storageEntry.path.trim() : '';
            rawRefs.push({ imageId, serverPath });
            return;
        }
        if (typeof entry === 'object') {
            const imageId = String(entry.imageId || entry.id || entry.photoId || '').trim();
            const rawPath = String(entry.serverPath || entry.path || '').trim();
            const storageEntry = imageId && imageStorage[imageId] ? imageStorage[imageId] : null;
            const serverPath = rawPath || (storageEntry && typeof storageEntry.path === 'string' ? storageEntry.path.trim() : '');
            if (imageId || serverPath) {
                rawRefs.push({ imageId, serverPath });
            }
        }
    };

    if (Array.isArray(rawEntry.photoImageIds) && rawEntry.photoImageIds.length > 0) {
        rawEntry.photoImageIds.forEach(pushRef);
    } else if (Array.isArray(rawEntry.photos) && rawEntry.photos.length > 0) {
        rawEntry.photos.forEach(pushRef);
    } else {
        pushRef(rawEntry.previewImageId || rawEntry.photoId || rawEntry.imageId || '');
    }

    const previewRefs = [];
    const seen = new Set();
    for (const ref of rawRefs) {
        const dedupeKey = ref.imageId ? `id:${ref.imageId}` : `path:${ref.serverPath}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        previewRefs.push(ref);
    }

    const rawIdx = Number.isInteger(rawEntry.currentPhotoIndex)
        ? rawEntry.currentPhotoIndex
        : (Number.isInteger(rawEntry.selectedPhotoIndex) ? rawEntry.selectedPhotoIndex : 0);
    const activePreviewIndex = previewRefs.length > 0
        ? Math.max(0, Math.min(rawIdx, previewRefs.length - 1))
        : 0;

    return {
        previewRefs,
        activePreviewIndex,
        previewRef: previewRefs[activePreviewIndex] || null,
    };
}

function resolveRawOutfitMap(source) {
    if (!source || typeof source !== 'object') {
        return { map: {}, imageStorage: {} };
    }

    const imageStorage = (source.configImageStorage && typeof source.configImageStorage === 'object')
        ? source.configImageStorage
        : {};

    if (source.outfitPresets && typeof source.outfitPresets === 'object' && !Array.isArray(source.outfitPresets)) {
        return { map: source.outfitPresets, imageStorage };
    }
    if (source.outfits && typeof source.outfits === 'object') {
        if (Array.isArray(source.outfits)) {
            const map = {};
            source.outfits.forEach((entry, idx) => {
                if (!entry || typeof entry !== 'object') return;
                const k = String(entry.name || entry.chineseName || `outfit_${idx + 1}`).trim();
                map[k] = entry;
            });
            return { map, imageStorage };
        }
        return { map: source.outfits, imageStorage };
    }

    const map = {};
    for (const [k, v] of Object.entries(source)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
            map[k] = v;
        }
    }
    return { map, imageStorage };
}

function extractCharEntriesFromContainer(container) {
    if (!container || typeof container !== 'object') return [];
    if (Array.isArray(container)) {
        return container
            .filter(v => v && typeof v === 'object' && !Array.isArray(v))
            .map((entry, idx) => [String(entry.name || entry.chineseName || entry.nameCN || `char_${idx + 1}`), entry]);
    }
    return Object.entries(container)
        .filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v));
}

function buildChatu8CharacterNameLookup(source, fallbackCharacterPresets = null) {
    const byNormToken = new Map();
    const sources = [];

    if (source && typeof source === 'object') {
        if (source.characterPresets && typeof source.characterPresets === 'object') {
            sources.push(source.characterPresets);
        } else if (source.characters && typeof source.characters === 'object') {
            sources.push(source.characters);
        }
    }
    if (fallbackCharacterPresets && typeof fallbackCharacterPresets === 'object') {
        sources.push(fallbackCharacterPresets);
    }
    if (sources.length === 0) return byNormToken;

    for (const rawCharContainer of sources) {
        for (const [charKey, entry] of extractCharEntriesFromContainer(rawCharContainer)) {
            const tokens = [];
            const seen = new Set();
            const pushToken = (val) => {
                if (!val) return;
                const parts = Array.isArray(val) ? val : String(val).split(/[|｜,，;\n]+/);
                for (const p of parts) {
                    const clean = String(p ?? '').trim();
                    if (!clean) continue;
                    const norm = normalizeLookupToken(clean);
                    if (!norm || seen.has(norm)) continue;
                    seen.add(norm);
                    tokens.push(clean);
                }
            };
            pushToken(entry.nameCN);
            pushToken(entry.nameEN);
            pushToken(entry.name_cn);
            pushToken(entry.name_en);
            pushToken(entry.cnName);
            pushToken(entry.enName);
            pushToken(entry.characterTag);
            pushToken(entry.chineseName);
            pushToken(entry.charName);
            pushToken(entry.characterName);
            pushToken(entry.name);
            pushToken(entry.displayName);
            pushToken(entry.englishName);
            pushToken(entry.triggers);
            pushToken(entry.triggerWords);
            pushToken(entry.trigger);
            pushToken(entry.aliases);
            pushToken(entry.alias);
            pushToken(entry.keywords);
            pushToken(charKey);
            if (tokens.length === 0) continue;
            for (const t of tokens) {
                const norm = normalizeLookupToken(t);
                if (!norm) continue;
                if (!byNormToken.has(norm)) byNormToken.set(norm, []);
                byNormToken.get(norm).push(tokens);
            }
        }
    }
    return byNormToken;
}

function collectOwnerCandidates(rawHint, charNameLookup) {
    const out = [];
    const seen = new Set();
    const push = (s) => {
        const clean = String(s ?? '').trim();
        if (!clean) return;
        const norm = normalizeLookupToken(clean);
        if (!norm || seen.has(norm)) return;
        seen.add(norm);
        out.push(clean);
    };

    const hintParts = String(rawHint ?? '').split(/[|｜,，;\n]+/).map(s => s.trim()).filter(Boolean);
    for (const part of hintParts) {
        push(part);
        const hitGroups = charNameLookup?.get(normalizeLookupToken(part));
        if (Array.isArray(hitGroups)) {
            for (const grp of hitGroups) {
                grp.forEach(push);
            }
        }
        // 处理带括号或横线前缀的情况，如 "CardA-Alice" 或 "Alice (Summer)"
        const stripped = part.replace(/\([^)]*\)|（[^）]*）/g, '').trim();
        if (stripped && stripped !== part) {
            push(stripped);
            const strippedGroups = charNameLookup?.get(normalizeLookupToken(stripped));
            if (Array.isArray(strippedGroups)) {
                for (const grp of strippedGroups) grp.forEach(push);
            }
        }
    }
    return out;
}

/**
 * 将提取出的服装条目与本插件角色库匹配（优先按 ownerCandidates 精确命中 name/aliases/id，再做去括号模糊兜底）
 * @param {Object} item
 * @param {Array<Object>} [characters=[]]
 * @returns {{ character: Object, matchedBy: string, viaLookup: boolean }|null}
 */
export function matchOutfitOwnerCharacter(item, characters = []) {
    const list = Array.isArray(characters) ? characters.filter(Boolean) : [];
    if (!item || list.length === 0) return null;

    const rawHint = String(item.ownerHint || '').trim();
    const rawHintNorm = normalizeLookupToken(rawHint);
    const candidates = Array.isArray(item.ownerCandidates) && item.ownerCandidates.length > 0
        ? item.ownerCandidates
        : (rawHint ? [rawHint] : []);
    if (candidates.length === 0) return null;

    for (const cand of candidates) {
        const norm = normalizeLookupToken(cand);
        if (!norm) continue;
        const exact = list.find(c => (
            c.id === cand
            || normalizeLookupToken(c.name) === norm
            || (Array.isArray(c.aliases) && c.aliases.some(a => normalizeLookupToken(a) === norm))
        ));
        if (exact) {
            return {
                character: exact,
                matchedBy: cand,
                viaLookup: norm !== rawHintNorm,
            };
        }
    }

    // 模糊兜底：去括号后忽略大小写与下划线/空格包含（避免误伤，要求候选词长度 >= 2）
    for (const cand of candidates) {
        const clean = normalizeLookupToken(String(cand || '').replace(/\([^)]*\)|（[^）]*）/g, ''));
        if (clean.length < 2) continue;
        const fuzzy = list.find(c => {
            const cName = normalizeLookupToken(String(c.name || '').replace(/\([^)]*\)|（[^）]*）/g, ''));
            return cName.length >= 2 && (cName === clean || cName.includes(clean) || clean.includes(cName));
        });
        if (fuzzy) {
            return {
                character: fuzzy,
                matchedBy: cand,
                viaLookup: clean !== rawHintNorm,
            };
        }
    }

    return null;
}

/**
 * 从智绘姬（extension_settings['st-chatu8'] 或导入 JSON）提取待导入服装清单
 * @param {Object} source
 * @param {{ fallbackCharacterPresets?: Object|Array|null }} [options]
 * @returns {{ items: Array<Object>, totalRaw: number }}
 */
export function extractChatu8Outfits(source, { fallbackCharacterPresets = null } = {}) {
    const { map, imageStorage } = resolveRawOutfitMap(source);
    const charNameLookup = buildChatu8CharacterNameLookup(source, fallbackCharacterPresets);
    const items = [];
    let totalRaw = 0;

    for (const [sourceKey, rawEntry] of Object.entries(map)) {
        if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue;
        totalRaw += 1;

        const rawNameCnParts = splitAliases([rawEntry.nameCN, rawEntry.name_cn, rawEntry.cnName], '');
        const primaryNameCn = rawNameCnParts[0] || '';
        const name = String(
            rawEntry.chineseName
            || primaryNameCn
            || rawEntry.outfitName
            || rawEntry.name
            || rawEntry.displayName
            || rawEntry.title
            || sourceKey
            || '',
        ).trim();
        if (!name) continue;

        const nestedSources = [rawEntry];
        for (const subKey of ['fields', 'data', 'config', 'details', 'tags']) {
            if (rawEntry[subKey] && typeof rawEntry[subKey] === 'object' && !Array.isArray(rawEntry[subKey])) {
                nestedSources.push(rawEntry[subKey]);
            }
        }
        const lowerMaps = nestedSources.map(buildLowerCaseKeyMap);

        const fields = {};
        for (const rule of CHATU8_OUTFIT_KEY_MAP) {
            const parts = [];
            for (const lMap of lowerMaps) {
                for (const key of rule.keys) {
                    if (!lMap.has(key)) continue;
                    const val = extractStringValue(lMap.get(key));
                    if (val) parts.push(val);
                }
            }
            const joined = joinPromptParts(parts);
            if (joined) {
                fields[rule.fieldId] = joined;
            }
        }

        // 若所有结构化正向字段均为空，回退通用正向提示词到 upper
        const hasStructuredPos = ['canon', 'headwear', 'upper', 'back_upper', 'lower', 'back_lower', 'accessories']
            .some(fid => Boolean(fields[fid]));
        if (!hasStructuredPos) {
            const fallbackParts = [];
            for (const lMap of lowerMaps) {
                for (const key of FALLBACK_POSITIVE_KEYS) {
                    if (!lMap.has(key)) continue;
                    const val = extractStringValue(lMap.get(key));
                    if (val) fallbackParts.push(val);
                }
            }
            const fallbackJoined = joinPromptParts(fallbackParts);
            if (fallbackJoined) {
                fields.upper = fallbackJoined;
            }
        }

        const aliases = splitAliases([
            rawNameCnParts.slice(1),
            rawEntry.nameEN,
            rawEntry.name_en,
            rawEntry.enName,
            rawEntry.englishName,
            rawEntry.triggers,
            rawEntry.triggerWords,
            rawEntry.trigger,
            rawEntry.aliases,
            rawEntry.alias,
            rawEntry.keywords,
        ], name);

        let ownerHint = '';
        for (const lMap of lowerMaps) {
            for (const k of OWNER_CHAR_KEYS) {
                if (!lMap.has(k)) continue;
                const val = extractStringValue(lMap.get(k));
                if (val) {
                    ownerHint = val;
                    break;
                }
            }
            if (ownerHint) break;
        }

        const suggestedGroup = String(
            rawEntry.group
            || rawEntry.category
            || rawEntry.style
            || rawEntry.world
            || '',
        ).trim();

        const { previewRefs, activePreviewIndex, previewRef } = extractChatu8PhotoRefs(rawEntry, imageStorage);

        const ownerCandidates = collectOwnerCandidates(ownerHint, charNameLookup);

        items.push({
            sourceKey: String(sourceKey || name),
            name,
            aliases,
            fields,
            suggestedGroup,
            ownerHint,
            ownerCandidates,
            previewRefs,
            activePreviewIndex,
            previewRef,
            rawEntry,
        });
    }

    return { items, totalRaw };
}

/**
 * 规划将智绘姬提取结果写入服装库的增量列表（支持 skip / overwrite / duplicate）
 * @param {Array<Object>} selectedItems
 * @param {Array<Object>} [existingOutfits=[]]
 * @param {Object} [options]
 * @returns {{ toUpsert: Array<Object>, createdCount: number, updatedCount: number, skippedCount: number, results: Array<Object> }}
 */
export function planChatu8OutfitImport(selectedItems = [], existingOutfits = [], options = {}) {
    const {
        conflictMode = 'skip',
        group = '智绘姬导入',
        useSuggestedGroup = false,
        previewGalleryBySourceKey = {},
        idFactory = createOutfitId,
    } = options;

    const existingList = Array.isArray(existingOutfits) ? existingOutfits : [];
    const existingByLowerName = new Map();
    const occupiedLowerNames = new Set();
    for (const o of existingList) {
        if (!o?.name) continue;
        const lower = o.name.trim().toLowerCase();
        existingByLowerName.set(lower, o);
        occupiedLowerNames.add(lower);
    }

    const toUpsert = [];
    const results = [];
    let createdCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;

    for (const item of (Array.isArray(selectedItems) ? selectedItems : [])) {
        if (!item || !item.name) continue;
        const baseName = String(item.name).trim();
        const lower = baseName.toLowerCase();
        const matchedExisting = existingByLowerName.get(lower) || null;

        if (matchedExisting && conflictMode === 'skip') {
            skippedCount += 1;
            results.push({ sourceKey: item.sourceKey, action: 'skipped', name: baseName });
            continue;
        }

        const resolvedGroup = useSuggestedGroup
            ? (item.suggestedGroup || String(group || '').trim())
            : String(group || '').trim();
        const galleryEntry = previewGalleryBySourceKey[item.sourceKey];
        const importedPaths = Array.isArray(galleryEntry?.paths)
            ? galleryEntry.paths.map(p => String(p || '').trim()).filter(Boolean)
            : [];
        const importedActive = String(galleryEntry?.activePath || '').trim() || importedPaths[0] || '';

        if (matchedExisting && conflictMode === 'overwrite') {
            const mergedAliases = splitAliases([
                ...(matchedExisting.aliases || []),
                ...(item.aliases || []),
            ], matchedExisting.name);
            const mergedFields = { ...(matchedExisting.fields || {}) };
            for (const [k, v] of Object.entries(item.fields || {})) {
                if (String(v ?? '').trim()) mergedFields[k] = String(v).trim();
            }
            const mergedPaths = [
                ...(Array.isArray(matchedExisting.previewPaths) ? matchedExisting.previewPaths : []),
                ...(matchedExisting.previewPath ? [matchedExisting.previewPath] : []),
                ...importedPaths,
            ];
            const nextOutfit = normalizeOutfitEntry({
                ...matchedExisting,
                group: resolvedGroup || matchedExisting.group || '',
                aliases: mergedAliases,
                previewPath: importedActive || matchedExisting.previewPath || '',
                previewPaths: mergedPaths,
                fields: mergedFields,
                updatedAt: Date.now(),
            });
            toUpsert.push(nextOutfit);
            updatedCount += 1;
            results.push({ sourceKey: item.sourceKey, action: 'updated', name: nextOutfit.name, outfitId: nextOutfit.id, ownerHint: item.ownerHint });
            continue;
        }

        let targetName = baseName;
        if (occupiedLowerNames.has(targetName.toLowerCase())) {
            let suffix = 2;
            while (occupiedLowerNames.has(`${baseName} (${suffix})`.toLowerCase())) suffix += 1;
            targetName = `${baseName} (${suffix})`;
        }
        occupiedLowerNames.add(targetName.toLowerCase());

        const nextOutfit = normalizeOutfitEntry({
            id: idFactory(),
            name: targetName,
            group: resolvedGroup,
            aliases: item.aliases || [],
            previewPath: importedActive,
            previewPaths: importedPaths,
            fields: item.fields || {},
            updatedAt: Date.now(),
        });
        toUpsert.push(nextOutfit);
        createdCount += 1;
        results.push({ sourceKey: item.sourceKey, action: 'created', name: nextOutfit.name, outfitId: nextOutfit.id, ownerHint: item.ownerHint });
    }

    return {
        toUpsert,
        createdCount,
        updatedCount,
        skippedCount,
        results,
    };
}
