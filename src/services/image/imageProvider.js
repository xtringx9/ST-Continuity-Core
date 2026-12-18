// src/services/image/imageProvider.js
// 生图后端统一入口（v1 注册 naiProvider，预留多后端扩展）+ M1 单图闭环组合接口。

import configManager from '../../singleton/configManager.js';
import { uploadImage } from '../../shared/imageBridge.js';
import { naiProvider } from './naiProvider.js';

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

/**
 * 调用生图后端生成图片（不自动落盘）
 * @param {Object} request
 * @param {Object} [options]
 * @returns {Promise<Object>}
 */
export async function generateImage(request = {}, options = {}) {
    const providerId = options.provider || request.provider || options.imageConfig?.provider || configManager.getImageConfig()?.provider || 'nai';
    const provider = getImageProvider(providerId);
    return provider.generate(request, options);
}

/**
 * 生成单张图片并上传落盘到 user/images/ccore_images/
 * @param {Object} request
 * @param {Object} [options]
 * @returns {Promise<Object>}
 */
export async function generateAndSaveImage(request = {}, options = {}) {
    const generated = await generateImage(request, options);
    const saved = await uploadImage({
        image: generated.base64,
        format: generated.format,
        imageId: options.imageId,
        folder: options.folder,
    });

    return {
        ...generated,
        imageId: saved.imageId,
        path: saved.path,
        createdAt: saved.createdAt,
    };
}
