// src/features/image-studio/MediaIndexRebuilder.js
// 工具箱弹窗：按角色或按聊天重建持久化媒体索引（v2 多引用 refs），
// 直接从消息内已落库的配图方案（msg.ccore.generators.images / 番外 versionObj.images）回填，
// 不依赖正文中的旧 <image> 标记，且不改动任何聊天正文或图片文件。

import {
    listRealCharacters,
    fetchChatListForCharacter,
    getCurrentChatInfo,
} from '../../core/foreignChatData.js';
import { scanChatsToImageIndex } from '../../singleton/imageIndexStore.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';
import { errorLog } from '../../utils/logger.js';

const ALL_CHARS_SENTINEL = '__ALL_CHARS__';
const ALL_CHAR_CHATS_SENTINEL = '__ALL_CHAR_CHATS__';
const CURRENT_CHAT_SENTINEL = '__CURRENT_CHAT__';

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function stripJsonlExt(name) {
    return String(name ?? '').trim().replace(/\.jsonl$/i, '');
}

function getStContextSafe() {
    try {
        return globalThis.SillyTavern?.getContext?.() || null;
    } catch {
        return null;
    }
}

/**
 * 打开「按角色 / 按聊天重建媒体索引」弹窗（目标角色与目标聊天双下拉常显）
 * @param {Document} doc
 * @param {Object} [options]
 * @param {(result: Object) => void} [options.onRebuilt]
 * @param {(msg: string, isError?: boolean) => void} [options.onSummary]
 */
