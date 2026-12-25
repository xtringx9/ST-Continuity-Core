// src/features/module-editor/ModuleOrderDialog.js
// 模块独立双轨排序弹窗：「提示词顺序 (promptOrder)」与「样式显示顺序 (displayOrder)」

import { IframeDialog } from '../../shared/IframeDialog.js';
import {
    isModuleArchived,
    sortModulesByPromptOrder,
    sortModulesByDisplayOrder,
} from '../../config/moduleIdentityCore.js';

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

const POS_SHORT_LABELS = {
    after_body: '正文后',
    body: '正文内',
    body_start: '正文前',
    body_dynamic: '动态',
    body_end: '正文末',
    body_surround: '环绕',
    embedded: '可嵌入',
    specific_position: '特定位',
    custom: '自定义',
};

const DRAG_THRESHOLD_PX = 4;
const AUTO_SCROLL_EDGE_PX = 36;
const AUTO_SCROLL_MAX_SPEED = 10;

/**
 * 打开模块双轨排序弹窗（提示词顺序 / 样式显示顺序）
 * @param {Document} doc
 * @param {{ modules: Array<Object>, onApply?: () => void }} options
 */
export function openModuleOrderDialog(doc, { modules = [], onApply } = {}) {
    if (!doc) return;
    const win = doc.defaultView || window;
    const list = Array.isArray(modules) ? modules : [];
    const byId = new Map(list.filter(m => m && m.id).map(m => [m.id, m]));

    let activeTab = 'prompt'; // 'prompt' | 'display'
    let onlyEnabled = true;
    let includeArchivedInDisplay = false;
    let draftPromptIds = sortModulesByPromptOrder(list).map(m => m.id).filter(Boolean);
    let draftDisplayIds = sortModulesByDisplayOrder(list).map(m => m.id).filter(Boolean);
    let cleanupActiveDrag = () => {};

    const dlg = new IframeDialog(doc);
    dlg.open({
        title: '模块排序管理',
        onClose: () => cleanupActiveDrag(),
        content: `
            <div class="cc-mod-order-wrap" style="display:flex;flex-direction:column;gap:8px;width:100%;max-width:100%;max-height:68vh;box-sizing:border-box;">
                <div style="display:flex;gap:6px;border-bottom:1px solid var(--border-color);padding-bottom:6px;flex-wrap:wrap;">
                    <button type="button" class="btn-primary" data-order-tab="prompt" style="padding:4px 12px;font-size:12px;">提示词顺序</button>
                    <button type="button" class="btn-secondary" data-order-tab="display" style="padding:4px 12px;font-size:12px;">样式显示顺序</button>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12px;">
                    <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                        <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
                            <input type="checkbox" data-order-filter="enabled" checked />
                            <span>仅显示已启用</span>
                        </label>
                        <label data-order-filter-wrap="archived" style="display:none;align-items:center;gap:4px;cursor:pointer;">
                            <input type="checkbox" data-order-filter="archived" />
                            <span>包含已归档</span>
                        </label>
                    </div>
                    <button type="button" class="btn-secondary" data-order-action="quick" style="padding:3px 10px;font-size:11.5px;">按左侧列表顺序重置</button>
                </div>
                <div data-order-hint style="font-size:11.5px;opacity:0.75;line-height:1.4;"></div>
                <div data-order-list style="position:relative;overflow-x:hidden;overflow-y:auto;max-height:46vh;width:100%;max-width:100%;box-sizing:border-box;border:1px solid var(--border-color);border-radius:6px;padding:4px;display:flex;flex-direction:column;gap:4px;"></div>
            </div>
        `,
        buttons: [
            { text: '取消', className: 'btn-secondary', onClick: (d) => d.close() },
            {
                text: '应用排序',
                className: 'btn-primary',
                onClick: (d) => {
                    cleanupActiveDrag();
                    draftPromptIds.forEach((id, idx) => {
                        const mod = byId.get(id);
                        if (mod) mod.promptOrder = idx;
                    });
                    draftDisplayIds.forEach((id, idx) => {
                        const mod = byId.get(id);
                        if (mod) mod.displayOrder = idx;
                    });
                    d.close();
                    if (typeof onApply === 'function') onApply();
                },
            },
        ],
    });

    const root = dlg.dialogElement;
    if (!root) return;
    const contentEl = root.querySelector('.iframe-dialog-content');
    if (contentEl) {
        contentEl.style.width = 'min(94%, 560px)';
        contentEl.style.maxWidth = '94vw';
        contentEl.style.boxSizing = 'border-box';
    }
    const bodyEl = root.querySelector('.iframe-dialog-body');
    if (bodyEl) {
        bodyEl.style.overflowX = 'hidden';
        bodyEl.style.boxSizing = 'border-box';
    }

    const listEl = root.querySelector('[data-order-list]');
    const hintEl = root.querySelector('[data-order-hint]');
    const quickBtn = root.querySelector('[data-order-action="quick"]');
    const archivedWrap = root.querySelector('[data-order-filter-wrap="archived"]');
    const enabledCb = root.querySelector('[data-order-filter="enabled"]');
    const archivedCb = root.querySelector('[data-order-filter="archived"]');

    const getCurrentDraftIds = () => (activeTab === 'prompt' ? draftPromptIds : draftDisplayIds);

    const isVisibleMod = (mod) => {
        if (!mod) return false;
        const archived = isModuleArchived(mod);
        if (activeTab === 'prompt' && archived) return false;
        if (activeTab === 'display' && archived && !includeArchivedInDisplay) return false;
        if (onlyEnabled && mod.enabled === false) return false;
        return true;
    };

    const moveId = (ids, fromId, toId) => {
        const fromIdx = ids.indexOf(fromId);
        const toIdx = ids.indexOf(toId);
        if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return false;
        const [moved] = ids.splice(fromIdx, 1);
        ids.splice(toIdx, 0, moved);
        return true;
    };

    const getRowBaseOpacity = (mod) => {
        if (!mod) return '';
        return (isModuleArchived(mod) || mod.enabled === false) ? '0.65' : '';
    };

    const syncRowMeta = () => {
        if (!listEl) return;
        const rows = Array.from(listEl.querySelectorAll('[data-mod-id]'));
        const total = rows.length;
        rows.forEach((rowEl, idx) => {
            const idxEl = rowEl.querySelector('[data-order-index]');
            if (idxEl) idxEl.textContent = `#${idx + 1}`;
            const upBtn = rowEl.querySelector('[data-move="up"]');
            const downBtn = rowEl.querySelector('[data-move="down"]');
            if (upBtn) upBtn.disabled = idx === 0;
            if (downBtn) downBtn.disabled = idx === total - 1;
        });
    };

    const flashRow = (rowEl) => {
        if (!rowEl) return;
        rowEl.style.background = 'rgba(59, 130, 246, 0.14)';
        win.setTimeout(() => {
            if (rowEl.isConnected) {
                rowEl.style.background = 'var(--bg-card, transparent)';
            }
        }, 320);
    };

    const startRowDrag = (e, row, mod) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (e.target && typeof e.target.closest === 'function' && e.target.closest('button')) return;
        if (!listEl) return;

        cleanupActiveDrag();

        const startY = e.clientY;
        const rowRect = row.getBoundingClientRect();
        const offsetY = e.clientY - rowRect.top;
        const baseOpacity = getRowBaseOpacity(mod);
        const origIds = getCurrentDraftIds();
        const origVisibleIds = Array.from(listEl.querySelectorAll('[data-mod-id]')).map(el => el.dataset.modId).filter(Boolean);
        const dragLayer = root.tagName === 'DIALOG' ? root : doc.body;
        const prevBodyCursor = doc.body.style.cursor;
        const prevBodySelect = doc.body.style.userSelect;

        let started = false;
        let ghost = null;
        let lastClientY = e.clientY;
        let scrollRaf = 0;

        const reorderAtPointer = (clientY) => {
            const siblings = Array.from(listEl.querySelectorAll('[data-mod-id]')).filter(el => el !== row);
            let insertBeforeEl = null;
            for (const sib of siblings) {
                const r = sib.getBoundingClientRect();
                if (clientY < r.top + r.height / 2) {
                    insertBeforeEl = sib;
                    break;
                }
            }
            if (insertBeforeEl) {
                if (row.nextElementSibling !== insertBeforeEl) {
                    listEl.insertBefore(row, insertBeforeEl);
                    syncRowMeta();
                }
            } else if (listEl.lastElementChild !== row) {
                listEl.appendChild(row);
                syncRowMeta();
            }
        };

        const stepAutoScroll = () => {
            scrollRaf = 0;
            if (!started || !listEl.isConnected) return;
            const rect = listEl.getBoundingClientRect();
            let delta = 0;
            if (lastClientY < rect.top + AUTO_SCROLL_EDGE_PX) {
                const ratio = Math.min(1, (rect.top + AUTO_SCROLL_EDGE_PX - lastClientY) / AUTO_SCROLL_EDGE_PX);
                delta = -Math.max(1.5, Math.round(AUTO_SCROLL_MAX_SPEED * ratio));
            } else if (lastClientY > rect.bottom - AUTO_SCROLL_EDGE_PX) {
                const ratio = Math.min(1, (lastClientY - (rect.bottom - AUTO_SCROLL_EDGE_PX)) / AUTO_SCROLL_EDGE_PX);
                delta = Math.max(1.5, Math.round(AUTO_SCROLL_MAX_SPEED * ratio));
            }
            if (delta !== 0) {
                const prevScrollTop = listEl.scrollTop;
                listEl.scrollTop += delta;
                if (listEl.scrollTop !== prevScrollTop) {
                    reorderAtPointer(lastClientY);
                }
                scrollRaf = win.requestAnimationFrame(stepAutoScroll);
            }
        };

        const ensureAutoScroll = () => {
            if (!scrollRaf && started) {
                scrollRaf = win.requestAnimationFrame(stepAutoScroll);
            }
        };

        const beginDrag = () => {
            started = true;
            const rect = row.getBoundingClientRect();
            ghost = row.cloneNode(true);
            ghost.removeAttribute('data-mod-id');
            ghost.style.cssText = `${row.style.cssText};position:fixed;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;margin:0;box-sizing:border-box;pointer-events:none;z-index:99999;opacity:0.96;background:var(--bg-panel,var(--bg-card,#1e1e2e));border:1px solid var(--accent-color,#3b82f6);box-shadow:0 8px 24px rgba(0,0,0,0.28);transform:scale(1.015);transition:none;cursor:grabbing;`;
            dragLayer.appendChild(ghost);

            row.style.opacity = '0.28';
            row.style.borderStyle = 'dashed';
            row.style.borderColor = 'var(--accent-color, #3b82f6)';
            row.style.background = 'rgba(59, 130, 246, 0.08)';
            doc.body.style.cursor = 'grabbing';
            doc.body.style.userSelect = 'none';
        };

        const cleanup = (commit) => {
            win.removeEventListener('pointermove', onMove, true);
            win.removeEventListener('pointerup', onUp, true);
            win.removeEventListener('pointercancel', onCancel, true);
            if (scrollRaf) {
                win.cancelAnimationFrame(scrollRaf);
                scrollRaf = 0;
            }
            if (ghost && ghost.parentNode) {
                ghost.parentNode.removeChild(ghost);
            }
            ghost = null;
            doc.body.style.cursor = prevBodyCursor;
            doc.body.style.userSelect = prevBodySelect;

            if (started) {
                row.style.opacity = baseOpacity;
                row.style.borderStyle = 'solid';
                row.style.borderColor = 'var(--border-color)';
                row.style.background = 'var(--bg-card, transparent)';
                if (commit && listEl.isConnected) {
                    const newVisibleIds = Array.from(listEl.querySelectorAll('[data-mod-id]'))
                        .map(el => el.dataset.modId)
                        .filter(Boolean);
                    const visibleSet = new Set(origVisibleIds);
                    const slots = [];
                    origIds.forEach((itemId, idx) => {
                        if (visibleSet.has(itemId)) slots.push(idx);
                    });
                    let changed = false;
                    slots.forEach((slotIdx, i) => {
                        if (i < newVisibleIds.length && origIds[slotIdx] !== newVisibleIds[i]) {
                            origIds[slotIdx] = newVisibleIds[i];
                            changed = true;
                        }
                    });
                    syncRowMeta();
                    if (changed) flashRow(row);
                }
            }
            cleanupActiveDrag = () => {};
        };

        const onMove = (ev) => {
            if (ev.pointerId !== e.pointerId) return;
            lastClientY = ev.clientY;
            if (!started) {
                if (Math.abs(ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
                beginDrag();
            }
            ev.preventDefault();
            if (ghost) {
                ghost.style.top = `${ev.clientY - offsetY}px`;
            }
            reorderAtPointer(ev.clientY);
            ensureAutoScroll();
        };

        const onUp = (ev) => {
            if (ev.pointerId !== e.pointerId) return;
            cleanup(true);
        };

        const onCancel = (ev) => {
            if (ev.pointerId !== e.pointerId) return;
            cleanup(false);
        };

        cleanupActiveDrag = () => cleanup(false);
        win.addEventListener('pointermove', onMove, true);
        win.addEventListener('pointerup', onUp, true);
        win.addEventListener('pointercancel', onCancel, true);
    };

    const renderList = (highlightId = '') => {
        cleanupActiveDrag();

        root.querySelectorAll('[data-order-tab]').forEach(btn => {
            const isCur = btn.getAttribute('data-order-tab') === activeTab;
            btn.classList.toggle('btn-primary', isCur);
            btn.classList.toggle('btn-secondary', !isCur);
        });
        if (archivedWrap) archivedWrap.style.display = activeTab === 'display' ? 'inline-flex' : 'none';
        if (quickBtn) {
            quickBtn.textContent = activeTab === 'prompt' ? '按左侧列表顺序重置' : '从提示词顺序同步';
        }
        if (hintEl) {
            hintEl.textContent = activeTab === 'prompt'
                ? '控制提示词、格式规则、使用指导与 MODULE_DATA 中各模块的先后顺序（按住 ⋮⋮ 或行内拖动，或点 ↑/↓ 调整）。'
                : '控制汇总看板与消息底部模块卡片的显示顺序（正文内嵌入型仍按原文位置显示）。';
        }
        if (!listEl) return;

        const prevScrollTop = listEl.scrollTop;
        const ids = getCurrentDraftIds();
        const visibleIds = ids.filter(id => isVisibleMod(byId.get(id)));
        listEl.innerHTML = '';

        if (visibleIds.length === 0) {
            const empty = doc.createElement('div');
            empty.style.cssText = 'padding:16px;text-align:center;opacity:0.65;font-size:12px;';
            empty.textContent = '当前筛选下没有可排序的模块';
            listEl.appendChild(empty);
            return;
        }

        visibleIds.forEach((id, visIdx) => {
            const mod = byId.get(id);
            if (!mod) return;
            const row = doc.createElement('div');
            row.dataset.modId = id;
            const archived = isModuleArchived(mod);
            const disabled = mod.enabled === false;
            const baseOpacity = (archived || disabled) ? 'opacity:0.65;' : '';
            row.style.cssText = `display:flex;align-items:center;gap:6px;width:100%;max-width:100%;min-width:0;box-sizing:border-box;padding:6px 8px;border:1px solid var(--border-color);border-radius:5px;background:var(--bg-card,transparent);cursor:grab;user-select:none;-webkit-user-select:none;transition:background-color 0.25s ease;${baseOpacity}`;
            const posLabel = POS_SHORT_LABELS[mod.outputPosition] || mod.outputPosition || '';
            const badges = [
                posLabel ? `<span style="font-size:10.5px;padding:1px 5px;border-radius:3px;border:1px solid var(--border-color);opacity:0.8;white-space:nowrap;">${escapeHtml(posLabel)}</span>` : '',
                disabled ? '<span style="font-size:10.5px;padding:1px 5px;border-radius:3px;background:rgba(128,128,128,0.18);white-space:nowrap;">禁用</span>' : '',
                archived ? '<span style="font-size:10.5px;padding:1px 5px;border-radius:3px;background:rgba(217,119,6,0.18);color:#d97706;white-space:nowrap;">已归档</span>' : '',
            ].filter(Boolean).join('');

            row.innerHTML = `
                <span data-drag-handle style="font-size:13px;line-height:1;opacity:0.45;cursor:grab;flex-shrink:0;padding:2px 2px 2px 0;touch-action:none;letter-spacing:-1px;" title="按住拖动排序">⋮⋮</span>
                <span data-order-index style="min-width:24px;flex-shrink:0;font-size:11px;opacity:0.6;font-variant-numeric:tabular-nums;">#${visIdx + 1}</span>
                <span style="flex:1 1 0;min-width:0;overflow:hidden;display:flex;align-items:baseline;gap:5px;">
                    <span style="font-weight:600;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;flex:0 1 auto;">${escapeHtml(mod.displayName || mod.name)}</span>
                    <small style="opacity:0.5;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;flex:0 1 auto;">#${escapeHtml(mod.name)}</small>
                </span>
                <span style="display:inline-flex;align-items:center;gap:4px;flex-shrink:0;">${badges}</span>
                <span style="display:inline-flex;gap:3px;flex-shrink:0;">
                    <button type="button" class="btn-secondary" data-move="up" ${visIdx === 0 ? 'disabled' : ''} style="padding:1px 6px;font-size:11px;line-height:1.3;" title="上移">↑</button>
                    <button type="button" class="btn-secondary" data-move="down" ${visIdx === visibleIds.length - 1 ? 'disabled' : ''} style="padding:1px 6px;font-size:11px;line-height:1.3;" title="下移">↓</button>
                </span>
            `;

            row.querySelector('[data-move="up"]')?.addEventListener('click', (e) => {
                e.stopPropagation();
                const curIds = Array.from(listEl.querySelectorAll('[data-mod-id]')).map(el => el.dataset.modId).filter(Boolean);
                const curIdx = curIds.indexOf(id);
                if (curIdx <= 0) return;
                if (moveId(ids, id, curIds[curIdx - 1])) renderList(id);
            });
            row.querySelector('[data-move="down"]')?.addEventListener('click', (e) => {
                e.stopPropagation();
                const curIds = Array.from(listEl.querySelectorAll('[data-mod-id]')).map(el => el.dataset.modId).filter(Boolean);
                const curIdx = curIds.indexOf(id);
                if (curIdx < 0 || curIdx >= curIds.length - 1) return;
                if (moveId(ids, id, curIds[curIdx + 1])) renderList(id);
            });

            row.addEventListener('pointerdown', (e) => startRowDrag(e, row, mod));

            listEl.appendChild(row);
        });

        listEl.scrollTop = prevScrollTop;

        if (highlightId) {
            const movedRow = listEl.querySelector(`[data-mod-id="${highlightId.replace(/"/g, '\\"')}"]`);
            if (movedRow) {
                movedRow.scrollIntoView({ block: 'nearest' });
                flashRow(movedRow);
            }
        }
    };

    root.querySelectorAll('[data-order-tab]').forEach(btn => {
        btn.addEventListener('click', () => {
            activeTab = btn.getAttribute('data-order-tab') === 'display' ? 'display' : 'prompt';
            renderList();
        });
    });
    enabledCb?.addEventListener('change', () => {
        onlyEnabled = Boolean(enabledCb.checked);
        renderList();
    });
    archivedCb?.addEventListener('change', () => {
        includeArchivedInDisplay = Boolean(archivedCb.checked);
        renderList();
    });
    quickBtn?.addEventListener('click', () => {
        if (activeTab === 'prompt') {
            draftPromptIds = list.map(m => m.id).filter(Boolean);
        } else {
            draftDisplayIds = [...draftPromptIds];
        }
        renderList();
    });

    renderList();
}
