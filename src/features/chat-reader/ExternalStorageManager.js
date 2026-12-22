// src/features/chat-reader/ExternalStorageManager.js
// 聊天管理 → 「外置存储」子tab（S2）：
//   1) 全局开关：新聊天默认使用外置分体存储（与设置面板双向同步）
//   2) 当前选中聊天体检 + 一键外置瘦身 + 一键内联回写
//   3) 旧分支归并外置向导（同角色多分支 chainHash 自动归并 + 二层改字人工确认）

import {
    chat,
    chat_metadata,
    getRequestHeaders,
    getCurrentChatDetails,
    saveChatConditional,
    reloadCurrentChat,
} from '../../../../../../../script.js';
import configManager from '../../singleton/configManager.js';
import moduleCacheManager from '../../singleton/moduleCacheManager.js';
import externalChatStore from '../../singleton/externalChatStore.js';
import { clearOccurrenceCache } from '../../core/occurrenceCache.js';
import { applyBindingsToWorldInfo } from '../world-book-binding/worldBookBindingState.js';
import {
    analyzeChatStorageComposition,
    getExternalChatPointer,
    matchForkBranchesByChainHash,
} from '../../services/storage/externalChatStoreCore.js';
import { progressStart, progressDone, progressSet, progressAuto } from './progress.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast, showProgressToast } from '../../shared/Toast.js';
import { errorLog } from '../../utils/logger.js';

const LOG_TAG = '[ExternalStorageManager]';

let doc = null;
let hooks = null;

// DOM refs
let defaultNewCb = null;
let statusNoteEl = null;
let inspectBtn = null;
let migrateSingleBtn = null;
let writebackBtn = null;
let reportEl = null;

let mergeBaseSel = null;
let mergeBranchesEl = null;
let mergePreviewBtn = null;
let mergeApplyBtn = null;
let mergeResultEl = null;

let busy = false;
let lastInspect = null;
let lastMergePreview = null;

function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
    }[c]));
}

function fmtBytes(n) {
    const v = Number(n || 0);
    if (v < 1024) return `${v} B`;
    if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
    return `${(v / 1024 / 1024).toFixed(2)} MB`;
}

function stripJsonl(name) {
    return String(name || '').trim().replace(/\.jsonl$/i, '');
}

function nextFrame() {
    return new Promise((resolve) => setTimeout(resolve, 16));
}

function isSameAsLiveChat(charName, chatName) {
    const cur = getCurrentChatDetails?.();
    const curChar = String(cur?.characterName || '').trim();
    const curChat = stripJsonl(cur?.sessionName || '');
    return Boolean(curChar && curChat && charName === curChar && stripJsonl(chatName) === curChat);
}

/** 流式读取 JSON，实时回报下载字节数（大聊天文件避免看起来像卡死没反应） */
async function readJsonStreaming(resp, onDownloadProgress) {
    const total = Number(resp.headers.get('content-length') || 0);
    if (!resp.body || typeof resp.body.getReader !== 'function') {
        progressAuto();
        onDownloadProgress?.(0, total);
        return await resp.json();
    }
    const reader = resp.body.getReader();
    const chunks = [];
    let loaded = 0;
    let lastEmit = 0;
    if (!total) progressAuto();
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
            chunks.push(value);
            loaded += value.byteLength;
            if (total > 0) progressSet(loaded / total);
            const now = Date.now();
            if (now - lastEmit >= 120) {
                lastEmit = now;
                onDownloadProgress?.(loaded, total);
            }
        }
    }
    onDownloadProgress?.(loaded, total);
    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder().decode(merged));
}

async function fetchRawChat(charObj, chatName, onDownloadProgress = null) {
    const resp = await fetch('/api/chats/get', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            ch_name: charObj.name,
            file_name: stripJsonl(chatName),
            avatar_url: charObj.avatar,
        }),
        cache: 'no-cache',
    });
    if (!resp.ok) throw new Error(`读取聊天失败（HTTP ${resp.status}）`);
    const data = await readJsonStreaming(resp, onDownloadProgress);
    if (!Array.isArray(data)) throw new Error('聊天文件格式异常');
    const meta = data[0] && typeof data[0] === 'object' ? data[0] : null;
    const messages = meta ? data.slice(1) : data;
    return { meta, messages };
}

async function saveRawChat(charObj, chatName, meta, messages) {
    const resp = await fetch('/api/chats/save', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            file_name: stripJsonl(chatName),
            avatar_url: charObj.avatar,
            chat: meta ? [meta, ...messages] : messages,
            force: true,
        }),
    });
    if (!resp.ok) throw new Error(`保存聊天失败（HTTP ${resp.status}）`);
    const data = await resp.json().catch(() => ({}));
    if (data?.error) throw new Error(String(data.error));
}

