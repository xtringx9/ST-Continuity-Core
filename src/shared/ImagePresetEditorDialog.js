// src/shared/ImagePresetEditorDialog.js
// 图像预设共享编辑弹窗（模块编辑器「提示词库」与文生图工作台「预设管理」共用）：
// 复用工作台原预设编辑布局：名称 / 后端 / 预览图拖拽上传 / 图像预设专属标签选择器 / 正向·结尾·负向提示词。

import { IframeDialog } from './IframeDialog.js';
import { mountTagEditor } from './TagPicker.js';
import { showToast } from './Toast.js';
import { IMAGE_PRESET_PROVIDERS } from '../services/image/imagePresetCore.js';
import {
    compressPresetPreviewFile,
    uploadPresetPreviewToCcore,
    resolvePresetPreviewSrc,
} from '../services/image/imagePresetPreview.js';

const STYLE_ID = 'ccore-img-preset-dialog-styles';

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function ensureDialogStyles(doc) {
    if (!doc || !doc.head || doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
        .cc-imgp-dialog-form {
            display: flex;
            flex-direction: column;
            gap: 10px;
            font-size: 13px;
        }
        .cc-imgp-top-row {
            display: grid;
            grid-template-columns: 1fr auto;
            gap: 8px;
            align-items: end;
        }
        .cc-imgp-top-row.has-group {
            grid-template-columns: 1fr 120px 150px;
        }
        .cc-imgp-split {
            display: grid;
            grid-template-columns: 170px 1fr;
            gap: 12px;
            align-items: start;
        }
        @media (max-width: 600px) {
            .cc-imgp-top-row,
            .cc-imgp-top-row.has-group,
            .cc-imgp-split {
                grid-template-columns: 1fr;
            }
        }
        .cc-imgp-dropzone {
            position: relative;
            width: 100%;
            min-height: 180px;
            border: 1.5px dashed var(--border-color, #475569);
            border-radius: 6px;
            display: flex;
            align-items: center;
            justify-content: center;
            overflow: hidden;
            cursor: pointer;
            background: var(--bg-secondary, rgba(0, 0, 0, 0.14));
            box-sizing: border-box;
        }
        .cc-imgp-dropzone.dragover {
            border-color: var(--accent-color, #3b82f6);
            background: rgba(59, 130, 246, 0.08);
        }
        .cc-imgp-dropzone-img {
            display: block;
            max-width: 100%;
            max-height: 220px;
            object-fit: contain;
        }
        .cc-imgp-dropzone-hint {
            padding: 12px;
            text-align: center;
            font-size: 12px;
            color: var(--text-muted, #94a3b8);
        }
        .cc-imgp-dropzone-actions {
            position: absolute;
            right: 6px;
            bottom: 6px;
            display: flex;
            gap: 4px;
        }
        .cc-imgp-dropzone-actions button {
            padding: 2px 7px;
            font-size: 11px;
        }
        .cc-imgp-field {
            display: flex;
            flex-direction: column;
            gap: 4px;
        }
        .cc-imgp-field label {
            font-size: 12px;
            font-weight: 600;
            color: var(--text-secondary, inherit);
        }
        .cc-imgp-field input[type="text"],
        .cc-imgp-field select,
        .cc-imgp-field textarea {
            width: 100%;
            box-sizing: border-box;
            padding: 6px 8px;
            border: 1px solid var(--border-color, #475569);
            border-radius: 5px;
            background: var(--input-bg, transparent);
            color: var(--text-color, inherit);
            font-size: 12.5px;
            font-family: inherit;
        }
        .cc-imgp-field textarea {
            font-family: monospace;
            resize: vertical;
        }
    `;
    doc.head.appendChild(style);
}

/**
 * 打开图像预设新增 / 编辑弹层（module-editor 与 image-studio 共用）
 * @param {Document} doc
 * @param {Object} options
 * @param {Object} [options.prompt]
 * @param {string} [options.groupId]
 * @param {Array<{ id: string, name: string }>} [options.groupOptions]
 * @param {string[]} [options.allTags]
 * @param {boolean} [options.isEdit=false]
 * @param {(result: Object) => (Promise<void>|void)} options.onSave
 * @param {() => (Promise<void>|void)} [options.onDelete]
 */
export function openImagePresetEditDialog(doc, {
    prompt = {},
    groupId = '',
    groupOptions = [],
    allTags = [],
    isEdit = false,
    onSave,
    onDelete,
} = {}) {
    if (!doc || !doc.body) return;
    ensureDialogStyles(doc);

    const hasGroupSelect = Array.isArray(groupOptions) && groupOptions.length > 1;
    const oldPreviewRef = prompt?.previewImageRef || null;
    const oldPreviewPath = String(oldPreviewRef?.path || '').trim();
    const initialProvider = IMAGE_PRESET_PROVIDERS.includes(prompt?.provider) ? prompt.provider : 'nai';

    let pendingImagePayload = null;
    let pendingRemoveImage = false;
    let localPreviewUrl = '';
    let saving = false;

    const groupOptsHtml = hasGroupSelect
        ? groupOptions.map(g => (
            `<option value="${escapeHtml(g.id)}"${g.id === groupId ? ' selected' : ''}>${escapeHtml(g.name || '未命名图像预设组')}</option>`
        )).join('')
        : '';

    const providerLabels = { nai: 'NAI', sd: 'SD', comfyui: 'ComfyUI' };
    const providerOptsHtml = IMAGE_PRESET_PROVIDERS.map(pv => (
        `<option value="${pv}"${pv === initialProvider ? ' selected' : ''}>${providerLabels[pv] || pv}</option>`
    )).join('');

    const contentHtml = `
        <div class="cc-imgp-dialog-form">
            <div class="cc-imgp-top-row${hasGroupSelect ? ' has-group' : ''}">
                <div class="cc-imgp-field">
                    <label for="cc-imgp-name">预设名称</label>
                    <input type="text" id="cc-imgp-name" value="${escapeHtml(prompt.label || prompt.name || '')}" placeholder="输入画风预设名称" />
                </div>
                <div class="cc-imgp-field">
                    <label for="cc-imgp-provider">后端类型</label>
                    <select id="cc-imgp-provider">${providerOptsHtml}</select>
                </div>
                ${hasGroupSelect ? `
                <div class="cc-imgp-field">
                    <label for="cc-imgp-group">所属预设组</label>
                    <select id="cc-imgp-group">${groupOptsHtml}</select>
                </div>` : ''}
            </div>

            <div class="cc-imgp-split">
                <div class="cc-imgp-field">
                    <label>预览图</label>
                    <div id="cc-imgp-dropzone" class="cc-imgp-dropzone" title="拖拽图片或点击选择">
                        <img id="cc-imgp-preview-img" class="cc-imgp-dropzone-img" alt="预览图" style="display:none;" />
                        <div id="cc-imgp-dropzone-hint" class="cc-imgp-dropzone-hint">拖拽图片到此处<br>或点击选择</div>
                        <div id="cc-imgp-dropzone-actions" class="cc-imgp-dropzone-actions" style="display:none;">
                            <button type="button" id="cc-imgp-img-change" class="btn-secondary">更换</button>
                            <button type="button" id="cc-imgp-img-remove" class="btn-secondary">移除</button>
                        </div>
                    </div>
                    <input type="file" id="cc-imgp-img-input" accept="image/*" style="display:none;" />
                </div>
                <div class="cc-imgp-field">
                    <label>标签（图像预设独立标签池）</label>
                    <div id="cc-imgp-tag-mount"></div>
                </div>
            </div>

            <div class="cc-imgp-field">
                <label for="cc-imgp-pos">正向提示词（前缀 / 主词）</label>
                <textarea id="cc-imgp-pos" rows="3" placeholder="masterpiece, best quality, ...">${escapeHtml(prompt.content ?? prompt.prefix ?? '')}</textarea>
            </div>

            <div class="cc-imgp-field">
                <label for="cc-imgp-end">结尾追加词（可选，fixedPromptEnd）</label>
                <textarea id="cc-imgp-end" rows="2" placeholder="拼接在场景正向词之后，可留空">${escapeHtml(prompt.fixedPromptEnd ?? prompt.suffix ?? '')}</textarea>
            </div>

            <div class="cc-imgp-field">
                <label for="cc-imgp-neg">负向提示词（通用负面）</label>
                <textarea id="cc-imgp-neg" rows="3" placeholder="lowres, bad anatomy, ...">${escapeHtml(prompt.negativePrompt ?? prompt.negative ?? '')}</textarea>
            </div>
        </div>
    `;

    const dlg = new IframeDialog(doc);
    const buttons = [];
    if (isEdit && typeof onDelete === 'function') {
        buttons.push({
            text: '删除',
            className: 'btn-secondary',
            align: 'left',
            onClick: async () => {
                await onDelete();
                dlg.close();
            },
        });
    }
    buttons.push({ text: '取消', className: 'btn-secondary', onClick: () => dlg.close() });
    buttons.push({
        text: '保存',
        className: 'btn-primary',
        onClick: async () => {
            if (saving) return;
            const root = dlg.dialogElement;
            const nameEl = root?.querySelector('#cc-imgp-name');
            const label = String(nameEl?.value || '').trim();
            if (!label) {
                showToast(doc, '请填写预设名称', 'warning');
                nameEl?.focus();
                return;
            }
            const provider = root?.querySelector('#cc-imgp-provider')?.value || initialProvider;
            const selectedGroupId = hasGroupSelect
                ? (root?.querySelector('#cc-imgp-group')?.value || groupId)
                : groupId;
            const content = String(root?.querySelector('#cc-imgp-pos')?.value || '').trim();
            const fixedPromptEnd = String(root?.querySelector('#cc-imgp-end')?.value || '').trim();
            const negativePrompt = String(root?.querySelector('#cc-imgp-neg')?.value || '').trim();
            const tags = tagEditor.getSelected();

            saving = true;
            try {
                let previewImageRef = oldPreviewRef;
                let replacedOldPreviewPath = '';
                if (pendingImagePayload) {
                    const uploaded = await uploadPresetPreviewToCcore(pendingImagePayload);
                    if (!uploaded) {
                        throw new Error('上传预设预览图失败');
                    }
                    previewImageRef = uploaded;
                    if (oldPreviewPath && oldPreviewPath !== uploaded.path) {
                        replacedOldPreviewPath = oldPreviewPath;
                    }
                } else if (pendingRemoveImage) {
                    previewImageRef = null;
                    if (oldPreviewPath) replacedOldPreviewPath = oldPreviewPath;
                }

                await onSave?.({
                    label,
                    provider,
                    groupId: selectedGroupId,
                    content,
                    fixedPromptEnd,
                    negativePrompt,
                    tags,
                    previewImageRef,
                    replacedOldPreviewPath,
                });
                dlg.close();
            } catch (err) {
                showToast(doc, `保存失败：${err?.message || err}`, 'error');
            } finally {
                saving = false;
            }
        },
    });

    dlg.open({
        title: isEdit ? '编辑图像预设' : '新建图像预设',
        content: contentHtml,
        buttons,
        onClose: () => {
            if (localPreviewUrl) {
                try { URL.revokeObjectURL(localPreviewUrl); } catch { /* 忽略 */ }
                localPreviewUrl = '';
            }
        },
    });

    const contentBox = dlg.dialogElement?.querySelector('.iframe-dialog-content');
    if (contentBox) contentBox.style.width = 'min(94%, 700px)';

    const root = dlg.dialogElement;
    if (!root) return;

    const tagEditor = mountTagEditor(doc, root.querySelector('#cc-imgp-tag-mount'), {
        allTags,
        selected: Array.isArray(prompt?.tags) ? prompt.tags : [],
    });

    const dropzone = root.querySelector('#cc-imgp-dropzone');
    const previewImg = root.querySelector('#cc-imgp-preview-img');
    const hintEl = root.querySelector('#cc-imgp-dropzone-hint');
    const actsEl = root.querySelector('#cc-imgp-dropzone-actions');
    const fileInput = root.querySelector('#cc-imgp-img-input');

    const renderDropzone = (src) => {
        if (!previewImg || !hintEl || !actsEl) return;
        if (src) {
            previewImg.src = src;
            previewImg.style.display = 'block';
            hintEl.style.display = 'none';
            actsEl.style.display = 'flex';
        } else {
            previewImg.removeAttribute('src');
            previewImg.style.display = 'none';
            hintEl.style.display = '';
            actsEl.style.display = 'none';
        }
    };

    const handleFile = async (file) => {
        if (!file) return;
        const payload = await compressPresetPreviewFile(doc, file);
        if (!payload) {
            showToast(doc, '图片读取失败或超过 20MB 上限', 'warning');
            return;
        }
        pendingImagePayload = payload;
        pendingRemoveImage = false;
        if (localPreviewUrl) {
            try { URL.revokeObjectURL(localPreviewUrl); } catch { /* 忽略 */ }
        }
        localPreviewUrl = URL.createObjectURL(file);
        renderDropzone(localPreviewUrl);
    };

    renderDropzone(resolvePresetPreviewSrc(oldPreviewRef));

    dropzone?.addEventListener('click', (e) => {
        if (e.target.closest('#cc-imgp-dropzone-actions')) return;
        fileInput?.click();
    });
    dropzone?.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('dragover');
    });
    dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone?.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('dragover');
        const file = e.dataTransfer?.files?.[0];
        if (file) handleFile(file);
    });
    fileInput?.addEventListener('change', () => {
        const file = fileInput.files?.[0];
        if (file) handleFile(file);
        fileInput.value = '';
    });
    root.querySelector('#cc-imgp-img-change')?.addEventListener('click', (e) => {
        e.stopPropagation();
        fileInput?.click();
    });
    root.querySelector('#cc-imgp-img-remove')?.addEventListener('click', (e) => {
        e.stopPropagation();
        pendingImagePayload = null;
        pendingRemoveImage = true;
        renderDropzone('');
    });

    root.querySelector('#cc-imgp-name')?.focus();
}
