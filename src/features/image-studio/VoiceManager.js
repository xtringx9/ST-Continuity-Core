// src/features/image-studio/VoiceManager.js
// 多媒体工作台「音声管理」Tab：统一左侧可折叠角色栏 + 多引用音声索引浏览、试听、筛选与显式确认删除（绝不自动删孤儿）。

import voiceIndexStore, { VOICE_INDEX_EVENT } from '../../singleton/voiceIndexStore.js';
import { listRealCharacters } from '../../core/foreignChatData.js';
import { getAvatarThumbUrl } from '../../shared/characterBridge.js';
import { toAudioFetchUrl, deleteAudio } from '../../shared/audioBridge.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';

const ASIDE_OPEN_KEY = 'ccore_vm_aside_open';

let doc = null;
let initialized = false;
let searchTerm = '';
let asideSearch = '';
let selectedChar = '__all__'; // '__all__' | '__orphan__' | charName
let selectedChat = '';
let filterMode = 'all'; // 'all' | 'linked' | 'orphan'
let asideOpen = true;
let scanAbortController = null;

function loadAsidePref() {
    try {
        const v = localStorage.getItem(ASIDE_OPEN_KEY);
        if (v === '0' || v === 'false') return false;
    } catch { /* 忽略 */ }
    return true;
}

function saveAsidePref(val) {
    try {
        localStorage.setItem(ASIDE_OPEN_KEY, val ? '1' : '0');
    } catch { /* 忽略 */ }
}

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatDuration(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '-';
    return `${(n / 1000).toFixed(1)}s`;
}

function formatRefBadge(ref) {
    if (!ref) return '';
    const loc = ref.extraGenName
        ? `番外:${ref.extraGenName}#${ref.mesId}`
        : `#${ref.mesId}`;
    const slotPart = ref.slotId ? ` · ${ref.slotId}` : '';
    const chatPart = [ref.charName, ref.chatName].filter(Boolean).join(' / ');
    return `${chatPart ? `${chatPart} · ` : ''}${loc}${slotPart}`;
}

function syncAsideLayout() {
    if (!doc) return;
    const splitEl = doc.getElementById('vm-split');
    const toggleBtn = doc.getElementById('vm-aside-toggle');
    if (splitEl) {
        splitEl.classList.toggle('is-aside-collapsed', !asideOpen);
    }
    if (toggleBtn) {
        toggleBtn.textContent = asideOpen ? '❮' : '❯';
        toggleBtn.title = asideOpen ? '收起角色栏' : '展开角色栏';
    }
}

function renderAsideItemRow({ active, isEmpty, hasMedia, avatarUrl, fallbackChar, title, subText, count }) {
    const wrap = doc.createElement('div');
    wrap.className = 'binding-tree-char';
    const row = doc.createElement('div');
    row.className = `binding-tree-row${active ? ' active' : ''}${isEmpty ? ' is-empty-char' : ''}`;
    row.title = title;

    if (avatarUrl) {
        const img = doc.createElement('img');
        img.className = 'binding-tree-avatar';
        img.src = avatarUrl;
        img.alt = '';
        img.addEventListener('error', () => {
            const ph = doc.createElement('span');
            ph.className = 'binding-tree-avatar';
            ph.textContent = fallbackChar || '?';
            img.replaceWith(ph);
        });
        row.appendChild(img);
    } else {
        const ph = doc.createElement('span');
        ph.className = 'binding-tree-avatar';
        ph.textContent = fallbackChar || '?';
        row.appendChild(ph);
    }

    if (hasMedia) {
        const dot = doc.createElement('span');
        dot.className = 'np-img-has-media-dot';
        dot.title = `有 ${count} 条音声`;
        row.appendChild(dot);
    }

    const nameEl = doc.createElement('span');
    nameEl.className = 'binding-tree-name';
    nameEl.textContent = title;
    if (subText) nameEl.title = `${title} · ${subText}`;
    row.appendChild(nameEl);

    const badge = doc.createElement('span');
    badge.className = `np-img-aside-badge${hasMedia ? ' has-media' : ''}`;
    badge.textContent = String(count);
    row.appendChild(badge);

    wrap.appendChild(row);
    return { wrap, row };
}

function getItemCharNames(item) {
    const names = new Set();
    const refs = Array.isArray(item?.refs) ? item.refs : [];
    for (const r of refs) {
        const cn = String(r?.charName || '').trim();
        if (cn) names.add(cn);
    }
    return names;
}

