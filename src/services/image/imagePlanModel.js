// src/services/image/imagePlanModel.js
// 配图方案（ImagePlan）与槽位（Slot）数据模型归一化（零 ST 依赖）。

import { parseImageSize } from '../../config/imageConfigTemplate.js';

export const PRESET_NONE_SENTINEL = '__none__';
export const CHAR_VIEWS = Object.freeze(['front', 'side', 'back']);
export const CHAR_HEAD_STATES = Object.freeze(['on', 'off']);
export const CHAR_STATES = Object.freeze(['sfw', 'nsfw', 'none']);

function normalizeTagArray(raw) {
    if (Array.isArray(raw)) {
        return [...new Set(raw.map(item => String(item ?? '').trim()).filter(Boolean))];
    }
    if (typeof raw === 'string') {
        return [...new Set(raw.split(',').map(item => item.trim()).filter(Boolean))];
    }
    return [];
}

/**
 * 规范化角色坐标输入（保留 A1~E5 网格或 x,y 浮点，非法或空值返回 ''）
 * @param {*} rawPos
 * @returns {string}
 */
export function normalizeGridPosition(rawPos) {
    if (rawPos === null || rawPos === undefined) return '';
    if (typeof rawPos === 'object' && !Array.isArray(rawPos)) {
        const x = Number(rawPos.x);
        const y = Number(rawPos.y);
        if (Number.isFinite(x) && Number.isFinite(y)) {
            const cx = Math.max(0, Math.min(1, Math.round(x * 100) / 100));
            const cy = Math.max(0, Math.min(1, Math.round(y * 100) / 100));
            return `${cx},${cy}`;
        }
        return '';
    }

    const str = String(rawPos).trim();
    if (!str) return '';
    const upper = str.toUpperCase();
    const gridMatch = upper.match(/^([A-E])\s*([1-5])$/);
    if (gridMatch) {
        return `${gridMatch[1]}${gridMatch[2]}`;
    }

    const floatMatch = str.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (floatMatch) {
        const x = Number(floatMatch[1]);
        const y = Number(floatMatch[2]);
        if (Number.isFinite(x) && Number.isFinite(y)) {
            const cx = Math.max(0, Math.min(1, Math.round(x * 100) / 100));
            const cy = Math.max(0, Math.min(1, Math.round(y * 100) / 100));
            return `${cx},${cy}`;
        }
    }
    return '';
}

/**
 * 规范化 M3 角色库引用结构（无有效引用时返回 null）
 * @param {*} rawRef
 * @returns {Object|null}
 */
export function normalizeCharRef(rawRef) {
    if (!rawRef) return null;
    if (typeof rawRef === 'string') {
        const name = rawRef.trim();
        if (!name) return null;
        return {
            charId: '',
            name,
            outfit: '',
            view: 'front',
            head: 'on',
            upper: 'sfw',
            lower: 'sfw',
            add: [],
            drop: [],
        };
    }
    if (typeof rawRef !== 'object' || Array.isArray(rawRef)) return null;

    const charId = typeof rawRef.charId === 'string' ? rawRef.charId.trim() : '';
    const name = typeof rawRef.name === 'string' ? rawRef.name.trim() : '';
    if (!charId && !name) return null;

    const rawOutfit = typeof rawRef.outfit === 'string' ? rawRef.outfit.trim() : '';
    const outfit = rawOutfit.toLowerCase() === 'none' ? 'none' : rawOutfit;

    return {
        charId,
        name,
        outfit,
        view: CHAR_VIEWS.includes(rawRef.view) ? rawRef.view : 'front',
        head: CHAR_HEAD_STATES.includes(rawRef.head) ? rawRef.head : 'on',
        upper: CHAR_STATES.includes(rawRef.upper) ? rawRef.upper : 'sfw',
        lower: CHAR_STATES.includes(rawRef.lower) ? rawRef.lower : 'sfw',
        add: normalizeTagArray(rawRef.add),
        drop: normalizeTagArray(rawRef.drop),
    };
}

/**
 * 规范化槽位内的单角色结构
 * @param {*} rawChar
 * @returns {{ ref: Object|null, pos: string, tags: string, uc: string }|null}
 */
