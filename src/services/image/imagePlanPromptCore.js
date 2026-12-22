// src/services/image/imagePlanPromptCore.js
// 正文配图规划提示词组合与占位符展开（零 ST 依赖）。
// 默认提示词文本统一维护在 src/builtins/prompts/imagePrompts.js，此处保留兼容再导出。

import {
    buildDefaultImagePlanPrompt,
    DEFAULT_SUPPLEMENT_IMAGE_PROMPT_LABEL,
    buildDefaultSupplementImagePrompt,
    DEFAULT_SLOT_EDIT_PROMPT_LABEL,
    buildDefaultSlotEditPrompt,
} from '../../builtins/prompts/imagePrompts.js';

export {
    buildDefaultImagePlanPrompt,
    DEFAULT_SUPPLEMENT_IMAGE_PROMPT_LABEL,
    buildDefaultSupplementImagePrompt,
    DEFAULT_SLOT_EDIT_PROMPT_LABEL,
    buildDefaultSlotEditPrompt,
};

/**
 * 展开槽位 AI 修改模板占位符（同时兼容 ccore_image::... 新写法与旧扁平别名）
 * @param {string} template
 * @param {Object} [vars]
 * @returns {string}
 */
export function expandSlotEditPrompt(template, {
    userRequest = '',
    currentSlotText = '',
    charLibText = '',
    charsOnlyText = '',
    outfitsOnlyText = '',
    contextText = '',
    defaultSize = '832x1216',
} = {}) {
    const raw = String(template ?? '').trim() || buildDefaultSlotEditPrompt();
    const safeSize = String(defaultSize || '832x1216').trim() || '832x1216';
    const safeChars = String(charsOnlyText || charLibText || '');
    const safeOutfits = String(outfitsOnlyText || '');
    const hasReq = /\{\{\s*(?:ccore_image::edit_request|ccore_image_edit_request|ccore_input(?:::input)?|ccore_user_input)\s*\}\}/i.test(raw);
    const hasSlot = /\{\{\s*(?:ccore_image::slot|ccore_image_current_slot)\s*\}\}/i.test(raw);

    let out = raw
        .replace(/\{\{\s*(?:ccore_image::edit_request|ccore_image_edit_request|ccore_input(?:::input)?|ccore_user_input)\s*\}\}/gi, () => String(userRequest || '').trim() || '（请优化当前镜头构图与标签表现力）')
        .replace(/\{\{\s*(?:ccore_image::slot|ccore_image_current_slot)\s*\}\}/gi, () => String(currentSlotText || '').trim() || '（空槽位）')
        .replace(/\{\{\s*(?:ccore_image::charlib|ccore_image_charlib)\s*\}\}/gi, () => String(charLibText || '').trim() || '（当前无激活角色/服装目录）')
        .replace(/\{\{\s*ccore_image::chars\s*\}\}/gi, () => safeChars.trim() || '（当前无激活角色）')
        .replace(/\{\{\s*ccore_image::outfits\s*\}\}/gi, () => safeOutfits.trim() || '（当前无激活服装）')
        .replace(/\{\{\s*(?:ccore_image::slot_context|ccore_image_slot_context)\s*\}\}/gi, () => String(contextText || '').trim() || '（未附带正文参考）')
        .replace(/\{\{\s*(?:ccore_image::size|ccore_image_default_size)\s*\}\}/gi, safeSize);

    if (!hasReq && String(userRequest || '').trim()) {
        out = `【修改要求】\n${String(userRequest).trim()}\n\n${out}`;
    }
    if (!hasSlot && String(currentSlotText || '').trim()) {
        out = `${out}\n\n当前槽位方案：\n${String(currentSlotText).trim()}`;
    }
    return out;
}

/**
 * 展开规划提示词中的文生图专用占位符（同时兼容 ccore_image::... 新写法与旧扁平别名）
 * @param {string} template
 * @param {Object} [vars]
 * @returns {string}
 */
export function expandImagePlanPlaceholders(template, {
    defaultSize = '832x1216',
    charLibText = '',
    charsOnlyText = '',
    outfitsOnlyText = '',
    currentPlanText = '',
} = {}) {
    if (typeof template !== 'string' || !template) return '';
    const safeSize = String(defaultSize || '832x1216').trim() || '832x1216';
    const safePlan = String(currentPlanText || '').trim() || '（当前尚无已有配图方案）';
    const safeChars = String(charsOnlyText || charLibText || '');
    const safeOutfits = String(outfitsOnlyText || '');

    return template
        .replace(/\{\{\s*(?:ccore_image::size|ccore_image_default_size)\s*\}\}/gi, safeSize)
        .replace(/\{\{\s*(?:ccore_image::charlib|ccore_image_charlib)\s*\}\}/gi, () => String(charLibText || ''))
        .replace(/\{\{\s*ccore_image::chars\s*\}\}/gi, () => safeChars)
        .replace(/\{\{\s*ccore_image::outfits\s*\}\}/gi, () => safeOutfits)
        .replace(/\{\{\s*(?:ccore_image::plan(?:::current)?|ccore_image_current_plan)\s*\}\}/gi, () => safePlan);
}

/**
 * 组合 `promptLibraryStore` 选中条目与默认内置规划提示词
 * @param {Object} [params]
 * @returns {{ prompt: string, role: string, usedDefault: boolean }}
 */
export function resolveImagePlanningPromptCore({
    entryContent = '',
    entryRole = '',
    systemPrompt = '',
    defaultSize = '832x1216',
    charLibText = '',
    charsOnlyText = '',
    outfitsOnlyText = '',
    currentPlanText = '',
    includeCharLibGuide = false,
    expand = true,
} = {}) {
    const partEntry = typeof entryContent === 'string' ? entryContent.trim() : '';
    const partCustom = typeof systemPrompt === 'string' ? systemPrompt.trim() : '';

    let rawPrompt = '';
    let usedDefault = false;
    if (partEntry && partCustom) {
        rawPrompt = `${partEntry}\n\n${partCustom}`;
    } else if (partEntry) {
        rawPrompt = partEntry;
    } else if (partCustom) {
        rawPrompt = partCustom;
    } else {
        rawPrompt = buildDefaultImagePlanPrompt({
            defaultSize,
            charLibText,
            includeCharLibGuide,
        });
        usedDefault = true;
    }

    const finalPrompt = expand
        ? expandImagePlanPlaceholders(rawPrompt, {
            defaultSize,
            charLibText,
            charsOnlyText,
            outfitsOnlyText,
            currentPlanText,
        })
        : rawPrompt;

    const role = (entryRole === 'system' || entryRole === 'assistant' || entryRole === 'user')
        ? entryRole
        : 'user';

    return {
        prompt: finalPrompt,
        role,
        usedDefault,
    };
}