function renderAsideAndChatSelect(allItems) {
    const asideList = doc.getElementById('vm-aside-list');
    const chatSel = doc.getElementById('vm-chat-select');

    const countByChar = new Map();
    const chatsByChar = new Map();
    const allChats = new Set();
    let orphanCount = 0;

    for (const item of allItems) {
        const refs = Array.isArray(item?.refs) ? item.refs : [];
        if (refs.length === 0) {
            orphanCount += 1;
            continue;
        }
        const charNames = new Set();
        for (const r of refs) {
            const cn = String(r?.charName || '').trim();
            const chn = String(r?.chatName || '').trim();
            if (cn) charNames.add(cn);
            if (chn) {
                allChats.add(chn);
                if (cn) {
                    if (!chatsByChar.has(cn)) chatsByChar.set(cn, new Set());
                    chatsByChar.get(cn).add(chn);
                }
            }
        }
        for (const cn of charNames) {
            countByChar.set(cn, (countByChar.get(cn) || 0) + 1);
        }
    }

    if (asideList) {
        asideList.innerHTML = '';
        const q = asideSearch.trim().toLowerCase();

        const pickChar = (val) => {
            selectedChar = val;
            selectedChat = '';
            const splitEl = doc.getElementById('vm-split');
            if (splitEl) splitEl.classList.add('is-mobile-detail');
            renderVoiceManager();
        };

        const allRow = renderAsideItemRow({
            active: selectedChar === '__all__',
            isEmpty: false,
            hasMedia: allItems.length > 0,
            avatarUrl: '',
            fallbackChar: '全',
            title: '全部音声',
            subText: '',
            count: allItems.length,
        });
        allRow.row.addEventListener('click', () => pickChar('__all__'));
        asideList.appendChild(allRow.wrap);

        if (orphanCount > 0 || selectedChar === '__orphan__') {
            const orphRow = renderAsideItemRow({
                active: selectedChar === '__orphan__',
                isEmpty: orphanCount === 0,
                hasMedia: orphanCount > 0,
                avatarUrl: '',
                fallbackChar: '!',
                title: '未关联',
                subText: '未被任何聊天槽位引用',
                count: orphanCount,
            });
            orphRow.row.addEventListener('click', () => pickChar('__orphan__'));
            asideList.appendChild(orphRow.wrap);
        }

        const realChars = listRealCharacters();
        const avatarMap = new Map();
        const seenNames = new Set();
        const entries = [];
        for (const rc of realChars) {
            const n = String(rc?.name || '').trim();
            if (!n || seenNames.has(n)) continue;
            seenNames.add(n);
            const av = rc.avatar ? getAvatarThumbUrl(rc.avatar) : '';
            avatarMap.set(n, av);
            entries.push({ name: n, avatarUrl: av, count: countByChar.get(n) || 0 });
        }
        for (const [n, cnt] of countByChar.entries()) {
            if (seenNames.has(n)) continue;
            entries.push({ name: n, avatarUrl: avatarMap.get(n) || '', count: cnt });
        }

        entries.sort((a, b) => {
            if ((b.count > 0) !== (a.count > 0)) return b.count > 0 ? 1 : -1;
            if (b.count !== a.count) return b.count - a.count;
            return a.name.localeCompare(b.name, 'zh-CN');
        });

        for (const e of entries) {
            if (q && !e.name.toLowerCase().includes(q)) continue;
            const itemRow = renderAsideItemRow({
                active: selectedChar === e.name,
                isEmpty: e.count === 0,
                hasMedia: e.count > 0,
                avatarUrl: e.avatarUrl,
                fallbackChar: e.name.slice(0, 1) || '?',
                title: e.name,
                subText: '',
                count: e.count,
            });
            itemRow.row.addEventListener('click', () => pickChar(e.name));
            asideList.appendChild(itemRow.wrap);
        }
    }

    if (chatSel) {
        const showChats = selectedChar === '__all__'
            ? [...allChats]
            : (selectedChar === '__orphan__' ? [] : [...(chatsByChar.get(selectedChar) || [])]);
        showChats.sort((a, b) => a.localeCompare(b, 'zh-CN'));
        if (selectedChat && !showChats.includes(selectedChat)) {
            selectedChat = '';
        }
        chatSel.style.display = showChats.length > 0 ? '' : 'none';
        chatSel.innerHTML = `<option value="">全部聊天</option>`
            + showChats.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
        chatSel.value = selectedChat;
    }
}

