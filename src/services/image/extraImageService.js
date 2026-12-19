// src/services/image/extraImageService.js
// 番外版本单槽生图、重绘、删除与 AI 配图规划服务（数据落点在 versionObj.images）。

import { getCurrentChatDetails } from '../../../../../../../script.js';
import configManager from '../../singleton/configManager.js';
import { IMAGE_GEN_NAME } from '../../core/floorModuleStore.js';
import { resolveAsyncConfig } from '../asyncConfigResolver.js';
import { aiCaller } from '../aiCaller.js';
import {
    beginExternalGenerationRecord,
    finishExternalGenerationRecord,
} from '../moduleAiGenerator.js';
import {
    resolveDefaultImagePrompt,
    ensureDefaultImagePromptGroup,
} from '../promptLibraryService.js';
import { ready as promptLibraryReady } from '../../singleton/promptLibraryStore.js';
import { ready as charStoreReady } from '../../singleton/imageCharacterStore.js';
import {
    buildActiveCharLibText,
    resolveCharacterRefForParser,
} from './characterResolver.js';
import { splitPlainTextToParagraphs } from './paragraphAnchor.js';
import { normalizeImagePlan } from './imagePlanModel.js';
import { parseImagePlanText } from './imagePlanParser.js';
import {
    buildDefaultImagePlanPrompt,
    expandImagePlanPlaceholders,
} from './imagePlanPromptCore.js';
import { resolvePreset } from './presetResolver.js';
import { assembleSlotPrompt, IMAGE_SLOT_STATE_EVENT } from './slotImageService.js';
import { generateAndSaveImage } from './imageProvider.js';
import { IMAGE_FOLDERS, deleteImage } from '../../shared/imageBridge.js';
import {
    readExtraImagePlanVersion,
    saveExtraImagePlan,
    appendImageToExtraSlot,
    removeImageFromExtraSlot,
} from './extraImageStore.js';
import { recordIndexedImage, removeIndexedImages } from '../../singleton/imageIndexStore.js';
import { showToast } from '../../shared/Toast.js';
import { debugLog, errorLog, warnLog } from '../../utils/logger.js';

const LOG_TAG = '[ExtraImageService]';
const extraRuntimeStates = new Map();

function getCurrentChatKey() {
    try {
        const d = getCurrentChatDetails();
        return `${d?.characterName || ''}::${d?.sessionName || ''}`;
    } catch {
        return 'unknown';
    }
}

function makeExtraRuntimeKey(chatKey, mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId) {
    return `${chatKey}::${mesId}::${genName}::${outerSwipeId}::${extraVersionId}::${planSwipeId}::${slotId}`;
}

function emitExtraSlotStateChanged(detail) {
    try {
        window.dispatchEvent(new CustomEvent(IMAGE_SLOT_STATE_EVENT, { detail }));
    } catch { /* 忽略 */ }
}

/**
 * 读取番外槽位运行时状态
 */
export function getExtraSlotRuntimeState(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId) {
    const key = makeExtraRuntimeKey(getCurrentChatKey(), mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId);
    return extraRuntimeStates.get(key) || { status: 'idle' };
}

/**
 * 中止正在进行的番外槽位生图
 */
export function abortExtraSlotGeneration(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId) {
    const key = makeExtraRuntimeKey(getCurrentChatKey(), mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId);
    const state = extraRuntimeStates.get(key);
    if (!state || state.status !== 'generating' || !state.controller) return false;
    try {
        state.controller.abort();
        return true;
    } catch {
        return false;
    }
}

/**
 * 为指定番外槽位生成图片并追加写回 versionObj.images
 */
