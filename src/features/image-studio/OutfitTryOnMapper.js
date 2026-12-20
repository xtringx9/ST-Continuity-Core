// src/features/image-studio/OutfitTryOnMapper.js
// 工具箱弹窗：为已生成的服装预览图批量手动关联试穿角色（写入 previewCharMap，可选同步加入角色 outfitIds）。

import {
    ready as outfitStoreReady,
    getImageOutfitStore,
    upsertOutfit,
    saveImageOutfitStoreNow,
} from '../../singleton/imageOutfitStore.js';
import {
    ready as charStoreReady,
    getImageCharacterStore,
    upsertCharacter,
    saveImageCharacterStoreNow,
} from '../../singleton/imageCharacterStore.js';
import { normalizeOutfitEntry, setOutfitPreviewCharLink } from '../../services/image/imageOutfitModel.js';
import { normalizeMediaPath } from '../../services/image/ccoreMediaCore.js';
import { toFetchUrl } from '../../shared/imageBridge.js';
import { showToast } from '../../shared/Toast.js';

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * 打开「映射服装试穿角色」批量关联弹窗
 * @param {Document} doc
 * @param {Object} [options]
 * @param {() => void} [options.onSaved]
 * @param {(msg: string, isError?: boolean) => void} [options.onSummary]
 */
