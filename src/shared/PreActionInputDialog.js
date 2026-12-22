// src/shared/PreActionInputDialog.js
// 提示词「发送前动作（Pre-Action）」共用输入UI：
// - renderInlinePreActionFields：内联挂载在现有弹窗（如生成前提示词弹窗）内，避免双层弹窗；
// - openPreActionInputDialog：原生 <dialog>.showModal() 独立弹窗，兼容 ST 宿主页与 iframe（零 backdrop-filter）。

import {
    normalizePromptPreAction,
    validatePreActionValues,
} from '../services/preActionCore.js';
import { showToast } from './Toast.js';

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function buildFieldControl(doc, field, value, isIframeMode) {
    const baseStyle = isIframeMode
        ? 'width:100%;box-sizing:border-box;padding:6px 8px;font-size:12px;font-family:inherit;background:var(--bg-input,#fff);color:var(--text-primary,#111);border:1px solid var(--border-color,rgba(128,128,128,0.35));border-radius:6px;'
        : 'width:100%;box-sizing:border-box;padding:6px 8px;font-size:12px;font-family:inherit;background:var(--SmartThemeBlurTintColor,rgba(0,0,0,0.25));color:var(--SmartThemeBodyColor,inherit);border:1px solid var(--SmartThemeBorderColor,rgba(128,128,128,0.35));border-radius:6px;';

    let el;
    if (field.type === 'select') {
        el = doc.createElement('select');
        el.style.cssText = baseStyle;
        const placeholderOpt = doc.createElement('option');
        placeholderOpt.value = '';
        placeholderOpt.textContent = field.placeholder || `请选择${field.label}`;
        el.appendChild(placeholderOpt);
        (field.options || []).forEach((optText) => {
            const opt = doc.createElement('option');
            opt.value = optText;
            opt.textContent = optText;
            el.appendChild(opt);
        });
        el.value = value || '';
    } else if (field.type === 'text') {
        el = doc.createElement('input');
        el.type = 'text';
        el.style.cssText = baseStyle;
        el.placeholder = field.placeholder || '';
        el.value = value || '';
    } else {
        el = doc.createElement('textarea');
        el.rows = 2;
        el.style.cssText = `${baseStyle}min-height:48px;resize:vertical;line-height:1.45;`;
        el.placeholder = field.placeholder || '';
        el.value = value || '';
    }
    el.dataset.preActionKey = field.key;
    return el;
}

/**
 * 将发送前输入表单内联渲染到指定容器
 * @param {HTMLElement} container
 * @param {Object} options
 * @param {*} options.preAction
 * @param {Document} [options.doc]
 * @param {Record<string, string>} [options.initialValues]
 * @param {boolean} [options.isIframeMode=false]
 * @param {(values: Record<string, string>) => void} [options.onChange]
 * @param {() => void} [options.onSubmitShortcut]
 * @returns {{ getValues: () => Record<string, string>, validate: () => { ok: boolean, missing: Array<{ key: string, label: string }> }, focusFirstMissing: (missing?: Array<{ key: string }>) => void, focusFirst: () => void, hasFields: () => boolean }}
 */
export function renderInlinePreActionFields(container, {
    preAction,
    doc = container?.ownerDocument || document,
    initialValues = {},
    isIframeMode = false,
    onChange,
    onSubmitShortcut,
} = {}) {
    const norm = normalizePromptPreAction(preAction);
    if (!container || norm.type !== 'prompt_input' || norm.fields.length === 0) {
        if (container) container.innerHTML = '';
        return {
            getValues: () => ({}),
            validate: () => ({ ok: true, missing: [] }),
            focusFirstMissing: () => {},
            focusFirst: () => {},
            hasFields: () => false,
        };
    }

    const controls = new Map();
    container.innerHTML = '';

    const wrap = doc.createElement('div');
    wrap.className = 'ccore-pre-action-fields';
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:6px;width:100%;box-sizing:border-box;';

    const getValues = () => {
        const vals = {};
        for (const [key, el] of controls.entries()) {
            vals[key] = String(el.value ?? '');
        }
        return vals;
    };

    const emitChange = () => {
        if (typeof onChange === 'function') onChange(getValues());
    };

    norm.fields.forEach((field) => {
        const row = doc.createElement('div');
        row.style.cssText = 'display:flex;flex-direction:column;gap:3px;';

        const labelEl = doc.createElement('label');
        labelEl.style.cssText = 'display:flex;align-items:center;gap:4px;font-size:12px;font-weight:600;opacity:0.9;margin:0;';
        labelEl.innerHTML = `<span>${escapeHtml(field.label || field.key)}</span>${field.required ? '<span style="color:#ef4444;" title="必填">*</span>' : ''}`;

        const initVal = Object.prototype.hasOwnProperty.call(initialValues, field.key) && initialValues[field.key] !== undefined
            ? String(initialValues[field.key] ?? '')
            : (field.defaultValue || '');
        const control = buildFieldControl(doc, field, initVal, isIframeMode);
        control.addEventListener('input', emitChange);
        control.addEventListener('change', emitChange);
        control.addEventListener('keydown', (e) => {
            if (typeof onSubmitShortcut !== 'function') return;
            if (field.type === 'text' && e.key === 'Enter' && !e.isComposing) {
                e.preventDefault();
                onSubmitShortcut();
            } else if (field.type === 'textarea' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                onSubmitShortcut();
            }
        });

        controls.set(field.key, control);
        row.appendChild(labelEl);
        row.appendChild(control);
        wrap.appendChild(row);
    });

    container.appendChild(wrap);

    return {
        getValues,
        validate: () => validatePreActionValues(norm, getValues()),
        focusFirstMissing: (missing) => {
            const list = Array.isArray(missing) ? missing : validatePreActionValues(norm, getValues()).missing;
            const firstKey = list[0]?.key;
            if (firstKey && controls.has(firstKey)) controls.get(firstKey).focus();
        },
        focusFirst: () => {
            const first = controls.values().next().value;
            if (first) first.focus();
        },
        hasFields: () => controls.size > 0,
    };
}

