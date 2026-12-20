// src/services/voice/voiceProvider.js
// 统一 TTS 后端调度与落盘封装（自动向「生成记录」面板上报请求体与摘要）。

import configManager from '../../singleton/configManager.js';
import { uploadAudio, toAudioFetchUrl, probeAudioDurationMs } from '../../shared/audioBridge.js';
import { fishAudioProvider } from './fishAudioProvider.js';
import { gptSovitsProvider } from './gptSovitsProvider.js';
import {
    beginExternalGenerationRecord,
    updateExternalGenerationRecord,
    finishExternalGenerationRecord,
} from '../moduleAiGenerator.js';

const PROVIDERS = {
    fish: fishAudioProvider,
    gptsovits: gptSovitsProvider,
};

function buildVoiceSummaryLines(synthRes) {
    const sizeKb = synthRes?.bytes?.byteLength ? `${(synthRes.bytes.byteLength / 1024).toFixed(1)} KB` : '0 KB';
    const lines = [
        `格式: ${synthRes.format || '-'}`,
        `大小: ${sizeKb}`,
        `模型: ${synthRes.model || '-'}`,
        `模式: ${synthRes.mode || '-'}`,
    ];
    if (synthRes.language) {
        lines.push(`语言: ${synthRes.language}`);
    }
    lines.push(
        `音色 ID: ${synthRes.referenceId || '(默认)'}`,
        `耗时: ${synthRes.synthMs ?? 0}ms`,
        `台词文本: ${synthRes.resolvedText || ''}`,
    );
    return lines.join('\n');
}

function formatSanitizedRequest(info) {
    if (!info) return '';
    return JSON.stringify({
        headers: info.headers || {},
        body: info.payload || {},
    }, null, 2);
}

/**
 * 调用指定 TTS 后端合成音频（不落盘；自动向「生成记录」面板上报请求体与摘要）
 * @param {Object} request
 * @param {Object} [options]
 */