async function applyToLiveChatAndReload(nextMeta, nextMessages) {
    if (nextMeta?.chat_metadata && typeof nextMeta.chat_metadata === 'object' && chat_metadata) {
        if (nextMeta.chat_metadata.ccore !== undefined) {
            chat_metadata.ccore = nextMeta.chat_metadata.ccore;
        } else {
            delete chat_metadata.ccore;
        }
    }
    if (Array.isArray(chat) && Array.isArray(nextMessages)) {
        const len = Math.min(chat.length, nextMessages.length);
        for (let i = 0; i < len; i++) {
            const dst = chat[i];
            const src = nextMessages[i];
            if (!dst || !src) continue;
            if (src.ccore !== undefined) dst.ccore = src.ccore;
            else delete dst.ccore;
            if (dst.extra && typeof dst.extra === 'object' && 'ccore' in dst.extra && (!src.extra || !('ccore' in src.extra))) {
                delete dst.extra.ccore;
            }
        }
    }
    await saveChatConditional();
    await externalChatStore.loadForCurrentChat();
    clearOccurrenceCache();
    moduleCacheManager.clearAllCache();
    await applyBindingsToWorldInfo(false);
    await reloadCurrentChat();
    moduleCacheManager.updateModuleCacheImmediate(false);
}

function setBusy(flag, label = '') {
    busy = flag;
    if (inspectBtn) inspectBtn.disabled = flag || !hasSelectedChat();
    if (migrateSingleBtn) migrateSingleBtn.disabled = flag || !hasSelectedChat();
    if (writebackBtn) writebackBtn.disabled = flag || !hasSelectedChat();
    if (mergePreviewBtn) mergePreviewBtn.disabled = flag || !hasCharChats();
    if (mergeApplyBtn) mergeApplyBtn.disabled = flag || !lastMergePreview;
    if (statusNoteEl && label) {
        statusNoteEl.textContent = label;
    }
}

function getSel() {
    return hooks?.getSelection?.() || { charObj: null, chatName: '', isCurrent: false, chatList: [] };
}

function hasSelectedChat() {
    const s = getSel();
    return Boolean(s.chatName && (s.isCurrent || s.charObj));
}

function hasCharChats() {
    const s = getSel();
    return Boolean(s.charObj && Array.isArray(s.chatList) && s.chatList.length >= 2);
}

function renderStatusHeader() {
    if (!statusNoteEl) return;
    const sel = getSel();
    if (!hasSelectedChat()) {
        statusNoteEl.textContent = '提示：无需在酒馆主界面打开目标聊天，直接在最左侧列表点击角色即可选择该角色下的任意聊天。';
        return;
    }
    const isLive = sel.isCurrent || (sel.charObj && isSameAsLiveChat(sel.charObj.name, sel.chatName));
    const ptr = isLive ? getExternalChatPointer(chat_metadata) : null;
    if (ptr) {
        statusNoteEl.innerHTML = `当前选中：<b>${esc(sel.chatName)}</b>（实时聊天） · <span style="color:var(--accent,#3b82f6);">已启用外置分体存储</span>（族 <code>${esc(ptr.fid)}</code>，槽 <code>${esc(ptr.cid || '-')}</code>）`;
    } else if (isLive) {
        statusNoteEl.innerHTML = `当前选中：<b>${esc(sel.chatName)}</b>（实时聊天） · 内联模式（点击「体检体积成分」查看详情）`;
    } else {
        statusNoteEl.innerHTML = `当前选中：<b>${esc(sel.charObj?.name || '')} / ${esc(sel.chatName)}</b> · 无需打开该聊天，点击「体检体积成分」读取并检测存储模式`;
    }
}

function renderInspectReport(stats, { label = '' } = {}) {
    if (!reportEl) return;
    if (!stats) {
        reportEl.innerHTML = '';
        return;
    }
    const savedBytes = Math.max(0, stats.totalBytes - stats.estimatedAfterBytes);
    const savedPct = stats.totalBytes > 0 ? ((savedBytes / stats.totalBytes) * 100).toFixed(1) : '0.0';
    const modeBadge = stats.isExternal
        ? `<b style="color:var(--accent,#3b82f6);">外置分体模式</b>（族 <code>${esc(stats.pointer?.fid || '')}</code>，槽 <code>${esc(stats.pointer?.cid || '-')}</code>，指针楼层 ${stats.externalPointerFloors}）`
        : '<b>内联模式</b>（所有 ccore 数据内嵌于 .jsonl）';

    reportEl.innerHTML = `
        <div class="cc-manage-section-note" style="margin-bottom:8px;">
            ${label ? `<b>${esc(label)}</b> · ` : ''}${modeBadge} · 总楼层 <b>${stats.floorCount}</b>
        </div>
        <div class="cc-manage-table">
            <div class="cc-manage-tr cc-manage-tr-head">
                <span class="cc-manage-td cc-manage-k">成分</span>
                <span class="cc-manage-td">体积</span>
                <span class="cc-manage-td">占比</span>
            </div>
            ${rowHtml('聊天总估算体积', stats.totalBytes, stats.totalBytes)}
            ${rowHtml('ccore 楼层数据', stats.ccoreFloorBytes, stats.totalBytes)}
            ${rowHtml('　└ modules（热卷）', stats.modulesBytes, stats.totalBytes)}
            ${rowHtml('　└ images（重卷）', stats.imagesBytes, stats.totalBytes)}
            ${rowHtml('　└ voices（重卷）', stats.voicesBytes, stats.totalBytes)}
            ${rowHtml('　└ 番外生成内容（重卷）', stats.extrasBytes, stats.totalBytes)}
            ${rowHtml('ccore 聊天级元数据', stats.ccoreMetaBytes, stats.totalBytes)}
            ${rowHtml('原生 swipes', stats.swipesBytes, stats.totalBytes)}
            ${rowHtml('原生 mes', stats.mesBytes, stats.totalBytes)}
            ${rowHtml('原生 swipe_info', stats.swipeInfoBytes, stats.totalBytes)}
        </div>
        ${!stats.isExternal && stats.inlineCcoreFloors > 0 ? `
            <div class="cc-manage-section-note" style="margin-top:8px;">
                预计瘦身后 .jsonl 约 <b>${fmtBytes(stats.estimatedAfterBytes)}</b>（减少 <b>${fmtBytes(savedBytes)}</b> / <b>${savedPct}%</b>），后续模块/番外/配图/配音改动将仅写单个小分卷。
                <br>建议迁移前先备份对应 <code>.jsonl</code> 文件；外置孤儿数据绝不会自动删除。
            </div>
        ` : (!stats.isExternal ? '<div class="cc-manage-section-note" style="margin-top:8px;">未检测到内联 ccore 楼层数据。</div>' : '')}
    `;
}

