// src/services/image/chatu8CharacterImporterCore.js
// 智绘姬（st-chatu8）角色预设提取与导入规划核心（零 ST 依赖）。

import { createCharacterId, normalizeCharacterEntry } from './imageCharacterModel.js';
import { joinPromptParts } from './presetResolverCore.js';

const POSITIVE_KEYS = [
    'characterTraits',
    'prompt',
    'positivePrompt',
    'positive',
    'appearance',
    'features',
    'description',
    'tags',
    'basePrompt',
    'charPrompt',
    'presetPrompt',
    'content',
    'value',
    'text',
];

const NEGATIVE_KEYS = [
    'negativePrompt',
    'negative',
    'negativeTraits',
    'negativeTags',
    'uc',
    'neg',
    'undesiredContent',
];

const OUTFIT_KEYS = [
    'outfit',
    'clothing',
    'defaultOutfit',
    'clothes',
    'costume',
    'outfitPrompt',
];

const DIRECT_STRUCTURED_KEYS = [
    'canon',
    'gender',
    'hair',
    'body',
    'eyes',
    'face_marks',
    'head_back',
    'body_marks',
    'back_detail',
    'eyewear',
    'accessories',
    'sfw_upper',
    'sfw_back_upper',
    'sfw_lower',
    'sfw_back_lower',
    'nsfw_upper',
    'nsfw_back_upper',
    'nsfw_lower',
    'nsfw_back_lower',
];

const CHATU8_STRUCTURED_KEY_MAP = [
    {
        fieldId: 'face_marks',
        primaryKeys: ['facialfeatures', 'facefeatures', 'facial_features', 'face_features'],
        fallbackKeys: [],
    },
    {
        fieldId: 'head_back',
        primaryKeys: ['facialfeaturesback', 'facefeaturesback', 'facial_features_back', 'face_features_back', 'headback', 'head_back'],
        fallbackKeys: [],
    },
    {
        fieldId: 'sfw_upper',
        primaryKeys: ['upperbodysfw', 'upperbodyfrontsfw', 'upperbodysfwfront', 'sfwupper', 'sfwupperbody', 'uppersfw', 'upper_body_sfw', 'sfw_upper_body'],
        fallbackKeys: [],
    },
    {
        fieldId: 'sfw_back_upper',
        primaryKeys: ['upperbodysfwback', 'upperbodybacksfw', 'sfwupperback', 'sfwbackupper', 'sfwupperbodyback', 'uppersfwback', 'upper_body_sfw_back'],
        fallbackKeys: [],
    },
    {
        fieldId: 'sfw_lower',
        primaryKeys: ['fullbodysfw', 'fullbodyfrontsfw', 'fullbodysfwfront', 'full_body_sfw', 'lowerbodysfw', 'lowerbodyfrontsfw', 'lowerbodysfwfront', 'sfwlower', 'sfwlowerbody', 'lowersfw', 'lower_body_sfw', 'sfw_lower_body'],
        fallbackKeys: [],
    },
    {
        fieldId: 'sfw_back_lower',
        primaryKeys: ['fullbodysfwback', 'fullbodybacksfw', 'full_body_sfw_back', 'lowerbodysfwback', 'lowerbodybacksfw', 'sfwlowerback', 'sfwbacklower', 'sfwlowerbodyback', 'lowersfwback', 'lower_body_sfw_back'],
        fallbackKeys: [],
    },
    {
        fieldId: 'nsfw_upper',
        primaryKeys: ['upperbodynsfw', 'upperbodyfrontnsfw', 'upperbodynsfwfront', 'nsfwupper', 'nsfwupperbody', 'uppernsfw', 'upper_body_nsfw', 'nsfw_upper_body'],
        fallbackKeys: [],
    },
    {
        fieldId: 'nsfw_back_upper',
        primaryKeys: ['upperbodynsfwback', 'upperbodybacknsfw', 'nsfwupperback', 'nsfwbackupper', 'nsfwupperbodyback', 'uppernsfwback', 'upper_body_nsfw_back'],
        fallbackKeys: [],
    },
    {
        fieldId: 'nsfw_lower',
        primaryKeys: ['fullbodynsfw', 'fullbodyfrontnsfw', 'fullbodynsfwfront', 'full_body_nsfw', 'lowerbodynsfw', 'lowerbodyfrontnsfw', 'lowerbodynsfwfront', 'nsfwlower', 'nsfwlowerbody', 'lowernsfw', 'lower_body_nsfw', 'nsfw_lower_body'],
        fallbackKeys: [],
    },
    {
        fieldId: 'nsfw_back_lower',
        primaryKeys: ['fullbodynsfwback', 'fullbodybacknsfw', 'full_body_nsfw_back', 'lowerbodynsfwback', 'lowerbodybacknsfw', 'nsfwlowerback', 'nsfwbacklower', 'nsfwlowerbodyback', 'lowernsfwback', 'lower_body_nsfw_back'],
        fallbackKeys: [],
    },
];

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

