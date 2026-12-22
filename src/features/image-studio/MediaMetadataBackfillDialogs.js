// src/features/image-studio/MediaMetadataBackfillDialogs.js
// 工具箱手动元数据补录弹窗：
//   1) 音声 referenceId / model 手动批量补录（写入 ccore_voice_index_store.json，绝不自动覆盖已有记录除非用户勾选/选择）
//   2) 历史图片 presetId 手动批量补录（支持聊天配图索引、角色头像 avatarPresetMap、服装预览 previewPresetMap）

import voiceIndexStore from '../../singleton/voiceIndexStore.js';
import voiceProfileStore from '../../singleton/voiceProfileStore.js';
import imageIndexStore from '../../singleton/imageIndexStore.js';
import imageCharacterStore from '../../singleton/imageCharacterStore.js';
import imageOutfitStore from '../../singleton/imageOutfitStore.js';
import promptLibraryStore from '../../singleton/promptLibraryStore.js';
import { listAvailablePresets, resolvePresetDisplayLabel, resolveImageEffectivePresetId } from '../../services/image/presetResolver.js';
import { PRESET_NONE_SENTINEL } from '../../services/image/imagePlanModel.js';
import { normalizeMediaPath } from '../../services/image/ccoreMediaCore.js';
import { toAudioFetchUrl } from '../../shared/audioBridge.js';
import { toFetchUrl } from '../../shared/imageBridge.js';
import { IframeDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatDuration(ms) {
    const n = Number(ms) || 0;
    return n > 0 ? `${(n / 1000).toFixed(1)}s` : '时长未知';
}

function formatRefBadge(ref) {
    if (!ref) return '';
    const who = ref.charName || '未名角色';
    const chatLabel = ref.chatName || '未名聊天';
    const extra = ref.extraGenName ? ` · 番外:${ref.extraGenName}` : '';
    return `${who} / ${chatLabel} #${ref.mesId ?? 0}${extra}`;
}

function getFishProfiles() {
    const profiles = [];
    const seen = new Set();
    const list = voiceProfileStore.getVoices?.() || [];
    for (const v of list) {
        if (!v) continue;
        const refId = String(v.fish?.referenceId || '').trim();
        if (!refId) continue;
        const key = `${v.id || ''}\0${refId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        profiles.push({
            id: String(v.id || '').trim(),
            name: String(v.name || '未命名声线').trim(),
            referenceId: refId,
            model: String(v.fish?.modelOverride || '').trim(),
        });
    }
    return profiles;
}

/**
 * 打开「补录音声 referenceId（手动）」弹窗
 * @param {Document} doc
 * @param {{ onDone?: (res: { updated: number, matched: number }) => void }} [opts]
 */
export async function openVoiceRefIdBackfillDialog(doc, { onDone } = {}) {
    if (!doc?.body) return;
    await Promise.all([
        voiceIndexStore.ready().catch(() => {}),
        voiceProfileStore.ready().catch(() => {}),
        imageCharacterStore.ready().catch(() => {}),
    ]);
    const idxErr = voiceIndexStore.getVoiceIndexLoadError?.();
    if (idxErr) {
        showToast(doc, `音声索引读取失败，无法补录：${idxErr?.message || idxErr}`, 'error');
        return;
    }

    const dlg = new IframeDialog(doc);
    const profiles = getFishProfiles();
    const selectedPaths = new Set();
    let visiblePaths = [];
    let busy = false;

    const getAllItems = () => voiceIndexStore.getAllVoiceIndexItems?.() || [];
    const speakerNames = [...new Set(getAllItems().map(it => String(it?.voiceName || '').trim()).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, 'zh-CN'));

    const profileOptions = [
        '<option value="">-- 快速填入已配置声线（可选） --</option>',
        ...profiles.map((p, i) => {
            const shortRef = p.referenceId.length > 12 ? `${p.referenceId.slice(0, 6)}…${p.referenceId.slice(-4)}` : p.referenceId;
            return `<option value="${i}">${escapeHtml(p.name)} · ${escapeHtml(shortRef)}${p.model ? ` (${escapeHtml(p.model)})` : ''}</option>`;
        }),
    ].join('');

    const speakerOptions = [
        '<option value="">全部说话人</option>',
        ...speakerNames.map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`),
    ].join('');

    const content = `
        <div class="cc-meta-bf-root" style="display:flex;flex-direction:column;gap:8px;width:min(820px,84vw);max-width:100%;font-size:12px;">
            <div style="opacity:0.78;line-height:1.45;">
                手动勾选音声条目并写入 <code>referenceId</code>（可选填 <code>model</code> / 关联 <code>voiceId</code>）。仅修改音声索引 <code>ccore_voice_index_store.json</code>，后续重建聊天索引时会保留已补录值。
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
                <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;white-space:nowrap;">
                    <input type="checkbox" data-el="only-missing" checked style="width:auto;margin:0;" />
                    仅未记录 referenceId
                </label>
                <select data-el="speaker-filter" style="max-width:180px;">${speakerOptions}</select>
                <input type="search" data-el="search" placeholder="搜索角色 / 台词 / 文件名 / refId" style="flex:1 1 160px;min-width:120px;" />
            </div>
            <div style="display:flex;flex-direction:column;gap:6px;padding:8px;border:1px solid var(--border-color,rgba(128,128,128,0.3));border-radius:6px;background:var(--bg-card,rgba(255,255,255,0.03));">
                <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
                    <select data-el="profile-pick" style="flex:1 1 220px;min-width:160px;">${profileOptions}</select>
                    <input type="text" data-el="model-input" placeholder="model（留空不修改，如 s3-pro-free）" style="flex:1 1 180px;min-width:140px;" />
                </div>
                <input type="text" data-el="refid-input" placeholder="目标 referenceId（必填，如 Fish Audio 声线 ID）" style="width:100%;font-family:monospace;" />
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
                <button type="button" class="btn-secondary" data-act="sel-all" style="padding:3px 8px;font-size:12px;">全选当前</button>
                <button type="button" class="btn-secondary" data-act="sel-clear" style="padding:3px 8px;font-size:12px;">清空选择</button>
                <span data-el="sel-count" style="opacity:0.78;">已选 0 条</span>
                <span data-el="status" style="margin-left:auto;opacity:0.75;"></span>
            </div>
            <div data-el="list" style="display:flex;flex-direction:column;gap:6px;max-height:340px;overflow-y:auto;padding:6px;border:1px solid var(--border-color,rgba(128,128,128,0.3));border-radius:6px;"></div>
        </div>
    `;

    dlg.open({
        title: '补录音声 referenceId（手动）',
        content,
        buttons: [
            { text: '关闭', className: 'btn-secondary', onClick: () => dlg.close() },
            { text: '应用到所选', className: 'btn-primary', onClick: () => void handleApply() },
        ],
    });

    const box = dlg.dialogElement?.querySelector('.iframe-dialog');
    if (box) box.style.maxWidth = 'min(880px, 94vw)';
    const root = dlg.dialogElement?.querySelector('.cc-meta-bf-root');
    if (!root) return;
    const applyBtn = [...(dlg.dialogElement?.querySelectorAll('.iframe-dialog-footer button') || [])]
        .find(b => b.textContent?.trim() === '应用到所选');

    const onlyMissingEl = root.querySelector('[data-el="only-missing"]');
    const speakerEl = root.querySelector('[data-el="speaker-filter"]');
    const searchEl = root.querySelector('[data-el="search"]');
    const profilePickEl = root.querySelector('[data-el="profile-pick"]');
    const modelInputEl = root.querySelector('[data-el="model-input"]');
    const refIdInputEl = root.querySelector('[data-el="refid-input"]');
    const selCountEl = root.querySelector('[data-el="sel-count"]');
    const statusEl = root.querySelector('[data-el="status"]');
    const listEl = root.querySelector('[data-el="list"]');

    let pickedVoiceId = '';

    const updateApplyState = () => {
        const refIdVal = String(refIdInputEl?.value || '').trim();
        if (selCountEl) selCountEl.textContent = `已选 ${selectedPaths.size} 条（当前列表 ${visiblePaths.length} 条）`;
        if (applyBtn) applyBtn.disabled = busy || selectedPaths.size === 0 || !refIdVal;
    };

    const renderList = () => {
        if (!listEl) return;
        const onlyMissing = Boolean(onlyMissingEl?.checked);
        const speaker = String(speakerEl?.value || '').trim();
        const kw = String(searchEl?.value || '').trim().toLowerCase();
        const items = getAllItems().filter((it) => {
            if (!it?.path) return false;
            if (onlyMissing && String(it.referenceId || '').trim()) return false;
            if (speaker && String(it.voiceName || '').trim() !== speaker) return false;
            if (kw) {
                const hay = [it.voiceName, it.textPreview, it.path, it.provider, it.model, it.referenceId].join(' ').toLowerCase();
                if (!hay.includes(kw)) return false;
            }
            return true;
        });
        visiblePaths = items.map(it => it.path);
        const existingSet = new Set(getAllItems().map(it => it.path));
        for (const p of [...selectedPaths]) {
            if (!existingSet.has(p)) selectedPaths.delete(p);
        }

        if (items.length === 0) {
            listEl.innerHTML = '<div style="padding:18px;text-align:center;opacity:0.7;">当前筛选条件下无音声条目</div>';
            updateApplyState();
            return;
        }

        listEl.innerHTML = items.map((it) => {
            const checked = selectedPaths.has(it.path) ? ' checked' : '';
            const url = toAudioFetchUrl(it.path);
            const refs = Array.isArray(it.refs) ? it.refs : [];
            const refBadge = it.referenceId
                ? `<span style="padding:0 5px;border-radius:4px;font-size:10.5px;background:rgba(16,185,129,0.14);border:1px solid rgba(16,185,129,0.3);font-family:monospace;" title="${escapeHtml(it.referenceId)}">ref:${escapeHtml(it.referenceId.length > 12 ? `${it.referenceId.slice(0, 6)}…${it.referenceId.slice(-4)}` : it.referenceId)}</span>`
                : '<span style="padding:0 5px;border-radius:4px;font-size:10.5px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.35);color:#f59e0b;">未记录 refId</span>';
            const modelBadge = it.model
                ? `<span style="padding:0 5px;border-radius:4px;font-size:10.5px;background:rgba(99,102,241,0.14);border:1px solid rgba(99,102,241,0.3);">${escapeHtml(it.model)}</span>`
                : '';
            const locText = refs.length > 0 ? escapeHtml(formatRefBadge(refs[0])) : '未关联';
            return `
                <div class="cc-bf-voice-row" style="display:flex;flex-direction:column;gap:4px;padding:6px 8px;border:1px solid var(--border-color,rgba(128,128,128,0.25));border-radius:6px;">
                    <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
                        <input type="checkbox" class="cc-bf-check" data-path="${escapeHtml(it.path)}"${checked} style="width:auto;margin:0;cursor:pointer;" />
                        <strong>${escapeHtml(it.voiceName || '未标注角色')}</strong>
                        <span style="font-size:11px;opacity:0.72;">${escapeHtml(it.provider || 'fish')} · ${escapeHtml(it.format || 'mp3')} · ${formatDuration(it.durationMs)}</span>
                        ${refBadge}
                        ${modelBadge}
                        <span style="font-size:11px;opacity:0.62;margin-left:auto;">${locText}</span>
                    </div>
                    ${it.textPreview ? `<div style="font-size:12px;opacity:0.86;word-break:break-word;">${escapeHtml(it.textPreview)}</div>` : ''}
                    ${url ? `<audio controls preload="none" src="${escapeHtml(url)}" style="width:100%;height:28px;"></audio>` : ''}
                    <div style="font-size:10.5px;opacity:0.52;word-break:break-all;">${escapeHtml(it.path)}</div>
                </div>
            `;
        }).join('');
        updateApplyState();
    };

    const handleApply = async () => {
        if (busy) return;
        const refIdVal = String(refIdInputEl?.value || '').trim();
        const modelVal = String(modelInputEl?.value || '').trim();
        const paths = [...selectedPaths];
        if (!refIdVal || paths.length === 0) return;
        busy = true;
        updateApplyState();
        if (statusEl) statusEl.textContent = '正在写入索引…';
        try {
            const patch = {
                referenceId: refIdVal,
                overwrite: true,
                ...(modelVal ? { model: modelVal } : {}),
                ...(pickedVoiceId ? { voiceId: pickedVoiceId } : {}),
            };
            const res = await voiceIndexStore.batchSetVoiceMetadata(paths, patch);
            selectedPaths.clear();
            const msg = `已补录 ${res.updated}/${res.matched} 条音声 referenceId`;
            if (statusEl) statusEl.textContent = msg;
            showToast(doc, msg, 'success');
            onDone?.(res);
            renderList();
        } catch (err) {
            const msg = `补录失败：${err?.message || err}`;
            if (statusEl) statusEl.textContent = msg;
            showToast(doc, msg, 'error');
        } finally {
            busy = false;
            updateApplyState();
        }
    };

    listEl?.addEventListener('change', (e) => {
        const target = e.target;
        if (!target || !target.matches?.('input.cc-bf-check')) return;
        const p = target.getAttribute('data-path') || '';
        if (!p) return;
        if (target.checked) selectedPaths.add(p);
        else selectedPaths.delete(p);
        updateApplyState();
    });
    listEl?.addEventListener('play', (e) => {
        const target = e.target;
        if (!target || target.tagName !== 'AUDIO') return;
        listEl.querySelectorAll('audio').forEach((el) => {
            if (el !== target && !el.paused) {
                try { el.pause(); } catch { /* 忽略 */ }
            }
        });
    }, true);

    onlyMissingEl?.addEventListener('change', () => renderList());
    speakerEl?.addEventListener('change', () => renderList());
    searchEl?.addEventListener('input', () => renderList());
    refIdInputEl?.addEventListener('input', () => {
        pickedVoiceId = '';
        updateApplyState();
    });
    profilePickEl?.addEventListener('change', () => {
        const idx = profilePickEl.value === '' ? -1 : Number(profilePickEl.value);
        const p = Number.isInteger(idx) && idx >= 0 ? profiles[idx] : null;
        if (!p) {
            pickedVoiceId = '';
            return;
        }
        pickedVoiceId = p.id;
        if (refIdInputEl) refIdInputEl.value = p.referenceId;
        if (modelInputEl && p.model) modelInputEl.value = p.model;
        updateApplyState();
    });
    root.querySelector('[data-act="sel-all"]')?.addEventListener('click', () => {
        for (const p of visiblePaths) selectedPaths.add(p);
        renderList();
    });
    root.querySelector('[data-act="sel-clear"]')?.addEventListener('click', () => {
        selectedPaths.clear();
        renderList();
    });

    renderList();
}