function rowHtml(label, bytes, total) {
    const pct = total > 0 ? `${((bytes / total) * 100).toFixed(1)}%` : '0%';
    return `
        <div class="cc-manage-tr">
            <span class="cc-manage-td cc-manage-k">${esc(label)}</span>
            <span class="cc-manage-td">${fmtBytes(bytes)}</span>
            <span class="cc-manage-td">${pct}</span>
        </div>
    `;
}

async function onInspectClick() {
    if (busy || !hasSelectedChat()) return;
    const sel = getSel();
    const closeToast = showProgressToast(`正在体检「${sel.chatName}」…`);
    if (inspectBtn) inspectBtn.textContent = '体检中…';
    if (reportEl) reportEl.innerHTML = `<div class="reader-loading">正在读取并分析「${esc(sel.chatName)}」…（超大聊天首次解析可能需要数秒）</div>`;
    progressStart({ delay: 0 });
    setBusy(true, `正在体检「${sel.chatName}」…`);
    await nextFrame();
    try {
        const isLive = sel.isCurrent || (sel.charObj && isSameAsLiveChat(sel.charObj.name, sel.chatName));
        let stats;
        if (isLive) {
            if (reportEl) reportEl.innerHTML = `<div class="reader-loading">正在统计当前内存聊天「${esc(sel.chatName)}」体积成分…</div>`;
            await nextFrame();
            stats = analyzeChatStorageComposition(chat, chat_metadata || {});
        } else {
            const loaded = await fetchRawChat(sel.charObj, sel.chatName, (done, total) => {
                const msg = total > 0
                    ? `正在下载「${sel.chatName}」：${fmtBytes(done)} / ${fmtBytes(total)}`
                    : `正在下载「${sel.chatName}」：已读取 ${fmtBytes(done)}…`;
                if (reportEl) reportEl.innerHTML = `<div class="reader-loading">${esc(msg)}</div>`;
                closeToast.update(msg);
            });
            const parseMsg = `已读取 ${loaded.messages.length} 楼，正在统计体积成分…`;
            if (reportEl) reportEl.innerHTML = `<div class="reader-loading">${esc(parseMsg)}</div>`;
            closeToast.update(parseMsg);
            await nextFrame();
            stats = analyzeChatStorageComposition(loaded.messages, loaded.meta?.chat_metadata || {});
        }
        lastInspect = { charName: sel.charObj?.name || '', chatName: sel.chatName, isLive, stats };
        renderInspectReport(stats, { label: sel.chatName });
        busy = false;
        if (migrateSingleBtn) migrateSingleBtn.disabled = stats.isExternal;
        if (writebackBtn) writebackBtn.disabled = !stats.isExternal;
        renderStatusHeader();
    } catch (err) {
        errorLog(LOG_TAG, '体检失败:', err);
        const errMsg = `体检失败：${err?.message || err}`;
        if (reportEl) reportEl.innerHTML = `<div class="reader-loading reader-loading-error">${esc(errMsg)}</div>`;
        showToast.error(errMsg);
        busy = false;
        if (migrateSingleBtn) migrateSingleBtn.disabled = !hasSelectedChat();
        if (writebackBtn) writebackBtn.disabled = !hasSelectedChat();
        renderStatusHeader();
    } finally {
        closeToast();
        progressDone();
        if (inspectBtn) {
            inspectBtn.textContent = '体检体积成分';
            inspectBtn.disabled = !hasSelectedChat();
        }
        if (mergePreviewBtn) mergePreviewBtn.disabled = !hasCharChats();
        if (mergeApplyBtn) mergeApplyBtn.disabled = !lastMergePreview;
    }
}

