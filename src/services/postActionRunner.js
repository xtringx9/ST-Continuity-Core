// src/services/postActionRunner.js
// 提示词后置动作运行时执行器：内置声明式动作（copy_only / save_generator / module_update / image_plan_merge）
// 与受信任哈希门控的 custom_script 执行。

import configManager from '../singleton/configManager.js';
import generatedContentCache from '../singleton/generatedContentCache.js';
import {
    MODULE_GEN_NAME,
    IMAGE_GEN_NAME,
    appendGeneratorContent,
    writeGeneratorContent,
    getActiveGeneratorSwipe,
} from '../core/floorModuleStore.js';
import {
    getActiveImagePlan,
    saveImagePlan,
} from './image/imagePlanStore.js';
import {
    getExtraActiveImagePlan,
    saveExtraImagePlan,
} from './image/extraImageStore.js';
import {
    getActiveVoicePlan,
    saveVoicePlan,
} from './voice/voicePlanStore.js';
import {
    getExtraActiveVoicePlan,
    saveExtraVoicePlan,
} from './voice/extraVoiceStore.js';
import { parseVoicePlanText } from './voice/voicePlanParser.js';
import { normalizeVoicePlan } from './voice/voicePlanModel.js';
import voiceProfileStore from '../singleton/voiceProfileStore.js';
import { resolveEffectiveVoiceTargetLanguage } from '../config/voiceConfigTemplate.js';
import {
    parseImagePlanText,
    mergeImagePlansCore,
} from './image/imagePlanParser.js';
import { normalizeImagePlan } from './image/imagePlanModel.js';
import {
    resolveCharacterRefForParser,
    resolveOutfitRefForParser,
} from './image/characterResolver.js';
import { resolvePreset } from './image/presetResolver.js';
import {
    ready as postActionStoreReady,
    getPostActionById,
} from '../singleton/postActionStore.js';
import {
    normalizePromptPostAction,
    isPostActionScriptTrusted,
    mergeImagePlansBySlotIdCore,
    mergeVoicePlansBySlotIdCore,
    mergeVoicePlansAppendCore,
    buildLinkedVoicePlanPairCore,
} from './postActionCore.js';
import { showToast } from '../shared/Toast.js';
import { errorLog, infoLog } from '../utils/logger.js';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

async function copyTextToClipboard(text) {
    const str = String(text ?? '');
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(str);
            return true;
        }
    } catch { /* 回退 execCommand */ }
    try {
        const ta = document.createElement('textarea');
        ta.value = str;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    } catch {
        return false;
    }
}

function parsePlanTextWithResolvers(rawText, defaultSize) {
    return parseImagePlanText(String(rawText || ''), {
        defaultSize,
        resolvePresetId: (nameOrId) => resolvePreset(nameOrId, { fallbackToDefault: false }),
        resolveCharacterRef: resolveCharacterRefForParser,
        resolveOutfitRef: resolveOutfitRefForParser,
    });
}

