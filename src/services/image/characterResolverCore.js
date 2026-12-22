// src/services/image/characterResolverCore.js
// M3 角色库三维度匹配、字段芯片联动、[charlib|...] 目录生成与词条展开（零 ST 依赖）。

import { joinPromptParts } from './presetResolverCore.js';
import { DIM_OPTIONS, resolveEffectiveCharacter } from './imageCharacterModel.js';
import { findOutfitInStore, computeOutfitFieldStates } from './imageOutfitModel.js';

function normalizeDims(rawRef) {
    const viewRaw = String(rawRef?.view || 'front').trim().toLowerCase();
    const headRaw = String(rawRef?.head || 'on').trim().toLowerCase();
    const upperRaw = String(rawRef?.upper || 'sfw').trim().toLowerCase();
    const lowerRaw = String(rawRef?.lower || 'sfw').trim().toLowerCase();
    return {
        view: DIM_OPTIONS.view.includes(viewRaw) ? viewRaw : 'front',
        head: DIM_OPTIONS.head.includes(headRaw) ? headRaw : 'on',
        upper: DIM_OPTIONS.upper.includes(upperRaw) ? upperRaw : 'sfw',
        lower: DIM_OPTIONS.lower.includes(lowerRaw) ? lowerRaw : 'sfw',
    };
}

/**
 * 判定字段的 when 条件是否命中指定四维度
 * （某维度数组为空 = 任意值皆匹配）
 * @param {Object} when
 * @param {{ view?: string, head?: string, upper?: string, lower?: string }} dims
 * @returns {boolean}
 */
export function matchFieldWhen(when, dims = {}) {
    const w = when && typeof when === 'object' ? when : {};
    const d = normalizeDims(dims);
    for (const dim of ['view', 'head', 'upper', 'lower']) {
        const allowed = Array.isArray(w[dim]) ? w[dim] : [];
        if (allowed.length > 0 && !allowed.includes(d[dim])) {
            return false;
        }
    }
    return true;
}

/**
 * 获取某字段在某角色上的生效默认值（角色 defaultOverrides 优先于字段全局 default）
 * @param {Object} field
 * @param {Object} character
 * @returns {'on'|'off'}
 */
export function getEffectiveFieldDefault(field, character) {
    const override = character?.defaultOverrides?.[field?.id];
    if (override === 'on' || override === 'off') return override;
    return field?.default === 'off' ? 'off' : 'on';
}

/**
 * 在角色库中查找角色（优先级：charId > name 忽略大小写 > aliases 忽略大小写）
 * @param {Object} store
 * @param {Object|string} refOrName
 * @returns {Object|null}
 */
export function findCharacterInStore(store, refOrName) {
    const chars = Array.isArray(store?.characters) ? store.characters : [];
    if (chars.length === 0 || !refOrName) return null;

    let charId = '';
    let name = '';
    if (typeof refOrName === 'string') {
        name = refOrName.trim();
    } else if (typeof refOrName === 'object') {
        charId = typeof refOrName.charId === 'string' ? refOrName.charId.trim() : '';
        name = typeof refOrName.name === 'string' ? refOrName.name.trim() : '';
    }

    if (charId) {
        const byId = chars.find(c => c && c.id === charId);
        if (byId) return byId;
    }

    if (name) {
        const target = name.toLowerCase();
        const byName = chars.find(c => c && String(c.name || '').trim().toLowerCase() === target);
        if (byName) return byName;

        const byAlias = chars.find(c => (
            Array.isArray(c?.aliases)
            && c.aliases.some(a => String(a || '').trim().toLowerCase() === target)
        ));
        if (byAlias) return byAlias;
    }

    return null;
}

/**
 * 将 add/drop 中的 id 或 key token 映射到字段定义
 * @param {string} token
 * @param {Array<Object>} fields
 * @returns {Object|null}
 */
export function matchTokenToField(token, fields = []) {
    const clean = String(token ?? '').trim();
    if (!clean) return null;
    const list = Array.isArray(fields) ? fields : [];
    const byId = list.find(f => f && f.id === clean);
    if (byId) return byId;
    const lower = clean.toLowerCase();
    return list.find(f => f && String(f.key || '').trim().toLowerCase() === lower) || null;
}