/**
 * 打开「补录历史图片预设ID」弹窗（聊天配图索引 / 角色头像 / 服装预览图）
 * @param {Document} doc
 * @param {{ onDone?: (res: { updated: number, category: string }) => void }} [opts]
 */
export async function openImagePresetBackfillDialog(doc, { onDone } = {}) {
    if (!doc?.body) return;
    await Promise.all([
        imageIndexStore.ready().catch(() => {}),
        imageCharacterStore.ready().catch(() => {}),
        imageOutfitStore.ready().catch(() => {}),
        promptLibraryStore.ready().catch(() => {}),
    ]);
    const idxErr = imageIndexStore.getImageIndexError?.();
    if (idxErr) {
        showToast(doc, `媒体索引读取失败，请先修复索引：${idxErr?.message || idxErr}`, 'error');
        return;
    }

    const dlg = new IframeDialog(doc);
    let category = 'chat'; // 'chat' | 'character' | 'outfit'
    const selectedKeys = new Set();
    let visibleEntries = [];
    let entryByKey = new Map();
    let busy = false;

    const presets = listAvailablePresets?.() || [];
    const presetOptions = [
        '<option value="">-- 请选择要补录的画风预设 --</option>',
        ...presets.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name || p.id)}</option>`),
        `<option value="${PRESET_NONE_SENTINEL}">不使用预设（__none__）</option>`,
    ].join('');

    const collectEntries = () => {
        if (category === 'chat') {
            const items = Object.values(imageIndexStore.getImageIndex?.()?.items || {});
            return items
                .filter(it => it && it.path)
                .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
                .map((it) => {
                    const p = normalizeMediaPath(it.path);
                    const refs = Array.isArray(it.refs) && it.refs.length > 0 ? it.refs : [it];
                    const r0 = refs[0] || it;
                    const chatLabel = [r0.charName, r0.chatName].filter(Boolean).join(' / ') || '未归属聊天';
                    const title = `${chatLabel} #${r0.mesId ?? 0}${r0.extraGenName ? ` · ${r0.extraGenName}` : ''}`;
                    return {
                        key: p,
                        path: p,
                        ownerId: '',
                        group: chatLabel,
                        title,
                        sub: String(r0.promptSummary || r0.slotId || '').slice(0, 48),
                        presetId: String(it.presetId || '').trim(),
                    };
                });
        }
        if (category === 'character') {
            const out = [];
            for (const ch of (imageCharacterStore.getCharacters?.() || [])) {
                if (!ch?.id) continue;
                const paths = [...new Set([ch.avatarPath, ...(Array.isArray(ch.avatarPaths) ? ch.avatarPaths : [])].map(normalizeMediaPath).filter(Boolean))];
                const map = ch.avatarPresetMap && typeof ch.avatarPresetMap === 'object' ? ch.avatarPresetMap : {};
                for (const p of paths) {
                    out.push({
                        key: `${ch.id}::${p}`,
                        path: p,
                        ownerId: ch.id,
                        group: String(ch.group || '未分组'),
                        title: String(ch.name || '未命名角色'),
                        sub: p.split('/').pop() || p,
                        presetId: resolveImageEffectivePresetId({ path: p, assetPresetMap: map }),
                    });
                }
            }
            return out;
        }
        const out = [];
        for (const o of (imageOutfitStore.getOutfits?.() || [])) {
            if (!o?.id) continue;
            const paths = [...new Set([o.previewPath, ...(Array.isArray(o.previewPaths) ? o.previewPaths : [])].map(normalizeMediaPath).filter(Boolean))];
            const map = o.previewPresetMap && typeof o.previewPresetMap === 'object' ? o.previewPresetMap : {};
            for (const p of paths) {
                out.push({
                    key: `${o.id}::${p}`,
                    path: p,
                    ownerId: o.id,
                    group: String(o.group || '未分组'),
                    title: String(o.name || '未命名服装'),
                    sub: p.split('/').pop() || p,
                    presetId: resolveImageEffectivePresetId({ path: p, assetPresetMap: map }),
                });
            }
        }
        return out;
    };

    const content = `
        <div class="cc-img-bf-root" style="display:flex;flex-direction:column;gap:8px;width:min(860px,86vw);max-width:100%;font-size:12px;">
            <div style="opacity:0.78;line-height:1.45;">
                批量为历史图片补录画风预设 ID。聊天配图写入媒体索引 <code>ccore_image_index_store.json</code>（后续重建索引会自动保留）；角色头像/服装预览图分别写入 <code>avatarPresetMap</code> / <code>previewPresetMap</code>。
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
                <select data-el="cat" style="max-width:150px;">
                    <option value="chat">聊天配图</option>
                    <option value="character">角色头像</option>
                    <option value="outfit">服装预览图</option>
                </select>
                <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;white-space:nowrap;">
                    <input type="checkbox" data-el="only-missing" checked style="width:auto;margin:0;" />
                    仅未记录预设
                </label>
                <select data-el="group-filter" style="max-width:200px;"><option value="">全部来源</option></select>
                <input type="search" data-el="search" placeholder="搜索名称 / 提示词 / 文件名" style="flex:1 1 160px;min-width:120px;" />
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:8px;border:1px solid var(--border-color,rgba(128,128,128,0.3));border-radius:6px;background:var(--bg-card,rgba(255,255,255,0.03));">
                <span style="white-space:nowrap;">目标预设：</span>
                <select data-el="target-preset" style="flex:1 1 240px;min-width:180px;">${presetOptions}</select>
                <button type="button" class="btn-secondary" data-act="sel-all" style="padding:3px 8px;font-size:12px;">全选当前</button>
                <button type="button" class="btn-secondary" data-act="sel-clear" style="padding:3px 8px;font-size:12px;">清空选择</button>
            </div>
            <div style="display:flex;gap:8px;align-items:center;">
                <span data-el="sel-count" style="opacity:0.78;">已选 0 张</span>
                <span data-el="status" style="margin-left:auto;opacity:0.75;"></span>
            </div>
            <div data-el="grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;max-height:360px;overflow-y:auto;padding:6px;border:1px solid var(--border-color,rgba(128,128,128,0.3));border-radius:6px;align-content:start;"></div>
        </div>
    `;

    dlg.open({
        title: '补录历史图片预设ID',
        content,
        buttons: [
            { text: '关闭', className: 'btn-secondary', onClick: () => dlg.close() },
            { text: '补录到所选', className: 'btn-primary', onClick: () => void handleApply() },
        ],
    });

    const box = dlg.dialogElement?.querySelector('.iframe-dialog');
    if (box) box.style.maxWidth = 'min(920px, 95vw)';
    const root = dlg.dialogElement?.querySelector('.cc-img-bf-root');
    if (!root) return;
    const applyBtn = [...(dlg.dialogElement?.querySelectorAll('.iframe-dialog-footer button') || [])]
        .find(b => b.textContent?.trim() === '补录到所选');

    const catEl = root.querySelector('[data-el="cat"]');
    const onlyMissingEl = root.querySelector('[data-el="only-missing"]');
    const groupEl = root.querySelector('[data-el="group-filter"]');
    const searchEl = root.querySelector('[data-el="search"]');
    const targetPresetEl = root.querySelector('[data-el="target-preset"]');
    const selCountEl = root.querySelector('[data-el="sel-count"]');
    const statusEl = root.querySelector('[data-el="status"]');
    const gridEl = root.querySelector('[data-el="grid"]');

    const updateApplyState = () => {
        const presetVal = String(targetPresetEl?.value || '').trim();
        if (selCountEl) selCountEl.textContent = `已选 ${selectedKeys.size} 张（当前列表 ${visibleEntries.length} 张）`;
        if (applyBtn) applyBtn.disabled = busy || selectedKeys.size === 0 || !presetVal;
    };

    const rebuildGroupFilter = (allEntries) => {
        if (!groupEl) return;
        const prev = groupEl.value;
        const groups = [...new Set(allEntries.map(it => it.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
        groupEl.innerHTML = [
            '<option value="">全部来源</option>',
            ...groups.map(g => `<option value="${escapeHtml(g)}"${g === prev ? ' selected' : ''}>${escapeHtml(g)}</option>`),
        ].join('');
    };

    const renderGrid = () => {
        if (!gridEl) return;
        if (category === 'character') {
            const chErr = imageCharacterStore.getImageCharacterStoreError?.();
            if (chErr) {
                visibleEntries = [];
                entryByKey = new Map();
                gridEl.innerHTML = `<div style="grid-column:1 / -1;padding:24px;text-align:center;color:var(--danger-color,#ef4444);">角色库读取失败：${escapeHtml(chErr?.message || chErr)}</div>`;
                updateApplyState();
                return;
            }
        } else if (category === 'outfit') {
            const outErr = imageOutfitStore.getImageOutfitStoreError?.();
            if (outErr) {
                visibleEntries = [];
                entryByKey = new Map();
                gridEl.innerHTML = `<div style="grid-column:1 / -1;padding:24px;text-align:center;color:var(--danger-color,#ef4444);">服装库读取失败：${escapeHtml(outErr?.message || outErr)}</div>`;
                updateApplyState();
                return;
            }
        }
        const allEntries = collectEntries();
        entryByKey = new Map(allEntries.map(it => [it.key, it]));
        rebuildGroupFilter(allEntries);
        const onlyMissing = Boolean(onlyMissingEl?.checked);
        const groupFilter = String(groupEl?.value || '').trim();
        const kw = String(searchEl?.value || '').trim().toLowerCase();

        const filtered = allEntries.filter((it) => {
            if (onlyMissing && it.presetId) return false;
            if (groupFilter && it.group !== groupFilter) return false;
            if (kw) {
                const hay = [it.group, it.title, it.sub, it.path, it.presetId].join(' ').toLowerCase();
                if (!hay.includes(kw)) return false;
            }
            return true;
        });
        visibleEntries = filtered;
        const validKeys = new Set(allEntries.map(it => it.key));
        for (const k of [...selectedKeys]) {
            if (!validKeys.has(k)) selectedKeys.delete(k);
        }

        if (filtered.length === 0) {
            gridEl.innerHTML = '<div style="grid-column:1 / -1;padding:24px;text-align:center;opacity:0.7;">当前筛选条件下无图片</div>';
            updateApplyState();
            return;
        }

        gridEl.innerHTML = filtered.map((it) => {
            const checked = selectedKeys.has(it.key);
            const url = toFetchUrl(it.path);
            const presetLabel = it.presetId ? resolvePresetDisplayLabel(it.presetId) : '';
            const badge = presetLabel
                ? `<span style="display:inline-block;padding:0 5px;border-radius:4px;font-size:10px;background:rgba(16,185,129,0.16);border:1px solid rgba(16,185,129,0.35);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(it.presetId)}">${escapeHtml(presetLabel)}</span>`
                : '<span style="display:inline-block;padding:0 5px;border-radius:4px;font-size:10px;background:rgba(245,158,11,0.16);border:1px solid rgba(245,158,11,0.35);color:#f59e0b;">未记录预设</span>';
            return `
                <div class="cc-bf-img-card" data-key="${escapeHtml(it.key)}" style="display:flex;flex-direction:column;gap:4px;padding:6px;border:1px solid ${checked ? 'var(--accent-color,#6366f1)' : 'var(--border-color,rgba(128,128,128,0.28))'};border-radius:6px;cursor:pointer;background:${checked ? 'rgba(99,102,241,0.12)' : 'transparent'};">
                    <div style="position:relative;height:110px;border-radius:4px;overflow:hidden;background:rgba(0,0,0,0.2);">
                        <img loading="lazy" src="${escapeHtml(url)}" alt="${escapeHtml(it.title)}" style="width:100%;height:100%;object-fit:cover;display:block;" />
                        <input type="checkbox" class="cc-bf-img-check" data-key="${escapeHtml(it.key)}"${checked ? ' checked' : ''} style="position:absolute;top:5px;left:5px;width:16px;height:16px;margin:0;cursor:pointer;" />
                    </div>
                    <div style="font-size:11px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(it.title)}">${escapeHtml(it.title)}</div>
                    ${it.sub ? `<div style="font-size:10px;opacity:0.68;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(it.sub)}">${escapeHtml(it.sub)}</div>` : ''}
                    <div>${badge}</div>
                </div>
            `;
        }).join('');
        updateApplyState();
    };

    const handleApply = async () => {
        if (busy) return;
        const targetPresetId = String(targetPresetEl?.value || '').trim();
        if (!targetPresetId || selectedKeys.size === 0) return;
        busy = true;
        updateApplyState();
        if (statusEl) statusEl.textContent = '正在补录预设 ID…';
        try {
            let updated = 0;
            if (category === 'chat') {
                const paths = [...selectedKeys];
                const res = await imageIndexStore.batchUpdateIndexedImagePresets(paths, targetPresetId, { overwrite: true });
                updated = res.updated || 0;
            } else if (category === 'character') {
                const chErr = imageCharacterStore.getImageCharacterStoreError?.();
                if (chErr) throw chErr;
                const byChar = new Map();
                for (const k of selectedKeys) {
                    const entry = entryByKey.get(k);
                    if (!entry?.ownerId || !entry?.path) continue;
                    const p = normalizeMediaPath(entry.path);
                    const arr = byChar.get(entry.ownerId) || [];
                    arr.push(p);
                    byChar.set(entry.ownerId, arr);
                }
                imageCharacterStore.mutateImageCharacterStore((storeDoc) => {
                    for (const ch of (storeDoc.characters || [])) {
                        const paths = byChar.get(ch?.id);
                        if (!paths) continue;
                        ch.avatarPresetMap ||= {};
                        for (const p of paths) {
                            const normP = normalizeMediaPath(p);
                            if (normP && String(ch.avatarPresetMap[normP] || '').trim() !== targetPresetId) {
                                ch.avatarPresetMap[normP] = targetPresetId;
                                updated += 1;
                            }
                            if (normP) {
                                imageIndexStore.setIndexedImageAssetMeta(normP, { presetId: targetPresetId });
                            }
                        }
                    }
                });
                if (updated > 0) await imageCharacterStore.saveImageCharacterStoreNow();
                await imageIndexStore.saveImageIndexNow().catch(() => {});
            } else {
                const outErr = imageOutfitStore.getImageOutfitStoreError?.();
                if (outErr) throw outErr;
                const byOutfit = new Map();
                for (const k of selectedKeys) {
                    const entry = entryByKey.get(k);
                    if (!entry?.ownerId || !entry?.path) continue;
                    const p = normalizeMediaPath(entry.path);
                    const arr = byOutfit.get(entry.ownerId) || [];
                    arr.push(p);
                    byOutfit.set(entry.ownerId, arr);
                }
                imageOutfitStore.mutateImageOutfitStore((storeDoc) => {
                    for (const o of (storeDoc.outfits || [])) {
                        const paths = byOutfit.get(o?.id);
                        if (!paths) continue;
                        o.previewPresetMap ||= {};
                        for (const p of paths) {
                            const normP = normalizeMediaPath(p);
                            if (normP && String(o.previewPresetMap[normP] || '').trim() !== targetPresetId) {
                                o.previewPresetMap[normP] = targetPresetId;
                                updated += 1;
                            }
                            if (normP) {
                                imageIndexStore.setIndexedImageAssetMeta(normP, { presetId: targetPresetId });
                            }
                        }
                    }
                });
                if (updated > 0) await imageOutfitStore.saveImageOutfitStoreNow();
                await imageIndexStore.saveImageIndexNow().catch(() => {});
            }

            selectedKeys.clear();
            const label = resolvePresetDisplayLabel(targetPresetId);
            const msg = `已为 ${updated} 张图片补录预设「${label}」`;
            if (statusEl) statusEl.textContent = msg;
            showToast(doc, msg, 'success');
            onDone?.({ updated, category, presetId: targetPresetId });
            renderGrid();
        } catch (err) {
            const msg = `补录失败：${err?.message || err}`;
            if (statusEl) statusEl.textContent = msg;
            showToast(doc, msg, 'error');
        } finally {
            busy = false;
            updateApplyState();
        }
    };

    gridEl?.addEventListener('click', (e) => {
        const card = e.target?.closest?.('.cc-bf-img-card');
        if (!card) return;
        const key = card.getAttribute('data-key') || '';
        if (!key) return;
        const cb = card.querySelector('input.cc-bf-img-check');
        if (e.target === cb) {
            if (cb.checked) selectedKeys.add(key);
            else selectedKeys.delete(key);
        } else {
            const next = !selectedKeys.has(key);
            if (next) selectedKeys.add(key);
            else selectedKeys.delete(key);
            if (cb) cb.checked = next;
        }
        card.style.borderColor = selectedKeys.has(key) ? 'var(--accent-color,#6366f1)' : 'var(--border-color,rgba(128,128,128,0.28))';
        card.style.background = selectedKeys.has(key) ? 'rgba(99,102,241,0.12)' : 'transparent';
        updateApplyState();
    });

    catEl?.addEventListener('change', () => {
        category = catEl.value === 'character' ? 'character' : (catEl.value === 'outfit' ? 'outfit' : 'chat');
        selectedKeys.clear();
        if (groupEl) groupEl.value = '';
        renderGrid();
    });
    onlyMissingEl?.addEventListener('change', () => renderGrid());
    groupEl?.addEventListener('change', () => renderGrid());
    searchEl?.addEventListener('input', () => renderGrid());
    targetPresetEl?.addEventListener('change', () => updateApplyState());
    root.querySelector('[data-act="sel-all"]')?.addEventListener('click', () => {
        for (const it of visibleEntries) selectedKeys.add(it.key);
        renderGrid();
    });
    root.querySelector('[data-act="sel-clear"]')?.addEventListener('click', () => {
        selectedKeys.clear();
        renderGrid();
    });

    renderGrid();
}