async function applyImagePlanMerge({ text, mesId, outerSwipeId, writeMode, extraImageTarget }) {
    const defaultSize = configManager.getImageConfig()?.nai?.defaultSize || '832x1216';
    const parsed = parsePlanTextWithResolvers(text, defaultSize);
    if (!parsed.slots || parsed.slots.length === 0) {
        return { ok: false, summary: '未解析到有效 <ccore_image> 槽位' };
    }
    const sourcePlan = normalizeImagePlan({
        text,
        source: 'ai',
        createdAt: Date.now(),
        slots: parsed.slots,
    }, { defaultSize });

    const existing = extraImageTarget
        ? getExtraActiveImagePlan(mesId, extraImageTarget.genName, outerSwipeId, extraImageTarget.extraVersionId)
        : getActiveImagePlan(mesId, outerSwipeId);

    if (!existing) {
        const newId = extraImageTarget
            ? saveExtraImagePlan(mesId, extraImageTarget.genName, outerSwipeId, extraImageTarget.extraVersionId, sourcePlan, { mode: 'append' })
            : saveImagePlan(mesId, outerSwipeId, sourcePlan, { mode: 'append' });
        return { ok: newId >= 0, summary: newId >= 0 ? `已新建配图方案（${sourcePlan.slots.length} 槽位）` : '写入配图方案失败' };
    }

    let mergedPlan;
    let summary;
    if (writeMode === 'replace_by_id') {
        const res = mergeImagePlansBySlotIdCore(existing.plan, sourcePlan, { defaultSize });
        mergedPlan = res.plan;
        summary = `已按槽位 ID 合并（更新 ${res.updatedCount} 个、追加 ${res.addedCount} 个）`;
    } else {
        const res = mergeImagePlansCore(existing.plan, sourcePlan, { defaultSize });
        mergedPlan = res.plan;
        summary = res.skippedCount > 0
            ? `已追加合并 ${res.addedCount} 个配图槽位（跳过 ${res.skippedCount} 个重复）`
            : `已追加合并 ${res.addedCount} 个配图槽位`;
    }

    const savedId = extraImageTarget
        ? saveExtraImagePlan(mesId, extraImageTarget.genName, outerSwipeId, extraImageTarget.extraVersionId, mergedPlan, { mode: 'overwrite' })
        : saveImagePlan(mesId, outerSwipeId, mergedPlan, { mode: 'overwrite' });
    return { ok: savedId >= 0, summary: savedId >= 0 ? summary : '写回合并配图方案失败' };
}

async function applyVoicePlanMerge({ text, mesId, outerSwipeId, writeMode, extraVoiceTarget }) {
    const tl = resolveEffectiveVoiceTargetLanguage(
        configManager.getVoiceConfig(),
        voiceProfileStore.getCurrentBindingContext()?.cardKey,
    );
    const defaultLang = tl === 'same' ? 'auto' : tl;
    const parsed = parseVoicePlanText(String(text || ''), {
        defaultLang,
        resolveVoiceRef: (name) => voiceProfileStore.resolveVoiceRef(name),
    });
    if (!parsed.slots || parsed.slots.length === 0) {
        return { ok: false, summary: '未解析到有效 <ccore_voice> 槽位' };
    }
    const sourcePlan = normalizeVoicePlan({
        text,
        source: 'ai',
        createdAt: Date.now(),
        slots: parsed.slots,
    }, { defaultLang });

    const existing = extraVoiceTarget
        ? getExtraActiveVoicePlan(mesId, extraVoiceTarget.genName, outerSwipeId, extraVoiceTarget.extraVersionId)
        : getActiveVoicePlan(mesId, outerSwipeId);

    if (!existing) {
        const newId = extraVoiceTarget
            ? saveExtraVoicePlan(mesId, extraVoiceTarget.genName, outerSwipeId, extraVoiceTarget.extraVersionId, sourcePlan, { mode: 'append' })
            : saveVoicePlan(mesId, outerSwipeId, sourcePlan, { mode: 'append' });
        return { ok: newId >= 0, summary: newId >= 0 ? `已新建配音方案（${sourcePlan.slots.length} 槽位）` : '写入配音方案失败' };
    }

    if (writeMode === 'append_linked') {
        const pair = buildLinkedVoicePlanPairCore(existing.plan, sourcePlan, { defaultLang });
        const updOk = extraVoiceTarget
            ? saveExtraVoicePlan(mesId, extraVoiceTarget.genName, outerSwipeId, extraVoiceTarget.extraVersionId, pair.updatedTargetPlan, { mode: 'overwrite' })
            : saveVoicePlan(mesId, outerSwipeId, pair.updatedTargetPlan, { mode: 'overwrite' });
        const newId = extraVoiceTarget
            ? saveExtraVoicePlan(mesId, extraVoiceTarget.genName, outerSwipeId, extraVoiceTarget.extraVersionId, pair.linkedNewPlan, { mode: 'append' })
            : saveVoicePlan(mesId, outerSwipeId, pair.linkedNewPlan, { mode: 'append' });
        const ok = updOk >= 0 && newId >= 0;
        const sum = pair.inheritedAudioSlotCount > 0
            ? `已新建关联配音方案（${pair.linkedNewPlan.slots.length} 槽位，共享 ${pair.inheritedAudioSlotCount} 个旧语音）`
            : `已新建关联配音方案（${pair.linkedNewPlan.slots.length} 槽位，新旧方案已绑定共享语音组）`;
        return { ok, summary: ok ? sum : '创建关联配音方案失败' };
    }

    let mergedPlan;
    let summary;
    if (writeMode === 'replace_by_id') {
        const res = mergeVoicePlansBySlotIdCore(existing.plan, sourcePlan, { defaultLang });
        mergedPlan = res.plan;
        const parts = [`更新 ${res.updatedCount} 个`];
        if (res.addedCount > 0) parts.push(`追加 ${res.addedCount} 个`);
        if (res.preservedAudioSlotCount > 0) parts.push(`保留 ${res.preservedAudioSlotCount} 个旧语音`);
        summary = `已原地按 ID 合并配音方案（${parts.join('、')}）`;
    } else {
        const res = mergeVoicePlansAppendCore(existing.plan, sourcePlan, { defaultLang });
        mergedPlan = res.plan;
        summary = res.skippedCount > 0
            ? `已追加合并 ${res.addedCount} 个配音槽位（跳过 ${res.skippedCount} 个重复）`
            : `已追加合并 ${res.addedCount} 个配音槽位`;
    }

    const savedId = extraVoiceTarget
        ? saveExtraVoicePlan(mesId, extraVoiceTarget.genName, outerSwipeId, extraVoiceTarget.extraVersionId, mergedPlan, { mode: 'overwrite' })
        : saveVoicePlan(mesId, outerSwipeId, mergedPlan, { mode: 'overwrite' });
    return { ok: savedId >= 0, summary: savedId >= 0 ? summary : '写回合并配音方案失败' };
}

