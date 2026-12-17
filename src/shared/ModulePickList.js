// src/shared/ModulePickList.js
// 通用模块多选列表（编辑壳共用）：搜索框（可选）+ 全选/仅启用/清空 + 网格勾选列表。
// 条目底边线＝模块启用状态：启用用主题强调色实线，关闭用灰线且整条变淡（不额外占空间）。
//
// 用法：
//   const picker = mountModulePickList(doc, containerEl, { items, search: true });
//   const names = picker.getSelected();

import { translate } from '../../../../../i18n.js';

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
 * 把模块多选列表挂载到容器（容器会被清空）。
 * @param {Document} doc 宿主文档（编辑器 iframe 文档）
 * @param {HTMLElement} container 挂载容器
 * @param {object} options
 * @param {Array<{name: string, displayName?: string, enabled?: boolean, checked?: boolean}>} options.items 模块项
 * @param {string} [options.title] 左侧标题（如「选择模块」）；不传则只有右侧搜索+按钮
 * @param {boolean} [options.search] 是否显示搜索框（在标题与按钮之间，吃掉剩余宽度）
 * @param {string} [options.searchPlaceholder] 自定义搜索框占位文案
 * @param {string} [options.onTitle] 启用状态的 tooltip 文案
 * @param {string} [options.offTitle] 关闭状态的 tooltip 文案
 * @param {string} [options.emptyText] 空列表提示文案
 * @param {string} [options.maxHeight] 列表最大高度（默认 23vh，页面内可传更大值）
 * @param {boolean} [options.showId=true] 是否在名称后显示括号内的 name(id)
 * @param {boolean} [options.showEnabledButton=true] 是否显示「仅启用」批量按钮
 * @returns {{getSelected: () => string[]}} getSelected 返回已勾选模块名（按列表顺序）
 */
export function mountModulePickList(doc, container, {
    items = [],
    title = '',
    search = false,
    searchPlaceholder,
    onTitle,
    offTitle,
    emptyText,
    maxHeight = '23vh',
    showId = true,
    showEnabledButton = true,
} = {}) {
    if (!container) return { getSelected: () => [] };

    const titleOn = onTitle ?? translate('ccore_pick_module_on_title');
    const titleOff = offTitle ?? translate('ccore_pick_module_off_title');

    container.classList.add('cc-mod-pick');
    container.innerHTML = `
        <div class="cc-mod-pick-bar">
            ${title ? `<span class="cc-mod-pick-title">${esc(title)}</span>` : ''}
            <div class="cc-mod-pick-tools">
                ${search ? `<div class="cc-prompt-search-wrap cc-mod-pick-search-wrap">
                    <input type="text" class="cc-mod-pick-search" placeholder="${esc(searchPlaceholder ?? translate('ccore_pick_module_search'))}">
                    <button type="button" class="cc-prompt-search-clear cc-mod-pick-search-clear" title="${esc(translate('ccore_search_clear'))}" hidden>×</button>
                </div>` : ''}
                <button type="button" class="btn-secondary" data-act="all">${esc(translate('ccore_btn_select_all'))}</button>
                ${showEnabledButton ? `<button type="button" class="btn-secondary" data-act="enabled">${esc(translate('ccore_btn_select_enabled'))}</button>` : ''}
                <button type="button" class="btn-secondary" data-act="none">${esc(translate('ccore_btn_select_none'))}</button>
            </div>
        </div>
        <div class="cc-mod-pick-list" style="max-height:${esc(maxHeight)};">
            ${items.length ? items.map((it) => {
                const on = it.enabled !== false;
                return `<label class="cc-mod-pick-item${on ? ' is-on' : ''}" title="${esc(on ? titleOn : titleOff)}">
                    <input type="checkbox" class="cc-mod-pick-check" data-name="${esc(it.name)}" data-on="${on ? '1' : '0'}" ${it.checked ? 'checked' : ''}>
                    <span class="cc-mod-pick-name">${esc(it.displayName || it.name)}${showId ? ` <span class="cc-mod-pick-id">(${esc(it.name)})</span>` : ''}</span>
                </label>`;
            }).join('') : `<div class="cc-mod-pick-empty">${esc(emptyText || translate('ccore_msg_no_modules'))}</div>`}
        </div>
    `;

    const listEl = container.querySelector('.cc-mod-pick-list');
    const checks = () => [...listEl.querySelectorAll('.cc-mod-pick-check')];

    const searchEl = container.querySelector('.cc-mod-pick-search');
    if (searchEl) {
        const clearEl = container.querySelector('.cc-mod-pick-search-clear');
        const applyFilter = () => {
            const kw = (searchEl.value || '').trim().toLowerCase();
            listEl.querySelectorAll('.cc-mod-pick-item').forEach((row) => {
                const hit = !kw || (row.textContent || '').toLowerCase().includes(kw);
                row.style.display = hit ? '' : 'none';
            });
        };

        searchEl.addEventListener('input', () => {
            clearEl.hidden = !searchEl.value;
            applyFilter();
        });

        // 有内容时显示 ×，点击一键清空并恢复完整列表
        clearEl.addEventListener('click', () => {
            searchEl.value = '';
            clearEl.hidden = true;
            applyFilter();
            searchEl.focus();
        });
    }

    container.querySelector('.cc-mod-pick-tools').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-act]');
        if (!btn) return;
        const act = btn.dataset.act;
        checks().forEach((cb) => {
            cb.checked = act === 'all' ? true : act === 'none' ? false : cb.dataset.on === '1';
        });
    });

    return {
        getSelected: () => checks().filter(cb => cb.checked).map(cb => cb.dataset.name),
    };
}
