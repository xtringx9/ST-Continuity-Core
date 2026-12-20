// src/services/image/imageLlmCaller.js
// 统一文生图域 LLM 调用入口：严格遵循异步配置（默认走 ST pipeline，兼容独立 API / 预设 / 角色 / 流式 / 中止），
// 并完整接入生成记录面板（capturedPrompt / response / apiUsed / endInfo）。

import { chat } from '../../../../../../../script.js';
import { IMAGE_GEN_NAME, VOICE_GEN_NAME } from '../../core/floorModuleStore.js';
import { beginGenerationContextScope, endGenerationContextScope } from '../../core/generationContext.js';
import configManager from '../../singleton/configManager.js';
import { resolveAsyncConfig } from '../asyncConfigResolver.js';
import { aiCaller } from '../aiCaller.js';
import {
    beginExternalGenerationRecord,
    updateExternalGenerationRecord,
    finishExternalGenerationRecord,
} from '../moduleAiGenerator.js';

function readTaskContextPolicy(genName) {
    const cfg = genName === VOICE_GEN_NAME
        ? configManager.getVoiceConfig()
        : configManager.getImageConfig();
    const promptCfg = cfg?.prompt || {};
    const recentFloors = Number.isFinite(Number(promptCfg.recentFloors))
        ? Math.max(0, Math.trunc(Number(promptCfg.recentFloors)))
        : 1;
    const suppressFormalPrompt = promptCfg.suppressModulePrompt !== false;
    let moduleFilterNames = null;
    if (promptCfg.moduleFilterMode === 'none') {
        moduleFilterNames = [];
    } else if (promptCfg.moduleFilterMode === 'selected') {
        moduleFilterNames = Array.isArray(promptCfg.selectedModules) ? [...promptCfg.selectedModules] : [];
    }
    return { recentFloors, suppressFormalPrompt, moduleFilterNames };
}

function resolveTargetChatMesId(explicitMesId) {
    if (typeof explicitMesId === 'number' && Number.isFinite(explicitMesId) && explicitMesId >= 0) {
        return Math.trunc(explicitMesId);
    }
    if (!Array.isArray(chat) || chat.length === 0) return null;
    for (let i = chat.length - 1; i >= 0; i--) {
        if (chat[i] && !chat[i].is_system) return i;
    }
    return chat.length - 1;
}

function buildRawChatContextText(targetMesId, recentFloors) {
    if (!Array.isArray(chat) || targetMesId === null || targetMesId < 0) return '';
    const clampedEnd = Math.min(targetMesId, chat.length - 1);
    const items = [];
    for (let i = 0; i <= clampedEnd; i++) {
        const m = chat[i];
        if (!m || m.is_system) continue;
        items.push({ idx: i, m });
    }
    const sliced = recentFloors > 0 ? items.slice(-recentFloors) : items;
    return sliced
        .map(({ idx, m }) => `--- 楼层 ${idx} (${m.is_user ? '用户' : (m.name || 'Assistant')}) ---\n${m.mes || ''}`)
        .join('\n\n');
}

/**
 * 统一调用文生图域（角色库 / 服装库 / 槽位修改 / 番外规划）的 LLM 任务。
 * @param {Object} params
 * @param {string} params.promptText
 * @param {string} params.sourceLabel
 * @param {number|null} [params.mesId=null]
 * @param {number|string|null} [params.swipeId=null]
 * @param {string} [params.promptRole='']
 * @param {boolean} [params.hideAllChat=true]
 * @param {string} [params.replaceChatWithText='']
 * @param {string} [params.syntheticStoryName='']
 * @param {(text: string) => void} [params.onStream]
 * @returns {Promise<{ text: string, debug: Object, runId: string }>}
 */
