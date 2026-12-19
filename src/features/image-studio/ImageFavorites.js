// src/features/nai-preset-switcher/ImageFavorites.js
// 图片收藏 tab：聚合所有红心收藏的图片，独立标签筛选 + 标签管理 + 清空。
//
// 数据源：extension_settings[本插件][nai_preset_config].imageFavorites
//   { tags:[{name,createdAt}], items:[{key,cat,path,tags,createdAt,updatedAt}] }
// 与预设 tags 库完全独立（用户拍板：图片收藏标签不混用预设标签）。
//
// 渲染：收藏项自带 path（服务端文件路径），直接 fetch blob → objectURL 显示。
// 失效自愈：渲染时若某 path 404（图片已被删），自动从收藏清除（用户拍板：自动清除）。

import { extension_settings } from '../../../../../../extensions.js';
import { getRequestHeaders, saveSettings } from '../../../../../../../script.js';
import { errorLog } from '../../utils/logger.js';
import configManager from '../../singleton/configManager.js';
import { IframeDialog, confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';
import { openSharedLightbox } from './ImageManager.js';
import { getMediaSource, MEDIA_SOURCE_EVENT } from './mediaSourceState.js';
import { toFetchUrl } from '../../shared/imageBridge.js';
import { IMAGE_FAVORITES_CHANGED_EVENT } from '../../services/image/imageFavoriteBridge.js';
import { getImageIndex } from '../../singleton/imageIndexStore.js';
import { normalizeMediaPath } from '../../services/image/ccoreMediaCore.js';

const CHATU8 = 'st-chatu8';

let doc = null;
let favItems = [];      // 当前收藏 items（读 configManager）
let favTags = [];       // 当前收藏标签库
let activeTags = [];    // 标签筛选（AND 语义，空=全部）
let blobUrlCache = new Map(); // path -> objectURL

export function initImageFavorites(iframeDocument) {
    doc = iframeDocument;
    if (!doc.getElementById('np-fav-list')) return;
    try {
        bindControls();
        reload();
    } catch (e) {
        errorLog('[图片收藏] 初始化失败:', e);
    }
}

// 每次打开抽屉时刷新数据并重渲
export function refreshImageFavorites(iframeDocument) {
    if (!iframeDocument) return;
    doc = iframeDocument;
    if (!doc.getElementById('np-fav-list')) return;
    try { reload(); } catch (e) { errorLog('[图片收藏] 刷新失败:', e); }
}

// 从 configManager 重载收藏数据
function reload() {
    const favs = configManager.getNaiImageFavorites();
    favItems = Array.isArray(favs.items) ? favs.items : [];
    favTags = Array.isArray(favs.tags) ? favs.tags : [];
    render();
}

function persist(items, tags) {
    configManager.setNaiImageFavorites({ items: items, tags: tags });
    try { saveSettings(); } catch (e) { /* 忽略 */ }
}

/* ============ 图片渲染 ============ */

async function resolveSrc(path) {
    if (!path) return null;
    const fetchPath = toFetchUrl(path) || path;
    if (blobUrlCache.has(fetchPath)) return blobUrlCache.get(fetchPath);
    try {
        const res = await fetch(fetchPath, { headers: getRequestHeaders() });
        if (!res.ok) return null;
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        blobUrlCache.set(fetchPath, url);
        return url;
    } catch (e) {
        return null;
    }
}

// 渲染收藏网格（含失效自愈：path 读不到则移除该收藏）
function render() {
    if (!doc) return;
    const list = doc.getElementById('np-fav-list');
    const tip = doc.getElementById('np-fav-empty-tip');
    if (!list) return;

    const activeSource = getMediaSource();
    const isItemCcore = (f) => f && (f.source === 'ccore' || String(f.key || '').startsWith('ccore:'));
    let shown = favItems.filter(f => (activeSource === 'ccore' ? isItemCcore(f) : !isItemCcore(f)));
    if (activeTags.length) {
        shown = shown.filter(f => activeTags.every(t => (f.tags || []).includes(t)));
    }

    list.innerHTML = '';
    if (shown.length === 0) {
        if (tip) tip.style.display = 'block';
        renderTagBar();
        return;
    }
    if (tip) tip.style.display = 'none';

    // 按 hash 合并去重（双向图两记录 hash 相同 → 只显示一张；无 hash 按 key 独立）
    const merged = [];
    const seenHash = new Map(); // hash -> merged 项
    shown.forEach(item => {
        if (item.hash) {
            if (seenHash.has(item.hash)) {
                const m = seenHash.get(item.hash);
                m.items.push(item);
                // 合并标签
                (item.tags || []).forEach(t => { if (!m.tags.includes(t)) m.tags.push(t); });
                return;
            }
            const m = { items: [item], tags: [...(item.tags || [])] };
            seenHash.set(item.hash, m);
            merged.push(m);
        } else {
            merged.push({ items: [item], tags: [...(item.tags || [])] });
        }
    });

    // 失效自愈：逐个渲染，path 读取失败则标记移除
    const deadKeys = [];
    merged.forEach(m => {
        const item = m.items[0]; // 主项（取第一条的 path 渲染；同 hash 内容一致）
        const cell = doc.createElement('div');
        cell.className = 'np-fav-cell';

        const el = doc.createElement('div');
        el.className = 'np-fav-thumb';
        const loading = doc.createElement('span');
        loading.textContent = '加载中…';
        el.appendChild(loading);

        // 来源徽标（双向图显示多来源 emoji，与图片管理角标一致）
        if (m.items.length > 1) {
            const srcBadge = doc.createElement('span');
            srcBadge.className = 'np-fav-src-badge';
            srcBadge.textContent = m.items.map(i => catLabel(i.cat)).join('');
            srcBadge.title = m.items.map(i => catName(i.cat)).join('/');
            el.appendChild(srcBadge);
        }

        resolveSrc(item.path).then(src => {
            if (!src) {
                // 失效：图片已删，自动清除收藏（合并组内全部 key）
                m.items.forEach(i => deadKeys.push(i.key));
                loading.textContent = '已失效';
                el.title = '图片已被删除，将自动移除收藏';
                return;
            }
            loading.remove();
            const im = doc.createElement('img');
            im.className = 'np-fav-thumb-img';
            im.src = src;
            im.alt = item.key;
            if (isItemCcore(item)) {
                const idxRec = getImageIndex()?.items?.[normalizeMediaPath(item.path)];
                if (idxRec) {
                    const base = [idxRec.charName, idxRec.chatName, `#${idxRec.mesId}`, idxRec.extraGenName ? `番外:${idxRec.extraGenName}` : idxRec.slotId].filter(Boolean).join(' · ');
                    const refs = Array.isArray(idxRec.refs) ? idxRec.refs : [];
                    const chatCnt = refs.length > 1 ? new Set(refs.map(r => `${r.charName}\0${r.chatName}`)).size : 1;
                    const sharedTag = refs.length > 1 ? (chatCnt > 1 ? `（共 ${chatCnt} 个聊天引用）` : `（共 ${refs.length} 处引用）`) : '';
                    el.title = `${base}${sharedTag}`;
                }
            }
            im.addEventListener('click', () => {
                // 打开共享 lightbox：合并组全部 item 作为组内列表（可左右切图）
                const lbList = m.items.map(i => ({
                    key: i.key,
                    source: isItemCcore(i) ? 'ccore' : 'chatu8',
                    ccoreCat: i.cat,
                    cat: i.cat,
                    title: (() => {
                        const idxRec = isItemCcore(i) ? getImageIndex()?.items?.[normalizeMediaPath(i.path)] : null;
                        const base = idxRec ? [idxRec.charName, idxRec.chatName, `#${idxRec.mesId}`, idxRec.extraGenName ? `番外:${idxRec.extraGenName}` : idxRec.slotId].filter(Boolean).join(' · ') : '';
                        const refs = Array.isArray(idxRec?.refs) ? idxRec.refs : [];
                        const chatCnt = refs.length > 1 ? new Set(refs.map(r => `${r.charName}\0${r.chatName}`)).size : 1;
                        const sharedTag = refs.length > 1 ? (chatCnt > 1 ? `（共 ${chatCnt} 个聊天引用）` : `（共 ${refs.length} 处引用）`) : '';
                        const src = base ? `${base}${sharedTag}` : '';
                        return src ? `${src}${i.label ? ' | ' + i.label : ''}` : (i.label || (catName(i.cat) + ' #' + i.key));
                    })(),
                    path: i.path,
                    meta: null,
                }));
                const idx = m.items.indexOf(item);
                openSharedLightbox(lbList, Math.max(0, idx), { noDelete: true });
            });
            el.appendChild(im);
        }).catch(() => {
            m.items.forEach(i => deadKeys.push(i.key));
            loading.textContent = '已失效';
        });

        // 标签显示（小 chip，合并后标签）
        const tagsEl = doc.createElement('div');
        tagsEl.className = 'np-fav-tags-show';
        m.tags.forEach(t => {
            const chip = doc.createElement('span');
            chip.className = 'np-fav-tag-chip';
            chip.textContent = t;
            tagsEl.appendChild(chip);
        });

        // 操作：取消收藏（合并组全部取消）+ 编辑标签（编辑主项，保存时同步组内）
        const actions = doc.createElement('div');
        actions.className = 'np-fav-actions';
        const unfav = doc.createElement('button');
        unfav.className = 'np-fav-unfav';
        unfav.textContent = '♥';
        unfav.title = '取消收藏';
        unfav.addEventListener('click', () => m.items.forEach(i => removeFavorite(i.key)));
        actions.appendChild(unfav);
        const tagBtn = doc.createElement('button');
        tagBtn.className = 'np-fav-tag-edit';
        tagBtn.textContent = '🏷';
        tagBtn.title = '编辑标签';
        tagBtn.addEventListener('click', () => openTagEditor(item, m.items));
        actions.appendChild(tagBtn);

        cell.appendChild(el);
        if (tagsEl.children.length) cell.appendChild(tagsEl);
        cell.appendChild(actions);
        list.appendChild(cell);
    });

    // 失效自愈：合并组内全部 key 去重
    const deadSet = new Set(deadKeys);

    // 失效自愈落盘（延迟到渲染后统一处理，避免渲染中改数据）
    if (deadSet.size) {
        setTimeout(() => {
            favItems = favItems.filter(f => !deadSet.has(f.key));
            persist(favItems, favTags);
            showToast(doc, `已自动移除 ${deadSet.size} 条失效收藏`, 'info');
            renderTagBar();
            render();
        }, 50);
    }

    renderTagBar();
}

function renderTagBar() {
    if (!doc) return;
    const bar = doc.getElementById('np-fav-tags');
    if (!bar) return;
    const tags = favTags.map(t => t.name).sort((a, b) => a.localeCompare(b, 'zh'));
    const chips = [
        { key: 'ALL', label: '全部' },
        ...tags.map(t => ({ key: t, label: t })),
    ];
    const noFilter = activeTags.length === 0;
    bar.innerHTML = '';
    chips.forEach(({ key, label }) => {
        const chip = doc.createElement('span');
        chip.className = 'np-fav-filter-chip'
            + ((key === 'ALL' ? noFilter : activeTags.includes(key)) ? ' active' : '');
        chip.textContent = label;
        chip.addEventListener('click', () => {
            if (key === 'ALL') activeTags = [];
            else if (activeTags.includes(key)) activeTags = activeTags.filter(t => t !== key);
            else activeTags.push(key);
            render();
        });
        bar.appendChild(chip);
    });
}

/* ============ 操作 ============ */

function removeFavorite(key) {
    favItems = favItems.filter(f => f.key !== key);
    persist(favItems, favTags);
    showToast(doc, '已取消收藏', 'info');
    render();
    try { window.dispatchEvent(new CustomEvent(IMAGE_FAVORITES_CHANGED_EVENT)); } catch { /* 忽略 */ }
    if (window.__refreshImageManagerFavs) window.__refreshImageManagerFavs();
}

// 编辑收藏的标签（弹窗：已选 + 可点选标签池 + 新建）
// items：合并组的全部 item（双向图同步标签到组内每条记录）
function openTagEditor(item, groupItems) {
    if (!doc) return;
    const syncItems = Array.isArray(groupItems) && groupItems.length ? groupItems : [item];
    const editing = [...(item.tags || [])];
    const poolHtml = favTags.map((t, i) =>
        `<span class="np-fav-pool-chip" data-i="${i}" data-name="${escapeHtml(t.name)}">${escapeHtml(t.name)}</span>`
    ).join('');
    const selectedHtml = editing.map(t => escapeHtml(t)).join('、') || '（无标签）';

    const dlg = new IframeDialog(doc);
    dlg.open({
        title: '编辑图片标签',
        content: `
            <p class="np-fav-edit-hint">为这张收藏图片设置标签（图片收藏专属标签，不与预设标签混用）</p>
            <div class="np-fav-edit-current" id="np-fav-edit-current">${selectedHtml}</div>
            <div class="np-fav-edit-pool" id="np-fav-edit-pool">${poolHtml || '<span class="np-fav-pool-empty">暂无标签，可新建</span>'}</div>
            <div class="np-fav-edit-new">
                <input type="text" id="np-fav-edit-input" placeholder="新标签名…" />
                <button class="btn-secondary" id="np-fav-edit-add">新建</button>
            </div>
        `,
        buttons: [
            { text: '取消', className: 'btn-primary', onClick: (d) => d.close() },
            {
                text: '保存',
                className: 'btn-secondary',
                onClick: (d) => {
                    // 收集最终标签（从 DOM 读取已选）
                    const finalTags = collectSelectedTags(d);
                    // 同步到合并组内全部 item（双向图标签一致）
                    syncItems.forEach(it => {
                        it.tags = [...finalTags];
                        it.updatedAt = Date.now();
                    });
                    // 新建的标签也并入标签库
                    const nowNames = new Set(favTags.map(t => t.name));
                    finalTags.forEach(t => { if (!nowNames.has(t)) favTags.push({ name: t, createdAt: Date.now() }); });
                    persist(favItems, favTags);
                    d.close();
                    showToast(doc, '标签已更新', 'success');
                    render();
                },
            },
        ],
    });

    // 池 chip 点击切换选中
    doc.getElementById('np-fav-edit-pool')?.addEventListener('click', (e) => {
        const chip = e.target.closest('.np-fav-pool-chip');
        if (!chip) return;
        const name = chip.dataset.name;
        chip.classList.toggle('selected');
        updateCurrentLabel();
    });
    // 新建
    doc.getElementById('np-fav-edit-add')?.addEventListener('click', () => {
        const input = doc.getElementById('np-fav-edit-input');
        const name = (input?.value || '').trim();
        if (!name) return;
        const pool = doc.getElementById('np-fav-edit-pool');
        const exists = pool.querySelector(`[data-name="${CSS.escape(name)}"]`);
        if (exists) { exists.classList.add('selected'); }
        else {
            const chip = doc.createElement('span');
            chip.className = 'np-fav-pool-chip selected';
            chip.dataset.name = name;
            chip.textContent = name;
            pool.appendChild(chip);
        }
        input.value = '';
        updateCurrentLabel();
    });
    // 回车新建
    doc.getElementById('np-fav-edit-input')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') doc.getElementById('np-fav-edit-add')?.click();
    });

    function updateCurrentLabel() {
        const selected = Array.from(doc.querySelectorAll('#np-fav-edit-pool .np-fav-pool-chip.selected'))
            .map(c => c.dataset.name);
        const cur = doc.getElementById('np-fav-edit-current');
        if (cur) cur.textContent = selected.join('、') || '（无标签）';
    }
}

