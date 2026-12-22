// src/features/chat-reader/ExternalStorageManager.js
// 聊天管理 → 「外置存储」子tab（S2）：
//   1) 全局开关：新聊天默认使用外置分体存储（与设置面板双向同步）
//   2) 当前选中聊天体检 + 一键外置瘦身 + 一键内联回写
//   3) 旧分支归并外置向导（同角色多分支 chainHash 自动归并 + 二层改字人工确认）

import {
    characters,
    chat,
    chat_metadata,
    getPastCharacterChats,
    getRequestHeaders,
    getCurrentChatDetails,
    saveChatConditional,
    reloadCurrentChat,
} from '../../../../../../../script.js';
import { getContext } from '../../../../../../extensions.js';
import configManager from '../../singleton/configManager.js';
import moduleCacheManager from '../../singleton/moduleCacheManager.js';
import externalChatStore from '../../singleton/externalChatStore.js';
import { clearOccurrenceCache } from '../../core/occurrenceCache.js';
import { applyBindingsToWorldInfo } from '../world-book-binding/worldBookBindingState.js';
import {
    analyzeChatStorageComposition,
    getExternalChatPointer,
    matchForkBranchesByChainHash,
    planOriginRelink,
    applyOriginRelinkToMessages,
    inspectOrphanRecords,
    parseSwipePointer,
    createFirstJsonObjectStreamParser,
} from '../../services/storage/externalChatStoreCore.js';
import { progressStart, progressDone, progressSet, progressAuto } from './progress.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast, showProgressToast } from '../../shared/Toast.js';
import { errorLog, warnLog } from '../../utils/logger.js';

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

// S3: Re-link & Orphan Viewer DOM refs
let relinkFidSel = null;
let relinkFidInput = null;
let relinkScanBtn = null;
let relinkApplyBtn = null;
let relinkResultEl = null;
let orphansScanBtn = null;
let orphansResultEl = null;

let busy = false;
let lastInspect = null;
let lastMergePreview = null;
let lastRelinkPlan = null;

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

const chatHeaderPeekCache = new Map();

function getChatIdHash(chatMetadata) {
    return String(chatMetadata?.chat_id_hash ?? '').trim();
}

function invalidateChatHeaderCache(charName, chatName) {
    const c = String(charName || '').trim();
    const n = stripJsonl(chatName);
    if (c && n) chatHeaderPeekCache.delete(`${c}::${n}`);
}

async function getCachedChatHeaderInfo(charObj, chatName, { force = false } = {}) {
    const cleanChar = String(charObj?.name || '').trim();
    const cleanChat = stripJsonl(chatName);
    if (!cleanChar || !cleanChat) {
        return { ok: false, chatIdHash: '', fid: '', reason: '缺少角色或聊天名' };
    }
    if (isSameAsLiveChat(cleanChar, cleanChat)) {
        const liveMeta = getContext?.()?.chatMetadata || chat_metadata || {};
        return {
            ok: true,
            chatIdHash: getChatIdHash(liveMeta),
            fid: getExternalChatPointer(liveMeta)?.fid || '',
            reason: '',
        };
    }
    const key = `${cleanChar}::${cleanChat}`;
    if (!force && chatHeaderPeekCache.has(key)) {
        return chatHeaderPeekCache.get(key);
    }
    const res = await peekChatMetadataFast(charObj, cleanChat);
    const info = {
        ok: Boolean(res.ok),
        chatIdHash: res.ok ? getChatIdHash(res.chatMetadata) : '',
        fid: res.ok ? (getExternalChatPointer(res.chatMetadata)?.fid || '') : '',
        reason: res.reason || '',
    };
    if (res.ok) {
        chatHeaderPeekCache.set(key, info);
    }
    return info;
}

function getPeekedHeaderSync(charObj, chatName) {
    const cleanChar = String(charObj?.name || '').trim();
    const cleanChat = stripJsonl(chatName);
    if (!cleanChar || !cleanChat) return null;
    if (isSameAsLiveChat(cleanChar, cleanChat)) {
        const liveMeta = getContext?.()?.chatMetadata || chat_metadata || {};
        return {
            ok: true,
            chatIdHash: getChatIdHash(liveMeta),
            fid: getExternalChatPointer(liveMeta)?.fid || '',
        };
    }
    return chatHeaderPeekCache.get(`${cleanChar}::${cleanChat}`) || null;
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

function normalizeChatNameList(raw) {
    const list = Array.isArray(raw)
        ? raw
        : (raw && typeof raw === 'object' ? Object.values(raw) : []);
    const seen = new Set();
    const names = [];
    for (const item of list) {
        const name = stripJsonl(item?.file_name || item?.name || '');
        if (name && !seen.has(name)) {
            seen.add(name);
            names.push(name);
        }
    }
    return names;
}

async function fetchCharChatNames(charObj, charIdx = -1) {
    let lastReason = '';
    if (charIdx >= 0 && typeof getPastCharacterChats === 'function') {
        try {
            const raw = await getPastCharacterChats(charIdx);
            if (raw && typeof raw === 'object') {
                return { ok: true, names: normalizeChatNameList(raw) };
            }
            lastReason = 'getPastCharacterChats 返回空值';
        } catch (err) {
            lastReason = `getPastCharacterChats 异常: ${err?.message || err}`;
        }
    }

    if (!charObj?.avatar) {
        return { ok: false, reason: lastReason || '角色缺少 avatar 字段' };
    }
    try {
        const resp = await fetch('/api/characters/chats', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ avatar_url: charObj.avatar }),
            cache: 'no-cache',
        });
        if (!resp.ok) return { ok: false, reason: `读取聊天列表失败（HTTP ${resp.status}）` };
        const data = await resp.json();
        if (data?.error) return { ok: false, reason: `读取聊天列表失败: ${data.error}` };
        return { ok: true, names: normalizeChatNameList(data) };
    } catch (err) {
        return { ok: false, reason: `读取聊天列表异常: ${err?.message || err}` };
    }
}