export async function openMediaIndexRebuilder(doc, { onRebuilt, onSummary } = {}) {
    if (!doc || !doc.body) return;

    const ctx = getStContextSafe();
    const curInfo = getCurrentChatInfo();
    const realChars = listRealCharacters();
    const hasLiveChat = Array.isArray(ctx?.chat) && ctx.chat.length > 0;
    const charNames = realChars.map(c => c.name).filter(Boolean);
    if (hasLiveChat && curInfo.charName && !charNames.includes(curInfo.charName)) {
        charNames.unshift(curInfo.charName);
    }

    if (charNames.length === 0) {
        const msg = '未检测到可用角色卡，无法重建媒体索引。';
        showToast(doc, msg, 'warning');
        onSummary?.(msg, true);
        return;
    }

    doc.querySelector('dialog.np-media-index-rebuild-dialog')?.remove();

    let selectedCharVal = (hasLiveChat && curInfo.charName)
        ? curInfo.charName
        : (charNames[0] || ALL_CHARS_SENTINEL);
    let selectedChatVal = ALL_CHAR_CHATS_SENTINEL;
    let busy = false;

    const charOptionsHtml = [
        ...charNames.map(name => (
            `<option value="${escapeHtml(name)}"${name === selectedCharVal ? ' selected' : ''}>${escapeHtml(name)}</option>`
        )),
        `<option value="${ALL_CHARS_SENTINEL}"${selectedCharVal === ALL_CHARS_SENTINEL ? ' selected' : ''}>全部角色（需二次确认）</option>`,
    ].join('');

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-chatu8-import-dialog np-media-index-rebuild-dialog';
    dialog.style.width = 'min(580px, 92vw)';
    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>重建媒体索引（按角色 / 聊天）</h3>
                <div class="np-field-dialog-sub">直接从消息内已存的配图槽位回填 v2 多引用索引，即使正文旧标记已清理也完全有效。</div>
            </div>
            <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="np-field-dialog-body" style="display:flex;flex-direction:column;gap:12px;">
            <div class="np-chatu8-import-controls" style="grid-template-columns: repeat(2, minmax(0, 1fr));">
                <div class="form-group form-stacked">
                    <label>目标角色</label>
                    <select data-opt="char">${charOptionsHtml}</select>
                </div>
                <div class="form-group form-stacked">
                    <label>目标聊天</label>
                    <select data-opt="chat-file"></select>
                </div>
            </div>
            <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;">
                <input type="checkbox" data-opt="prune-deleted" checked />
                <span>同步清理所选角色已删除聊天的失效索引（仅在扫整角色或全部角色且无失败时生效）</span>
            </label>
            <div data-el="status" style="font-size:12px;color:var(--text-secondary,#6b7280);min-height:18px;">请选择目标范围后点击「开始重建索引」。</div>
        </div>
        <div class="np-field-dialog-foot">
            <div class="np-field-dialog-foot-left">
                <span style="font-size:12px;color:var(--text-muted,#6b7280);">不会改动任何聊天正文或图片文件</span>
            </div>
            <div class="np-field-dialog-foot-right">
                <button type="button" class="btn-secondary" data-act="cancel">取消</button>
                <button type="button" class="btn-primary" data-act="run">开始重建索引</button>
            </div>
        </div>
    `;

    const charSel = dialog.querySelector('[data-opt="char"]');
    const chatSel = dialog.querySelector('[data-opt="chat-file"]');
    const pruneCb = dialog.querySelector('[data-opt="prune-deleted"]');
    const statusEl = dialog.querySelector('[data-el="status"]');
    const runBtn = dialog.querySelector('[data-act="run"]');

    const syncPruneState = () => {
        if (!pruneCb) return;
        const canPrune = selectedCharVal === ALL_CHARS_SENTINEL || selectedChatVal === ALL_CHAR_CHATS_SENTINEL;
        pruneCb.disabled = busy || !canPrune;
    };

    const setBusy = (nextBusy) => {
        busy = nextBusy;
        if (charSel) charSel.disabled = nextBusy;
        if (chatSel) chatSel.disabled = nextBusy || selectedCharVal === ALL_CHARS_SENTINEL || !selectedChatVal;
        if (runBtn) runBtn.disabled = nextBusy || (selectedCharVal !== ALL_CHARS_SENTINEL && !selectedChatVal);
        syncPruneState();
    };

    const populateChatsForChar = async (charVal, { preferCurrent = false } = {}) => {
        selectedCharVal = charVal;
        if (charVal === ALL_CHARS_SENTINEL) {
            selectedChatVal = ALL_CHAR_CHATS_SENTINEL;
            if (chatSel) {
                chatSel.innerHTML = `<option value="${ALL_CHAR_CHATS_SENTINEL}" selected>全部历史聊天（所有角色卡）</option>`;
                chatSel.disabled = true;
            }
            if (statusEl) statusEl.textContent = '已选择全部角色：将遍历全部角色卡的所有聊天并回填多引用索引。';
            setBusy(false);
            return;
        }

        const isLiveChar = Boolean(hasLiveChat && curInfo.charName && curInfo.charName === charVal);
        const curBase = stripJsonlExt(curInfo.chatFile);
        if (chatSel) {
            chatSel.disabled = true;
            chatSel.innerHTML = '<option value="">加载列表中…</option>';
        }
        if (runBtn) runBtn.disabled = true;

        let fetchedNames = [];
        try {
            const list = await fetchChatListForCharacter(charVal);
            fetchedNames = list.map(it => it?.name).filter(Boolean);
        } catch (err) {
            if (!isLiveChar) {
                if (chatSel) chatSel.innerHTML = '<option value="">（读取聊天列表失败）</option>';
                selectedChatVal = '';
                if (statusEl) statusEl.textContent = `读取「${charVal}」的聊天列表失败：${err?.message || err}`;
                setBusy(false);
                return;
            }
        }

        const otherHistory = fetchedNames.filter(n => !(isLiveChar && stripJsonlExt(n) === curBase));
        const totalCount = (isLiveChar ? 1 : 0) + otherHistory.length;

        if (chatSel) {
            if (totalCount === 0) {
                chatSel.innerHTML = '<option value="">（该角色无历史聊天）</option>';
                selectedChatVal = '';
                if (statusEl) statusEl.textContent = `角色「${charVal}」暂无可扫描的聊天文件。`;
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
                selectedChatVal = (preferCurrent && isLiveChar) ? CURRENT_CHAT_SENTINEL : ALL_CHAR_CHATS_SENTINEL;
                chatSel.value = selectedChatVal;
                if (statusEl) {
                    statusEl.textContent = selectedChatVal === ALL_CHAR_CHATS_SENTINEL
                        ? `将扫描「${charVal}」的全部 ${totalCount} 个聊天。`
                        : `将扫描「${charVal}」当前打开的聊天。`;
                }
            }
        }
        setBusy(false);
    };

    const close = () => {
        try { if (dialog.open) dialog.close(); } catch { /* 忽略 */ }
        dialog.remove();
    };

    charSel?.addEventListener('change', () => {
        populateChatsForChar(charSel.value || ALL_CHARS_SENTINEL, { preferCurrent: false });
    });
    chatSel?.addEventListener('change', () => {
        selectedChatVal = chatSel.value || '';
        syncPruneState();
        if (statusEl) {
            if (selectedChatVal === ALL_CHAR_CHATS_SENTINEL) {
                statusEl.textContent = `将扫描「${selectedCharVal}」的全部聊天。`;
            } else if (selectedChatVal === CURRENT_CHAT_SENTINEL) {
                statusEl.textContent = `将扫描「${selectedCharVal}」当前打开的聊天。`;
            } else if (selectedChatVal) {
                statusEl.textContent = `将扫描「${selectedCharVal} / ${selectedChatVal}」。`;
            }
        }
    });

    runBtn?.addEventListener('click', async () => {
        if (busy) return;
        const isAllChars = selectedCharVal === ALL_CHARS_SENTINEL;
        const isCharAll = !isAllChars && selectedChatVal === ALL_CHAR_CHATS_SENTINEL;
        const targetChar = isAllChars ? '' : selectedCharVal;
        const targetChat = (isAllChars || isCharAll)
            ? ''
            : (selectedChatVal === CURRENT_CHAT_SENTINEL ? (stripJsonlExt(curInfo.chatFile) || curInfo.chatFile) : selectedChatVal);
        const pruneDeletedChats = Boolean((isAllChars || isCharAll) && pruneCb?.checked);

        if (isAllChars) {
            const ok = await confirmWithDialog(doc, {
                title: '确认重建全部角色媒体索引',
                message: '将遍历全部角色卡的所有历史聊天文件并重建持久化媒体索引。',
                hint: '聊天文件较多时可能耗时较长，确认继续？',
                confirmText: '开始扫描',
            });
            if (!ok) return;
        }

        setBusy(true);
        const origText = runBtn.textContent;
        runBtn.textContent = '扫描中…';
        if (statusEl) statusEl.textContent = '正在准备扫描…';

        try {
            const res = await scanChatsToImageIndex({
                charName: targetChar,
                chatName: targetChat,
                pruneDeletedChats,
                onProgress: ({ doneChats, totalChats, charName: pChar, chatName: pChat, imageCount }) => {
                    runBtn.textContent = `扫描 ${doneChats}/${totalChats}…`;
                    if (statusEl) {
                        statusEl.textContent = `正在扫描 ${doneChats}/${totalChats}：${pChar} / ${pChat}，已索引 ${imageCount} 条引用…`;
                    }
                },
            });
            const pruneNote = (res.prunedRefs > 0 || res.removedEntries > 0)
                ? `，清理失效引用 ${res.prunedRefs} 条`
                : '';
            const failNote = res.failedChats > 0 ? `（失败 ${res.failedChats} 个聊天）` : '';
            const summary = `媒体索引重建完成：扫描 ${res.chars} 个角色 / ${res.chats} 个聊天，共索引 ${res.images} 条引用${pruneNote}${failNote}。`;
            showToast(doc, summary, res.failedChats > 0 ? 'warning' : 'success');
            onSummary?.(summary, false);
            onRebuilt?.(res);
            close();
        } catch (err) {
            const errMsg = `媒体索引重建失败：${err?.message || err}`;
            errorLog('[MediaIndexRebuilder]', err);
            if (statusEl) statusEl.textContent = errMsg;
            showToast(doc, errMsg, 'error');
            onSummary?.(errMsg, true);
            runBtn.textContent = origText;
            setBusy(false);
        }
    });

    dialog.querySelectorAll('[data-act="close"], [data-act="cancel"]').forEach(b => b.addEventListener('click', close));
    dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });

    doc.body.appendChild(dialog);
    dialog.showModal();
    await populateChatsForChar(selectedCharVal, {
        preferCurrent: hasLiveChat && curInfo.charName === selectedCharVal,
    });
}
