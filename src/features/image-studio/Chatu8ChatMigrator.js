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
import { computeBlobFingerprint } from '../../services/image/chatu8DedupCore.js';
import { renderInlineImagesForMessage } from '../../core/context-ui/inlineImageRenderer.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';
import { errorLog } from '../../utils/logger.js';
import externalChatStore from '../../singleton/externalChatStore.js';

const CURRENT_CHAT_SENTINEL = '__CURRENT_CHAT__';
const ALL_CHAR_CHATS_SENTINEL = '__ALL_CHAR_CHATS__';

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
    return computeBlobFingerprint(blob);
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
    const rawMessages = meta ? data.slice(1) : data;
    const hydrated = await externalChatStore.hydrateChatData(rawMessages, meta?.chat_metadata || {});
    return { meta, messages: hydrated.messages };
}

export async function saveHistoryChatWithMeta(charObj, chatFile, meta, messages) {
    const ctx = getStContextSafe();
    const headers = ctx?.getRequestHeaders?.() || {};
    const prep = await externalChatStore.prepareHistorySave(meta, messages, {
        charName: charObj?.name || '',
        chatName: chatFile || '',
    });
    const saveMeta = prep.meta;
    const saveMessages = prep.messagesToSave;
    const resp = await fetch('/api/chats/save', {
        method: 'POST',
        headers,
        body: JSON.stringify({
            file_name: chatFile,
            avatar_url: charObj.avatar,
            chat: saveMeta ? [saveMeta, ...saveMessages] : saveMessages,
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
 * 打开「迁移聊天智绘姬图片」弹窗（支持当前聊天、单个历史聊天、按角色批量全部聊天，全 swipe 与跨聊天去重）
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
    const charNames = realChars.map(c => c.name).filter(Boolean);
    if (hasLiveChat && curInfo.charName && !charNames.includes(curInfo.charName)) {
        charNames.unshift(curInfo.charName);
    }
    let targetCharName = (hasLiveChat && curInfo.charName) ? curInfo.charName : (charNames[0] || '');
    let targetChatVal = '';
    /** @type {Array<{ charName: string, chatFile: string, isCurrent: boolean, meta: Object|null, messages: Array<Object> }>} */
    let loadedJobs = [];
    /** @type {Array<Object>} */
    let allBranches = [];
    let scanSummary = { matchedFloors: 0, totalBranches: 0, nonActiveBranches: 0, totalSlots: 0, promptOnlySlots: 0, totalImages: 0, missingImages: 0, conflictFloors: 0 };
    let selectedKeys = new Set();

    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog np-chatu8-import-dialog np-chatu8-chat-migrate-dialog';

    const charOptionsHtml = charNames.map(name => (
        `<option value="${escapeHtml(name)}"${name === targetCharName ? ' selected' : ''}>${escapeHtml(name)}</option>`
    )).join('');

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
                    <label>目标角色</label>
                    <select data-opt="char">${charOptionsHtml}</select>
                </div>
                <div class="form-group form-stacked" data-wrap="chat-file">
                    <label>目标聊天</label>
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
    const chatFileSel = dialog.querySelector('[data-opt="chat-file"]');
    const listEl = dialog.querySelector('[data-el="list"]');
    const footerSummaryEl = dialog.querySelector('[data-el="summary"]');
    const migrateBtn = dialog.querySelector('[data-act="migrate"]');
    const conflictSel = dialog.querySelector('[data-opt="conflict"]');
    const stripTagsCb = dialog.querySelector('[data-opt="strip-tags"]');

    const emptySummary = () => ({
        matchedFloors: 0,
        totalBranches: 0,
        nonActiveBranches: 0,
        totalSlots: 0,
        promptOnlySlots: 0,
        totalImages: 0,
        missingImages: 0,
        conflictFloors: 0,
    });

    const getScopeTitle = () => {
        if (targetChatVal === ALL_CHAR_CHATS_SENTINEL) {
            return `${targetCharName} / 全部聊天（${loadedJobs.length} 个）`;
        }
        if (targetChatVal === CURRENT_CHAT_SENTINEL) {
            return `${targetCharName} / ${curInfo.chatFile || '当前聊天'}`;
        }
        return `${targetCharName} / ${targetChatVal || '未选择'}`;
    };

    const updateFooter = () => {
        const picked = allBranches.filter(f => selectedKeys.has(f.uniqueKey));
        const imgTotal = picked.reduce((sum, f) => sum + f.imageCount, 0);
        const chatTotal = new Set(picked.map(f => f.jobIdx)).size;
        if (footerSummaryEl) {
            footerSummaryEl.textContent = allBranches.length > 0
                ? (loadedJobs.length > 1
                    ? `已选 ${picked.length} / ${allBranches.length} 个分支（涉及 ${chatTotal} 个聊天，共 ${imgTotal} 张图）`
                    : `已选 ${picked.length} / ${allBranches.length} 个分支（共 ${imgTotal} 张图）`)
                : '无可迁移分支';
        }
        if (migrateBtn) migrateBtn.disabled = picked.length === 0;
    };

    const renderList = () => {
        const chatTitle = getScopeTitle();
        if (headSubEl) {
            headSubEl.textContent = allBranches.length > 0
                ? `「${chatTitle}」命中 ${scanSummary.matchedFloors} 个楼层、${scanSummary.totalBranches} 个分支（含 ${scanSummary.nonActiveBranches} 个非当前 swipe）、${scanSummary.totalSlots} 个槽位（含 ${scanSummary.promptOnlySlots || 0} 个纯提示词未出图）、${scanSummary.totalImages} 张图`
                : `「${chatTitle}」未检测到可迁移的智绘姬图片或提示词标记`;
        }

        listEl.innerHTML = '';
        if (allBranches.length === 0) {
            const empty = doc.createElement('div');
            empty.className = 'np-char-list-empty';
            empty.textContent = '未扫描到匹配的智绘姬图片或提示词标记（需正文含 <image> 或 image###...### 标记）。';
            listEl.appendChild(empty);
            updateFooter();
            return;
        }

        const showChatBadge = loadedJobs.length > 1;
        for (const f of allBranches) {
            const checked = selectedKeys.has(f.uniqueKey);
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
            const chatBadge = showChatBadge
                ? `<span class="np-bind-badge">${escapeHtml(f.chatFile)}${f.isCurrent ? ' · 当前' : ''}</span>`
                : '';

            row.innerHTML = `
                <input type="checkbox" data-branch-check="${escapeHtml(f.uniqueKey)}" ${checked ? 'checked' : ''} style="margin-top:4px;flex:0 0 auto;" />
                <div class="np-chatu8-import-main">
                    <div class="np-chatu8-import-head">
                        ${chatBadge}
                        <strong>楼层 #${f.mesId} · ${escapeHtml(f.speaker)}</strong>
                        ${swipeBadge}
                        <span class="np-bind-badge">${f.slots.length} 槽位 / ${f.imageCount} 张图</span>
                        ${f.hasExistingPlan ? '<span class="np-bind-badge is-dangling">已有本插件配图</span>' : '<span class="np-bind-badge is-added">可直接写入</span>'}
                    </div>
                    ${slotsHtml}
                </div>
            `;

            row.querySelector('[data-branch-check]')?.addEventListener('change', (e) => {
                if (e.target.checked) selectedKeys.add(f.uniqueKey);
                else selectedKeys.delete(f.uniqueKey);
                updateFooter();
            });
            listEl.appendChild(row);
        }
        updateFooter();
    };

    const runScanForJobs = () => {
        const nextBranches = [];
        const sum = emptySummary();
        for (let jobIdx = 0; jobIdx < loadedJobs.length; jobIdx++) {
            const job = loadedJobs[jobIdx];
            const res = planChatChatu8Migration(job.messages, chatu8 || {}, {
                hasExistingPlanFn: (mesId, outerSwipeId) => (
                    job.isCurrent
                        ? Boolean(getActiveImagePlan(mesId, outerSwipeId))
                        : hasExistingPlanInHistoryMsg(job.messages[mesId], outerSwipeId)
                ),
                defaultSize,
            });
            sum.matchedFloors += res.summary.matchedFloors || 0;
            sum.totalBranches += res.summary.totalBranches || 0;
            sum.nonActiveBranches += res.summary.nonActiveBranches || 0;
            sum.totalSlots += res.summary.totalSlots || 0;
            sum.promptOnlySlots += res.summary.promptOnlySlots || 0;
            sum.totalImages += res.summary.totalImages || 0;
            sum.missingImages += res.summary.missingImages || 0;
            sum.conflictFloors += res.summary.conflictFloors || 0;
            for (const f of res.floors) {
                nextBranches.push({
                    ...f,
                    jobIdx,
                    charName: job.charName,
                    chatFile: job.chatFile,
                    isCurrent: job.isCurrent,
                    uniqueKey: `${jobIdx}::${job.chatFile}::${f.key}`,
                });
            }
        }
        allBranches = nextBranches;
        scanSummary = sum;
        selectedKeys = new Set(allBranches.map(f => f.uniqueKey));
        renderList();
    };

    let charHistoryFiles = [];

    const loadSelectedChats = async () => {
        const charObj = realChars.find(c => c.name === targetCharName);
        const isLiveChar = Boolean(hasLiveChat && curInfo.charName && curInfo.charName === targetCharName);
        const curBase = stripJsonlExt(curInfo.chatFile);
        loadedJobs = [];
        allBranches = [];
        scanSummary = emptySummary();
        selectedKeys.clear();

        if (!targetChatVal) {
            renderList();
            return;
        }

        const jobsToLoad = [];
        if (targetChatVal === ALL_CHAR_CHATS_SENTINEL) {
            if (isLiveChar) {
                jobsToLoad.push({ charName: targetCharName, chatFile: curBase || curInfo.chatFile || 'current', isCurrent: true });
            }
            for (const name of charHistoryFiles) {
                if (isLiveChar && stripJsonlExt(name) === curBase) continue;
                jobsToLoad.push({ charName: targetCharName, chatFile: name, isCurrent: false });
            }
        } else if (targetChatVal === CURRENT_CHAT_SENTINEL && isLiveChar) {
            jobsToLoad.push({ charName: targetCharName, chatFile: curBase || curInfo.chatFile || 'current', isCurrent: true });
        } else {
            jobsToLoad.push({ charName: targetCharName, chatFile: targetChatVal, isCurrent: false });
        }

        if (jobsToLoad.length === 0) {
            renderList();
            return;
        }

        listEl.innerHTML = '<div class="np-char-list-empty">扫描聊天中…</div>';
        let failedChats = 0;
        for (let i = 0; i < jobsToLoad.length; i++) {
            const spec = jobsToLoad[i];
            if (headSubEl) {
                headSubEl.textContent = jobsToLoad.length > 1
                    ? `正在扫描 ${targetCharName}（${i + 1}/${jobsToLoad.length}）：${spec.chatFile}…`
                    : `正在加载 ${targetCharName} / ${spec.chatFile}…`;
            }
            if (spec.isCurrent) {
                loadedJobs.push({
                    charName: spec.charName,
                    chatFile: spec.chatFile,
                    isCurrent: true,
                    meta: null,
                    messages: ctx.chat,
                });
            } else if (charObj) {
                try {
                    const loaded = await fetchHistoryChatWithMeta(charObj, spec.chatFile);
                    loadedJobs.push({
                        charName: spec.charName,
                        chatFile: spec.chatFile,
                        isCurrent: false,
                        meta: loaded.meta,
                        messages: loaded.messages,
                    });
                } catch (err) {
                    failedChats += 1;
                    errorLog('[Chatu8ChatMigrator] 读取历史聊天失败:', spec.chatFile, err);
                }
            }
        }
        runScanForJobs();
        if (failedChats > 0) {
            showToast(doc, `有 ${failedChats} 个历史聊天读取失败，已跳过`, 'warning');
        }
    };

    const populateChatsForChar = async (charName, { preferCurrent = false } = {}) => {
        targetCharName = charName;
        const isLiveChar = Boolean(hasLiveChat && curInfo.charName && curInfo.charName === charName);
        const curBase = stripJsonlExt(curInfo.chatFile);
        charHistoryFiles = [];
        if (chatFileSel) {
            chatFileSel.disabled = true;
            chatFileSel.innerHTML = '<option value="">加载列表中…</option>';
        }
        let fetchedNames = [];
        try {
            const list = await fetchChatListForCharacter(charName);
            fetchedNames = list.map(it => it?.name).filter(Boolean);
        } catch (err) {
            if (!isLiveChar) {
                if (chatFileSel) chatFileSel.innerHTML = '<option value="">（读取聊天列表失败）</option>';
                targetChatVal = '';
                loadedJobs = [];
                allBranches = [];
                scanSummary = emptySummary();
                selectedKeys.clear();
                renderList();
                showToast(doc, `读取聊天列表失败：${err?.message || err}`, 'error');
                return;
            }
        }

        const otherHistory = fetchedNames.filter(n => !(isLiveChar && stripJsonlExt(n) === curBase));
        charHistoryFiles = otherHistory;
        const totalCount = (isLiveChar ? 1 : 0) + otherHistory.length;

        if (chatFileSel) {
            if (totalCount === 0) {
                chatFileSel.innerHTML = '<option value="">（该角色无历史聊天）</option>';
                chatFileSel.disabled = true;
                targetChatVal = '';
            } else {
                const opts = [];
                opts.push(`<option value="${ALL_CHAR_CHATS_SENTINEL}">该角色全部聊天（共 ${totalCount} 个）</option>`);
                if (isLiveChar) {
                    opts.push(`<option value="${CURRENT_CHAT_SENTINEL}">当前打开的聊天（${escapeHtml(curInfo.chatFile || '实时聊天')}）</option>`);
                }
                for (const name of otherHistory) {
                    opts.push(`<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`);
                }
                chatFileSel.innerHTML = opts.join('');
                chatFileSel.disabled = false;
                targetChatVal = (preferCurrent && isLiveChar) ? CURRENT_CHAT_SENTINEL : ALL_CHAR_CHATS_SENTINEL;
                chatFileSel.value = targetChatVal;
            }
        }
        await loadSelectedChats();
    };

    charSel?.addEventListener('change', () => {
        populateChatsForChar(charSel.value || '', { preferCurrent: false });
    });
    chatFileSel?.addEventListener('change', async () => {
        targetChatVal = chatFileSel.value || '';
        await loadSelectedChats();
    });

    dialog.querySelector('[data-act="select-all"]')?.addEventListener('click', () => {
        selectedKeys = new Set(allBranches.map(f => f.uniqueKey));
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
        const pickedBranches = allBranches.filter(f => selectedKeys.has(f.uniqueKey));
        if (pickedBranches.length === 0) return;

        const branchesByJob = new Map();
        for (const f of pickedBranches) {
            if (!branchesByJob.has(f.jobIdx)) branchesByJob.set(f.jobIdx, []);
            branchesByJob.get(f.jobIdx).push(f);
        }
        const affectedJobIndices = [...branchesByJob.keys()].sort((a, b) => a - b);

        if (affectedJobIndices.length > 1) {
            const ok = await confirmWithDialog(doc, {
                title: '确认按角色批量迁移',
                message: `即将向「${targetCharName}」的 ${affectedJobIndices.length} 个聊天写入迁移配图（共 ${pickedBranches.length} 个分支），跨聊天相同图片将按 SHA-256 自动去重复用。是否继续？`,
                confirmText: '开始迁移',
            });
            if (!ok) return;
        }

        const conflictMode = conflictSel?.value || 'skip';
        const stripTags = Boolean(stripTagsCb?.checked);
        const startTag = chatu8?.startTag || 'image###';
        const endTag = chatu8?.endTag || '###';

        migrateBtn.disabled = true;
        migrateBtn.textContent = '准备索引中…';
        await imageIndexReady().catch(() => {});

        const sessionHashMap = new Map();
        const verifiedExistsCache = new Map();

        // 预热全部受影响聊天中已有 ccore_images 图片的 SHA-256，确保跨聊天/重新迁移时 100% 复用已迁文件
        const existingPathSet = new Set();
        for (const jobIdx of affectedJobIndices) {
            const job = loadedJobs[jobIdx];
            if (!job) continue;
            const scanMsgs = job.isCurrent ? externalChatStore.getHydratedCurrentChatMessages() : job.messages;
            for (const p of collectExistingCcoreImagePaths(scanMsgs)) {
                existingPathSet.add(p);
            }
        }
        const existingPaths = [...existingPathSet];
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

        let migratedChats = 0;
        let migratedFloorsTotal = 0;
        let migratedBranches = 0;
        let skippedBranches = 0;
        let migratedSlots = 0;
        let migratedPromptOnlySlots = 0;
        let copiedImages = 0;
        let reusedImages = 0;
        let failedImages = 0;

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

            for (const jobIdx of affectedJobIndices) {
                const job = loadedJobs[jobIdx];
                if (!job) continue;
                const jobBranches = branchesByJob.get(jobIdx) || [];
                let jobMigratedBranches = 0;
                const affectedMesIds = new Set();

                for (const f of jobBranches) {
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
                    const savedSwipeId = job.isCurrent
                        ? saveImagePlan(f.mesId, f.outerSwipeId, plan, { mode: writeMode })
                        : writePlanToHistoryMessage(job.messages[f.mesId], f.outerSwipeId, plan, { mode: writeMode });

                    if (savedSwipeId >= 0) {
                        jobMigratedBranches += 1;
                        migratedBranches += 1;
                        migratedSlots += plan.slots.length;
                        migratedPromptOnlySlots += plan.slots.filter(s => !Array.isArray(s.images) || s.images.length === 0).length;
                        affectedMesIds.add(f.mesId);
                        if (stripTags) {
                            const mes = job.messages[f.mesId];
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
                                if (job.isCurrent) {
                                    externalChatStore.refreshFloorSwipeFingerprint(f.mesId, f.outerSwipeId);
                                }
                            }
                        }
                    }
                }

                if (jobMigratedBranches > 0) {
                    migratedChats += 1;
                    migratedFloorsTotal += affectedMesIds.size;
                    if (job.isCurrent) {
                        affectedMesIds.forEach(mid => {
                            if (stripTags) refreshStMessageDom(mid, job.messages[mid]);
                            try { renderInlineImagesForMessage(mid); } catch { /* 忽略 */ }
                        });
                        try { await ctx?.saveChatConditional?.(); } catch { /* 忽略 */ }
                        try { syncCurrentOpenChatToImageIndex(); } catch { /* 忽略 */ }
                    } else {
                        const charObj = realChars.find(c => c.name === job.charName);
                        if (charObj && job.chatFile) {
                            await saveHistoryChatWithMeta(charObj, job.chatFile, job.meta, job.messages);
                            try {
                                syncChatToImageIndex({
                                    charName: job.charName,
                                    chatName: job.chatFile,
                                    messages: job.messages,
                                });
                            } catch { /* 忽略 */ }
                        }
                    }
                }
            }

            const msg = `聊天图片迁移完成：处理 ${migratedChats} 个聊天、${migratedBranches} 个分支（跳过 ${skippedBranches}），共建立 ${migratedSlots} 个槽位`
                + (migratedPromptOnlySlots > 0 ? `（含 ${migratedPromptOnlySlots} 个纯提示词槽位）` : '')
                + `，新复制 ${copiedImages} 张，去重复用 ${reusedImages} 张`
                + (failedImages > 0 ? `，失败 ${failedImages} 张` : '')
                + (stripTags && migratedBranches > 0 ? '，已清理旧标记' : '')
                + '。';
            showToast(doc, msg, failedImages > 0 && copiedImages === 0 && reusedImages === 0 ? 'warning' : 'success');
            onSummary?.(msg, false);
            onMigrated?.({
                migratedChats,
                migratedFloors: migratedFloorsTotal,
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

    if (targetCharName) {
        await populateChatsForChar(targetCharName, { preferCurrent: hasLiveChat && curInfo.charName === targetCharName });
    }
}