function buildFieldIdSet(tokens, fields) {
    const ids = new Set();
    if (!Array.isArray(tokens)) return ids;
    for (const tok of tokens) {
        const matched = matchTokenToField(tok, fields);
        if (matched?.id) ids.add(matched.id);
    }
    return ids;
}

/**
 * 计算角色全部非空字段在给定三维度与 add/drop 下的生效状态（严格 3 步优先级）
 * @param {Object} character
 * @param {Array<Object>} fields
 * @param {Object} [ref]
 * @param {Array<Object>|null} [allCharacters=null] 若传入角色池且角色存在 extendsCharId，会自动合并基底字段与开关覆写
 * @returns {Array<{ field: Object, value: string, whenMatched: boolean, effectiveDefault: 'on'|'off', baselineOn: boolean, inAdd: boolean, inDrop: boolean, active: boolean, reason: 'baseline'|'added'|'dropped'|'off', fieldSource: 'own'|'inherited'|'override' }>}
 */
export function computeCharacterFieldStates(character, fields = [], ref = {}, allCharacters = null) {
    if (!character || typeof character !== 'object') return [];
    const sortedFields = [...(Array.isArray(fields) ? fields : [])]
        .filter(Boolean)
        .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));

    const resolvedEff = Array.isArray(allCharacters)
        ? resolveEffectiveCharacter(character, allCharacters)
        : null;
    const effectiveChar = resolvedEff?.character || character;
    const inheritedIds = resolvedEff?.inheritedFieldIds || new Set();
    const overriddenIds = resolvedEff?.overriddenFieldIds || new Set();

    const dims = normalizeDims(ref);
    const addIds = buildFieldIdSet(ref?.add, sortedFields);
    const dropIds = buildFieldIdSet(ref?.drop, sortedFields);
    const charFields = effectiveChar.fields && typeof effectiveChar.fields === 'object' ? effectiveChar.fields : {};

    const states = [];
    for (const field of sortedFields) {
        const value = String(charFields[field.id] ?? '').trim();
        if (!value) continue;

        const whenMatched = matchFieldWhen(field.when, dims);
        const effectiveDefault = getEffectiveFieldDefault(field, effectiveChar);
        const baselineOn = whenMatched && effectiveDefault === 'on';
        const inAdd = addIds.has(field.id);
        const inDrop = dropIds.has(field.id);

        // 3 步计算：条件基线 → 显式追加 add → 显式排除 drop
        const active = (baselineOn || inAdd) && !inDrop;
        let reason = 'off';
        if (inDrop) reason = 'dropped';
        else if (inAdd && !baselineOn) reason = 'added';
        else if (baselineOn) reason = 'baseline';

        let fieldSource = 'own';
        if (inheritedIds.has(field.id)) fieldSource = 'inherited';
        else if (overriddenIds.has(field.id)) fieldSource = 'override';

        states.push({
            field,
            value,
            whenMatched,
            effectiveDefault,
            baselineOn,
            inAdd,
            inDrop,
            active,
            reason,
            fieldSource,
        });
    }
    return states;
}

/**
 * 槽位编辑弹窗芯片点击联动：更新 ref.add / ref.drop 并自动清理冗余项
 * @param {Object} ref
 * @param {Object} field
 * @param {Object} character
 * @param {Array<Object>} fields
 * @param {boolean} nextActive
 * @param {Array<Object>|null} [allCharacters=null]
 * @returns {Object}
 */
