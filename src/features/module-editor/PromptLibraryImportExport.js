// 提示词库导入 / 导出（按组勾选）
// - 导出：只导出上次保存的提示词库内容；可勾选要导出的提示词组；有未保存草稿时给出提示。
// - 导入：读取 JSON → 校验 → 勾选要导入的提示词组 → 选择合并方式（覆盖同 ID / 跳过同 ID / 另存新副本）。
// - UI 复用模块导入导出的 IframeDialog + mountModulePickList 样式。

import { IframeDialog } from '../../shared/IframeDialog.js';
import { mountModulePickList } from '../../shared/ModulePickList.js';
import { showToast } from '../../shared/Toast.js';
import { translate } from '../../../../../../i18n.js';
import * as store from '../../singleton/promptLibraryStore.js';
import { errorLog } from '../../utils/logger.js';

const EXPORT_TYPE = 'ccore-prompt-library';
const EXPORT_VERSION = 1;
const GROUP_TYPE_LABELS = { simple: '简单提示词', generator: '完整提示词', image: '图像预设' };

function cloneJson(value) {
    try { return JSON.parse(JSON.stringify(value)); } catch { return null; }
}

function groupTypeLabel(type) {
    return GROUP_TYPE_LABELS[type] || type || '未知';
}

function pickerDisplayName(group) {
    const name = group.name || '未命名提示词组';
    return `${name}（${groupTypeLabel(group.type)}，${(group.prompts || []).length}条）`;
}

/**
 * 导出提示词库 JSON（仅勾选的提示词组）
 * @param {Document} doc 编辑器 iframe 文档
 * @param {{ groups?: Array, hasUnsavedChanges?: boolean }} [options]
 */
export function handlePromptLibraryExport(doc, { groups = [], hasUnsavedChanges = false } = {}) {
    const sourceGroups = Array.isArray(groups) ? groups.filter(g => g && g.id) : [];
    if (sourceGroups.length === 0) {
        showToast(translate('ccore_promptlib_no_exportable') || '提示词库里没有可导出的提示词组', 'info');
        return;
    }

    const dialog = new IframeDialog(doc);
    const content = `
        <div class="form-group" style="display: block; margin-bottom: 8px;">
            <div style="margin-bottom: 5px; font-weight: bold;">${translate('ccore_label_export_content')}</div>
            <div style="margin-bottom: 8px; font-size: 12px; color: var(--text-secondary);">
                ${translate('ccore_promptlib_export_hint') || '勾选要导出的提示词组（含组内全部提示词）。'}
            </div>
        </div>
        <div id="promptlib-export-pick"></div>
        ${hasUnsavedChanges ? `
        <div style="margin-top: 12px; padding: 8px; background: rgba(255, 170, 0, 0.1); border: 1px solid rgba(255, 170, 0, 0.3); border-radius: 4px;">
            <p style="color: var(--text-warning, #ffaa00); margin: 0; font-size: 12px; line-height: 1.4;">
                ${translate('ccore_msg_export_unsaved')}
            </p>
        </div>
        ` : ''}
    `;

    dialog.open({
        title: translate('ccore_promptlib_export_title') || '导出提示词库',
        content,
        buttons: [
            { text: translate('ccore_btn_cancel'), className: 'btn-primary', onClick: (d) => d.close() },
            {
                text: translate('ccore_btn_export_json'),
                className: 'btn-secondary',
                onClick: (d) => {
                    const selectedIds = exportPicker ? exportPicker.getSelected() : [];
                    if (selectedIds.length === 0) {
                        showToast(translate('ccore_promptlib_export_empty_selection') || '未选择任何提示词组，已取消导出。', 'info');
                        d.close();
                        return;
                    }
                    const idSet = new Set(selectedIds);
                    const picked = sourceGroups
                        .filter(g => idSet.has(g.id))
                        .map(cloneJson)
                        .filter(Boolean);
                    if (picked.length === 0) {
                        showToast(translate('ccore_promptlib_export_empty_selection') || '未选择任何提示词组，已取消导出。', 'info');
                        d.close();
                        return;
                    }
                    const ok = downloadJson(
                        `ccore-prompt-library_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, -1)}.json`,
                        {
                            type: EXPORT_TYPE,
                            version: EXPORT_VERSION,
                            exportedAt: new Date().toISOString(),
                            groups: picked,
                        },
                    );
                    if (!ok) {
                        showToast('导出失败：无法生成下载文件', 'error');
                        return;
                    }
                    showToast(
                        (translate('ccore_promptlib_export_done') || '已导出 {{count}} 个提示词组').replace('{{count}}', String(picked.length)),
                        'success',
                    );
                    d.close();
                },
            },
        ],
    });

    const exportPicker = mountModulePickList(doc, doc.getElementById('promptlib-export-pick'), {
        title: translate('ccore_promptlib_export_select_groups') || '选择提示词组',
        search: true,
        searchPlaceholder: translate('ccore_promptlib_search_groups') || '搜索提示词组...',
        onTitle: '',
        offTitle: '',
        emptyText: translate('ccore_promptlib_no_groups') || '暂无提示词组',
        maxHeight: '40vh',
        showId: false,
        showEnabledButton: false,
        items: sourceGroups.map(g => ({
            name: g.id,
            displayName: pickerDisplayName(g),
            enabled: true,
            checked: true,
        })),
    });
    void exportPicker;
}