/**
 * 打开独立的「发送前输入」弹窗
 * @param {Object} params
 * @param {Document} [params.doc]
 * @param {string} [params.promptLabel='']
 * @param {*} params.preAction
 * @param {Record<string, string>} [params.initialValues={}]
 * @param {string} [params.confirmText='确认']
 * @param {boolean} [params.isIframeMode=false]
 * @returns {Promise<Record<string, string>|null>}
 */
export function openPreActionInputDialog({
    doc = document,
    promptLabel = '',
    preAction,
    initialValues = {},
    confirmText = '确认',
    isIframeMode = false,
} = {}) {
    const norm = normalizePromptPreAction(preAction);
    if (!doc?.body || norm.type !== 'prompt_input' || norm.fields.length === 0) {
        return Promise.resolve({});
    }

    const notify = (msg, kind) => (isIframeMode ? showToast(doc, msg, kind) : showToast(msg, kind));
    const title = norm.title || promptLabel || '填写发送前输入';
    const btnPrimary = isIframeMode ? 'btn-primary' : 'menu_button interactable';
    const btnSecondary = isIframeMode ? 'btn-secondary' : 'menu_button interactable';

    doc.querySelector('dialog.ccore-pre-action-dlg')?.remove();

    return new Promise((resolve) => {
        let settled = false;
        const finish = (val) => {
            if (settled) return;
            settled = true;
            try { dlg.close(); } catch { /* 忽略 */ }
            dlg.remove();
            resolve(val);
        };

        const dlg = doc.createElement('dialog');
        dlg.className = 'ccore-pre-action-dlg';
        dlg.style.cssText = isIframeMode
            ? 'width:min(92vw,480px);max-width:92vw;padding:16px;border-radius:10px;border:1px solid var(--border-color,rgba(128,128,128,0.35));background:var(--bg-panel,#1e1e24);color:var(--text-primary,#f3f4f6);box-shadow:0 12px 32px rgba(0,0,0,0.4);'
            : 'width:min(92vw,480px);max-width:92vw;padding:16px;border-radius:10px;border:1px solid var(--SmartThemeBorderColor,rgba(128,128,128,0.35));background:var(--SmartThemeBlurTintColor,#222);color:var(--SmartThemeBodyColor,#f3f4f6);box-shadow:0 12px 32px rgba(0,0,0,0.45);';

        dlg.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">
                <div style="font-size:14px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(title)}</div>
                <button type="button" data-role="close" style="background:transparent;border:none;color:inherit;opacity:0.75;cursor:pointer;font-size:16px;line-height:1;padding:2px 6px;">✕</button>
            </div>
            <div data-role="fields" style="margin-bottom:12px;"></div>
            <div style="display:flex;justify-content:flex-end;gap:8px;">
                <button type="button" data-role="cancel" class="${btnSecondary}" style="padding:5px 12px;font-size:12px;">取消</button>
                <button type="button" data-role="confirm" class="${btnPrimary}" style="padding:5px 14px;font-size:12px;">${escapeHtml(confirmText)}</button>
            </div>
        `;

        const fieldsEl = dlg.querySelector('[data-role="fields"]');
        const confirmSubmit = () => {
            const check = controller.validate();
            if (!check.ok) {
                notify(`请填写必填项：${check.missing.map(m => m.label).join('、')}`, 'warning');
                controller.focusFirstMissing(check.missing);
                return;
            }
            finish(controller.getValues());
        };

        const controller = renderInlinePreActionFields(fieldsEl, {
            preAction: norm,
            doc,
            initialValues,
            isIframeMode,
            onSubmitShortcut: confirmSubmit,
        });

        dlg.querySelector('[data-role="close"]')?.addEventListener('click', () => finish(null));
        dlg.querySelector('[data-role="cancel"]')?.addEventListener('click', () => finish(null));
        dlg.querySelector('[data-role="confirm"]')?.addEventListener('click', confirmSubmit);
        dlg.addEventListener('cancel', (e) => {
            e.preventDefault();
            finish(null);
        });
        dlg.addEventListener('click', (e) => {
            if (e.target === dlg) finish(null);
        });

        doc.body.appendChild(dlg);
        dlg.showModal();
        setTimeout(() => controller.focusFirst(), 0);
    });
}