export function normalizeCharacter(rawChar) {
    if (!rawChar || typeof rawChar !== 'object') return null;
    const ref = normalizeCharRef(rawChar.ref);
    const pos = normalizeGridPosition(rawChar.pos);
    const tags = typeof rawChar.tags === 'string' ? rawChar.tags.trim() : '';
    const uc = typeof rawChar.uc === 'string' ? rawChar.uc.trim() : '';
    if (!ref && !tags && !uc) return null;
    return { ref, pos, tags, uc };
}

/**
 * 规范化单张图片指针记录
 * @param {*} rawImg
 * @returns {{ imageId: string, path: string, seed: number|null, createdAt: number }|null}
 */
export function normalizeImageRecord(rawImg) {
    if (!rawImg || typeof rawImg !== 'object') return null;
    const imageId = typeof rawImg.imageId === 'string' ? rawImg.imageId.trim() : '';
    const path = typeof rawImg.path === 'string' ? rawImg.path.trim() : '';
    if (!imageId || !path) return null;

    const rawSeed = rawImg.seed;
    const seedNum = (rawSeed !== null && rawSeed !== undefined && rawSeed !== '') ? Number(rawSeed) : NaN;
    const seed = Number.isInteger(seedNum) && seedNum >= 0 ? seedNum : null;
    const createdAtNum = Number(rawImg.createdAt);
    const createdAt = Number.isFinite(createdAtNum) && createdAtNum > 0 ? createdAtNum : Date.now();
    const presetId = typeof rawImg.presetId === 'string' ? rawImg.presetId.trim() : '';

    return {
        imageId,
        path,
        seed,
        createdAt,
        ...(presetId ? { presetId } : {}),
    };
}

/**
 * 生成不冲突的槽位 id（s1, s2, ...）
 * @param {Array} [slots=[]]
 * @returns {string}
 */
export function nextSlotId(slots = []) {
    const used = new Set((Array.isArray(slots) ? slots : []).map(s => String(s?.slotId || '').trim()).filter(Boolean));
    let n = 1;
    while (used.has(`s${n}`)) n += 1;
    return `s${n}`;
}

/**
 * 规范化单个配图槽位
 * @param {*} rawSlot
 * @param {{ index?: number, defaultSize?: string }} [options]
 * @returns {Object}
 */