/** 流式只读聊天文件头（第 0 个对象），增量 O(N) 提取 chat_metadata 后立即中止下载，避免拉取整份超大 .jsonl */
async function peekChatMetadataFast(charObj, chatName, maxBytes = 16 * 1024 * 1024) {
    if (isSameAsLiveChat(charObj.name, chatName)) {
        const liveMeta = getContext?.()?.chatMetadata || chat_metadata || {};
        return { ok: true, chatMetadata: liveMeta, isLive: true, bytesRead: 0 };
    }
    const controller = new AbortController();
    let totalRead = 0;
    try {
        const resp = await fetch('/api/chats/get', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                ch_name: charObj.name,
                file_name: stripJsonl(chatName),
                avatar_url: charObj.avatar,
            }),
            cache: 'no-cache',
            signal: controller.signal,
        });
        if (!resp.ok) {
            return { ok: false, reason: `读取「${chatName}」失败（HTTP ${resp.status}）`, bytesRead: 0, chatMetadata: null };
        }
        if (!resp.body || typeof resp.body.getReader !== 'function') {
            const data = await resp.json();
            if (!Array.isArray(data)) {
                return { ok: false, reason: `「${chatName}」文件头 JSON 格式异常`, bytesRead: 0, chatMetadata: null };
            }
            return {
                ok: true,
                chatMetadata: data[0]?.chat_metadata || {},
                bytesRead: 0,
            };
        }
        const reader = resp.body.getReader();
        const decoder = new TextDecoder('utf-8');
        const parser = createFirstJsonObjectStreamParser();
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
                totalRead += value.byteLength;
                const chunkStr = decoder.decode(value, { stream: true });
                const res = parser.push(chunkStr);
                if (res.done) {
                    await reader.cancel().catch(() => {});
                    try { controller.abort(); } catch { /* ignore */ }
                    if (res.invalid) {
                        return { ok: false, reason: `「${chatName}」文件头 JSON 格式异常`, bytesRead: totalRead, chatMetadata: null };
                    }
                    return { ok: true, chatMetadata: res.obj?.chat_metadata || {}, bytesRead: totalRead };
                }
                if (totalRead >= maxBytes) {
                    await reader.cancel().catch(() => {});
                    try { controller.abort(); } catch { /* ignore */ }
                    return { ok: false, reason: `「${chatName}」文件头超过 16 MB`, bytesRead: totalRead, chatMetadata: null };
                }
            }
        }
        const tail = decoder.decode();
        const res = parser.push(tail);
        if (!res.done || res.invalid) {
            return { ok: false, reason: `「${chatName}」文件头 JSON 格式异常`, bytesRead: totalRead, chatMetadata: null };
        }
        return { ok: true, chatMetadata: res.obj?.chat_metadata || {}, bytesRead: totalRead };
    } catch (err) {
        return {
            ok: false,
            reason: `「${chatName}」请求异常: ${err?.message || err}`,
            bytesRead: totalRead,
            chatMetadata: null,
        };
    }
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

function syncSingleChatActionButtons(stats = null) {
    const hasSel = hasSelectedChat();
    if (busy || !hasSel) {
        if (migrateSingleBtn) {
            migrateSingleBtn.disabled = true;
            migrateSingleBtn.title = '';
        }
        if (writebackBtn) {
            writebackBtn.disabled = true;
            writebackBtn.title = '';
        }
        return;
    }
    if (stats) {
        const hasCcoreData = Number(stats.ccoreFloorBytes || 0) > 0 || Number(stats.ccoreMetaBytes || 0) > 0;
        if (migrateSingleBtn) {
            migrateSingleBtn.disabled = stats.isExternal || !hasCcoreData;
            migrateSingleBtn.title = stats.isExternal
                ? '该聊天已处于外置分体模式'
                : (!hasCcoreData ? '该聊天当前无 ccore 数据，无需瘦身' : '');
        }
        if (writebackBtn) {
            writebackBtn.disabled = !stats.isExternal;
            writebackBtn.title = !stats.isExternal ? '仅外置分体模式的聊天可执行内联回写' : '';
        }
        return;
    }
    if (migrateSingleBtn) {
        migrateSingleBtn.disabled = false;
        migrateSingleBtn.title = '';
    }
    if (writebackBtn) {
        writebackBtn.disabled = false;
        writebackBtn.title = '';
    }
}

function setBusy(flag, label = '') {
    busy = flag;
    if (inspectBtn) inspectBtn.disabled = flag || !hasSelectedChat();
    const matchedStats = (!flag && lastInspect && stripJsonl(lastInspect.chatName) === stripJsonl(getSel().chatName))
        ? lastInspect.stats
        : null;
    syncSingleChatActionButtons(matchedStats);
    if (mergePreviewBtn) mergePreviewBtn.disabled = flag || !hasCharChats();
    if (mergeApplyBtn) mergeApplyBtn.disabled = flag || !lastMergePreview;
    if (relinkScanBtn) relinkScanBtn.disabled = flag || !hasSelectedChat();
    if (orphansScanBtn) orphansScanBtn.disabled = flag;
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
        syncSingleChatActionButtons(stats);
        renderStatusHeader();
    } catch (err) {
        errorLog(LOG_TAG, '体检失败:', err);
        const errMsg = `体检失败：${err?.message || err}`;
        if (reportEl) reportEl.innerHTML = `<div class="reader-loading reader-loading-error">${esc(errMsg)}</div>`;
        showToast.error(errMsg);
        busy = false;
        syncSingleChatActionButtons(null);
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
            const extStats = analyzeChatStorageComposition(messages, meta?.chat_metadata || {});
            lastInspect = { charName: sel.charObj?.name || charName, chatName: sel.chatName, isLive, stats: extStats };
            showToast.info('该聊天已经是外置分体模式');
            busy = false;
            syncSingleChatActionButtons(extStats);
            renderStatusHeader();
            return;
        }

        const preStats = analyzeChatStorageComposition(messages, meta?.chat_metadata || {});
        if (Number(preStats.ccoreFloorBytes || 0) === 0 && Number(preStats.ccoreMetaBytes || 0) === 0) {
            lastInspect = { charName: sel.charObj?.name || charName, chatName: sel.chatName, isLive, stats: preStats };
            renderInspectReport(preStats, { label: chatName });
            showToast.info('该聊天当前无 ccore 数据，无需外置瘦身');
            busy = false;
            syncSingleChatActionButtons(preStats);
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
        invalidateChatHeaderCache(charName, chatName);

        renderInspectReport(mc.afterStats, { label: `${chatName}（迁移完成）` });
        if (reportEl) {
            const note = doc.createElement('div');
            note.className = 'cc-manage-section-note';
            note.style.marginTop = '8px';
            note.innerHTML = `迁移成功！族 <code>${esc(plan.fid)}</code> · 热卷 <b>${plan.summary.modVolumeCount}</b> 个 · 重卷 <b>${plan.summary.extVolumeCount}</b> 个 · 体积 <b>${fmtBytes(mc.beforeStats.totalBytes)} → ${fmtBytes(mc.afterStats.totalBytes)}</b>。`;
            reportEl.appendChild(note);
        }
        lastInspect = { charName: sel.charObj?.name || charName, chatName: sel.chatName, isLive, stats: mc.afterStats };
        busy = false;
        syncSingleChatActionButtons(mc.afterStats);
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
            busy = false;
            syncSingleChatActionButtons(null);
            return;
        }

        if (isLive) {
            await applyToLiveChatAndReload(wb.inlineMeta, wb.inlineMessages);
        } else {
            await saveRawChat(sel.charObj, chatName, wb.inlineMeta, wb.inlineMessages);
            hooks?.invalidateChatFileCache?.(chatName, sel.charObj);
        }
        invalidateChatHeaderCache(sel.charObj?.name || getCurrentChatDetails?.()?.characterName || '', chatName);

        const stats = analyzeChatStorageComposition(wb.inlineMessages, wb.inlineMeta?.chat_metadata || {});
        lastInspect = { charName: sel.charObj?.name || '', chatName: sel.chatName, isLive, stats };
        renderInspectReport(stats, { label: `${chatName}（已内联回写）` });
        busy = false;
        syncSingleChatActionButtons(stats);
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

