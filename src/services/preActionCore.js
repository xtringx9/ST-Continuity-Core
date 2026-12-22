// src/services/preActionCore.js
// 提示词库「发送前动作（Pre-Action / 用户输入槽位）」纯核心逻辑（零 ST 依赖）：
// 单/多字段输入表单配置规范化、占位符解析与安全替换、必填校验、回退置放策略与摘要文案。

export const PRE_ACTION_TYPES = Object.freeze([
    'none',
    'prompt_input',
]);

export const PRE_ACTION_TYPE_LABELS = Object.freeze({
    none: '无（默认）',
    prompt_input: '发送前输入（填充占位符）',
});

export const PRE_ACTION_FIELD_TYPES = Object.freeze([
    'textarea',
    'text',
    'select',
]);

export const PRE_ACTION_FIELD_TYPE_LABELS = Object.freeze({
    textarea: '多行文本',
    text: '单行文本',
    select: '下拉选择',
});

export const PRE_ACTION_FALLBACK_PLACEMENTS = Object.freeze([
    'prepend',
    'append',
    'placeholder_only',
]);

export const PRE_ACTION_FALLBACK_LABELS = Object.freeze({
    prepend: '无占位符时前置到开头',
    append: '无占位符时追加到末尾',
    placeholder_only: '仅替换显式占位符',
});

