// src/shared/PromptPicker.js
// 通用提示词选择器（跨 iframe 共用，样式在 shared/styles/editor-shell.css 的 .cc-pick-*）：
//   - openPromptPicker(doc, options) 弹窗选择（搜索 + 标签筛选），返回 Promise<{ id, item } | null>
//   - mountPromptSelectField(doc, container, options) 行内选择框（显示当前值，点击打开弹窗）
// 可用于提示词库默认提示词、其他 iframe 配置页等。

import { IframeDialog } from './IframeDialog.js';
import {
    PROMPT_FILTER_UNTAGGED,
    collectPromptTags,
    hasUntaggedPrompt,
    matchesPromptTag,
    matchesPromptKeyword,
} from './promptFilter.js';

function esc(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function normalizeItems(options) {
    const list = Array.isArray(options.items) ? options.items : (Array.isArray(options.prompts) ? options.prompts : []);
    return list.map((item, index) => ({
        ...item,
        id: String(item?.id ?? `__idx_${index}`),
        label: String(item?.label ?? item?.name ?? ''),
        content: String(item?.content ?? item?.prompt ?? ''),
        tags: Array.isArray(item?.tags) ? item.tags : [],
    }));
}

/**
 * 打开通用提示词选择弹窗（单击条目即选中并关闭）。
 * @param {Document} doc 宿主 iframe 文档
 * @param {Object} options
 * @param {Array} [options.items] 提示词列表
 * @param {Array} [options.prompts] items 别名
 * @param {string} [options.selectedId] 当前选中 id
 * @param {string} [options.title] 弹窗标题
 * @param {boolean} [options.allowEmpty] 允许选择空项（如「自动：首条」）
 * @param {string} [options.emptyLabel] 空项显示文字
 * @param {string} [options.searchPlaceholder]
 * @returns {Promise<{id:string, item:Object|null}|null>}
 */
export function openPromptPicker(doc, options = {}) {
    const items = normalizeItems(options);
    const selectedId = String(options.selectedId ?? '');
    const allowEmpty = !!options.allowEmpty;
    const emptyLabel = options.emptyLabel || '（自动：首条）';
    const title = options.title || '选择提示词';
    const searchPlaceholder = options.searchPlaceholder || '搜索提示词标题 / 标签 / 内容…';

    return new Promise((resolve) => {
        let settled = false;
        const finish = (result) => {
            if (settled) return;
            settled = true;
            resolve(result);
        };
        const dlg = new IframeDialog(doc);
        dlg.open({
            title: esc(title),
            content: `
                <div class="cc-pick">
                    <div class="cc-pick-search-row">
                        <input type="text" class="cc-pick-search" placeholder="${esc(searchPlaceholder)}" spellcheck="false">
                    </div>
                    <div class="cc-pick-tagfilter" hidden></div>
                    <div class="cc-pick-list"></div>
                </div>
            `,
            buttons: [
                { text: '取消', className: 'btn-secondary', onClick: (d) => d.close() },
            ],
            onClose: () => finish(null),
        });

        const root = dlg.dialogElement;
        if (!root) {
            finish(null);
            return;
        }
        const contentEl = root.querySelector('.iframe-dialog-content');
        if (contentEl) contentEl.style.width = 'min(94%, 560px)';

        const searchEl = root.querySelector('.cc-pick-search');
        const tagFilterEl = root.querySelector('.cc-pick-tagfilter');
        const listEl = root.querySelector('.cc-pick-list');
        let keyword = '';
        let tagFilter = '';

        const tags = collectPromptTags(items);
        const showUntagged = hasUntaggedPrompt(items) && tags.length > 0;

        const renderTagFilter = () => {
            if (!tags.length) {
                tagFilterEl.hidden = true;
                tagFilterEl.innerHTML = '';
                return;
            }
            if (tagFilter && tagFilter !== PROMPT_FILTER_UNTAGGED && !tags.includes(tagFilter)) tagFilter = '';
            const chips = [
                ['', '全部'],
                ...(showUntagged ? [[PROMPT_FILTER_UNTAGGED, '未打标签']] : []),
                ...tags.map(t => [t, t]),
            ];
            tagFilterEl.hidden = false;
            tagFilterEl.innerHTML = chips.map(([val, text]) => `
                <button type="button" class="cc-pick-chip${tagFilter === val ? ' active' : ''}" data-tag="${esc(val)}">${esc(text)}</button>
            `).join('');
            tagFilterEl.querySelectorAll('.cc-pick-chip').forEach((btn) => {
                btn.addEventListener('click', () => {
                    tagFilter = btn.dataset.tag || '';
                    renderTagFilter();
                    renderList();
                });
            });
        };

        const renderList = () => {
            const kw = keyword.trim().toLowerCase();
            const filtered = items
                .filter(item => matchesPromptTag(item, tagFilter))
                .filter(item => matchesPromptKeyword(item, kw));

            const emptyOption = allowEmpty ? `
                <button type="button" class="cc-pick-item${selectedId === '' ? ' active' : ''}" data-id="">
                    <span class="cc-pick-item-label">${esc(emptyLabel)}</span>
                </button>
            ` : '';

            if (!filtered.length && !allowEmpty) {
                listEl.innerHTML = `<div class="cc-pick-empty">没有匹配的提示词</div>`;
                return;
            }
            const rows = filtered.map((item) => {
                const tagsHtml = item.tags.map(t => `<span class="cc-pick-tag">${esc(t)}</span>`).join('');
                const chars = item.content.length ? `${item.content.length} 字` : '';
                return `
                    <button type="button" class="cc-pick-item${item.id === selectedId ? ' active' : ''}" data-id="${esc(item.id)}">
                        <span class="cc-pick-item-label">${esc(item.label || '（未命名）')}</span>
                        ${tagsHtml ? `<span class="cc-pick-item-tags">${tagsHtml}</span>` : ''}
                        ${chars ? `<span class="cc-pick-item-meta">${esc(chars)}</span>` : ''}
                    </button>
                `;
            }).join('');
            listEl.innerHTML = emptyOption + (rows || `<div class="cc-pick-empty">没有匹配的提示词</div>`);

            listEl.querySelectorAll('.cc-pick-item').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const id = btn.dataset.id || '';
                    const item = id ? (items.find(x => x.id === id) || null) : null;
                    finish({ id, item });
                    dlg.close();
                });
            });
        };

        searchEl?.addEventListener('input', () => {
            keyword = searchEl.value || '';
            renderList();
        });

        renderTagFilter();
        renderList();
        setTimeout(() => searchEl?.focus(), 20);
    });
}