export function toggleFieldInCharRef(ref, field, character, fields, nextActive, allCharacters = null) {
    if (!ref || !field) return ref;
    const effectiveChar = Array.isArray(allCharacters)
        ? (resolveEffectiveCharacter(character, allCharacters).character || character)
        : character;
    const dims = normalizeDims(ref);
    const whenMatched = matchFieldWhen(field.when, dims);
    const effectiveDefault = getEffectiveFieldDefault(field, effectiveChar);
    const baselineOn = whenMatched && effectiveDefault === 'on';

    const matchesTarget = (tok) => {
        const clean = String(tok ?? '').trim();
        if (!clean) return false;
        if (clean === field.id) return true;
        return clean.toLowerCase() === String(field.key || '').trim().toLowerCase();
    };

    const nextAdd = (Array.isArray(ref.add) ? ref.add : []).filter(t => !matchesTarget(t));
    const nextDrop = (Array.isArray(ref.drop) ? ref.drop : []).filter(t => !matchesTarget(t));

    const tokenToStore = String(field.key || field.id).trim();
    if (nextActive && !baselineOn && tokenToStore) {
        nextAdd.push(tokenToStore);
    } else if (!nextActive && baselineOn && tokenToStore) {
        nextDrop.push(tokenToStore);
    }

    return {
        ...ref,
        view: dims.view,
        head: dims.head,
        upper: dims.upper,
        lower: dims.lower,
        add: [...new Set(nextAdd)],
        drop: [...new Set(nextDrop)],
    };
}

function sanitizePipeValue(text) {
    return String(text ?? '')
        .replace(/[\r\n]+/g, ' ')
        .replace(/[|\[\]]/g, '')
        .trim();
}

function toOptionalIdSet(ids) {
    if (ids === null || ids === undefined) return null;
    if (ids instanceof Set) return ids;
    if (Array.isArray(ids)) return new Set(ids.map(v => String(v ?? '').trim()).filter(Boolean));
    return null;
}

/**
 * 生成单个角色给规划 AI 看的极简目录项（[charlib|name:...|alias:...|on:...|off:...|outfits:...]）
 * 仅列非空字段 key，按默认维度 front/sfw/sfw 与单角色 defaultOverrides 区分 on 与 off。
 * @param {Object} character
 * @param {Array<Object>} fields
 * @param {Array<Object>|null} [allCharacters=null]
 * @param {Object|Array<Object>|null} [outfitStore=null]
 * @param {{ allowedOutfitIds?: Set<string>|string[]|null }|null} [options=null]
 * @returns {string}
 */
export function buildCharLibEntry(character, fields = [], allCharacters = null, outfitStore = null, options = null) {
    if (!character || typeof character !== 'object') return '';
    const safeName = sanitizePipeValue(character.name || '');
    if (!safeName) return '';

    const states = computeCharacterFieldStates(character, fields, {
        view: 'front',
        head: 'on',
        upper: 'sfw',
        lower: 'sfw',
        add: [],
        drop: [],
    }, allCharacters);

    const onKeys = [];
    const offKeys = [];
    for (const st of states) {
        const key = sanitizePipeValue(st.field.key || st.field.id);
        if (!key) continue;
        if (st.baselineOn) onKeys.push(key);
        else offKeys.push(key);
    }

    const parts = ['charlib', `name:${safeName}`];
    const cleanAliases = (Array.isArray(character.aliases) ? character.aliases : [])
        .map(sanitizePipeValue)
        .filter(Boolean);
    if (cleanAliases.length > 0) {
        parts.push(`alias:${cleanAliases.join(',')}`);
    }
    if (onKeys.length > 0) {
        parts.push(`on:${onKeys.join(',')}`);
    }
    if (offKeys.length > 0) {
        parts.push(`off:${offKeys.join(',')}`);
    }

    if (outfitStore) {
        const pool = Array.isArray(allCharacters) ? allCharacters : [character];
        const eff = resolveEffectiveCharacter(character, pool);
        const effOutfitIds = Array.isArray(eff.character?.outfitIds) ? eff.character.outfitIds : [];
        const effDefaultId = String(eff.character?.defaultOutfitId || '').trim();
        const orderedIds = [];
        if (effDefaultId) orderedIds.push(effDefaultId);
        for (const oid of effOutfitIds) {
            if (oid && !orderedIds.includes(oid)) orderedIds.push(oid);
        }
        const allowedOutfitSet = toOptionalIdSet(options?.allowedOutfitIds);
        const outfitLabels = [];
        for (const oid of orderedIds) {
            if (allowedOutfitSet !== null && !allowedOutfitSet.has(oid)) continue;
            const hit = findOutfitInStore(outfitStore, oid);
            if (!hit) continue;
            const oName = sanitizePipeValue(hit.name || '');
            if (!oName) continue;
            outfitLabels.push(hit.id === effDefaultId ? `${oName}(默认)` : oName);
        }
        if (outfitLabels.length > 0) {
            parts.push(`outfits:${outfitLabels.join(', ')}`);
        }
    }

    return `[${parts.join('|')}]`;
}

