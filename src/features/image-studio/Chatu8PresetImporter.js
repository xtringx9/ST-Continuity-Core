// src/features/image-studio/Chatu8PresetImporter.js
// 工具箱弹窗：从智绘姬（st-chatu8）或 JSON 导入画风预设（含独立复制预览图）到提示词库 `image` 组。

import { extension_settings } from '../../../../../../extensions.js';
import configManager from '../../singleton/configManager.js';
import { CHATU8_SETTINGS_KEY } from '../../services/image/presetResolverCore.js';
import {
    IMAGE_GROUP_TYPE,
    DEFAULT_IMAGE_PRESET_GROUP_NAME,
    extractChatu8Presets,
    planChatu8PresetImport,
} from '../../services/image/imagePresetCore.js';
import {
    fetchChatu8PresetPreviewPayload,
    uploadPresetPreviewToCcore,
    cleanupOrphanPresetPreviews,
} from '../../services/image/imagePresetPreview.js';
import {
    ready as promptLibraryReady,
    getPromptLibrary,
    getImagePromptGroups,
    isImagePromptGroup,
    createPromptGroupId,
    createLibraryPromptId,
    mutatePromptLibrary,
    savePromptLibraryNow,
} from '../../singleton/promptLibraryStore.js';
import { ensureDefaultImagePresetGroup } from '../../services/promptLibraryService.js';
import { showToast } from '../../shared/Toast.js';
import { errorLog } from '../../utils/logger.js';

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function readChatu8FromExtensionSettings() {
    try {
        return extension_settings?.[CHATU8_SETTINGS_KEY] || null;
    } catch {
        return null;
    }
}

function getLocalNaiMetadata() {
    try {
        return {
            presets: configManager.getNaiPresets() || [],
            tags: configManager.getNaiTags() || [],
        };
    } catch {
        return { presets: [], tags: [] };
    }
}

function normalizeJsonPresetSource(parsed) {
    if (!parsed || typeof parsed !== 'object') return {};
    if (parsed.yushe && typeof parsed.yushe === 'object') return parsed;
    const firstVal = Object.values(parsed)[0];
    if (firstVal && typeof firstVal === 'object' && ('fixedPrompt' in firstVal || 'negativePrompt' in firstVal)) {
        return { yushe: parsed };
    }
    return parsed;
}

/**
 * 打开从智绘姬导入画风预设到提示词库的确认弹窗
 * @param {Document} doc
 * @param {Object} [options]
 * @param {(plan: Object) => void} [options.onImported]
 * @param {(msg: string, isError?: boolean) => void} [options.onSummary]
 */