async function callScopedTaskLlm(genName, {
    promptText,
    sourceLabel = '工作台::任务',
    mesId = null,
    swipeId = null,
    promptRole = '',
    hideAllChat = false,
    replaceChatWithText = '',
    syntheticStoryName = '',
    onStream,
} = {}) {
    const safePrompt = String(promptText ?? '');
    const asyncCfg = resolveAsyncConfig(genName);
    const mode = asyncCfg.generationMode === 'raw' ? 'raw' : 'pipeline';
    const customApi = (asyncCfg.useIndependentApi && asyncCfg.customApi?.apiurl)
        ? { ...asyncCfg.customApi }
        : null;
    const effectiveRole = String(promptRole || asyncCfg.fallbackPromptRole || 'user').trim() || 'user';
    const policy = readTaskContextPolicy(genName);
    const targetMesId = resolveTargetChatMesId(mesId);

    const runId = beginExternalGenerationRecord({
        generatorName: genName,
        mesId,
        swipeId,
        sourceLabel,
        kind: 'text',
        debugData: {
            mode,
            capturedPrompt: safePrompt,
            response: '生成中…',
        },
    });

    let genCtxToken = 0;
    const releaseGenCtx = () => {
        if (genCtxToken) {
            endGenerationContextScope(genCtxToken);
            genCtxToken = 0;
        }
    };

    const commonCallbacks = {
        onPrompt: (p) => {
            updateExternalGenerationRecord(runId, { capturedPrompt: p });
            releaseGenCtx();
        },
        onApiUsed: (apiUsed) => updateExternalGenerationRecord(runId, { apiUsed }),
        onStream: (text) => {
            updateExternalGenerationRecord(runId, { response: text });
            onStream?.(text);
        },
        onAbort: (abortFn) => updateExternalGenerationRecord(runId, { onAbort: abortFn }),
    };

    let callOptions;
    if (mode === 'raw') {
        let rawContent = safePrompt;
        if (replaceChatWithText) {
            rawContent = `${replaceChatWithText}\n\n${safePrompt}`;
        } else if (!hideAllChat && targetMesId !== null) {
            const ctxText = buildRawChatContextText(targetMesId, policy.recentFloors);
            if (ctxText) rawContent = `${ctxText}\n\n${safePrompt}`;
        }
        callOptions = {
            mode: 'raw',
            prompt: [{ role: effectiveRole, content: rawContent }],
            customApi,
            ...commonCallbacks,
        };
    } else {
        const floorOpts = replaceChatWithText
            ? { replaceChatWithText, syntheticStoryName }
            : ((hideAllChat || targetMesId === null)
                ? { hideAllChat: true }
                : {
                    truncateToMesId: targetMesId,
                    ...(policy.recentFloors > 0 ? { recentFloors: policy.recentFloors } : {}),
                });
        callOptions = {
            mode: 'pipeline',
            quietPrompt: safePrompt,
            pushAsLastUser: Boolean(asyncCfg.pushUserMessageAsLast),
            fallbackPromptRole: effectiveRole,
            presetName: String(asyncCfg.presetName || ''),
            customApi,
            ...floorOpts,
            ...commonCallbacks,
        };
    }

    try {
        if (mode === 'pipeline') {
            genCtxToken = beginGenerationContextScope({
                endFloor: targetMesId !== null ? targetMesId : null,
                mode: 'async-alone',
                moduleDataAnchor: targetMesId !== null ? 'current' : 'latest',
                suppressFormalPrompt: policy.suppressFormalPrompt,
                moduleFilterNames: policy.moduleFilterNames,
            });
        }
        const res = await aiCaller.call(callOptions);
        const rawReply = String(res?.text || '');
        if (!rawReply.trim()) {
            throw new Error('模型返回空内容，请检查 API 配置与网络连接');
        }
        finishExternalGenerationRecord(runId, {
            status: 'saved',
            debugData: {
                mode,
                capturedPrompt: res?.debug?.prompt || safePrompt,
                response: rawReply,
                apiUsed: res?.debug?.apiUsed,
                endInfo: res?.debug?.endInfo,
            },
        });
        return { text: rawReply, debug: res?.debug, runId };
    } catch (err) {
        finishExternalGenerationRecord(runId, {
            status: 'error',
            debugData: {
                mode,
                capturedPrompt: err?.debugInfo?.prompt || safePrompt,
                response: err?.debugInfo?.response || '',
                apiUsed: err?.debugInfo?.apiUsed,
                endInfo: err?.debugInfo?.endInfo,
            },
            note: err?.message || String(err),
        });
        throw err;
    } finally {
        releaseGenCtx();
    }
}

export function callImageTaskLlm(params = {}) {
    return callScopedTaskLlm(IMAGE_GEN_NAME, {
        sourceLabel: '工作台::配图',
        ...params,
    });
}

export function callVoiceTaskLlm(params = {}) {
    return callScopedTaskLlm(VOICE_GEN_NAME, {
        sourceLabel: '工作台::配音',
        ...params,
    });
}
