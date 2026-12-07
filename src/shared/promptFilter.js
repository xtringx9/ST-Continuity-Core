// src/shared/promptFilter.js
// 提示词筛选/搜索的公共逻辑（生成内容编辑器、番外来源重映射、生成提示词弹窗三处共用）。
// 统一口径：
//   - 标签单选：'' = 全部，PROMPT_FILTER_UNTAGGED = 未打标签，其余 = 具体标签名（精确 includes）
//   - 搜索词与标签是 AND 关系；默认匹配 label / source / content / tags 四个字段

/** 「未打标签」筛选值 */
export const PROMPT_FILTER_UNTAGGED = '__untagged__';

/**
 * 收集提示词里出现过的标签（去重，保留首次出现顺序）。
 * @param {Array} prompts
 * @returns {string[]}
 */
export function collectPromptTags(prompts) {
    const list = Array.isArray(prompts) ? prompts : [];
    return [...new Set(list.flatMap(p => (Array.isArray(p?.tags) ? p.tags : [])))];
}

/**
 * 是否存在未打标签的提示词（决定是否显示「未打标签」筛选项）。
 * @param {Array} prompts
 * @returns {boolean}
 */
export function hasUntaggedPrompt(prompts) {
    const list = Array.isArray(prompts) ? prompts : [];
    return list.some(p => !(p?.tags || []).length);
}

/**
 * 标签筛选是否命中该提示词。
 * @param {Object} prompt
 * @param {string} tagFilter 单选标签值（'' = 全部）
 * @returns {boolean}
 */
export function matchesPromptTag(prompt, tagFilter) {
    if (!tagFilter) return true;
    const tags = Array.isArray(prompt?.tags) ? prompt.tags : [];
    if (tagFilter === PROMPT_FILTER_UNTAGGED) return tags.length === 0;
    return tags.includes(tagFilter);
}

/**
 * 搜索词是否命中该提示词（大小写不敏感）。
 * @param {Object} prompt
 * @param {string} keyword 搜索词（空 = 全部命中）
 * @param {string[]} [fields] 参与匹配的字段，tags 数组按元素匹配
 * @returns {boolean}
 */
export function matchesPromptKeyword(prompt, keyword, fields = ['label', 'source', 'content', 'tags']) {
    const kw = String(keyword || '').trim().toLowerCase();
    if (!kw) return true;
    return fields.some((field) => {
        if (field === 'tags') {
            return (Array.isArray(prompt?.tags) ? prompt.tags : []).some(t => String(t).toLowerCase().includes(kw));
        }
        return String(prompt?.[field] ?? '').toLowerCase().includes(kw);
    });
}