/**
 * 导入提示词库：选择 JSON 文件 → 勾选要导入的组与合并方式 → 回调 onApply
 * @param {Document} doc 编辑器 iframe 文档
 * @param {{ existingGroups?: Array, onApply?: (groups: Array, mode: 'overwrite'|'skip'|'copy') => void }} [options]
 */
export function handlePromptLibraryImport(doc, { existingGroups = [], onApply } = {}) {
    const input = doc.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.style.display = 'none';
    doc.body.appendChild(input);

    input.onchange = (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) {
            input.remove();
            return;
        }
        const reader = new FileReader();
        reader.onload = (event) => {
            try {
                let parsed;
                try {
                    parsed = JSON.parse(String(event.target.result ?? ''));
                } catch (err) {
                    showToast(translate('ccore_promptlib_import_invalid_json') || '文件解析失败：不是合法 JSON。', 'error');
                    return;
                }
                const result = parseImportedGroups(parsed);
                if (!result.ok) {
                    showToast(result.error, 'error');
                    return;
                }
                showImportDialog(doc, result.groups, existingGroups, onApply);
            } catch (err) {
                errorLog('[PromptLibrary] 解析导入文件失败:', err);
                showToast(`导入失败：${err.message || err}`, 'error');
            } finally {
                input.remove();
            }
        };
        reader.onerror = () => {
            showToast('读取文件失败。', 'error');
            input.remove();
        };
        reader.readAsText(file);
    };

    input.click();
}

function parseImportedGroups(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: translate('ccore_promptlib_import_invalid_file') || '文件格式不正确（缺少 groups 数组）。' };
    }
    if (parsed.type && parsed.type !== EXPORT_TYPE) {
        return { ok: false, error: translate('ccore_promptlib_import_wrong_type') || '不是提示词库导出文件。' };
    }
    if (!Array.isArray(parsed.groups)) {
        return { ok: false, error: translate('ccore_promptlib_import_invalid_file') || '文件格式不正确（缺少 groups 数组）。' };
    }
    const normalized = store.normalizePromptLibrary({ groups: parsed.groups });
    const groups = sanitizeImportedGroups(normalized.groups || []);
    if (groups.length === 0) {
        return { ok: false, error: translate('ccore_promptlib_import_empty') || '文件中没有提示词组。' };
    }
    return { ok: true, groups };
}

