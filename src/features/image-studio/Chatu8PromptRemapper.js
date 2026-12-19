// src/features/image-studio/Chatu8PromptRemapper.js
// 工具箱弹窗：扫描并批量重映射历史迁移的智绘姬提示词中的角色与服装（原生 <dialog>.showModal()，零 backdrop-filter）。

import { extension_settings } from '../../../../../../extensions.js';
import configManager from '../../singleton/configManager.js';
import { CHATU8_SETTINGS_KEY } from '../../services/image/presetResolverCore.js';
import {
    listRealCharacters,
    fetchChatListForCharacter,
    getCurrentChatInfo,
} from '../../core/foreignChatData.js';
import {
    ready as charStoreReady,
    getImageCharacterStore,
} from '../../singleton/imageCharacterStore.js';
import {
    ready as outfitStoreReady,
    getImageOutfitStore,
} from '../../singleton/imageOutfitStore.js';
import {
    scanMigratedSlotsForRemap,
    applyChatu8RemapToMessages,
} from '../../services/image/chatu8PromptRemapperCore.js';
import {
    fetchHistoryChatWithMeta,
    saveHistoryChatWithMeta,
} from './Chatu8ChatMigrator.js';
import { renderInlineImagesForMessage } from '../../core/context-ui/inlineImageRenderer.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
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

function mergeScanResults(scans) {
    const charMap = new Map();
    const outfitMap = new Map();
    let slotCount = 0;

    for (const s of scans) {
        slotCount += s.slotCount || 0;
        for (const it of (s.charItems || [])) {
            if (!charMap.has(it.rawName)) {
                charMap.set(it.rawName, { ...it });
            } else {
                charMap.get(it.rawName).count += it.count;
            }
        }
        for (const it of (s.outfitItems || [])) {
            if (!outfitMap.has(it.rawName)) {
                outfitMap.set(it.rawName, { ...it });
            } else {
                outfitMap.get(it.rawName).count += it.count;
            }
        }
    }

    const sortByCountDesc = (a, b) => (b.count - a.count) || a.rawName.localeCompare(b.rawName, 'zh-CN');
    return {
        slotCount,
        charItems: [...charMap.values()].sort(sortByCountDesc),
        outfitItems: [...outfitMap.values()].sort(sortByCountDesc),
    };
}

/**
 * 打开迁移提示词重映射弹窗（角色 & 服装）
 * @param {Document} doc
 * @param {{ onSummary?: (msg: string, isErr?: boolean) => void }} [options]
 */
