// src/services/image/promptAssemblerCore.js
// 单槽生图请求与提示词预览组装器（零 ST 依赖，预留 M3 characterResolverFn 挂载口）。

import { parseImageSize } from '../../config/imageConfigTemplate.js';
import { PRESET_NONE_SENTINEL } from './imagePlanModel.js';
import { applyTransparentBgTag, isV5Model } from './naiPayload.js';
import { applyPresetToPrompts, joinPromptParts, stripPromptChineseTranslations } from './presetResolverCore.js';

/**
 * 组装单个 Slot 的生图请求与人类可读预览
 * @param {Object} slot
 * @param {Object} [options]
 * @param {Object} [options.imageConfig]
 * @param {(presetRef: string|null|undefined) => Object} [options.resolvePresetFn]
 * @param {(charEntry: Object, slot: Object) => { prompt?: string, uc?: string, pos?: string, missing?: boolean }} [options.characterResolverFn]
 * @returns {{ request: Object, presetInfo: Object, preview: Object }}
 */
export function assembleSlotPromptCore(slot, options = {}) {
    const cfg = options.imageConfig || {};
    const naiCfg = cfg.nai || {};
    const promptCfg = slot?.prompt && typeof slot.prompt === 'object' ? slot.prompt : {};

    const defaultDims = parseImageSize(naiCfg.defaultSize || '832x1216', { width: 832, height: 1216 });
    const sizeDims = promptCfg.size ? parseImageSize(promptCfg.size, defaultDims) : defaultDims;
    const sizeStr = `${sizeDims.width}x${sizeDims.height}`;

    // 预设三态：PRESET_NONE_SENTINEL => 明确不用预设(null)；'' => 跟随默认(undefined)；其余 => 指定预设
    let requestPresetId;
    if (promptCfg.presetId === PRESET_NONE_SENTINEL) {
        requestPresetId = null;
    } else if (!promptCfg.presetId) {
        requestPresetId = undefined;
    } else {
        requestPresetId = promptCfg.presetId;
    }

    const presetInfo = typeof options.resolvePresetFn === 'function'
        ? options.resolvePresetFn(requestPresetId)
        : { status: 'none', id: '', name: '', prefix: '', suffix: '', negative: '', missing: false, reason: '' };

    const rawChars = Array.isArray(promptCfg.characters) ? promptCfg.characters : [];
    const characters = [];
    const previewMeta = [];
    for (const ch of rawChars) {
        if (!ch || typeof ch !== 'object') continue;
        if (typeof options.characterResolverFn === 'function') {
            const resolvedChar = options.characterResolverFn(ch, slot) || {};
            const charPrompt = stripPromptChineseTranslations(String(resolvedChar.prompt ?? ch.tags ?? ''));
            const charUc = stripPromptChineseTranslations(String(resolvedChar.uc ?? ch.uc ?? ''));
            const charPos = String(resolvedChar.pos ?? ch.pos ?? '').trim();
            if (charPrompt || charUc || resolvedChar.missing) {
                characters.push({
                    pos: charPos,
                    prompt: charPrompt,
                    uc: charUc,
                    ref: ch.ref || null,
                });
                previewMeta.push({
                    matchedCharName: String(resolvedChar.matchedCharName || '').trim(),
                    missing: Boolean(resolvedChar.missing),
                    warning: String(resolvedChar.warning || '').trim(),
                });
            }
        } else {
            const charPrompt = stripPromptChineseTranslations(String(ch.tags || ''));
            const charUc = stripPromptChineseTranslations(String(ch.uc || ''));
            if (charPrompt || charUc) {
                characters.push({
                    pos: String(ch.pos || '').trim(),
                    prompt: charPrompt,
                    uc: charUc,
                    ref: ch.ref || null,
                });
                previewMeta.push({
                    matchedCharName: '',
                    missing: false,
                    warning: '',
                });
            }
        }
    }

    const scenePrompt = stripPromptChineseTranslations(String(promptCfg.scene || ''));
    const sceneNeg = stripPromptChineseTranslations(String(promptCfg.neg || ''));
    const { positive: resolvedPositive, negative: resolvedNegative } = applyPresetToPrompts({
        prompt: scenePrompt,
        negative: sceneNeg,
        preset: presetInfo,
    });

    const model = naiCfg.model || 'nai-diffusion-4-5-full';
    const transparentBg = Boolean(promptCfg.transparentBg);
    const effectiveTransparentBg = transparentBg && isV5Model(model);
    const request = {
        prompt: scenePrompt,
        negative: sceneNeg,
        size: sizeStr,
        presetId: requestPresetId,
        characters,
        ...(transparentBg ? { transparentBg: true } : {}),
    };

    const rawPreviewPositive = resolvedPositive || joinPromptParts([scenePrompt]);
    const preview = {
        size: sizeStr,
        transparentBg: effectiveTransparentBg,
        presetName: presetInfo?.status === 'ok'
            ? presetInfo.name
            : (requestPresetId === null ? '不使用画风预设' : (presetInfo?.missing ? `${presetInfo.name}（已缺失）` : '无')),
        presetWarning: presetInfo?.missing ? (presetInfo.reason || `画风预设不可用: ${presetInfo.name}`) : '',
        positive: applyTransparentBgTag(rawPreviewPositive, transparentBg, model),
        negative: resolvedNegative || joinPromptParts([sceneNeg]),
        characters: characters.map((c, idx) => ({
            pos: c.pos || '自动',
            prompt: c.prompt,
            uc: c.uc,
            refName: previewMeta[idx]?.matchedCharName || c.ref?.name || c.ref?.charId || '',
            missing: Boolean(previewMeta[idx]?.missing),
            warning: previewMeta[idx]?.warning || '',
        })),
    };

    return {
        request,
        presetInfo,
        preview,
    };
}