export async function synthesizeVoice(request = {}, options = {}) {
    const cfg = options.voiceConfig || configManager.getVoiceConfig();
    const providerId = String(request.providerOverride || request.provider || cfg?.provider || 'fish').trim().toLowerCase();

    const provider = PROVIDERS[providerId];
    if (!provider) {
        throw new Error(`不支持的配音后端: ${providerId}`);
    }
    const providerLabel = providerId === 'gptsovits' ? 'GPT-SoVITS' : 'Fish Audio';

    if (options.skipRecord === true) {
        return provider.synthesize(request, { ...options, voiceConfig: cfg });
    }

    const startedAt = Date.now();
    const recordMeta = options.recordMeta && typeof options.recordMeta === 'object' ? options.recordMeta : {};
    const mergedController = new AbortController();
    const externalSignal = options.signal;
    const onExternalAbort = () => mergedController.abort();
    if (externalSignal) {
        if (externalSignal.aborted) {
            mergedController.abort();
        } else {
            externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }
    }

    const sourceLabel = String(recordMeta.sourceLabel || '').trim() || '语音合成';
    const runId = beginExternalGenerationRecord({
        generatorName: recordMeta.generatorName || (providerId === 'gptsovits' ? 'GPT-SoVITS配音' : 'Fish配音'),
        mesId: recordMeta.mesId ?? null,
        swipeId: recordMeta.swipeId ?? null,
        chatKey: recordMeta.chatKey || '',
        sourceLabel,
        kind: 'voice',
        debugData: {
            onAbort: () => mergedController.abort(),
            capturedPrompt: '(正在构造配音请求体…)',
            response: '正在请求配音接口…',
        },
    });

    let lastReqInfo = null;
    const wrappedOnRequestBuilt = (info) => {
        lastReqInfo = info;
        if (typeof options.onRequestBuilt === 'function') {
            try { options.onRequestBuilt(info); } catch { /* 忽略 */ }
        }
        updateExternalGenerationRecord(runId, {
            capturedPrompt: formatSanitizedRequest(info),
            apiUsed: {
                custom: true,
                model: info?.model || '',
                source: `${providerLabel} (${info?.mode || 'direct'})`,
                apiurl: info?.url || '',
                format: info?.format || '',
                latency: info?.latency || '',
                language: info?.language || '',
                referenceId: info?.referenceId || '(默认)',
                speed: info?.speed,
            },
        });
    };

    try {
        const synthRes = await provider.synthesize(request, {
            ...options,
            voiceConfig: cfg,
            signal: mergedController.signal,
            onRequestBuilt: wrappedOnRequestBuilt,
        });
        const summaryText = buildVoiceSummaryLines(synthRes);
        const capturedPrompt = synthRes.requestPayload
            ? JSON.stringify({ headers: lastReqInfo?.headers || { model: synthRes.model }, body: synthRes.requestPayload }, null, 2)
            : formatSanitizedRequest(lastReqInfo);
        const apiUsed = {
            custom: true,
            model: synthRes.model || '',
            source: `${providerLabel} (${synthRes.mode || 'direct'})`,
            apiurl: synthRes.requestUrl || lastReqInfo?.url || '',
            format: synthRes.format || lastReqInfo?.format || '',
            latency: synthRes.requestPayload?.latency || lastReqInfo?.latency || '',
            language: synthRes.language || synthRes.requestPayload?.language || lastReqInfo?.language || '',
            referenceId: synthRes.referenceId || '(默认)',
            speed: synthRes.requestPayload?.prosody?.speed ?? lastReqInfo?.speed,
            bytesLength: synthRes.bytes?.byteLength || 0,
        };
        const recordId = finishExternalGenerationRecord(runId, {
            status: 'saved',
            debugData: {
                capturedPrompt,
                response: summaryText,
                apiUsed,
                endInfo: {
                    status: 'ok',
                    durationMs: synthRes.synthMs ?? (Date.now() - startedAt),
                },
            },
        });
        return {
            ...synthRes,
            _recordId: recordId,
            _summaryText: summaryText,
        };
    } catch (err) {
        const isAbort = err?.name === 'AbortError';
        const errMsg = isAbort ? '已中止配音合成' : (err?.message || String(err || '合成失败'));
        finishExternalGenerationRecord(runId, {
            status: 'error',
            debugData: {
                capturedPrompt: formatSanitizedRequest(lastReqInfo),
                response: `错误: ${errMsg}`,
                error: errMsg,
                endInfo: {
                    status: 'error',
                    durationMs: Date.now() - startedAt,
                },
            },
        });
        throw err;
    } finally {
        if (externalSignal) {
            externalSignal.removeEventListener('abort', onExternalAbort);
        }
    }
}

/**
 * 合成音频并上传至 SillyTavern user/files/ccore_aud_*.<ext>，返回最小音频指针
 * @param {Object} request
 * @param {Object} [options]
 * @param {string} [options.audioId]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ audioId: string, path: string, format: string, durationMs: number, bytesLength: number, provider: string, model: string, referenceId: string, resolvedText: string, createdAt: number }>}
 */
export async function synthesizeAndSaveVoice(request = {}, options = {}) {
    const synthRes = await synthesizeVoice(request, options);
    const saved = await uploadAudio({
        audio: synthRes.bytes,
        format: synthRes.format,
        audioId: options.audioId,
    });

    const durationMs = await probeAudioDurationMs(toAudioFetchUrl(saved.path));

    if (synthRes._recordId && saved?.path) {
        const durText = durationMs > 0 ? `${(durationMs / 1000).toFixed(2)}s` : '未知';
        updateExternalGenerationRecord(synthRes._recordId, {
            response: `${synthRes._summaryText || ''}\n时长: ${durText}\n保存路径: ${saved.path}`.trim(),
            audioPath: saved.path,
        });
    }

    return {
        audioId: saved.audioId,
        path: saved.path,
        format: saved.format,
        durationMs,
        bytesLength: synthRes.bytes?.byteLength || 0,
        provider: synthRes.provider,
        model: synthRes.model,
        referenceId: synthRes.referenceId,
        resolvedText: synthRes.resolvedText,
        createdAt: saved.createdAt,
    };
}