export async function generateExtraSlotImage(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId) {
    const originChatKey = getCurrentChatKey();
    const key = makeExtraRuntimeKey(originChatKey, mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId);
    const existing = extraRuntimeStates.get(key);
    if (existing?.status === 'generating') {
        showToast('该番外槽位正在生图中…', 'info');
        return { ok: false, error: '正在生图中' };
    }

    const plan = readExtraImagePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId);
    const slot = plan?.slots?.find(s => s && s.slotId === slotId);
    if (!slot) {
        const msg = `未找到番外配图槽位 (${slotId})`;
        showToast(msg, 'error');
        return { ok: false, error: msg };
    }

    const controller = new AbortController();
    const extraTarget = { genName, extraVersionId };
    extraRuntimeStates.set(key, {
        status: 'generating',
        controller,
        progressText: '正在生图…',
        startedAt: Date.now(),
    });
    emitExtraSlotStateChanged({
        mesId,
        outerSwipeId,
        planSwipeId,
        slotId,
        extraTarget,
        status: 'generating',
        progressText: '正在生图…',
    });

    try {
        const latestPlan = readExtraImagePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId);
        const latestSlot = latestPlan?.slots?.find(s => s && s.slotId === slotId);
        if (!latestSlot) {
            throw new Error('番外配图方案或槽位已被删除');
        }

        const { request } = assembleSlotPrompt(latestSlot);
        debugLog(LOG_TAG, '开始番外槽位生图', { mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId });

        const saved = await generateAndSaveImage(request, {
            folder: IMAGE_FOLDERS.images,
            signal: controller.signal,
            recordMeta: {
                source: 'extra_slot',
                mesId,
                swipeId: outerSwipeId,
                slotId,
                sourceLabel: `番外::${genName} · ${slotId}`,
            },
        });

        const imageRecord = {
            imageId: saved.imageId,
            path: saved.path,
            seed: Number.isInteger(saved.seed) && saved.seed >= 0 ? saved.seed : null,
            createdAt: saved.createdAt || Date.now(),
        };

        if (getCurrentChatKey() !== originChatKey) {
            warnLog(LOG_TAG, '番外生图期间聊天已切换，跳过写回', { originChatKey, mesId, genName, slotId });
            extraRuntimeStates.delete(key);
            emitExtraSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId, extraTarget, status: 'idle' });
            showToast('生图完成，但当前聊天已切换，图片已存盘未写回原番外', 'warning');
            return { ok: false, imageRecord, error: '聊天已切换' };
        }

        const written = appendImageToExtraSlot(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, imageRecord);
        if (!written) {
            throw new Error('写回番外配图方案失败（可能已被删除）');
        }
        try {
            const details = getCurrentChatDetails();
            const latestPlanAfter = readExtraImagePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId);
            const slotIdx = Math.max(0, (latestPlanAfter?.slots || []).findIndex(s => s && s.slotId === slotId));
            recordIndexedImage({
                path: imageRecord.path,
                charName: details?.characterName || '',
                chatName: details?.sessionName || '',
                mesId,
                outerSwipeId,
                planSwipeId,
                slotId,
                slotIndex: slotIdx,
                imageId: imageRecord.imageId,
                extraGenName: genName,
                extraVersionId,
                promptSummary: String(latestSlot?.prompt?.scene || latestSlot?.prompt?.nl || slotId).trim(),
                presetId: latestSlot?.prompt?.presetId || '',
                seed: imageRecord.seed,
                createdAt: imageRecord.createdAt,
                isActive: true,
                speaker: `${details?.characterName || ''} · 番外:${genName}`,
            });
        } catch { /* 索引写入异常不影响主流程 */ }

        extraRuntimeStates.delete(key);
        emitExtraSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId, extraTarget, status: 'idle' });
        showToast(`番外「${genName}」槽位 ${slotId} 出图完成`, 'success');
        return { ok: true, imageRecord };
    } catch (err) {
        if (err?.name === 'AbortError') {
            extraRuntimeStates.delete(key);
            emitExtraSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId, extraTarget, status: 'idle' });
            showToast(`已中止番外槽位 ${slotId} 生图`, 'info');
            return { ok: false, aborted: true, error: '已中止' };
        }

        const errMsg = err?.message || String(err || '生图失败');
        errorLog(LOG_TAG, `番外槽位 ${slotId} 生图失败:`, err);
        extraRuntimeStates.set(key, { status: 'error', error: errMsg });
        emitExtraSlotStateChanged({ mesId, outerSwipeId, planSwipeId, slotId, extraTarget, status: 'error', error: errMsg });
        showToast(`生图失败：${errMsg}`, 'error');
        return { ok: false, error: errMsg };
    }
}

/**
 * 删除番外槽位内的单张图片（同时清理磁盘文件）
 */
export async function deleteExtraSlotSingleImage(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, imageId, { deleteDiskFile = true } = {}) {
    const plan = readExtraImagePlanVersion(mesId, genName, outerSwipeId, extraVersionId, planSwipeId);
    const slot = plan?.slots?.find(s => s && s.slotId === slotId);
    const targetImg = slot?.images?.find(img => img && img.imageId === imageId) || null;

    if (deleteDiskFile && targetImg?.path) {
        try {
            await deleteImage(targetImg.path);
        } catch (err) {
            warnLog(LOG_TAG, `删除番外磁盘图片失败 (${targetImg.path})，仍移除指针:`, err);
        }
    }

    const { updated } = removeImageFromExtraSlot(mesId, genName, outerSwipeId, extraVersionId, planSwipeId, slotId, imageId);
    if (targetImg?.path) {
        try { removeIndexedImages([targetImg.path]); } catch { /* 忽略 */ }
    }
    return updated;
}