async function onMigrateSingleClick() {
    if (busy || !hasSelectedChat()) return;
    const sel = getSel();
    const isLive = sel.isCurrent || (sel.charObj && isSameAsLiveChat(sel.charObj.name, sel.chatName));
    const cur = getCurrentChatDetails?.();
    const charName = sel.charObj?.name || cur?.characterName || '';
    const chatName = stripJsonl(sel.chatName);

    const ok = await confirmWithDialog(doc, {
        title: '一键外置瘦身',
        message: `即将把「${chatName}」的 ccore 数据拆分迁移至 user/files/ 独立分卷，原 .jsonl 仅保留极简指针。`,
        hint: '建议先手动备份该聊天的 .jsonl 文件。迁移后孤儿外置数据不会自动删除，也可随时「一键内联回写」还原。',
        confirmText: '确认迁移',
    });
    if (!ok) return;

    const closeToast = showProgressToast(`正在迁移「${chatName}」…`);
    if (migrateSingleBtn) migrateSingleBtn.textContent = '迁移中…';
    if (reportEl) reportEl.innerHTML = `<div class="reader-loading">正在准备迁移「${esc(chatName)}」…</div>`;
    progressStart({ delay: 0 });
    setBusy(true, '正在拆分并上传外置分卷…');
    await nextFrame();
    try {
        let meta;
        let messages;
        if (isLive) {
            meta = { chat_metadata: { ...(chat_metadata || {}) } };
            messages = chat;
        } else {
            const loaded = await fetchRawChat(sel.charObj, chatName, (done, total) => {
                const msg = total > 0
                    ? `正在读取「${chatName}」：${fmtBytes(done)} / ${fmtBytes(total)}`
                    : `正在读取「${chatName}」：已读取 ${fmtBytes(done)}…`;
                if (reportEl) reportEl.innerHTML = `<div class="reader-loading">${esc(msg)}</div>`;
                closeToast.update(msg);
            });
            meta = loaded.meta;
            messages = loaded.messages;
        }

        if (getExternalChatPointer(meta?.chat_metadata)) {
            showToast.info('该聊天已经是外置分体模式');
            renderStatusHeader();
            return;
        }

        const plan = await externalChatStore.executeExternalMigration({
            baseChat: { charName, chatName, meta, messages },
            onProgress: (p) => {
                if (p?.label) {
                    if (statusNoteEl) statusNoteEl.textContent = p.label;
                    if (reportEl) reportEl.innerHTML = `<div class="reader-loading">${esc(p.label)}</div>`;
                    closeToast.update(p.label);
                }
            },
        });
        const mc = plan.migratedChats[0];
        const saveMsg = `正在写回瘦身后的「${chatName}」.jsonl…`;
        if (reportEl) reportEl.innerHTML = `<div class="reader-loading">${esc(saveMsg)}</div>`;
        closeToast.update(saveMsg);
        if (isLive) {
            await applyToLiveChatAndReload(mc.strippedMeta, mc.strippedMessages);
        } else {
            await saveRawChat(sel.charObj, chatName, mc.strippedMeta, mc.strippedMessages);
            hooks?.invalidateChatFileCache?.(chatName, sel.charObj);
        }

        renderInspectReport(mc.afterStats, { label: `${chatName}（迁移完成）` });
        if (reportEl) {
            const note = doc.createElement('div');
            note.className = 'cc-manage-section-note';
            note.style.marginTop = '8px';
            note.innerHTML = `迁移成功！族 <code>${esc(plan.fid)}</code> · 热卷 <b>${plan.summary.modVolumeCount}</b> 个 · 重卷 <b>${plan.summary.extVolumeCount}</b> 个 · 体积 <b>${fmtBytes(mc.beforeStats.totalBytes)} → ${fmtBytes(mc.afterStats.totalBytes)}</b>。`;
            reportEl.appendChild(note);
        }
        busy = false;
        if (migrateSingleBtn) migrateSingleBtn.disabled = true;
        if (writebackBtn) writebackBtn.disabled = false;
        showToast.success('外置瘦身完成');
    } catch (err) {
        errorLog(LOG_TAG, '外置迁移失败:', err);
        const errMsg = `外置迁移失败：${err?.message || err}`;
        if (reportEl) reportEl.innerHTML = `<div class="reader-loading reader-loading-error">${esc(errMsg)}</div>`;
        showToast.error(errMsg);
        setBusy(false);
    } finally {
        closeToast();
        progressDone();
        if (migrateSingleBtn) migrateSingleBtn.textContent = '一键外置瘦身';
        busy = false;
        if (inspectBtn) inspectBtn.disabled = !hasSelectedChat();
        if (mergePreviewBtn) mergePreviewBtn.disabled = !hasCharChats();
        if (mergeApplyBtn) mergeApplyBtn.disabled = !lastMergePreview;
        renderStatusHeader();
    }
}

