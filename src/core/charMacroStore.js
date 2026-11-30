// charMacroStore.js
// 自定义角色宏文本（{{char}} / <char> / <BOT> 的替代文本）。
//
// 落点：chat_metadata.ccore.charMacroText（随聊天文件走，聊天/角色改名不失效）。
// per-chat 单值，无角色级继承：空 = 未设置（回退 ST 原生展开为角色名）。
// 只作用于扩展生成期提示词（variableReplacer.expandPrompts），不影响主聊天。

import * as chatFileBridge from '../shared/chatFileBridge.js';

/** chat_metadata.ccore 内的存储 key */
export const CHAR_MACRO_TEXT_KEY = 'charMacroText';

/**
 * 读取当前聊天的自定义角色宏文本。
 * @returns {string} 未设置返回空串
 */
export function getCharMacroText() {
    const v = chatFileBridge.get(CHAR_MACRO_TEXT_KEY);
    return typeof v === 'string' ? v : '';
}

/**
 * 写入当前聊天的自定义角色宏文本；空/纯空白视为清除。
 * @param {string} text
 * @returns {string} 实际保存的文本（清除时为空串）
 */
export function setCharMacroText(text) {
    const t = typeof text === 'string' ? text : '';
    if (!t.trim()) {
        chatFileBridge.del(CHAR_MACRO_TEXT_KEY);
        return '';
    }
    chatFileBridge.set(CHAR_MACRO_TEXT_KEY, t);
    return t;
}
