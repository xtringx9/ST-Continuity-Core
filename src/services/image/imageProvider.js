// src/services/image/imageProvider.js
// 生图后端统一入口（v1 注册 naiProvider，预留多后端扩展）+ M1 单图闭环组合接口。

import configManager from '../../singleton/configManager.js';
import { uploadImage } from '../../shared/imageBridge.js';
import { naiProvider } from './naiProvider.js';
import {
    beginExternalGenerationRecord,
    updateExternalGenerationRecord,
    finishExternalGenerationRecord,
} from '../moduleAiGenerator.js';

const providers = new Map();
providers.set('nai', naiProvider);

/**
 * 注册生图后端 provider
 * @param {string} id
 * @param {{ id: string, generate: Function }} provider
 */
export function registerImageProvider(id, provider) {
    if (!id || !provider || typeof provider.generate !== 'function') {
        throw new Error(`[ImageProvider] 无效的生图后端: ${id}`);
    }
    providers.set(id, provider);
}

/**
 * 获取已注册的生图后端
 * @param {string} [id]
 * @returns {{ id: string, generate: Function }}
 */
export function getImageProvider(id) {
    const targetId = id || configManager.getImageConfig()?.provider || 'nai';
    const provider = providers.get(targetId);
    if (!provider) {
        throw new Error(`[ImageProvider] 未找到生图后端: ${targetId}`);
    }
    return provider;
}

function buildImageSummaryLines(generated) {
    const presetLabel = generated.presetInfo?.status === 'ok'
        ? generated.presetInfo.name
        : (generated.presetInfo?.missing ? `${generated.presetInfo.name}（失联）` : '无');
    return [
        ...(generated.action === 'infill' ? ['动作: 局部重绘', `强度: ${generated.strength ?? 0.5}`] : []),
        `尺寸: ${generated.width}×${generated.height}`,
        `Seed: ${generated.seed ?? '未知'}`,
        `模型: ${generated.model || '-'}`,
        `模式: ${generated.mode || '-'}`,
        `预设: ${presetLabel}`,
        `耗时: ${generated.durationMs ?? 0}ms`,
    ].join('\n');
}

/**
 * 调用生图后端生成图片（不自动落盘；自动向「生成记录」面板上报实际请求体与摘要）
 * @param {Object} request
 * @param {Object} [options]
 * @returns {Promise<Object>}
 */
