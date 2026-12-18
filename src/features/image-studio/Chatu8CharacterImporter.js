// src/features/image-studio/Chatu8CharacterImporter.js
// 工具箱弹窗：从智绘姬（st-chatu8）读取或从 JSON 导入角色预设到角色库（原生 <dialog>.showModal()，零 backdrop-filter）。

import { extension_settings } from '../../../../../../extensions.js';
import { getRequestHeaders } from '../../../../../../../script.js';
import {
    IMAGE_FOLDERS,
    generateImageId,
    uploadImage,
} from '../../shared/imageBridge.js';
import { CHATU8_SETTINGS_KEY } from '../../services/image/presetResolverCore.js';
import { listCharacterGroups } from '../../services/image/imageCharacterModel.js';
import {
    extractChatu8Characters,
    planChatu8CharacterImport,
} from '../../services/image/chatu8CharacterImporterCore.js';
import {
    ready as storeReady,
    getImageCharacterStore,
    getImageCharacterStoreError,
    upsertCharacter,
    saveImageCharacterStoreNow,
} from '../../singleton/imageCharacterStore.js';
import { showToast } from '../../shared/Toast.js';
import { errorLog } from '../../utils/logger.js';

const DEFAULT_IMPORT_GROUP = '智绘姬导入';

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

function openChatu8ConfigDB() {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
            reject(new Error('IndexedDB 不可用'));
            return;
        }
        const req = indexedDB.open('chatu8_config_images', 2);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('打开 IndexedDB 失败'));
    });
}

function idbGet(db, id) {
    return new Promise((resolve, reject) => {
        const tx = db.transaction('config_images', 'readonly');
        const store = tx.objectStore('config_images');
        const req = store.get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
    });
}

async function loadChatu8AvatarBlob(avatarRef) {
    if (!avatarRef) return null;
    if (avatarRef.serverPath) {
        try {
            const pathUrl = avatarRef.serverPath.startsWith('/') ? avatarRef.serverPath : `/${avatarRef.serverPath}`;
            const res = await fetch(pathUrl, { headers: getRequestHeaders() });
            if (res.ok) {
                const blob = await res.blob();
                if (blob && blob.size > 0) return blob;
            }
        } catch {
            // 服务端读取失败则继续回退 IndexedDB
        }
    }
    if (avatarRef.imageId) {
        try {
            const db = await openChatu8ConfigDB();
            const record = await idbGet(db, avatarRef.imageId);
            if (record && record.data) {
                const mime = (record.mimeType && record.mimeType.startsWith('image/')) ? record.mimeType : 'image/png';
                if (record.data instanceof Blob) return record.data;
                if (typeof record.data === 'string' && record.data.startsWith('data:')) {
                    const resp = await fetch(record.data);
                    return await resp.blob();
                }
                return new Blob([record.data], { type: mime });
            }
        } catch {
            // 忽略 IndexedDB 无数据
        }
    }
    return null;
}

function formatFallbackFormat(mime) {
    const lower = String(mime || '').toLowerCase();
    if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpeg';
    if (lower.includes('webp')) return 'webp';
    return 'png';
}

/**
 * 打开从智绘姬导入角色到角色库的预览确认弹窗
 * @param {Document} doc
 * @param {Object} [options]
 * @param {() => void} [options.onImported]
 * @param {(msg: string, isError?: boolean) => void} [options.onSummary]
 */