export function renderVoiceManager() {
    if (!doc) return;
    syncAsideLayout();
    const listEl = doc.getElementById('vm-list');
    const countEl = doc.getElementById('vm-count');
    if (!listEl) return;

    const allItems = voiceIndexStore.getAllVoiceIndexItems();
    renderAsideAndChatSelect(allItems);

    const q = searchTerm.trim().toLowerCase();
    const filtered = allItems.filter((item) => {
        const refs = Array.isArray(item.refs) ? item.refs : [];
        const refCount = refs.length;
        if (selectedChar === '__orphan__' && refCount > 0) return false;
        if (selectedChar !== '__all__' && selectedChar !== '__orphan__') {
            const cns = getItemCharNames(item);
            if (!cns.has(selectedChar)) return false;
        }
        if (selectedChat) {
            const hitChat = refs.some(r => String(r?.chatName || '').trim() === selectedChat);
            if (!hitChat) return false;
        }
        if (filterMode === 'linked' && refCount === 0) return false;
        if (filterMode === 'orphan' && refCount > 0) return false;
        if (!q) return true;
        const hay = [
            item.path,
            item.voiceName,
            item.textPreview,
            item.provider,
            item.model,
            item.referenceId,
            ...refs.map(formatRefBadge),
        ].join(' ').toLowerCase();
        return hay.includes(q);
    });

    const orphanCount = allItems.filter(it => !Array.isArray(it.refs) || it.refs.length === 0).length;
    if (countEl) {
        countEl.textContent = `共 ${allItems.length} 条（未关联 ${orphanCount}），显示 ${filtered.length} 条`;
    }

    if (filtered.length === 0) {
        listEl.innerHTML = `<div style="padding:24px;text-align:center;opacity:0.7;font-size:13px;grid-column:1 / -1;">
            ${allItems.length === 0 ? '暂无音声索引记录。合成语音后会自动记录；打开本页会自动同步当前聊天，也可点击「重建全局索引」扫描全部历史聊天。' : '当前筛选条件下无匹配音声。'}
        </div>`;
        return;
    }

    listEl.innerHTML = filtered.map((item) => {
        const refs = Array.isArray(item.refs) ? item.refs : [];
        const isOrphan = refs.length === 0;
        const url = toAudioFetchUrl(item.path);
        const badges = isOrphan
            ? '<span style="display:inline-block;padding:1px 6px;border-radius:4px;font-size:11px;background:rgba(245,158,11,0.18);color:#f59e0b;border:1px solid rgba(245,158,11,0.4);">未关联</span>'
            : refs.map(r => `<span style="display:inline-block;padding:1px 6px;border-radius:4px;font-size:11px;background:rgba(128,128,128,0.15);border:1px solid rgba(128,128,128,0.28);">${escapeHtml(formatRefBadge(r))}</span>`).join(' ');

        const refIdText = String(item.referenceId || '').trim();
        const modelText = String(item.model || '').trim();
        const refIdShort = refIdText.length > 10 ? `${refIdText.slice(0, 6)}…${refIdText.slice(-4)}` : refIdText;
        const metaExtra = [
            modelText ? `<span style="display:inline-block;padding:0 5px;border-radius:4px;font-size:10.5px;background:rgba(99,102,241,0.14);border:1px solid rgba(99,102,241,0.3);" title="模型：${escapeHtml(modelText)}">${escapeHtml(modelText)}</span>` : '',
            refIdText ? `<span style="display:inline-block;padding:0 5px;border-radius:4px;font-size:10.5px;background:rgba(16,185,129,0.14);border:1px solid rgba(16,185,129,0.3);font-family:monospace;" title="referenceId：${escapeHtml(refIdText)}">ref:${escapeHtml(refIdShort)}</span>` : '',
        ].filter(Boolean).join(' ');

        return `
            <div class="vm-card" data-path="${escapeHtml(item.path)}" style="display:flex;flex-direction:column;gap:6px;padding:10px 12px;border:1px solid var(--border-color, rgba(128,128,128,0.3));border-radius:8px;background:var(--bg-card, rgba(255,255,255,0.03));">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;">
                        <strong style="font-size:13px;">${escapeHtml(item.voiceName || '未标注角色')}</strong>
                        <span style="font-size:11px;opacity:0.75;">${escapeHtml(item.provider || 'fish')} · ${escapeHtml(item.format || 'mp3')} · ${formatDuration(item.durationMs)}</span>
                        ${metaExtra}
                    </div>
                    <button type="button" class="btn-danger vm-delete-btn" data-path="${escapeHtml(item.path)}" data-refs="${refs.length}" style="padding:2px 8px;font-size:12px;">删除音频文件</button>
                </div>
                ${item.textPreview ? `<div style="font-size:12px;opacity:0.86;word-break:break-word;">${escapeHtml(item.textPreview)}</div>` : ''}
                <audio controls preload="none" src="${escapeHtml(url)}" style="width:100%;height:32px;"></audio>
                <div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;">${badges}</div>
                <div style="font-size:11px;opacity:0.55;word-break:break-all;">${escapeHtml(item.path)}</div>
            </div>
        `;
    }).join('');

    listEl.querySelectorAll('.vm-delete-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const path = btn.getAttribute('data-path') || '';
            const refCount = Number(btn.getAttribute('data-refs') || 0);
            if (!path) return;
            const warn = refCount > 0
                ? `该音频当前仍被 ${refCount} 处聊天/槽位引用！\n确定强制删除磁盘文件并移除索引吗？删除后对应槽位将无法播放。`
                : `确定删除未关联音频文件吗？\n${path}`;
            const ok = await confirmWithDialog(doc, warn, '删除音声文件');
            if (!ok) return;
            try {
                await deleteAudio(path);
            } catch (err) {
                showToast(doc, `删除磁盘文件失败：${err?.message || err}`, 'error');
                return;
            }
            await voiceIndexStore.deleteIndexEntry(path);
            showToast(doc, '已删除音频文件与索引记录', 'success');
            renderVoiceManager();
        });
    });
}