async function onInlineWriteBackClick() {
    if (busy || !hasSelectedChat()) return;
    const sel = getSel();
    const isLive = sel.isCurrent || (sel.charObj && isSameAsLiveChat(sel.charObj.name, sel.chatName));
    const chatName = stripJsonl(sel.chatName);

    const ok = await confirmWithDialog(doc, {
        title: '一键内联回写',
        message: `即将把「${chatName}」的外置 ccore 数据完整还原写回 .jsonl 文件（便于单文件备份或分享）。`,
        hint: '磁盘上的外置分卷会继续保留，不会影响同族其他 fork 分支。',
        confirmText: '确认回写',
    });
    if (!ok) return;

    const closeToast = showProgressToast(`正在内联回写「${chatName}」…`);
    if (writebackBtn) writebackBtn.textContent = '回写中…';
    if (reportEl) reportEl.innerHTML = `<div class="reader-loading">正在读取外置分卷并拼装内联数据…</div>`;
    progressStart({ delay: 0 });
    setBusy(true, '正在读取外置分卷并拼装内联数据…');
    await nextFrame();
    try {
        let meta;
        let messages;
        if (isLive) {
            meta = { chat_metadata: { ...(chat_metadata || {}) } };
            messages = chat;
        } else {
            const loaded = await fetchRawChat(sel.charObj, chatName, (done, total) => {
                const msg = total > 0
                    ? `正在读取「${chatName}」：${fmtBytes(done)} / ${fmtBytes(total)}`
                    : `正在读取「${chatName}」：已读取 ${fmtBytes(done)}…`;
                if (reportEl) reportEl.innerHTML = `<div class="reader-loading">${esc(msg)}</div>`;
                closeToast.update(msg);
            });
            meta = loaded.meta;
            messages = loaded.messages;
        }

        const wb = await externalChatStore.executeInlineWriteBack({ meta, messages });
        if (!wb.changed) {
            showToast.info('该聊天未启用外置存储');
            return;
        }

        if (isLive) {
            await applyToLiveChatAndReload(wb.inlineMeta, wb.inlineMessages);
        } else {
            await saveRawChat(sel.charObj, chatName, wb.inlineMeta, wb.inlineMessages);
            hooks?.invalidateChatFileCache?.(chatName, sel.charObj);
        }

        const stats = analyzeChatStorageComposition(wb.inlineMessages, wb.inlineMeta?.chat_metadata || {});
        renderInspectReport(stats, { label: `${chatName}（已内联回写）` });
        busy = false;
        if (migrateSingleBtn) migrateSingleBtn.disabled = false;
        if (writebackBtn) writebackBtn.disabled = true;
        showToast.success(`内联回写完成（还原 ${wb.stats.restoredFloors} 层）`);
    } catch (err) {
        errorLog(LOG_TAG, '内联回写失败:', err);
        const errMsg = `内联回写失败：${err?.message || err}`;
        if (reportEl) reportEl.innerHTML = `<div class="reader-loading reader-loading-error">${esc(errMsg)}</div>`;
        showToast.error(errMsg);
        setBusy(false);
    } finally {
        closeToast();
        progressDone();
        if (writebackBtn) writebackBtn.textContent = '一键内联回写';
        busy = false;
        if (inspectBtn) inspectBtn.disabled = !hasSelectedChat();
        if (mergePreviewBtn) mergePreviewBtn.disabled = !hasCharChats();
        if (mergeApplyBtn) mergeApplyBtn.disabled = !lastMergePreview;
        renderStatusHeader();
    }
}

function renderMergeControls() {
    if (!mergeBaseSel || !mergeBranchesEl) return;
    const sel = getSel();
    lastMergePreview = null;
    if (mergeApplyBtn) mergeApplyBtn.disabled = true;
    if (mergeResultEl) mergeResultEl.innerHTML = '';

    const list = (sel.charObj && Array.isArray(sel.chatList)) ? sel.chatList : [];
    const names = list.map(c => stripJsonl(c?.file_name)).filter(Boolean);

    mergeBaseSel.innerHTML = '';
    if (names.length < 2) {
        mergeBaseSel.disabled = true;
        mergeBaseSel.innerHTML = '<option value="">该角色至少需要 2 个聊天才能归并</option>';
        mergeBranchesEl.innerHTML = '<div class="cc-manage-section-note">请在左侧选择至少有 2 个聊天的角色。</div>';
        if (mergePreviewBtn) mergePreviewBtn.disabled = true;
        return;
    }

    mergeBaseSel.disabled = false;
    const curSelName = stripJsonl(sel.chatName);
    for (const c of list) {
        const n = stripJsonl(c?.file_name);
        if (!n) continue;
        const opt = doc.createElement('option');
        opt.value = n;
        const sizeLabel = c?.file_size ? ` (${c.file_size})` : '';
        opt.textContent = `${isSameAsLiveChat(sel.charObj.name, n) ? '● ' : ''}${n}${sizeLabel}`;
        mergeBaseSel.appendChild(opt);
    }
    mergeBaseSel.value = names.includes(curSelName) ? curSelName : names[0];
    renderMergeBranchCheckboxes();
    if (mergePreviewBtn) mergePreviewBtn.disabled = busy;
}

function renderMergeBranchCheckboxes() {
    if (!mergeBaseSel || !mergeBranchesEl) return;
    const sel = getSel();
    const baseName = mergeBaseSel.value;
    const items = (sel.charObj && Array.isArray(sel.chatList))
        ? sel.chatList.filter(c => {
            const n = stripJsonl(c?.file_name);
            return n && n !== baseName;
        })
        : [];
    if (items.length === 0) {
        mergeBranchesEl.innerHTML = '<div class="cc-manage-section-note">无其他可选分支聊天。</div>';
        return;
    }
    mergeBranchesEl.innerHTML = `
        <div style="display:flex;gap:6px;margin-bottom:4px;align-items:center;">
            <button type="button" class="btn-secondary" data-storage-act="branch-all" style="padding:2px 8px;font-size:12px;">全选</button>
            <button type="button" class="btn-secondary" data-storage-act="branch-none" style="padding:2px 8px;font-size:12px;">全不选</button>
            <span style="font-size:12px;color:var(--text-muted,#9ca3af);">请手动勾选有血缘关系的分支（默认不勾选以防误扫大量文件）</span>
        </div>
        ${items.map(c => {
            const n = stripJsonl(c?.file_name);
            const sizeLabel = c?.file_size ? ` (${c.file_size})` : '';
            const label = `${isSameAsLiveChat(sel.charObj.name, n) ? '● ' : ''}${n}${sizeLabel}`;
            return `
                <label style="display:flex;align-items:center;gap:6px;font-size:12px;padding:3px 0;cursor:pointer;">
                    <input type="checkbox" class="storage-branch-cb" value="${esc(n)}" />
                    <span>${esc(label)}</span>
                </label>
            `;
        }).join('')}
    `;
    mergeBranchesEl.querySelector('[data-storage-act="branch-all"]')?.addEventListener('click', () => {
        mergeBranchesEl.querySelectorAll('.storage-branch-cb').forEach(cb => { cb.checked = true; });
    });
    mergeBranchesEl.querySelector('[data-storage-act="branch-none"]')?.addEventListener('click', () => {
        mergeBranchesEl.querySelectorAll('.storage-branch-cb').forEach(cb => { cb.checked = false; });
    });
}

