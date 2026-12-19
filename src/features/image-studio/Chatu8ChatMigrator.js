// src/features/image-studio/Chatu8ChatMigrator.js
// 工具箱弹窗：将当前或历史聊天内的智绘姬图片（全 swipe 分支 + jiuguanStorage）
// 手动迁移并独立复制到本插件楼层配图（ccore_images + msg.ccore.generators.images），
// 支持跨聊天/fork SHA-256 内容哈希去重，并保留原始提示词元数据（migratedFrom）。

import { extension_settings } from '../../../../../../extensions.js';
import configManager from '../../singleton/configManager.js';
import { CHATU8_SETTINGS_KEY } from '../../services/image/presetResolverCore.js';
import {
    IMAGE_GEN_NAME,
} from '../../core/floorModuleStore.js';
import {
    listRealCharacters,
    fetchChatListForCharacter,
    getCurrentChatInfo,
} from '../../core/foreignChatData.js';
import {
    IMAGE_FOLDERS,
    generateImageId,
    uploadImage,
    fetchImageBlob,
    toFetchUrl,
} from '../../shared/imageBridge.js';
import {
    getActiveImagePlan,
    saveImagePlan,
} from '../../services/image/imagePlanStore.js';
import {
    ready as imageIndexReady,
    findIndexedPathByHash,
    registerImageContentHash,
    syncChatToImageIndex,
    syncCurrentOpenChatToImageIndex,
} from '../../singleton/imageIndexStore.js';
import {
    stripChatu8TagsFromBody,
    planChatChatu8Migration,
    buildMigratedImagePlan,
} from '../../services/image/chatu8ChatMigratorCore.js';
import { renderInlineImagesForMessage } from '../../core/context-ui/inlineImageRenderer.js';
import { showToast } from '../../shared/Toast.js';
import { errorLog } from '../../utils/logger.js';

const CURRENT_CHAT_SENTINEL = '__CURRENT__';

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