export function refreshVoiceManager() {
    voiceIndexStore.ready()
        .then(() => voiceIndexStore.syncCurrentChatVoices({ silent: true }))
        .then(() => renderVoiceManager())
        .catch(() => renderVoiceManager());
}

export function initVoiceManager(iframeDoc) {
    doc = iframeDoc;
    if (!doc || initialized) return;
    initialized = true;
    asideOpen = loadAsidePref();

    const scanAllBtn = doc.getElementById('vm-scan-all');
    const searchInp = doc.getElementById('vm-search');
    const asideSearchInp = doc.getElementById('vm-aside-search');
    const asideToggleBtn = doc.getElementById('vm-aside-toggle');
    const mobileBackBtn = doc.getElementById('vm-mobile-back');
    const chatSel = doc.getElementById('vm-chat-select');
    const filterBtns = doc.querySelectorAll('#vm-filters [data-filter]');

    asideToggleBtn?.addEventListener('click', () => {
        asideOpen = !asideOpen;
        saveAsidePref(asideOpen);
        syncAsideLayout();
    });

    mobileBackBtn?.addEventListener('click', () => {
        doc.getElementById('vm-split')?.classList.remove('is-mobile-detail');
    });

    asideSearchInp?.addEventListener('input', () => {
        asideSearch = asideSearchInp.value || '';
        renderVoiceManager();
    });

    chatSel?.addEventListener('change', () => {
        selectedChat = chatSel.value || '';
        renderVoiceManager();
    });

    scanAllBtn?.addEventListener('click', async () => {
        if (scanAbortController) {
            scanAbortController.abort();
            scanAllBtn.textContent = '正在停止…';
            return;
        }
        const controller = new AbortController();
        scanAbortController = controller;
        const oldLabel = scanAllBtn.textContent;
        scanAllBtn.textContent = '停止扫描';
        try {
            const res = await voiceIndexStore.syncAllChatsVoices({
                signal: controller.signal,
                onProgress: (p) => {
                    if (!controller.signal.aborted) {
                        scanAllBtn.textContent = `停止扫描 (${p.charIndex}/${p.charTotal})`;
                    }
                },
            });
            if (res.aborted) {
                showToast(doc, `已停止扫描（已同步 ${res.scannedChats} 个聊天，索引共 ${res.totalItems} 条）`, 'info');
            } else {
                showToast(
                    doc,
                    `全局重建完成：扫描 ${res.scannedChars} 角色 / ${res.scannedChats} 聊天，索引共 ${res.totalItems} 条`
                        + (res.failedChats > 0 ? `（失败 ${res.failedChats} 个）` : ''),
                    res.failedChats > 0 ? 'warning' : 'success',
                );
            }
            renderVoiceManager();
        } catch (err) {
            showToast(doc, `重建失败：${err?.message || err}`, 'error');
        } finally {
            scanAbortController = null;
            scanAllBtn.textContent = oldLabel;
        }
    });

    searchInp?.addEventListener('input', () => {
        searchTerm = searchInp.value || '';
        renderVoiceManager();
    });

    filterBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            filterMode = btn.getAttribute('data-filter') || 'all';
            filterBtns.forEach(b => b.classList.toggle('active', b === btn));
            renderVoiceManager();
        });
    });

    window.addEventListener(VOICE_INDEX_EVENT, () => {
        if (doc?.getElementById('view-voice-manager')?.classList.contains('active')) {
            renderVoiceManager();
        }
    });

    syncAsideLayout();
}