async function onMergePreviewClick() {
    if (busy || !hasCharChats()) return;
    const sel = getSel();
    const baseName = mergeBaseSel?.value || '';
    const branchNames = [...(mergeBranchesEl?.querySelectorAll('.storage-branch-cb:checked') || [])]
        .map(el => el.value)
        .filter(Boolean);
    if (!baseName || branchNames.length === 0) {
        const msg = '请先勾选至少一个待归并分支';
        if (mergeResultEl) mergeResultEl.innerHTML = `<div class="cc-manage-section-note">${esc(msg)}</div>`;
        showToast.warning(msg);
        return;
    }

    const closeToast = showProgressToast(`正在读取基准主线「${baseName}」…`);
    if (mergePreviewBtn) mergePreviewBtn.textContent = '扫描中…';
    if (mergeResultEl) mergeResultEl.innerHTML = `<div class="reader-loading">正在读取基准主线「${esc(baseName)}」…</div>`;
    progressStart({ delay: 0 });
    setBusy(true, '正在加载并计算 chainHash 公共历史…');
    await nextFrame();
    try {
        const loadOne = async (name, labelPrefix) => {
            const isLive = isSameAsLiveChat(sel.charObj.name, name);
            if (isLive) {
                return {
                    charName: sel.charObj.name,
                    chatName: name,
                    isLive: true,
                    meta: { chat_metadata: { ...(chat_metadata || {}) } },
                    messages: chat,
                };
            }
            const loaded = await fetchRawChat(sel.charObj, name, (done, total) => {
                const msg = total > 0
                    ? `${labelPrefix}「${name}」：${fmtBytes(done)} / ${fmtBytes(total)}`
                    : `${labelPrefix}「${name}」：已读取 ${fmtBytes(done)}…`;
                if (mergeResultEl) mergeResultEl.innerHTML = `<div class="reader-loading">${esc(msg)}</div>`;
                closeToast.update(msg);
            });
            return {
                charName: sel.charObj.name,
                chatName: name,
                isLive: false,
                meta: loaded.meta,
                messages: loaded.messages,
            };
        };

        const baseChat = await loadOne(baseName, '正在读取基准主线');
        const branchChats = [];
        const previews = [];
        for (let i = 0; i < branchNames.length; i++) {
            const bName = branchNames[i];
            const prefix = `正在读取分支 (${i + 1}/${branchNames.length})`;
            if (mergeResultEl) mergeResultEl.innerHTML = `<div class="reader-loading">${esc(`${prefix}「${bName}」…`)}</div>`;
            closeToast.update(`${prefix}「${bName}」…`);
            await nextFrame();
            const b = await loadOne(bName, prefix);
            const hashMsg = `正在计算分支 (${i + 1}/${branchNames.length})「${bName}」的 chainHash 匹配…`;
            if (mergeResultEl) mergeResultEl.innerHTML = `<div class="reader-loading">${esc(hashMsg)}</div>`;
            closeToast.update(hashMsg);
            await nextFrame();
            const match = matchForkBranchesByChainHash(baseChat.messages, b.messages, { minEditTextLen: 20 });
            branchChats.push(b);
            previews.push({ branchIdx: i, chatName: b.chatName, match });
        }

        lastMergePreview = {
            charObj: sel.charObj,
            baseChat,
            branchChats,
            previews: previews.map(p => ({
                ...p,
                allEditKeys: p.match.editCandidates.map(c => `${p.branchIdx}:${c.floor}:${c.branchOuter}`),
            })),
            selectedEditKeys: new Set(),
        };
        if (mergeResultEl) {
            mergeResultEl.innerHTML = lastMergePreview.previews.map(p => {
                const maxExactFloor = p.match.exactMatches.length > 0
                    ? Math.max(...p.match.exactMatches.map(m => m.floor))
                    : -1;
                const breakHint = maxExactFloor >= 0 && p.match.editCandidates.length > 0
                    ? `（链式校验约在第 #${maxExactFloor + 1} 楼断开）`
                    : '';
                const editHtml = p.match.editCandidates.length > 0
                    ? `<div style="margin-top:6px;">
                        <label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600;padding:4px 0;cursor:pointer;">
                            <input type="checkbox" class="storage-edit-all-cb" data-branch="${p.branchIdx}" />
                            <span>一键全选该分支全部 <b>${p.match.editCandidates.length}</b> 条改字候选（共享同一 sid）</span>
                        </label>
                        <div style="font-size:12px;color:var(--text-secondary,#6b7280);margin-bottom:4px;">第二层：同楼层 ≥20 字正文一致${esc(breakHint)}，仅展示前 50 条预览，全选会包含全部 ${p.match.editCandidates.length} 条：</div>
                        ${p.match.editCandidates.slice(0, 50).map(c => {
                            const sample = String(branchChats[p.branchIdx].messages[c.floor]?.swipes?.[c.branchOuter] ?? branchChats[p.branchIdx].messages[c.floor]?.mes ?? '').replace(/\s+/g, ' ').slice(0, 60);
                            return `<label style="display:flex;align-items:flex-start;gap:6px;font-size:12px;padding:2px 0;cursor:pointer;">
                                <input type="checkbox" class="storage-edit-confirm-cb" data-branch="${p.branchIdx}" data-key="${p.branchIdx}:${c.floor}:${c.branchOuter}" />
                                <span>#${c.floor} (swipe ${c.branchOuter})：${esc(sample)}</span>
                            </label>`;
                        }).join('')}
                        ${p.match.editCandidates.length > 50 ? `<div class="cc-manage-section-note">…共 ${p.match.editCandidates.length} 条（上方「一键全选」已覆盖全部）</div>` : ''}
                    </div>`
                    : '';
                return `<div class="cc-manage-section-note" style="margin-bottom:8px;">
                    <b>分支「${esc(p.chatName)}」</b> → 基准「${esc(baseChat.chatName)}」：
                    精确链式匹配 <b>${p.match.exactMatches.length}</b> 个外层 swipe（自动共享 sid），
                    改字候选 <b>${p.match.editCandidates.length}</b> 个，
                    分支独有 <b>${p.match.branchOnly.length}</b> 个。
                    ${editHtml}
                </div>`;
            }).join('');

            const syncMasterState = (branchIdx) => {
                const p = lastMergePreview?.previews?.[branchIdx];
                const master = mergeResultEl.querySelector(`.storage-edit-all-cb[data-branch="${branchIdx}"]`);
                if (!p || !master) return;
                const total = p.allEditKeys.length;
                let selectedCount = 0;
                for (const k of p.allEditKeys) {
                    if (lastMergePreview.selectedEditKeys.has(k)) selectedCount += 1;
                }
                master.checked = total > 0 && selectedCount === total;
                master.indeterminate = selectedCount > 0 && selectedCount < total;
            };

            mergeResultEl.querySelectorAll('.storage-edit-all-cb').forEach((masterCb) => {
                masterCb.addEventListener('change', () => {
                    const bIdx = Number(masterCb.getAttribute('data-branch'));
                    const p = lastMergePreview?.previews?.[bIdx];
                    if (!p) return;
                    const checked = Boolean(masterCb.checked);
                    for (const k of p.allEditKeys) {
                        if (checked) lastMergePreview.selectedEditKeys.add(k);
                        else lastMergePreview.selectedEditKeys.delete(k);
                    }
                    mergeResultEl.querySelectorAll(`.storage-edit-confirm-cb[data-branch="${bIdx}"]`).forEach((cb) => {
                        cb.checked = checked;
                    });
                    masterCb.indeterminate = false;
                });
            });

            mergeResultEl.querySelectorAll('.storage-edit-confirm-cb').forEach((cb) => {
                cb.addEventListener('change', () => {
                    const bIdx = Number(cb.getAttribute('data-branch'));
                    const key = cb.getAttribute('data-key');
                    if (!key || !lastMergePreview) return;
                    if (cb.checked) lastMergePreview.selectedEditKeys.add(key);
                    else lastMergePreview.selectedEditKeys.delete(key);
                    syncMasterState(bIdx);
                });
            });
        }
        if (mergeApplyBtn) mergeApplyBtn.disabled = false;
    } catch (err) {
        errorLog(LOG_TAG, '分支预览失败:', err);
        const errMsg = `分支预览失败：${err?.message || err}`;
        if (mergeResultEl) mergeResultEl.innerHTML = `<div class="reader-loading reader-loading-error">${esc(errMsg)}</div>`;
        showToast.error(errMsg);
    } finally {
        closeToast();
        progressDone();
        if (mergePreviewBtn) mergePreviewBtn.textContent = '扫描公共历史与冲突预览';
        setBusy(false);
        renderStatusHeader();
    }
}