export function normalizeSlot(rawSlot, { index = 0, defaultSize = '832x1216' } = {}) {
    const src = rawSlot && typeof rawSlot === 'object' ? rawSlot : {};
    const fallbackDims = parseImageSize(defaultSize, { width: 832, height: 1216 });
    const fallbackSizeStr = `${fallbackDims.width}x${fallbackDims.height}`;

    const slotId = (typeof src.slotId === 'string' && src.slotId.trim())
        ? src.slotId.trim()
        : `s${index + 1}`;

    const rawAnchor = src.anchor && typeof src.anchor === 'object' ? src.anchor : {};
    const rawPara = Number(rawAnchor.para);
    const rawOcc = Number(rawAnchor.occurrence);
    const anchor = {
        quote: typeof rawAnchor.quote === 'string' ? rawAnchor.quote.trim() : '',
        para: Number.isInteger(rawPara) && rawPara >= 0 ? rawPara : 0,
        occurrence: Number.isInteger(rawOcc) && rawOcc >= 0 ? rawOcc : 0,
        at: rawAnchor.at === 'before' ? 'before' : 'after',
    };

    const rawPrompt = src.prompt && typeof src.prompt === 'object' ? src.prompt : {};
    const parsedDims = rawPrompt.size
        ? parseImageSize(String(rawPrompt.size), fallbackDims)
        : fallbackDims;
    const presetId = typeof rawPrompt.presetId === 'string' ? rawPrompt.presetId.trim() : '';

    const rawChars = Array.isArray(rawPrompt.characters) ? rawPrompt.characters : [];
    const characters = rawChars.map(normalizeCharacter).filter(Boolean);

    const prompt = {
        scene: typeof rawPrompt.scene === 'string' ? rawPrompt.scene.trim() : '',
        neg: typeof rawPrompt.neg === 'string' ? rawPrompt.neg.trim() : '',
        nl: typeof rawPrompt.nl === 'string' ? rawPrompt.nl : '',
        size: `${parsedDims.width}x${parsedDims.height}`,
        presetId: presetId || (rawPrompt.presetId === '' ? '' : fallbackSizeStr && ''),
        characters,
        ...(rawPrompt.transparentBg === true ? { transparentBg: true } : {}),
    };

    const rawImages = Array.isArray(src.images) ? src.images : [];
    const images = [];
    const seenIds = new Set();
    for (const img of rawImages) {
        const norm = normalizeImageRecord(img);
        if (!norm || seenIds.has(norm.imageId)) continue;
        seenIds.add(norm.imageId);
        images.push(norm);
    }

    let activeImageId = typeof src.activeImageId === 'string' ? src.activeImageId.trim() : '';
    if (images.length === 0) {
        activeImageId = '';
    } else if (!seenIds.has(activeImageId)) {
        activeImageId = images[images.length - 1].imageId;
    }

    const rawMig = src.migratedFrom && typeof src.migratedFrom === 'object' ? src.migratedFrom : null;
    const remappedAtNum = Number(rawMig?.remappedAt);
    const migratedFrom = rawMig && rawMig.source
        ? {
            source: String(rawMig.source).trim(),
            md5: String(rawMig.md5 || '').trim(),
            rawPrompt: String(rawMig.rawPrompt || '').trim(),
            originalTag: String(rawMig.originalTag || '').trim(),
            ...(Number.isFinite(remappedAtNum) && remappedAtNum > 0 ? { remappedAt: remappedAtNum } : {}),
        }
        : null;

    const slotObj = {
        slotId,
        anchor,
        prompt,
        images,
        activeImageId,
    };
    if (migratedFrom) slotObj.migratedFrom = migratedFrom;
    return slotObj;
}

/**
 * 规范化整份配图方案（ImagePlan）
 * @param {*} rawPlan
 * @param {{ defaultSize?: string }} [options]
 * @returns {Object}
 */
export function normalizeImagePlan(rawPlan, { defaultSize = '832x1216' } = {}) {
    const src = rawPlan && typeof rawPlan === 'object' ? rawPlan : {};
    const source = ['ai', 'manual', 'migrated'].includes(src.source) ? src.source : 'ai';
    const createdAtNum = Number(src.createdAt);
    const createdAt = Number.isFinite(createdAtNum) && createdAtNum > 0 ? createdAtNum : Date.now();

    const rawSlots = Array.isArray(src.slots) ? src.slots : [];
    const slots = [];
    const seenSlotIds = new Set();
    rawSlots.forEach((slot, idx) => {
        const normalized = normalizeSlot(slot, { index: idx, defaultSize });
        if (seenSlotIds.has(normalized.slotId)) {
            normalized.slotId = nextSlotId(slots);
        }
        seenSlotIds.add(normalized.slotId);
        slots.push(normalized);
    });

    const out = {
        text: typeof src.text === 'string' ? src.text : '',
        source,
        createdAt,
        slots,
    };
    if (Array.isArray(src.promptIds) && src.promptIds.length > 0) {
        out.promptIds = [...new Set(src.promptIds.map(id => String(id || '').trim()).filter(Boolean))];
    }
    return out;
}

/**
 * 创建空白槽位（供手动新增配图槽位使用）
 * @param {Object} [params]
 * @returns {Object}
 */
export function createEmptySlot({
    slotId = 's1',
    para = 0,
    quote = '',
    at = 'after',
    defaultSize = '832x1216',
} = {}) {
    return normalizeSlot({
        slotId,
        anchor: {
            quote,
            para: Math.max(0, Math.trunc(Number(para) || 0)),
            occurrence: 0,
            at: at === 'before' ? 'before' : 'after',
        },
        prompt: {
            scene: '',
            neg: '',
            nl: '',
            size: defaultSize,
            presetId: '',
            characters: [],
        },
        images: [],
        activeImageId: '',
    }, { defaultSize });
}
