// src/services/image/imageLlmCaller.js
// 统一文生图域 LLM 调用入口：严格遵循异步配置（默认走 ST pipeline，兼容独立 API / 预设 / 角色 / 流式 / 中止），
// 并完整接入生成记录面板（capturedPrompt / response / apiUsed / endInfo）。

import { IMAGE_GEN_NAME } from '../../core/floorModuleStore.js';
import { resolveAsyncConfig } from '../asyncConfigResolver.js';
import { aiCaller } from '../aiCaller.js';
import {
    beginExternalGenerationRecord,
    updateExternalGenerationRecord,
    finishExternalGenerationRecord,
} from '../moduleAiGenerator.js';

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
export async function callImageTaskLlm({
    promptText,
    sourceLabel = '工作台::文生图',
    mesId = null,
    swipeId = null,
    promptRole = '',
    hideAllChat = true,
    replaceChatWithText = '',
    syntheticStoryName = '',
    onStream,
} = {}) {
    const safePrompt = String(promptText ?? '');
    const asyncCfg = resolveAsyncConfig(IMAGE_GEN_NAME);
    const mode = asyncCfg.generationMode === 'raw' ? 'raw' : 'pipeline';
    const customApi = (asyncCfg.useIndependentApi && asyncCfg.customApi?.apiurl)
        ? { ...asyncCfg.customApi }
        : null;
    const effectiveRole = String(promptRole || asyncCfg.fallbackPromptRole || 'user').trim() || 'user';

    const runId = beginExternalGenerationRecord({
        generatorName: IMAGE_GEN_NAME,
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

    const commonCallbacks = {
        onPrompt: (p) => updateExternalGenerationRecord(runId, { capturedPrompt: p }),
        onApiUsed: (apiUsed) => updateExternalGenerationRecord(runId, { apiUsed }),
        onStream: (text) => {
            updateExternalGenerationRecord(runId, { response: text });
            onStream?.(text);
        },
        onAbort: (abortFn) => updateExternalGenerationRecord(runId, { onAbort: abortFn }),
    };

    const callOptions = mode === 'raw'
        ? {
            mode: 'raw',
            prompt: [{
                role: effectiveRole,
                content: replaceChatWithText
                    ? `${replaceChatWithText}\n\n${safePrompt}`
                    : safePrompt,
            }],
            customApi,
            ...commonCallbacks,
        }
        : {
            mode: 'pipeline',
            quietPrompt: safePrompt,
            pushAsLastUser: Boolean(asyncCfg.pushUserMessageAsLast),
            fallbackPromptRole: effectiveRole,
            presetName: String(asyncCfg.presetName || ''),
            customApi,
            ...(replaceChatWithText
                ? { replaceChatWithText, syntheticStoryName }
                : { hideAllChat: Boolean(hideAllChat) }),
            ...commonCallbacks,
        };

    try {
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
    }
}