function renderMergeBranchCheckboxes(checkedSet = new Set()) {
    if (!mergeBaseSel || !mergeBranchesEl) return;
    const sel = getSel();
    const baseName = mergeBaseSel.value;
    const baseInfo = getPeekedHeaderSync(sel.charObj, baseName);
    const baseHash = baseInfo?.ok ? baseInfo.chatIdHash : '';
    const checked = checkedSet instanceof Set ? checkedSet : new Set(Array.isArray(checkedSet) ? checkedSet : []);

    const rawItems = (sel.charObj && Array.isArray(sel.chatList))
        ? sel.chatList.filter(c => {
            const n = stripJsonl(c?.file_name);
            return n && n !== baseName;
        })
        : [];
    if (rawItems.length === 0) {
        mergeBranchesEl.innerHTML = '<div class="cc-manage-section-note">无其他可选分支聊天。</div>';
        return;
    }

    const enriched = rawItems.map(c => {
        const name = stripJsonl(c?.file_name);
        const info = getPeekedHeaderSync(sel.charObj, name);
        const brHash = info?.ok ? info.chatIdHash : '';
        let lineage = 'unscanned'; // 'same' | 'diff' | 'nohash' | 'unscanned'
        if (info?.ok) {
            if (baseHash && brHash) {
                lineage = brHash === baseHash ? 'same' : 'diff';
            } else if (!brHash) {
                lineage = 'nohash';
            }
        }
        return { c, name, info, brHash, lineage };
    });

    const sortRank = { same: 0, unscanned: 1, nohash: 1, diff: 2 };
    enriched.sort((a, b) => sortRank[a.lineage] - sortRank[b.lineage]);

    const badgeHtml = (lineage) => {
        if (lineage === 'same') {
            return '<span style="display:inline-block;padding:0 6px;border-radius:999px;font-size:11px;font-weight:600;background:rgba(16,185,129,0.16);color:#059669;border:1px solid rgba(16,185,129,0.35);">同源 fork</span>';
        }
        if (lineage === 'diff') {
            return '<span style="display:inline-block;padding:0 6px;border-radius:999px;font-size:11px;font-weight:600;background:rgba(239,68,68,0.12);color:#dc2626;border:1px solid rgba(239,68,68,0.3);">非同源（禁止归并）</span>';
        }
        if (lineage === 'nohash') {
            return '<span style="display:inline-block;padding:0 6px;border-radius:999px;font-size:11px;background:rgba(107,114,128,0.14);color:#6b7280;border:1px solid rgba(107,114,128,0.3);">无 chat_id_hash</span>';
        }
        return '';
    };

    mergeBranchesEl.innerHTML = `
        <div style="display:flex;gap:6px;margin-bottom:4px;align-items:center;flex-wrap:wrap;">
            <button type="button" class="btn-secondary" data-storage-act="branch-same-lineage" style="padding:2px 8px;font-size:12px;">自动筛选同源分支</button>
            <button type="button" class="btn-secondary" data-storage-act="branch-none" style="padding:2px 8px;font-size:12px;">全不选</button>
            <span style="font-size:12px;color:var(--text-muted,#9ca3af);">点击「自动筛选同源分支」将按 chat_id_hash 快速识别并勾选同源 fork；不同 chat_id_hash 的平行聊天会被自动拦截。</span>
        </div>
        ${enriched.map(({ c, name, lineage }) => {
            const sizeLabel = c?.file_size ? ` (${c.file_size})` : '';
            const label = `${isSameAsLiveChat(sel.charObj.name, name) ? '● ' : ''}${name}${sizeLabel}`;
            const isDiff = lineage === 'diff';
            const isChecked = !isDiff && checked.has(name);
            const titleAttr = isDiff ? ' title="chat_id_hash 与基准主线不一致，禁止归并"' : '';
            const rowStyle = isDiff ? 'opacity:0.65;cursor:not-allowed;' : 'cursor:pointer;';
            return `
                <label style="display:flex;align-items:center;gap:6px;font-size:12px;padding:3px 0;${rowStyle}"${titleAttr}>
                    <input type="checkbox" class="storage-branch-cb" value="${esc(name)}" ${isChecked ? 'checked' : ''} ${isDiff ? 'disabled' : ''} />
                    <span>${esc(label)}</span>
                    ${badgeHtml(lineage)}
                </label>
            `;
        }).join('')}
    `;
    mergeBranchesEl.querySelector('[data-storage-act="branch-same-lineage"]')?.addEventListener('click', () => {
        void onAutoSelectSameLineageClick();
    });
    mergeBranchesEl.querySelector('[data-storage-act="branch-none"]')?.addEventListener('click', () => {
        mergeBranchesEl.querySelectorAll('.storage-branch-cb:not(:disabled)').forEach(cb => { cb.checked = false; });
    });
}