/**
 * 使用 LLM 对指定番外正文文本进行 AI 配图规划并保存进 versionObj.images
 * @param {Object} params
 * @param {number} params.mesId
 * @param {string} params.genName
 * @param {number|string} params.outerSwipeId
 * @param {number|string} params.extraVersionId
 * @param {string} params.sourceText
 * @param {string} [params.promptTemplate]
 * @param {'append'|'overwrite'} [params.mode='append']
 * @returns {Promise<{ planSwipeId: number, plan: Object, warnings: string[], errors: string[] }>}
 */
export async function planExtraImagesWithAi({
    mesId,
    genName,
    outerSwipeId,
    extraVersionId,
    sourceText,
    promptTemplate = '',
    mode = 'append',
} = {}) {
    const cleanText = String(sourceText ?? '').trim();
    if (!cleanText) {
        throw new Error('当前番外正文为空，无法规划配图');
    }

    await Promise.all([
        promptLibraryReady().catch(() => {}),
        charStoreReady().catch(() => {}),
    ]);
    await ensureDefaultImagePromptGroup().catch(() => {});

    const imgCfg = configManager.getImageConfig();
    const defaultSize = imgCfg?.nai?.defaultSize || '832x1216';
    const charLibText = buildActiveCharLibText();

    const defCand = resolveDefaultImagePrompt();
    const rawTemplate = String(promptTemplate || '').trim()
        || defCand?.content
        || buildDefaultImagePlanPrompt({ defaultSize, includeCharLibGuide: true });

    const expandedGuide = expandImagePlanPlaceholders(rawTemplate, { defaultSize, charLibText });
    const fullPrompt = [
        expandedGuide,
        '',
        '【本次需要配图规划的番外正文】',
        cleanText,
    ].join('\n');

    const asyncCfg = resolveAsyncConfig(IMAGE_GEN_NAME);
    const runId = beginExternalGenerationRecord({
        generatorName: IMAGE_GEN_NAME,
        mesId,
        swipeId: outerSwipeId,
        sourceLabel: `番外配图规划::${genName}`,
        kind: 'text',
        debugData: { prompt: fullPrompt },
    });

    let rawReply = '';
    try {
        const res = await aiCaller.call({
            mode: 'raw',
            prompt: [{ role: 'user', content: fullPrompt }],
            customApi: asyncCfg.useIndependentApi ? asyncCfg.customApi : null,
        });
        rawReply = String(res?.text || '');
        finishExternalGenerationRecord(runId, {
            status: 'saved',
            debugData: { prompt: res?.debug?.prompt || fullPrompt, response: rawReply, apiUsed: res?.debug?.apiUsed },
        });
    } catch (err) {
        finishExternalGenerationRecord(runId, {
            status: 'error',
            debugData: { prompt: err?.debugInfo?.prompt || fullPrompt, response: err?.debugInfo?.response || '' },
            note: err?.message || String(err),
        });
        throw err;
    }

    const paragraphs = splitPlainTextToParagraphs(cleanText);
    const parsed = parseImagePlanText(rawReply, {
        paragraphs,
        defaultSize,
        resolvePresetId: (nameOrId) => resolvePreset(nameOrId, { fallbackToDefault: false }),
        resolveCharacterRef: resolveCharacterRefForParser,
    });

    if (!Array.isArray(parsed?.slots) || parsed.slots.length === 0) {
        const reason = parsed?.errors?.[0] || 'AI 未输出有效的 <ccore_image> 与 [scene] 标签';
        throw new Error(`规划解析失败：${reason}`);
    }

    const plan = normalizeImagePlan({
        text: rawReply,
        source: 'ai',
        createdAt: Date.now(),
        slots: parsed.slots,
    }, { defaultSize });

    const planSwipeId = saveExtraImagePlan(mesId, genName, outerSwipeId, extraVersionId, plan, { mode });
    if (planSwipeId < 0) {
        throw new Error('保存番外配图方案失败');
    }

    return {
        planSwipeId,
        plan,
        warnings: parsed.warnings || [],
        errors: parsed.errors || [],
    };
}
