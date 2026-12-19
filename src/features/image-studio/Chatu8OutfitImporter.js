// src/features/image-studio/Chatu8OutfitImporter.js
// 工具箱弹窗：从智绘姬（st-chatu8.outfitPresets）或 JSON 导入服装预设到服装库（原生 <dialog>.showModal()，零 backdrop-filter）。

import { extension_settings } from '../../../../../../extensions.js';
import { getRequestHeaders } from '../../../../../../../script.js';
import {
    IMAGE_FOLDERS,
    generateImageId,
    uploadImage,
} from '../../shared/imageBridge.js';
import { CHATU8_SETTINGS_KEY } from '../../services/image/presetResolverCore.js';
import { OUTFIT_FIELD_IDS, listOutfitGroups } from '../../services/image/imageOutfitModel.js';
import {
    extractChatu8Outfits,
    planChatu8OutfitImport,
    matchOutfitOwnerCharacter,
} from '../../services/image/chatu8OutfitImporterCore.js';
import {
    ready as outfitStoreReady,
    getImageOutfitStore,
    getImageOutfitStoreError,
    upsertOutfit,
    saveImageOutfitStoreNow,
} from '../../singleton/imageOutfitStore.js';
import {
    ready as charStoreReady,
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

async function loadChatu8PhotoBlob(ref) {
    if (!ref) return null;
    if (ref.serverPath) {
        try {
            const pathUrl = ref.serverPath.startsWith('/') ? ref.serverPath : `/${ref.serverPath}`;
            const res = await fetch(pathUrl, { headers: getRequestHeaders() });
            if (res.ok) {
                const blob = await res.blob();
                if (blob && blob.size > 0) return blob;
            }
        } catch {
            // 继续回退 IndexedDB
        }
    }
    if (ref.imageId) {
        try {
            const db = await openChatu8ConfigDB();
            const record = await idbGet(db, ref.imageId);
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
            // 忽略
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

function blobToBase64Data(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const str = String(reader.result || '');
            const idx = str.indexOf(',');
            resolve(idx >= 0 ? str.slice(idx + 1) : str);
        };
        reader.onerror = () => reject(reader.error || new Error('读取图片数据失败'));
        reader.readAsDataURL(blob);
    });
}

/**
 * 打开从智绘姬导入服装预设到服装库的预览确认弹窗
 * @param {Document} doc
 * @param {Object} [options]
 * @param {() => void} [options.onImported]
 * @param {(msg: string, isError?: boolean) => void} [options.onSummary]
 */
export async function openChatu8OutfitImporter(doc, { onImported, onSummary } = {}) {
    if (!doc || !doc.body) return;

    await Promise.all([outfitStoreReady().catch(() => {}), charStoreReady().catch(() => {})]);
    if (getImageOutfitStoreError()) {
        showToast(doc, '服装库读取失败，当前处于防误覆盖保护态，无法导入。', 'error');
        return;
    }

    doc.querySelector('dialog.np-chatu8-outfit-dialog')?.remove();

    const outfitStore = getImageOutfitStore();
    const existingOutfits = Array.isArray(outfitStore.outfits) ? outfitStore.outfits : [];
    const existingGroups = listOutfitGroups(existingOutfits);
    const existingNameSet = new Set(existingOutfits.map(o => String(o?.name || '').trim().toLowerCase()).filter(Boolean));

    let currentSourceLabel = '当前已加载的智绘姬配置（st-chatu8.outfitPresets）';
    let extractedItems = [];
    const selectedKeys = new Set();
    const ownerOverrideBySourceKey = new Map();
    let filterText = '';

    const loadSource = (sourceObj, label) => {
        currentSourceLabel = label;
        const liveChars = readChatu8FromExtensionSettings()?.characterPresets || null;
        const res = extractChatu8Outfits(sourceObj, { fallbackCharacterPresets: liveChars });
        extractedItems = res.items;
        selectedKeys.clear();
        ownerOverrideBySourceKey.clear();
        const existingChars = getImageCharacterStore().characters || [];
        for (const item of extractedItems) {
            selectedKeys.add(item.sourceKey);
            const autoHit = matchOutfitOwnerCharacter(item, existingChars);
            if (autoHit?.character?.id) {
                ownerOverrideBySourceKey.set(item.sourceKey, autoHit.character.id);
            }
        }
    };

    loadSource(readChatu8FromExtensionSettings(), currentSourceLabel);

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-chatu8-import-dialog np-chatu8-outfit-dialog';

    const groupOpts = [
        `<option value="${escapeHtml(DEFAULT_IMPORT_GROUP)}" selected>${escapeHtml(DEFAULT_IMPORT_GROUP)}</option>`,
        ...existingGroups.filter(g => g !== DEFAULT_IMPORT_GROUP).map(g => (
            `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`
        )),
        '<option value="">未分组</option>',
        '<option value="__NEW__">+ 新建分组…</option>',
    ].join('');

    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>从智绘姬导入服装</h3>
                <div class="np-field-dialog-sub">自动映射头饰、上装正/背、下装正/背、配饰与负面词，并独立复制全部预览图至 <code>ccore_images</code>。</div>
            </div>
            <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="np-field-dialog-body">
            <div class="np-chatu8-import-source-bar">
                <div class="np-chatu8-source-label">数据源：<strong data-el="source-label"></strong></div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <input type="file" accept=".json,application/json" data-el="json-file" style="display:none;" />
                    <button type="button" class="btn-secondary" data-act="load-json">导入 JSON 文件</button>
                    <button type="button" class="btn-secondary" data-act="reload-live">重新读取智绘姬</button>
                </div>
            </div>

            <div class="np-chatu8-import-controls">
                <div class="form-group form-stacked">
                    <label>目标分组</label>
                    <select data-opt="group-select">${groupOpts}</select>
                    <input type="text" data-opt="group-custom" placeholder="输入新分组名…" style="display:none;margin-top:4px;" />
                </div>
                <div class="form-group form-stacked">
                    <label>同名冲突处理</label>
                    <select data-opt="conflict-mode">
                        <option value="skip" selected>跳过同名服装（安全默认）</option>
                        <option value="overwrite">覆盖合并同名服装字段</option>
                        <option value="duplicate">创建带序号副本</option>
                    </select>
                </div>
            </div>

            <div class="np-chatu8-import-checks">
                <label><input type="checkbox" data-opt="copy-photos" checked /> 复制预览图（多图全量导入到 ccore_images）</label>
                <label><input type="checkbox" data-opt="link-owner" checked /> 若线索匹配角色库（含智绘姬英文→中文反查），自动加入角色关联服装</label>
                <label><input type="checkbox" data-opt="use-suggested-group" /> 优先使用原数据里的分类/分组名（若有则替代上方目标分组）</label>
            </div>

            <div class="np-chatu8-import-list-head">
                <span data-el="count-label"></span>
                <div style="display:flex;gap:6px;align-items:center;">
                    <input type="text" class="np-char-field-input" data-el="filter" placeholder="筛选服装名…" style="width:160px;" />
                    <button type="button" class="btn-secondary" data-act="sel-all" style="padding:3px 8px;font-size:12px;">全选</button>
                    <button type="button" class="btn-secondary" data-act="sel-none" style="padding:3px 8px;font-size:12px;">清空</button>
                </div>
            </div>
            <div class="np-chatu8-import-list" data-el="list"></div>
        </div>
        <div class="np-field-dialog-foot">
            <div class="np-field-dialog-foot-left">
                <span data-el="progress" style="font-size:12px;color:var(--text-secondary,#4b5563);"></span>
            </div>
            <div class="np-field-dialog-foot-right">
                <button type="button" class="btn-secondary" data-act="cancel">取消</button>
                <button type="button" class="btn-primary" data-act="confirm">确认导入</button>
            </div>
        </div>
    `;

    const sourceLabelEl = dialog.querySelector('[data-el="source-label"]');
    const countLabelEl = dialog.querySelector('[data-el="count-label"]');
    const listEl = dialog.querySelector('[data-el="list"]');
    const progressEl = dialog.querySelector('[data-el="progress"]');
    const confirmBtn = dialog.querySelector('[data-act="confirm"]');
    const groupSel = dialog.querySelector('[data-opt="group-select"]');
    const groupCustom = dialog.querySelector('[data-opt="group-custom"]');
    const conflictSel = dialog.querySelector('[data-opt="conflict-mode"]');
    const copyPhotosCb = dialog.querySelector('[data-opt="copy-photos"]');
    const linkOwnerCb = dialog.querySelector('[data-opt="link-owner"]');
    const useSugGroupCb = dialog.querySelector('[data-opt="use-suggested-group"]');
    const jsonFileInput = dialog.querySelector('[data-el="json-file"]');

    const renderList = () => {
        if (sourceLabelEl) sourceLabelEl.textContent = currentSourceLabel;
        const kw = filterText.trim().toLowerCase();
        const visible = extractedItems.filter(it => (
            !kw
            || it.name.toLowerCase().includes(kw)
            || it.aliases.some(a => a.toLowerCase().includes(kw))
            || String(it.ownerHint || '').toLowerCase().includes(kw)
        ));

        if (countLabelEl) {
            countLabelEl.textContent = `共发现 ${extractedItems.length} 套服装，已选 ${selectedKeys.size} 套`;
        }
        if (confirmBtn) {
            confirmBtn.disabled = selectedKeys.size === 0;
        }
        if (!listEl) return;

        if (extractedItems.length === 0) {
            listEl.innerHTML = '<div class="np-char-list-empty">未在当前智绘姬配置中检测到 outfitPresets 服装预设。可点击上方「导入 JSON 文件」手动选择导出备份。</div>';
            return;
        }
        if (visible.length === 0) {
            listEl.innerHTML = '<div class="np-char-list-empty">无匹配筛选关键词的服装。</div>';
            return;
        }

        const fieldLabelMap = {
            canon: '原作/同人',
            headwear: '头饰',
            upper: '上装',
            back_upper: '上装(背)',
            lower: '下装',
            back_lower: '下装(背)',
            accessories: '配饰',
            uc: '负面',
        };

        const existingChars = getImageCharacterStore().characters || [];
        listEl.innerHTML = visible.map((it) => {
            const checked = selectedKeys.has(it.sourceKey);
            const exists = existingNameSet.has(it.name.toLowerCase());
            const filledLabels = OUTFIT_FIELD_IDS.filter(fid => Boolean(it.fields?.[fid])).map(fid => fieldLabelMap[fid] || fid);
            const summaryTags = [
                it.fields?.canon,
                it.fields?.upper,
                it.fields?.lower,
                it.fields?.headwear,
                it.fields?.accessories,
            ].filter(Boolean).join(', ');
            const photoCnt = it.previewRefs?.length || 0;
            const ownerMatch = matchOutfitOwnerCharacter(it, existingChars);
            const chosenOwnerId = ownerOverrideBySourceKey.has(it.sourceKey)
                ? ownerOverrideBySourceKey.get(it.sourceKey)
                : (ownerMatch?.character?.id || '');
            const ownerBadgeHtml = ownerMatch
                ? `<span class="np-bind-badge" title="${escapeHtml(ownerMatch.viaLookup ? `通过原线索「${it.ownerHint}」反查「${ownerMatch.matchedBy}」命中` : `精确匹配「${ownerMatch.matchedBy}」`)}">自动命中: ${escapeHtml(ownerMatch.character.name)}</span>`
                : (it.ownerHint ? `<span class="np-bind-badge is-dangling" title="当前角色库中未自动匹配，可在右侧手动指定">线索: ${escapeHtml(it.ownerHint)}</span>` : '');
            const ownerSelectOpts = [
                `<option value=""${!chosenOwnerId ? ' selected' : ''}>不关联角色</option>`,
                ...existingChars.map(c => `<option value="${escapeHtml(c.id)}"${chosenOwnerId === c.id ? ' selected' : ''}>${escapeHtml(c.group ? `[${c.group}] ` : '')}${escapeHtml(c.name)}</option>`),
            ].join('');
            return `
                <div class="np-chatu8-import-item" data-key="${escapeHtml(it.sourceKey)}" style="align-items:flex-start;">
                    <input type="checkbox" data-el="row-cb" ${checked ? 'checked' : ''} style="margin-top:4px;cursor:pointer;" />
                    <div class="np-chatu8-import-main" style="flex:1;min-width:0;">
                        <div class="np-chatu8-import-head">
                            <strong>${escapeHtml(it.name)}</strong>
                            ${exists ? '<span class="np-bind-badge is-dangling">同名已存在</span>' : '<span class="np-bind-badge">新服装</span>'}
                            ${photoCnt > 0 ? `<span class="np-bind-badge">${photoCnt} 图</span>` : ''}
                            ${ownerBadgeHtml}
                        </div>
                        <div class="np-chatu8-import-tags">${filledLabels.length > 0 ? `已识别字段：${escapeHtml(filledLabels.join(' / '))}` : '（无有效字段词）'}</div>
                        ${summaryTags ? `<div class="np-chatu8-import-tags" style="opacity:0.75;">${escapeHtml(summaryTags.slice(0, 140))}${summaryTags.length > 140 ? '…' : ''}</div>` : ''}
                    </div>
                    <select data-el="owner-sel" title="导入后关联到指定角色" style="font-size:11px;max-width:150px;min-width:100px;flex-shrink:0;">${ownerSelectOpts}</select>
                </div>
            `;
        }).join('');

        listEl.querySelectorAll('.np-chatu8-import-item').forEach((row) => {
            const key = row.getAttribute('data-key');
            const cb = row.querySelector('[data-el="row-cb"]');
            const ownerSel = row.querySelector('[data-el="owner-sel"]');
            cb?.addEventListener('change', () => {
                if (cb.checked) selectedKeys.add(key);
                else selectedKeys.delete(key);
                if (countLabelEl) countLabelEl.textContent = `共发现 ${extractedItems.length} 套服装，已选 ${selectedKeys.size} 套`;
                if (confirmBtn) confirmBtn.disabled = selectedKeys.size === 0;
            });
            ownerSel?.addEventListener('change', () => {
                ownerOverrideBySourceKey.set(key, String(ownerSel.value || '').trim());
            });
        });
    };

    groupSel?.addEventListener('change', () => {
        const isNew = groupSel.value === '__NEW__';
        if (groupCustom) groupCustom.style.display = isNew ? '' : 'none';
        if (isNew) groupCustom?.focus();
    });
    dialog.querySelector('[data-el="filter"]')?.addEventListener('input', (e) => {
        filterText = e.target.value;
        renderList();
    });
    dialog.querySelector('[data-act="sel-all"]')?.addEventListener('click', () => {
        extractedItems.forEach(it => selectedKeys.add(it.sourceKey));
        renderList();
    });
    dialog.querySelector('[data-act="sel-none"]')?.addEventListener('click', () => {
        selectedKeys.clear();
        renderList();
    });
    dialog.querySelector('[data-act="reload-live"]')?.addEventListener('click', () => {
        loadSource(readChatu8FromExtensionSettings(), '当前已加载的智绘姬配置（st-chatu8.outfitPresets）');
        renderList();
    });
    dialog.querySelector('[data-act="load-json"]')?.addEventListener('click', () => jsonFileInput?.click());
    jsonFileInput?.addEventListener('change', async () => {
        const file = jsonFileInput.files?.[0];
        jsonFileInput.value = '';
        if (!file) return;
        try {
            const parsed = JSON.parse(await file.text());
            loadSource(parsed, `JSON 文件：${file.name}`);
            renderList();
        } catch (err) {
            showToast(doc, `解析 JSON 失败：${err?.message || err}`, 'error');
        }
    });

    const close = () => {
        try { if (dialog.open) dialog.close(); } catch { /* 忽略 */ }
        dialog.remove();
    };

    confirmBtn?.addEventListener('click', async () => {
        const selected = extractedItems.filter(it => selectedKeys.has(it.sourceKey));
        if (selected.length === 0) return;

        confirmBtn.disabled = true;
        const copyPhotos = Boolean(copyPhotosCb?.checked);
        const linkOwner = Boolean(linkOwnerCb?.checked);
        const previewGalleryBySourceKey = {};
        let copiedPhotos = 0;

        try {
            if (copyPhotos) {
                for (let i = 0; i < selected.length; i++) {
                    const item = selected[i];
                    const refs = Array.isArray(item.previewRefs) ? item.previewRefs : [];
                    if (refs.length === 0) continue;
                    const paths = [];
                    let activePath = '';
                    for (let j = 0; j < refs.length; j++) {
                        if (progressEl) {
                            progressEl.textContent = `正在复制预览图 ${i + 1}/${selected.length}（第 ${j + 1}/${refs.length} 张）：${item.name}`;
                        }
                        const blob = await loadChatu8PhotoBlob(refs[j]);
                        if (!blob) continue;
                        const b64 = await blobToBase64Data(blob);
                        const fmt = formatFallbackFormat(blob.type);
                        const uploaded = await uploadImage({
                            image: b64,
                            format: fmt,
                            imageId: generateImageId('outfit_preview'),
                            folder: IMAGE_FOLDERS.images,
                        });
                        if (uploaded?.path) {
                            paths.push(uploaded.path);
                            copiedPhotos += 1;
                            if (j === item.activePreviewIndex || !activePath) {
                                activePath = uploaded.path;
                            }
                        }
                    }
                    if (paths.length > 0) {
                        previewGalleryBySourceKey[item.sourceKey] = { paths, activePath };
                    }
                }
            }

            const chosenGroup = groupSel?.value === '__NEW__'
                ? String(groupCustom?.value || '').trim()
                : String(groupSel?.value || '');

            const plan = planChatu8OutfitImport(selected, getImageOutfitStore().outfits, {
                conflictMode: conflictSel?.value || 'skip',
                group: chosenGroup,
                useSuggestedGroup: Boolean(useSugGroupCb?.checked),
                previewGalleryBySourceKey,
            });

            for (const o of plan.toUpsert) {
                upsertOutfit(o);
            }
            if (plan.toUpsert.length > 0) {
                await saveImageOutfitStoreNow();
            }

            let linkedCount = 0;
            if (linkOwner && !getImageCharacterStoreError()) {
                const charStore = getImageCharacterStore();
                const charById = new Map((charStore.characters || []).map(c => [c.id, c]));
                const updatedChars = new Map();
                const itemByKey = new Map(selected.map(it => [it.sourceKey, it]));
                for (const r of plan.results) {
                    if (!r.outfitId) continue;
                    let hitChar = null;
                    if (ownerOverrideBySourceKey.has(r.sourceKey)) {
                        const chosenId = ownerOverrideBySourceKey.get(r.sourceKey);
                        hitChar = chosenId ? (charById.get(chosenId) || null) : null;
                    } else {
                        const srcItem = itemByKey.get(r.sourceKey) || { ownerHint: r.ownerHint };
                        hitChar = matchOutfitOwnerCharacter(srcItem, charStore.characters)?.character || null;
                    }
                    if (!hitChar) continue;
                    const base = updatedChars.get(hitChar.id) || hitChar;
                    const ids = Array.isArray(base.outfitIds) ? [...base.outfitIds] : [];
                    if (!ids.includes(r.outfitId)) {
                        ids.push(r.outfitId);
                        updatedChars.set(hitChar.id, { ...base, outfitIds: ids });
                        linkedCount += 1;
                    }
                }
                if (updatedChars.size > 0) {
                    for (const ch of updatedChars.values()) {
                        upsertCharacter(ch);
                    }
                    await saveImageCharacterStoreNow();
                }
            }

            const summary = `智绘姬服装导入完成：新增 ${plan.createdCount} 套、更新 ${plan.updatedCount} 套、跳过 ${plan.skippedCount} 套`
                + (copiedPhotos > 0 ? `，复制预览图 ${copiedPhotos} 张` : '')
                + (linkedCount > 0 ? `，自动关联角色 ${linkedCount} 次` : '');
            showToast(doc, summary, 'success');
            onSummary?.(summary, false);
            onImported?.();
            close();
        } catch (err) {
            errorLog('[Chatu8OutfitImporter]', err);
            const msg = `导入失败：${err?.message || err}`;
            showToast(doc, msg, 'error');
            onSummary?.(msg, true);
            confirmBtn.disabled = false;
            if (progressEl) progressEl.textContent = msg;
        }
    });

    dialog.querySelectorAll('[data-act="close"], [data-act="cancel"]').forEach(b => b.addEventListener('click', close));
    dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });

    renderList();
    doc.body.appendChild(dialog);
    dialog.showModal();
}