function collectSelectedTags(dlg) {
    const selected = Array.from(dlg.dialogElement.querySelectorAll('.np-fav-pool-chip.selected'))
        .map(c => c.dataset.name);
    return [...new Set(selected)];
}

// 清空全部收藏（带确认）
function clearAllFavorites() {
    if (!doc) return;
    const activeSource = getMediaSource();
    const isItemCcore = (f) => f && (f.source === 'ccore' || String(f.key || '').startsWith('ccore:'));
    const targetItems = favItems.filter(f => (activeSource === 'ccore' ? isItemCcore(f) : !isItemCcore(f)));
    if (targetItems.length === 0) return;
    const dlg = new IframeDialog(doc);
    dlg.open({
        title: '清空收藏',
        content: `<p>确定清空当前数据源（${activeSource === 'ccore' ? '本插件' : '智绘姬'}）的全部 <b>${targetItems.length}</b> 条图片收藏吗？</p><p style="opacity:0.7">此操作不可恢复。</p>`,
        buttons: [
            { text: '取消', className: 'btn-primary', onClick: (d) => d.close() },
            {
                text: '清空',
                className: 'btn-secondary',
                onClick: (d) => {
                    d.close();
                    favItems = favItems.filter(f => (activeSource === 'ccore' ? !isItemCcore(f) : isItemCcore(f)));
                    persist(favItems, favTags);
                    showToast(doc, '已清空当前源收藏', 'success');
                    render();
                    try { window.dispatchEvent(new CustomEvent(IMAGE_FAVORITES_CHANGED_EVENT)); } catch { /* 忽略 */ }
                    if (window.__refreshImageManagerFavs) window.__refreshImageManagerFavs();
                },
            },
        ],
    });
}