export async function openOutfitTryOnMapper(doc, { onSaved, onSummary } = {}) {
    if (!doc?.body) return;
    await Promise.all([outfitStoreReady().catch(() => {}), charStoreReady().catch(() => {})]);

    const outfitStore = getImageOutfitStore();
    const charStore = getImageCharacterStore();
    const outfits = Array.isArray(outfitStore.outfits) ? outfitStore.outfits : [];
    const chars = Array.isArray(charStore.characters) ? charStore.characters : [];

    const rows = [];
    for (const o of outfits) {
        if (!o?.id) continue;
        const rawList = [];
        if (o.previewPath) rawList.push(o.previewPath);
        if (Array.isArray(o.previewPaths)) rawList.push(...o.previewPaths);
        const seen = new Set();
        for (const rawP of rawList) {
            const p = normalizeMediaPath(rawP);
            if (!p || seen.has(p)) continue;
            seen.add(p);
            const curCharId = String(o.previewCharMap?.[p] || '').trim();
            rows.push({
                key: `${o.id}::${p}`,
                outfitId: o.id,
                outfitName: o.name || o.id,
                path: p,
                origCharId: curCharId,
                nextCharId: curCharId,
            });
        }
    }

    if (rows.length === 0) {
        const msg = '服装库暂无任何预览图片可映射。';
        showToast(doc, msg, 'info');
        onSummary?.(msg, false);
        return;
    }

    doc.querySelector('dialog.np-outfit-tryon-mapper-dialog')?.remove();

    let statusFilter = 'all'; // 'all' | 'unlinked' | 'linked'
    let outfitFilter = '';

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-outfit-tryon-mapper-dialog';
    dialog.style.width = 'min(760px, 94vw)';
    dialog.style.maxHeight = '86vh';

    const outfitFilterOpts = [
        '<option value="">全部服装</option>',
        ...outfits
            .filter(o => rows.some(r => r.outfitId === o.id))
            .map(o => `<option value="${escapeHtml(o.id)}">${escapeHtml(o.name || o.id)}</option>`),
    ].join('');

    const charSelectHtml = (selectedId) => [
        `<option value=""${!selectedId ? ' selected' : ''}>未关联（无模特/平铺）</option>`,
        ...chars.map(c => (
            `<option value="${escapeHtml(c.id)}"${c.id === selectedId ? ' selected' : ''}>${escapeHtml(c.group ? `[${c.group}] ` : '')}${escapeHtml(c.name || c.id)}</option>`
        )),
    ].join('');

    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>映射服装试穿角色</h3>
                <div class="np-field-dialog-sub">为已有服装预览图批量指定试穿角色，完成后可在「图片管理 → 服装试穿」按角色浏览。</div>
            </div>
            <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="np-field-dialog-body" style="display:flex;flex-direction:column;gap:10px;min-height:0;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <select data-el="status-filter" style="height:28px;font-size:12px;">
                    <option value="all">全部状态</option>
                    <option value="unlinked">未关联角色</option>
                    <option value="linked">已关联角色</option>
                </select>
                <select data-el="outfit-filter" style="height:28px;font-size:12px;max-width:220px;">${outfitFilterOpts}</select>
                <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;margin-left:auto;cursor:pointer;">
                    <input type="checkbox" data-el="sync-char-outfits" checked />
                    <span>同步加入角色服装列表</span>
                </label>
            </div>
            <div data-el="rows" style="display:grid;grid-template-columns:repeat(auto-fill, minmax(220px, 1fr));gap:10px;overflow-y:auto;max-height:52vh;padding-right:2px;"></div>
            <div data-el="count" style="font-size:12px;opacity:0.75;"></div>
        </div>
        <div class="np-field-dialog-foot">
            <div class="np-field-dialog-foot-left"></div>
            <div class="np-field-dialog-foot-right">
                <button type="button" class="btn-secondary" data-act="cancel">取消</button>
                <button type="button" class="btn-primary" data-act="save">保存映射</button>
            </div>
        </div>
    `;

    const rowsEl = dialog.querySelector('[data-el="rows"]');
    const countEl = dialog.querySelector('[data-el="count"]');
    const statusSel = dialog.querySelector('[data-el="status-filter"]');
    const outfitSel = dialog.querySelector('[data-el="outfit-filter"]');
    const syncCharCb = dialog.querySelector('[data-el="sync-char-outfits"]');

    const renderRows = () => {
        if (!rowsEl) return;
        const filtered = rows.filter((r) => {
            if (outfitFilter && r.outfitId !== outfitFilter) return false;
            if (statusFilter === 'unlinked' && r.nextCharId) return false;
            if (statusFilter === 'linked' && !r.nextCharId) return false;
            return true;
        });

        const linkedCnt = rows.filter(r => Boolean(r.nextCharId)).length;
        const changedCnt = rows.filter(r => r.nextCharId !== r.origCharId).length;
        if (countEl) {
            countEl.textContent = `共 ${rows.length} 张服装图（已关联 ${linkedCnt} 张，待保存修改 ${changedCnt} 项），当前显示 ${filtered.length} 张`;
        }

        if (filtered.length === 0) {
            rowsEl.innerHTML = '<div style="grid-column:1 / -1;padding:18px;text-align:center;opacity:0.7;font-size:13px;">当前筛选条件下无匹配图片。</div>';
            return;
        }

        rowsEl.innerHTML = filtered.map(r => `
            <div style="display:flex;flex-direction:column;gap:6px;padding:8px;border:1px solid var(--border-color, rgba(128,128,128,0.28));border-radius:8px;background:var(--bg-card, rgba(255,255,255,0.03));">
                <div style="width:100%;aspect-ratio:3/4;border-radius:6px;overflow:hidden;background:rgba(0,0,0,0.08);display:flex;align-items:center;justify-content:center;">
                    <img src="${escapeHtml(toFetchUrl(r.path))}" alt="" style="width:100%;height:100%;object-fit:cover;" loading="lazy" />
                </div>
                <div style="font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${escapeHtml(r.outfitName)}">${escapeHtml(r.outfitName)}</div>
                <select data-row-key="${escapeHtml(r.key)}" style="width:100%;font-size:12px;height:28px;">${charSelectHtml(r.nextCharId)}</select>
            </div>
        `).join('');

        rowsEl.querySelectorAll('select[data-row-key]').forEach((sel) => {
            sel.addEventListener('change', () => {
                const key = sel.getAttribute('data-row-key');
                const hit = rows.find(x => x.key === key);
                if (hit) {
                    hit.nextCharId = String(sel.value || '').trim();
                    const curLinked = rows.filter(r => Boolean(r.nextCharId)).length;
                    const curChanged = rows.filter(r => r.nextCharId !== r.origCharId).length;
                    if (countEl) {
                        countEl.textContent = `共 ${rows.length} 张服装图（已关联 ${curLinked} 张，待保存修改 ${curChanged} 项），当前显示 ${filtered.length} 张`;
                    }
                }
            });
        });
    };

    const close = () => {
        try { if (dialog.open) dialog.close(); } catch { /* 忽略 */ }
        dialog.remove();
    };

    statusSel?.addEventListener('change', () => { statusFilter = statusSel.value || 'all'; renderRows(); });
    outfitSel?.addEventListener('change', () => { outfitFilter = outfitSel.value || ''; renderRows(); });
    dialog.querySelectorAll('[data-act="close"], [data-act="cancel"]').forEach(b => b.addEventListener('click', close));
    dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });

    dialog.querySelector('[data-act="save"]')?.addEventListener('click', async () => {
        const changedRows = rows.filter(r => r.nextCharId !== r.origCharId);
        const shouldSyncChar = Boolean(syncCharCb?.checked);

        if (changedRows.length === 0) {
            showToast(doc, '未检测到新的映射改动', 'info');
            close();
            return;
        }

        const touchedOutfitIds = new Set();
        const outfitById = new Map((getImageOutfitStore().outfits || []).filter(Boolean).map(o => [o.id, o]));
        for (const r of changedRows) {
            const o = outfitById.get(r.outfitId);
            if (!o) continue;
            setOutfitPreviewCharLink(o, r.path, r.nextCharId);
            touchedOutfitIds.add(o.id);
        }
        for (const oid of touchedOutfitIds) {
            const o = outfitById.get(oid);
            if (o) upsertOutfit(normalizeOutfitEntry(o));
        }

        let charUpdatedCount = 0;
        if (shouldSyncChar) {
            const charById = new Map((getImageCharacterStore().characters || []).filter(Boolean).map(c => [c.id, c]));
            const touchedCharIds = new Set();
            for (const r of changedRows) {
                if (!r.nextCharId) continue;
                const ch = charById.get(r.nextCharId);
                if (!ch) continue;
                const list = Array.isArray(ch.outfitIds) ? [...ch.outfitIds] : [];
                if (!list.includes(r.outfitId)) {
                    list.push(r.outfitId);
                    ch.outfitIds = list;
                    touchedCharIds.add(ch.id);
                }
            }
            for (const cid of touchedCharIds) {
                const ch = charById.get(cid);
                if (ch) {
                    upsertCharacter(ch);
                    charUpdatedCount += 1;
                }
            }
        }

        try {
            await saveImageOutfitStoreNow();
            if (charUpdatedCount > 0) {
                await saveImageCharacterStoreNow();
            }
            const msg = `已保存 ${changedRows.length} 项服装试穿映射`
                + (charUpdatedCount > 0 ? `，并同步更新 ${charUpdatedCount} 个角色的服装列表` : '');
            showToast(doc, msg, 'success');
            onSummary?.(msg, false);
            onSaved?.();
            close();
        } catch (err) {
            const msg = `保存映射失败：${err?.message || err}`;
            showToast(doc, msg, 'error');
            onSummary?.(msg, true);
        }
    });

    doc.body.appendChild(dialog);
    renderRows();
    dialog.showModal();
}