function escapeRegExp(text) {
    return String(text ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 清理字段键名（仅保留字母、数字、下划线与连字符）
 * @param {*} raw
 * @param {number} [fallbackIndex=0]
 * @returns {string}
 */
export function sanitizePreActionFieldKey(raw, fallbackIndex = 0) {
    const cleaned = String(raw ?? '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
    if (cleaned) return cleaned;
    return fallbackIndex === 0 ? 'input' : `field_${fallbackIndex + 1}`;
}

/**
 * 创建默认单字段输入配置
 * @param {number} [index=0]
 * @returns {{ key: string, label: string, type: string, placeholder: string, defaultValue: string, required: boolean, options: string[] }}
 */
export function createDefaultPreActionField(index = 0) {
    return {
        key: index === 0 ? 'input' : `field_${index + 1}`,
        label: index === 0 ? '补充要求' : `字段 ${index + 1}`,
        type: 'textarea',
        placeholder: '',
        defaultValue: '',
        required: false,
        options: [],
    };
}

/**
 * 规范化下拉选项（支持数组或逗号/换行分隔字符串）
 * @param {*} raw
 * @returns {string[]}
 */
export function normalizePreActionOptions(raw) {
    const list = Array.isArray(raw)
        ? raw
        : String(raw ?? '').split(/[\r\n,，]+/);
    const out = [];
    const seen = new Set();
    for (const item of list) {
        const v = String(item ?? '').trim();
        if (!v || seen.has(v)) continue;
        seen.add(v);
        out.push(v);
    }
    return out;
}

/**
 * 规范化单个发送前输入字段
 * @param {*} raw
 * @param {number} [index=0]
 * @returns {{ key: string, label: string, type: string, placeholder: string, defaultValue: string, required: boolean, options: string[] }}
 */
export function normalizePreActionField(raw, index = 0) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const key = sanitizePreActionFieldKey(src.key, index);
    const defaultLabel = index === 0 ? '补充要求' : key;
    const label = String(src.label ?? '').trim() || defaultLabel;
    const type = PRE_ACTION_FIELD_TYPES.includes(src.type) ? src.type : 'textarea';
    const placeholder = String(src.placeholder ?? '');
    const defaultValue = String(src.defaultValue ?? '');
    const required = Boolean(src.required);
    const options = type === 'select' ? normalizePreActionOptions(src.options) : [];

    return {
        key,
        label,
        type,
        placeholder,
        defaultValue,
        required,
        options,
    };
}

/**
 * 规范化单条提示词内嵌的声明式 preAction 配置
 * @param {*} raw
 * @returns {{ type: string, title: string, fallbackPlacement: string, fields: Array<Object> }}
 */
export function normalizePromptPreAction(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const type = PRE_ACTION_TYPES.includes(src.type) ? src.type : 'none';
    if (type !== 'prompt_input') {
        return {
            type: 'none',
            title: '',
            fallbackPlacement: 'prepend',
            fields: [],
        };
    }

    const title = String(src.title ?? '').trim();
    const fallbackPlacement = PRE_ACTION_FALLBACK_PLACEMENTS.includes(src.fallbackPlacement)
        ? src.fallbackPlacement
        : 'prepend';

    const rawFields = Array.isArray(src.fields) ? src.fields : [];
    const fields = [];
    const usedKeys = new Set();

    if (rawFields.length === 0) {
        fields.push(createDefaultPreActionField(0));
    } else {
        rawFields.forEach((item, idx) => {
            const norm = normalizePreActionField(item, idx);
            let uniqueKey = norm.key;
            let suffix = 2;
            while (usedKeys.has(uniqueKey)) {
                uniqueKey = `${norm.key}_${suffix}`;
                suffix += 1;
            }
            usedKeys.add(uniqueKey);
            fields.push({ ...norm, key: uniqueKey });
        });
    }

    return {
        type: 'prompt_input',
        title,
        fallbackPlacement,
        fields,
    };
}

/**
 * 判断提示词的 preAction 是否属于默认 none（用于存储层省略冗余字段）
 * @param {*} pa
 * @returns {boolean}
 */
export function isDefaultPreAction(pa) {
    return normalizePromptPreAction(pa).type === 'none';
}

/**
 * 判断提示词条目是否启用了发送前输入动作
 * @param {*} prompt
 * @returns {boolean}
 */
export function hasActivePreAction(prompt) {
    return Boolean(prompt && !isDefaultPreAction(prompt.preAction));
}

/**
 * 获取字段对应的推荐占位符 token
 * @param {{ key?: string }} field
 * @param {number} [index=0]
 * @returns {string}
 */
export function getFieldPlaceholderToken(field, index = 0) {
    const key = sanitizePreActionFieldKey(field?.key, index);
    return (index === 0 && key === 'input') ? '{{ccore_input}}' : `{{ccore_input::${key}}}`;
}

/**
 * 获取全部字段的占位符提示清单
 * @param {*} preAction
 * @returns {Array<{ key: string, label: string, token: string }>}
 */
export function getPreActionPlaceholderHints(preAction) {
    const norm = normalizePromptPreAction(preAction);
    if (norm.type !== 'prompt_input') return [];
    return norm.fields.map((field, index) => ({
        key: field.key,
        label: field.label || field.key,
        token: getFieldPlaceholderToken(field, index),
    }));
}

/**
 * 提取模板中出现过的全部 ccore_input 占位符键名（无名 {{ccore_input}} 归一化为 'input'）
 * @param {string} template
 * @returns {string[]}
 */
export function extractPreActionPlaceholders(template) {
    const src = String(template ?? '');
    const re = /\{\{\s*(?:ccore_input(?:::([a-zA-Z0-9_-]+))?|ccore_user_input)\s*\}\}/gi;
    const out = [];
    const seen = new Set();
    let m;
    while ((m = re.exec(src)) !== null) {
        const key = m[1] ? String(m[1]).trim() : 'input';
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(key);
    }
    return out;
}

/**
 * 校验必填项是否已填写
 * @param {*} preAction
 * @param {Record<string, any>} [values={}]
 * @returns {{ ok: boolean, missing: Array<{ key: string, label: string }> }}
 */
export function validatePreActionValues(preAction, values = {}) {
    const norm = normalizePromptPreAction(preAction);
    if (norm.type !== 'prompt_input') {
        return { ok: true, missing: [] };
    }
    const valMap = values && typeof values === 'object' ? values : {};
    const missing = [];
    for (const field of norm.fields) {
        if (!field.required) continue;
        const raw = Object.prototype.hasOwnProperty.call(valMap, field.key)
            ? valMap[field.key]
            : field.defaultValue;
        if (!String(raw ?? '').trim()) {
            missing.push({ key: field.key, label: field.label || field.key });
        }
    }
    return {
        ok: missing.length === 0,
        missing,
    };
}

/**
 * 将发送前输入值填入提示词模板，安全替换占位符并按 fallbackPlacement 处理未占位字段
 * @param {string} template
 * @param {*} preAction
 * @param {Record<string, any>} [values={}]
 * @returns {string}
 */
export function applyPreActionValues(template, preAction, values = {}) {
    const rawTemplate = String(template ?? '');
    const norm = normalizePromptPreAction(preAction);
    if (norm.type !== 'prompt_input') {
        return rawTemplate;
    }

    const valMap = values && typeof values === 'object' ? values : {};
    let out = rawTemplate;
    const unplacedBlocks = [];

    norm.fields.forEach((field, index) => {
        const rawVal = Object.prototype.hasOwnProperty.call(valMap, field.key) && valMap[field.key] !== undefined
            ? valMap[field.key]
            : (field.defaultValue || '');
        const strVal = String(rawVal ?? '');
        const escapedKey = escapeRegExp(field.key);
        const keyedRe = new RegExp(`\\{\\{\\s*ccore_input::${escapedKey}\\s*\\}\\}`, 'gi');

        let matched = false;
        if (keyedRe.test(out)) {
            matched = true;
            keyedRe.lastIndex = 0;
            out = out.replace(keyedRe, () => strVal);
        }

        if (index === 0 || field.key === 'input') {
            const bareRe = /\{\{\s*(?:ccore_input|ccore_user_input)\s*\}\}/gi;
            if (bareRe.test(out)) {
                matched = true;
                bareRe.lastIndex = 0;
                out = out.replace(bareRe, () => strVal);
            }
        }

        if (!matched && strVal.trim() && norm.fallbackPlacement !== 'placeholder_only') {
            unplacedBlocks.push(`【${field.label || field.key}】\n${strVal.trim()}`);
        }
    });

    if (unplacedBlocks.length > 0) {
        const blockText = unplacedBlocks.join('\n\n');
        if (norm.fallbackPlacement === 'prepend') {
            out = out.trim() ? `${blockText}\n\n${out}` : blockText;
        } else if (norm.fallbackPlacement === 'append') {
            out = out.trim() ? `${out}\n\n${blockText}` : blockText;
        }
    }

    out = out.replace(/\n{3,}/g, '\n\n');
    return out;
}

/**
 * 生成用于变更摘要与卡片徽章的中文简述
 * @param {*} pa
 * @returns {string}
 */
export function formatPreActionSummary(pa) {
    const norm = normalizePromptPreAction(pa);
    if (norm.type !== 'prompt_input') {
        return PRE_ACTION_TYPE_LABELS.none;
    }
    const labels = norm.fields.map(f => f.label || f.key);
    if (labels.length === 1) {
        return `发送前输入（${labels[0]}）`;
    }
    return `发送前输入（${labels.length} 个字段：${labels.join('、')}）`;
}
