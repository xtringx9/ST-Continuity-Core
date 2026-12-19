// src/services/image/imageFavoriteBridge.js
// 接通正文行内插图红心按钮、图片管理与图片收藏 Tab（统一持久化至 nai_preset_config.imageFavorites）。

import { saveSettings } from '../../../../../../../script.js';
import configManager from '../../singleton/configManager.js';
import {
    setImageFavoriteHandler,
    setImageFavoriteStateChecker,
} from '../../core/context-ui/inlineImageRenderer.js';
import {
    normalizeMediaPath,
    makeCcoreFavKey,
    toggleFavoriteInStoreData,
} from './ccoreMediaCore.js';

export const IMAGE_FAVORITES_CHANGED_EVENT = 'ccore-image-favorites-changed';

/**
 * 判断本插件图片路径是否已收藏
 * @param {string} rawPath
 * @returns {boolean}
 */
export function isCcoreImageFavorited(rawPath) {
    const clean = normalizeMediaPath(rawPath);
    if (!clean) return false;
    const key = makeCcoreFavKey(clean);
    const items = configManager.getNaiImageFavorites()?.items || [];
    return items.some(it => it && (it.key === key || normalizeMediaPath(it.path) === clean));
}

/**
 * 切换指定本插件图片的收藏状态并持久化
 * @param {{ path: string, cat?: string, label?: string, forceState?: boolean }} entry
 * @returns {boolean} 切换后的收藏状态
 */
export function toggleCcoreImageFavorite(entry) {
    const clean = normalizeMediaPath(entry?.path);
    if (!clean) return false;

    const currentFavs = configManager.getNaiImageFavorites();
    const currentlyFav = isCcoreImageFavorited(clean);
    if (typeof entry?.forceState === 'boolean' && entry.forceState === currentlyFav) {
        return currentlyFav;
    }

    const { favData, favorited } = toggleFavoriteInStoreData(currentFavs, {
        path: clean,
        cat: entry?.cat || 'ccore_chat',
        label: entry?.label || '',
    });

    configManager.setNaiImageFavorites(favData);
    try { saveSettings(); } catch { /* 忽略 */ }

    try {
        window.dispatchEvent(new CustomEvent(IMAGE_FAVORITES_CHANGED_EVENT, {
            detail: { path: clean, favorited },
        }));
        window.__refreshImageFavTab?.();
        window.__refreshImageManagerFavs?.();
    } catch { /* 忽略 */ }

    return favorited;
}

let bridgeInitialized = false;

/**
 * 注册正文行内插图卡片的红心读写钩子
 */
export function initImageFavoriteBridge() {
    if (bridgeInitialized) return;
    bridgeInitialized = true;

    setImageFavoriteStateChecker((ctx) => {
        const path = ctx?.activeImg?.path || '';
        return isCcoreImageFavorited(path);
    });

    setImageFavoriteHandler(async ({ image, slotId, favorited }) => {
        if (!image?.path) return false;
        toggleCcoreImageFavorite({
            path: image.path,
            cat: 'ccore_chat',
            label: slotId ? `正文插图 ${slotId}` : '',
            forceState: Boolean(favorited),
        });
        return true;
    });
}