/** 保证导入文件内部的组 id / 提示词 id 唯一（文件被手工改坏时避免合并冲突） */
function sanitizeImportedGroups(groups) {
    const usedGroupIds = new Set();
    const usedPromptIds = new Set();
    const out = [];
    for (const raw of groups) {
        if (!raw || typeof raw !== 'object') continue;
        const group = cloneJson(raw) || {};
        let groupId = typeof group.id === 'string' && group.id ? group.id : '';
        if (!groupId || usedGroupIds.has(groupId)) groupId = store.createPromptGroupId();
        while (usedGroupIds.has(groupId)) groupId = store.createPromptGroupId();
        usedGroupIds.add(groupId);
        group.id = groupId;

        const prompts = Array.isArray(group.prompts) ? group.prompts : [];
        group.prompts = prompts.map((rawPrompt) => {
            const prompt = (rawPrompt && typeof rawPrompt === 'object') ? rawPrompt : {};
            let promptId = typeof prompt.id === 'string' && prompt.id ? prompt.id : '';
            if (!promptId || usedPromptIds.has(promptId)) promptId = store.createLibraryPromptId();
            while (usedPromptIds.has(promptId)) promptId = store.createLibraryPromptId();
            usedPromptIds.add(promptId);
            prompt.id = promptId;
            return prompt;
        });
        if (store.isTextGroupType(group.type)) {
            const ids = new Set(group.prompts.map(p => p.id));
            if (group.defaultPromptId && !ids.has(group.defaultPromptId)) group.defaultPromptId = '';
        }
        out.push(group);
    }
    return out;
}

function showImportDialog(doc, importedGroups, existingGroups, onApply) {
    const dialog = new IframeDialog(doc);
    const existingIds = new Set((Array.isArray(existingGroups) ? existingGroups : []).map(g => g?.id).filter(Boolean));

    const items = importedGroups.map(g => ({
        name: g.id,
        displayName: `${pickerDisplayName(g)}${existingIds.has(g.id) ? '（已有同 ID）' : ''}`,
        enabled: true,
        checked: true,
    }));

    const content = `
        <div class="form-group" style="display: block; margin-bottom: 8px;">
            <div style="margin-bottom: 5px; font-weight: bold;">${translate('ccore_label_import_content')}</div>
            <div style="margin-bottom: 8px; font-size: 12px; color: var(--text-secondary);">
                ${translate('ccore_promptlib_import_hint') || '勾选要导入的提示词组（含组内全部提示词）。'}
            </div>
        </div>
        <div id="promptlib-import-pick"></div>
        <div class="form-group" style="display: block; margin-top: 10px;">
            <label style="display: block; margin-bottom: 4px; font-weight: bold;">${translate('ccore_promptlib_import_mode') || '导入方式'}</label>
            <select id="promptlib-import-mode" style="width: 100%; padding: 6px; border-radius: 4px; border: 1px solid var(--border-color); background: var(--bg-input); color: var(--text-input);">
                <option value="overwrite">${translate('ccore_promptlib_import_mode_overwrite') || '覆盖同 ID 提示词组（同 ID 替换，其余追加）'}</option>
                <option value="skip">${translate('ccore_promptlib_import_mode_skip') || '跳过同 ID 提示词组（仅导入库中没有的）'}</option>
                <option value="copy">${translate('ccore_promptlib_import_mode_copy') || '作为新副本导入（重新生成 ID，全部追加）'}</option>
            </select>
        </div>
        <div style="margin-top: 8px;">
            <p style="color: var(--text-error, #ff4444); font-weight: bold; margin: 0; font-size: 12px;">${translate('ccore_msg_import_warning')}</p>
        </div>
    `;

    dialog.open({
        title: translate('ccore_promptlib_import_title') || '导入提示词库',
        content,
        buttons: [
            { text: translate('ccore_btn_cancel'), className: 'btn-primary', onClick: (d) => d.close() },
            {
                text: translate('ccore_btn_confirm_import'),
                className: 'btn-secondary',
                onClick: (d) => {
                    const selectedIds = importPicker ? importPicker.getSelected() : [];
                    if (selectedIds.length === 0) {
                        showToast(translate('ccore_promptlib_import_none_selected') || '未选择任何提示词组', 'info');
                        d.close();
                        return;
                    }
                    const selectedSet = new Set(selectedIds);
                    const picked = importedGroups
                        .filter(g => selectedSet.has(g.id))
                        .map(cloneJson)
                        .filter(Boolean);
                    const modeRaw = doc.getElementById('promptlib-import-mode')?.value || 'overwrite';
                    const mode = modeRaw === 'skip' || modeRaw === 'copy' ? modeRaw : 'overwrite';
                    d.close();
                    if (typeof onApply === 'function') onApply(picked, mode);
                },
            },
        ],
    });

    const importPicker = mountModulePickList(doc, doc.getElementById('promptlib-import-pick'), {
        title: translate('ccore_promptlib_import_select_groups') || '选择提示词组',
        search: true,
        searchPlaceholder: translate('ccore_promptlib_search_groups') || '搜索提示词组...',
        onTitle: '',
        offTitle: '',
        emptyText: translate('ccore_promptlib_no_groups') || '暂无提示词组',
        maxHeight: '40vh',
        showId: false,
        showEnabledButton: false,
        items,
    });
    void importPicker;
}