/**
 * 生成激活角色的极简 [charlib|...] 目录（无激活角色返回 ''）
 * @param {Array<Object>} characters
 * @param {Array<Object>} fields
 * @param {Array<Object>|null} [allCharacters=null] 完整角色库（用于解析跨激活范围的基底继承）
 * @param {Object|Array<Object>|null} [outfitStore=null]
 * @param {{ allowedOutfitIds?: Set<string>|string[]|null }|null} [options=null]
 * @returns {string}
 */
export function buildCharLibDirectory(characters = [], fields = [], allCharacters = null, outfitStore = null, options = null) {
    if (!Array.isArray(characters) || characters.length === 0) return '';
    const pool = Array.isArray(allCharacters) ? allCharacters : characters;
    return characters
        .filter((ch) => {
            if (!ch || ch.imageEnabled === false) return false;
            if (ch.kind === 'npc') {
                const hasFields = ch.fields && typeof ch.fields === 'object'
                    && Object.values(ch.fields).some(v => String(v ?? '').trim().length > 0);
                if (!hasFields) return false;
            }
            return true;
        })
        .map(ch => buildCharLibEntry(ch, fields, pool, outfitStore, options))
        .filter(Boolean)
        .join('\n');
}

/**
 * 生成单套服装给规划 AI 看的极简目录项（[outfitlib|name:...|alias:...]）
 * @param {Object} outfit
 * @returns {string}
 */
export function buildOutfitLibEntry(outfit) {
    if (!outfit || typeof outfit !== 'object') return '';
    const safeName = sanitizePipeValue(outfit.name || '');
    if (!safeName) return '';
    const parts = ['outfitlib', `name:${safeName}`];
    const cleanAliases = (Array.isArray(outfit.aliases) ? outfit.aliases : [])
        .map(sanitizePipeValue)
        .filter(Boolean);
    if (cleanAliases.length > 0) {
        parts.push(`alias:${cleanAliases.join(',')}`);
    }
    return `[${parts.join('|')}]`;
}

/**
 * 生成当前激活共享服装的极简 [outfitlib|...] 目录（无激活服装返回 ''）
 * @param {Array<Object>} outfits
 * @returns {string}
 */
export function buildOutfitLibDirectory(outfits = []) {
    if (!Array.isArray(outfits) || outfits.length === 0) return '';
    return outfits
        .map(buildOutfitLibEntry)
        .filter(Boolean)
        .join('\n');
}

/**
 * 展开槽位中的单个角色条目（接入 promptAssemblerCore.characterResolverFn）
 * @param {Object} charEntry
 * @param {Object} store
 * @param {Object|Array<Object>|null} [outfitStore=null]
 * @param {{ allowedDefaultOutfitIds?: Set<string>|string[]|null }|null} [options=null]
 * @returns {{ prompt: string, uc: string, pos: string, missing: boolean, warning: string, matchedCharId: string, matchedCharName: string, fieldStates: Array, matchedOutfitId: string, matchedOutfitName: string, outfitMode: 'none'|'default'|'explicit'|'missing', outfitFieldStates: Array }}
 */