/**
 * 挂载行内提示词选择框（显示当前值，点击打开通用提示词选择弹窗）。
 * @param {Document} doc
 * @param {HTMLElement} container
 * @param {Object} options
 * @param {Array} options.prompts 提示词列表
 * @param {string} [options.value] 当前提示词 id
 * @param {boolean} [options.allowEmpty] 允许空项
 * @param {string} [options.emptyLabel]
 * @param {string} [options.placeholder]
 * @param {string} [options.title]
 * @param {(id:string, item:Object|null)=>void} [options.onChange]
 * @returns {{getValue:()=>string, setValue:(id:string)=>void, setPrompts:(prompts:Array)=>void, destroy:()=>void}}
 */
export function mountPromptSelectField(doc, container, options = {}) {
    let prompts = Array.isArray(options.prompts) ? options.prompts : [];
    let value = String(options.value ?? '');
    const allowEmpty = options.allowEmpty !== false;
    const emptyLabel = options.emptyLabel || '自动：首条';
    const placeholder = options.placeholder || '选择提示词';
    const title = options.title || '选择提示词';
    const onChange = typeof options.onChange === 'function' ? options.onChange : () => {};

    if (!container) {
        return { getValue: () => value, setValue() {}, setPrompts() {}, destroy() {} };
    }
    container.classList.add('cc-pick-field');

    const selectedItem = () => prompts.find(p => String(p.id) === String(value)) || null;

    const render = () => {
        const item = selectedItem();
        const isEmpty = !item;
        const text = item ? (item.label || item.name || '（未命名）') : (allowEmpty ? emptyLabel : placeholder);
        container.innerHTML = `
            <button type="button" class="cc-pick-trigger${isEmpty ? ' is-empty' : ''}" title="${esc(text)}">
                <span class="cc-pick-trigger-text">${esc(text)}</span>
                <span class="cc-pick-trigger-caret">▾</span>
            </button>
        `;
        container.querySelector('.cc-pick-trigger')?.addEventListener('click', async () => {
            const picked = await openPromptPicker(doc, {
                items: prompts,
                selectedId: value,
                allowEmpty,
                emptyLabel: allowEmpty ? emptyLabel : '',
                title,
            });
            if (!picked) return;
            value = picked.id || '';
            render();
            onChange(value, picked.item || null);
        });
    };

    render();

    return {
        getValue: () => value,
        setValue(next) {
            value = String(next ?? '');
            render();
        },
        setPrompts(next) {
            prompts = Array.isArray(next) ? next : [];
            render();
        },
        destroy() {
            container.classList.remove('cc-pick-field');
            container.innerHTML = '';
        },
    };
}

export default { openPromptPicker, mountPromptSelectField };