async function onMergeApplyClick() {
    if (busy || !lastMergePreview) return;
    const { charObj, baseChat, branchChats } = lastMergePreview;
    const confirmedEditKeys = new Set(lastMergePreview.selectedEditKeys || []);

    const ok = await confirmWithDialog(doc, {
        title: '确认归并并外置所选分支',
        message: `即将把基准「${baseChat.chatName}」与 ${branchChats.length} 个分支归并到同一聊天族并写入外置分卷。`,
        hint: '建议先备份所有相关 .jsonl 文件。公共历史将共享同一 sid（同版本去重、独有版本全部保留），各分支聊天级设置独立保存。',
        confirmText: '确认归并外置',
    });
    if (!ok) return;

    const closeToast = showProgressToast('正在归并并上传外置分卷…');
    if (mergeApplyBtn) mergeApplyBtn.textContent = '归并中…';
    if (mergeResultEl) mergeResultEl.innerHTML = '<div class="reader-loading">正在计算归并计划并上传外置分卷…</div>';
    progressStart({ delay: 0 });
    setBusy(true, '正在归并并上传外置分卷…');
    await nextFrame();
    try {
        const plan = await externalChatStore.executeExternalMigration({
            baseChat,
            branchChats,
            confirmedEditKeys,
            onProgress: (p) => {
                if (p?.label) {
                    if (statusNoteEl) statusNoteEl.textContent = p.label;
                    if (mergeResultEl) mergeResultEl.innerHTML = `<div class="reader-loading">${esc(p.label)}</div>`;
                    closeToast.update(p.label);
                }
            },
        });

        for (let i = 0; i < plan.migratedChats.length; i++) {
            const mc = plan.migratedChats[i];
            const saveMsg = `正在写回聊天 (${i + 1}/${plan.migratedChats.length})：「${mc.chatName}」…`;
            if (mergeResultEl) mergeResultEl.innerHTML = `<div class="reader-loading">${esc(saveMsg)}</div>`;
            closeToast.update(saveMsg);
            const orig = mc.isBase ? baseChat : branchChats[mc.branchIdx];
            if (orig?.isLive) {
                await applyToLiveChatAndReload(mc.strippedMeta, mc.strippedMessages);
            } else {
                await saveRawChat(charObj, mc.chatName, mc.strippedMeta, mc.strippedMessages);
                hooks?.invalidateChatFileCache?.(mc.chatName, charObj);
            }
        }

        if (mergeResultEl) {
            mergeResultEl.innerHTML = `<div class="cc-manage-section-note">
                <b>归并外置完成！</b>族 <code>${esc(plan.fid)}</code><br>
                聊天数：<b>${plan.summary.chatCount}</b> · 共享 sid：<b>${plan.summary.sharedSids}</b> · 独有 sid：<b>${plan.summary.uniqueSids}</b> · 冲突去重合并：<b>${plan.summary.mergedConflicts}</b><br>
                生成热卷：<b>${plan.summary.modVolumeCount}</b> 个 · 重卷：<b>${plan.summary.extVolumeCount}</b> 个<br>
                总 .jsonl 估算体积：<b>${fmtBytes(plan.summary.totalBeforeBytes)} → ${fmtBytes(plan.summary.totalAfterBytes)}</b>
            </div>`;
        }
        lastMergePreview = null;
        if (mergeApplyBtn) mergeApplyBtn.disabled = true;
        showToast.success('旧分支归并外置完成');
    } catch (err) {
        errorLog(LOG_TAG, '归并外置失败:', err);
        const errMsg = `归并外置失败：${err?.message || err}`;
        if (mergeResultEl) mergeResultEl.innerHTML = `<div class="reader-loading reader-loading-error">${esc(errMsg)}</div>`;
        showToast.error(errMsg);
    } finally {
        closeToast();
        progressDone();
        if (mergeApplyBtn) mergeApplyBtn.textContent = '确认归并并外置所选分支';
        setBusy(false);
        renderStatusHeader();
    }
}