/**
 * 执行提示词绑定的后置动作
 * @param {Object} rawPostAction
 * @param {Object} runtimeCtx
 * @returns {Promise<{ handled: boolean, ok?: boolean, summary?: string, error?: string }>}
 */
export async function executePromptPostAction(rawPostAction, runtimeCtx = {}) {
    const action = normalizePromptPostAction(rawPostAction);
    if (action.type === 'follow') return { handled: false };

    const {
        text = '',
        mesId = 0,
        outerSwipeId = 0,
        generatorName = '',
        prompt = null,
        extraImageTarget = null,
        extraVoiceTarget = null,
    } = runtimeCtx;

    try {
        if (action.type === 'copy_only') {
            const ok = await copyTextToClipboard(text);
            const summary = ok ? '已将返回结果复制到剪贴板' : '复制失败（请手动从生成记录复制）';
            showToast(summary, ok ? 'success' : 'warning');
            return { handled: true, ok, summary };
        }

        if (action.type === 'save_generator') {
            const targetName = action.targetGenerator || generatorName;
            if (!targetName || targetName === IMAGE_GEN_NAME) {
                showToast('后置动作「写入生成任务」未指定有效的目标任务名', 'warning');
                return { handled: true, ok: false, summary: '缺少目标任务名' };
            }
            if (action.confirmBeforeApply) {
                const confirmed = typeof window.confirm === 'function'
                    ? window.confirm(`确定将返回内容（${text.length} 字）写入任务「${targetName}」的楼层 #${mesId} 吗？`)
                    : true;
                if (!confirmed) return { handled: true, ok: false, summary: '用户已取消写入' };
            }
            if (action.writeMode === 'overwrite') {
                const activeInner = getActiveGeneratorSwipe(mesId, targetName, outerSwipeId);
                const ok = writeGeneratorContent(mesId, targetName, outerSwipeId, activeInner, text);
                if (ok && targetName !== MODULE_GEN_NAME) generatedContentCache.set(mesId, targetName, text);
                const summary = ok ? `已覆盖写入「${targetName}」#${mesId}` : `覆盖写入「${targetName}」失败`;
                showToast(summary, ok ? 'success' : 'error');
                return { handled: true, ok, summary };
            }
            const newId = appendGeneratorContent(mesId, targetName, outerSwipeId, text, {});
            if (newId >= 0 && targetName !== MODULE_GEN_NAME) generatedContentCache.set(mesId, targetName, text);
            const summary = newId >= 0 ? `已追加新版本至「${targetName}」#${mesId}` : `写入「${targetName}」失败`;
            showToast(summary, newId >= 0 ? 'success' : 'error');
            return { handled: true, ok: newId >= 0, summary };
        }

        if (action.type === 'module_update') {
            if (!text.trim()) return { handled: true, ok: false, summary: '返回内容为空，未写入模块' };
            if (action.confirmBeforeApply) {
                const confirmed = typeof window.confirm === 'function'
                    ? window.confirm(`确定将返回内容（${text.length} 字）写入楼层 #${mesId} 的模块数据吗？`)
                    : true;
                if (!confirmed) return { handled: true, ok: false, summary: '用户已取消写入模块' };
            }
            const ok = action.writeMode === 'overwrite'
                ? writeGeneratorContent(mesId, MODULE_GEN_NAME, outerSwipeId, getActiveGeneratorSwipe(mesId, MODULE_GEN_NAME, outerSwipeId), text)
                : appendGeneratorContent(mesId, MODULE_GEN_NAME, outerSwipeId, text, {}) >= 0;
            const summary = ok ? `已写入模块数据 #${mesId}` : `写入模块数据 #${mesId} 失败`;
            showToast(summary, ok ? 'success' : 'error');
            return { handled: true, ok, summary };
        }

        if (action.type === 'image_plan_merge') {
            const res = await applyImagePlanMerge({
                text,
                mesId,
                outerSwipeId,
                writeMode: action.writeMode,
                extraImageTarget,
            });
            showToast(res.summary, res.ok ? 'success' : 'warning');
            return { handled: true, ok: res.ok, summary: res.summary };
        }

        if (action.type === 'image_slot_update') {
            if (typeof runtimeCtx.onSlotParsed !== 'function') {
                const msg = '该后置动作（更新当前配图槽位）仅适用于单槽位改写弹窗';
                showToast(msg, 'info');
                return { handled: true, ok: false, summary: msg };
            }
            const defaultSize = runtimeCtx.defaultSize || configManager.getImageConfig()?.nai?.defaultSize || '832x1216';
            const parsed = parseImagePlanText(String(text || ''), {
                paragraphs: Array.isArray(runtimeCtx.paragraphs) ? runtimeCtx.paragraphs : undefined,
                defaultSize,
                resolvePresetId: (nameOrId) => resolvePreset(nameOrId, { fallbackToDefault: false }),
                resolveCharacterRef: resolveCharacterRefForParser,
                resolveOutfitRef: resolveOutfitRefForParser,
            });
            await runtimeCtx.onSlotParsed(parsed);
            const ok = Array.isArray(parsed?.slots) && parsed.slots.length > 0;
            const summary = ok ? `已解析更新槽位（${parsed.slots.length} 个）` : `未解析到有效 <ccore_image> 槽位`;
            return { handled: true, ok, parsed, summary };
        }

        if (action.type === 'voice_plan_merge') {
            const res = await applyVoicePlanMerge({
                text,
                mesId,
                outerSwipeId,
                writeMode: action.writeMode,
                extraVoiceTarget,
            });
            showToast(res.summary, res.ok ? 'success' : 'warning');
            return { handled: true, ok: res.ok, summary: res.summary };
        }

        if (action.type === 'voice_slot_update') {
            if (typeof runtimeCtx.onSlotParsed !== 'function') {
                const msg = '该后置动作（更新当前配音槽位）仅适用于单槽位改写弹窗';
                showToast(msg, 'info');
                return { handled: true, ok: false, summary: msg };
            }
            const tl = resolveEffectiveVoiceTargetLanguage(
                configManager.getVoiceConfig(),
                voiceProfileStore.getCurrentBindingContext()?.cardKey,
            );
            const defaultLang = runtimeCtx.defaultLang || (tl === 'same' ? 'auto' : tl);
            const parsed = parseVoicePlanText(String(text || ''), {
                paragraphs: Array.isArray(runtimeCtx.paragraphs) ? runtimeCtx.paragraphs : undefined,
                defaultLang,
                resolveVoiceRef: (name) => voiceProfileStore.resolveVoiceRef(name),
            });
            await runtimeCtx.onSlotParsed(parsed);
            const ok = Array.isArray(parsed?.slots) && parsed.slots.length > 0;
            const summary = ok ? `已解析更新配音槽位（${parsed.slots.length} 个）` : `未解析到有效 <ccore_voice> 槽位`;
            return { handled: true, ok, parsed, summary };
        }

        if (action.type === 'custom_script') {
            await postActionStoreReady().catch(() => {});
            const scriptObj = getPostActionById(action.actionId);
            if (!scriptObj) {
                const msg = `未找到后置动作脚本（ID: ${action.actionId || '空'}）`;
                showToast(msg, 'error');
                return { handled: true, ok: false, summary: msg };
            }
            if (!isPostActionScriptTrusted(scriptObj)) {
                const msg = `脚本「${scriptObj.name}」尚未通过信任校验，已拦截执行。请前往提示词库「后置动作」审查并勾选信任。`;
                showToast(msg, 'warning');
                return { handled: true, ok: false, summary: msg };
            }

            const ctxApi = {
                text,
                mesId,
                outerSwipeId,
                generatorName,
                prompt,
                parseImagePlan: (raw) => parsePlanTextWithResolvers(raw ?? text, configManager.getImageConfig()?.nai?.defaultSize || '832x1216'),
                saveGenerator: (targetName, content, opts = {}) => {
                    const name = String(targetName || generatorName).trim();
                    if (!name) return false;
                    if (opts.mode === 'overwrite') {
                        const inner = opts.innerSwipeId ?? getActiveGeneratorSwipe(mesId, name, outerSwipeId);
                        return writeGeneratorContent(mesId, name, outerSwipeId, inner, String(content ?? ''));
                    }
                    return appendGeneratorContent(mesId, name, outerSwipeId, String(content ?? ''), opts.meta || {}) >= 0;
                },
                writeModuleData: (content, opts = {}) => {
                    if (opts.mode === 'overwrite') {
                        const inner = opts.innerSwipeId ?? getActiveGeneratorSwipe(mesId, MODULE_GEN_NAME, outerSwipeId);
                        return writeGeneratorContent(mesId, MODULE_GEN_NAME, outerSwipeId, inner, String(content ?? ''));
                    }
                    return appendGeneratorContent(mesId, MODULE_GEN_NAME, outerSwipeId, String(content ?? ''), opts.meta || {}) >= 0;
                },
                mergeImagePlan: (raw, opts = {}) => applyImagePlanMerge({
                    text: String(raw ?? text),
                    mesId: opts.mesId ?? mesId,
                    outerSwipeId: opts.outerSwipeId ?? outerSwipeId,
                    writeMode: opts.writeMode || 'replace_by_id',
                    extraImageTarget,
                }),
                mergeVoicePlan: (raw, opts = {}) => applyVoicePlanMerge({
                    text: String(raw ?? text),
                    mesId: opts.mesId ?? mesId,
                    outerSwipeId: opts.outerSwipeId ?? outerSwipeId,
                    writeMode: opts.writeMode || 'replace_by_id',
                    extraVoiceTarget,
                }),
                copyText: copyTextToClipboard,
                toast: (msg, kind = 'info') => showToast(String(msg ?? ''), kind),
                confirm: (msg) => (typeof window.confirm === 'function' ? window.confirm(String(msg ?? '')) : true),
            };

            const fn = new AsyncFunction('ctx', scriptObj.code);
            const result = await fn(ctxApi);
            const summary = typeof result === 'string' && result.trim()
                ? result.trim()
                : `已执行自定义脚本「${scriptObj.name}」`;
            infoLog('[PostActionRunner]', summary);
            return { handled: true, ok: true, summary };
        }

        return { handled: false };
    } catch (err) {
        errorLog('[PostActionRunner] 执行失败:', err);
        const msg = `后置动作执行失败：${err?.message || err}`;
        showToast(msg, 'error');
        return { handled: true, ok: false, error: msg, summary: msg };
    }
}