/* ============ 标签库管理（弹窗：列出全部收藏标签，可改名/删除） ============ */

function openTagManager() {
    if (!doc) return;
    const rows = favTags.map((t, i) => `
        <div class="np-fav-tag-row" data-i="${i}">
            <span class="np-fav-tag-row-name">${escapeHtml(t.name)}</span>
            <button class="btn-secondary np-fav-tag-row-rename">改名</button>
            <button class="btn-secondary np-fav-tag-row-del">删除</button>
        </div>
    `).join('');
    const dlg = new IframeDialog(doc);
    dlg.open({
        title: '管理图片标签',
        content: `
            <p class="np-fav-edit-hint">图片收藏专属标签库（不与预设标签混用）；删除标签会从所有收藏项移除。</p>
            <div class="np-fav-tag-manage-list">${rows || '<p style="opacity:0.6">暂无标签</p>'}</div>
        `,
        buttons: [
            { text: '关闭', className: 'btn-primary', onClick: (d) => d.close() },
        ],
    });

    dlg.dialogElement.querySelectorAll('.np-fav-tag-row-rename').forEach(btn => {
        btn.addEventListener('click', () => {
            const i = Number(btn.closest('.np-fav-tag-row').dataset.i);
            const old = favTags[i]?.name;
            const next = prompt(`将标签「${old}」改名为：`, old);
            if (next === null) return;
            const name = next.trim();
            if (!name || name === old) return;
            if (favTags.some(t => t.name === name)) { showToast(doc, '标签已存在', 'error'); return; }
            favTags[i].name = name;
            favItems.forEach(f => {
                if (f.tags.includes(old)) {
                    f.tags = f.tags.map(t => t === old ? name : t);
                    f.updatedAt = Date.now();
                }
            });
            persist(favItems, favTags);
            showToast(doc, '标签已改名', 'success');
            dlg.close();
            render();
        });
    });
    dlg.dialogElement.querySelectorAll('.np-fav-tag-row-del').forEach(btn => {
        btn.addEventListener('click', async () => {
            const i = Number(btn.closest('.np-fav-tag-row').dataset.i);
            const tag = favTags[i]?.name;
            if (!tag) return;
            const confirmed = await confirmWithDialog(doc, {
                title: '删除标签',
                message: `删除标签「${tag}」？`,
                hint: '将从所有收藏项移除。',
                confirmText: '删除',
            });
            if (!confirmed) return;
            favTags.splice(i, 1);
            favItems.forEach(f => {
                if (f.tags.includes(tag)) {
                    f.tags = f.tags.filter(t => t !== tag);
                    f.updatedAt = Date.now();
                }
            });
            persist(favItems, favTags);
            showToast(doc, '标签已删除', 'success');
            dlg.close();
            render();
        });
    });
}