export async function generateImage(request = {}, options = {}) {
    const providerId = options.provider || request.provider || options.imageConfig?.provider || configManager.getImageConfig()?.provider || 'nai';
    const provider = getImageProvider(providerId);

    if (options.skipRecord === true) {
        return provider.generate(request, options);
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

    const sourceLabel = String(recordMeta.sourceLabel || '').trim() || '工作台生图';
    const runId = beginExternalGenerationRecord({
        generatorName: recordMeta.generatorName || 'NAI生图',
        mesId: recordMeta.mesId ?? null,
        swipeId: recordMeta.swipeId ?? null,
        chatKey: recordMeta.chatKey || '',
        sourceLabel,
        kind: 'image',
        debugData: {
            onAbort: () => mergedController.abort(),
            capturedPrompt: '(正在构造 NAI 请求体…)',
            response: '正在请求生图接口…',
        },
    });

    let lastReqInfo = null;
    const wrappedOnRequestBuilt = (info) => {
        lastReqInfo = info;
        if (typeof options.onRequestBuilt === 'function') {
            try { options.onRequestBuilt(info); } catch { /* 忽略 */ }
        }
        updateExternalGenerationRecord(runId, {
            capturedPrompt: omitImageBase64(info?.payload),
            apiUsed: {
                custom: info?.mode !== 'st',
                model: info?.model || '',
                source: `NAI (${info?.mode || 'direct'})`,
                apiurl: info?.url || '',
                size: (info?.width && info?.height) ? `${info.width}x${info.height}` : '',
                steps: info?.steps,
                scale: info?.scale,
                sampler: info?.sampler,
                noiseSchedule: info?.noiseSchedule,
                preset: info?.presetInfo?.status === 'ok' ? info.presetInfo.name : '无',
                seed: info?.seed,
            },
        });
    };

    try {
        const generated = await provider.generate(request, {
            ...options,
            signal: mergedController.signal,
            onRequestBuilt: wrappedOnRequestBuilt,
        });
        const summaryText = buildImageSummaryLines(generated);
        const capturedPrompt = generated.requestPayload
            ? omitImageBase64(generated.requestPayload)
            : omitImageBase64(lastReqInfo?.payload);
        const apiUsed = {
            custom: generated.mode !== 'st',
            model: generated.model || '',
            source: `NAI (${generated.mode || 'direct'})`,
            apiurl: generated.requestUrl || lastReqInfo?.url || '',
            size: `${generated.width}×${generated.height}`,
            steps: lastReqInfo?.steps,
            scale: lastReqInfo?.scale,
            sampler: lastReqInfo?.sampler,
            noiseSchedule: lastReqInfo?.noiseSchedule,
            preset: generated.presetInfo?.status === 'ok' ? generated.presetInfo.name : '无',
            seed: generated.seed,
        };
        const recordId = finishExternalGenerationRecord(runId, {
            status: 'saved',
            debugData: {
                capturedPrompt,
                response: summaryText,
                apiUsed,
                endInfo: {
                    status: 'ok',
                    durationMs: generated.durationMs ?? (Date.now() - startedAt),
                },
            },
        });
        return {
            ...generated,
            _recordId: recordId,
            _summaryText: summaryText,
        };
    } catch (err) {
        const isAbort = err?.name === 'AbortError';
        const errMsg = isAbort ? '已中止生图' : (err?.message || String(err || '生图失败'));
        finishExternalGenerationRecord(runId, {
            status: 'error',
            debugData: {
                capturedPrompt: omitImageBase64(lastReqInfo?.payload),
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

function buildAugmentSummaryLines(transformed) {
    return [
        `动作: ${transformed.action || '-'}`,
        transformed.emotion ? `表情: ${transformed.emotion}` : '',
        transformed.emotionLevel !== undefined ? `强度: ${transformed.emotionLevel}` : '',
        `尺寸: ${transformed.width}×${transformed.height}`,
        `模式: ${transformed.mode || '-'}`,
        `耗时: ${transformed.durationMs ?? 0}ms`,
    ].filter(Boolean).join('\n');
}

function omitImageBase64(payload) {
    if (!payload || typeof payload !== 'object') return '';
    const safe = { ...payload };
    if (safe.image) safe.image = '<base64 原图已省略>';
    if (safe.mask) safe.mask = '<base64 蒙版已省略>';
    if (safe.parameters && typeof safe.parameters === 'object') {
        const params = { ...safe.parameters };
        if (params.image) params.image = '<base64 底图已省略>';
        if (params.mask) params.mask = '<base64 蒙版已省略>';
        safe.parameters = params;
    }
    return JSON.stringify(safe, null, 2);
}

/**
 * 调用生图后端对已有图片做变换（当前支持表情差分；不自动落盘；自动向「生成记录」面板上报）
 * @param {Object} request
 * @param {Object} [options]
 * @returns {Promise<Object>}
 */
export async function augmentImage(request = {}, options = {}) {
    const providerId = options.provider || request.provider || options.imageConfig?.provider || configManager.getImageConfig()?.provider || 'nai';
    const provider = getImageProvider(providerId);
    if (typeof provider.augment !== 'function') {
        throw new Error(`[ImageProvider] 生图后端 ${providerId} 不支持图片变换`);
    }

    if (options.skipRecord === true) {
        return provider.augment(request, options);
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

    const sourceLabel = String(recordMeta.sourceLabel || '').trim() || '图片变换';
    const runId = beginExternalGenerationRecord({
        generatorName: recordMeta.generatorName || 'NAI图片变换',
        mesId: recordMeta.mesId ?? null,
        swipeId: recordMeta.swipeId ?? null,
        chatKey: recordMeta.chatKey || '',
        sourceLabel,
        kind: 'image',
        debugData: {
            onAbort: () => mergedController.abort(),
            capturedPrompt: '(正在构造 NAI 图片变换请求体…)',
            response: '正在请求 NAI 图片变换接口…',
        },
    });

    let lastReqInfo = null;
    const wrappedOnRequestBuilt = (info) => {
        lastReqInfo = info;
        if (typeof options.onRequestBuilt === 'function') {
            try { options.onRequestBuilt(info); } catch { /* 忽略 */ }
        }
        updateExternalGenerationRecord(runId, {
            capturedPrompt: omitImageBase64(info?.payload),
            apiUsed: {
                custom: info?.mode !== 'st',
                model: info?.model || '',
                source: `NAI (${info?.mode || 'direct'})`,
                apiurl: info?.url || '',
                size: (info?.width && info?.height) ? `${info.width}x${info.height}` : '',
                steps: info?.steps,
                scale: info?.scale,
                sampler: info?.sampler,
                noiseSchedule: info?.noiseSchedule,
                preset: '无',
                seed: info?.seed,
            },
        });
    };

    try {
        const transformed = await provider.augment(request, {
            ...options,
            signal: mergedController.signal,
            onRequestBuilt: wrappedOnRequestBuilt,
        });
        const summaryText = buildAugmentSummaryLines(transformed);
        const capturedPrompt = transformed.requestPayload
            ? omitImageBase64(transformed.requestPayload)
            : omitImageBase64(lastReqInfo?.payload);
        const apiUsed = {
            custom: transformed.mode !== 'st',
            model: transformed.model || '',
            source: `NAI (${transformed.mode || 'direct'})`,
            apiurl: transformed.requestUrl || lastReqInfo?.url || '',
            size: `${transformed.width}×${transformed.height}`,
            preset: '无',
            seed: transformed.seed,
        };
        const recordId = finishExternalGenerationRecord(runId, {
            status: 'saved',
            debugData: {
                capturedPrompt,
                response: summaryText,
                apiUsed,
                endInfo: {
                    status: 'ok',
                    durationMs: transformed.durationMs ?? (Date.now() - startedAt),
                },
            },
        });
        return {
            ...transformed,
            _recordId: recordId,
            _summaryText: summaryText,
        };
    } catch (err) {
        const isAbort = err?.name === 'AbortError';
        const errMsg = isAbort ? '已中止图片变换' : (err?.message || String(err || '图片变换失败'));
        finishExternalGenerationRecord(runId, {
            status: 'error',
            debugData: {
                capturedPrompt: omitImageBase64(lastReqInfo?.payload),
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
 * 对已有图片做变换并上传落盘（默认 user/images/ccore_images/，测试出图传入 IMAGE_TEST_FOLDER）
 * @param {Object} request
 * @param {Object} [options]
 * @returns {Promise<Object>}
 */
export async function augmentAndSaveImage(request = {}, options = {}) {
    const transformed = await augmentImage(request, options);
    const saved = await uploadImage({
        image: transformed.base64,
        format: transformed.format,
        imageId: options.imageId,
        folder: options.folder,
    });

    if (transformed._recordId && saved?.path) {
        updateExternalGenerationRecord(transformed._recordId, {
            response: `${transformed._summaryText || ''}\n保存路径: ${saved.path}`.trim(),
        });
    }

    return {
        ...transformed,
        imageId: saved.imageId,
        path: saved.path,
        createdAt: saved.createdAt,
    };
}

/**
 * 生成单张图片并上传落盘到 user/images/ccore_images/
 * @param {Object} request
 * @param {Object} [options]
 * @returns {Promise<Object>}
 */
export async function generateAndSaveImage(request = {}, options = {}) {
    let generated = await generateImage(request, options);
    if (typeof options.postprocessResult === 'function') {
        const processed = await options.postprocessResult(generated);
        if (processed && typeof processed === 'object') {
            generated = { ...generated, ...processed };
        }
    }
    const saved = await uploadImage({
        image: generated.base64,
        format: generated.format,
        imageId: options.imageId,
        folder: options.folder,
    });

    if (generated._recordId && saved?.path) {
        updateExternalGenerationRecord(generated._recordId, {
            response: `${generated._summaryText || ''}\n保存路径: ${saved.path}`.trim(),
        });
    }

    return {
        ...generated,
        imageId: saved.imageId,
        path: saved.path,
        createdAt: saved.createdAt,
    };
}