export async function openChatu8PresetImporter(doc, { onImported, onSummary } = {}) {
    if (!doc || !doc.body) return;

    await promptLibraryReady().catch(() => {});
    doc.querySelector('dialog.np-chatu8-preset-import-dialog')?.remove();

    const imageGroups = getImagePromptGroups();
    const localMeta = getLocalNaiMetadata();
    const chatu8Source = readChatu8FromExtensionSettings();

    let currentSource = chatu8Source;
    let sourceLabel = chatu8Source
        ? '当前智绘姬配置 (extension_settings["st-chatu8"].yushe)'
        : '未检测到本地智绘姬配置（可点击「从 JSON 导入」选择导出文件）';
    let extracted = extractChatu8Presets(currentSource, localMeta);
    let selectedNames = new Set(extracted.presets.map(p => p.name));
    let searchKeyword = '';
    const expandedRawNames = new Set();
    const previewDataUrls = new Map();

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-chatu8-import-dialog np-chatu8-preset-import-dialog';

    const defaultGroup = imageGroups.find(g => g.name === DEFAULT_IMAGE_PRESET_GROUP_NAME) || imageGroups[0] || null;
    const groupOpts = [
        ...(imageGroups.length === 0
            ? [`<option value="__DEFAULT_AUTO__" selected>自动创建「${DEFAULT_IMAGE_PRESET_GROUP_NAME}」生图预设组</option>`]
            : []),
        ...imageGroups.map(g => (
            `<option value="${escapeHtml(g.id)}"${defaultGroup && g.id === defaultGroup.id ? ' selected' : ''}>${escapeHtml(g.name)} (${g.prompts?.length || 0} 条)</option>`
        )),
        '<option value="__NEW__">+ 新建生图预设组…</option>',
    ].join('');

    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>从智绘姬导入预设到提示词库</h3>
                <div class="np-field-dialog-sub" data-el="source-desc">${escapeHtml(sourceLabel)}</div>
            </div>
            <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="np-field-dialog-body">
            <div class="np-chatu8-import-controls np-chatu8-preset-controls">
                <div class="form-group form-stacked">
                    <label>目标生图预设组（type: image）</label>
                    <select data-opt="group-select">${groupOpts}</select>
                    <input type="text" data-opt="group-custom" placeholder="输入新预设组名称…" style="display:none;margin-top:4px;" />
                </div>
                <div class="form-group form-stacked">
                    <label>同名预设冲突处理</label>
                    <select data-opt="conflict">
                        <option value="skip" selected>跳过已存在同名预设</option>
                        <option value="overwrite">覆盖已有预设内容与预览图</option>
                        <option value="duplicate">自动重命名新建副本 (2)</option>
                    </select>
                </div>
            </div>
            <div class="np-chatu8-import-toolbar">
                <input type="search" class="cc-search-input" data-el="search" placeholder="筛选预设名、标签或正负向词…" />
                <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;cursor:pointer;">
                    <input type="checkbox" data-opt="import-preview" checked />
                    <span>同步复制预览图到独立存储</span>
                </label>
                <button type="button" class="btn-secondary" data-act="select-all">全选</button>
                <button type="button" class="btn-secondary" data-act="select-none">全不选</button>
                <button type="button" class="btn-secondary" data-act="load-json">从 JSON 导入</button>
                <input type="file" accept=".json,application/json" data-el="json-file" style="display:none;" />
            </div>
            <div class="np-chatu8-import-list" data-el="list"></div>
        </div>
        <div class="np-field-dialog-foot">
            <div class="np-field-dialog-foot-left">
                <span data-el="summary" style="font-size:12px;color:var(--text-secondary,#4b5563);"></span>
            </div>
            <div class="np-field-dialog-foot-right">
                <button type="button" class="btn-secondary" data-act="cancel">取消</button>
                <button type="button" class="btn-primary" data-act="import">导入所选预设</button>
            </div>
        </div>
    `;

    const listEl = dialog.querySelector('[data-el="list"]');
    const summaryEl = dialog.querySelector('[data-el="summary"]');
    const sourceDescEl = dialog.querySelector('[data-el="source-desc"]');
    const importBtn = dialog.querySelector('[data-act="import"]');
    const groupSel = dialog.querySelector('[data-opt="group-select"]');
    const groupCustom = dialog.querySelector('[data-opt="group-custom"]');
    const conflictSel = dialog.querySelector('[data-opt="conflict"]');
    const importPreviewCb = dialog.querySelector('[data-opt="import-preview"]');
    const jsonFileInput = dialog.querySelector('[data-el="json-file"]');

    const closeDialog = () => {
        previewDataUrls.clear();
        try {
            if (dialog.open) dialog.close();
        } catch { /* 忽略 */ }
        dialog.remove();
    };

    const getTargetExistingPrompts = () => {
        const gid = groupSel?.value || '';
        if (!gid || gid === '__DEFAULT_AUTO__' || gid === '__NEW__') return [];
        const grp = getImagePromptGroups().find(g => g.id === gid);
        return Array.isArray(grp?.prompts) ? grp.prompts : [];
    };

    const getVisibleItems = () => {
        const kw = searchKeyword.trim().toLowerCase();
        if (!kw) return extracted.presets;
        return extracted.presets.filter(it => (
            it.name.toLowerCase().includes(kw)
            || it.tags.some(t => t.toLowerCase().includes(kw))
            || it.content.toLowerCase().includes(kw)
            || it.fixedPromptEnd.toLowerCase().includes(kw)
            || it.negativePrompt.toLowerCase().includes(kw)
        ));
    };

    const updateFooterSummary = () => {
        const total = extracted.presets.length;
        const checked = [...selectedNames].filter(n => extracted.presets.some(it => it.name === n)).length;
        summaryEl.textContent = total > 0 ? `已选 ${checked} / ${total} 条预设` : '未检测到可导入预设';
        importBtn.disabled = checked === 0;
    };

    const renderList = () => {
        listEl.innerHTML = '';
        const existingPrompts = getTargetExistingPrompts();
        const existingLower = new Set(existingPrompts.flatMap(p => [
            String(p.label || '').trim().toLowerCase(),
            String(p.externalName || '').trim().toLowerCase(),
        ]).filter(Boolean));

        const visible = getVisibleItems();
        if (visible.length === 0) {
            const empty = doc.createElement('div');
            empty.className = 'np-char-list-empty';
            empty.textContent = extracted.presets.length === 0
                ? '当前数据源中未发现 yushe 画风预设，可点击「从 JSON 导入」选择导出文件。'
                : '当前搜索关键词没有匹配的预设。';
            listEl.appendChild(empty);
            updateFooterSummary();
            return;
        }

        visible.forEach((item) => {
            const isSelected = selectedNames.has(item.name);
            const hasConflict = existingLower.has(item.name.toLowerCase());
            const isRawExpanded = expandedRawNames.has(item.name);

            const row = doc.createElement('div');
            row.className = 'np-chatu8-import-item';

            const cachedThumb = previewDataUrls.get(item.name) || '';
            const thumbHtml = cachedThumb
                ? `<img class="np-chatu8-import-thumb" src="${escapeHtml(cachedThumb)}" alt="" />`
                : `<div class="np-chatu8-import-thumb" data-thumb-for="${escapeHtml(item.name)}">${escapeHtml(item.name.slice(0, 1) || '?')}</div>`;

            const tagPills = item.tags.length > 0
                ? item.tags.map(t => `<span class="np-chatu8-mapped-pill">${escapeHtml(t)}</span>`).join('')
                : '';

            row.innerHTML = `
                <input type="checkbox" data-item-check="${escapeHtml(item.name)}" ${isSelected ? 'checked' : ''} style="margin-top:4px;flex:0 0 auto;" />
                ${thumbHtml}
                <div class="np-chatu8-import-main">
                    <div class="np-chatu8-import-head">
                        <strong>${escapeHtml(item.name)}</strong>
                        ${hasConflict ? '<span class="np-bind-badge is-dangling">同名已存在</span>' : '<span class="np-bind-badge">新预设</span>'}
                        ${item.favorite ? '<span class="np-bind-badge">♥ 收藏</span>' : ''}
                        ${item.previewImageId ? '<span class="np-bind-badge">含预览图</span>' : ''}
                        <button type="button" class="btn-secondary" data-act="toggle-raw" style="margin-left:auto;padding:2px 8px;font-size:11px;">${isRawExpanded ? '收起详情' : '展开全文'}</button>
                    </div>
                    ${tagPills ? `<div class="np-chatu8-import-mapped">${tagPills}</div>` : ''}
                    ${item.content ? `<div class="np-chatu8-import-tags"><b>正向前缀:</b> ${escapeHtml(item.content.length > 140 && !isRawExpanded ? `${item.content.slice(0, 140)}…` : item.content)}</div>` : '<div class="np-chatu8-import-tags" style="opacity:0.6;">（无正向前缀）</div>'}
                    ${item.fixedPromptEnd ? `<div class="np-chatu8-import-tags"><b>正向结尾:</b> ${escapeHtml(item.fixedPromptEnd.length > 100 && !isRawExpanded ? `${item.fixedPromptEnd.slice(0, 100)}…` : item.fixedPromptEnd)}</div>` : ''}
                    ${item.negativePrompt ? `<div class="np-chatu8-import-tags"><b>负向词:</b> ${escapeHtml(item.negativePrompt.length > 120 && !isRawExpanded ? `${item.negativePrompt.slice(0, 120)}…` : item.negativePrompt)}</div>` : ''}
                    ${isRawExpanded ? `<pre class="np-chatu8-import-raw">${escapeHtml(JSON.stringify(item, null, 2))}</pre>` : ''}
                </div>
            `;

            row.querySelector('[data-item-check]')?.addEventListener('change', (e) => {
                if (e.target.checked) selectedNames.add(item.name);
                else selectedNames.delete(item.name);
                updateFooterSummary();
            });

            row.querySelector('[data-act="toggle-raw"]')?.addEventListener('click', () => {
                if (expandedRawNames.has(item.name)) expandedRawNames.delete(item.name);
                else expandedRawNames.add(item.name);
                renderList();
            });

            listEl.appendChild(row);

            if (!cachedThumb && item.previewImageId) {
                fetchChatu8PresetPreviewPayload(currentSource, item.previewImageId).then((payload) => {
                    if (!payload?.data || !dialog.isConnected) return;
                    const dataUrl = `data:image/${payload.format || 'jpeg'};base64,${payload.data}`;
                    previewDataUrls.set(item.name, dataUrl);
                    const holder = listEl.querySelector(`[data-thumb-for="${CSS.escape(item.name)}"]`);
                    if (holder) {
                        const img = doc.createElement('img');
                        img.className = 'np-chatu8-import-thumb';
                        img.src = dataUrl;
                        img.alt = '';
                        holder.replaceWith(img);
                    }
                }).catch(() => { /* 忽略缩略图读取失败 */ });
            }
        });

        updateFooterSummary();
    };

    groupSel?.addEventListener('change', (e) => {
        const val = e.target.value;
        if (groupCustom) groupCustom.style.display = val === '__NEW__' ? '' : 'none';
        if (val === '__NEW__') groupCustom?.focus();
        renderList();
    });

    dialog.querySelector('[data-el="search"]')?.addEventListener('input', (e) => {
        searchKeyword = e.target.value || '';
        renderList();
    });

    dialog.querySelector('[data-act="select-all"]')?.addEventListener('click', () => {
        for (const it of getVisibleItems()) selectedNames.add(it.name);
        renderList();
    });

    dialog.querySelector('[data-act="select-none"]')?.addEventListener('click', () => {
        for (const it of getVisibleItems()) selectedNames.delete(it.name);
        renderList();
    });

    dialog.querySelector('[data-act="load-json"]')?.addEventListener('click', () => jsonFileInput?.click());
    jsonFileInput?.addEventListener('change', async () => {
        const file = jsonFileInput.files?.[0];
        jsonFileInput.value = '';
        if (!file) return;
        try {
            const text = await file.text();
            const parsed = JSON.parse(text);
            previewDataUrls.clear();
            currentSource = normalizeJsonPresetSource(parsed);
            sourceLabel = `外部 JSON 文件: ${file.name}`;
            if (sourceDescEl) sourceDescEl.textContent = sourceLabel;
            extracted = extractChatu8Presets(currentSource, localMeta);
            selectedNames = new Set(extracted.presets.map(p => p.name));
            expandedRawNames.clear();
            renderList();
            showToast(doc, `已解析 ${extracted.presets.length} 条智绘姬预设`, 'success');
        } catch (err) {
            showToast(doc, `解析 JSON 失败：${err?.message || err}`, 'error');
        }
    });

    importBtn?.addEventListener('click', async () => {
        const picked = extracted.presets.filter(it => selectedNames.has(it.name));
        if (picked.length === 0) return;

        const rawGroupVal = groupSel ? groupSel.value : '__DEFAULT_AUTO__';
        const customGroupName = rawGroupVal === '__NEW__' ? String(groupCustom?.value || '').trim() : '';
        if (rawGroupVal === '__NEW__' && !customGroupName) {
            showToast(doc, '请输入新预设组名称', 'warning');
            groupCustom?.focus();
            return;
        }

        importBtn.disabled = true;
        importBtn.textContent = '准备目标组…';

        try {
            let targetGroupId = '';
            if (rawGroupVal === '__DEFAULT_AUTO__') {
                const defGrp = await ensureDefaultImagePresetGroup();
                targetGroupId = defGrp?.id || '';
            } else if (rawGroupVal === '__NEW__') {
                const existingSame = getImagePromptGroups().find(g => g.name.toLowerCase() === customGroupName.toLowerCase());
                if (existingSame) {
                    targetGroupId = existingSame.id;
                } else {
                    const newId = createPromptGroupId();
                    mutatePromptLibrary((lib) => {
                        if (!Array.isArray(lib.groups)) lib.groups = [];
                        lib.groups.push({
                            id: newId,
                            name: customGroupName,
                            description: '从智绘姬导入的画风预设组',
                            type: IMAGE_GROUP_TYPE,
                            tagCatalog: [],
                            prompts: [],
                        });
                    });
                    targetGroupId = newId;
                }
            } else {
                targetGroupId = rawGroupVal;
            }

            if (!targetGroupId) {
                throw new Error('未能定位目标生图预设组');
            }

            const conflictMode = conflictSel?.value || 'skip';
            const targetGrpNow = getPromptLibrary().groups?.find(g => g.id === targetGroupId);
            const existingNamesLower = new Set(
                (targetGrpNow?.prompts || []).flatMap(p => [
                    String(p.label || '').trim().toLowerCase(),
                    String(p.externalName || '').trim().toLowerCase(),
                ]).filter(Boolean)
            );

            const shouldCopyPreview = Boolean(importPreviewCb?.checked);
            const previewCandidates = shouldCopyPreview
                ? picked.filter(it => it.previewImageId && !(conflictMode === 'skip' && existingNamesLower.has(it.name.toLowerCase())))
                : [];

            let copiedPreviewCount = 0;
            const uploadedByName = new Map();
            const uploadedAllPaths = [];

            for (let i = 0; i < previewCandidates.length; i++) {
                const item = previewCandidates[i];
                importBtn.textContent = `复制预览图 ${i + 1}/${previewCandidates.length}…`;
                try {
                    const payload = await fetchChatu8PresetPreviewPayload(currentSource, item.previewImageId);
                    if (!payload?.data) continue;
                    const ref = await uploadPresetPreviewToCcore(payload);
                    if (ref?.path) {
                        uploadedByName.set(item.name, ref);
                        uploadedAllPaths.push(ref.path);
                        copiedPreviewCount += 1;
                    }
                } catch (err) {
                    errorLog('[Chatu8PresetImporter] 复制预览图失败，已跳过:', item.name, err);
                }
            }

            importBtn.textContent = '写入提示词库…';
            const enriched = picked.map((item) => {
                const ref = uploadedByName.get(item.name);
                return ref ? { ...item, previewImageRef: ref } : item;
            });

            let importPlan = null;
            mutatePromptLibrary((lib) => {
                const grp = (lib.groups || []).find(g => g.id === targetGroupId && isImagePromptGroup(g));
                if (!grp) return;
                importPlan = planChatu8PresetImport(grp.prompts || [], enriched, {
                    conflictMode,
                    createIdFn: createLibraryPromptId,
                });
                grp.prompts = importPlan.prompts;
                const tagSet = new Set(Array.isArray(grp.tagCatalog) ? grp.tagCatalog : []);
                for (const p of grp.prompts) {
                    if (Array.isArray(p.tags)) {
                        for (const t of p.tags) {
                            if (t) tagSet.add(t);
                        }
                    }
                }
                if (currentSource === chatu8Source && Array.isArray(extracted.tagCatalog)) {
                    for (const t of extracted.tagCatalog) {
                        if (t) tagSet.add(t);
                    }
                }
                grp.tagCatalog = [...tagSet];
            });

            await savePromptLibraryNow();

            const candidateOrphans = [
                ...(importPlan?.droppedPreviewPaths || []),
                ...uploadedAllPaths,
            ];
            if (candidateOrphans.length > 0) {
                await cleanupOrphanPresetPreviews(candidateOrphans, getPromptLibrary()).catch(() => {});
            }

            const previewMsg = copiedPreviewCount > 0 ? `，独立复制预览图 ${copiedPreviewCount} 张` : '';
            const msg = `智绘姬预设导入完成：新增 ${importPlan?.addedCount || 0}，覆盖 ${importPlan?.overwrittenCount || 0}，副本 ${importPlan?.duplicatedCount || 0}，跳过 ${importPlan?.skippedCount || 0}${previewMsg}。`;
            showToast(doc, msg, 'success');
            onSummary?.(msg, false);
            onImported?.(importPlan);
            closeDialog();
        } catch (err) {
            const errMsg = `导入智绘姬预设失败：${err?.message || err}`;
            errorLog('[Chatu8PresetImporter]', err);
            showToast(doc, errMsg, 'error');
            onSummary?.(errMsg, true);
            importBtn.disabled = false;
            importBtn.textContent = '导入所选预设';
        }
    });

    dialog.querySelectorAll('[data-act="close"], [data-act="cancel"]').forEach(btn => {
        btn.addEventListener('click', closeDialog);
    });
    dialog.addEventListener('click', (e) => {
        if (e.target === dialog) closeDialog();
    });

    renderList();
    doc.body.appendChild(dialog);
    dialog.showModal();
}