export async function openChatu8CharacterImporter(doc, { onImported, onSummary } = {}) {
    if (!doc || !doc.body) return;

    await storeReady().catch(() => {});
    if (getImageCharacterStoreError()) {
        showToast(doc, '角色库读取失败，当前处于防误覆盖保护态，无法导入。', 'error');
        return;
    }

    doc.querySelector('dialog.np-chatu8-import-dialog')?.remove();

    const store = getImageCharacterStore();
    const fieldsList = Array.isArray(store.fields) ? store.fields : [];
    const fieldLabelById = new Map(fieldsList.map(f => [f.id, f.label || f.key || f.id]));
    const existingGroups = listCharacterGroups(store.characters);
    const positiveFields = fieldsList.filter(f => f && f.role !== 'negative');
    const existingLowerNames = new Set((store.characters || []).map(c => String(c?.name || '').trim().toLowerCase()).filter(Boolean));

    const chatu8Source = readChatu8FromExtensionSettings();
    let currentSource = chatu8Source;
    let sourceLabel = chatu8Source ? '当前智绘姬配置 (extension_settings["st-chatu8"])' : '未检测到本地智绘姬配置（可点击右上角从 JSON 文件导入）';
    let extracted = extractChatu8Characters(currentSource);
    let selectedKeys = new Set(extracted.items.map(it => it.sourceKey));
    let searchKeyword = '';
    const expandedRawKeys = new Set();
    const thumbBlobUrls = new Map();

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-chatu8-import-dialog';

    const groupOpts = [
        `<option value="${DEFAULT_IMPORT_GROUP}" selected>${DEFAULT_IMPORT_GROUP}</option>`,
        '<option value="__SUGGESTED__">保留原分组（无则归入智绘姬导入）</option>',
        '<option value="">未分组</option>',
        ...existingGroups
            .filter(g => g !== DEFAULT_IMPORT_GROUP)
            .map(g => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`),
        '<option value="__NEW__">+ 新建分组…</option>',
    ].join('');

    const targetFieldOpts = positiveFields.length > 0
        ? positiveFields.map(f => (
            `<option value="${escapeHtml(f.id)}"${f.id === 'body' ? ' selected' : ''}>${escapeHtml(f.label)} (${escapeHtml(f.key)})</option>`
        )).join('')
        : '<option value="body">肤色体型 (body)</option>';

    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>从智绘姬导入角色到角色库</h3>
                <div class="np-field-dialog-sub" data-el="source-desc">${escapeHtml(sourceLabel)}</div>
            </div>
            <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="np-field-dialog-body">
            <div class="np-chatu8-import-controls">
                <div class="form-group form-stacked">
                    <label>导入到分组 / 世界观</label>
                    <select data-opt="group-select">${groupOpts}</select>
                    <input type="text" data-opt="group-custom" placeholder="输入新分组名…" style="display:none;margin-top:4px;" />
                </div>
                <div class="form-group form-stacked">
                    <label>基础特征 (characterTraits 等) 写入字段</label>
                    <select data-opt="target-field">${targetFieldOpts}</select>
                </div>
                <div class="form-group form-stacked">
                    <label>同名角色处理方式</label>
                    <select data-opt="conflict">
                        <option value="skip" selected>跳过已存在同名角色</option>
                        <option value="overwrite">覆盖合并（保留角色 ID 与绑定）</option>
                        <option value="duplicate">自动重命名新建副本 (2)</option>
                    </select>
                </div>
            </div>
            <div class="np-chatu8-import-toolbar">
                <input type="search" class="cc-search-input" data-el="search" placeholder="筛选角色名、别名或 tag…" />
                <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;cursor:pointer;">
                    <input type="checkbox" data-opt="import-avatar" checked />
                    <span>同步导入全部头像</span>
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
                <button type="button" class="btn-primary" data-act="import">导入所选角色</button>
            </div>
        </div>
    `;

    const listEl = dialog.querySelector('[data-el="list"]');
    const summaryEl = dialog.querySelector('[data-el="summary"]');
    const sourceDescEl = dialog.querySelector('[data-el="source-desc"]');
    const importBtn = dialog.querySelector('[data-act="import"]');
    const groupSel = dialog.querySelector('[data-opt="group-select"]');
    const groupCustom = dialog.querySelector('[data-opt="group-custom"]');
    const targetFieldSel = dialog.querySelector('[data-opt="target-field"]');
    const conflictSel = dialog.querySelector('[data-opt="conflict"]');
    const importAvatarCb = dialog.querySelector('[data-opt="import-avatar"]');
    const jsonFileInput = dialog.querySelector('[data-el="json-file"]');

    const cleanupUrls = () => {
        for (const url of thumbBlobUrls.values()) {
            try { URL.revokeObjectURL(url); } catch { /* 忽略 */ }
        }
        thumbBlobUrls.clear();
    };

    const closeDialog = () => {
        cleanupUrls();
        try {
            if (dialog.open) dialog.close();
        } catch { /* 忽略 */ }
        dialog.remove();
    };

    const updateFooterSummary = () => {
        const total = extracted.items.length;
        const checked = [...selectedKeys].filter(k => extracted.items.some(it => it.sourceKey === k)).length;
        summaryEl.textContent = total > 0 ? `已选 ${checked} / ${total} 个角色` : '未检测到可导入角色';
        importBtn.disabled = checked === 0;
    };

    const getVisibleItems = () => {
        const kw = searchKeyword.trim().toLowerCase();
        if (!kw) return extracted.items;
        return extracted.items.filter(it => (
            it.name.toLowerCase().includes(kw)
            || it.aliases.some(a => a.toLowerCase().includes(kw))
            || it.positiveTags.toLowerCase().includes(kw)
            || it.negativeTags.toLowerCase().includes(kw)
            || Object.values(it.structuredFields || {}).some(v => String(v || '').toLowerCase().includes(kw))
        ));
    };

    const renderList = () => {
        listEl.innerHTML = '';
        const targetFid = targetFieldSel?.value || 'body';
        const targetFieldObj = positiveFields.find(f => f && f.id === targetFid);
        const targetFieldDesc = targetFieldObj
            ? `${targetFieldObj.label} (${targetFieldObj.key})`
            : targetFid;
        const visible = getVisibleItems();
        if (visible.length === 0) {
            const empty = doc.createElement('div');
            empty.className = 'np-char-list-empty';
            empty.textContent = extracted.items.length === 0
                ? '当前数据源中未发现 characterPresets 角色记录。可点击「从 JSON 导入」选择智绘姬导出文件。'
                : '当前搜索关键词没有匹配的角色。';
            listEl.appendChild(empty);
            updateFooterSummary();
            return;
        }

        visible.forEach((item) => {
            const isSelected = selectedKeys.has(item.sourceKey);
            const hasConflict = existingLowerNames.has(item.name.trim().toLowerCase());
            const isRawExpanded = expandedRawKeys.has(item.sourceKey);
            const row = doc.createElement('div');
            row.className = 'np-chatu8-import-item';

            const cachedThumb = thumbBlobUrls.get(item.sourceKey) || '';
            const thumbHtml = cachedThumb
                ? `<img class="np-chatu8-import-thumb" src="${escapeHtml(cachedThumb)}" alt="" />`
                : `<div class="np-chatu8-import-thumb" data-thumb-for="${escapeHtml(item.sourceKey)}">${escapeHtml((item.name || '?').slice(0, 1))}</div>`;

            const structEntries = Object.entries(item.structuredFields || {}).filter(([, v]) => String(v || '').trim());
            const avatarCount = Array.isArray(item.avatarRefs) ? item.avatarRefs.length : (item.avatarRef ? 1 : 0);
            const structPreviewHtml = structEntries.length > 0
                ? `<div class="np-chatu8-import-mapped">${structEntries.map(([fid, val]) => {
                    const label = fieldLabelById.get(fid) || fid;
                    const shortVal = String(val).length > 72 ? `${String(val).slice(0, 72)}…` : String(val);
                    return `<span class="np-chatu8-mapped-pill" title="${escapeHtml(`${label} (${fid}): ${val}`)}"><b>${escapeHtml(label)}</b>: ${escapeHtml(shortVal)}</span>`;
                }).join('')}</div>`
                : '';

            row.innerHTML = `
                <input type="checkbox" data-item-check="${escapeHtml(item.sourceKey)}" ${isSelected ? 'checked' : ''} style="margin-top:4px;flex:0 0 auto;" />
                ${thumbHtml}
                <div class="np-chatu8-import-main">
                    <div class="np-chatu8-import-head">
                        <strong>${escapeHtml(item.name)}</strong>
                        ${hasConflict ? '<span class="np-bind-badge is-dangling">同名已存在</span>' : '<span class="np-bind-badge">新角色</span>'}
                        ${item.aliases.length > 0 ? `<span style="font-size:11px;color:var(--text-muted,#6b7280);">别名: ${escapeHtml(item.aliases.join(', '))}</span>` : ''}
                        ${avatarCount > 0 ? `<span class="np-bind-badge">${avatarCount} 张头像</span>` : ''}
                        ${structEntries.length > 0 ? `<span class="np-bind-badge">映射 ${structEntries.length} 个分字段</span>` : ''}
                        <button type="button" class="btn-secondary" data-act="toggle-raw" style="margin-left:auto;padding:2px 8px;font-size:11px;">${isRawExpanded ? '收起原始' : '查看原始'}</button>
                    </div>
                    ${item.positiveTags ? `<div class="np-chatu8-import-tags"><b>基础正向 → ${escapeHtml(targetFieldDesc)}:</b> ${escapeHtml(item.positiveTags)}</div>` : '<div class="np-chatu8-import-tags" style="opacity:0.6;">（无基础正向词）</div>'}
                    ${structPreviewHtml}
                    ${item.negativeTags ? `<div class="np-chatu8-import-tags"><b>负面:</b> ${escapeHtml(item.negativeTags)}</div>` : ''}
                    ${isRawExpanded ? `<pre class="np-chatu8-import-raw">${escapeHtml(JSON.stringify(item.rawEntry, null, 2))}</pre>` : ''}
                </div>
            `;

            row.querySelector('[data-item-check]')?.addEventListener('change', (e) => {
                if (e.target.checked) selectedKeys.add(item.sourceKey);
                else selectedKeys.delete(item.sourceKey);
                updateFooterSummary();
            });

            row.querySelector('[data-act="toggle-raw"]')?.addEventListener('click', () => {
                if (expandedRawKeys.has(item.sourceKey)) expandedRawKeys.delete(item.sourceKey);
                else expandedRawKeys.add(item.sourceKey);
                renderList();
            });

            listEl.appendChild(row);

            if (!cachedThumb && item.avatarRef) {
                loadChatu8AvatarBlob(item.avatarRef).then((blob) => {
                    if (!blob || !dialog.isConnected) return;
                    const url = URL.createObjectURL(blob);
                    thumbBlobUrls.set(item.sourceKey, url);
                    const holder = listEl.querySelector(`[data-thumb-for="${CSS.escape(item.sourceKey)}"]`);
                    if (holder) {
                        const img = doc.createElement('img');
                        img.className = 'np-chatu8-import-thumb';
                        img.src = url;
                        img.alt = '';
                        holder.replaceWith(img);
                    }
                }).catch(() => { /* 忽略缩略图加载失败 */ });
            }
        });

        updateFooterSummary();
    };

    groupSel?.addEventListener('change', (e) => {
        const val = e.target.value;
        if (groupCustom) groupCustom.style.display = val === '__NEW__' ? '' : 'none';
        if (val === '__NEW__') groupCustom?.focus();
    });

    targetFieldSel?.addEventListener('change', renderList);

    dialog.querySelector('[data-el="search"]')?.addEventListener('input', (e) => {
        searchKeyword = e.target.value || '';
        renderList();
    });

    dialog.querySelector('[data-act="select-all"]')?.addEventListener('click', () => {
        for (const it of getVisibleItems()) selectedKeys.add(it.sourceKey);
        renderList();
    });

    dialog.querySelector('[data-act="select-none"]')?.addEventListener('click', () => {
        for (const it of getVisibleItems()) selectedKeys.delete(it.sourceKey);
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
            cleanupUrls();
            currentSource = parsed;
            sourceLabel = `外部 JSON 文件: ${file.name}`;
            if (sourceDescEl) sourceDescEl.textContent = sourceLabel;
            extracted = extractChatu8Characters(currentSource);
            selectedKeys = new Set(extracted.items.map(it => it.sourceKey));
            expandedRawKeys.clear();
            renderList();
            showToast(doc, `已解析 ${extracted.items.length} 个角色条目`, 'success');
        } catch (err) {
            showToast(doc, `解析 JSON 失败：${err?.message || err}`, 'error');
        }
    });

    importBtn?.addEventListener('click', async () => {
        const pickedItems = extracted.items.filter(it => selectedKeys.has(it.sourceKey));
        if (pickedItems.length === 0) return;

        importBtn.disabled = true;
        importBtn.textContent = '导入中…';

        try {
            const avatarGalleryBySourceKey = {};
            const shouldImportAvatar = Boolean(importAvatarCb?.checked);
            let totalImportedAvatars = 0;
            if (shouldImportAvatar) {
                const totalAvatars = pickedItems.reduce((sum, item) => {
                    const refs = Array.isArray(item.avatarRefs) && item.avatarRefs.length > 0
                        ? item.avatarRefs
                        : (item.avatarRef ? [item.avatarRef] : []);
                    return sum + refs.length;
                }, 0);
                let processedAvatars = 0;

                for (const item of pickedItems) {
                    const refs = Array.isArray(item.avatarRefs) && item.avatarRefs.length > 0
                        ? item.avatarRefs
                        : (item.avatarRef ? [item.avatarRef] : []);
                    if (refs.length === 0) continue;

                    const uploadedPaths = [];
                    let activePath = '';
                    const activeIdx = Number.isInteger(item.activeAvatarIndex) ? item.activeAvatarIndex : 0;

                    for (let i = 0; i < refs.length; i++) {
                        processedAvatars += 1;
                        importBtn.textContent = `导入头像 ${processedAvatars}/${totalAvatars}…`;
                        try {
                            const blob = await loadChatu8AvatarBlob(refs[i]);
                            if (!blob) continue;
                            const uploaded = await uploadImage({
                                image: blob,
                                format: formatFallbackFormat(blob.type),
                                imageId: generateImageId('char_avatar'),
                                folder: IMAGE_FOLDERS.images,
                            });
                            if (uploaded?.path) {
                                uploadedPaths.push(uploaded.path);
                                totalImportedAvatars += 1;
                                if (i === activeIdx) activePath = uploaded.path;
                            }
                        } catch (err) {
                            errorLog('[Chatu8CharImporter] 导入头像失败，已跳过:', item.name, err);
                        }
                    }

                    if (uploadedPaths.length > 0) {
                        avatarGalleryBySourceKey[item.sourceKey] = {
                            paths: uploadedPaths,
                            activePath: activePath || uploadedPaths[0],
                        };
                    }
                }
            }

            importBtn.textContent = '写入角色库…';
            const rawGroupSel = groupSel ? groupSel.value : DEFAULT_IMPORT_GROUP;
            const useSuggestedGroup = rawGroupSel === '__SUGGESTED__';
            const resolvedGroup = rawGroupSel === '__NEW__'
                ? String(groupCustom?.value || '').trim()
                : (useSuggestedGroup ? DEFAULT_IMPORT_GROUP : rawGroupSel);

            const plan = planChatu8CharacterImport(pickedItems, getImageCharacterStore().characters, {
                conflictMode: conflictSel?.value || 'skip',
                targetFieldId: targetFieldSel?.value || 'body',
                group: resolvedGroup,
                useSuggestedGroup,
                importOutfit: false,
                importNegative: true,
                avatarGalleryBySourceKey,
            });

            for (const ch of plan.toUpsert) {
                upsertCharacter(ch);
            }
            if (plan.toUpsert.length > 0) {
                await saveImageCharacterStoreNow();
            }

            const avatarMsg = totalImportedAvatars > 0 ? `，导入头像 ${totalImportedAvatars} 张` : '';
            const msg = `智绘姬角色导入完成：新增 ${plan.createdCount}，覆盖 ${plan.updatedCount}，跳过 ${plan.skippedCount}${avatarMsg}。`;
            showToast(doc, msg, 'success');
            onSummary?.(msg, false);
            onImported?.(plan);
            closeDialog();
        } catch (err) {
            const errMsg = `导入智绘姬角色失败：${err?.message || err}`;
            errorLog('[Chatu8CharImporter]', err);
            showToast(doc, errMsg, 'error');
            onSummary?.(errMsg, true);
            importBtn.disabled = false;
            importBtn.textContent = '导入所选角色';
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
