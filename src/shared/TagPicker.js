// src/shared/TagPicker.js
// 通用标签编辑区（编辑壳共用，内嵌在表单里，与 NAI 预设切换的标签编辑一致）：
//   已选标签区（chip 可移除）+ 标签池（搜索 / 全选 / 清空 / 已选计数 / chips）+ 新建标签并选中。
//
// 用法：
//   const tagEditor = mountTagEditor(doc, containerEl, { allTags, selected });
//   const tags = tagEditor.getSelected();

import { translate } from '../../../../../i18n.js';
import { attachSearchClear } from './searchClear.js';
import { sortPromptTags } from './promptFilter.js';

/** HTML 转义（属性 + 文本共用） */
function esc(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * 把标签编辑区挂载到容器里。
 * @param {Document} doc 宿主文档（编辑器 iframe 文档）
 * @param {HTMLElement} container 挂载容器（会被清空）
 * @param {{allTags?: string[], selected?: string[]}} [options]
 * @returns {{getSelected: () => string[]}}
 */
export function mountTagEditor(doc, container, { allTags = [], selected = [] } = {}) {
    /** 已知标签（已有 + 本次新建） */
    const knownTags = new Set([...allTags, ...selected]);
    /** 工作集：当前勾选状态 */
    const working = new Set(selected);
    let search = '';

    container.classList.add('cc-tag-editor');
    container.innerHTML = `
        <div class="cc-tag-selected"></div>
        <div class="cc-tag-pool-wrap">
            <div class="cc-tag-pool-bar">
                <input type="text" class="cc-tag-search" placeholder="${esc(translate('ccore_tag_picker_search') || '搜索标签…')}">
                <button type="button" class="btn-secondary cc-tag-pool-btn" data-act="all">${esc(translate('ccore_tag_picker_all') || '全选')}</button>
                <button type="button" class="btn-secondary cc-tag-pool-btn" data-act="clear">${esc(translate('ccore_tag_picker_clear') || '清空')}</button>
                <span class="cc-tag-pool-count"></span>
            </div>
            <div class="cc-tag-pool"></div>
        </div>
        <div class="cc-tag-add">
            <input type="text" class="cc-tag-add-input" placeholder="${esc(translate('ccore_tag_picker_new_ph') || '新建标签名')}">
            <button type="button" class="btn-secondary cc-tag-add-btn" data-act="add">${esc(translate('ccore_tag_picker_add') || '新建并选中')}</button>
        </div>
    `;

    const selectedEl = container.querySelector('.cc-tag-selected');
    const searchEl = container.querySelector('.cc-tag-search');
    attachSearchClear(searchEl);
    const poolEl = container.querySelector('.cc-tag-pool');
    const countEl = container.querySelector('.cc-tag-pool-count');
    const addInputEl = container.querySelector('.cc-tag-add-input');

    /** 当前关键词下可见的标签（统一中文顺序） */
    const visibleTags = () => {
        const kw = search.trim().toLowerCase();
        return sortPromptTags([...knownTags].filter(t => !kw || t.toLowerCase().includes(kw)));
    };

    /** 已选区：chip + 移除按钮 */
    const renderSelected = () => {
        selectedEl.innerHTML = working.size
            ? [...working].map(t => `<span class="cc-tag-chip">${esc(t)}<span class="cc-tag-chip-x" data-tag="${esc(t)}"> ×</span></span>`).join('')
            : `<span class="cc-tag-editor-empty">${esc(translate('ccore_tag_picker_selected_empty') || '尚未选择标签')}</span>`;
    };

    const renderCount = () => {
        countEl.textContent = (translate('ccore_tag_picker_count') || '已选 {{sel}} / 共 {{total}}')
            .replace('{{sel}}', String(working.size))
            .replace('{{total}}', String(knownTags.size));
    };

    const renderPool = () => {
        const tags = visibleTags();
        poolEl.innerHTML = tags.length
            ? tags.map(t => `<span class="cc-tag-pool-chip${working.has(t) ? ' selected' : ''}" data-tag="${esc(t)}">${esc(t)}</span>`).join('')
            : `<span class="cc-tag-pool-empty">${esc(translate(knownTags.size === 0 ? 'ccore_tag_picker_pool_empty' : 'ccore_tag_picker_empty'))}</span>`;
        renderSelected();
        renderCount();
    };

    searchEl.addEventListener('input', () => {
        search = searchEl.value || '';
        renderPool();
    });

    selectedEl.addEventListener('click', (e) => {
        const x = e.target.closest('.cc-tag-chip-x');
        if (!x) return;
        working.delete(x.dataset.tag);
        renderPool();
    });

    poolEl.addEventListener('click', (e) => {
        const chip = e.target.closest('.cc-tag-pool-chip');
        if (!chip) return;
        const tag = chip.dataset.tag;
        if (!tag) return;
        if (working.has(tag)) working.delete(tag);
        else working.add(tag);
        renderPool();
    });

    container.querySelector('[data-act="all"]').addEventListener('click', () => {
        visibleTags().forEach(t => working.add(t));
        renderPool();
    });
    container.querySelector('[data-act="clear"]').addEventListener('click', () => {
        working.clear();
        renderPool();
    });

    const addNewTag = () => {
        const tag = String(addInputEl.value || '').trim();
        if (!tag) return;
        knownTags.add(tag);
        working.add(tag);
        addInputEl.value = '';
        renderPool();
        addInputEl.focus();
    };
    container.querySelector('[data-act="add"]').addEventListener('click', addNewTag);
    addInputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            addNewTag();
        }
    });

    renderPool();

    return { getSelected: () => [...working] };
}