function readIdbImageBlob(uuid) {
    return new Promise((resolve) => {
        if (!uuid || typeof indexedDB === 'undefined') return resolve(null);
        try {
            const req = indexedDB.open('chatu8_config_images', 2);
            req.onupgradeneeded = () => {};
            req.onsuccess = () => {
                try {
                    const db = req.result;
                    if (!db || !db.objectStoreNames.contains('config_images')) {
                        db?.close();
                        return resolve(null);
                    }
                    const getReq = db.transaction('config_images', 'readonly').objectStore('config_images').get(uuid);
                    getReq.onsuccess = async () => {
                        const rec = getReq.result;
                        db.close();
                        if (!rec || !rec.data) return resolve(null);
                        try {
                            if (rec.data instanceof Blob) return resolve(rec.data);
                            if (typeof rec.data === 'string' && rec.data.startsWith('data:')) {
                                const resp = await fetch(rec.data);
                                return resolve(await resp.blob());
                            }
                            const mime = (rec.mimeType && rec.mimeType.startsWith('image/')) ? rec.mimeType : 'image/png';
                            return resolve(new Blob([rec.data], { type: mime }));
                        } catch {
                            resolve(null);
                        }
                    };
                    getReq.onerror = () => { db.close(); resolve(null); };
                } catch {
                    resolve(null);
                }
            };
            req.onerror = () => resolve(null);
            req.onblocked = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

async function loadChatu8ChatImageBlob(im) {
    if (im?.path) {
        try {
            const res = await fetchImageBlob(im.path);
            if (res?.blob && res.blob.size > 0) return res.blob;
        } catch {
            // 回退 IndexedDB
        }
    }
    if (im?.uuid) {
        const blob = await readIdbImageBlob(im.uuid);
        if (blob && blob.size > 0) return blob;
    }
    return null;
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

async function computeBlobSha256(blob) {
    const buf = await blob.arrayBuffer();
    if (globalThis.crypto?.subtle?.digest) {
        const digest = await globalThis.crypto.subtle.digest('SHA-256', buf);
        const bytes = new Uint8Array(digest);
        let hex = '';
        for (let i = 0; i < bytes.length; i++) {
            hex += bytes[i].toString(16).padStart(2, '0');
        }
        return hex;
    }
    // 非安全上下文（HTTP 局域网无 subtle）回退确定性 size:fnv1a64 指纹
    const bytes = new Uint8Array(buf);
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b1;
    for (let i = 0; i < bytes.length; i++) {
        h1 ^= bytes[i];
        h1 = Math.imul(h1, 0x01000193) >>> 0;
        h2 ^= bytes[i] ^ (i & 0xff);
        h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    return `fnv:${bytes.length}:${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export async function fetchHistoryChatWithMeta(charObj, chatFile) {
    const ctx = getStContextSafe();
    const headers = ctx?.getRequestHeaders?.() || {};
    const resp = await fetch('/api/chats/get', {
        method: 'POST',
        headers,
        body: JSON.stringify({ ch_name: charObj.name, file_name: chatFile, avatar_url: charObj.avatar }),
        cache: 'no-cache',
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    if (!Array.isArray(data)) throw new Error('聊天文件格式异常');
    const meta = data[0] && typeof data[0] === 'object' ? data[0] : null;
    const messages = meta ? data.slice(1) : data;
    return { meta, messages };
}

export async function saveHistoryChatWithMeta(charObj, chatFile, meta, messages) {
    const ctx = getStContextSafe();
    const headers = ctx?.getRequestHeaders?.() || {};
    const resp = await fetch('/api/chats/save', {
        method: 'POST',
        headers,
        body: JSON.stringify({
            file_name: chatFile,
            avatar_url: charObj.avatar,
            chat: meta ? [meta, ...messages] : messages,
            force: true,
        }),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const result = await resp.json().catch(() => ({}));
    if (result?.error) throw new Error(result.error);
}

function writePlanToHistoryMessage(msg, outerSwipeId, plan, { mode = 'append' } = {}) {
    if (!msg || typeof msg !== 'object') return -1;
    if (!msg.ccore || typeof msg.ccore !== 'object') msg.ccore = {};
    if (!msg.ccore.generators || typeof msg.ccore.generators !== 'object') msg.ccore.generators = {};
    if (!msg.ccore.generators[IMAGE_GEN_NAME] || typeof msg.ccore.generators[IMAGE_GEN_NAME] !== 'object') {
        msg.ccore.generators[IMAGE_GEN_NAME] = {};
    }
    const outerKey = String(outerSwipeId);
    let node = msg.ccore.generators[IMAGE_GEN_NAME][outerKey];
    if (!node || typeof node !== 'object') {
        node = { swipe_id: 0, swipes: {} };
        msg.ccore.generators[IMAGE_GEN_NAME][outerKey] = node;
    }
    if (!node.swipes || typeof node.swipes !== 'object') node.swipes = {};
    const existingIds = Object.keys(node.swipes).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    if (mode === 'overwrite' && existingIds.length > 0) {
        const curActive = Number(node.swipe_id);
        const targetId = existingIds.includes(curActive) ? curActive : existingIds[existingIds.length - 1];
        node.swipes[String(targetId)] = JSON.parse(JSON.stringify(plan));
        node.swipe_id = targetId;
        return targetId;
    }
    const nextId = existingIds.length > 0 ? existingIds[existingIds.length - 1] + 1 : 0;
    node.swipes[String(nextId)] = JSON.parse(JSON.stringify(plan));
    node.swipe_id = nextId;
    return nextId;
}

function collectExistingCcoreImagePaths(messages = []) {
    const paths = new Set();
    for (const msg of (Array.isArray(messages) ? messages : [])) {
        const imgBag = (msg?.ccore || msg?.extra?.ccore)?.generators?.[IMAGE_GEN_NAME];
        if (!imgBag || typeof imgBag !== 'object') continue;
        for (const outerNode of Object.values(imgBag)) {
            const swipes = outerNode?.swipes;
            if (!swipes || typeof swipes !== 'object') continue;
            for (const planObj of Object.values(swipes)) {
                for (const slot of (Array.isArray(planObj?.slots) ? planObj.slots : [])) {
                    for (const im of (Array.isArray(slot?.images) ? slot.images : [])) {
                        const p = String(im?.path || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
                        if (p && p.includes('ccore_images/')) paths.add(p);
                    }
                }
            }
        }
    }
    return [...paths];
}

function hasExistingPlanInHistoryMsg(msg, outerSwipeId) {
    const node = (msg?.ccore || msg?.extra?.ccore)?.generators?.[IMAGE_GEN_NAME]?.[String(outerSwipeId)];
    return Boolean(node?.swipes && Object.keys(node.swipes).length > 0);
}

/**
 * 打开「迁移聊天智绘姬图片」弹窗（支持当前聊天与离线历史聊天、全 swipe、跨聊天去重）
 * @param {Document} doc
 * @param {Object} [options]
 * @param {(result: Object) => void} [options.onMigrated]
 * @param {(msg: string, isError?: boolean) => void} [options.onSummary]
 */
export async function openChatu8ChatMigrator(doc, { onMigrated, onSummary } = {}) {
    if (!doc || !doc.body) return;

    const ctx = getStContextSafe();
    const chatu8 = readChatu8ConfigSafe();
    const realChars = listRealCharacters();
    const curInfo = getCurrentChatInfo();
    const hasLiveChat = Array.isArray(ctx?.chat) && ctx.chat.length > 0;

    if (!hasLiveChat && realChars.length === 0) {
        const msg = '未检测到打开的聊天或可用角色卡，无法扫描智绘姬图片。';
        showToast(doc, msg, 'warning');
        onSummary?.(msg, true);
        return;
    }

    doc.querySelector('dialog.np-chatu8-chat-migrate-dialog')?.remove();

    const defaultSize = configManager.getImageConfig()?.nai?.defaultSize || '832x1216';
    let targetMode = hasLiveChat ? 'current' : 'history';
    let targetCharName = hasLiveChat ? (curInfo.charName || '') : (realChars[0]?.name || '');
    let targetChatFile = hasLiveChat ? (curInfo.chatFile || '') : '';
    let loadedMeta = null;
    let loadedMessages = hasLiveChat ? ctx.chat : [];
    let planResult = { floors: [], summary: { matchedFloors: 0, totalBranches: 0, nonActiveBranches: 0, totalSlots: 0, totalImages: 0, missingImages: 0, conflictFloors: 0 } };
    let selectedKeys = new Set();

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-chatu8-import-dialog np-chatu8-chat-migrate-dialog';

    const charOptionsHtml = [
        hasLiveChat ? `<option value="${CURRENT_CHAT_SENTINEL}" selected>当前打开的聊天（${escapeHtml(curInfo.chatFile || curInfo.charName || '实时聊天')}）</option>` : '',
        ...realChars.map(c => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`),
    ].join('');

    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>迁移聊天智绘姬图片到本插件</h3>
                <div class="np-field-dialog-sub" data-el="head-sub">准备扫描…</div>
            </div>
            <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="np-field-dialog-body">
            <div class="np-chatu8-import-controls np-chatu8-preset-controls" style="grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));">
                <div class="form-group form-stacked">
                    <label>目标来源</label>
                    <select data-opt="char">${charOptionsHtml}</select>
                </div>
                <div class="form-group form-stacked" data-wrap="chat-file" style="display:none;">
                    <label>历史聊天文件</label>
                    <select data-opt="chat-file"></select>
                </div>
                <div class="form-group form-stacked">
                    <label>若该楼层分支已有本插件配图</label>
                    <select data-opt="conflict">
                        <option value="skip" selected>跳过已有配图分支（稳妥默认）</option>
                        <option value="overwrite">覆盖已有配图方案（重新迁移，按哈希复用已迁图片）</option>
                        <option value="append_version">作为新的配图版本追加</option>
                    </select>
                </div>
                <div class="form-group form-stacked" style="justify-content:flex-end;">
                    <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;">
                        <input type="checkbox" data-opt="strip-tags" checked />
                        <span>迁移后同步清除正文 <code>&lt;image&gt;image###...###&lt;/image&gt;</code> 旧标记</span>
                    </label>
                </div>
            </div>
            <div class="np-chatu8-import-toolbar">
                <button type="button" class="btn-secondary" data-act="select-all">全选</button>
                <button type="button" class="btn-secondary" data-act="select-none">全不选</button>
                <span style="font-size:12px;color:var(--text-secondary,#6b7280);">自动遍历全部 swipe 分支，按 SHA-256 跨聊天去重复制至 <code>ccore_images</code>，并保留原提示词供后续重映射。</span>
            </div>
            <div class="np-chatu8-import-list" data-el="list"></div>
        </div>
        <div class="np-field-dialog-foot">
            <div class="np-field-dialog-foot-left">
                <span data-el="summary" style="font-size:12px;color:var(--text-secondary,#4b5563);"></span>
            </div>
            <div class="np-field-dialog-foot-right">
                <button type="button" class="btn-secondary" data-act="cancel">取消</button>
                <button type="button" class="btn-primary" data-act="migrate">开始迁移所选分支</button>
            </div>
        </div>
    `;

    const headSubEl = dialog.querySelector('[data-el="head-sub"]');
    const charSel = dialog.querySelector('[data-opt="char"]');
    const chatFileWrap = dialog.querySelector('[data-wrap="chat-file"]');
    const chatFileSel = dialog.querySelector('[data-opt="chat-file"]');
    const listEl = dialog.querySelector('[data-el="list"]');
    const footerSummaryEl = dialog.querySelector('[data-el="summary"]');
    const migrateBtn = dialog.querySelector('[data-act="migrate"]');
    const conflictSel = dialog.querySelector('[data-opt="conflict"]');
    const stripTagsCb = dialog.querySelector('[data-opt="strip-tags"]');

    const updateFooter = () => {
        const picked = planResult.floors.filter(f => selectedKeys.has(f.key));
        const imgTotal = picked.reduce((sum, f) => sum + f.imageCount, 0);
        if (footerSummaryEl) {
            footerSummaryEl.textContent = planResult.floors.length > 0
                ? `已选 ${picked.length} / ${planResult.floors.length} 个分支（共 ${imgTotal} 张图）`
                : '无可迁移分支';
        }
        if (migrateBtn) migrateBtn.disabled = picked.length === 0;
    };

    const renderList = () => {
        const chatTitle = targetMode === 'current'
            ? (curInfo.chatFile || curInfo.charName || '当前聊天')
            : `${targetCharName} / ${targetChatFile || '未选择'}`;
        if (headSubEl) {
            headSubEl.textContent = planResult.floors.length > 0
                ? `「${chatTitle}」命中 ${planResult.summary.matchedFloors} 个楼层、${planResult.summary.totalBranches} 个分支（含 ${planResult.summary.nonActiveBranches} 个非当前 swipe）、${planResult.summary.totalSlots} 个槽位（含 ${planResult.summary.promptOnlySlots || 0} 个纯提示词未出图）、${planResult.summary.totalImages} 张图`
                : `「${chatTitle}」未检测到可迁移的智绘姬图片或提示词标记`;
        }

        listEl.innerHTML = '';
        if (planResult.floors.length === 0) {
            const empty = doc.createElement('div');
            empty.className = 'np-char-list-empty';
            empty.textContent = '未扫描到匹配的智绘姬图片或提示词标记（需正文含 <image> 或 image###...### 标记）。';
            listEl.appendChild(empty);
            updateFooter();
            return;
        }

        for (const f of planResult.floors) {
            const checked = selectedKeys.has(f.key);
            const row = doc.createElement('div');
            row.className = 'np-chatu8-import-item';

            const slotsHtml = f.slots.map((s) => {
                const countLabel = s.images.length > 0 ? `${s.images.length} 张图` : '未出图 · 仅提示词';
                const rawStr = String(s.raw || '');
                const rawLen = rawStr.length;
                const suspiciousLong = rawLen > 1500 || /\n\s*\n/.test(rawStr);
                const warnBadge = suspiciousLong
                    ? ' <span class="np-bind-badge is-dangling" title="正文匹配片段较长或包含分段换行，建议展开核对是否误吞正文">⚠ 命中较长/含分段，请核对</span>'
                    : '';
                const rawDetails = rawStr
                    ? `<details style="margin:4px 0 6px;font-size:11px;">
                        <summary style="cursor:pointer;opacity:0.85;">查看正文命中原文（${rawLen} 字）${warnBadge}</summary>
                        <pre style="margin:4px 0 0;padding:6px 8px;max-height:140px;overflow:auto;white-space:pre-wrap;word-break:break-word;border:1px solid rgba(128,128,128,0.28);border-radius:4px;background:rgba(128,128,128,0.08);">${escapeHtml(rawStr)}</pre>
                    </details>`
                    : '';
                return `<div class="np-chatu8-import-tags"><b>${escapeHtml(s.slotId)}</b> (${countLabel} · 正文命中 ${rawLen} 字): ${escapeHtml(s.promptText.slice(0, 140))}${s.promptText.length > 140 ? '…' : ''}${rawDetails}</div>`;
            }).join('');

            const swipeBadge = f.swipeCount > 1
                ? `<span class="np-bind-badge">${f.isActiveSwipe ? `Swipe ${f.outerSwipeId + 1}/${f.swipeCount}` : `非当前 Swipe ${f.outerSwipeId + 1}/${f.swipeCount}`}</span>`
                : '';

            row.innerHTML = `
                <input type="checkbox" data-branch-check="${escapeHtml(f.key)}" ${checked ? 'checked' : ''} style="margin-top:4px;flex:0 0 auto;" />
                <div class="np-chatu8-import-main">
                    <div class="np-chatu8-import-head">
                        <strong>楼层 #${f.mesId} · ${escapeHtml(f.speaker)}</strong>
                        ${swipeBadge}
                        <span class="np-bind-badge">${f.slots.length} 槽位 / ${f.imageCount} 张图</span>
                        ${f.hasExistingPlan ? '<span class="np-bind-badge is-dangling">已有本插件配图</span>' : '<span class="np-bind-badge is-added">可直接写入</span>'}
                    </div>
                    ${slotsHtml}
                </div>
            `;

            row.querySelector('[data-branch-check]')?.addEventListener('change', (e) => {
                if (e.target.checked) selectedKeys.add(f.key);
                else selectedKeys.delete(f.key);
                updateFooter();
            });
            listEl.appendChild(row);
        }
        updateFooter();
    };

    const runScanForLoaded = () => {
        planResult = planChatChatu8Migration(loadedMessages, chatu8 || {}, {
            hasExistingPlanFn: (mesId, outerSwipeId) => (
                targetMode === 'current'
                    ? Boolean(getActiveImagePlan(mesId, outerSwipeId))
                    : hasExistingPlanInHistoryMsg(loadedMessages[mesId], outerSwipeId)
            ),
            defaultSize,
        });
        selectedKeys = new Set(planResult.floors.map(f => f.key));
        renderList();
    };

    const loadHistoryChat = async (charName, chatFile) => {
        const charObj = realChars.find(c => c.name === charName);
        if (!charObj || !chatFile) {
            loadedMeta = null;
            loadedMessages = [];
            runScanForLoaded();
            return;
        }
        if (headSubEl) headSubEl.textContent = `正在加载 ${charName} / ${chatFile}…`;
        listEl.innerHTML = '<div class="np-char-list-empty">加载聊天中…</div>';
        try {
            const loaded = await fetchHistoryChatWithMeta(charObj, chatFile);
            loadedMeta = loaded.meta;
            loadedMessages = loaded.messages;
            runScanForLoaded();
        } catch (err) {
            loadedMeta = null;
            loadedMessages = [];
            planResult = { floors: [], summary: { matchedFloors: 0, totalBranches: 0, nonActiveBranches: 0, totalSlots: 0, totalImages: 0, missingImages: 0, conflictFloors: 0 } };
            selectedKeys.clear();
            renderList();
            showToast(doc, `读取历史聊天失败：${err?.message || err}`, 'error');
        }
    };

    const onCharTargetChange = async () => {
        const val = charSel?.value || '';
        if (val === CURRENT_CHAT_SENTINEL && hasLiveChat) {
            targetMode = 'current';
            targetCharName = curInfo.charName || '';
            targetChatFile = curInfo.chatFile || '';
            loadedMeta = null;
            loadedMessages = ctx.chat;
            if (chatFileWrap) chatFileWrap.style.display = 'none';
            runScanForLoaded();
            return;
        }
        targetMode = 'history';
        targetCharName = val;
        if (chatFileWrap) chatFileWrap.style.display = '';
        if (chatFileSel) chatFileSel.innerHTML = '<option value="">加载列表中…</option>';
        try {
            const list = await fetchChatListForCharacter(val);
            if (!list.length) {
                if (chatFileSel) chatFileSel.innerHTML = '<option value="">（该角色无历史聊天）</option>';
                targetChatFile = '';
                loadedMeta = null;
                loadedMessages = [];
                runScanForLoaded();
                return;
            }
            if (chatFileSel) {
                chatFileSel.innerHTML = list.map(it => `<option value="${escapeHtml(it.name)}">${escapeHtml(it.name)}</option>`).join('');
            }
            targetChatFile = list[0].name;
            await loadHistoryChat(targetCharName, targetChatFile);
        } catch (err) {
            if (chatFileSel) chatFileSel.innerHTML = '<option value="">（读取聊天列表失败）</option>';
            showToast(doc, `读取聊天列表失败：${err?.message || err}`, 'error');
        }
    };

    charSel?.addEventListener('change', onCharTargetChange);
    chatFileSel?.addEventListener('change', async () => {
        targetChatFile = chatFileSel.value || '';
        await loadHistoryChat(targetCharName, targetChatFile);
    });

    dialog.querySelector('[data-act="select-all"]')?.addEventListener('click', () => {
        selectedKeys = new Set(planResult.floors.map(f => f.key));
        renderList();
    });
    dialog.querySelector('[data-act="select-none"]')?.addEventListener('click', () => {
        selectedKeys.clear();
        renderList();
    });

    const closeDialog = () => {
        try { if (dialog.open) dialog.close(); } catch { /* 忽略 */ }
        dialog.remove();
    };

    migrateBtn?.addEventListener('click', async () => {
        const pickedBranches = planResult.floors.filter(f => selectedKeys.has(f.key));
        if (pickedBranches.length === 0) return;

        const conflictMode = conflictSel?.value || 'skip';
        const stripTags = Boolean(stripTagsCb?.checked);
        const startTag = chatu8?.startTag || 'image###';
        const endTag = chatu8?.endTag || '###';

        migrateBtn.disabled = true;
        migrateBtn.textContent = '准备索引中…';
        await imageIndexReady().catch(() => {});

        const sessionHashMap = new Map();
        const verifiedExistsCache = new Map();

        // 预热当前目标聊天中已有 ccore_images 图片的 SHA-256，确保重新迁移时 100% 复用原已迁文件不产生重复图
        const existingPaths = collectExistingCcoreImagePaths(loadedMessages);
        if (existingPaths.length > 0) {
            for (let i = 0; i < existingPaths.length; i++) {
                const p = existingPaths[i];
                migrateBtn.textContent = `校验已有图片 ${i + 1}/${existingPaths.length}…`;
                try {
                    const resp = await fetch(toFetchUrl(p), { method: 'GET', headers: ctx?.getRequestHeaders?.() || {} });
                    if (!resp.ok) continue;
                    const blob = await resp.blob();
                    if (!blob || blob.size === 0) continue;
                    const h = await computeBlobSha256(blob);
                    sessionHashMap.set(h, p);
                    verifiedExistsCache.set(p, true);
                    registerImageContentHash(h, p);
                } catch {
                    // 忽略单张预热失败
                }
            }
        }

        const verifyExistingPath = async (p) => {
            if (!p) return false;
            if (verifiedExistsCache.has(p)) return verifiedExistsCache.get(p);
            let ok = false;
            try {
                const url = toFetchUrl(p);
                let resp = await fetch(url, { method: 'HEAD', headers: ctx?.getRequestHeaders?.() || {} });
                if (resp.status === 405) {
                    resp = await fetch(url, { method: 'GET', headers: ctx?.getRequestHeaders?.() || {} });
                }
                ok = resp.ok;
            } catch {
                ok = false;
            }
            verifiedExistsCache.set(p, ok);
            return ok;
        };

        let migratedBranches = 0;
        let skippedBranches = 0;
        let migratedSlots = 0;
        let migratedPromptOnlySlots = 0;
        let copiedImages = 0;
        let reusedImages = 0;
        let failedImages = 0;
        const affectedMesIds = new Set();

        const refreshStMessageDom = (mid, mes) => {
            if (!mes || typeof document === 'undefined') return;
            try {
                if (typeof ctx?.updateMessageBlock === 'function') {
                    ctx.updateMessageBlock(mid, mes);
                    return;
                }
            } catch { /* 回退手动格式化 */ }
            try {
                const mesTextEl = document.querySelector(`#chat .mes[mesid="${CSS.escape(String(mid))}"] .mes_text`);
                if (mesTextEl && typeof ctx?.messageFormatting === 'function') {
                    const source = typeof mes.extra?.display_text === 'string' && mes.extra.display_text
                        ? mes.extra.display_text
                        : String(mes.mes || '');
                    mesTextEl.innerHTML = ctx.messageFormatting(source, mes.name, mes.is_system, mes.is_user, mid);
                }
            } catch { /* 忽略 DOM 刷新异常 */ }
        };

        try {
            const totalToProcess = pickedBranches
                .filter(f => !(conflictMode === 'skip' && f.hasExistingPlan))
                .reduce((sum, f) => sum + f.imageCount, 0);
            let processedImages = 0;

            for (const f of pickedBranches) {
                if (conflictMode === 'skip' && f.hasExistingPlan) {
                    skippedBranches += 1;
                    continue;
                }

                const uploadedBySlotIdx = [];
                for (let sIdx = 0; sIdx < f.slots.length; sIdx++) {
                    const slot = f.slots[sIdx];
                    const slotImgs = [];
                    if (slot.images.length === 0) {
                        uploadedBySlotIdx.push(slotImgs);
                        continue;
                    }
                    for (const im of slot.images) {
                        processedImages += 1;
                        migrateBtn.textContent = `处理图片 ${processedImages}/${Math.max(1, totalToProcess)}…`;
                        try {
                            const blob = await loadChatu8ChatImageBlob(im);
                            if (!blob) {
                                failedImages += 1;
                                continue;
                            }
                            const hash = await computeBlobSha256(blob);
                            const candidatePath = sessionHashMap.get(hash) || findIndexedPathByHash(hash);
                            if (candidatePath && await verifyExistingPath(candidatePath)) {
                                slotImgs.push({
                                    imageId: generateImageId('img'),
                                    path: candidatePath,
                                    seed: null,
                                    createdAt: im.date || Date.now(),
                                });
                                sessionHashMap.set(hash, candidatePath);
                                reusedImages += 1;
                                continue;
                            }

                            const format = inferImageFormat(blob.type, im.path);
                            const imgId = generateImageId('img');
                            const uploaded = await uploadImage({
                                image: blob,
                                format,
                                imageId: imgId,
                                folder: IMAGE_FOLDERS.images,
                            });
                            if (uploaded?.path) {
                                slotImgs.push({
                                    imageId: uploaded.imageId,
                                    path: uploaded.path,
                                    seed: null,
                                    createdAt: im.date || uploaded.createdAt,
                                });
                                sessionHashMap.set(hash, uploaded.path);
                                verifiedExistsCache.set(uploaded.path, true);
                                registerImageContentHash(hash, uploaded.path);
                                copiedImages += 1;
                            } else {
                                failedImages += 1;
                            }
                        } catch (err) {
                            failedImages += 1;
                            errorLog('[Chatu8ChatMigrator] 复制图片失败:', im.path || im.uuid, err);
                        }
                    }
                    uploadedBySlotIdx.push(slotImgs);
                }

                const plan = buildMigratedImagePlan(f, uploadedBySlotIdx, { defaultSize });
                if (!plan.slots || plan.slots.length === 0) continue;

                const writeMode = conflictMode === 'overwrite' ? 'overwrite' : 'append';
                const savedSwipeId = targetMode === 'current'
                    ? saveImagePlan(f.mesId, f.outerSwipeId, plan, { mode: writeMode })
                    : writePlanToHistoryMessage(loadedMessages[f.mesId], f.outerSwipeId, plan, { mode: writeMode });

                if (savedSwipeId >= 0) {
                    migratedBranches += 1;
                    migratedSlots += plan.slots.length;
                    migratedPromptOnlySlots += plan.slots.filter(s => !Array.isArray(s.images) || s.images.length === 0).length;
                    affectedMesIds.add(f.mesId);
                    if (stripTags) {
                        const mes = loadedMessages[f.mesId];
                        if (mes) {
                            if (Array.isArray(mes.swipes) && typeof mes.swipes[f.outerSwipeId] === 'string') {
                                mes.swipes[f.outerSwipeId] = stripChatu8TagsFromBody(mes.swipes[f.outerSwipeId], { startTag, endTag });
                            }
                            if (f.isActiveSwipe) {
                                if (typeof mes.mes === 'string') {
                                    mes.mes = stripChatu8TagsFromBody(mes.mes, { startTag, endTag });
                                }
                                if (typeof mes.extra?.display_text === 'string') {
                                    mes.extra.display_text = stripChatu8TagsFromBody(mes.extra.display_text, { startTag, endTag });
                                }
                            }
                        }
                    }
                }
            }

            if (migratedBranches > 0) {
                if (targetMode === 'current') {
                    affectedMesIds.forEach(mid => {
                        if (stripTags) refreshStMessageDom(mid, loadedMessages[mid]);
                        try { renderInlineImagesForMessage(mid); } catch { /* 忽略 */ }
                    });
                    try { await ctx?.saveChatConditional?.(); } catch { /* 忽略 */ }
                    try { syncCurrentOpenChatToImageIndex(); } catch { /* 忽略 */ }
                } else {
                    const charObj = realChars.find(c => c.name === targetCharName);
                    if (charObj && targetChatFile) {
                        await saveHistoryChatWithMeta(charObj, targetChatFile, loadedMeta, loadedMessages);
                        try {
                            syncChatToImageIndex({
                                charName: targetCharName,
                                chatName: targetChatFile,
                                messages: loadedMessages,
                            });
                        } catch { /* 忽略 */ }
                    }
                }
            }

            const msg = `聊天图片迁移完成：迁入 ${migratedBranches} 个分支（跳过 ${skippedBranches}），共建立 ${migratedSlots} 个槽位`
                + (migratedPromptOnlySlots > 0 ? `（含 ${migratedPromptOnlySlots} 个纯提示词槽位）` : '')
                + `，新复制 ${copiedImages} 张，去重复用 ${reusedImages} 张`
                + (failedImages > 0 ? `，失败 ${failedImages} 张` : '')
                + (stripTags && migratedBranches > 0 ? '，已清理旧标记' : '')
                + '。';
            showToast(doc, msg, failedImages > 0 && copiedImages === 0 && reusedImages === 0 ? 'warning' : 'success');
            onSummary?.(msg, false);
            onMigrated?.({
                migratedFloors: affectedMesIds.size,
                migratedBranches,
                migratedSlots,
                migratedPromptOnlySlots,
                skippedBranches,
                copiedImages,
                reusedImages,
                failedImages,
            });
            closeDialog();
        } catch (err) {
            const errMsg = `迁移聊天图片失败：${err?.message || err}`;
            errorLog('[Chatu8ChatMigrator]', err);
            showToast(doc, errMsg, 'error');
            onSummary?.(errMsg, true);
            migrateBtn.disabled = false;
            migrateBtn.textContent = '开始迁移所选分支';
        }
    });

    dialog.querySelectorAll('[data-act="close"], [data-act="cancel"]').forEach(b => b.addEventListener('click', closeDialog));
    dialog.addEventListener('click', (e) => { if (e.target === dialog) closeDialog(); });

    doc.body.appendChild(dialog);
    dialog.showModal();

    if (hasLiveChat) {
        runScanForLoaded();
    } else {
        onCharTargetChange();
    }
}