export function resolveCharacterEntryCore(charEntry, store, outfitStore = null, options = null) {
    const sceneTags = String(charEntry?.tags ?? '').trim();
    const sceneUc = String(charEntry?.uc ?? '').trim();
    const pos = String(charEntry?.pos ?? '').trim();

    if (!charEntry?.ref) {
        return {
            prompt: sceneTags,
            uc: sceneUc,
            pos,
            missing: false,
            warning: '',
            matchedCharId: '',
            matchedCharName: '',
            fieldStates: [],
            matchedOutfitId: '',
            matchedOutfitName: '',
            outfitMode: 'none',
            outfitFieldStates: [],
        };
    }

    const character = findCharacterInStore(store, charEntry.ref);
    if (!character) {
        const refLabel = String(charEntry.ref.name || charEntry.ref.charId || '未命名').trim();
        return {
            prompt: sceneTags,
            uc: sceneUc,
            pos,
            missing: true,
            warning: `角色库中未找到角色「${refLabel}」，当前仅使用本幕手写词条`,
            matchedCharId: '',
            matchedCharName: '',
            fieldStates: [],
            matchedOutfitId: '',
            matchedOutfitName: '',
            outfitMode: 'none',
            outfitFieldStates: [],
        };
    }

    const fields = Array.isArray(store?.fields) ? store.fields : [];
    const allCharacters = Array.isArray(store?.characters) ? store.characters : [];
    const eff = resolveEffectiveCharacter(character, allCharacters);
    const fieldStates = computeCharacterFieldStates(character, fields, charEntry.ref, allCharacters);

    const posParts = [];
    const negParts = [];
    for (const st of fieldStates) {
        if (!st.active) continue;
        if (st.field.role === 'negative') negParts.push(st.value);
        else posParts.push(st.value);
    }

    // 服装库装配优先级：outfit:none → 不装配；显式 outfit:名称 → 查服装库；未指定且未 drop:outfit → 角色默认服装
    const warnings = [];
    if (eff.missingBase) {
        warnings.push(`角色「${character.name}」继承的基底角色已缺失，当前仅展开本角色自有词条`);
    }

    const rawOutfitRef = String(charEntry.ref.outfit ?? '').trim();
    const dropWholeOutfit = Array.isArray(charEntry.ref.drop)
        && charEntry.ref.drop.some(t => String(t ?? '').trim().toLowerCase() === 'outfit');

    let matchedOutfit = null;
    let outfitMode = 'none';
    let outfitFieldStates = [];

    if (rawOutfitRef.toLowerCase() === 'none') {
        outfitMode = 'none';
    } else if (rawOutfitRef) {
        matchedOutfit = outfitStore ? findOutfitInStore(outfitStore, rawOutfitRef) : null;
        if (matchedOutfit) {
            outfitMode = 'explicit';
        } else {
            outfitMode = 'missing';
            warnings.push(`服装库中未找到服装「${rawOutfitRef}」，本次仅使用角色外貌与本幕手写词条`);
        }
    } else if (!dropWholeOutfit) {
        const allowedDefaultSet = toOptionalIdSet(options?.allowedDefaultOutfitIds);
        const effDefOutfitId = String(eff.character?.defaultOutfitId || '').trim();
        if (effDefOutfitId && outfitStore && (allowedDefaultSet === null || allowedDefaultSet.has(effDefOutfitId))) {
            matchedOutfit = findOutfitInStore(outfitStore, effDefOutfitId);
            if (matchedOutfit) {
                outfitMode = 'default';
            }
        }
    }

    if (matchedOutfit) {
        outfitFieldStates = computeOutfitFieldStates(matchedOutfit, charEntry.ref, charEntry.ref);
        for (const st of outfitFieldStates) {
            if (!st.active) continue;
            if (st.field.role === 'negative') negParts.push(st.value);
            else posParts.push(st.value);
        }
    }

    const prompt = joinPromptParts([...posParts, sceneTags]);
    const uc = joinPromptParts([...negParts, sceneUc]);

    return {
        prompt,
        uc,
        pos,
        missing: false,
        warning: warnings.join('；'),
        matchedCharId: character.id,
        matchedCharName: character.name,
        fieldStates,
        matchedOutfitId: matchedOutfit?.id || '',
        matchedOutfitName: matchedOutfit?.name || '',
        outfitMode,
        outfitFieldStates,
    };
}