function extractChatu8AvatarRefs(rawEntry, imageStorage = {}) {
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
        pushRef(rawEntry.avatarImageId || rawEntry.photoId || rawEntry.imageId || '');
    }

    const avatarRefs = [];
    const seen = new Set();
    for (const ref of rawRefs) {
        const dedupeKey = ref.imageId ? `id:${ref.imageId}` : `path:${ref.serverPath}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        avatarRefs.push(ref);
    }

    const rawIdx = Number.isInteger(rawEntry.currentPhotoIndex)
        ? rawEntry.currentPhotoIndex
        : (Number.isInteger(rawEntry.selectedPhotoIndex) ? rawEntry.selectedPhotoIndex : 0);
    const activeAvatarIndex = avatarRefs.length > 0
        ? Math.max(0, Math.min(rawIdx, avatarRefs.length - 1))
        : 0;

    return {
        avatarRefs,
        activeAvatarIndex,
        avatarRef: avatarRefs[activeAvatarIndex] || null,
    };
}

function collectStrings(raw, keys) {
    if (!raw || typeof raw !== 'object') return [];
    const out = [];
    for (const k of keys) {
        const val = raw[k];
        if (typeof val === 'string' && val.trim()) {
            out.push(val.trim());
        } else if (Array.isArray(val)) {
            const joined = val.map(x => String(x ?? '').trim()).filter(Boolean).join(', ');
            if (joined) out.push(joined);
        }
    }
    return out;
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

function resolveRawCharacterMap(source) {
    if (!source || typeof source !== 'object') {
        return { map: {}, imageStorage: {} };
    }

    const imageStorage = (source.configImageStorage && typeof source.configImageStorage === 'object')
        ? source.configImageStorage
        : {};

    if (source.characterPresets && typeof source.characterPresets === 'object' && !Array.isArray(source.characterPresets)) {
        return { map: source.characterPresets, imageStorage };
    }
    if (source.characters && typeof source.characters === 'object') {
        if (Array.isArray(source.characters)) {
            const map = {};
            source.characters.forEach((entry, idx) => {
                if (!entry || typeof entry !== 'object') return;
                const k = String(entry.name || entry.chineseName || `char_${idx + 1}`).trim();
                map[k] = entry;
            });
            return { map, imageStorage };
        }
        return { map: source.characters, imageStorage };
    }
    if (source.presets && typeof source.presets === 'object' && !Array.isArray(source.presets)) {
        return { map: source.presets, imageStorage };
    }

    // 兜底：直接传了单层 { [key]: entryObj } 字典
    const map = {};
    for (const [k, v] of Object.entries(source)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
            map[k] = v;
        }
    }
    return { map, imageStorage };
}

/**
 * 从智绘姬（extension_settings['st-chatu8'] 或导出 JSON）提取规范化待导入角色清单
 * @param {Object} source
 * @returns {{ items: Array<Object>, totalRaw: number }}
 */
export function extractChatu8Characters(source) {
    const { map, imageStorage } = resolveRawCharacterMap(source);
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
            || rawEntry.charName
            || rawEntry.characterName
            || rawEntry.name
            || rawEntry.displayName
            || rawEntry.title
            || sourceKey
            || '',
        ).trim();
        if (!name) continue;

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

        const structuredFields = {};
        const nestedSources = [rawEntry, rawEntry.details, rawEntry.attributes, rawEntry.fields]
            .filter(obj => obj && typeof obj === 'object' && !Array.isArray(obj));
        const nestedLowerMaps = nestedSources.map(buildLowerCaseKeyMap);

        for (const obj of nestedSources) {
            for (const fid of DIRECT_STRUCTURED_KEYS) {
                const str = extractStringValue(obj[fid]);
                if (str && !structuredFields[fid]) {
                    structuredFields[fid] = str;
                }
            }
        }

        for (const rule of CHATU8_STRUCTURED_KEY_MAP) {
            for (const lowerMap of nestedLowerMaps) {
                for (const keyName of rule.primaryKeys) {
                    const str = extractStringValue(lowerMap.get(keyName));
                    if (str && !structuredFields[rule.fieldId]) {
                        structuredFields[rule.fieldId] = str;
                    }
                }
            }
            if (rule.fallbackKeys.length > 0) {
                for (const lowerMap of nestedLowerMaps) {
                    for (const keyName of rule.fallbackKeys) {
                        const str = extractStringValue(lowerMap.get(keyName));
                        if (!str) continue;
                        const existing = structuredFields[rule.fieldId] || '';
                        if (!existing) {
                            structuredFields[rule.fieldId] = str;
                        } else if (!existing.toLowerCase().includes(str.toLowerCase())) {
                            structuredFields[rule.fieldId] = joinPromptParts([existing, str]);
                        }
                    }
                }
            }
        }

        const posParts = [];
        for (const obj of nestedSources) {
            posParts.push(...collectStrings(obj, POSITIVE_KEYS));
        }
        const positiveTags = joinPromptParts(posParts);

        const negParts = [];
        for (const obj of nestedSources) {
            negParts.push(...collectStrings(obj, NEGATIVE_KEYS));
        }
        const negativeTags = joinPromptParts(negParts);

        const outfitParts = [];
        for (const obj of nestedSources) {
            outfitParts.push(...collectStrings(obj, OUTFIT_KEYS));
        }
        const outfitTags = joinPromptParts(outfitParts);

        const { avatarRefs, activeAvatarIndex, avatarRef } = extractChatu8AvatarRefs(rawEntry, imageStorage);

        const suggestedGroup = String(
            rawEntry.group
            || rawEntry.category
            || rawEntry.cardName
            || rawEntry.world
            || '',
        ).trim();

        items.push({
            sourceKey: String(sourceKey || name),
            name,
            aliases,
            positiveTags,
            negativeTags,
            outfitTags,
            structuredFields,
            suggestedGroup,
            avatarRefs,
            activeAvatarIndex,
            avatarRef,
            rawEntry,
        });
    }

    return { items, totalRaw };
}

/**
 * 规划将智绘姬提取结果写入角色库的增量列表（支持跳过 / 覆盖 / 新建副本）
 * @param {Array<Object>} selectedItems
 * @param {Array<Object>} [existingCharacters=[]]
 * @param {Object} [options]
 * @param {'skip'|'overwrite'|'duplicate'} [options.conflictMode='skip']
 * @param {string} [options.targetFieldId='body']
 * @param {string} [options.group='智绘姬导入']
 * @param {boolean} [options.useSuggestedGroup=false]
 * @param {boolean} [options.importOutfit=true]
 * @param {boolean} [options.importNegative=true]
 * @param {Object<string, string>} [options.avatarPathsBySourceKey={}]
 * @param {Object<string, { paths?: string[], activePath?: string }>} [options.avatarGalleryBySourceKey={}]
 * @param {() => string} [options.idFactory]
 * @returns {{ toUpsert: Array<Object>, createdCount: number, updatedCount: number, skippedCount: number, results: Array<Object> }}
 */
export function planChatu8CharacterImport(selectedItems = [], existingCharacters = [], options = {}) {
    const {
        conflictMode = 'skip',
        targetFieldId = 'body',
        group = '智绘姬导入',
        useSuggestedGroup = false,
        importOutfit = true,
        importNegative = true,
        avatarPathsBySourceKey = {},
        avatarGalleryBySourceKey = {},
        idFactory = createCharacterId,
    } = options;

    const existingList = Array.isArray(existingCharacters) ? existingCharacters : [];
    const existingByLowerName = new Map();
    const occupiedLowerNames = new Set();
    for (const ch of existingList) {
        if (!ch?.name) continue;
        const lower = ch.name.trim().toLowerCase();
        existingByLowerName.set(lower, ch);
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

        const newFields = { ...(item.structuredFields || {}) };
        if (item.positiveTags && targetFieldId) {
            const existingTargetVal = newFields[targetFieldId];
            newFields[targetFieldId] = existingTargetVal
                ? joinPromptParts([existingTargetVal, item.positiveTags])
                : item.positiveTags;
        }
        // 已移除角色库 outfit_upper / outfit_lower 字段，服装迁移改由服装库导入器负责
        if (importNegative && item.negativeTags) {
            newFields.uc = newFields.uc
                ? joinPromptParts([newFields.uc, item.negativeTags])
                : item.negativeTags;
        }

        const resolvedGroup = useSuggestedGroup
            ? (item.suggestedGroup || String(group || '').trim())
            : String(group || '').trim();
        const galleryEntry = avatarGalleryBySourceKey[item.sourceKey];
        const fallbackSingle = String(avatarPathsBySourceKey[item.sourceKey] || '').trim();
        const importedPaths = Array.isArray(galleryEntry?.paths)
            ? galleryEntry.paths.map(p => String(p || '').trim()).filter(Boolean)
            : (fallbackSingle ? [fallbackSingle] : []);
        const importedActiveAvatar = String(galleryEntry?.activePath || '').trim() || importedPaths[0] || '';

        if (matchedExisting && conflictMode === 'overwrite') {
            const mergedAliases = splitAliases([
                ...(matchedExisting.aliases || []),
                ...(item.aliases || []),
            ], matchedExisting.name);
            const mergedFields = { ...(matchedExisting.fields || {}) };
            for (const [k, v] of Object.entries(newFields)) {
                if (String(v ?? '').trim()) mergedFields[k] = String(v).trim();
            }
            const mergedAvatarPaths = [
                ...(Array.isArray(matchedExisting.avatarPaths) ? matchedExisting.avatarPaths : []),
                ...(matchedExisting.avatarPath ? [matchedExisting.avatarPath] : []),
                ...importedPaths,
            ];
            const nextChar = normalizeCharacterEntry({
                ...matchedExisting,
                group: resolvedGroup || matchedExisting.group || '',
                aliases: mergedAliases,
                avatarPath: importedActiveAvatar || matchedExisting.avatarPath || mergedAvatarPaths[0] || '',
                avatarPaths: mergedAvatarPaths,
                fields: mergedFields,
            });
            toUpsert.push(nextChar);
            updatedCount += 1;
            results.push({ sourceKey: item.sourceKey, action: 'updated', name: nextChar.name, id: nextChar.id });
            continue;
        }

        let finalName = baseName;
        if (occupiedLowerNames.has(finalName.toLowerCase())) {
            let suffix = 2;
            while (occupiedLowerNames.has(`${baseName} (${suffix})`.toLowerCase())) {
                suffix += 1;
            }
            finalName = `${baseName} (${suffix})`;
        }
        occupiedLowerNames.add(finalName.toLowerCase());

        const nextChar = normalizeCharacterEntry({
            id: idFactory(),
            name: finalName,
            group: resolvedGroup,
            extendsCharId: '',
            aliases: item.aliases || [],
            avatarPath: importedActiveAvatar,
            avatarPaths: importedPaths,
            fields: newFields,
            defaultOverrides: {},
        });
        toUpsert.push(nextChar);
        existingByLowerName.set(finalName.toLowerCase(), nextChar);
        createdCount += 1;
        results.push({ sourceKey: item.sourceKey, action: 'created', name: nextChar.name, id: nextChar.id });
    }

    return {
        toUpsert,
        createdCount,
        updatedCount,
        skippedCount,
        results,
    };
}