export function refreshExternalStorageSelection() {
    if (!doc) return;
    lastInspect = null;
    if (reportEl) reportEl.innerHTML = '';
    renderStatusHeader();
    if (inspectBtn) inspectBtn.disabled = busy || !hasSelectedChat();
    if (migrateSingleBtn) migrateSingleBtn.disabled = busy || !hasSelectedChat();
    if (writebackBtn) writebackBtn.disabled = busy || !hasSelectedChat();
    renderMergeControls();
}

export function initExternalStorageManager(iframeDoc, managerHooks) {
    doc = iframeDoc;
    hooks = managerHooks;
    if (!doc) return;

    defaultNewCb = doc.getElementById('storage-default-new-chats');
    statusNoteEl = doc.getElementById('storage-status-note');
    inspectBtn = doc.getElementById('storage-inspect-btn');
    migrateSingleBtn = doc.getElementById('storage-migrate-single-btn');
    writebackBtn = doc.getElementById('storage-inline-writeback-btn');
    reportEl = doc.getElementById('storage-inspect-report');

    mergeBaseSel = doc.getElementById('storage-merge-base-select');
    mergeBranchesEl = doc.getElementById('storage-merge-branches-list');
    mergePreviewBtn = doc.getElementById('storage-merge-preview-btn');
    mergeApplyBtn = doc.getElementById('storage-merge-apply-btn');
    mergeResultEl = doc.getElementById('storage-merge-result');

    if (defaultNewCb) {
        defaultNewCb.checked = configManager.isExternalStorageDefaultForNewChats();
        defaultNewCb.addEventListener('change', () => {
            configManager.setExternalStorageDefaultForNewChats(Boolean(defaultNewCb.checked));
            showToast.info(`新聊天默认外置存储：${defaultNewCb.checked ? '已开启' : '已关闭'}`);
        });
        window.addEventListener('ccore:external-storage-setting-changed', (e) => {
            if (defaultNewCb) defaultNewCb.checked = Boolean(e?.detail?.defaultForNewChats);
        });
    }

    inspectBtn?.addEventListener('click', onInspectClick);
    migrateSingleBtn?.addEventListener('click', onMigrateSingleClick);
    writebackBtn?.addEventListener('click', onInlineWriteBackClick);

    mergeBaseSel?.addEventListener('change', () => {
        lastMergePreview = null;
        if (mergeApplyBtn) mergeApplyBtn.disabled = true;
        if (mergeResultEl) mergeResultEl.innerHTML = '';
        renderMergeBranchCheckboxes();
    });
    mergePreviewBtn?.addEventListener('click', onMergePreviewClick);
    mergeApplyBtn?.addEventListener('click', onMergeApplyClick);

    refreshExternalStorageSelection();
}