async function onAutoSelectSameLineageClick() {
    if (busy || !hasCharChats() || !mergeBaseSel || !mergeBranchesEl) return;
    const sel = getSel();
    const baseName = mergeBaseSel.value;
    if (!baseName) return;

    const others = (sel.charObj && Array.isArray(sel.chatList))
        ? sel.chatList.map(c => stripJsonl(c?.file_name)).filter(n => n && n !== baseName)
        : [];
    const closeToast = showProgressToast(`正在按 chat_id_hash 筛选同源分支…`);
    progressStart({ delay: 0 });
    setBusy(true, '正在快速读取各聊天文件头校验血缘…');
    await nextFrame();
    try {
        const baseInfo = await getCachedChatHeaderInfo(sel.charObj, baseName);
        if (!baseInfo.ok) {
            showToast.error(`读取基准主线文件头失败：${baseInfo.reason || '未知错误'}`);
            return;
        }
        const matchedSet = new Set();
        let diffCount = 0;
        let noHashCount = 0;
        let failCount = 0;

        for (let i = 0; i < others.length; i++) {
            const name = others[i];
            closeToast.update(`正在校验血缘 (${i + 1}/${others.length})：「${name}」…`);
            const info = await getCachedChatHeaderInfo(sel.charObj, name);
            if (!info.ok) {
                failCount += 1;
                continue;
            }
            if (!baseInfo.chatIdHash || !info.chatIdHash) {
                noHashCount += 1;
            } else if (info.chatIdHash === baseInfo.chatIdHash) {
                matchedSet.add(name);
            } else {
                diffCount += 1;
            }
            if (i % 6 === 5) await nextFrame();
        }

        renderMergeBranchCheckboxes(matchedSet);
        if (!baseInfo.chatIdHash) {
            showToast.warning('基准主线缺少 chat_id_hash，无法自动判断同源分支，请手动核对勾选');
        } else if (matchedSet.size > 0) {
            showToast.success(`已自动勾选 ${matchedSet.size} 个同源 fork（拦截非同源 ${diffCount} 个${failCount ? `，读取失败 ${failCount} 个` : ''}）`);
        } else {
            showToast.info(`未发现与基准同源的 fork（非同源 ${diffCount} 个${noHashCount ? `，无 hash ${noHashCount} 个` : ''}）`);
        }
    } catch (err) {
        errorLog(LOG_TAG, '筛选同源分支失败:', err);
        showToast.error(`筛选同源分支失败：${err?.message || err}`);
    } finally {
        closeToast();
        progressDone();
        setBusy(false);
        renderStatusHeader();
    }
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

    const closeToast = showProgressToast(`正在校验基准主线「${baseName}」chat_id_hash…`);
    if (mergePreviewBtn) mergePreviewBtn.textContent = '扫描中…';
    if (mergeResultEl) mergeResultEl.innerHTML = `<div class="reader-loading">正在快速校验所选分支的 chat_id_hash 血缘…</div>`;
    progressStart({ delay: 0 });
    setBusy(true, '正在校验 chat_id_hash 并计算 chainHash 公共历史…');
    await nextFrame();
    try {
        // 先流式只读文件头，在下载完整 .jsonl 前硬拦截非同源平行聊天
        const baseInfo = await getCachedChatHeaderInfo(sel.charObj, baseName);
        if (!baseInfo.ok) {
            throw new Error(`读取基准主线文件头失败：${baseInfo.reason || '未知错误'}`);
        }
        const rejectedBranches = [];
        const acceptedBranchNames = [];
        const branchHashStatus = new Map();
        for (let i = 0; i < branchNames.length; i++) {
            const bName = branchNames[i];
            closeToast.update(`正在校验血缘 (${i + 1}/${branchNames.length})：「${bName}」…`);
            const brInfo = await getCachedChatHeaderInfo(sel.charObj, bName);
            const brHash = brInfo.ok ? brInfo.chatIdHash : '';
            if (baseInfo.chatIdHash && brHash && brHash !== baseInfo.chatIdHash) {
                rejectedBranches.push({ chatName: bName, brHash, baseHash: baseInfo.chatIdHash });
            } else {
                acceptedBranchNames.push(bName);
                branchHashStatus.set(bName, (baseInfo.chatIdHash && brHash && brHash === baseInfo.chatIdHash) ? 'same' : 'nohash');
            }
        }

        renderMergeBranchCheckboxes(new Set(acceptedBranchNames));

        if (acceptedBranchNames.length === 0) {
            lastMergePreview = null;
            if (mergeApplyBtn) mergeApplyBtn.disabled = true;
            if (mergeResultEl) {
                mergeResultEl.innerHTML = `<div class="cc-manage-section-note" style="border-left:3px solid #ef4444;padding-left:10px;">
                    <b style="color:#dc2626;">已拦截全部所选聊天（chat_id_hash 与基准主线不一致）</b><br>
                    基准「${esc(baseName)}」hash：<code>${esc(baseInfo.chatIdHash)}</code>
                    <div style="margin-top:4px;font-size:12px;">
                        ${rejectedBranches.map(r => `• ${esc(r.chatName)}（hash：<code>${esc(r.brHash)}</code>）`).join('<br>')}
                    </div>
                </div>`;
            }
            showToast.warning('所选聊天与基准 chat_id_hash 不一致，已拦截归并');
            return;
        }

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
        for (let i = 0; i < acceptedBranchNames.length; i++) {
            const bName = acceptedBranchNames[i];
            const prefix = `正在读取分支 (${i + 1}/${acceptedBranchNames.length})`;
            if (mergeResultEl) mergeResultEl.innerHTML = `<div class="reader-loading">${esc(`${prefix}「${bName}」…`)}</div>`;
            closeToast.update(`${prefix}「${bName}」…`);
            await nextFrame();
            const b = await loadOne(bName, prefix);
            const hashMsg = `正在计算分支 (${i + 1}/${acceptedBranchNames.length})「${bName}」的 chainHash 匹配…`;
            if (mergeResultEl) mergeResultEl.innerHTML = `<div class="reader-loading">${esc(hashMsg)}</div>`;
            closeToast.update(hashMsg);
            await nextFrame();
            const match = matchForkBranchesByChainHash(baseChat.messages, b.messages, { minEditTextLen: 20 });
            branchChats.push(b);
            previews.push({ branchIdx: i, chatName: b.chatName, hashStatus: branchHashStatus.get(bName) || 'nohash', match });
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
            const rejectedBanner = rejectedBranches.length > 0
                ? `<div class="cc-manage-section-note" style="margin-bottom:8px;border-left:3px solid #ef4444;padding-left:10px;">
                    <b style="color:#dc2626;">已自动跳过 ${rejectedBranches.length} 个非同源聊天（chat_id_hash 与基准不一致）：</b><br>
                    <span style="font-size:12px;">${rejectedBranches.map(r => esc(r.chatName)).join('、')}</span>
                </div>`
                : '';
            mergeResultEl.innerHTML = rejectedBanner + lastMergePreview.previews.map(p => {
                const hashBadge = p.hashStatus === 'same'
                    ? '<span style="display:inline-block;padding:0 6px;border-radius:999px;font-size:11px;font-weight:600;background:rgba(16,185,129,0.16);color:#059669;border:1px solid rgba(16,185,129,0.35);margin-left:4px;">同源 chat_id_hash 一致</span>'
                    : '<span style="display:inline-block;padding:0 6px;border-radius:999px;font-size:11px;background:rgba(107,114,128,0.14);color:#6b7280;border:1px solid rgba(107,114,128,0.3);margin-left:4px;">无 chat_id_hash，仅按正文比对</span>';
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
                    <b>分支「${esc(p.chatName)}」</b> → 基准「${esc(baseChat.chatName)}」${hashBadge}：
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

    // 二次兜底校验：禁止不同 chat_id_hash 的聊天强行写入同一族
    const baseHash = getChatIdHash(baseChat.meta?.chat_metadata);
    if (baseHash) {
        const mismatched = branchChats.filter(br => {
            const brHash = getChatIdHash(br.meta?.chat_metadata);
            return brHash && brHash !== baseHash;
        });
        if (mismatched.length > 0) {
            showToast.error(`检测到非同源聊天（chat_id_hash 不一致）：${mismatched.map(b => b.chatName).join('、')}，已中止归并`);
            return;
        }
    }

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
            invalidateChatHeaderCache(mc.charName, mc.chatName);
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
    lastRelinkPlan = null;
    if (reportEl) reportEl.innerHTML = '';
    if (relinkResultEl) relinkResultEl.innerHTML = '';
    renderStatusHeader();
    if (inspectBtn) inspectBtn.disabled = busy || !hasSelectedChat();
    syncSingleChatActionButtons(null);
    if (relinkScanBtn) relinkScanBtn.disabled = busy || !hasSelectedChat();
    if (relinkApplyBtn) relinkApplyBtn.disabled = true;
    renderMergeControls();
    void refreshRelinkFamilyOptions();
}

async function refreshRelinkFamilyOptions() {
    if (!relinkFidSel) return;
    try {
        const families = await externalChatStore.listAllExternalFamilies();
        const prevVal = relinkFidSel.value;
        relinkFidSel.innerHTML = '<option value="">— 选择已有外置族 —</option>' + families.map(f => {
            const label = `${f.fid} · ${f.charName || '未命名'} (${f.chats.join(' / ') || '无聊天名'})`;
            return `<option value="${esc(f.fid)}">${esc(label)}</option>`;
        }).join('');
        if (prevVal && families.some(f => f.fid === prevVal)) {
            relinkFidSel.value = prevVal;
        }
    } catch { /* 忽略索引拉取失败，用户仍可手动输入 fid */ }
}

function downloadJsonBlob(fileName, data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = doc.createElement('a');
    a.href = url;
    a.download = fileName;
    doc.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

async function onRelinkScanClick() {
    if (busy || !hasSelectedChat()) return;
    const fid = String(relinkFidInput?.value || relinkFidSel?.value || '').trim();
    if (!fid) {
        showToast.warning('请先选择或手动输入目标族 fid');
        return;
    }
    const sel = getSel();
    const isLive = sel.isCurrent || (sel.charObj && isSameAsLiveChat(sel.charObj.name, sel.chatName));
    const closeToast = showProgressToast(`正在扫描断链楼层（族 ${fid}）…`);
    if (relinkScanBtn) relinkScanBtn.textContent = '扫描中…';
    if (relinkResultEl) relinkResultEl.innerHTML = `<div class="reader-loading">正在加载族 ${esc(fid)} 与聊天正文…</div>`;
    progressStart({ delay: 0 });
    setBusy(true, '正在扫描断链楼层…');
    await nextFrame();
    try {
        let meta;
        let messages;
        if (isLive) {
            meta = { chat_metadata: { ...(chat_metadata || {}) } };
            messages = chat;
        } else {
            const loaded = await fetchRawChat(sel.charObj, sel.chatName);
            meta = loaded.meta;
            messages = loaded.messages;
        }
        const family = await externalChatStore.loadFamilyForInspection(fid);
        if (family.swipesMod.size === 0 && family.swipesExt.size === 0) {
            throw new Error(`未在外置族 ${fid} 中读取到任何 sid 记录`);
        }
        const plan = planOriginRelink(messages, family, { minScore: 90 });
        lastRelinkPlan = {
            fid,
            isLive,
            charObj: sel.charObj,
            chatName: stripJsonl(sel.chatName),
            meta,
            messages,
            candidates: plan.candidates,
            selectedIndices: new Set(plan.candidates.map((_, i) => i)),
        };

        if (relinkResultEl) {
            if (plan.candidates.length === 0) {
                relinkResultEl.innerHTML = `<div class="cc-manage-section-note">未发现可重绑的断链楼层（未匹配孤儿 sid：${plan.unmatchedSids.length} 条）。</div>`;
            } else {
                relinkResultEl.innerHTML = `
                    <div class="cc-manage-section-note" style="margin-bottom:6px;">
                        找到 <b>${plan.candidates.length}</b> 条可恢复的断链指针（未匹配：${plan.unmatchedSids.length} 条）。
                    </div>
                    <label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600;padding:4px 0;cursor:pointer;">
                        <input type="checkbox" class="storage-relink-all-cb" checked />
                        <span>全选全部 ${plan.candidates.length} 条候选</span>
                    </label>
                    <div style="max-height:260px;overflow:auto;">
                        ${plan.candidates.slice(0, 100).map((c, idx) => `
                            <label style="display:flex;align-items:flex-start;gap:6px;font-size:12px;padding:3px 0;cursor:pointer;">
                                <input type="checkbox" class="storage-relink-item-cb" data-idx="${idx}" checked />
                                <span>#${c.floor} (swipe ${c.outerSwipe}) · 分数 ${c.score} · [${esc(c.generators.join(', '))}] · ${esc(c.snippet)}</span>
                            </label>
                        `).join('')}
                        ${plan.candidates.length > 100 ? `<div class="cc-manage-section-note">…共 ${plan.candidates.length} 条，上方全选已包含全部</div>` : ''}
                    </div>
                `;
                const master = relinkResultEl.querySelector('.storage-relink-all-cb');
                master?.addEventListener('change', () => {
                    const checked = Boolean(master.checked);
                    lastRelinkPlan.selectedIndices.clear();
                    if (checked) lastRelinkPlan.candidates.forEach((_, i) => lastRelinkPlan.selectedIndices.add(i));
                    relinkResultEl.querySelectorAll('.storage-relink-item-cb').forEach(cb => { cb.checked = checked; });
                    master.indeterminate = false;
                });
                relinkResultEl.querySelectorAll('.storage-relink-item-cb').forEach(cb => {
                    cb.addEventListener('change', () => {
                        const idx = Number(cb.getAttribute('data-idx'));
                        if (cb.checked) lastRelinkPlan.selectedIndices.add(idx);
                        else lastRelinkPlan.selectedIndices.delete(idx);
                        if (master) {
                            const total = lastRelinkPlan.candidates.length;
                            const n = lastRelinkPlan.selectedIndices.size;
                            master.checked = total > 0 && n === total;
                            master.indeterminate = n > 0 && n < total;
                        }
                    });
                });
            }
        }
        if (relinkApplyBtn) relinkApplyBtn.disabled = plan.candidates.length === 0;
    } catch (err) {
        errorLog(LOG_TAG, 'Re-link 扫描失败:', err);
        const msg = `扫描失败：${err?.message || err}`;
        if (relinkResultEl) relinkResultEl.innerHTML = `<div class="reader-loading reader-loading-error">${esc(msg)}</div>`;
        showToast.error(msg);
    } finally {
        closeToast();
        progressDone();
        if (relinkScanBtn) relinkScanBtn.textContent = '扫描断链楼层';
        setBusy(false);
        if (relinkScanBtn) relinkScanBtn.disabled = !hasSelectedChat();
        if (relinkApplyBtn) relinkApplyBtn.disabled = !lastRelinkPlan || lastRelinkPlan.selectedIndices.size === 0;
        renderStatusHeader();
    }
}

async function onRelinkApplyClick() {
    if (busy || !lastRelinkPlan || lastRelinkPlan.selectedIndices.size === 0) return;
    const accepted = lastRelinkPlan.candidates.filter((_, i) => lastRelinkPlan.selectedIndices.has(i));
    const ok = await confirmWithDialog(doc, {
        title: '确认反向重绑断链楼层',
        message: `即将把 ${accepted.length} 条外置 sid 指针重新绑定到「${lastRelinkPlan.chatName}」（族 ${lastRelinkPlan.fid}）。`,
        hint: '建议先备份对应 .jsonl 文件。不会修改或删除任何外置数据文件。',
        confirmText: '确认重绑',
    });
    if (!ok) return;

    const closeToast = showProgressToast('正在写回重绑指针…');
    if (relinkApplyBtn) relinkApplyBtn.textContent = '重绑中…';
    progressStart({ delay: 0 });
    setBusy(true, '正在写回重绑指针…');
    await nextFrame();
    try {
        const prevChatMeta = lastRelinkPlan.meta?.chat_metadata || {};
        const applied = applyOriginRelinkToMessages(lastRelinkPlan.messages, prevChatMeta, {
            fid: lastRelinkPlan.fid,
            acceptedCandidates: accepted,
        });
        const nextMeta = { ...(lastRelinkPlan.meta || {}), chat_metadata: applied.relinkedMeta };
        if (lastRelinkPlan.isLive) {
            await applyToLiveChatAndReload(nextMeta, applied.relinkedMessages);
        } else {
            await saveRawChat(lastRelinkPlan.charObj, lastRelinkPlan.chatName, nextMeta, applied.relinkedMessages);
            hooks?.invalidateChatFileCache?.(lastRelinkPlan.chatName, lastRelinkPlan.charObj);
        }
        if (relinkResultEl) {
            relinkResultEl.innerHTML = `<div class="cc-manage-section-note">反向重绑完成！已恢复 <b>${applied.linkedCount}</b> 条楼层 swipe 指针。</div>`;
        }
        lastRelinkPlan = null;
        if (relinkApplyBtn) relinkApplyBtn.disabled = true;
        showToast.success(`已恢复 ${applied.linkedCount} 条断链指针`);
    } catch (err) {
        errorLog(LOG_TAG, 'Re-link 写回失败:', err);
        const msg = `重绑失败：${err?.message || err}`;
        if (relinkResultEl) relinkResultEl.innerHTML = `<div class="reader-loading reader-loading-error">${esc(msg)}</div>`;
        showToast.error(msg);
    } finally {
        closeToast();
        progressDone();
        if (relinkApplyBtn) relinkApplyBtn.textContent = '确认重绑所选楼层';
        setBusy(false);
        if (relinkScanBtn) relinkScanBtn.disabled = !hasSelectedChat();
        renderStatusHeader();
    }
}

async function onOrphansScanClick() {
    if (busy || !orphansResultEl) return;
    const closeToast = showProgressToast('正在扫描全部外置族…');
    if (orphansScanBtn) orphansScanBtn.textContent = '扫描中…';
    orphansResultEl.innerHTML = '<div class="reader-loading">正在读取全局索引与各外置族信息…</div>';
    progressStart({ delay: 0 });
    setBusy(true, '正在扫描全部外置族…');
    await nextFrame();
    try {
        const families = await externalChatStore.listAllExternalFamilies();
        if (families.length === 0) {
            orphansResultEl.innerHTML = '<div class="cc-manage-section-note">当前 user/files/ 索引中没有已登记的外置聊天族。</div>';
            return;
        }
        const liveMeta = getContext?.()?.chatMetadata || chat_metadata || {};
        const livePtr = getExternalChatPointer(liveMeta);
        const liveDetails = getCurrentChatDetails?.();
        const liveCharName = String(liveDetails?.characterName || '').trim();
        const liveChatName = stripJsonl(liveDetails?.sessionName || '');

        const boundChatsByFid = new Map();
        const incompleteChars = new Set();
        const incompleteReasonsByChar = new Map();
        const addIncomplete = (charName, reason) => {
            const key = String(charName || '').trim();
            if (!key) return;
            incompleteChars.add(key);
            if (reason) {
                let list = incompleteReasonsByChar.get(key);
                if (!list) {
                    list = [];
                    incompleteReasonsByChar.set(key, list);
                }
                if (!list.includes(reason)) list.push(reason);
                warnLog(LOG_TAG, '[OrphansScan]', key, reason);
            }
        };
        const recordBinding = (fid, entry) => {
            if (!fid) return;
            let list = boundChatsByFid.get(fid);
            if (!list) {
                list = [];
                boundChatsByFid.set(fid, list);
            }
            const key = `${entry.charName}::${entry.chatName}`;
            if (!list.some(x => `${x.charName}::${x.chatName}` === key)) {
                list.push(entry);
            }
        };

        // 先登记当前已打开聊天（即使有未落盘的指针变更也不漏）
        if (livePtr?.fid && liveCharName && liveChatName) {
            recordBinding(livePtr.fid, {
                charName: liveCharName,
                chatName: liveChatName,
                cid: livePtr.cid || '',
                isLive: true,
            });
        }

        // 收集需要校验绑定关系的角色列表
        const charNamesToCheck = new Set();
        for (const f of families) {
            const cn = String(f.charName || '').trim();
            if (cn) charNamesToCheck.add(cn);
        }
        if (liveCharName) charNamesToCheck.add(liveCharName);

        const allChars = (Array.isArray(characters) && characters.length > 0)
            ? characters
            : (Array.isArray(getContext?.()?.characters) ? getContext().characters : []);
        const scanTargets = [];
        for (const charName of charNamesToCheck) {
            const matched = [];
            for (let ci = 0; ci < allChars.length; ci++) {
                const c = allChars[ci];
                if (c && String(c.name || '').trim() === charName) {
                    matched.push({ charObj: c, charIdx: ci });
                }
            }
            if (matched.length === 0) {
                addIncomplete(charName, `角色列表未找到「${charName}」`);
                continue;
            }
            for (const { charObj, charIdx } of matched) {
                const res = await fetchCharChatNames(charObj, charIdx);
                if (!res.ok) {
                    addIncomplete(charName, res.reason || '读取角色聊天列表失败');
                    continue;
                }
                for (const chatName of res.names) {
                    scanTargets.push({ charName, charObj, chatName });
                }
            }
        }

        // 流式只读各聊天文件头（第 0 个对象），反查哪些真实聊天仍指向哪个 fid
        for (let i = 0; i < scanTargets.length; i++) {
            const { charName, charObj, chatName } = scanTargets[i];
            const label = `正在校验聊天绑定关系 (${i + 1}/${scanTargets.length})：${charObj.name} / ${chatName}…`;
            closeToast.update(label);
            if (orphansResultEl && (i === 0 || i % 8 === 0)) {
                orphansResultEl.innerHTML = `<div class="reader-loading">${esc(label)}</div>`;
                await nextFrame();
            }
            const res = await peekChatMetadataFast(charObj, chatName);
            if (!res.ok) {
                addIncomplete(charName, res.reason || `读取「${chatName}」文件头失败`);
                continue;
            }
            const ptr = getExternalChatPointer(res.chatMetadata);
            if (ptr?.fid) {
                recordBinding(ptr.fid, {
                    charName: String(charObj.name || '').trim(),
                    chatName,
                    cid: ptr.cid || '',
                    isLive: Boolean(res.isLive),
                });
            }
        }

        const cards = [];

        for (let i = 0; i < families.length; i++) {
            const f = families[i];
            const famCharName = String(f.charName || '').trim();
            closeToast.update(`正在分析外置族 (${i + 1}/${families.length})：${f.fid}…`);
            const family = await externalChatStore.loadFamilyForInspection(f.fid);
            const refSids = new Set();
            let hasFloorSidsCatalog = false;
            for (const slot of family.chats.values()) {
                if (slot?.floorSids && typeof slot.floorSids === 'object' && Object.keys(slot.floorSids).length > 0) {
                    hasFloorSidsCatalog = true;
                    for (const entry of Object.values(slot.floorSids)) {
                        if (entry?.s && typeof entry.s === 'object') {
                            for (const rawSid of Object.values(entry.s)) {
                                const sid = parseSwipePointer(rawSid)?.sid || String(rawSid || '');
                                if (sid) refSids.add(sid);
                            }
                        }
                    }
                }
            }
            const boundChats = boundChatsByFid.get(f.fid) || [];
            const status = boundChats.length > 0
                ? 'active'
                : ((!famCharName || incompleteChars.has(famCharName)) ? 'unverified' : 'detached');
            const incompleteReasons = incompleteReasonsByChar.get(famCharName) || [];
            const isCurrentActive = livePtr?.fid === f.fid;
            const totalVolBytes = [...family.partBytesMod.values(), ...family.partBytesExt.values()].reduce((s, v) => s + Number(v || 0), 0);
            const orphanInfo = inspectOrphanRecords({ family, referencedSids: refSids });
            cards.push({ f, family, totalVolBytes, isCurrentActive, boundChats, status, incompleteReasons, hasFloorSidsCatalog, orphanInfo, refSidCount: refSids.size });
        }

        const statusOrder = { active: 0, detached: 1, unverified: 2 };
        cards.sort((a, b) => (statusOrder[a.status] - statusOrder[b.status]) || (Number(b.f.updatedAt || 0) - Number(a.f.updatedAt || 0)));

        const renderCards = () => {
            const renderBadge = (c) => {
                if (c.status === 'active') {
                    return `<span style="display:inline-block;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:600;background:rgba(16,185,129,0.16);color:#059669;border:1px solid rgba(16,185,129,0.35);">活跃绑定中（${c.boundChats.length} 个聊天）</span>`;
                }
                if (c.status === 'detached') {
                    return `<span style="display:inline-block;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:600;background:rgba(245,158,11,0.16);color:#b45309;border:1px solid rgba(245,158,11,0.38);">已脱钩旧族（可安全清理）</span>`;
                }
                return `<span style="display:inline-block;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:600;background:rgba(107,114,128,0.16);color:#4b5563;border:1px solid rgba(107,114,128,0.35);">状态未完全确认</span>`;
            };
            const renderBindingLine = (c) => {
                const indexChats = c.f.chats.join('、') || '（无）';
                if (c.status === 'active') {
                    const boundText = c.boundChats.map(b => b.isLive ? `${b.chatName}（当前打开）` : b.chatName).join('、');
                    const boundSet = new Set(c.boundChats.map(b => b.chatName));
                    const extraIdx = c.f.chats.filter(n => !boundSet.has(n));
                    const histHint = extraIdx.length > 0 ? ` · 索引曾记录：${esc(extraIdx.join('、'))}` : '';
                    return `<span style="color:#059669;font-weight:500;">当前真实绑定聊天：${esc(boundText)}</span>${histHint}`;
                }
                if (c.status === 'detached') {
                    return `<span style="color:#b45309;">该角色下已无任何聊天指向此族（例如内联回写或重新迁移后的旧残留），可安全清理。索引曾记录：${esc(indexChats)}</span>`;
                }
                let reasonHint = '';
                if (c.incompleteReasons && c.incompleteReasons.length > 0) {
                    const shown = c.incompleteReasons.slice(0, 2).join('；');
                    const extra = c.incompleteReasons.length > 2 ? ` 等共 ${c.incompleteReasons.length} 项` : '';
                    reasonHint = ` · 未能完全确认原因：${esc(shown + extra)}`;
                }
                return `<span style="color:var(--text-secondary,#6b7280);">部分聊天文件头未能读取或角色已不在当前列表，无法完全确认是否仍有引用，清理前请先导出备份。索引记录：${esc(indexChats)}${reasonHint}</span>`;
            };
            const renderStatsLine = (c) => {
                const base = `热卷 ${c.f.modParts.length} / 重卷 ${c.f.extParts.length} · 总计 <b>${fmtBytes(c.totalVolBytes)}</b> · 总 sid ${c.orphanInfo.totalSids}`;
                if (!c.hasFloorSidsCatalog) {
                    if (c.status === 'active') {
                        return `${base} · 早期外置族（尚未建立楼层引用目录，打开该聊天触发一次保存后自动补建；当前数据正常使用中，并非孤儿）`;
                    }
                    if (c.status === 'detached') {
                        return `${base}（整族已脱钩、无任何聊天引用，可直接点右侧「清理整族分卷」）`;
                    }
                    return `${base} · 未建楼层目录，无法区分孤儿`;
                }
                return `${base} · 已登记引用 ${c.refSidCount} · 未登记孤儿 <b>${c.orphanInfo.orphans.length}</b> (${fmtBytes(c.orphanInfo.totalOrphanBytes)})`;
            };
            const renderOrphanBtn = (c, idx) => {
                if (!c.hasFloorSidsCatalog && c.status === 'active') {
                    return `<button type="button" class="btn-secondary" data-fam-act="orphans" data-idx="${idx}" disabled title="早期 S2 外置族尚未建立楼层引用目录，请先打开该聊天触发一次保存以自动补建">查看孤儿 (需先补建目录)</button>`;
                }
                return `<button type="button" class="btn-secondary" data-fam-act="orphans" data-idx="${idx}" ${c.orphanInfo.orphans.length === 0 ? 'disabled' : ''}>查看孤儿 (${c.orphanInfo.orphans.length})</button>`;
            };
            const cardBorder = (c) => {
                if (c.status === 'active') return 'border-left:3px solid #10b981;';
                if (c.status === 'detached') return 'border-left:3px solid #f59e0b;';
                return 'border-left:3px solid #9ca3af;';
            };
            orphansResultEl.innerHTML = cards.map((c, idx) => `
                <div class="cc-manage-section-note" data-fam-card="${idx}" style="margin-bottom:8px;${cardBorder(c)}padding-left:10px;">
                    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
                        <div>
                            <b>${esc(c.f.charName || '未命名角色')}</b> · <code>${esc(c.f.fid)}</code>
                            ${renderBadge(c)}
                            ${c.isCurrentActive ? '<span style="color:var(--accent,#3b82f6);font-weight:600;margin-left:4px;">[当前打开]</span>' : ''}
                            <br>
                            <span style="font-size:12px;">${renderBindingLine(c)}</span>
                            <br>
                            <span style="font-size:12px;color:var(--text-secondary,#6b7280);">
                                ${renderStatsLine(c)}
                            </span>
                        </div>
                        <div style="display:flex;flex-wrap:wrap;gap:6px;">
                            <button type="button" class="btn-secondary" data-fam-act="export" data-idx="${idx}">导出 JSON</button>
                            ${renderOrphanBtn(c, idx)}
                            <button type="button" class="btn-secondary" data-fam-act="delete" data-idx="${idx}" ${c.status === 'active' ? 'disabled title="仍有活跃聊天绑定此族，禁止删除以免断链；请先对上述聊天执行「一键内联回写」"' : 'style="color:var(--danger-color,#ef4444);"'} >清理整族分卷</button>
                        </div>
                    </div>
                    <div data-fam-orphans="${idx}" style="margin-top:6px;"></div>
                </div>
            `).join('');

            orphansResultEl.querySelectorAll('[data-fam-act="export"]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const c = cards[Number(btn.getAttribute('data-idx'))];
                    if (!c) return;
                    downloadJsonBlob(`ccore_family_${c.f.fid}_backup.json`, {
                        fid: c.f.fid,
                        manifest: c.family.manifest,
                        chats: Object.fromEntries(c.family.chats.entries()),
                        swipesMod: Object.fromEntries(c.family.swipesMod.entries()),
                        swipesExt: Object.fromEntries(c.family.swipesExt.entries()),
                    });
                    showToast.success(`已导出族 ${c.f.fid} 完整备份 JSON`);
                });
            });

            orphansResultEl.querySelectorAll('[data-fam-act="orphans"]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const idx = Number(btn.getAttribute('data-idx'));
                    const c = cards[idx];
                    const container = orphansResultEl.querySelector(`[data-fam-orphans="${idx}"]`);
                    if (!c || !container) return;
                    if (container.innerHTML) { container.innerHTML = ''; return; }
                    const list = c.orphanInfo.orphans;
                    container.innerHTML = `
                        <div style="font-size:12px;color:var(--text-secondary,#6b7280);margin-bottom:4px;">
                            注：仅基于 chats[cid].floorSids 判定未登记项（早期未生成 floorSids 的族会显示为未登记，<b>清理前务必确认对应聊天已内联回写或不再引用</b>）：
                        </div>
                        <div style="display:flex;gap:6px;align-items:center;margin-bottom:4px;">
                            <button type="button" class="btn-secondary" data-orph-all="${idx}" style="padding:2px 8px;font-size:12px;">全选</button>
                            <button type="button" class="btn-secondary" data-orph-none="${idx}" style="padding:2px 8px;font-size:12px;">全不选</button>
                            <button type="button" class="btn-secondary" data-orph-purge="${idx}" style="padding:2px 8px;font-size:12px;color:var(--danger-color,#ef4444);">清理所选孤儿 sid</button>
                        </div>
                        <div style="max-height:220px;overflow:auto;">
                            ${list.slice(0, 100).map(o => `
                                <label style="display:flex;align-items:flex-start;gap:6px;font-size:12px;padding:2px 0;cursor:pointer;">
                                    <input type="checkbox" class="storage-orph-cb-${idx}" value="${esc(o.sid)}" />
                                    <span><code>${esc(o.sid)}</code> · #${o.origin?.floor ?? '?'} · [${esc(o.generators.join(', '))}] · ${fmtBytes(o.estimatedBytes)} · ${esc(o.origin?.snippet || '')}</span>
                                </label>
                            `).join('')}
                        </div>
                    `;
                    container.querySelector(`[data-orph-all="${idx}"]`)?.addEventListener('click', () => {
                        container.querySelectorAll(`.storage-orph-cb-${idx}`).forEach(cb => { cb.checked = true; });
                    });
                    container.querySelector(`[data-orph-none="${idx}"]`)?.addEventListener('click', () => {
                        container.querySelectorAll(`.storage-orph-cb-${idx}`).forEach(cb => { cb.checked = false; });
                    });
                    container.querySelector(`[data-orph-purge="${idx}"]`)?.addEventListener('click', async () => {
                        const sids = [...container.querySelectorAll(`.storage-orph-cb-${idx}:checked`)].map(cb => cb.value);
                        if (sids.length === 0) { showToast.warning('请先勾选要清理的孤儿 sid'); return; }
                        const ok = await confirmWithDialog(doc, {
                            title: '确认清理孤儿 sid',
                            message: `即将从族 ${c.f.fid} 中永久删除 ${sids.length} 条记录，不可撤销。`,
                            hint: '建议先点「导出 JSON」备份。确认没有任何聊天引用这些 sid 后再执行。',
                            confirmText: '确认删除',
                            danger: true,
                        });
                        if (!ok) return;
                        try {
                            const res = await externalChatStore.purgeOrphanSidsFromFamily(c.f.fid, sids);
                            showToast.success(`已清理 ${res.removedCount} 条孤儿记录`);
                            void onOrphansScanClick();
                        } catch (e) {
                            showToast.error(`清理失败：${e?.message || e}`);
                        }
                    });
                });
            });

            orphansResultEl.querySelectorAll('[data-fam-act="delete"]').forEach(btn => {
                btn.addEventListener('click', async () => {
                    const c = cards[Number(btn.getAttribute('data-idx'))];
                    if (!c || c.status === 'active') return;
                    const warnExtra = c.status === 'unverified'
                        ? '\n【注意】部分聊天文件头未能读取或角色已不在当前列表，状态未完全确认！请务必先点「导出 JSON」备份。'
                        : '';
                    const ok = await confirmWithDialog(doc, {
                        title: `确认清理整族分卷：${c.f.fid}`,
                        message: `即将永久删除族 ${c.f.fid} 的全部热卷(${c.f.modParts.length})/重卷(${c.f.extParts.length})，共 ${fmtBytes(c.totalVolBytes)}，并从全局索引移除。${warnExtra}`,
                        hint: '仅当确认关联聊天均已「一键内联回写」或已删除不再需要时执行；建议先点「导出 JSON」备份。',
                        confirmText: '确认永久删除',
                        danger: true,
                    });
                    if (!ok) return;
                    try {
                        const res = await externalChatStore.deleteExternalFamilyFiles(c.f.fid);
                        if (res.failedFiles.length > 0) {
                            showToast.error(`部分文件删除失败（${res.failedFiles.length} 个），请检查控制台`);
                        } else {
                            showToast.success(`已清理族 ${c.f.fid}（共删除 ${res.deletedFiles.length} 个分卷）`);
                        }
                        await refreshRelinkFamilyOptions();
                        void onOrphansScanClick();
                    } catch (e) {
                        showToast.error(`清理整族失败：${e?.message || e}`);
                    }
                });
            });
        };

        renderCards();
        await refreshRelinkFamilyOptions();
    } catch (err) {
        errorLog(LOG_TAG, '扫描外置族失败:', err);
        const msg = `扫描外置族失败：${err?.message || err}`;
        orphansResultEl.innerHTML = `<div class="reader-loading reader-loading-error">${esc(msg)}</div>`;
        showToast.error(msg);
    } finally {
        closeToast();
        progressDone();
        if (orphansScanBtn) orphansScanBtn.textContent = '扫描全部外置族与未关联记录';
        setBusy(false);
        renderStatusHeader();
    }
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

    relinkFidSel = doc.getElementById('storage-relink-fid-select');
    relinkFidInput = doc.getElementById('storage-relink-fid-input');
    relinkScanBtn = doc.getElementById('storage-relink-scan-btn');
    relinkApplyBtn = doc.getElementById('storage-relink-apply-btn');
    relinkResultEl = doc.getElementById('storage-relink-result');
    orphansScanBtn = doc.getElementById('storage-orphans-scan-btn');
    orphansResultEl = doc.getElementById('storage-orphans-result');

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
    relinkScanBtn?.addEventListener('click', onRelinkScanClick);
    relinkApplyBtn?.addEventListener('click', onRelinkApplyClick);
    orphansScanBtn?.addEventListener('click', onOrphansScanClick);

    refreshExternalStorageSelection();
}