/**
 * 将导入的提示词组合并进提示词库草稿（纯数据操作，供导入弹窗回调调用）
 * @param {Object} lib 提示词库文档（会被原地修改）
 * @param {Array} importedGroups 已选中的导入组（克隆）
 * @param {'overwrite'|'skip'|'copy'} [mode]
 * @returns {{ added: number, replaced: number, skipped: number }}
 */
export function mergeImportedPromptGroups(lib, importedGroups, mode = 'overwrite') {
    const result = { added: 0, replaced: 0, skipped: 0 };
    if (!lib || typeof lib !== 'object' || !Array.isArray(importedGroups)) return result;
    lib.groups = Array.isArray(lib.groups) ? lib.groups : [];

    const collectPromptIds = (groups, excludeGroupIndex = -1) => {
        const ids = new Set();
        groups.forEach((g, idx) => {
            if (idx === excludeGroupIndex) return;
            (g?.prompts || []).forEach(p => {
                if (p?.id) ids.add(p.id);
            });
        });
        return ids;
    };
    const dedupePromptIds = (group, collidingIds) => {
        const idMap = new Map();
        const usedInGroup = new Set();
        const prompts = Array.isArray(group.prompts) ? group.prompts : [];
        for (const prompt of prompts) {
            if (!prompt || typeof prompt !== 'object') continue;
            const id = typeof prompt.id === 'string' && prompt.id ? prompt.id : '';
            const idAlreadyInGroup = !!id && usedInGroup.has(id);
            let newId = id;
            if (mode === 'copy' || !id || idAlreadyInGroup || collidingIds.has(id)) {
                newId = store.createLibraryPromptId();
                while (usedInGroup.has(newId) || collidingIds.has(newId)) newId = store.createLibraryPromptId();
            }
            if (id && id !== newId && !idAlreadyInGroup && !idMap.has(id)) idMap.set(id, newId);
            prompt.id = newId;
            usedInGroup.add(newId);
        }
        if (store.isTextGroupType(group.type)) {
            if (group.defaultPromptId && idMap.has(group.defaultPromptId)) {
                group.defaultPromptId = idMap.get(group.defaultPromptId);
            }
            const ids = new Set(prompts.map(p => p?.id).filter(Boolean));
            if (group.defaultPromptId && !ids.has(group.defaultPromptId)) group.defaultPromptId = '';
        }
        return usedInGroup;
    };

    for (const raw of importedGroups) {
        if (!raw || typeof raw !== 'object') continue;
        const group = cloneJson(raw);
        if (!group) continue;

        const existingIndex = lib.groups.findIndex(g => g?.id === group.id);
        if (mode === 'skip' && existingIndex !== -1) {
            result.skipped++;
            continue;
        }

        if (mode === 'copy' || existingIndex === -1) {
            if (mode === 'copy' || !group.id || lib.groups.some(g => g?.id === group.id)) {
                let newGroupId = store.createPromptGroupId();
                while (lib.groups.some(g => g?.id === newGroupId)) newGroupId = store.createPromptGroupId();
                group.id = newGroupId;
            }
            const colliding = collectPromptIds(lib.groups);
            dedupePromptIds(group, colliding);
            lib.groups.push(group);
            result.added++;
            continue;
        }

        // overwrite：同 ID 替换到原位置；同组内保留原提示词 id，只处理与其它组重复的 id
        const colliding = collectPromptIds(lib.groups, existingIndex);
        dedupePromptIds(group, colliding);
        lib.groups[existingIndex] = group;
        result.replaced++;
    }
    return result;
}

function downloadJson(filename, dataObj) {
    const text = JSON.stringify(dataObj, null, 2);
    try {
        const bom = '\uFEFF';
        const blob = new Blob([bom + text], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return true;
    } catch (err) {
        errorLog('[PromptLibrary] 下载 JSON 失败:', err);
        return false;
    }
}
