// src/features/image-studio/Chatu8DuplicateCleaner.js
// 工具箱弹窗：通过 SHA-256 字节校验，查重并安全删除智绘姬（st-chatu8）里已经存在于本插件（ccore_images/）的重复图片。
// 严格保护 ccore_images/ 目录：任何情况下绝不删除本插件自身图片。
// 原生 <dialog>.showModal()，零 backdrop-filter。

import { extension_settings } from '../../../../../../extensions.js';
import { saveSettings, getRequestHeaders } from '../../../../../../../script.js';
import { CHATU8_SETTINGS_KEY } from '../../services/image/presetResolverCore.js';
import {
    IMAGE_FOLDERS,
    listImages,
    fetchImageBlob,
    deleteImage,
    toFetchUrl,
} from '../../shared/imageBridge.js';
import {
    ready as imageIndexReady,
    getImageIndex,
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
            errorLog('[Chatu8Dedup] stego 备份重编码失败:', res.status);
            return false;
        }
        return true;
    } catch (err) {
        errorLog('[Chatu8Dedup] stego 备份重编码异常:', err);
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
 * 打开「查重清理智绘姬已迁移图」弹窗
 * @param {Document} doc
 * @param {{ onCleaned?: () => void, onSummary?: (msg: string, isErr?: boolean) => void }} [options]
 */
export function openChatu8DuplicateCleaner(doc, { onCleaned, onSummary } = {}) {
    if (!doc || !doc.body) return;
    doc.querySelector('dialog.np-chatu8-dedup-dialog')?.remove();

    const chatu8Cfg = readChatu8ConfigSafe();
    let matches = [];
    const selectedIds = new Set();
    let kindFilter = 'all'; // 'all' | 'chat' | 'config'
    let keyword = '';
    let scanning = false;
    let deleting = false;
    let cancelScan = false;

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-chatu8-import-dialog np-chatu8-dedup-dialog';
    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>查重清理智绘姬已迁移图</h3>
                <div class="np-field-dialog-sub">通过 SHA-256 逐字节比对智绘姬图片与本插件 <code>ccore_images/</code>。扫描过程纯只读不写盘，清理时<b>绝不删除本插件文件</b>。</div>
            </div>
            <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="np-field-dialog-body">
            <div class="np-chatu8-import-controls" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;">
                    <input type="checkbox" data-opt="chat" checked />
                    <span>智绘姬文内生图 (jiuguanStorage)</span>
                </label>
                <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;">
                    <input type="checkbox" data-opt="config" checked />
                    <span>智绘姬预设图 (角色 / 服装 / 画风)</span>
                </label>
                <button type="button" class="btn-primary" data-act="scan" style="margin-left:auto;">开始查重扫描</button>
            </div>
            <div data-el="status" style="font-size:12px;color:var(--text-secondary,#4b5563);min-height:18px;">
                ${chatu8Cfg ? '点击「开始查重扫描」开始字节级比对。' : '未检测到本地智绘姬配置 (extension_settings["st-chatu8"])。'}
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
                <button type="button" class="btn-danger" data-act="delete" disabled>🗑 删除已选智绘姬重复图</button>
            </div>
        </div>
    `;

    const chatOptCb = dialog.querySelector('[data-opt="chat"]');
    const configOptCb = dialog.querySelector('[data-opt="config"]');
    const scanBtn = dialog.querySelector('[data-act="scan"]');
    const statusEl = dialog.querySelector('[data-el="status"]');
    const toolbarEl = dialog.querySelector('[data-el="toolbar"]');
    const searchEl = dialog.querySelector('[data-el="search"]');
    const listEl = dialog.querySelector('[data-el="list"]');
    const summaryEl = dialog.querySelector('[data-el="summary"]');
    const deleteBtn = dialog.querySelector('[data-act="delete"]');

    if (!chatu8Cfg && scanBtn) scanBtn.disabled = true;

    const getVisibleMatches = () => {
        const kw = keyword.trim().toLowerCase();
        return matches.filter((m) => {
            if (kindFilter !== 'all' && m.candidate.kind !== kindFilter) return false;
            if (!kw) return true;
            const hay = [
                m.candidate.path,
                m.matchedCcorePath,
                m.candidate.promptPreview || '',
                ...(m.candidate.refLabels || []),
            ].join(' ').toLowerCase();
            return hay.includes(kw);
        });
    };

    const updateSummary = () => {
        const picked = matches.filter(m => selectedIds.has(m.candidate.id));
        const totalBytes = picked.reduce((sum, m) => sum + (Number(m.sizeBytes) || 0), 0);
        if (summaryEl) {
            summaryEl.textContent = `已选 ${picked.length} / ${matches.length} 张，预计释放约 ${formatByteSize(totalBytes)}`;
        }
        if (deleteBtn) {
            deleteBtn.disabled = scanning || deleting || picked.length === 0;
        }
    };

    const renderList = () => {
        if (!listEl) return;
        const visible = getVisibleMatches();
        if (toolbarEl) {
            toolbarEl.style.display = matches.length > 0 ? 'flex' : 'none';
        }
        dialog.querySelectorAll('[data-kind]').forEach((btn) => {
            btn.classList.toggle('btn-primary', btn.getAttribute('data-kind') === kindFilter);
            btn.classList.toggle('btn-secondary', btn.getAttribute('data-kind') !== kindFilter);
        });

        if (matches.length === 0) {
            listEl.innerHTML = '<div class="np-char-list-empty">未发现与本插件重复的智绘姬图片</div>';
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
            const { candidate: cand, sizeBytes, matchedCcorePath } = item;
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

            const thumbWrap = doc.createElement('img');
            thumbWrap.className = 'np-chatu8-import-thumb';
            thumbWrap.loading = 'lazy';
            thumbWrap.alt = '';
            thumbWrap.src = toFetchUrl(cand.path);

            const main = doc.createElement('div');
            main.className = 'np-chatu8-import-main';
            main.innerHTML = `
                <div class="np-chatu8-import-head">
                    <span class="np-bind-badge">${badgeKind}</span>
                    <span class="np-bind-badge">${escapeHtml(formatByteSize(sizeBytes))}</span>
                    <strong style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(titleText)}</strong>
                </div>
                <div class="np-chatu8-import-tags"><b>智绘姬:</b> ${escapeHtml(cand.path)}</div>
                <div class="np-chatu8-import-tags"><b>本插件已有:</b> ${escapeHtml(matchedCcorePath)}</div>
            `;

            row.append(cb, thumbWrap, main);
            frag.appendChild(row);
        }
        listEl.innerHTML = '';
        listEl.appendChild(frag);
        updateSummary();
    };

    const setBusyUi = (busyScan, busyDelete) => {
        scanning = busyScan;
        deleting = busyDelete;
        if (chatOptCb) chatOptCb.disabled = busyScan || busyDelete;
        if (configOptCb) configOptCb.disabled = busyScan || busyDelete;
        if (scanBtn) {
            scanBtn.disabled = busyDelete || !chatu8Cfg;
            scanBtn.textContent = busyScan ? '停止扫描' : '开始查重扫描';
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
        matches = [];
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
                if (statusEl) statusEl.textContent = `正在索引本插件图片 0 / ${total}（已复用索引缓存 ${cachedCount} 张）…`;
                await runPool(unhashedDiskPaths, HASH_CONCURRENCY, async (p) => {
                    try {
                        const res = await fetchImageBlob(p);
                        if (res?.blob && res.blob.size > 0) {
                            const h = await computeBlobFingerprint(res.blob);
                            if (h && !hashToPath.has(h)) {
                                hashToPath.set(h, p);
                            }
                        }
                    } catch {
                        // 单张读取失败忽略
                    } finally {
                        done += 1;
                        if (statusEl && (done % 5 === 0 || done === total)) {
                            statusEl.textContent = `正在索引本插件图片 ${done} / ${total}（已复用索引缓存 ${cachedCount} 张）…`;
                        }
                    }
                }, () => cancelScan);
            }

            if (cancelScan) {
                if (statusEl) statusEl.textContent = '扫描已中止。';
                renderList();
                return;
            }

            const { candidates, stats } = extractChatu8ImageCandidates(chatu8Cfg, {
                includeChat,
                includeConfig,
            });
            if (candidates.length === 0) {
                if (statusEl) statusEl.textContent = '所选范围内未找到智绘姬图片记录。';
                renderList();
                return;
            }

            let compared = 0;
            const totalCand = candidates.length;
            let skippedMissing = 0;
            if (statusEl) statusEl.textContent = `正在比对智绘姬图片 0 / ${totalCand}（命中 0 张重复）…`;

            await runPool(candidates, HASH_CONCURRENCY, async (cand) => {
                try {
                    const blob = await fetchCandidateBlob(cand.path);
                    if (!blob) {
                        skippedMissing += 1;
                        return;
                    }
                    const h = await computeBlobFingerprint(blob);
                    const matchedPath = hashToPath.get(h);
                    if (matchedPath && matchedPath !== cand.path && !isInsideCcoreImages(cand.path)) {
                        matches.push({
                            candidate: cand,
                            hash: h,
                            sizeBytes: blob.size,
                            matchedCcorePath: matchedPath,
                        });
                        selectedIds.add(cand.id);
                    }
                } catch {
                    skippedMissing += 1;
                } finally {
                    compared += 1;
                    if (statusEl && (compared % 5 === 0 || compared === totalCand)) {
                        statusEl.textContent = `正在比对智绘姬图片 ${compared} / ${totalCand}（命中 ${matches.length} 张重复）…`;
                    }
                }
            }, () => cancelScan);

            if (cancelScan) {
                if (statusEl) statusEl.textContent = `扫描已中止（已命中 ${matches.length} 张重复）。`;
                renderList();
                return;
            }

            const totalBytes = matches.reduce((sum, m) => sum + (Number(m.sizeBytes) || 0), 0);
            const parts = [
                `扫描完成：本插件共 ${diskPaths.length} 张`,
                `比对智绘姬 ${totalCand} 张（文内 ${stats.chatCount} / 预设 ${stats.configCount}）`,
                `命中 ${matches.length} 张重复（预计可释放约 ${formatByteSize(totalBytes)}）`,
            ];
            if (skippedMissing > 0) parts.push(`${skippedMissing} 张文件缺失或无法读取已跳过`);
            if (stats.skippedCcorePath > 0) parts.push(`已跳过 ${stats.skippedCcorePath} 条 ccore_images 路径`);
            if (statusEl) statusEl.textContent = parts.join('，') + '。';
            renderList();
        } catch (err) {
            errorLog('[Chatu8Dedup] 扫描失败:', err);
            const msg = `查重扫描失败：${err?.message || err}`;
            if (statusEl) statusEl.textContent = msg;
            showToast(doc, msg, 'error');
        } finally {
            setBusyUi(false, false);
        }
    };

    const runDelete = async () => {
        if (!chatu8Cfg || scanning || deleting) return;
        const picked = matches.filter(m => selectedIds.has(m.candidate.id));
        if (picked.length === 0) return;

        const estBytes = picked.reduce((sum, m) => sum + (Number(m.sizeBytes) || 0), 0);
        const ok = await confirmWithDialog(doc, {
            title: '确认清理智绘姬重复图',
            message: `<p>确定删除选中的 <b>${picked.length}</b> 张智绘姬重复图片（预计释放约 <b>${escapeHtml(formatByteSize(estBytes))}</b>）吗？</p>
                <p style="font-size:12px;opacity:0.8;">此操作会删除智绘姬侧物理文件并移除对应引用；本插件 <code>ccore_images/</code> 中的文件<b>绝不会被修改或删除</b>。</p>`,
            confirmText: '确认删除智绘姬重复图',
        });
        if (!ok) return;

        setBusyUi(false, true);
        let deletedCount = 0;
        let freedBytes = 0;
        let failedCount = 0;
        let touchedChat = false;
        const deletedIds = new Set();

        try {
            for (let i = 0; i < picked.length; i++) {
                const item = picked[i];
                const cand = item.candidate;
                if (statusEl) statusEl.textContent = `正在清理智绘姬重复图 ${i + 1} / ${picked.length}…`;

                try {
                    const candidatePaths = [cand.path, ...(Array.isArray(cand.thumbnailPaths) ? cand.thumbnailPaths : [])]
                        .filter(p => p && !isInsideCcoreImages(p));
                    const uniquePaths = [...new Set(candidatePaths)];

                    for (const p of uniquePaths) {
                        await deleteImage(p);
                    }
                    const cfgRes = removeChatu8CandidateFromConfig(chatu8Cfg, cand);
                    for (const extraPath of cfgRes.pathsToDelete) {
                        if (!uniquePaths.includes(extraPath) && !isInsideCcoreImages(extraPath)) {
                            await deleteImage(extraPath);
                        }
                    }

                    if (cand.kind === 'chat') {
                        touchedChat = true;
                    } else if (cand.kind === 'config' && cand.configId) {
                        await deleteIndexedDbImage(cand.configId);
                    }

                    deletedIds.add(cand.id);
                    deletedCount += 1;
                    freedBytes += Number(item.sizeBytes) || 0;
                } catch (err) {
                    failedCount += 1;
                    errorLog('[Chatu8Dedup] 删除智绘姬图片失败:', cand.path, err);
                }
            }

            let stegoMsg = '';
            if (touchedChat) {
                const stegoOk = await rebuildStegoSafe(chatu8Cfg);
                if (!stegoOk) stegoMsg = '（提示：智绘姬 stego 缓存图重编码未成功，可忽略或稍后清理空间后再试）';
            }
            if (deletedCount > 0) {
                try { saveSettings(); } catch (err) { errorLog('[Chatu8Dedup] saveSettings 失败:', err); }
            }

            matches = matches.filter(m => !deletedIds.has(m.candidate.id));
            for (const id of deletedIds) selectedIds.delete(id);
            renderList();

            const msg = `智绘姬重复图清理完成：已删除 ${deletedCount} 张，释放约 ${formatByteSize(freedBytes)}${failedCount > 0 ? `，失败 ${failedCount} 张` : ''}${stegoMsg}。`;
            if (statusEl) statusEl.textContent = msg;
            showToast(doc, msg, failedCount > 0 ? 'warning' : 'success');
            onCleaned?.();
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
    deleteBtn?.addEventListener('click', runDelete);
    searchEl?.addEventListener('input', () => {
        keyword = searchEl.value || '';
        renderList();
    });
    dialog.querySelector('[data-act="sel-all"]')?.addEventListener('click', () => {
        for (const m of getVisibleMatches()) selectedIds.add(m.candidate.id);
        renderList();
    });
    dialog.querySelector('[data-act="sel-none"]')?.addEventListener('click', () => {
        for (const m of getVisibleMatches()) selectedIds.delete(m.candidate.id);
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
        if (e.target === dialog && !deleting) close();
    });
    dialog.addEventListener('cancel', (e) => {
        if (deleting) {
            e.preventDefault();
            return;
        }
        cancelScan = true;
    });

    doc.body.appendChild(dialog);
    dialog.showModal();
}
