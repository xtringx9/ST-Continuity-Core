// src/shared/PromptGroupPicker.js
// iframe 共用的「提示词组选择」组件：
//   - 页面内只展示已选中的提示词组（可逐个移除）
//   - 点击「选择提示词组」打开弹窗，按组多选（整组生效，组内提示词全部包含）
// 样式在 shared/styles/editor-shell.css 的 .cc-gsel-*，跨 iframe 通用。
//
// 用法：
//   mountPromptGroupPicker(doc, container, { groups, promptGroupIds, onChange(state) {} });

import { IframeDialog } from './IframeDialog.js';
import { translate } from '../../../../../i18n.js';

const GROUP_TYPE_LABELS = {
    simple: '简单提示词',
    generator: '完整提示词',
    image: '图像预设',
};

function esc(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getGroupPrompts(group) {
    return Array.isArray(group?.prompts) ? group.prompts : [];
}

/**
 * 挂载提示词组选择器（容器内容会被重建）。
 * @param {Document} doc 宿主 iframe 文档
 * @param {HTMLElement} container 挂载容器
 * @param {Object} options
 * @param {Array} options.groups 全部文本类提示词组
 * @param {string[]} [options.promptGroupIds] 已启用组 id
 * @param {(state:Object)=>void} [options.onChange] 变更回调，state = { promptGroupIds }
 * @param {string} [options.emptyText] 未选择时的提示
 * @param {string} [options.title] 弹窗标题
 * @param {string} [options.buttonText] 选择按钮文字
 * @returns {{getState: () => Object, setState: (state: Object) => void, destroy: () => void}}
 */
export function mountPromptGroupPicker(doc, container, options = {}) {
    if (!container) {
        return {
            getState: () => ({ promptGroupIds: [] }),
            setState: () => {},
            destroy: () => {},
        };
    }

    const groups = Array.isArray(options.groups) ? options.groups : [];
    const onChange = typeof options.onChange === 'function' ? options.onChange : () => {};
    const emptyText = options.emptyText || '未选择提示词组';
    const dialogTitle = options.title || '选择提示词组';
    const buttonText = options.buttonText || '选择提示词组';

    let state = {
        promptGroupIds: Array.isArray(options.promptGroupIds) ? [...new Set(options.promptGroupIds)] : [],
    };

    container.classList.add('cc-gsel');

    const selectedGroups = () => {
        const byId = new Map(groups.map(g => [g.id, g]));
        return state.promptGroupIds.map(id => byId.get(id)).filter(Boolean);
    };

    const emit = () => {
        onChange({ promptGroupIds: [...state.promptGroupIds] });
    };

    // 已选组拖拽排序状态
    let dragGroupId = null;

    const render = () => {
        const picked = selectedGroups();
        const chipsHtml = picked.length
            ? picked.map(g => {
                const count = getGroupPrompts(g).length;
                return `
                    <span class="cc-gsel-chip" draggable="true" data-group-id="${esc(g.id)}" title="${esc(g.name || '未命名提示词组')} · ${count}条 · 拖拽调整顺序">
                        <span class="cc-gsel-chip-name">${esc(g.name || '未命名提示词组')}</span>
                        <span class="cc-gsel-chip-count">${count}</span>
                        <button type="button" class="cc-gsel-chip-del" data-group-id="${esc(g.id)}" title="移除">×</button>
                    </span>`;
            }).join('')
            : `<span class="cc-gsel-empty">${esc(emptyText)}</span>`;

        container.innerHTML = `
            <div class="cc-gsel-row">
                <div class="cc-gsel-selected">${chipsHtml}</div>
                <button type="button" class="btn-secondary cc-gsel-open" ${groups.length ? '' : 'disabled'}>${esc(buttonText)}</button>
            </div>
        `;

        container.querySelectorAll('.cc-gsel-chip-del').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const gid = btn.dataset.groupId;
                state.promptGroupIds = state.promptGroupIds.filter(id => id !== gid);
                render();
                emit();
            });
        });

        // chips 拖拽重排（鼠标落在目标 chip 的左/右半区决定插到其前/后）
        container.querySelectorAll('.cc-gsel-chip').forEach((chip) => {
            chip.addEventListener('dragstart', (e) => {
                dragGroupId = chip.dataset.groupId;
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', dragGroupId);
                chip.classList.add('dragging');
            });
            chip.addEventListener('dragend', () => {
                dragGroupId = null;
                container.querySelectorAll('.cc-gsel-chip').forEach(c => c.classList.remove('dragging', 'over-left', 'over-right'));
            });
            chip.addEventListener('dragover', (e) => {
                const targetId = chip.dataset.groupId;
                if (!dragGroupId || dragGroupId === targetId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                const rect = chip.getBoundingClientRect();
                const before = e.clientX < rect.left + rect.width / 2;
                chip.classList.toggle('over-left', before);
                chip.classList.toggle('over-right', !before);
            });
            chip.addEventListener('dragleave', () => {
                chip.classList.remove('over-left', 'over-right');
            });
            chip.addEventListener('drop', (e) => {
                e.preventDefault();
                const targetId = chip.dataset.groupId;
                if (!dragGroupId || dragGroupId === targetId) return;
                const rect = chip.getBoundingClientRect();
                const before = e.clientX < rect.left + rect.width / 2;
                const ids = state.promptGroupIds.filter(id => id !== dragGroupId);
                const idx = ids.indexOf(targetId);
                if (idx < 0) return;
                ids.splice(before ? idx : idx + 1, 0, dragGroupId);
                state.promptGroupIds = ids;
                dragGroupId = null;
                render();
                emit();
            });
        });

        container.querySelector('.cc-gsel-open')?.addEventListener('click', openSelectorDialog);
    };

    const openSelectorDialog = () => {
        if (!groups.length) return;
        const temp = new Set(state.promptGroupIds);
        const dlg = new IframeDialog(doc);
        dlg.open({
            title: esc(dialogTitle),
            content: `
                <div class="cc-gsel-dialog">
                    <div class="cc-gsel-dialog-search-row">
                        <input type="text" class="cc-gsel-search" placeholder="搜索提示词组…" spellcheck="false">
                    </div>
                    <div class="cc-gsel-dialog-list"></div>
                </div>
            `,
            buttons: [
                { text: translate('ccore_btn_cancel'), className: 'btn-secondary', onClick: (d) => d.close() },
                {
                    text: translate('ccore_btn_confirm'),
                    className: 'btn-primary',
                    onClick: (d) => {
                        const validIds = new Set(groups.map(g => g.id));
                        const kept = state.promptGroupIds.filter(id => temp.has(id) && validIds.has(id));
                        const added = groups.filter(g => temp.has(g.id) && !state.promptGroupIds.includes(g.id)).map(g => g.id);
                        state.promptGroupIds = [...kept, ...added];
                        d.close();
                        render();
                        emit();
                    },
                },
            ],
        });

        const root = dlg.dialogElement;
        if (!root) return;
        const contentEl = root.querySelector('.iframe-dialog-content');
        if (contentEl) contentEl.style.width = 'min(94%, 520px)';
        const searchEl = root.querySelector('.cc-gsel-search');
        const listEl = root.querySelector('.cc-gsel-dialog-list');

        const renderList = () => {
            const kw = String(searchEl?.value || '').trim().toLowerCase();
            const visible = kw
                ? groups.filter(g => `${g.name || ''} ${GROUP_TYPE_LABELS[g.type] || g.type || ''} ${g.role || ''}`.toLowerCase().includes(kw))
                : groups;

            if (!visible.length) {
                listEl.innerHTML = `<div class="cc-gsel-dialog-empty">没有匹配的提示词组</div>`;
                return;
            }
            listEl.innerHTML = visible.map((g) => {
                const prompts = getGroupPrompts(g);
                const typeLabel = GROUP_TYPE_LABELS[g.type] || g.type || '未知类型';
                const meta = `${typeLabel} · ${g.role || 'user'} · ${prompts.length} 条`;
                const checked = temp.has(g.id);
                return `
                    <label class="cc-gsel-option${checked ? ' is-on' : ''}">
                        <input type="checkbox" class="cc-gsel-option-chk" data-group-id="${esc(g.id)}" ${checked ? 'checked' : ''}>
                        <span class="cc-gsel-option-name">${esc(g.name || '未命名提示词组')}</span>
                        <span class="cc-gsel-option-meta">${esc(meta)}</span>
                    </label>`;
            }).join('');

            listEl.querySelectorAll('.cc-gsel-option-chk').forEach((cb) => {
                cb.addEventListener('change', () => {
                    const gid = cb.dataset.groupId;
                    if (cb.checked) temp.add(gid);
                    else temp.delete(gid);
                    cb.closest('.cc-gsel-option')?.classList.toggle('is-on', cb.checked);
                });
            });
        };

        searchEl?.addEventListener('input', renderList);
        renderList();
        setTimeout(() => searchEl?.focus(), 20);
    };

    render();

    return {
        getState: () => ({ promptGroupIds: [...state.promptGroupIds] }),
        setState(next = {}) {
            if (Array.isArray(next.promptGroupIds)) {
                state.promptGroupIds = [...new Set(next.promptGroupIds)];
            }
            render();
        },
        destroy() {
            container.classList.remove('cc-gsel');
            container.innerHTML = '';
        },
    };
}

export default { mountPromptGroupPicker };
