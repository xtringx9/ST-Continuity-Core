// src/features/image-studio/Chatu8RemainingArchiver.js
// 工具箱弹窗：将智绘姬（st-chatu8）中尚未存在于本插件 ccore_images/ 的剩余图片批量转移至「归档图片」，
// 自动按内容指纹去重、保留原提示词与日期，并可选在转移成功后删除智绘姬原图以节省空间。
// 原生 <dialog>.showModal()，零 backdrop-filter。

import { extension_settings } from '../../../../../../extensions.js';
import { saveSettings, getRequestHeaders } from '../../../../../../../script.js';
import { CHATU8_SETTINGS_KEY } from '../../services/image/presetResolverCore.js';
import {
    IMAGE_FOLDERS,
    generateImageId,
    listImages,
    fetchImageBlob,
    uploadImage,
    deleteImage,
    toFetchUrl,
} from '../../shared/imageBridge.js';
import {
    ready as imageIndexReady,
    getImageIndex,
    recordArchivedImage,
    registerImageContentHash,
    saveImageIndexNow,
} from '../../singleton/imageIndexStore.js';
import {
    isInsideCcoreImages,
    formatByteSize,
    getActiveHashMode,
    computeBlobFingerprint,
    filterValidCcoreHashMap,
    extractChatu8ImageCandidates,
    removeChatu8CandidateFromConfig,
} from '../../services/image/chatu8DedupCore.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';
import { errorLog } from '../../utils/logger.js';

const STEGO_FOLDER = 'chatu8List';
const STEGO_FILENAME = '图片缓存列表';
const HASH_CONCURRENCY = 6;

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function readChatu8ConfigSafe() {
    try {
        return extension_settings?.[CHATU8_SETTINGS_KEY] || null;
    } catch {
        return null;
    }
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

function formatDateShort(ts) {
    const n = Number(ts) || 0;
    if (n <= 0) return '';
    try {
        const d = new Date(n);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    } catch {
        return '';
    }
}

function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

async function fetchCandidateBlob(rawPath) {
    try {
        const res = await fetchImageBlob(rawPath);
        if (res?.blob && res.blob.size > 0) return res.blob;
    } catch {
        // 回退直接 fetch（兼容 jiuguanStorage 中已 URL 编码的路径）
    }
    const resp = await fetch(rawPath, { headers: getRequestHeaders(), cache: 'no-store' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const blob = await resp.blob();
    return blob && blob.size > 0 ? blob : null;
}

function deleteIndexedDbImage(id) {
    return new Promise((resolve) => {
        if (!id || typeof indexedDB === 'undefined') return resolve();
        try {
            const req = indexedDB.open('chatu8_config_images', 2);
            req.onsuccess = () => {
                try {
                    const db = req.result;
                    if (!db || !db.objectStoreNames.contains('config_images')) {
                        db?.close();
                        return resolve();
                    }
                    const tx = db.transaction('config_images', 'readwrite');
                    tx.objectStore('config_images').delete(id);
                    tx.oncomplete = () => { db.close(); resolve(); };
                    tx.onerror = () => { db.close(); resolve(); };
                } catch {
                    resolve();
                }
            };
            req.onerror = () => resolve();
            req.onblocked = () => resolve();
        } catch {
            resolve();
        }
    });
}

async function rebuildStegoSafe(chatu8Cfg) {
    if (!chatu8Cfg || typeof chatu8Cfg !== 'object') return false;
    try {
        const json = JSON.stringify(chatu8Cfg.jiuguanStorage || {});
        const bytes = new TextEncoder().encode(json);
        const b64 = bytesToBase64(bytes);
        await fetch('/api/images/delete', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ path: `user/images/${STEGO_FOLDER}/${STEGO_FILENAME}.png` }),
        }).catch(() => {});
        const res = await fetch('/api/images/upload', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                image: b64,
                format: 'png',
                ch_name: STEGO_FOLDER,
                filename: STEGO_FILENAME,
            }),
        });
        if (!res.ok) {
            errorLog('[Chatu8Archiver] stego 备份重编码失败:', res.status);
            return false;
        }
        return true;
    } catch (err) {
        errorLog('[Chatu8Archiver] stego 备份重编码异常:', err);
        return false;
    }
}

