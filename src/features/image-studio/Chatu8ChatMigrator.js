// src/features/image-studio/Chatu8ChatMigrator.js
// 工具箱弹窗：将当前聊天正文内的智绘姬图片（<image>...</image> + jiuguanStorage）
// 手动迁移并独立复制到本插件楼层配图（ccore_images + chat[mesId].ccore.generators.images）。

import { extension_settings } from '../../../../../../extensions.js';
import configManager from '../../singleton/configManager.js';
import { CHATU8_SETTINGS_KEY } from '../../services/image/presetResolverCore.js';
import {
    IMAGE_FOLDERS,
    generateImageId,
    uploadImage,
    fetchImageBlob,
} from '../../shared/imageBridge.js';
import {
    getActiveImagePlan,
    saveImagePlan,
} from '../../services/image/imagePlanStore.js';
import {
    stripChatu8TagsFromBody,
    planChatChatu8Migration,
    buildMigratedImagePlan,
} from '../../services/image/chatu8ChatMigratorCore.js';
import { renderInlineImagesForMessage } from '../../core/context-ui/inlineImageRenderer.js';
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

function getStContextSafe() {
    try {
        return globalThis.SillyTavern?.getContext?.() || null;
    } catch {
        return null;
    }
}

function readChatu8ConfigSafe() {
    try {
        return extension_settings?.[CHATU8_SETTINGS_KEY] || null;
    } catch {
        return null;
    }
}

