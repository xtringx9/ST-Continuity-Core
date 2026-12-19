// src/features/image-studio/mediaSourceState.js
// 图片管理 / 图片收藏 / 阅读模式 的统一数据源状态（'ccore' 本插件 | 'chatu8' 智绘姬）。

import { extension_settings } from '../../../../../../extensions.js';
import configManager from '../../singleton/configManager.js';
import { CHATU8_SETTINGS_KEY } from '../../services/image/presetResolverCore.js';

export const MEDIA_SOURCE_KEY = 'st_continuity_media_source';
export const MEDIA_SOURCE_EVENT = 'ccore-media-source-changed';

/**
 * 判断当前环境是否存在可切换的智绘姬图片/配置数据源
 * @returns {boolean}
 */
export function hasChatu8MediaSource() {
    try {
        const chatu8 = extension_settings?.[CHATU8_SETTINGS_KEY];
        const hasStorage = Boolean(
            (chatu8?.jiuguanStorage && Object.keys(chatu8.jiuguanStorage).length > 0)
            || (chatu8?.characterPresets && Object.keys(chatu8.characterPresets).length > 0)
            || (chatu8?.outfitPresets && Object.keys(chatu8.outfitPresets).length > 0)
        );
        return hasStorage || Boolean(configManager.isChatu8LauncherEnabled?.());
    } catch {
        return false;
    }
}

/**
 * 获取当前激活的媒体数据源（默认 'ccore'）
 * @returns {'ccore'|'chatu8'}
 */
export function getMediaSource() {
    try {
        const v = localStorage.getItem(MEDIA_SOURCE_KEY);
        if (v === 'chatu8' && hasChatu8MediaSource()) return 'chatu8';
    } catch { /* 忽略 */ }
    return 'ccore';
}

/**
 * 切换媒体数据源并广播变更事件
 * @param {'ccore'|'chatu8'} next
 * @returns {'ccore'|'chatu8'}
 */
export function setMediaSource(next) {
    const resolved = (next === 'chatu8' && hasChatu8MediaSource()) ? 'chatu8' : 'ccore';
    try {
        localStorage.setItem(MEDIA_SOURCE_KEY, resolved);
    } catch { /* 忽略 */ }
    try {
        window.dispatchEvent(new CustomEvent(MEDIA_SOURCE_EVENT, { detail: { source: resolved } }));
    } catch { /* 忽略 */ }
    return resolved;
}
