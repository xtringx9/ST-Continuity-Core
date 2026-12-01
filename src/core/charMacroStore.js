// charMacroStore.js
// 自定义角色宏选项（{{char}} / <char> / <BOT> 的可选替代文本）。
//
// 落点：chat_metadata.ccore.charMacros = { activeIndex: -1, options: ['文本1', '文本2'] }
//   - activeIndex === -1 表示使用 ST 原生角色名（不覆盖）
//   - options 直接就是候选文本，显示时即用文本本身（无需额外名称）
// per-chat，无角色级继承。
// 只作用于扩展生成期提示词（variableReplacer.expandPrompts），不影响主聊天。
//
// 兼容旧数据：
//   - 旧版单值 charMacroText → [text]，激活它
//   - 中间版 { activeId, options: [{ id, label, text }] } → 取 text，activeId 对应项激活

import * as chatFileBridge from '../shared/chatFileBridge.js';

/** chat_metadata.ccore 内的存储 key（新结构） */
export const CHAR_MACROS_KEY = 'charMacros';
/** 旧版单值 key，仅用于迁移读取 */
const LEGACY_TEXT_KEY = 'charMacroText';

/**
 * 读取当前聊天的角色宏配置。
 * @returns {{ activeIndex: number, options: string[] }}
 */
export function getCharMacroConfig() {
    const raw = chatFileBridge.get(CHAR_MACROS_KEY);
    if (raw && typeof raw === 'object' && Array.isArray(raw.options)) {
        const legacyEntries = raw.options;
        const options = legacyEntries.map(o => {
            if (typeof o === 'string') return o;
            if (o && typeof o === 'object' && typeof o.text === 'string') return o.text;
            return '';
        });
        let activeIndex = -1;
        if (typeof raw.activeIndex === 'number' && Number.isInteger(raw.activeIndex)
            && raw.activeIndex >= 0 && raw.activeIndex < options.length) {
            activeIndex = raw.activeIndex;
        } else if (typeof raw.activeId === 'string' && raw.activeId) {
            const idx = legacyEntries.findIndex(o => o && typeof o === 'object' && o.id === raw.activeId);
            if (idx >= 0) activeIndex = idx;
        }
        return { activeIndex, options };
    }

    // 旧版单值迁移（读取时合成，不写盘）
    const legacy = chatFileBridge.get(LEGACY_TEXT_KEY);
    if (typeof legacy === 'string' && legacy.trim()) {
        return { activeIndex: 0, options: [legacy] };
    }
    return { activeIndex: -1, options: [] };
}

/**
 * 保存角色宏配置，并清理旧版单值 key。
 * @param {{ activeIndex?: number, options?: string[] }} config
 * @returns {{ activeIndex: number, options: string[] }}
 */
export function saveCharMacroConfig(config = {}) {
    const options = (Array.isArray(config.options) ? config.options : [])
        .map(o => (typeof o === 'string' ? o : ''));
    const rawIndex = config.activeIndex;
    const activeIndex = Number.isInteger(rawIndex) && rawIndex >= 0 && rawIndex < options.length
        ? rawIndex
        : -1;

    if (options.length) {
        chatFileBridge.set(CHAR_MACROS_KEY, { activeIndex, options });
    } else {
        chatFileBridge.del(CHAR_MACROS_KEY);
    }
    chatFileBridge.del(LEGACY_TEXT_KEY);
    return { activeIndex, options };
}

/**
 * 当前生效的角色宏文本。
 * @returns {string} 未选择/索引越界/文本为空 → 空串（表示不覆盖，交给 ST 展开为角色名）
 */
export function getActiveCharMacroText() {
    const { activeIndex, options } = getCharMacroConfig();
    if (activeIndex < 0 || activeIndex >= options.length) return '';
    const text = options[activeIndex];
    return typeof text === 'string' ? text : '';
}

/**
 * 设置当前生效的角色宏（-1 = 原生角色名）。
 * @param {number} index
 */
export function setActiveCharMacro(index) {
    const config = getCharMacroConfig();
    return saveCharMacroConfig({ ...config, activeIndex: Number(index) });
}