let favEventsBound = false;
function bindControls() {
    if (!doc) return;
    const manageBtn = doc.getElementById('np-fav-manage-tags');
    if (manageBtn) manageBtn.addEventListener('click', openTagManager);
    const emptyBtn = doc.getElementById('np-fav-empty');
    if (emptyBtn) emptyBtn.addEventListener('click', clearAllFavorites);
    if (!favEventsBound) {
        favEventsBound = true;
        window.addEventListener(MEDIA_SOURCE_EVENT, () => {
            if (doc) reload();
        });
    }
}

// 分类显示 emoji（与图片管理副本角标一致：角色👤 服装👗 文生图💬）
function catLabel(cat) {
    if (cat === 'character' || cat === 'ccore_char') return '👤';
    if (cat === 'outfit' || cat === 'ccore_outfit') return '👗';
    if (cat === 'ccore_preset') return '🎨';
    return '💬';
}

// 分类文字名（悬停提示）
function catName(cat) {
    if (cat === 'character') return '角色';
    if (cat === 'outfit') return '服装';
    if (cat === 'ccore_outfit') return '服装预览';
    if (cat === 'ccore_char') return '角色头像';
    if (cat === 'ccore_preset') return '画风预览';
    if (cat === 'ccore_chat') return '文内插图';
    return '文生图';
}

function escapeHtml(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}