async function runPool(items, concurrency, worker, isCancelled) {
    let idx = 0;
    const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (idx < items.length) {
            if (isCancelled?.()) return;
            const current = idx++;
            await worker(items[current], current);
        }
    });
    await Promise.all(runners);
}

/**
 * 打开「转移智绘姬剩余图片到归档」弹窗
 * @param {Document} doc
 * @param {{ onArchived?: () => void, onSummary?: (msg: string, isErr?: boolean) => void }} [options]
 */
export function openChatu8RemainingArchiver(doc, { onArchived, onSummary } = {}) {
    if (!doc || !doc.body) return;
    doc.querySelector('dialog.np-chatu8-archive-dialog')?.remove();

    const chatu8Cfg = readChatu8ConfigSafe();
    let remaining = [];
    const selectedIds = new Set();
    let kindFilter = 'all';
    let keyword = '';
    let scanning = false;
    let transferring = false;
    let cancelScan = false;

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-chatu8-import-dialog np-chatu8-archive-dialog';
    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>转移智绘姬剩余图片到归档</h3>
                <div class="np-field-dialog-sub">自动跳过本插件 <code>ccore_images/</code> 已存在的重复图，将剩余图片复制到「归档图片」分类并保留原提示词与日期。</div>
            </div>
            <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="np-field-dialog-body">
            <div class="np-chatu8-import-controls" style="display:flex;align-items:center;gap:10px 14px;flex-wrap:wrap;">
                <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;">
                    <input type="checkbox" data-opt="chat" checked />
                    <span>智绘姬文内生图 (jiuguanStorage)</span>
                </label>
                <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;">
                    <input type="checkbox" data-opt="config" checked />
                    <span>智绘姬预设图 (角色 / 服装 / 画风)</span>
                </label>
                <button type="button" class="btn-primary" data-act="scan" style="margin-left:auto;">扫描剩余未迁移图</button>
                <label style="flex-basis:100%;display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;color:var(--danger-color,#dc2626);">
                    <input type="checkbox" data-opt="delete-origin" />
                    <span>转移成功后同时删除智绘姬原图（节省磁盘空间）</span>
                </label>
            </div>
            <div data-el="status" style="font-size:12px;color:var(--text-secondary,#4b5563);min-height:18px;">
                ${chatu8Cfg ? '点击「扫描剩余未迁移图」查看智绘姬中尚未转入的图片。' : '未检测到本地智绘姬配置 (extension_settings["st-chatu8"])。'}
            </div>
            <div class="np-chatu8-import-toolbar" data-el="toolbar" style="display:none;align-items:center;gap:6px;flex-wrap:wrap;">
                <input type="search" class="np-input" data-el="search" placeholder="筛选路径 / 名称 / 提示词…" style="flex:1 1 160px;min-width:120px;height:28px;" />
                <button type="button" class="btn-secondary" data-act="sel-all">全选</button>
                <button type="button" class="btn-secondary" data-act="sel-none">取消全选</button>
                <button type="button" class="btn-secondary" data-kind="all">全部</button>
                <button type="button" class="btn-secondary" data-kind="chat">仅文内</button>
                <button type="button" class="btn-secondary" data-kind="config">仅预设</button>
            </div>
            <div class="np-chatu8-import-list" data-el="list">
                <div class="np-char-list-empty">尚未开始扫描</div>
            </div>
        </div>
        <div class="np-field-dialog-foot">
            <div class="np-field-dialog-foot-left">
                <span data-el="summary" style="font-size:12px;color:var(--text-secondary,#4b5563);">已选 0 张</span>
            </div>
            <div class="np-field-dialog-foot-right">
                <button type="button" class="btn-secondary" data-act="close">关闭</button>
                <button type="button" class="btn-primary" data-act="transfer" disabled>转移已选图片到归档</button>
            </div>
        </div>
    `;

    const chatOptCb = dialog.querySelector('[data-opt="chat"]');
    const configOptCb = dialog.querySelector('[data-opt="config"]');
    const deleteOriginCb = dialog.querySelector('[data-opt="delete-origin"]');
    const scanBtn = dialog.querySelector('[data-act="scan"]');
    const statusEl = dialog.querySelector('[data-el="status"]');
    const toolbarEl = dialog.querySelector('[data-el="toolbar"]');
    const searchEl = dialog.querySelector('[data-el="search"]');
    const listEl = dialog.querySelector('[data-el="list"]');
    const summaryEl = dialog.querySelector('[data-el="summary"]');
    const transferBtn = dialog.querySelector('[data-act="transfer"]');

    if (!chatu8Cfg && scanBtn) scanBtn.disabled = true;

    const getVisibleItems = () => {
        const kw = keyword.trim().toLowerCase();
        return remaining.filter((m) => {
            if (kindFilter !== 'all' && m.candidate.kind !== kindFilter) return false;
            if (!kw) return true;
            const hay = [
                m.candidate.path,
                m.candidate.prompt || m.candidate.promptPreview || '',
                m.candidate.yushe || '',
                ...(m.candidate.refLabels || []),
            ].join(' ').toLowerCase();
            return hay.includes(kw);
        });
    };

    const updateSummary = () => {
        const picked = remaining.filter(m => selectedIds.has(m.candidate.id));
        const totalBytes = picked.reduce((sum, m) => sum + (Number(m.sizeBytes) || 0), 0);
        if (summaryEl) {
            summaryEl.textContent = `已选 ${picked.length} / ${remaining.length} 张（约 ${formatByteSize(totalBytes)}）`;
        }
        if (transferBtn) {
            transferBtn.disabled = scanning || transferring || picked.length === 0;
        }
    };

    const renderList = () => {
        if (!listEl) return;
        const visible = getVisibleItems();
        if (toolbarEl) toolbarEl.style.display = remaining.length > 0 ? 'flex' : 'none';
        dialog.querySelectorAll('[data-kind]').forEach((btn) => {
            btn.classList.toggle('btn-primary', btn.getAttribute('data-kind') === kindFilter);
            btn.classList.toggle('btn-secondary', btn.getAttribute('data-kind') !== kindFilter);
        });

        if (remaining.length === 0) {
            listEl.innerHTML = '<div class="np-char-list-empty">没有尚未转移的智绘姬图片</div>';
            updateSummary();
            return;
        }
        if (visible.length === 0) {
            listEl.innerHTML = '<div class="np-char-list-empty">当前筛选条件下无匹配项</div>';
            updateSummary();
            return;
        }

        const frag = doc.createDocumentFragment();
        for (const item of visible) {
            const { candidate: cand, sizeBytes, extraDuplicateCandidates } = item;
            const row = doc.createElement('label');
            row.className = 'np-chatu8-import-item';
            row.style.cursor = 'pointer';

            const cb = doc.createElement('input');
            cb.type = 'checkbox';
            cb.checked = selectedIds.has(cand.id);
            cb.style.marginTop = '4px';
            cb.addEventListener('change', () => {
                if (cb.checked) selectedIds.add(cand.id);
                else selectedIds.delete(cand.id);
                updateSummary();
            });

            const badgeKind = cand.kind === 'chat' ? '文内图' : '预设图';
            const titleText = cand.kind === 'chat'
                ? (cand.promptPreview || '(无提示词摘要)')
                : ((cand.refLabels && cand.refLabels.length > 0) ? cand.refLabels.join('、') : `配置图 ${cand.configId}`);
            const dateStr = formatDateShort(cand.date);
            const dupNote = extraDuplicateCandidates?.length
                ? `<span class="np-bind-badge">+${extraDuplicateCandidates.length} 同图副本</span>`
                : '';

            const thumb = doc.createElement('img');
            thumb.className = 'np-chatu8-import-thumb';
            thumb.loading = 'lazy';
            thumb.alt = '';
            thumb.src = toFetchUrl(cand.path);

            const main = doc.createElement('div');
            main.className = 'np-chatu8-import-main';
            main.innerHTML = `
                <div class="np-chatu8-import-head">
                    <span class="np-bind-badge">${badgeKind}</span>
                    <span class="np-bind-badge">${escapeHtml(formatByteSize(sizeBytes))}</span>
                    ${dateStr ? `<span class="np-bind-badge">${escapeHtml(dateStr)}</span>` : ''}
                    ${dupNote}
                    <strong style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(titleText)}</strong>
                </div>
                <div class="np-chatu8-import-tags">${escapeHtml(cand.path)}</div>
            `;

            row.append(cb, thumb, main);
            frag.appendChild(row);
        }
        listEl.innerHTML = '';
        listEl.appendChild(frag);
        updateSummary();
    };

    const setBusyUi = (busyScan, busyTransfer) => {
        scanning = busyScan;
        transferring = busyTransfer;
        if (chatOptCb) chatOptCb.disabled = busyScan || busyTransfer;
        if (configOptCb) configOptCb.disabled = busyScan || busyTransfer;
        if (deleteOriginCb) deleteOriginCb.disabled = busyScan || busyTransfer;
        if (scanBtn) {
            scanBtn.disabled = busyTransfer || !chatu8Cfg;
            scanBtn.textContent = busyScan ? '停止扫描' : '扫描剩余未迁移图';
        }
        updateSummary();
    };

    const runScan = async () => {
        if (!chatu8Cfg) return;
        const includeChat = Boolean(chatOptCb?.checked);
        const includeConfig = Boolean(configOptCb?.checked);
        if (!includeChat && !includeConfig) {
            showToast(doc, '请至少勾选一项扫描范围', 'warning');
            return;
        }

        cancelScan = false;
        remaining = [];
        selectedIds.clear();
        if (listEl) listEl.innerHTML = '<div class="np-char-list-empty">正在扫描中…</div>';
        setBusyUi(true, false);

        try {
            if (statusEl) statusEl.textContent = '正在读取本插件 ccore_images/ 文件列表与索引缓存…';
            await imageIndexReady().catch(() => {});
            const diskList = await listImages({ folder: IMAGE_FOLDERS.images });
            const diskPaths = diskList.map(x => x.path);

            const { hashToPath, unhashedDiskPaths } = filterValidCcoreHashMap(
                getImageIndex()?.contentHashes || {},
                diskPaths,
                { hashMode: getActiveHashMode() },
            );
            const cachedCount = diskPaths.length - unhashedDiskPaths.length;

            if (unhashedDiskPaths.length > 0) {
                let done = 0;
                const total = unhashedDiskPaths.length;
                if (statusEl) statusEl.textContent = `正在索引本插件图片 0 / ${total}（已复用缓存 ${cachedCount} 张）…`;
                await runPool(unhashedDiskPaths, HASH_CONCURRENCY, async (p) => {
                    try {
                        const res = await fetchImageBlob(p);
                        if (res?.blob && res.blob.size > 0) {
                            const h = await computeBlobFingerprint(res.blob);
                            if (h && !hashToPath.has(h)) hashToPath.set(h, p);
                        }
                    } catch {
                        // 单张读取失败忽略
                    } finally {
                        done += 1;
                        if (statusEl && (done % 5 === 0 || done === total)) {
                            statusEl.textContent = `正在索引本插件图片 ${done} / ${total}（已复用缓存 ${cachedCount} 张）…`;
                        }
                    }
                }, () => cancelScan);
            }

            if (cancelScan) {
                if (statusEl) statusEl.textContent = '扫描已中止。';
                renderList();
                return;
            }

            const { candidates } = extractChatu8ImageCandidates(chatu8Cfg, {
                includeChat,
                includeConfig,
            });
            if (candidates.length === 0) {
                if (statusEl) statusEl.textContent = '所选范围内未找到智绘姬图片记录。';
                renderList();
                return;
            }

            const seenRemainingByHash = new Map();
            let compared = 0;
            let alreadyInCcore = 0;
            let inChatu8DupSkipped = 0;
            let skippedMissing = 0;
            const totalCand = candidates.length;
            if (statusEl) statusEl.textContent = `正在比对智绘姬图片 0 / ${totalCand}…`;

            await runPool(candidates, HASH_CONCURRENCY, async (cand) => {
                try {
                    const blob = await fetchCandidateBlob(cand.path);
                    if (!blob) {
                        skippedMissing += 1;
                        return;
                    }
                    const h = await computeBlobFingerprint(blob);
                    if (hashToPath.has(h)) {
                        alreadyInCcore += 1;
                        return;
                    }
                    const existing = seenRemainingByHash.get(h);
                    if (existing) {
                        existing.extraDuplicateCandidates.push(cand);
                        inChatu8DupSkipped += 1;
                        return;
                    }
                    const item = {
                        candidate: cand,
                        hash: h,
                        sizeBytes: blob.size,
                        format: inferImageFormat(blob.type, cand.path),
                        extraDuplicateCandidates: [],
                    };
                    seenRemainingByHash.set(h, item);
                    remaining.push(item);
                    selectedIds.add(cand.id);
                } catch {
                    skippedMissing += 1;
                } finally {
                    compared += 1;
                    if (statusEl && (compared % 5 === 0 || compared === totalCand)) {
                        statusEl.textContent = `正在比对智绘姬图片 ${compared} / ${totalCand}（待转移 ${remaining.length} 张）…`;
                    }
                }
            }, () => cancelScan);

            if (cancelScan) {
                if (statusEl) statusEl.textContent = `扫描已中止（已发现 ${remaining.length} 张待转移）。`;
                renderList();
                return;
            }

            const totalBytes = remaining.reduce((sum, m) => sum + (Number(m.sizeBytes) || 0), 0);
            const parts = [
                `扫描完成：发现 ${remaining.length} 张尚未转移的图片（约 ${formatByteSize(totalBytes)}）`,
                `已跳过 ${alreadyInCcore} 张本插件已有重复图`,
            ];
            if (inChatu8DupSkipped > 0) parts.push(`合并去重智绘姬内部同图 ${inChatu8DupSkipped} 张`);
            if (skippedMissing > 0) parts.push(`${skippedMissing} 张文件缺失或无法读取已跳过`);
            if (statusEl) statusEl.textContent = parts.join('，') + '。';
            renderList();
        } catch (err) {
            errorLog('[Chatu8Archiver] 扫描失败:', err);
            const msg = `扫描失败：${err?.message || err}`;
            if (statusEl) statusEl.textContent = msg;
            showToast(doc, msg, 'error');
        } finally {
            setBusyUi(false, false);
        }
    };

    const runTransfer = async () => {
        if (!chatu8Cfg || scanning || transferring) return;
        const picked = remaining.filter(m => selectedIds.has(m.candidate.id));
        if (picked.length === 0) return;

        const deleteOrigin = Boolean(deleteOriginCb?.checked);
        const estBytes = picked.reduce((sum, m) => sum + (Number(m.sizeBytes) || 0), 0);
        const originHint = deleteOrigin
            ? '<p style="font-size:12px;color:var(--danger-color,#dc2626);">已勾选：每张转移成功后将<b>删除智绘姬侧原图（含其内部同图副本）</b>并移除智绘姬引用。</p>'
            : '<p style="font-size:12px;opacity:0.8;">未勾选删除原图：本次仅复制并归档到本插件，智绘姬原图将保留。</p>';

        const ok = await confirmWithDialog(doc, {
            title: '确认转移到归档图片',
            message: `<p>确定将选中的 <b>${picked.length}</b> 张智绘姬图片（约 <b>${escapeHtml(formatByteSize(estBytes))}</b>）转移到本插件「归档图片」吗？</p>${originHint}`,
            confirmText: deleteOrigin ? '转移并删除原图' : '开始转移',
        });
        if (!ok) return;

        setBusyUi(false, true);
        let transferredCount = 0;
        let failedCount = 0;
        let deletedOriginCount = 0;
        let touchedChat = false;
        const doneIds = new Set();

        try {
            for (let i = 0; i < picked.length; i++) {
                const item = picked[i];
                const cand = item.candidate;
                if (statusEl) statusEl.textContent = `正在转移图片 ${i + 1} / ${picked.length}…`;

                try {
                    const blob = await fetchCandidateBlob(cand.path);
                    if (!blob) throw new Error('无法读取原图文件');

                    const format = inferImageFormat(blob.type, cand.path);
                    const uploaded = await uploadImage({
                        image: blob,
                        format,
                        imageId: generateImageId('archive'),
                        folder: IMAGE_FOLDERS.images,
                    });
                    if (!uploaded?.path) throw new Error('上传至 ccore_images 失败');

                    const label = cand.kind === 'chat'
                        ? (cand.promptPreview || cand.path.split('/').pop() || '归档图片')
                        : ((cand.refLabels && cand.refLabels.length > 0) ? cand.refLabels.join('、') : `配置图 ${cand.configId}`);

                    recordArchivedImage({
                        path: uploaded.path,
                        label,
                        prompt: cand.prompt || '',
                        source: 'chatu8',
                        category: cand.kind,
                        yushe: cand.yushe || '',
                        createdAt: cand.date || uploaded.createdAt || Date.now(),
                        sizeBytes: blob.size,
                        originalPath: cand.path,
                    });
                    registerImageContentHash(item.hash, uploaded.path);

                    if (deleteOrigin) {
                        const toClean = [cand, ...(item.extraDuplicateCandidates || [])];
                        for (const c of toClean) {
                            try {
                                const rawPaths = [c.path, ...(Array.isArray(c.thumbnailPaths) ? c.thumbnailPaths : [])]
                                    .filter(p => p && !isInsideCcoreImages(p));
                                const uniquePaths = [...new Set(rawPaths)];
                                for (const p of uniquePaths) await deleteImage(p);
                                const cfgRes = removeChatu8CandidateFromConfig(chatu8Cfg, c);
                                for (const extraPath of cfgRes.pathsToDelete) {
                                    if (!uniquePaths.includes(extraPath) && !isInsideCcoreImages(extraPath)) {
                                        await deleteImage(extraPath);
                                    }
                                }
                                if (c.kind === 'chat') touchedChat = true;
                                else if (c.kind === 'config' && c.configId) await deleteIndexedDbImage(c.configId);
                                deletedOriginCount += 1;
                            } catch (delErr) {
                                errorLog('[Chatu8Archiver] 删除智绘姬原图失败:', c.path, delErr);
                            }
                        }
                    }

                    doneIds.add(cand.id);
                    transferredCount += 1;
                } catch (err) {
                    failedCount += 1;
                    errorLog('[Chatu8Archiver] 转移失败:', cand.path, err);
                }
            }

            if (transferredCount > 0) {
                try { await saveImageIndexNow(); } catch (err) { errorLog('[Chatu8Archiver] 保存索引失败:', err); }
            }
            let stegoMsg = '';
            if (deleteOrigin && touchedChat) {
                const stegoOk = await rebuildStegoSafe(chatu8Cfg);
                if (!stegoOk) stegoMsg = '（提示：智绘姬 stego 缓存图重编码未成功，可忽略）';
            }
            if (deleteOrigin && deletedOriginCount > 0) {
                try { saveSettings(); } catch (err) { errorLog('[Chatu8Archiver] saveSettings 失败:', err); }
            }

            remaining = remaining.filter(m => !doneIds.has(m.candidate.id));
            for (const id of doneIds) selectedIds.delete(id);
            renderList();

            const msg = `智绘姬剩余图片归档完成：已转移 ${transferredCount} 张`
                + (deleteOrigin ? `，已删除智绘姬原图引用 ${deletedOriginCount} 项` : '')
                + (failedCount > 0 ? `，失败 ${failedCount} 张` : '')
                + stegoMsg + '。';
            if (statusEl) statusEl.textContent = msg;
            showToast(doc, msg, failedCount > 0 ? 'warning' : 'success');
            onArchived?.();
            onSummary?.(msg, failedCount > 0);
        } finally {
            setBusyUi(false, false);
        }
    };

    scanBtn?.addEventListener('click', () => {
        if (scanning) {
            cancelScan = true;
            return;
        }
        runScan();
    });
    transferBtn?.addEventListener('click', runTransfer);
    searchEl?.addEventListener('input', () => {
        keyword = searchEl.value || '';
        renderList();
    });
    dialog.querySelector('[data-act="sel-all"]')?.addEventListener('click', () => {
        for (const m of getVisibleItems()) selectedIds.add(m.candidate.id);
        renderList();
    });
    dialog.querySelector('[data-act="sel-none"]')?.addEventListener('click', () => {
        for (const m of getVisibleItems()) selectedIds.delete(m.candidate.id);
        renderList();
    });
    dialog.querySelectorAll('[data-kind]').forEach((btn) => {
        btn.addEventListener('click', () => {
            kindFilter = btn.getAttribute('data-kind') || 'all';
            renderList();
        });
    });

    const close = () => {
        cancelScan = true;
        try { if (dialog.open) dialog.close(); } catch { /* 忽略 */ }
        dialog.remove();
    };
    dialog.querySelectorAll('[data-act="close"]').forEach(btn => btn.addEventListener('click', close));
    dialog.addEventListener('click', (e) => {
        if (e.target === dialog && !transferring) close();
    });
    dialog.addEventListener('cancel', (e) => {
        if (transferring) {
            e.preventDefault();
            return;
        }
        cancelScan = true;
    });

    doc.body.appendChild(dialog);
    dialog.showModal();
}