function readIdbImageBlob(uuid) {
    return new Promise((resolve) => {
        if (!uuid || typeof indexedDB === 'undefined') return resolve(null);
        try {
            const req = indexedDB.open('chatu8_config_images', 2);
            req.onupgradeneeded = () => {};
            req.onsuccess = () => {
                try {
                    const db = req.result;
                    if (!db || !db.objectStoreNames.contains('config_images')) {
                        db?.close();
                        return resolve(null);
                    }
                    const getReq = db.transaction('config_images', 'readonly').objectStore('config_images').get(uuid);
                    getReq.onsuccess = async () => {
                        const rec = getReq.result;
                        db.close();
                        if (!rec || !rec.data) return resolve(null);
                        try {
                            if (rec.data instanceof Blob) return resolve(rec.data);
                            if (typeof rec.data === 'string' && rec.data.startsWith('data:')) {
                                const resp = await fetch(rec.data);
                                return resolve(await resp.blob());
                            }
                            const mime = (rec.mimeType && rec.mimeType.startsWith('image/')) ? rec.mimeType : 'image/png';
                            return resolve(new Blob([rec.data], { type: mime }));
                        } catch {
                            resolve(null);
                        }
                    };
                    getReq.onerror = () => { db.close(); resolve(null); };
                } catch {
                    resolve(null);
                }
            };
            req.onerror = () => resolve(null);
            req.onblocked = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

async function loadChatu8ChatImageBlob(im) {
    if (im?.path) {
        try {
            const res = await fetchImageBlob(im.path);
            if (res?.blob && res.blob.size > 0) return res.blob;
        } catch {
            // 回退 IndexedDB
        }
    }
    if (im?.uuid) {
        const blob = await readIdbImageBlob(im.uuid);
        if (blob && blob.size > 0) return blob;
    }
    return null;
}

function inferImageFormat(mime, path = '') {
    const m = String(mime || '').toLowerCase();
    if (m.includes('jpeg') || m.includes('jpg')) return 'jpeg';
    if (m.includes('webp')) return 'webp';
    const lower = String(path || '').toLowerCase();
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'jpeg';
    if (lower.endsWith('.webp')) return 'webp';
    return 'png';
}

/**
 * 打开「迁移当前聊天智绘姬图片」确认弹窗
 * @param {Document} doc
 * @param {Object} [options]
 * @param {(result: Object) => void} [options.onMigrated]
 * @param {(msg: string, isError?: boolean) => void} [options.onSummary]
 */
export async function openChatu8ChatMigrator(doc, { onMigrated, onSummary } = {}) {
    if (!doc || !doc.body) return;

    const ctx = getStContextSafe();
    const chatArr = Array.isArray(ctx?.chat) ? ctx.chat : [];
    const chatu8 = readChatu8ConfigSafe();

    if (chatArr.length === 0) {
        const msg = '当前未打开包含消息的聊天，无法扫描智绘姬图片。';
        showToast(doc, msg, 'warning');
        onSummary?.(msg, true);
        return;
    }

    doc.querySelector('dialog.np-chatu8-chat-migrate-dialog')?.remove();

    const defaultSize = configManager.getImageConfig()?.nai?.defaultSize || '832x1216';
    const planResult = planChatChatu8Migration(chatArr, chatu8 || {}, {
        hasExistingPlanFn: (mesId, outerSwipeId) => Boolean(getActiveImagePlan(mesId, outerSwipeId)),
        defaultSize,
    });

    let selectedMesIds = new Set(planResult.floors.map(f => f.mesId));

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-chatu8-import-dialog np-chatu8-chat-migrate-dialog';

    const chatTitle = ctx?.chatId || ctx?.name2 || '当前聊天';
    const summaryText = planResult.floors.length > 0
        ? `当前聊天「${chatTitle}」命中 ${planResult.summary.matchedFloors} 个楼层、${planResult.summary.totalSlots} 个槽位、${planResult.summary.totalImages} 张图片`
            + (planResult.summary.missingImages > 0 ? `（另有 ${planResult.summary.missingImages} 条未匹配到文件）` : '')
        : `当前聊天「${chatTitle}」未检测到可迁移的智绘姬图片`;

    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>迁移当前聊天智绘姬图片到本插件</h3>
                <div class="np-field-dialog-sub">${escapeHtml(summaryText)}</div>
            </div>
            <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="np-field-dialog-body">
            <div class="np-chatu8-import-controls np-chatu8-preset-controls">
                <div class="form-group form-stacked">
                    <label>若该楼层已有本插件配图</label>
                    <select data-opt="conflict">
                        <option value="skip" selected>跳过已有配图楼层（稳妥默认）</option>
                        <option value="append_version">作为新的配图版本追加</option>
                    </select>
                </div>
                <div class="form-group form-stacked" style="justify-content:flex-end;">
                    <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;">
                        <input type="checkbox" data-opt="strip-tags" />
                        <span>迁移成功后同步清除正文中的 <code>&lt;image&gt;...&lt;/image&gt;</code> 旧标记</span>
                    </label>
                </div>
            </div>
            <div class="np-chatu8-import-toolbar">
                <button type="button" class="btn-secondary" data-act="select-all">全选</button>
                <button type="button" class="btn-secondary" data-act="select-none">全不选</button>
                <span style="font-size:12px;color:var(--text-secondary,#6b7280);">图片将以独立副本上传至 <code>ccore_images</code>，不删除智绘姬原图。</span>
            </div>
            <div class="np-chatu8-import-list" data-el="list"></div>
        </div>
        <div class="np-field-dialog-foot">
            <div class="np-field-dialog-foot-left">
                <span data-el="summary" style="font-size:12px;color:var(--text-secondary,#4b5563);"></span>
            </div>
            <div class="np-field-dialog-foot-right">
                <button type="button" class="btn-secondary" data-act="cancel">取消</button>
                <button type="button" class="btn-primary" data-act="migrate">开始迁移所选楼层</button>
            </div>
        </div>
    `;

    const listEl = dialog.querySelector('[data-el="list"]');
    const footerSummaryEl = dialog.querySelector('[data-el="summary"]');
    const migrateBtn = dialog.querySelector('[data-act="migrate"]');
    const conflictSel = dialog.querySelector('[data-opt="conflict"]');
    const stripTagsCb = dialog.querySelector('[data-opt="strip-tags"]');

    const updateFooter = () => {
        const picked = planResult.floors.filter(f => selectedMesIds.has(f.mesId));
        const imgTotal = picked.reduce((sum, f) => sum + f.imageCount, 0);
        if (footerSummaryEl) {
            footerSummaryEl.textContent = planResult.floors.length > 0
                ? `已选 ${picked.length} / ${planResult.floors.length} 个楼层（共 ${imgTotal} 张图）`
                : '无可迁移楼层';
        }
        if (migrateBtn) migrateBtn.disabled = picked.length === 0;
    };

    const renderList = () => {
        listEl.innerHTML = '';
        if (planResult.floors.length === 0) {
            const empty = doc.createElement('div');
            empty.className = 'np-char-list-empty';
            empty.textContent = '当前聊天未扫描到匹配的智绘姬图片（需正文含 <image> 标签且在 st-chatu8.jiuguanStorage 中存在记录）。';
            listEl.appendChild(empty);
            updateFooter();
            return;
        }

        for (const f of planResult.floors) {
            const checked = selectedMesIds.has(f.mesId);
            const row = doc.createElement('div');
            row.className = 'np-chatu8-import-item';

            const slotsHtml = f.slots.map(s => (
                `<div class="np-chatu8-import-tags"><b>${escapeHtml(s.slotId)}</b> (${s.images.length} 张图): ${escapeHtml(s.promptText.slice(0, 140))}${s.promptText.length > 140 ? '…' : ''}</div>`
            )).join('');

            row.innerHTML = `
                <input type="checkbox" data-mes-check="${f.mesId}" ${checked ? 'checked' : ''} style="margin-top:4px;flex:0 0 auto;" />
                <div class="np-chatu8-import-main">
                    <div class="np-chatu8-import-head">
                        <strong>楼层 #${f.mesId} · ${escapeHtml(f.speaker)}</strong>
                        <span class="np-bind-badge">${f.slots.length} 槽位 / ${f.imageCount} 张图</span>
                        ${f.hasExistingPlan ? '<span class="np-bind-badge is-dangling">已有本插件配图</span>' : '<span class="np-bind-badge is-added">可直接写入</span>'}
                    </div>
                    ${slotsHtml}
                </div>
            `;

            row.querySelector('[data-mes-check]')?.addEventListener('change', (e) => {
                if (e.target.checked) selectedMesIds.add(f.mesId);
                else selectedMesIds.delete(f.mesId);
                updateFooter();
            });
            listEl.appendChild(row);
        }
        updateFooter();
    };

    dialog.querySelector('[data-act="select-all"]')?.addEventListener('click', () => {
        selectedMesIds = new Set(planResult.floors.map(f => f.mesId));
        renderList();
    });
    dialog.querySelector('[data-act="select-none"]')?.addEventListener('click', () => {
        selectedMesIds.clear();
        renderList();
    });

    const closeDialog = () => {
        try { if (dialog.open) dialog.close(); } catch { /* 忽略 */ }
        dialog.remove();
    };

    migrateBtn?.addEventListener('click', async () => {
        const pickedFloors = planResult.floors.filter(f => selectedMesIds.has(f.mesId));
        if (pickedFloors.length === 0) return;

        const conflictMode = conflictSel?.value || 'skip';
        const stripTags = Boolean(stripTagsCb?.checked);
        const startTag = chatu8?.startTag || 'image###';
        const endTag = chatu8?.endTag || '###';

        migrateBtn.disabled = true;
        migrateBtn.textContent = '迁移准备中…';

        let migratedFloors = 0;
        let skippedFloors = 0;
        let copiedImages = 0;
        let failedImages = 0;

        try {
            const totalToCopy = pickedFloors
                .filter(f => !(conflictMode === 'skip' && f.hasExistingPlan))
                .reduce((sum, f) => sum + f.imageCount, 0);
            let processedImages = 0;

            for (const f of pickedFloors) {
                if (conflictMode === 'skip' && f.hasExistingPlan) {
                    skippedFloors += 1;
                    continue;
                }

                const uploadedBySlotIdx = [];
                for (let sIdx = 0; sIdx < f.slots.length; sIdx++) {
                    const slot = f.slots[sIdx];
                    const uploadedImgs = [];
                    for (const im of slot.images) {
                        processedImages += 1;
                        migrateBtn.textContent = `复制图片 ${processedImages}/${Math.max(1, totalToCopy)}…`;
                        try {
                            const blob = await loadChatu8ChatImageBlob(im);
                            if (!blob) {
                                failedImages += 1;
                                continue;
                            }
                            const format = inferImageFormat(blob.type, im.path);
                            const imgId = generateImageId('img');
                            const uploaded = await uploadImage({
                                image: blob,
                                format,
                                imageId: imgId,
                                folder: IMAGE_FOLDERS.images,
                            });
                            if (uploaded?.path) {
                                uploadedImgs.push({
                                    imageId: uploaded.imageId,
                                    path: uploaded.path,
                                    seed: null,
                                    createdAt: im.date || uploaded.createdAt,
                                });
                                copiedImages += 1;
                            } else {
                                failedImages += 1;
                            }
                        } catch (err) {
                            failedImages += 1;
                            errorLog('[Chatu8ChatMigrator] 复制图片失败:', im.path || im.uuid, err);
                        }
                    }
                    uploadedBySlotIdx.push(uploadedImgs);
                }

                const plan = buildMigratedImagePlan(f, uploadedBySlotIdx, { defaultSize });
                if (!plan.slots || plan.slots.length === 0) continue;

                const savedSwipeId = saveImagePlan(f.mesId, f.outerSwipeId, plan, { mode: 'append' });
                if (savedSwipeId >= 0) {
                    migratedFloors += 1;
                    if (stripTags) {
                        const mes = chatArr[f.mesId];
                        if (mes) {
                            if (typeof mes.mes === 'string') {
                                mes.mes = stripChatu8TagsFromBody(mes.mes, { startTag, endTag });
                            }
                            if (Array.isArray(mes.swipes) && typeof mes.swipes[f.outerSwipeId] === 'string') {
                                mes.swipes[f.outerSwipeId] = stripChatu8TagsFromBody(mes.swipes[f.outerSwipeId], { startTag, endTag });
                            }
                        }
                    }
                    try { renderInlineImagesForMessage(f.mesId); } catch { /* 忽略 */ }
                }
            }

            if (migratedFloors > 0) {
                try { await ctx?.saveChatConditional?.(); } catch { /* 忽略 */ }
            }

            const msg = `聊天图片迁移完成：迁入 ${migratedFloors} 个楼层（跳过 ${skippedFloors}），独立复制 ${copiedImages} 张图片`
                + (failedImages > 0 ? `，失败 ${failedImages} 张` : '')
                + (stripTags && migratedFloors > 0 ? '，已同步清理正文旧标签' : '')
                + '。';
            showToast(doc, msg, failedImages > 0 && copiedImages === 0 ? 'warning' : 'success');
            onSummary?.(msg, false);
            onMigrated?.({ migratedFloors, skippedFloors, copiedImages, failedImages });
            closeDialog();
        } catch (err) {
            const errMsg = `迁移聊天图片失败：${err?.message || err}`;
            errorLog('[Chatu8ChatMigrator]', err);
            showToast(doc, errMsg, 'error');
            onSummary?.(errMsg, true);
            migrateBtn.disabled = false;
            migrateBtn.textContent = '开始迁移所选楼层';
        }
    });

    dialog.querySelectorAll('[data-act="close"], [data-act="cancel"]').forEach(b => b.addEventListener('click', closeDialog));
    dialog.addEventListener('click', (e) => { if (e.target === dialog) closeDialog(); });

    renderList();
    doc.body.appendChild(dialog);
    dialog.showModal();
}
