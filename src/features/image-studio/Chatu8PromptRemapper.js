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
import {
    syncChatToImageIndex,
    syncCurrentOpenChatToImageIndex,
} from '../../singleton/imageIndexStore.js';
import { renderInlineImagesForMessage } from '../../core/context-ui/inlineImageRenderer.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';
import { errorLog } from '../../utils/logger.js';
import externalChatStore from '../../singleton/externalChatStore.js';

const ALL_CHARS_SENTINEL = '__ALL_CHARS__';
const ALL_CHAR_CHATS_SENTINEL = '__ALL_CHAR_CHATS__';
const CURRENT_CHAT_SENTINEL = '__CURRENT_CHAT__';

function stripJsonlExt(name) {
    return String(name ?? '').trim().replace(/\.jsonl$/i, '');
}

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

    const ctx = getStContextSafe();
    const curInfo = getCurrentChatInfo();
    const realChars = listRealCharacters();
    const hasLiveChat = Array.isArray(ctx?.chat) && ctx.chat.length > 0;
    const charNames = realChars.map(c => c.name).filter(Boolean);
    if (hasLiveChat && curInfo.charName && !charNames.includes(curInfo.charName)) {
        charNames.unshift(curInfo.charName);
    }

    let selectedCharVal = (hasLiveChat && curInfo.charName)
        ? curInfo.charName
        : (charNames[0] || ALL_CHARS_SENTINEL);
    let selectedChatVal = ALL_CHAR_CHATS_SENTINEL;
    let charHistoryFiles = [];
    let lastScan = null;
    const selectedCharMap = {};
    const selectedOutfitMap = {};
    let busy = false;

    const charOptionsHtml = [
        ...charNames.map(name => (
            `<option value="${escapeHtml(name)}"${name === selectedCharVal ? ' selected' : ''}>${escapeHtml(name)}</option>`
        )),
        `<option value="${ALL_CHARS_SENTINEL}"${selectedCharVal === ALL_CHARS_SENTINEL ? ' selected' : ''}>全部角色（需二次确认）</option>`,
    ].join('');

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
            <div class="np-chatu8-import-controls" style="grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));">
                <div class="form-group form-stacked">
                    <label>目标角色</label>
                    <select data-opt="char">${charOptionsHtml}</select>
                </div>
                <div class="form-group form-stacked" data-wrap="chat-file">
                    <label>目标聊天</label>
                    <select data-opt="chat-file"></select>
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

    const charSel = dialog.querySelector('[data-opt="char"]');
    const chatSel = dialog.querySelector('[data-opt="chat-file"]');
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
        if (charSel) charSel.disabled = nextBusy;
        if (chatSel) chatSel.disabled = nextBusy || selectedCharVal === ALL_CHARS_SENTINEL || !selectedChatVal;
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

    const collectTargetJobs = async () => {
        const jobs = [];
        const liveCtx = getStContextSafe();
        const liveBase = stripJsonlExt(curInfo.chatFile);
        const isLiveChatOpen = Array.isArray(liveCtx?.chat) && liveCtx.chat.length > 0;

        if (selectedCharVal === ALL_CHARS_SENTINEL) {
            for (const chObj of realChars) {
                const isLiveChar = Boolean(isLiveChatOpen && curInfo.charName && curInfo.charName === chObj.name);
                const list = await fetchChatListForCharacter(chObj.name).catch(() => []);
                const names = list.map(it => it?.name).filter(Boolean);
                if (isLiveChar) {
                    jobs.push({ charName: chObj.name, charObj: chObj, chatFile: liveBase || curInfo.chatFile || 'current', isCurrent: true });
                }
                for (const name of names) {
                    if (isLiveChar && stripJsonlExt(name) === liveBase) continue;
                    jobs.push({ charName: chObj.name, charObj: chObj, chatFile: name, isCurrent: false });
                }
            }
            return jobs;
        }

        const charObj = realChars.find(c => c.name === selectedCharVal) || null;
        const isLiveChar = Boolean(isLiveChatOpen && curInfo.charName && curInfo.charName === selectedCharVal);
        if (selectedChatVal === ALL_CHAR_CHATS_SENTINEL) {
            if (isLiveChar) {
                jobs.push({ charName: selectedCharVal, charObj, chatFile: liveBase || curInfo.chatFile || 'current', isCurrent: true });
            }
            for (const name of charHistoryFiles) {
                if (isLiveChar && stripJsonlExt(name) === liveBase) continue;
                jobs.push({ charName: selectedCharVal, charObj, chatFile: name, isCurrent: false });
            }
        } else if (selectedChatVal === CURRENT_CHAT_SENTINEL && isLiveChar) {
            jobs.push({ charName: selectedCharVal, charObj, chatFile: liveBase || curInfo.chatFile || 'current', isCurrent: true });
        } else if (selectedChatVal && charObj) {
            jobs.push({ charName: selectedCharVal, charObj, chatFile: selectedChatVal, isCurrent: false });
        }
        return jobs;
    };

    const runScan = async ({ confirmAllChars = true } = {}) => {
        if (busy) return;
        const includeRemapped = Boolean(includeRemappedCb?.checked);

        if (selectedCharVal === ALL_CHARS_SENTINEL && confirmAllChars) {
            const ok = await confirmWithDialog(doc, {
                title: '确认扫描全部角色',
                message: '扫描全部角色会依次读取所有角色卡的历史聊天文件，耗时可能较长。是否继续？',
                confirmText: '开始扫描',
            });
            if (!ok) return;
        }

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
            const liveCtx = getStContextSafe();
            const jobs = await collectTargetJobs();
            const scans = [];
            let failedChats = 0;

            for (let i = 0; i < jobs.length; i++) {
                const job = jobs[i];
                if (progressEl && jobs.length > 1) {
                    progressEl.textContent = `扫描 ${i + 1}/${jobs.length}：${job.charName} / ${job.chatFile}`;
                }
                try {
                    if (job.isCurrent && Array.isArray(liveCtx?.chat)) {
                        const r = scanMigratedSlotsForRemap(externalChatStore.getHydratedCurrentChatMessages(), scanOpts);
                        if (r.slotCount > 0) scans.push(r);
                    } else if (job.charObj) {
                        const { messages } = await fetchHistoryChatWithMeta(job.charObj, job.chatFile);
                        const r = scanMigratedSlotsForRemap(messages, scanOpts);
                        if (r.slotCount > 0) scans.push(r);
                    }
                } catch (err) {
                    failedChats += 1;
                    errorLog('[Chatu8PromptRemapper] 扫描聊天失败:', job.charName, job.chatFile, err);
                }
            }

            lastScan = mergeScanResults(scans);
            if (statusEl) {
                const scopeLabel = selectedCharVal === ALL_CHARS_SENTINEL
                    ? `全部角色（${jobs.length} 个聊天）`
                    : (selectedChatVal === ALL_CHAR_CHATS_SENTINEL
                        ? `${selectedCharVal} 全部聊天（${jobs.length} 个）`
                        : (selectedChatVal === CURRENT_CHAT_SENTINEL ? `${selectedCharVal} / 当前聊天` : `${selectedCharVal} / ${selectedChatVal || '未选择'}`));
                statusEl.textContent = `范围「${scopeLabel}」共扫描到 ${lastScan.slotCount} 个待重映射槽位、${lastScan.charItems.length} 个角色线索、${lastScan.outfitItems.length} 个服装线索。`
                    + (failedChats > 0 ? `（${failedChats} 个聊天读取失败已跳过）` : '');
            }
            renderTables();
        } catch (err) {
            errorLog('[Chatu8PromptRemapper] 扫描失败:', err);
            showToast(doc, `扫描失败：${err?.message || err}`, 'error');
        } finally {
            setBusy(false, '');
        }
    };

    const populateChatsForChar = async (charVal, { preferCurrent = false, autoScan = true } = {}) => {
        selectedCharVal = charVal;
        charHistoryFiles = [];

        if (charVal === ALL_CHARS_SENTINEL) {
            selectedChatVal = ALL_CHAR_CHATS_SENTINEL;
            if (chatSel) {
                chatSel.innerHTML = `<option value="${ALL_CHAR_CHATS_SENTINEL}" selected>全部历史聊天（所有角色卡）</option>`;
                chatSel.disabled = true;
            }
            if (autoScan) await runScan({ confirmAllChars: true });
            return;
        }

        const isLiveChar = Boolean(hasLiveChat && curInfo.charName && curInfo.charName === charVal);
        const curBase = stripJsonlExt(curInfo.chatFile);
        if (chatSel) {
            chatSel.disabled = true;
            chatSel.innerHTML = '<option value="">加载列表中…</option>';
        }
        let fetchedNames = [];
        try {
            const list = await fetchChatListForCharacter(charVal);
            fetchedNames = list.map(it => it?.name).filter(Boolean);
        } catch (err) {
            if (!isLiveChar) {
                if (chatSel) chatSel.innerHTML = '<option value="">（读取聊天列表失败）</option>';
                selectedChatVal = '';
                lastScan = mergeScanResults([]);
                renderTables();
                showToast(doc, `读取聊天列表失败：${err?.message || err}`, 'error');
                return;
            }
        }

        const otherHistory = fetchedNames.filter(n => !(isLiveChar && stripJsonlExt(n) === curBase));
        charHistoryFiles = otherHistory;
        const totalCount = (isLiveChar ? 1 : 0) + otherHistory.length;

        if (chatSel) {
            if (totalCount === 0) {
                chatSel.innerHTML = '<option value="">（该角色无历史聊天）</option>';
                chatSel.disabled = true;
                selectedChatVal = '';
            } else {
                const opts = [];
                opts.push(`<option value="${ALL_CHAR_CHATS_SENTINEL}">该角色全部聊天（共 ${totalCount} 个）</option>`);
                if (isLiveChar) {
                    opts.push(`<option value="${CURRENT_CHAT_SENTINEL}">当前打开的聊天（${escapeHtml(curInfo.chatFile || '实时聊天')}）</option>`);
                }
                for (const name of otherHistory) {
                    opts.push(`<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`);
                }
                chatSel.innerHTML = opts.join('');
                chatSel.disabled = false;
                selectedChatVal = (preferCurrent && isLiveChar) ? CURRENT_CHAT_SENTINEL : ALL_CHAR_CHATS_SENTINEL;
                chatSel.value = selectedChatVal;
            }
        }
        if (autoScan) await runScan({ confirmAllChars: false });
    };

    const close = () => {
        try { if (dialog.open) dialog.close(); } catch { /* 忽略 */ }
        dialog.remove();
    };

    scanBtn?.addEventListener('click', () => runScan({ confirmAllChars: true }));
    charSel?.addEventListener('change', () => {
        populateChatsForChar(charSel.value || ALL_CHARS_SENTINEL, { preferCurrent: false, autoScan: true });
    });
    chatSel?.addEventListener('change', () => {
        selectedChatVal = chatSel.value || '';
        runScan({ confirmAllChars: false });
    });
    includeRemappedCb?.addEventListener('change', () => runScan({ confirmAllChars: false }));
    dialog.querySelectorAll('[data-act="close"], [data-act="cancel"]').forEach(b => b.addEventListener('click', close));
    dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });

    applyBtn?.addEventListener('click', async () => {
        if (busy || !lastScan || lastScan.slotCount === 0) return;
        const includeRemapped = Boolean(includeRemappedCb?.checked);

        const isMultiChat = selectedCharVal === ALL_CHARS_SENTINEL || selectedChatVal === ALL_CHAR_CHATS_SENTINEL;
        if (isMultiChat) {
            const targetDesc = selectedCharVal === ALL_CHARS_SENTINEL
                ? '全部角色的包含待重映射槽位的历史聊天文件'
                : `「${selectedCharVal}」的全部聊天文件`;
            const ok = await confirmWithDialog(doc, {
                title: '确认批量重映射',
                message: `即将批量修改${targetDesc}（保留原有图片与原提示词）。是否继续？`,
                confirmText: '确认应用',
            });
            if (!ok) return;
        }

        setBusy(true, '正在应用重映射…');
        try {
            const liveCtx = getStContextSafe();
            const jobs = await collectTargetJobs();
            let totalChangedSlots = 0;
            let totalChangedPlans = 0;
            let totalChangedChats = 0;

            for (let i = 0; i < jobs.length; i++) {
                const job = jobs[i];
                if (progressEl && jobs.length > 1) {
                    progressEl.textContent = `写回 ${i + 1}/${jobs.length}：${job.charName} / ${job.chatFile}`;
                }
                try {
                    if (job.isCurrent && Array.isArray(liveCtx?.chat)) {
                        const isExtLive = externalChatStore.isCurrentChatExternal();
                        const targetMsgs = isExtLive
                            ? externalChatStore.getHydratedCurrentChatMessages().map(m => (
                                m?.ccore?.generators ? { ...m, ccore: { ...m.ccore, generators: JSON.parse(JSON.stringify(m.ccore.generators)) } } : m
                            ))
                            : liveCtx.chat;
                        const res = applyChatu8RemapToMessages(targetMsgs, {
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
                            if (isExtLive) {
                                await externalChatStore.commitHydratedCurrentChatDiff(targetMsgs);
                            } else {
                                await liveCtx?.saveChat?.();
                            }
                            for (let m = 0; m < liveCtx.chat.length; m++) {
                                try { renderInlineImagesForMessage(m); } catch { /* 忽略 */ }
                            }
                            try { syncCurrentOpenChatToImageIndex(); } catch { /* 忽略 */ }
                        }
                    } else if (job.charObj) {
                        const { meta, messages } = await fetchHistoryChatWithMeta(job.charObj, job.chatFile);
                        const res = applyChatu8RemapToMessages(messages, {
                            charMap: selectedCharMap,
                            outfitMap: selectedOutfitMap,
                            characters,
                            outfits,
                            defaultSize,
                            includeRemapped,
                        });
                        if (res.changedSlots > 0) {
                            await saveHistoryChatWithMeta(job.charObj, job.chatFile, meta, messages);
                            try {
                                syncChatToImageIndex({
                                    charName: job.charName,
                                    chatName: job.chatFile,
                                    messages,
                                });
                            } catch { /* 忽略 */ }
                            totalChangedSlots += res.changedSlots;
                            totalChangedPlans += res.changedPlans;
                            totalChangedChats += 1;
                        }
                    }
                } catch (e) {
                    errorLog('[Chatu8PromptRemapper] 写回失败:', job.charName, job.chatFile, e);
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
    await populateChatsForChar(selectedCharVal, {
        preferCurrent: hasLiveChat && curInfo.charName === selectedCharVal,
        autoScan: selectedCharVal !== ALL_CHARS_SENTINEL,
    });
}
