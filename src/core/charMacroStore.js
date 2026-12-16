// charMacroStore.js
// 自定义角色宏选项（{{char}} / <char> / <BOT> 的可选替代文本）。
//
// 落点：chat_metadata.ccore.charMacros = {
//   activeIndex: -1,                    // 旧版共用默认；未单独设置的 generator 回退到它
//   modulesActiveIndex: -1,             // 模块当前生效项
//   activeByGenerator: { 名称: 索引 },  // 每个生成内容各自的当前生效项
//   options: ['文本1', '文本2'],
// }
//   - 索引 === -1 表示使用 ST 原生角色名（不覆盖）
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

/** 校验单个生效索引：-1 或 [0, len) 内整数才有效，其余归 -1 */
function sanitizeIndex(value, len) {
    return Number.isInteger(value) && value >= 0 && value < len ? value : -1;
}

/**
 * 读取当前聊天的角色宏配置。
 * @returns {{ activeIndex: number, modulesActiveIndex: number, activeByGenerator: Object<string, number>, options: string[] }}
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
        // 模块独立索引：显式存了（含 -1=原生）就用它；旧数据没有该字段 → 与生成内容共用
        let modulesActiveIndex = activeIndex;
        if (Number.isInteger(raw.modulesActiveIndex)) {
            modulesActiveIndex = (raw.modulesActiveIndex >= 0 && raw.modulesActiveIndex < options.length)
                ? raw.modulesActiveIndex
                : -1;
        }
        // 每个 generator 各自的生效项；未存的由调用方回退 activeIndex
        const activeByGenerator = {};
        const rawMap = raw.activeByGenerator;
        if (rawMap && typeof rawMap === 'object') {
            for (const [name, idx] of Object.entries(rawMap)) {
                if (!name) continue;
                const v = sanitizeIndex(idx, options.length);
                if (v !== -1) activeByGenerator[name] = v;
                else if (idx === -1) activeByGenerator[name] = -1;
            }
        }
        return { activeIndex, modulesActiveIndex, activeByGenerator, options };
    }

    // 旧版单值迁移（读取时合成，不写盘）
    const legacy = chatFileBridge.get(LEGACY_TEXT_KEY);
    if (typeof legacy === 'string' && legacy.trim()) {
        return { activeIndex: 0, modulesActiveIndex: 0, activeByGenerator: {}, options: [legacy] };
    }
    return { activeIndex: -1, modulesActiveIndex: -1, activeByGenerator: {}, options: [] };
}

/**
 * 保存角色宏配置，并清理旧版单值 key。
 * @param {{ activeIndex?: number, modulesActiveIndex?: number, activeByGenerator?: Object<string, number>, options?: string[] }} config
 * @param {{ save?: boolean }} [opts] save=false 时只写内存，调用方稍后统一 chatFileBridge.save()
 * @returns {{ activeIndex: number, modulesActiveIndex: number, activeByGenerator: Object<string, number>, options: string[] }}
 */
export function saveCharMacroConfig(config = {}, { save = true } = {}) {
    const options = (Array.isArray(config.options) ? config.options : [])
        .map(o => (typeof o === 'string' ? o : ''));
    const activeIndex = sanitizeIndex(config.activeIndex, options.length);
    // 未传 modulesActiveIndex（旧调用方只传 activeIndex）→ 与生成内容共用；
    // 显式传 -1 = 模块用原生角色名，不能被当成"未传"而回退
    const modulesActiveIndex = Number.isInteger(config.modulesActiveIndex)
        ? sanitizeIndex(config.modulesActiveIndex, options.length)
        : activeIndex;

    const activeByGenerator = {};
    if (config.activeByGenerator && typeof config.activeByGenerator === 'object') {
        for (const [name, idx] of Object.entries(config.activeByGenerator)) {
            if (!name || !Number.isInteger(idx)) continue;
            const v = sanitizeIndex(idx, options.length);
            // -1 也是有效选择（原生），需要保留
            if (v !== -1 || idx === -1) activeByGenerator[name] = v;
        }
    }

    if (options.length) {
        chatFileBridge.set(CHAR_MACROS_KEY, { activeIndex, modulesActiveIndex, activeByGenerator, options }, { save });
    } else {
        chatFileBridge.del(CHAR_MACROS_KEY, { save });
    }
    chatFileBridge.del(LEGACY_TEXT_KEY, { save });
    return { activeIndex, modulesActiveIndex, activeByGenerator, options };
}

/**
 * 解析某个使用场景（'modules' 或 generator 名称）实际生效的索引。
 * generator 未单独设置时回退到旧版共用 activeIndex。
 * @param {{ activeIndex: number, modulesActiveIndex: number, activeByGenerator: Object<string, number> }} cfg
 * @param {string} scope
 * @returns {number}
 */
function resolveScopeIndex(cfg, scope) {
    if (scope === 'modules') return cfg.modulesActiveIndex;
    const own = cfg.activeByGenerator?.[scope];
    return Number.isInteger(own) ? own : cfg.activeIndex;
}

/**
 * 当前生效的角色宏文本。
 * @param {string} [scope='modules'] 'modules' 或 generator 名称
 * @returns {string} 未选择/索引越界/文本为空 → 空串（表示不覆盖，交给 ST 展开为角色名）
 */
export function getActiveCharMacroText(scope = 'modules') {
    const cfg = getCharMacroConfig();
    const idx = resolveScopeIndex(cfg, scope);
    const { options } = cfg;
    if (idx < 0 || idx >= options.length) return '';
    const text = options[idx];
    return typeof text === 'string' ? text : '';
}

/**
 * 设置某个使用场景当前生效的角色宏（-1 = 原生角色名）。
 * @param {number} index
 * @param {string} [scope='modules'] 'modules' 或 generator 名称
 */
export function setActiveCharMacro(index, scope = 'modules') {
    const config = getCharMacroConfig();
    const value = Number(index);
    if (scope === 'modules') {
        return saveCharMacroConfig({ ...config, modulesActiveIndex: value });
    }
    return saveCharMacroConfig({
        ...config,
        activeByGenerator: { ...config.activeByGenerator, [scope]: value },
    });
}
