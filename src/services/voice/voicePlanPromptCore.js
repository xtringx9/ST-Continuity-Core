// src/services/voice/voicePlanPromptCore.js
// 正文配音规划提示词组合与占位符展开（零 ST 依赖）。
// 默认提示词文本统一维护在 src/builtins/prompts/voicePrompts.js，此处保留兼容再导出。

import {
    VOICE_LANG_LABELS,
    DEFAULT_VOICE_PROMPT_LABEL,
    DEFAULT_OPTIMIZE_VOICE_PROMPT_LABEL,
    DEFAULT_PRONUNCIATION_VOICE_PROMPT_LABEL,
    DEFAULT_VOICE_SLOT_EDIT_PROMPT_LABEL,
    DEFAULT_SUPPLEMENT_VOICE_PROMPT_LABEL,
    buildTargetLangRule,
    buildNarrationRule,
    buildDefaultVoicePlanPromptTemplate,
    buildDefaultVoicePlanPrompt,
    buildDefaultOptimizeVoicePlanPromptTemplate,
    buildDefaultPronunciationVoicePlanPromptTemplate,
    buildDefaultSupplementVoicePlanPromptTemplate,
    buildDefaultVoiceSlotEditPrompt,
} from '../../builtins/prompts/voicePrompts.js';

export {
    VOICE_LANG_LABELS,
    DEFAULT_VOICE_PROMPT_LABEL,
    DEFAULT_OPTIMIZE_VOICE_PROMPT_LABEL,
    DEFAULT_PRONUNCIATION_VOICE_PROMPT_LABEL,
    DEFAULT_VOICE_SLOT_EDIT_PROMPT_LABEL,
    DEFAULT_SUPPLEMENT_VOICE_PROMPT_LABEL,
    buildDefaultVoicePlanPromptTemplate,
    buildDefaultVoicePlanPrompt,
    buildDefaultOptimizeVoicePlanPromptTemplate,
    buildDefaultPronunciationVoicePlanPromptTemplate,
    buildDefaultSupplementVoicePlanPromptTemplate,
    buildDefaultVoiceSlotEditPrompt,
};

/**
 * 展开配音规划提示词模板占位符
 * @param {string} template
 * @param {{ voiceLibText?: string, targetLanguage?: string, includeNarration?: boolean, currentPlanText?: string }} [vars]
 * @returns {string}
 */
export function expandVoicePlanPlaceholders(template, vars = {}) {
    const src = String(template || '');
    const langKey = Object.prototype.hasOwnProperty.call(VOICE_LANG_LABELS, vars.targetLanguage)
        ? vars.targetLanguage
        : 'same';
    const targetLangOut = langKey === 'same' ? 'auto' : langKey;
    const safePlan = String(vars.currentPlanText || '').trim() || '（当前尚无已有配音方案）';
    return src
        .replace(/\{\{\s*ccore_voice::voicelib\s*\}\}/gi, () => String(vars.voiceLibText || ''))
        .replace(/\{\{\s*ccore_voice::target_lang_rule\s*\}\}/gi, () => buildTargetLangRule(langKey))
        .replace(/\{\{\s*ccore_voice::narration_rule\s*\}\}/gi, () => buildNarrationRule(Boolean(vars.includeNarration)))
        .replace(/\{\{\s*ccore_voice::target_lang\s*\}\}/gi, targetLangOut)
        .replace(/\{\{\s*ccore_voice::plan(?:::current)?\s*\}\}/gi, () => safePlan);
}

/**
 * 展开「修改配音槽位」模板占位符
 * @param {string} template
 * @param {{ userRequest?: string, currentSlotText?: string, voiceLibText?: string, contextText?: string, targetLang?: string }} [vars]
 * @returns {string}
 */
export function expandVoiceSlotEditPrompt(template, vars = {}) {
    const src = String(template || '');
    const safeReq = String(vars.userRequest || '').trim() || '（请根据上下文优化本句台词的情绪标签、语气停顿与语速）';
    const safeSlot = String(vars.currentSlotText || '').trim() || '（空槽位）';
    const safeLib = String(vars.voiceLibText || '').trim() || '（当前未配置声线库目录）';
    const safeCtx = String(vars.contextText || '').trim() || '（未附带上下文）';
    const rawLang = String(vars.targetLang || 'auto').trim().toLowerCase();
    const safeLang = ['zh', 'ja', 'en', 'auto'].includes(rawLang) ? rawLang : 'auto';

    let out = src
        .replace(/\{\{\s*(?:ccore_voice::request|ccore_input(?:::input)?|ccore_user_input)\s*\}\}/gi, () => safeReq)
        .replace(/\{\{\s*ccore_voice::slot\s*\}\}/gi, () => safeSlot)
        .replace(/\{\{\s*ccore_voice::voicelib\s*\}\}/gi, () => safeLib)
        .replace(/\{\{\s*ccore_voice::context\s*\}\}/gi, () => safeCtx)
        .replace(/\{\{\s*ccore_voice::lang\s*\}\}/gi, safeLang);

    if (!/\{\{\s*(?:ccore_voice::request|ccore_input(?:::input)?|ccore_user_input)\s*\}\}/i.test(src) && safeReq) {
        out = `### 修改要求（最高优先级）\n${safeReq}\n\n${out}`;
    }
    if (!/\{\{\s*ccore_voice::slot\s*\}\}/i.test(src) && safeSlot) {
        out = `${out}\n\n### 当前待改写槽位\n${safeSlot}`;
    }
    return out;
}