export async function openChatu8PromptRemapper(doc, { onSummary } = {}) {
    if (!doc || !doc.body) return;
    await Promise.all([charStoreReady().catch(() => {}), outfitStoreReady().catch(() => {})]);

    doc.querySelector('dialog.np-chatu8-remap-dialog')?.remove();

    const charStore = getImageCharacterStore();
    const outfitStore = getImageOutfitStore();
    const characters = Array.isArray(charStore.characters) ? charStore.characters : [];
    const outfits = Array.isArray(outfitStore.outfits) ? outfitStore.outfits : [];
    const chatu8Cfg = readChatu8ConfigSafe();
    const defaultSize = configManager.getImageConfig()?.nai?.defaultSize || '832x1216';

    let currentScope = 'current';
    let lastScan = null;
    const selectedCharMap = {};
    const selectedOutfitMap = {};
    let busy = false;

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-chatu8-import-dialog np-chatu8-remap-dialog';
    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>重映射迁移提示词（角色 / 服装）</h3>
                <div class="np-field-dialog-sub">扫描含智绘姬原提示词的迁移槽位，去重列出角色与服装名；应用后补齐 <code>ref</code> 与三维状态，并保留全部既有图片、锚点与原提示词。</div>
            </div>
            <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="np-field-dialog-body">
            <div class="np-chatu8-import-controls">
                <div class="form-group form-stacked">
                    <label>扫描范围</label>
                    <select data-opt="scope">
                        <option value="current" selected>当前打开聊天（推荐）</option>
                        <option value="all">全部历史聊天（需二次确认）</option>
                    </select>
                </div>
                <div class="form-group form-stacked" style="justify-content:flex-end;">
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                        <input type="checkbox" data-opt="include-remapped" />
                        <span>允许重新映射已处理过的槽位</span>
                    </label>
                </div>
                <div class="form-group form-stacked" style="justify-content:flex-end;align-items:flex-end;">
                    <button type="button" class="btn-secondary" data-act="scan">重新扫描</button>
                </div>
            </div>

            <div data-el="status" style="font-size:12px;opacity:0.8;margin:4px 0;"></div>

            <div data-el="tables" style="display:flex;flex-direction:column;gap:12px;">
                <div>
                    <div class="form-section-title" style="margin:4px 0 6px;">角色映射（去重）</div>
                    <div class="np-chatu8-import-list" data-el="char-list" style="max-height:200px;"></div>
                </div>
                <div>
                    <div class="form-section-title" style="margin:4px 0 6px;">服装映射（去重）</div>
                    <div class="np-chatu8-import-list" data-el="outfit-list" style="max-height:200px;"></div>
                </div>
            </div>
        </div>
        <div class="np-field-dialog-foot">
            <div class="np-field-dialog-foot-left">
                <span data-el="progress" style="font-size:12px;opacity:0.8;"></span>
            </div>
            <div class="np-field-dialog-foot-right">
                <button type="button" class="btn-secondary" data-act="cancel">取消</button>
                <button type="button" class="btn-primary" data-act="apply" disabled>应用重映射</button>
            </div>
        </div>
    `;

    const scopeSel = dialog.querySelector('[data-opt="scope"]');
    const includeRemappedCb = dialog.querySelector('[data-opt="include-remapped"]');
    const statusEl = dialog.querySelector('[data-el="status"]');
    const progressEl = dialog.querySelector('[data-el="progress"]');
    const charListEl = dialog.querySelector('[data-el="char-list"]');
    const outfitListEl = dialog.querySelector('[data-el="outfit-list"]');
    const scanBtn = dialog.querySelector('[data-act="scan"]');
    const applyBtn = dialog.querySelector('[data-act="apply"]');

    const setBusy = (nextBusy, text = '') => {
        busy = nextBusy;
        if (scanBtn) scanBtn.disabled = nextBusy;
        if (scopeSel) scopeSel.disabled = nextBusy;
        if (applyBtn) applyBtn.disabled = nextBusy || !lastScan || lastScan.slotCount === 0;
        if (progressEl) progressEl.textContent = text;
    };

    const renderTables = () => {
        if (!lastScan || lastScan.slotCount === 0) {
            if (charListEl) charListEl.innerHTML = '<div class="np-char-list-empty">未检测到待重映射的智绘姬迁移槽位。</div>';
            if (outfitListEl) outfitListEl.innerHTML = '<div class="np-char-list-empty">无。</div>';
            if (applyBtn) applyBtn.disabled = true;
            return;
        }

        if (charListEl) {
            if (lastScan.charItems.length === 0) {
                charListEl.innerHTML = '<div class="np-char-list-empty">未提取到角色名线索。</div>';
            } else {
                charListEl.innerHTML = lastScan.charItems.map((it) => {
                    const chosen = selectedCharMap[it.rawName] ?? it.suggestedCharId ?? '';
                    selectedCharMap[it.rawName] = chosen;
                    const opts = [
                        `<option value=""${!chosen ? ' selected' : ''}>暂不绑定（保留原标签）</option>`,
                        ...characters.map(c => `<option value="${escapeHtml(c.id)}"${chosen === c.id ? ' selected' : ''}>${escapeHtml(c.group ? `[${c.group}] ` : '')}${escapeHtml(c.name)}</option>`),
                    ].join('');
                    return `
                        <div class="np-chatu8-import-item" style="justify-content:space-between;align-items:center;gap:10px;">
                            <div style="min-width:0;flex:1;">
                                <div class="np-chatu8-import-head">
                                    <strong>${escapeHtml(it.rawName)}</strong>
                                    <span class="np-bind-badge">${it.count} 次</span>
                                    ${it.suggestedCharId ? '<span class="np-bind-badge">已自动推荐</span>' : '<span class="np-bind-badge is-dangling">未匹配</span>'}
                                </div>
                                ${it.sample ? `<div class="np-chatu8-import-tags" style="opacity:0.7;">${escapeHtml(it.sample)}</div>` : ''}
                            </div>
                            <select data-kind="char" data-raw="${escapeHtml(it.rawName)}" style="max-width:200px;min-width:140px;font-size:12px;">${opts}</select>
                        </div>
                    `;
                }).join('');
                charListEl.querySelectorAll('select[data-kind="char"]').forEach((sel) => {
                    sel.addEventListener('change', () => {
                        selectedCharMap[sel.getAttribute('data-raw')] = sel.value;
                    });
                });
            }
        }

        if (outfitListEl) {
            if (lastScan.outfitItems.length === 0) {
                outfitListEl.innerHTML = '<div class="np-char-list-empty">未提取到服装名线索。</div>';
            } else {
                outfitListEl.innerHTML = lastScan.outfitItems.map((it) => {
                    const chosen = selectedOutfitMap[it.rawName] ?? it.suggestedOutfitId ?? '';
                    selectedOutfitMap[it.rawName] = chosen;
                    const opts = [
                        `<option value=""${!chosen ? ' selected' : ''}>默认（跟随角色默认服装）</option>`,
                        `<option value="none"${chosen === 'none' ? ' selected' : ''}>无服装 (outfit:none)</option>`,
                        ...outfits.map(o => `<option value="${escapeHtml(o.id)}"${chosen === o.id ? ' selected' : ''}>${escapeHtml(o.group ? `[${o.group}] ` : '')}${escapeHtml(o.name)}</option>`),
                    ].join('');
                    return `
                        <div class="np-chatu8-import-item" style="justify-content:space-between;align-items:center;gap:10px;">
                            <div style="min-width:0;flex:1;">
                                <div class="np-chatu8-import-head">
                                    <strong>${escapeHtml(it.rawName)}</strong>
                                    <span class="np-bind-badge">${it.count} 次</span>
                                    ${it.suggestedOutfitId ? '<span class="np-bind-badge">已自动推荐</span>' : '<span class="np-bind-badge is-dangling">未匹配</span>'}
                                </div>
                            </div>
                            <select data-kind="outfit" data-raw="${escapeHtml(it.rawName)}" style="max-width:200px;min-width:140px;font-size:12px;">${opts}</select>
                        </div>
                    `;
                }).join('');
                outfitListEl.querySelectorAll('select[data-kind="outfit"]').forEach((sel) => {
                    sel.addEventListener('change', () => {
                        selectedOutfitMap[sel.getAttribute('data-raw')] = sel.value;
                    });
                });
            }
        }

        if (applyBtn) applyBtn.disabled = false;
    };

    const runScan = async () => {
        if (busy) return;
        const scope = scopeSel?.value === 'all' ? 'all' : 'current';
        const includeRemapped = Boolean(includeRemappedCb?.checked);

        if (scope === 'all') {
            const ok = await confirmWithDialog(doc, '扫描全部历史聊天会依次读取所有角色卡的聊天文件，耗时可能较长。是否继续？', {
                title: '确认扫描全部聊天',
                confirmText: '开始扫描',
            });
            if (!ok) {
                if (scopeSel) scopeSel.value = currentScope;
                return;
            }
        }

        currentScope = scope;
        setBusy(true, '正在扫描…');
        Object.keys(selectedCharMap).forEach(k => delete selectedCharMap[k]);
        Object.keys(selectedOutfitMap).forEach(k => delete selectedOutfitMap[k]);

        try {
            const scanOpts = {
                characters,
                outfits,
                chatu8CharacterPresets: chatu8Cfg?.characterPresets || null,
                chatu8OutfitPresets: chatu8Cfg?.outfitPresets || null,
                includeRemapped,
            };
            const ctx = getStContextSafe();
            if (scope === 'current') {
                const messages = Array.isArray(ctx?.chat) ? ctx.chat : [];
                lastScan = scanMigratedSlotsForRemap(messages, scanOpts);
                if (statusEl) {
                    statusEl.textContent = `当前聊天共扫描到 ${lastScan.slotCount} 个待重映射槽位、${lastScan.charItems.length} 个角色线索、${lastScan.outfitItems.length} 个服装线索。`;
                }
            } else {
                const allChars = listRealCharacters();
                const scans = [];
                let chatTotal = 0;
                for (let ci = 0; ci < allChars.length; ci++) {
                    const chObj = allChars[ci];
                    if (progressEl) progressEl.textContent = `扫描角色 ${ci + 1}/${allChars.length}：${chObj.name}`;
                    const files = await fetchChatListForCharacter(chObj.avatar).catch(() => []);
                    for (const f of files) {
                        const fileName = f?.file_name || f;
                        if (!fileName) continue;
                        chatTotal += 1;
                        try {
                            const { messages } = await fetchHistoryChatWithMeta(chObj, fileName);
                            const r = scanMigratedSlotsForRemap(messages, scanOpts);
                            if (r.slotCount > 0) scans.push(r);
                        } catch {
                            // 单文件失败跳过
                        }
                    }
                }
                lastScan = mergeScanResults(scans);
                if (statusEl) {
                    statusEl.textContent = `已扫描 ${chatTotal} 个聊天文件，共发现 ${lastScan.slotCount} 个待重映射槽位、${lastScan.charItems.length} 个角色线索、${lastScan.outfitItems.length} 个服装线索。`;
                }
            }
            renderTables();
        } catch (err) {
            errorLog('[Chatu8PromptRemapper] 扫描失败:', err);
            showToast(doc, `扫描失败：${err?.message || err}`, 'error');
        } finally {
            setBusy(false, '');
        }
    };

    const close = () => {
        try { if (dialog.open) dialog.close(); } catch { /* 忽略 */ }
        dialog.remove();
    };

    scanBtn?.addEventListener('click', runScan);
    scopeSel?.addEventListener('change', runScan);
    includeRemappedCb?.addEventListener('change', runScan);
    dialog.querySelectorAll('[data-act="close"], [data-act="cancel"]').forEach(b => b.addEventListener('click', close));
    dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });

    applyBtn?.addEventListener('click', async () => {
        if (busy || !lastScan || lastScan.slotCount === 0) return;
        const includeRemapped = Boolean(includeRemappedCb?.checked);

        if (currentScope === 'all') {
            const ok = await confirmWithDialog(doc, '即将批量修改全部包含待重映射迁移槽位的历史聊天文件（保留原有图片与原提示词）。是否继续？', {
                title: '确认批量重映射',
                confirmText: '确认应用',
            });
            if (!ok) return;
        }

        setBusy(true, '正在应用重映射…');
        try {
            const ctx = getStContextSafe();
            let totalChangedSlots = 0;
            let totalChangedPlans = 0;
            let totalChangedChats = 0;

            if (currentScope === 'current') {
                const messages = Array.isArray(ctx?.chat) ? ctx.chat : [];
                const res = applyChatu8RemapToMessages(messages, {
                    charMap: selectedCharMap,
                    outfitMap: selectedOutfitMap,
                    characters,
                    outfits,
                    defaultSize,
                    includeRemapped,
                });
                totalChangedSlots = res.changedSlots;
                totalChangedPlans = res.changedPlans;
                if (res.changedSlots > 0) {
                    totalChangedChats = 1;
                    await ctx?.saveChat?.();
                    for (let i = 0; i < messages.length; i++) {
                        try { renderInlineImagesForMessage(i); } catch { /* 忽略 */ }
                    }
                }
            } else {
                const curInfo = getCurrentChatInfo();
                const allChars = listRealCharacters();
                for (let ci = 0; ci < allChars.length; ci++) {
                    const chObj = allChars[ci];
                    if (progressEl) progressEl.textContent = `写回角色 ${ci + 1}/${allChars.length}：${chObj.name}`;
                    const files = await fetchChatListForCharacter(chObj.avatar).catch(() => []);
                    for (const f of files) {
                        const fileName = f?.file_name || f;
                        if (!fileName) continue;
                        const isCurrent = Boolean(
                            curInfo?.chatFile
                            && (fileName === curInfo.chatFile || fileName.replace(/\.jsonl$/i, '') === curInfo.chatFile.replace(/\.jsonl$/i, ''))
                            && chObj.avatar === curInfo.avatar,
                        );
                        try {
                            if (isCurrent && Array.isArray(ctx?.chat)) {
                                const res = applyChatu8RemapToMessages(ctx.chat, {
                                    charMap: selectedCharMap,
                                    outfitMap: selectedOutfitMap,
                                    characters,
                                    outfits,
                                    defaultSize,
                                    includeRemapped,
                                });
                                if (res.changedSlots > 0) {
                                    totalChangedSlots += res.changedSlots;
                                    totalChangedPlans += res.changedPlans;
                                    totalChangedChats += 1;
                                    await ctx?.saveChat?.();
                                    for (let i = 0; i < ctx.chat.length; i++) {
                                        try { renderInlineImagesForMessage(i); } catch { /* 忽略 */ }
                                    }
                                }
                            } else {
                                const { meta, messages } = await fetchHistoryChatWithMeta(chObj, fileName);
                                const res = applyChatu8RemapToMessages(messages, {
                                    charMap: selectedCharMap,
                                    outfitMap: selectedOutfitMap,
                                    characters,
                                    outfits,
                                    defaultSize,
                                    includeRemapped,
                                });
                                if (res.changedSlots > 0) {
                                    await saveHistoryChatWithMeta(chObj, fileName, meta, messages);
                                    totalChangedSlots += res.changedSlots;
                                    totalChangedPlans += res.changedPlans;
                                    totalChangedChats += 1;
                                }
                            }
                        } catch (e) {
                            errorLog('[Chatu8PromptRemapper] 写回失败:', fileName, e);
                        }
                    }
                }
            }

            const summary = `迁移提示词重映射完成：更新 ${totalChangedChats} 个聊天、${totalChangedPlans} 个方案、${totalChangedSlots} 个槽位。`;
            showToast(doc, summary, 'success');
            onSummary?.(summary, false);
            close();
        } catch (err) {
            errorLog('[Chatu8PromptRemapper] 应用失败:', err);
            const msg = `应用重映射失败：${err?.message || err}`;
            showToast(doc, msg, 'error');
            onSummary?.(msg, true);
        } finally {
            setBusy(false, '');
        }
    });

    doc.body.appendChild(dialog);
    dialog.showModal();
    await runScan();
}
